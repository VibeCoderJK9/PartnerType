#!/usr/bin/env bash
# Automated PostgreSQL + S3 object storage backup wrapper.
# Usage: ./scripts/backup.sh [output-directory]
set -euo pipefail
# The archive holds everyone's data: readable by its owner only.
umask 077

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${1:-$ROOT/backups}"
mkdir -p "$OUT_DIR"

STAMP="$(date -u +%Y%m%d-%H%M%SZ)"
if [[ -n "${PARTNERTYPE_BACKUP_AGE_RECIPIENT:-}" ]]; then
  ARCHIVE="$OUT_DIR/partnertype-${STAMP}.tar.gz.age"
  python3 -m tools.cloud_backup backup \
    --output "$ARCHIVE" \
    --age-recipient "$PARTNERTYPE_BACKUP_AGE_RECIPIENT"
else
  ARCHIVE="$OUT_DIR/partnertype-${STAMP}.tar.gz"
  python3 -m tools.cloud_backup backup --output "$ARCHIVE"
  python3 -m tools.cloud_backup verify --input "$ARCHIVE"
fi

echo "Backup archive ready: $ARCHIVE"
