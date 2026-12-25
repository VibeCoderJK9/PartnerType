#!/usr/bin/env bash
# Safe, repeatable update workflow for a PartnerType Docker Compose deployment.
#
# Steps:
#   1. Pre-flight check: verify compose file, running database, and target URL.
#   2. Mandatory pre-upgrade backup (unless --skip-backup is passed explicitly).
#   3. Build updated application image.
#   4. Run Alembic migrations under database lock (`python -m tools.migrate`).
#   5. Recreate application service and poll `/readyz` until HTTP 200.
#   6. Print concrete rollback commands if readiness fails.
#
# Usage:
#   ./scripts/safe-update.sh [--compose-file FILE] [--project NAME] [--url URL] [--skip-backup]
set -euo pipefail
# The backup holds everyone's data: readable by its owner only.
umask 077

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE_FILE="${PARTNERTYPE_COMPOSE_FILE:-$ROOT/compose.demo.yaml}"
PROJECT_NAME="${PARTNERTYPE_COMPOSE_PROJECT:-}"
HEALTH_URL="${PARTNERTYPE_HEALTH_URL:-http://127.0.0.1:8000/readyz}"
SKIP_BACKUP=0
READY_TIMEOUT="${PARTNERTYPE_READY_TIMEOUT:-60}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --compose-file) COMPOSE_FILE="$2"; shift 2 ;;
    --project) PROJECT_NAME="$2"; shift 2 ;;
    --url) HEALTH_URL="$2"; shift 2 ;;
    --skip-backup) SKIP_BACKUP=1; shift ;;
    -h|--help)
      sed -n '2,15p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ ! -f "$COMPOSE_FILE" ]]; then
  echo "Compose file not found: $COMPOSE_FILE" >&2
  exit 1
fi

DC=(docker compose -f "$COMPOSE_FILE")
if [[ -n "$PROJECT_NAME" ]]; then
  DC=(docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE")
fi

echo "==> [1/5] Pre-flight check ($COMPOSE_FILE)"
"${DC[@]}" config -q

BACKUP_FILE=""
RESTORE_STEPS=()
if [[ "$SKIP_BACKUP" -eq 0 ]]; then
  echo "==> [2/5] Taking pre-upgrade backup"
  BACKUP_DIR="${PARTNERTYPE_BACKUP_DIR:-$ROOT/backups}"
  mkdir -p "$BACKUP_DIR"
  BACKUP_FILE="$BACKUP_DIR/pre-update-$(date -u +%Y%m%d-%H%M%SZ)"
  if [[ -n "${MIGRATION_DATABASE_URL:-${DATABASE_URL:-}}" ]]; then
    BACKUP_FILE="$BACKUP_FILE.tar.gz"
    python3 -m tools.cloud_backup backup --output "$BACKUP_FILE"
    python3 -m tools.cloud_backup verify --input "$BACKUP_FILE"
    RESTORE_STEPS=(
      "Create an empty database, point DATABASE_URL and MIGRATION_DATABASE_URL at it, then run:"
      "   ./scripts/restore.sh $BACKUP_FILE"
    )
  else
    echo "    (No host DATABASE_URL set; running pg_dump inside db container)"
    BACKUP_FILE="$BACKUP_FILE.sql.gz"
    # Recreates the database on restore, so tables added by the update go too.
    "${DC[@]}" exec -T db sh -c \
      'pg_dump --clean --if-exists --create -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$BACKUP_FILE"
    RESTORE_STEPS=(
      "Bring the database back to the state from before the update:"
      "   gzip -dc $BACKUP_FILE | ${DC[*]} exec -T db sh -c 'psql -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" postgres'"
    )
  fi
  echo "    Backup saved: $BACKUP_FILE"
else
  echo "==> [2/5] Pre-upgrade backup skipped (--skip-backup)"
fi

echo "==> [3/5] Building updated app image"
"${DC[@]}" build app

echo "==> [4/5] Running Alembic database migrations"
"${DC[@]}" run --rm --no-deps app python -m tools.migrate

echo "==> [5/5] Restarting app and waiting for readiness ($HEALTH_URL)"
"${DC[@]}" up -d --no-deps app

for ((i = 1; i <= READY_TIMEOUT; i++)); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    echo "Update succeeded: $HEALTH_URL is healthy."
    exit 0
  fi
  sleep 1
done

echo "ERROR: Application did not pass readiness check within ${READY_TIMEOUT}s." >&2
echo "Rollback steps:" >&2
echo "  1. Inspect logs: ${DC[*]} logs --tail=100 app" >&2
echo "  2. Stop the app: ${DC[*]} stop app" >&2
if [[ -n "$BACKUP_FILE" ]]; then
  echo "  3. ${RESTORE_STEPS[0]}" >&2
  echo "  ${RESTORE_STEPS[1]}" >&2
else
  echo "  3. No backup was taken: bring back your own one if the schema changed." >&2
fi
echo "  4. Check out the previous version and start it: ${DC[*]} up -d --build app" >&2
exit 1
