"""Unified PostgreSQL + S3-compatible object storage backup, verify, and restore tool.

Creates a timestamped `.tar.gz` bundle containing:
  - `database.sql` (PostgreSQL dump produced by `pg_dump` or injected dump bytes)
  - `objects/<object_key>` (every knowledge-base object in configured S3 storage)
  - `manifest.json` (timestamps, schema version, object inventory, SHA-256 hashes)

Optional `age` encryption is supported via `--age-recipient` (backup) and
`--age-identity` (verify / restore).
"""
from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

from api.config import secret
from api.db import SCHEMA_VERSION
from api.storage import ObjectStorage, storage_from_env


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _safe_archive_member_path(key: str) -> str:
    cleaned = key.lstrip("/")
    if not cleaned or ".." in cleaned.split("/") or "\\" in cleaned:
        raise ValueError(f"Unsafe object key in archive: {key!r}")
    return f"objects/{cleaned}"


def dump_postgres(database_url: str, pg_dump_bin: str = "pg_dump") -> bytes:
    """Run `pg_dump` in plain SQL format and return UTF-8 dump bytes."""
    result = subprocess.run(
        [pg_dump_bin, "--no-owner", "--no-privileges", "--format=plain", database_url],
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"pg_dump failed (exit {result.returncode}): "
            f"{result.stderr.decode('utf-8', errors='replace').strip()[:200]}"
        )
    return result.stdout


def restore_postgres(database_url: str, sql_bytes: bytes, psql_bin: str = "psql") -> None:
    """Load a SQL dump into an empty PostgreSQL database, all of it or nothing.

    Over existing tables the dump would stop at the first one, and tables newer
    than the dump would stay behind and block the next migration.
    """
    tables = subprocess.run(
        [psql_bin, "-v", "ON_ERROR_STOP=1", "-Atc",
         "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'", database_url],
        capture_output=True,
        check=False,
    )
    if tables.returncode == 0 and tables.stdout.strip() != b"0":
        raise RuntimeError(
            "The target database already has tables. Create an empty database, "
            "point MIGRATION_DATABASE_URL at it and restore again."
        )
    result = tables if tables.returncode else subprocess.run(
        [psql_bin, "-v", "ON_ERROR_STOP=1", "--single-transaction", database_url],
        input=sql_bytes,
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"psql restore failed (exit {result.returncode}): "
            f"{result.stderr.decode('utf-8', errors='replace').strip()[:200]}"
        )


def create_backup_bundle(
    output_path: Path,
    *,
    db_dump_bytes: bytes,
    store: ObjectStorage | None = None,
    s3_prefix: str = "",
) -> dict:
    """Write a self-contained `.tar.gz` backup bundle with SHA-256 manifest."""
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    manifest_objects: list[dict] = []
    created_at = _dt.datetime.now(_dt.timezone.utc).isoformat()

    tmp_path = output_path.with_suffix(output_path.suffix + ".tmp")
    try:
        with tarfile.open(tmp_path, "w:gz") as tar:
            db_info = tarfile.TarInfo("database.sql")
            db_info.size = len(db_dump_bytes)
            tar.addfile(db_info, io.BytesIO(db_dump_bytes))

            if store is not None:
                effective_prefix = s3_prefix or store.config.prefix
                for entry in store.list_objects(prefix=effective_prefix):
                    key = entry["key"]
                    blob = store.get_object_bytes(key)
                    member_name = _safe_archive_member_path(key)
                    info = tarfile.TarInfo(member_name)
                    info.size = len(blob)
                    tar.addfile(info, io.BytesIO(blob))
                    manifest_objects.append({
                        "key": key,
                        "member": member_name,
                        "size": len(blob),
                        "sha256": _sha256_bytes(blob),
                    })

            manifest = {
                "version": 1,
                "created_at": created_at,
                "schema_version": SCHEMA_VERSION,
                "database": {
                    "member": "database.sql",
                    "size": len(db_dump_bytes),
                    "sha256": _sha256_bytes(db_dump_bytes),
                },
                "storage": {
                    "enabled": store is not None,
                    "bucket": store.config.bucket if store is not None else None,
                    "object_count": len(manifest_objects),
                    "objects": manifest_objects,
                },
            }
            manifest_bytes = json.dumps(manifest, indent=2, sort_keys=True).encode("utf-8")
            m_info = tarfile.TarInfo("manifest.json")
            m_info.size = len(manifest_bytes)
            tar.addfile(m_info, io.BytesIO(manifest_bytes))

        os.replace(tmp_path, output_path)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise
    return manifest


def verify_backup_bundle(bundle_path: Path) -> dict:
    """Validate every archive entry against SHA-256 checksums in `manifest.json`."""
    bundle_path = Path(bundle_path)
    with tarfile.open(bundle_path, "r:gz") as tar:
        names = set(tar.getnames())
        if "manifest.json" not in names or "database.sql" not in names:
            raise ValueError("Backup bundle is missing manifest.json or database.sql.")
        manifest = json.loads(tar.extractfile("manifest.json").read().decode("utf-8"))

        db_bytes = tar.extractfile("database.sql").read()
        if len(db_bytes) != manifest["database"]["size"] or _sha256_bytes(db_bytes) != manifest["database"]["sha256"]:
            raise ValueError("Database dump checksum mismatch in backup bundle.")

        for obj in manifest.get("storage", {}).get("objects", []):
            member = obj["member"]
            if member not in names:
                raise ValueError(f"Missing S3 object in backup bundle: {member}")
            blob = tar.extractfile(member).read()
            if len(blob) != obj["size"] or _sha256_bytes(blob) != obj["sha256"]:
                raise ValueError(f"Object checksum mismatch in backup bundle: {obj['key']}")

    return manifest


def restore_backup_bundle(
    bundle_path: Path,
    *,
    restore_db_fn,
    store: ObjectStorage | None = None,
) -> dict:
    """Verify integrity, then restore PostgreSQL dump and every S3 object."""
    manifest = verify_backup_bundle(bundle_path)
    with tarfile.open(bundle_path, "r:gz") as tar:
        db_bytes = tar.extractfile("database.sql").read()
        restore_db_fn(db_bytes)

        objects = manifest.get("storage", {}).get("objects", [])
        restored_objects = 0
        if objects:
            if store is None:
                raise RuntimeError(
                    "Backup bundle includes S3 objects, but PARTNERTYPE_S3_* is not configured."
                )
            store.ensure_bucket()
            for obj in objects:
                blob = tar.extractfile(obj["member"]).read()
                store.put_object(obj["key"], blob)
                restored_objects += 1

    return {
        "schema_version": manifest.get("schema_version"),
        "database_bytes": manifest["database"]["size"],
        "restored_objects": restored_objects,
    }


def _encrypt_with_age(plain_path: Path, encrypted_path: Path, recipient: str) -> None:
    age_bin = shutil.which("age")
    if not age_bin:
        raise RuntimeError("`age` binary is required when --age-recipient is supplied.")
    res = subprocess.run(
        [age_bin, "-r", recipient, "-o", str(encrypted_path), str(plain_path)],
        capture_output=True,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(f"age encryption failed: {res.stderr.decode('utf-8', errors='replace').strip()}")


def _decrypt_with_age(encrypted_path: Path, plain_path: Path, identity: str) -> None:
    age_bin = shutil.which("age")
    if not age_bin:
        raise RuntimeError("`age` binary is required when --age-identity is supplied.")
    res = subprocess.run(
        [age_bin, "-d", "-i", identity, "-o", str(plain_path), str(encrypted_path)],
        capture_output=True,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(f"age decryption failed: {res.stderr.decode('utf-8', errors='replace').strip()}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PartnerType unified PostgreSQL + S3 backup tool.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_bak = sub.add_parser("backup", help="Create verified PostgreSQL + S3 backup archive.")
    p_bak.add_argument("--output", required=True, help="Target archive path (.tar.gz or .tar.gz.age).")
    p_bak.add_argument("--database-url", default="", help="Override DATABASE_URL / MIGRATION_DATABASE_URL.")
    p_bak.add_argument("--age-recipient", default="", help="Optional age public key to encrypt archive.")

    p_ver = sub.add_parser("verify", help="Verify backup archive checksums without restoring.")
    p_ver.add_argument("--input", required=True, help="Path to backup archive.")
    p_ver.add_argument("--age-identity", default="", help="age identity key file if archive is encrypted.")

    p_res = sub.add_parser("restore", help="Verify and restore PostgreSQL + S3 backup archive.")
    p_res.add_argument("--input", required=True, help="Path to backup archive.")
    p_res.add_argument("--database-url", default="", help="Target PostgreSQL connection URL.")
    p_res.add_argument("--age-identity", default="", help="age identity key file if archive is encrypted.")

    args = parser.parse_args(argv)
    store = storage_from_env()

    if args.command == "backup":
        dsn = args.database_url or secret("MIGRATION_DATABASE_URL") or secret("DATABASE_URL")
        if not dsn:
            raise RuntimeError("Set MIGRATION_DATABASE_URL or DATABASE_URL (or pass --database-url).")
        dump_bytes = dump_postgres(dsn)
        out_path = Path(args.output)
        if args.age_recipient:
            with tempfile.TemporaryDirectory() as tmp:
                plain = Path(tmp) / "bundle.tar.gz"
                manifest = create_backup_bundle(plain, db_dump_bytes=dump_bytes, store=store)
                _encrypt_with_age(plain, out_path, args.age_recipient)
        else:
            manifest = create_backup_bundle(out_path, db_dump_bytes=dump_bytes, store=store)
        print(
            f"Backup created: {out_path} (db={manifest['database']['size']} bytes, "
            f"s3_objects={manifest['storage']['object_count']})"
        )
        return 0

    if args.command == "verify":
        in_path = Path(args.input)
        if args.age_identity:
            with tempfile.TemporaryDirectory() as tmp:
                plain = Path(tmp) / "bundle.tar.gz"
                _decrypt_with_age(in_path, plain, args.age_identity)
                manifest = verify_backup_bundle(plain)
        else:
            manifest = verify_backup_bundle(in_path)
        print(
            f"Backup verified: schema={manifest['schema_version']} "
            f"db={manifest['database']['size']} bytes s3_objects={manifest['storage']['object_count']}"
        )
        return 0

    if args.command == "restore":
        dsn = args.database_url or secret("MIGRATION_DATABASE_URL") or secret("DATABASE_URL")
        if not dsn:
            raise RuntimeError("Set MIGRATION_DATABASE_URL or DATABASE_URL (or pass --database-url).")
        in_path = Path(args.input)
        if args.age_identity:
            with tempfile.TemporaryDirectory() as tmp:
                plain = Path(tmp) / "bundle.tar.gz"
                _decrypt_with_age(in_path, plain, args.age_identity)
                result = restore_backup_bundle(
                    plain, restore_db_fn=lambda b: restore_postgres(dsn, b), store=store
                )
        else:
            result = restore_backup_bundle(
                in_path, restore_db_fn=lambda b: restore_postgres(dsn, b), store=store
            )
        print(
            f"Restore complete: schema={result['schema_version']} "
            f"db={result['database_bytes']} bytes s3_objects={result['restored_objects']}"
        )
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
