# Cloud Operations Guide

Hosting-agnostic configuration for running PartnerType on any cloud VM, managed
container host, or private server cluster. Every capability below works
identically whether each customer runs in its own instance or under a future
shared hosting topology.

## 1. Health, Readiness, and Monitoring

PartnerType exposes three unauthenticated JSON probe endpoints with
`Cache-Control: no-store` and zero internal error disclosure:

| Endpoint | Purpose | Checks performed | Healthy | Unhealthy |
|---|---|---|---|---|
| `GET /healthz` | Process liveness | ASGI worker loop responds | `200 {"status":"ok"}` | Process restart |
| `GET /readyz` | Traffic readiness | PostgreSQL schema (`SCHEMA_VERSION`) + S3 bucket `HEAD` (when S3 configured) | `200 {"status":"ok","checks":{...}}` | `503 {"status":"unavailable","checks":{...}}` |
| `GET /health` | Legacy health check | PostgreSQL schema (`SCHEMA_VERSION`) | `200 {"status":"ok"}` | `503 {"status":"unavailable"}` |

### Structured Logs and Recommended Alerts

Application logs emit one JSON object per line on `stdout` (`time`, `level`,
`logger`, `event`) with HTTP access logging disabled so URLs carrying invite or
action tokens never enter logs.

Recommended alert thresholds:

- **Readiness (`GET /readyz`)**: alert if HTTP 503 persists for > 30 seconds.
- **Database connections**: alert when active connections exceed 80% of
  PostgreSQL `max_connections` (default app pool is 32 connections per Uvicorn
  worker; default 2 workers = 64 max).
- **Object storage errors**: alert on `knowledge_s3_cleanup_failed` or
  `knowledge_s3_delete_failed` warnings or HTTP 503 `storage_unavailable`.
- **Outgoing webhooks**: monitor failed deliveries in **Settings -> Integrations
  -> Webhooks**; endpoints auto-disable after repeated consecutive failures.
- **Assistant availability**: alert on repeated `agent_local_error` or
  `agent_budget_exceeded` events (only token counts and durations are logged).

## 2. S3-Compatible Object Storage (Knowledge Base)

By default, knowledge-base documents are stored in PostgreSQL (`storage_backend = 'db'`).
To offload uploaded files to any S3-compatible bucket (MinIO, Cloudflare R2,
AWS S3, Hetzner Object Storage), set:

```sh
PARTNERTYPE_S3_ENDPOINT=https://s3.example.com
PARTNERTYPE_S3_BUCKET=partnertype-knowledge
PARTNERTYPE_S3_REGION=eu-central-1
PARTNERTYPE_S3_ACCESS_KEY_FILE=/run/secrets/s3_access_key
PARTNERTYPE_S3_SECRET_KEY_FILE=/run/secrets/s3_secret_key
PARTNERTYPE_S3_PREFIX=instance-a          # optional key namespace
```

- The server creates the bucket on start when it is missing. With an access key that may not create
  buckets, create it first; `/readyz` shows `"storage":"ok"` once it is reachable.
- New uploads write bytes to S3 (`storage_backend = 's3'`, `content = NULL`)
  while keeping metadata, quotas, audit logs, and forced RLS in PostgreSQL.
- Existing `storage_backend = 'db'` rows stay downloadable with zero downtime.
- Migrate legacy rows into S3 with SHA-256 readback verification:

```sh
python3 -m tools.migrate_knowledge_to_s3 --dry-run
python3 -m tools.migrate_knowledge_to_s3
```

To test locally with a pinned MinIO container:

```sh
docker compose -f compose.demo.yaml -f compose.cloud.yaml up --build
```

## 3. Configurable AI Model Provider

Select the assistant backend via `PARTNERTYPE_AI_PROVIDER`:

| Value | Backend | Required variables | Notes |
|---|---|---|---|
| `ollama` (default) | Local Ollama | `OLLAMA_URL` (loopback only), `OLLAMA_MODEL` | Coordinated via PostgreSQL advisory lock |
| `vllm` | Shared OpenAI-compatible server | `PARTNERTYPE_VLLM_URL`, `PARTNERTYPE_VLLM_MODEL`, optional `PARTNERTYPE_VLLM_API_KEY_FILE` | Uses `/v1/models` + `/v1/chat/completions` |
| `claude` | Anthropic Messages API | `PARTNERTYPE_CLAUDE_API_KEY_FILE`, optional `PARTNERTYPE_CLAUDE_MODEL`, `PARTNERTYPE_CLAUDE_BASE_URL` | Uses `/v1/messages`; disclose EU data transfer to customers |

Set `PARTNERTYPE_AI=off` to disable the assistant completely. Across every
provider, role tool filtering (`tools_for_user`), execution guards
(`execute_tool`), `untrusted_data` framing, and human-clicked confirmation
tokens (`api/agent_actions.py`) stay identical.

## 4. Automated Backups and Restore

`tools/cloud_backup.py` produces a verified `.tar.gz` bundle containing the
PostgreSQL dump (`database.sql`), every S3 object (`objects/...`), and a
SHA-256 `manifest.json`. Set `PARTNERTYPE_BACKUP_AGE_RECIPIENT` to encrypt
archives with `age`.

```sh
# Daily backup (cron or systemd timer):
./scripts/backup.sh /var/backups/partnertype

# Verify integrity without modifying live data:
python3 -m tools.cloud_backup verify --input /var/backups/partnertype/partnertype-YYYYMMDD-HHMMSSZ.tar.gz

# Restore PostgreSQL + S3 objects into an empty database, then set the app role's rights:
export MIGRATION_DATABASE_URL=postgresql://OWNER@HOST/NEW_EMPTY_DATABASE
./scripts/restore.sh /var/backups/partnertype/partnertype-YYYYMMDD-HHMMSSZ.tar.gz
python3 -m tools.migrate
```

The restore loads everything or nothing, and it refuses a database that already has tables.

Run periodic restore drills (`tools/restore_drill.py`) into a throwaway
instance before major upgrades.

## 5. Safe Updates

Use `./scripts/safe-update.sh` to update a Compose deployment safely:

```sh
./scripts/safe-update.sh \
  --compose-file /srv/partnertype/compose.yaml \
  --url http://127.0.0.1:8000/readyz
```

The script validates Compose syntax, captures a pre-upgrade backup, builds the
new image, runs `python -m tools.migrate`, recreates `app`, polls `/readyz`,
and prints exact rollback instructions if readiness fails: how to stop the app,
bring the database back from the backup it has just taken, and start the
previous version. The backup is `pre-update-*.sql.gz` when the script dumps the
Compose database itself, and `pre-update-*.tar.gz` when `DATABASE_URL` is set.
Both are readable by their owner only.
