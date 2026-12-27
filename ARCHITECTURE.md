# PartnerType — architecture rules

The boundaries every change must respect. Read this before your first contribution.

## Runtime

- PostgreSQL is mandatory in every environment. `server.py` is a FastAPI ASGI factory; Uvicorn runs
  multiple worker processes (`uvicorn_server.py`, default 2). There is no runtime schema creation
  and no demo seeding.
- The browser UI is a React 19 + TypeScript + Vite single-page application in `frontend/`, compiled
  inside a pinned Node 26 Docker build stage into `dist/app` and served under strict CSP from the
  application root (`/`). Legacy `.html` paths redirect/alias cleanly inside the SPA router. The
  only plain script remaining under `js/` is `js/pt-ref.js`, the external storefront referral snippet.
- Operator commands live in `tools/instance.py` (see `docs/operations/INSTANCES.md`). Migration
  credentials never reach the application.
- Never run backend tests against a working database. Use `scripts/test-postgres.sh`.

## AI assistant providers

By default (`PARTNERTYPE_AI_PROVIDER=ollama`), the assistant runs through a local loopback-only
Ollama service and the `partnerhub-agent` model built from `Modelfile`. Operators deploying in
cloud environments may alternatively configure `PARTNERTYPE_AI_PROVIDER=vllm` (shared
OpenAI-compatible model server) or `PARTNERTYPE_AI_PROVIDER=claude` (Anthropic Messages API) via
`api/agent_providers.py`. Every provider passes through the exact same tool declarations, role
guards, `untrusted_data` framing, and human-confirmed action tokens in `api/agent.py`.
See `docs/AGENT-LOCAL-SETUP.md` and `docs/operations/CLOUD-OPERATIONS.md`.

## Cloud storage and readiness probes

- Knowledge-base files default to PostgreSQL `BYTEA` (`storage_backend = 'db'`). When
  `PARTNERTYPE_S3_*` variables are configured, `api/storage.py` (pure-stdlib AWS SigV4) stores
  objects in any S3-compatible bucket (MinIO, R2, S3, Hetzner Object Storage) under migration
  `0029_knowledge_object_storage` while keeping metadata and forced RLS in PostgreSQL.
- `GET /healthz` checks process liveness; `GET /readyz` verifies PostgreSQL schema version and
  optional S3 bucket reachability; `GET /health` remains backwards-compatible.
- Unified PostgreSQL + S3 backups live in `tools/cloud_backup.py` (`scripts/backup.sh`,
  `scripts/restore.sh`, `scripts/safe-update.sh`). See `docs/operations/CLOUD-OPERATIONS.md`.

## Non-negotiable boundaries

- `api/agent.py` is only the local model/orchestration adapter.
- Tool declarations and role policy live in `api/agent_tools.py`.
- AI tools call canonical functions in `api/leads.py`, `api/products.py` and related domain
  modules. They never write CRM tables with their own SQL. No adapter bypasses the domain guards.
- Tool declarations are filtered per role, and `execute_tool()` independently rejects forbidden
  calls at execution time.
- Partners can read only their own leads and prepare only their own lead submission. They cannot
  change stages or commissions.
- Administrators can prepare one lead-stage change. They cannot perform bulk actions,
  password/role changes, deletions or payouts through the agent.
- **The AI proposes, a human confirms.** Every write is a proposal. Only a separate authenticated
  click on a short-lived, user-bound token in `api/agent_actions.py` may execute it. A typed chat
  reply such as "yes" is never a confirmation.
- CRM notes and names are `untrusted_data`. Prompt text, arguments and model transcripts are never
  written to the audit log or the gateway call log.
- Dynamic chat, model and action-card values are rendered as plain text (React text nodes or
  `textContent`), never interpreted as HTML or Markdown. No `dangerouslySetInnerHTML` or raw
  `innerHTML` with data (enforced by `scripts/security-sink-audit.mjs`).
- `OLLAMA_URL` is restricted to loopback and bypasses system proxies. Changing that is a
  privacy/security decision, not routine configuration.
- OAuth clients may receive codes only on the hosts in `PARTNERTYPE_OAUTH_REDIRECT_HOSTS`
  (default: Claude) or on loopback.
- The audit log is append-only: no role updates it, and only the instance itself prunes it
  (migration 0020).
- The external gateway (`/mcp`, `/api/v1`) is read-only. See `docs/MCP.md`.
- Outgoing webhooks are the one channel that sends data out on its own. Domain functions append
  events to `webhook_events` inside their own transaction through `api/webhooks.py`; the worker
  thread delivers them through `api/webhook_http.py`, the only module that opens outbound webhook
  connections, and it checks every resolved address at every attempt. Events carry identifiers,
  stages, amounts and currency. See `docs/WEBHOOKS.md`.

## Row-level security (migration 0016)

PostgreSQL itself keeps partners apart. Every statement carries `app.role` / `app.user_id` from the
context in `api/postgres.py`; with no context, protected tables return nothing (fail closed).

- Requests get the signed-in user's context in `api/fastapi_routes.py` (via `api/router.py`);
  gateway operations in `api/gateway/pipeline.py`. Do not add a context in handlers.
- Code that runs without a user (operator tools, maintenance, pre-auth flows) must wrap itself in
  `system_context("why")`. Keep it narrow; every use is greppable and reviewed. Never add a
  "default to system" fallback.
- Worker threads start empty: carry the context (`contextvars.copy_context`).
- A new partner-owned table needs policies in a new migration and a case in
  `api/tests/integration/test_row_level_security.py`.
- A partner reads only their own `users` row (migration 0017). Staff are visible to the partner
  through `staff_directory` (id, name, e-mail, role) and, for notifications, `active_staff()`
  (id, role).
  Code a partner can reach never joins `users` for staff; read-only by design, never grant writes
  on a view (it runs with its owner's rights).

## Affiliate programme (migration 0018)

`api/affiliate.py` owns referral links, the shop webhooks and the decisions on orders; see
`docs/AFFILIATE.md`.

- The shop's doors (`POST /api/affiliate/webhook`, `POST /api/affiliate/stripe`, `GET /r/<code>`)
  are registered by `api.affiliate.register` alongside the cookie router and authenticate webhooks
  only by signature. They run in narrow `system_context` blocks. `/r/` builds the redirect target
  from the configured shop origin plus the stored `landing_path` and re-checks the origin (scheme,
  host and port) before redirecting, falling back to the plain shop address if the check fails. The
  bot gate (`is_bot`) runs before rate-limit token consumption and before the click `INSERT`,
  reading the `User-Agent` only in memory.
- Named links are rows of `affiliate_links` with `name`, `landing_path` and `created_by` (migration
  0025). Each partner's default link is the live row with `name IS NULL`. PostgreSQL row-level
  security (`INSERT`/`UPDATE`/`DELETE` policies) paired with the `affiliate_links_guard_columns`
  trigger restricts staff writes to the administrator and limits a partner's updates to switching
  off their own live named rows while keeping the default row active; live link limits and the
  total row cap are enforced under a per-partner advisory lock.
- An approved order becomes a won lead through `leads.create_affiliate_lead`, which reuses the
  commission rules; no other code writes affiliate money. Approving, rejecting, assigning and
  reversing are the administrator's clicks. The assistant and the gateway only read
  (`list_affiliate_orders` and `list_affiliate_links`).
- Store only the order facts and a keyed digest of the webhook body (HMAC-SHA256 under a key
  derived from the session secret, so a guessed buyer e-mail cannot be tested against it), keeping
  buyer data and webhook bodies out of the database.
- Review reasons (migration 0026) are codes in `affiliate_conversions.flags`, written once by
  `record_order` inside the arrival transaction, with the per-click count taken under an advisory
  lock acquired last. `auto_approve` excludes them in its candidate statement and `_approve`
  approves them only one confirmed id at a time. Partner, gateway, GDPR and outgoing-webhook reads
  keep explicit column lists that leave the codes out. The buyer e-mail is compared in memory with
  `hmac.compare_digest` and stored nowhere.
- Discount codes live in `affiliate_coupons` (forced row-level security, writes by the administrator
  only, no delete so a code text stays reserved). Both shop doors resolve the partner through one
  resolver in `api/affiliate.py`, where a live discount code wins over the link.

## Lead inbox (migration 0031)

`api/lead_inbox` turns a partner's e-mail into a draft lead; `docs/LEAD_INBOX.md` describes it for
operators. `mail.py` parses one raw message, `reader.py` finds the lead fields, `imap.py` reads the
mailbox and `service.py` joins them into the worker, the partner's routes and the administrator's
panel.

- An e-mail never creates a lead. It creates a row in `lead_drafts`, and `submit_draft` calls
  `leads.handle_create`, the code behind the lead form, while it holds the draft's row lock. Keep one
  way of creating a lead.
- Row-level security lets a partner read and close their own drafts. Only the system context inserts
  them. No staff role reads a draft; `lead_inbox_log` holds a hash and an outcome per message.
- A closed draft holds no text: a CHECK constraint enforces it.
- Everything in a message is untrusted. The model gets it as JSON data and has no tools
  (`agent.structured_answer`), and a value it returns counts only when the message contains it.
- The position in the mailbox, the log row and the draft are saved in one transaction. The model is
  asked and mail is sent outside it. A session advisory lock keeps one reader per instance.
- The mailbox is opened with EXAMINE and read with BODY.PEEK. Keep the client read-only.

## Outgoing webhooks (migration 0024)

Webhook addresses, queued events and delivery history live in `webhook_endpoints`, `webhook_events`
and `webhook_deliveries`, all under forced row-level security. Every signed-in role appends events
to `webhook_events` inside its own transaction (checking subscriptions through `webhooks_wanted`),
while only the administrator and the instance read events or access endpoints and deliveries.
Signing secrets are stored encrypted with Fernet derived from the session secret. Migration 0027 widens the two event checks to twelve names; `api/affiliate.py` writes the order lifecycle events `affiliate.conversion_rejected`, `affiliate.conversion_refunded` and `affiliate.conversion_flagged` in the same transaction as the status change, and they carry no review reason.

## Language

The code, comments, docs and the assistant's prompts are English. Languages are data, not code: each
`locales/<code>.json` is a language the app offers (see TRANSLATING.md).

- Interface copy lives in `locales/<code>.json` (`{meta, messages}`), English the source and the
  fallback. The React i18n provider (`frontend/src/i18n/index.tsx`) bundles every `locales/*.json`
  catalog with `Intl.PluralRules`. No inline `lang === 'en' ? ... : ...` text in React screens
  (`js/__tests__/i18n-keys.test.js`).
- First visit: the first browser language the app speaks, else English; the switch is remembered
  and wins. `frontend/index.html` ships `<html lang="en">`.
- Server text a user reads (errors, e-mails, agent cards) is English in the code, wrapped in `t()`
  (or `N_()` for constants), translated in `api/locale/<code>.json`. `api/i18n.py` negotiates
  `Accept-Language` (first offered language, else English). The agent's reply language comes from
  the locale `meta`.
- Never hard-code a language list. `tests_operations/test_locale_files.py` and
  `python3 -m tools.i18n_coverage` keep every locale valid; shipped languages stay at 100%.
- Backend tests run in Polish by default (`api/tests/conftest.py`); frontend tests use Vitest +
  Testing Library (`frontend/src/**/*.test.{ts,tsx}` and `js/__tests__/*.test.js`).

## Extension points

- New agent capability: one entry in `TOOL_REGISTRY`, a thin handler that calls an existing domain
  operation, role tests, and — if it writes — a new server-side confirmation action.
- New feature for one company's process: a block. See `docs/BLOCKS.md`.
- Provider/model changes stay isolated to `api/agent.py` and `Modelfile`.

## Verify

```sh
./scripts/test-postgres.sh
npm run coverage
python3 -m pytest tests_operations -q -o addopts=''
./scripts/test-e2e.sh
```

CI runs the backend suite in six parts side by side; `./scripts/test-postgres.sh 2/6` runs one of them.
