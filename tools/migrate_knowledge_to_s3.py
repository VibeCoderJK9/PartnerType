"""Migrate legacy BYTEA knowledge-base documents into S3-compatible object storage.

Usage:
    python -m tools.migrate_knowledge_to_s3 [--dry-run] [--limit N]

Requires DATABASE_URL (or MIGRATION_DATABASE_URL) and PARTNERTYPE_S3_* settings.
Verifies each uploaded object's byte length and SHA-256 checksum before clearing
the PostgreSQL `content` column.
"""
from __future__ import annotations

import argparse
import hashlib
import logging
import sys
import uuid

from api.db import get_conn
from api.postgres import system_context
from api.storage import StorageError, storage_from_env

logger = logging.getLogger(__name__)


def migrate_documents(*, dry_run: bool = False, limit: int | None = None, store=None) -> dict:
    """Move `storage_backend = 'db'` rows into object storage and verify checksums."""
    store = store or storage_from_env()
    if store is None:
        raise RuntimeError(
            "Configure PARTNERTYPE_S3_ENDPOINT, PARTNERTYPE_S3_BUCKET, and credentials first."
        )
    if not dry_run:
        store.ensure_bucket()

    migrated = 0
    skipped = 0
    failed = 0
    total_bytes = 0

    with system_context("knowledge_s3_migration"):
        with get_conn() as conn:
            sql = """
                SELECT id, kind, size_bytes, sha256
                  FROM knowledge_documents
                 WHERE storage_backend = 'db'
                 ORDER BY id ASC
            """
            params = ()
            if limit is not None and limit > 0:
                sql += " LIMIT ?"
                params = (limit,)
            rows = conn.execute(sql, params).fetchall()

        for row in rows:
            doc_id = row["id"]
            kind = row["kind"]
            expected_sha = row["sha256"]
            expected_size = int(row["size_bytes"])
            if dry_run:
                skipped += 1
                total_bytes += expected_size
                continue

            with get_conn() as conn:
                data_row = conn.execute(
                    "SELECT content FROM knowledge_documents WHERE id = ? AND storage_backend = 'db'",
                    (doc_id,),
                ).fetchone()
                if data_row is None or data_row["content"] is None:
                    skipped += 1
                    continue
                blob = bytes(data_row["content"])
                if len(blob) != expected_size or hashlib.sha256(blob).hexdigest() != expected_sha:
                    logger.error("Checksum mismatch before upload for document id=%s", doc_id)
                    failed += 1
                    continue

                object_key = store.full_key(f"knowledge/{uuid.uuid4().hex}-{expected_sha[:16]}.{kind}")
                try:
                    store.put_object(object_key, blob)
                    readback = store.get_object_bytes(object_key)
                    if len(readback) != expected_size or hashlib.sha256(readback).hexdigest() != expected_sha:
                        store.delete_object(object_key)
                        raise StorageError("Readback checksum mismatch.")
                    conn.execute(
                        """UPDATE knowledge_documents
                              SET storage_backend = 's3',
                                  object_key = ?,
                                  content = NULL,
                                  updated_at = now()
                            WHERE id = ? AND storage_backend = 'db'""",
                        (object_key, doc_id),
                    )
                    conn.commit()
                    migrated += 1
                    total_bytes += expected_size
                except Exception as exc:
                    logger.error("Failed migrating document id=%s: %s", doc_id, type(exc).__name__)
                    try:
                        store.delete_object(object_key)
                    except Exception:
                        pass
                    failed += 1

    return {
        "migrated": migrated,
        "skipped": skipped,
        "failed": failed,
        "total_bytes": total_bytes,
        "dry_run": dry_run,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Migrate knowledge-base files from PostgreSQL to S3.")
    parser.add_argument("--dry-run", action="store_true", help="Count eligible rows without writing to S3.")
    parser.add_argument("--limit", type=int, default=None, help="Maximum documents to migrate in one run.")
    args = parser.parse_args(argv)
    summary = migrate_documents(dry_run=args.dry_run, limit=args.limit)
    print(
        f"Knowledge migration complete: migrated={summary['migrated']} "
        f"skipped={summary['skipped']} failed={summary['failed']} "
        f"bytes={summary['total_bytes']} dry_run={summary['dry_run']}"
    )
    return 1 if summary["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
