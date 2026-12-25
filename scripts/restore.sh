#!/usr/bin/env bash
# Verified PostgreSQL + S3 object storage restore wrapper.
# Usage: ./scripts/restore.sh <archive-path>
# The target (MIGRATION_DATABASE_URL or DATABASE_URL) must be an empty database.
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <archive-path>" >&2
  exit 2
fi

ARCHIVE="$1"
if [[ ! -f "$ARCHIVE" ]]; then
  echo "Backup archive not found: $ARCHIVE" >&2
  exit 1
fi

ARGS=(--input "$ARCHIVE")
if [[ -n "${PARTNERTYPE_BACKUP_AGE_IDENTITY:-}" ]]; then
  ARGS+=(--age-identity "$PARTNERTYPE_BACKUP_AGE_IDENTITY")
fi

python3 -m tools.cloud_backup verify "${ARGS[@]}"
python3 -m tools.cloud_backup restore "${ARGS[@]}"
