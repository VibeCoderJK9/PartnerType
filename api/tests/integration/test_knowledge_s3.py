"""Integration tests for S3-backed knowledge-base storage and DB->S3 migration."""
from __future__ import annotations

import base64

import pytest

from api import knowledge
from api.db import get_conn
from api.postgres import system_context
from api.tests.unit.test_storage_s3 import _start_fake_s3
from tools.migrate_knowledge_to_s3 import migrate_documents

SAMPLE_PDF = b"%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n"
SAMPLE_PDF_B64 = base64.b64encode(SAMPLE_PDF).decode("ascii")


@pytest.fixture
def s3_env(monkeypatch):
    server, state = _start_fake_s3()
    host, port = server.server_address
    endpoint = f"http://{host}:{port}"
    state.buckets["pt-kb"] = {}
    monkeypatch.setenv("PARTNERTYPE_S3_ENDPOINT", endpoint)
    monkeypatch.setenv("PARTNERTYPE_S3_BUCKET", "pt-kb")
    monkeypatch.setenv("PARTNERTYPE_S3_REGION", "us-east-1")
    monkeypatch.setenv("PARTNERTYPE_S3_ACCESS_KEY", "test-ak")
    monkeypatch.setenv("PARTNERTYPE_S3_SECRET_KEY", "test-sk")
    monkeypatch.setenv("PARTNERTYPE_S3_PREFIX", "inst-1")
    yield endpoint, state
    server.shutdown()
    server.server_close()


def test_knowledge_upload_download_delete_on_s3_and_legacy_db_coexistence(
    admin_user, partner_user, s3_env, monkeypatch
):
    _, state = s3_env
    admin = admin_user
    partner = partner_user

    # 1. Upload with S3 disabled -> stored in PostgreSQL BYTEA ('db').
    monkeypatch.delenv("PARTNERTYPE_S3_ENDPOINT", raising=False)
    monkeypatch.delenv("PARTNERTYPE_S3_BUCKET", raising=False)
    with system_context("test_kb_db"):
        legacy = knowledge.upload(
            {"title": "Legacy PDF", "filename": "legacy.pdf", "data": SAMPLE_PDF_B64},
            admin,
        )
        with get_conn() as conn:
            row = conn.execute(
                "SELECT storage_backend, object_key, content IS NOT NULL AS has_bytes "
                "FROM knowledge_documents WHERE id = ?",
                (legacy["id"],),
            ).fetchone()
            assert row["storage_backend"] == "db"
            assert row["object_key"] is None
            assert row["has_bytes"] is True

    # 2. Re-enable S3 -> new upload stores bytes in S3 with content = NULL in DB.
    monkeypatch.setenv("PARTNERTYPE_S3_ENDPOINT", s3_env[0])
    monkeypatch.setenv("PARTNERTYPE_S3_BUCKET", "pt-kb")
    with system_context("test_kb_s3"):
        s3_doc = knowledge.upload(
            {"title": "Cloud PDF", "filename": "cloud.pdf", "data": SAMPLE_PDF_B64},
            admin,
        )
        with get_conn() as conn:
            row = conn.execute(
                "SELECT storage_backend, object_key, content IS NULL AS no_db_bytes "
                "FROM knowledge_documents WHERE id = ?",
                (s3_doc["id"],),
            ).fetchone()
            assert row["storage_backend"] == "s3"
            assert row["object_key"].startswith("inst-1/knowledge/")
            assert row["no_db_bytes"] is True
            s3_key = row["object_key"]

        assert s3_key in state.buckets["pt-kb"]
        assert state.buckets["pt-kb"][s3_key] == SAMPLE_PDF

        # Partner can stream-download BOTH the S3 doc and the legacy DB doc seamlessly.
        _, kind_s3, size_s3, pieces_s3 = knowledge.open_file(s3_doc["id"], partner)
        assert kind_s3 == "pdf"
        assert size_s3 == len(SAMPLE_PDF)
        assert b"".join(pieces_s3) == SAMPLE_PDF

        _, kind_db, size_db, pieces_db = knowledge.open_file(legacy["id"], partner)
        assert kind_db == "pdf"
        assert size_db == len(SAMPLE_PDF)
        assert b"".join(pieces_db) == SAMPLE_PDF

        # Deleting S3 doc removes object from S3 as well.
        knowledge.delete(s3_doc["id"], admin)
        assert s3_key not in state.buckets["pt-kb"]

    # 3. Migrate legacy DB document to S3 via operator tool.
    dry = migrate_documents(dry_run=True)
    assert dry["skipped"] == 1
    assert dry["migrated"] == 0

    real = migrate_documents(dry_run=False)
    assert real["migrated"] == 1
    assert real["failed"] == 0

    with system_context("test_kb_after_migration"):
        with get_conn() as conn:
            row = conn.execute(
                "SELECT storage_backend, object_key, content FROM knowledge_documents WHERE id = ?",
                (legacy["id"],),
            ).fetchone()
            assert row["storage_backend"] == "s3"
            assert row["object_key"] in state.buckets["pt-kb"]
            assert row["content"] is None
        _, _, _, pieces_after = knowledge.open_file(legacy["id"], partner)
        assert b"".join(pieces_after) == SAMPLE_PDF
