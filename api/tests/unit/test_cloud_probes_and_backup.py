"""Unit tests for /healthz, /readyz probes and unified PostgreSQL + S3 backup/restore."""
from __future__ import annotations

import json
import tarfile
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import server
from api import db
from api.storage import ObjectStorage, S3Config
from api.tests.unit.test_storage_s3 import _start_fake_s3
from tools.cloud_backup import (
    create_backup_bundle,
    restore_backup_bundle,
    restore_postgres,
    verify_backup_bundle,
)


def test_healthz_and_readyz_without_s3(monkeypatch):
    for name in ("PARTNERTYPE_S3_ENDPOINT", "PARTNERTYPE_S3_BUCKET"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(db, "check_schema", lambda: None)

    client = TestClient(server.create_app())

    hz = client.get("/healthz")
    assert hz.status_code == 200
    assert hz.json() == {"status": "ok"}
    assert hz.headers["Cache-Control"] == "no-store"

    rz = client.get("/readyz")
    assert rz.status_code == 200
    assert rz.json() == {"status": "ok", "checks": {"database": "ok", "storage": "disabled"}}
    assert rz.headers["Cache-Control"] == "no-store"

    # Database failure keeps /healthz 200 (liveness) while /readyz returns 503 with zero leak.
    def boom():
        raise RuntimeError("SECRET-DB-CANARY")

    monkeypatch.setattr(db, "check_schema", boom)
    assert client.get("/healthz").status_code == 200
    rz_bad = client.get("/readyz")
    assert rz_bad.status_code == 503
    assert "SECRET-DB-CANARY" not in rz_bad.text
    assert rz_bad.json() == {
        "status": "unavailable",
        "checks": {"database": "unavailable", "storage": "disabled"},
    }


def test_readyz_probes_s3_bucket_when_configured(monkeypatch):
    srv, state = _start_fake_s3()
    host, port = srv.server_address
    endpoint = f"http://{host}:{port}"
    try:
        monkeypatch.setattr(db, "check_schema", lambda: None)
        monkeypatch.setenv("PARTNERTYPE_S3_ENDPOINT", endpoint)
        monkeypatch.setenv("PARTNERTYPE_S3_BUCKET", "readyz-bucket")
        monkeypatch.setenv("PARTNERTYPE_S3_ACCESS_KEY", "ak")
        monkeypatch.setenv("PARTNERTYPE_S3_SECRET_KEY", "sk-secret-canary")

        client = TestClient(server.create_app())

        # Bucket missing -> 503 unavailable without leaking secrets.
        rz_missing = client.get("/readyz")
        assert rz_missing.status_code == 503
        assert "sk-secret-canary" not in rz_missing.text
        assert rz_missing.json() == {
            "status": "unavailable",
            "checks": {"database": "ok", "storage": "unavailable"},
        }

        # Create bucket -> 200 ok.
        state.buckets["readyz-bucket"] = {}
        rz_ok = client.get("/readyz")
        assert rz_ok.status_code == 200
        assert rz_ok.json() == {
            "status": "ok",
            "checks": {"database": "ok", "storage": "ok"},
        }
    finally:
        srv.shutdown()
        srv.server_close()


def test_cloud_backup_verify_tamper_detection_and_restore_roundtrip(tmp_path):
    srv, state = _start_fake_s3()
    host, port = srv.server_address
    endpoint = f"http://{host}:{port}"
    try:
        state.buckets["src-bucket"] = {}
        src_store = ObjectStorage(S3Config(endpoint, "src-bucket", "us-east-1", "ak", "sk", prefix="p1"))
        src_store.put_object("p1/knowledge/doc1.pdf", b"%PDF-1.4\nhello world")
        src_store.put_object("p1/knowledge/doc2.png", b"\x89PNG\r\n\x1a\n12345")

        sql_dump = b"-- synthetic sql dump\nSELECT 1;\n"
        archive = tmp_path / "backup.tar.gz"
        manifest = create_backup_bundle(archive, db_dump_bytes=sql_dump, store=src_store)
        assert manifest["database"]["size"] == len(sql_dump)
        assert manifest["storage"]["object_count"] == 2

        verified = verify_backup_bundle(archive)
        assert verified["schema_version"] == db.SCHEMA_VERSION

        # Restore into a brand-new destination bucket and capture restored SQL.
        restored_sql = []
        dst_store = ObjectStorage(S3Config(endpoint, "dst-bucket", "us-east-1", "ak", "sk", prefix="p1"))
        summary = restore_backup_bundle(
            archive,
            restore_db_fn=lambda b: restored_sql.append(b),
            store=dst_store,
        )
        assert restored_sql == [sql_dump]
        assert summary["restored_objects"] == 2
        assert dst_store.get_object_bytes("p1/knowledge/doc1.pdf") == b"%PDF-1.4\nhello world"
        assert dst_store.get_object_bytes("p1/knowledge/doc2.png") == b"\x89PNG\r\n\x1a\n12345"

        # Tampering with database.sql inside the archive fails verification cleanly.
        tampered = tmp_path / "tampered.tar.gz"
        with tarfile.open(archive, "r:gz") as src_tar, tarfile.open(tampered, "w:gz") as dst_tar:
            for member in src_tar.getmembers():
                content = src_tar.extractfile(member).read()
                if member.name == "database.sql":
                    content = b"TAMPERED"
                    member.size = len(content)
                import io
                dst_tar.addfile(member, io.BytesIO(content))

        with pytest.raises(ValueError, match="checksum mismatch"):
            verify_backup_bundle(tampered)
    finally:
        srv.shutdown()
        srv.server_close()


def test_restore_refuses_a_database_that_already_has_tables(monkeypatch):
    calls = []

    def run(command, **kwargs):
        calls.append(kwargs.get("input"))
        return SimpleNamespace(returncode=0, stdout=b"41\n", stderr=b"")

    monkeypatch.setattr("tools.cloud_backup.subprocess.run", run)
    with pytest.raises(RuntimeError, match="empty database"):
        restore_postgres("postgresql://db.example/partnertype", b"-- dump")
    assert b"-- dump" not in calls


def test_restore_loads_the_dump_into_an_empty_database(monkeypatch):
    calls = []

    def run(command, **kwargs):
        calls.append((command, kwargs.get("input")))
        return SimpleNamespace(returncode=0, stdout=b"0\n", stderr=b"")

    monkeypatch.setattr("tools.cloud_backup.subprocess.run", run)
    restore_postgres("postgresql://db.example/partnertype", b"-- dump")
    assert calls[-1][1] == b"-- dump"
    # All or nothing: a dump that breaks half-way leaves the database empty.
    assert "--single-transaction" in calls[-1][0]
