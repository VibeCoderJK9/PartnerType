# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Settings › Company has a currency. Every amount in the panel, the CSV files, the e-mails and the
  assistant's answers is shown in it.
- The journal has two tabs: the history of changes and the requests about personal data. It says in words
  what the server used to note in code.
- The vendor can correct the value of an open deal, and confirms the final value when marking a win. The
  commission is counted from it.
- Partners are told about a comment from the vendor, a payout and its reversal, and get an e-mail when their
  account is activated. The vendor is told about a partner's comment and a win waiting for confirmation.
- Partner details show the answers from the registration form.

### Changed

- Everybody signs in on one form. The panel opens for the role the account has.
- The lead CSV holds the leads the filters show, with the tax number, website, product and quantity.
- Settings are rebuilt into six topics. Each one is a list of rows with their current values, and every
  change opens in one side panel with one Save button.
- Questions before a change that cannot be taken back appear in PartnerType's own window, in the reader's
  language.
- The dashboard, the journal and the lists of partners, users and affiliate orders turn into cards on a
  phone. Lists name the company first and the contact person second.
- Page headings carry the same names as the menu. Leads are accepted; reported wins are confirmed.
- The sign-in page shows the vendor's name on a phone, and the page that connects an application has the
  logo and the language switch.
- A partner's lead list and sales board show the forecast commission as an amount.
- Every text of the panel, the e-mails and the notifications was read again in both languages. One thing has
  one name: in English "vendor", "sign in" and "e-mail", in Polish "lead" also as an object.
- The browser's tab names the open page and the vendor. A partner's window is headed with their name.
- The vendor's name on the sign-up and password pages opens the website from Settings › Company.

### Fixed

- A rejected lead or a lost deal frees its place in the queue: the next partner moves up and gets the share
  of the new place. Undoing the rejection or reopening the deal restores the order.
- Two firms with different tax numbers on one domain are two clients.
- The lead form recognises a client by a tax number written with dashes, spaces or "PL", and by the website
  alone. Where the vendor accepts one partner per client, it shows no place in the queue and no commission.
- The decision e-mail gives the reason or the vendor's question, the client's company and a link to the lead.
  The notification carries the same words.
- Accepting several leads at once asks first when rejected ones are among them.
- The journal keeps the tier and the tier's rate from before a change. Its entries and the CSV files are in
  the reader's language.
- Analytics of an instance with no leads show zeros.
- E-mails to partners name the sales stage and the decision in words, write amounts in the reader's
  language and show "&" in a company name as it is.
- A partner who is assigned a lead is told that it is accepted. An invitation to the team names the role
  the person is given.
- The journal shows the name of a bonus, rates and amounts in place of codes, and stage names in the
  reader's language.
- A mistyped address opens the panel in place of the browser's error page.
- The "New leads" tile on the dashboard shows only its own number. The percentage beside it described a
  different one.
- An administrator who has not turned assistants on yet is led to the switch from their profile.
- Adding a question to a form published an empty question at once. It now appears after saving.
- Company details are checked on the server, and a moderator no longer sees controls that answer with an
  error.
- Requiring a code for the whole team no longer shuts out the administrator who switches it on: their own
  code comes first.
- A sales queue with one place gave every partner a share of 0%.
- An empty number field was saved as 0, and an unknown product category was silently replaced.
- Submitting, deciding on and closing a lead no longer wait for the mail server: the mail about it
  goes out in the background.
- A message about the previous change showed on top of the bar for the ticked rows and blocked its
  buttons for a few seconds. It now shows under the page header.
- The footer of an e-mail and the note about a discount code ended with two full stops after a name such as
  "Alfa sp. z o.o.".
- Deleting an instance's data (`destroy-data`) also deletes the settings and the password of its lead
  inbox.

### Development

- The use cases played by hand before 0.3.1 are browser tests (`e2e/use-cases.spec.mjs`), and the whole
  browser suite runs on every pull request in Polish and English.
- Pull request titles follow Conventional Commits, and a check on every pull request reads them. Release
  notes group the merged pull requests by label (`.github/release.yml`); each release has a milestone.
- `AGENTS.md` tells coding agents how to ship a change and a release; `CLAUDE.md` points Claude Code to it.

## [0.3.1] - 2026-12-27

A lead inbox, a clearer panel, and fixes from whole use cases played by hand. Database migration
`0031_lead_inbox` is applied automatically on start; the inbox stays off until the operator connects
a mailbox and an administrator switches it on.

### Upgrading from 0.3.0

- Take a backup, then run `tools.instance … upgrade --image …` or `scripts/safe-update.sh`.
- Website and quantity become optional in the lead form. To keep them required, set them in
  Settings › Lead form after the update.

### Added

- Lead inbox (off by default, `docs/LEAD_INBOX.md`): a partner writes an e-mail about a client and
  finds a draft lead in the partner panel, filled in by built-in rules and, where the instance has
  one, by its AI model. The partner checks the draft and submits it. The operator connects a mailbox
  with `tools.instance … inbox` or `PARTNERTYPE_INBOX_*`; the administrator switches it on in
  Settings › Integrations.
- The producer decides where each optional field of the lead form stands (Settings › Lead form):
  required, at the start, under "Add details", or hidden. The rule holds for the form, the AI
  assistant and the lead inbox.
- Leads: a **Columns** menu with twelve columns to show or hide, remembered in the browser.

### Changed

- The lead form opens with six fields: company, tax number, contact, e-mail, product and value.
  **Website and quantity are now optional**; set them to "required" in Settings › Lead form to keep
  the previous rule. An empty quantity counts as 1.
- Settings are one list in four groups, Affiliate has three tabs (Orders, Links and codes,
  Settings), Integrations is four rows, and Commissions are three steps: to approve, to pay, paid.
- A partner's own rate and bonuses moved from Commissions to the partner's details.
- Explanations under fields are shorter, and the smallest text is 12 px with a stronger grey.
- On a phone, leads and commissions are cards instead of a table that scrolls sideways.

### Fixed

- The demo starts again after a payout was recorded or a win approved in it.
- A notification about a lead opens that lead, for the partner and the vendor alike. A submitted lead
  is on screen right after sending, and the leads on the partner's dashboard are links.
- The partner sees the vendor's question above the answer. An answered request says "Partner
  answered" on both sides (`information_answered` in the leads API) until the vendor decides.
- A partner whose account awaits approval reads that at sign-in, given the right password.
- A page outside somebody's role leads to that role's start page, and a moderator's settings list
  only what a moderator can open.
- Money: a rejected or lost lead carries no commission forecast, a payout names the bonuses in it
  (`bonus_amount` in `/api/my-earnings`), and the partner's acceptance rate counts decided leads.
- A withdrawn product can be brought back, and Affiliate › Orders shows every order when none waits
  for approval.
- Malformed input (wrong types, control characters, ids out of range) gets a clean 4xx answer on
  every route.
- An OpenAI-compatible AI server is asked without a `tools` field when there are none to offer.

## [0.3.0] - 2026-12-25

A new React interface, a FastAPI server, partner named links, discount codes, outgoing webhooks and
affiliate orders to review. Database migrations `0023_affiliate_coupons` to
`0030_default_stage_names_en` are applied automatically on start; webhooks start once an
administrator adds and switches on an address.

### Upgrading from 0.2.0

- Installations made with `tools/instance.py` or the bundled Compose files need no change of their
  own: `tools.instance … upgrade --image …` or `scripts/safe-update.sh` moves the data over.
- A Compose file of your own that names the start command must replace
  `gunicorn --config gunicorn.conf.py 'server:create_app()'` with `python uvicorn_server.py`.
- Take a backup first. Going back to 0.2.0 means restoring that backup; `scripts/safe-update.sh`
  takes one and prints the exact steps.

### Added

- Trial notice for hosted instances: `tools.instance … trial --ends DATE --billing-url URL` shows the
  administrator the last day of the trial with a link to the page where the plan is bought, and
  `trial --off` takes it away.
- Shared assistant for hosts with several instances (`tools/instance.py create --shared-ai`,
  `assistant --shared | --off`): each instance reaches one OpenAI-compatible server over its own
  internal network with its own token. A used-up monthly allowance has its own message.
- Hosting-agnostic cloud readiness (`docs/operations/CLOUD-OPERATIONS.md`):
  - S3-compatible object storage for knowledge-base files (`api/storage.py` pure-stdlib AWS SigV4,
    migration `0029_knowledge_object_storage`, `tools/migrate_knowledge_to_s3.py`, and optional
    pinned MinIO overlay `compose.cloud.yaml`), preserving legacy `BYTEA` read compatibility and
    PostgreSQL forced RLS metadata policies.
  - Configurable AI model providers (`api/agent_providers.py`) selectable via
    `PARTNERTYPE_AI_PROVIDER` between local loopback `ollama` (default), shared OpenAI-compatible
    `vllm`, and Anthropic `claude` Messages API, preserving role-scoped tools and human-confirmed
    actions across every backend.
  - Cloud liveness/readiness endpoints (`GET /healthz`, `GET /readyz` checking PostgreSQL schema
    and optional S3 reachability), unified PostgreSQL + S3 backup/verify/restore tooling
    (`tools/cloud_backup.py`, `scripts/backup.sh`, `scripts/restore.sh`), and safe update script
    (`scripts/safe-update.sh`).
- Full React 19 + TypeScript + Vite single-page application (`frontend/`, `vite.config.ts`,
  `tsconfig.json`), migrating all 22 screens (4 auth/OAuth, 7 partner portal, and 11 admin panel
  screens) onto a shared component library (`AppShell`, `DataTable`, `Modal`, `ToastProvider`,
  form controls, and `AssistantDock`), compiled in a pinned Node 26 multi-stage `Dockerfile` step
  and served under strict CSP from `/` with backwards-compatible legacy `.html` URL aliases.
  Removed legacy `pages/` HTML documents and vanilla `js/` app modules while keeping the external
  merchant storefront snippet `js/pt-ref.js`. `scripts/security-sink-audit.mjs --mode final` now
  passes with zero allowlisted or unreviewed XSS findings across the entire frontend.
- Dockerized Playwright end-to-end test suite (`./scripts/test-e2e.sh`, `compose.e2e.yaml`, `e2e/`):
  verifies the core referral funnel (partner sign-in, lead submission, acceptance, win transition,
  commission calculation, win confirmation, payout settlement, and partner earnings), affiliate
  order review (self-referral flagging, confirmed approval, and rejection), and outgoing webhook
  endpoint settings (creation, one-time secret reveal, toggle, persistence across reload, and
  deletion) in both Polish and English against an isolated throwaway PostgreSQL container.
- Outgoing webhooks follow every affiliate order to its end with three new events:
  `affiliate.conversion_rejected` for each order an administrator rejects,
  `affiliate.conversion_refunded` whenever the refunded total of an order grows (with the order
  status and the total refunded so far) and `affiliate.conversion_flagged` when an order waits in
  **To review**. The review reasons stay in the admin panel. Addresses added earlier keep their
  events; administrators tick the new ones in **Settings › Integrations › Webhooks**, labelled in
  English and Polish. `docs/WEBHOOKS.md` has an order lifecycle table and ordering guidance.
- Sales from referrals shows under each order id the link that brought it: the named link, the
  main link, a link switched off since, or "assigned by hand", in English and Polish.
- Affiliate orders to review: an order can arrive with a review reason and wait for a person. Four
  reasons exist: the buyer's e-mail matches the partner's own e-mail (the shop sends the new
  `buyer_email_sha256` field, or PartnerType reads Stripe's e-mail fields; the e-mail is compared in
  memory and kept nowhere), the third and later order from one click, a high share of fully
  refunded recent orders of the partner, and a payment within seconds of the click. Every
  administrator gets a bell notice and the audit log records `affiliate.flag`. An order to review
  is approved one at a time after a confirmation that names the reasons; bulk approval leaves it
  pending, automatic approval waits for a person, and renewals wait behind a first payment to
  review. Administrators and managers read the reasons in **Affiliate › Sales from referrals** and
  open the **To review** filter; partners see the order as waiting for approval. Switches and
  thresholds sit in **Affiliate › Settings** and all four signals are on by default. See
  `docs/AFFILIATE.md`.
- Affiliate named links: partners create and switch off their own named referral links under
  **Affiliate › My links**, and administrators create links for any active partner and switch named
  links off in **Affiliate › Partner links** (also while the programme is off), while managers read
  the full list. Each link carries a short name and an optional page in the shop (path and query
  string verified against the configured shop's scheme, host and port at save and redirect time); a
  partner's original link stays active as their **Main link** with its existing code and history.
  Administrators configure **Links per partner** (`max_links`, 1–100, default 10) in **Affiliate ›
  Settings**; lowering the limit keeps existing links active, and switching a named link off is one
  way so past clicks, orders and commission stay attached to it. Partners and staff see clicks,
  purchases, renewals, pending and approved commission per link (discount-code and manual orders
  stay in overall totals outside link rows), and download server-generated SVG and PNG QR codes for
  active links. Crawlers, link-preview fetchers, `HEAD` requests and empty `User-Agent` visits still
  reach the shop and leave no click, with the `User-Agent` read only in memory and kept nowhere.
  Per-link results are also readable through the `list_affiliate_links` tool in the AI assistant
  and MCP gateway and `GET /api/v1/affiliate/links`. Link rows live in `affiliate_links` under
  forced row-level security with a column-guard trigger, are audited on creation and switch-off,
  and names and pages are included in GDPR export and cleared on erasure. See `docs/AFFILIATE.md`
  and `docs/MCP.md`.
- Outgoing webhooks: administrators configure up to 10 public `https://` receiver addresses in
  **Settings › Integrations › Webhooks** (off by default, with a signing secret shown once, a
  synchronous test button, 30-day delivery history and manual resend, all recorded in the audit
  log). Nine events (`lead.created`, `lead.stage_changed`, `lead.won`, `lead.lost`,
  `affiliate.conversion_created`, `affiliate.conversion_approved`,
  `affiliate.conversion_reversed`, `payout.paid`, `partner.activated`) are appended in-transaction
  to a database outbox with identifiers, stages, amounts and currency only, signed with
  `PartnerType-Signature: t=...,v1=...` (matching incoming shop webhooks), delivered by a
  background worker with retries over about 45 hours, and switched off automatically after 10
  consecutive failures spanning at least 24 hours with an administrator notice and audit entry.
  Every attempt resolves and checks addresses against public IP ranges only, pins the TLS
  connection, treats redirects as failures and discards response bodies after 4 KiB. Data lives in
  `webhook_endpoints`, `webhook_events` and `webhook_deliveries` under forced row-level security.
  See `docs/WEBHOOKS.md`.
- Affiliate discount codes: the administrator assigns a discount code from the shop or from Stripe
  to a partner and can revoke it. An order that carries the code goes to that partner, also without
  a click on the partner's link, and the code wins over another partner's link; both are recorded so the
  administrator sees what happened. The generic webhook accepts an optional `coupon` field. For
  Stripe, the promotion code id of a Checkout session (webhook API `2025-01-27.acacia` or newer)
  or `metadata[pt_coupon]` selects the code. A subscription started with a code keeps its partner
  for its renewals within the configured number of months, and a revoked code text stays reserved. Partners see their codes with a copy
  button, and every order says whether a link or a code brought it. Codes live in
  `affiliate_coupons` under row-level security, are part of the GDPR export and erasure, and
  assigning and revoking are audited. See `docs/AFFILIATE.md`.
- A partner's data export lists the source of each affiliate order and subscription (attribution,
  discount code, named link, external subscription id) and carries a notice in Polish and English
  about the withheld review signals and where to complain. See `docs/AFFILIATE.md`.

### Changed

- E-mails sent by an instance use the app's current colours and typeface.
- Migrated the HTTP server from Flask and single-worker Gunicorn to FastAPI, Pydantic v2, and
  multi-worker Uvicorn ASGI (`server.py`, `uvicorn_server.py`, `api/fastapi_routes.py`,
  `api/schemas.py`), preserving every route, authentication, CSRF, MFA, rate-limit, streaming, and
  security-header contract. Assistant conversations now persist per user and role in PostgreSQL
  (`agent_conversations`, migration `0028_agent_conversations`, under forced row-level security)
  with a PostgreSQL advisory lock serialising model turns across workers.
- The MCP tool `list_affiliate_orders` returns `is_renewal`, `attribution`, `link_id` and
  `link_name` for every order, with the same keys for administrator, manager and partner tokens.
- An order an administrator assigns by hand is checked for review reasons at that moment with the
  same switches as a shop order. When the partner's recent orders were often refunded, the order
  waits in **To review**, the administrator who assigned it reads the reason in a message, and the
  other administrators get the bell notice. The self-referral check runs when an order arrives. See
  `docs/AFFILIATE.md`.
- The answer of `POST /api/affiliate/conversions/{id}/assign` lists the review reasons of the order
  in a `flags` field, an empty list when the order has none. The route stays administrator-only.
- Orders and subscriptions keep the click id as plain text and have no foreign key to the click, so
  a renewal is recorded, and the shop gets its success answer, after the click was deleted. The
  guide records the decision and tests keep it. See `docs/AFFILIATE.md`.

### Fixed

- The change history reads as text: kinds of records have names, products, stages, tiers and bonuses
  are described by their fields and values, and a won lead shows its stage and rate in the reader's
  language.
- The default lead stages have English names in the English interface
  (`0030_default_stage_names_en`); stages with a name of their own keep it.
- The two-step sign-in screen puts the cursor in the code field, says that a backup code works too
  and asks for a code when the field is empty.
- The server creates the configured S3 bucket on start when it is missing, so the first file added to
  the knowledge base is saved on a new object storage too.
- On a phone, long page titles wrap to a second line and wide tables slide inside their card.
- The commissions card on the dashboard opens the tab with partner rates, partner revenue counts won
  deals only, and the question before confirming wins states their number and amount.
- `scripts/safe-update.sh` prints rollback steps that fit the backup it took. Its own database dump is
  now `pre-update-*.sql.gz`, recreates the whole database when loaded, and, like the archives of
  `scripts/backup.sh`, is readable by its owner only.
- `scripts/restore.sh` loads a backup completely or leaves the database as it was, and asks for an
  empty database when the target already has tables.
- The Settings screen edits lead stages, lead and registration fields, partner tiers and bonus
  definitions again, and shows company details, partner links, the company logo and plugin options.
  The second-factor requirement, the review deadline and the duplicate queue are saved under the
  names the API reads.
- The leads screens work in full again. Producers page, sort and filter the list on the server, open
  it from dashboard and notification links, decide from the row or for many leads at once, ask for
  named missing details, correct the commission rate or amount, review a settlement and reopen a
  closed lead, and assign a lead with every field the API needs.
- Partners get back the sales board with drag and drop, the registration table with answers to the
  producer, and lead details with editing, commission state and queue position.
- The new-lead form warns about duplicates, previews the commission with the queue share, and sends
  number and yes/no answers to the producer's own questions as such.
- Comments support internal notes and deleting, in both panels.
- The Partners screen shows every account with its state, including invitations and registrations
  waiting for approval, and accepts, rejects, restores or deactivates it. Partner details are back,
  with sales figures, leads per stage, rate, tier, contact and editing, and an invitation shows its
  link together with whether the e-mail went out.
- Commissions has the Partner rates tab again: tiers, percentage bonuses with a value of their own,
  cash awards, changes for many partners at once and the list of accrued commissions. An
  administrator can take back a cash award that has not been paid out.
- The profile shows the QR code for two-factor sign-in, the number of backup codes left, the partner
  tiers and the note for staff. Changing the password asks for it twice and then for a new sign-in.
- The second-factor hint in Settings says that the requirement covers administrators too.
- Pages become visible once the React application has mounted, and shared cards, buttons and logos
  follow the product stylesheet.
- The bell notice a partner gets when an affiliate order is approved shows the commission with the
  order's currency code, for example `14 PLN`, in the reader's own number format.
- A partner's data export keeps review reasons with staff in audit entries as well, also when an
  order id holds the partner's e-mail address, and leaves shop values that hold an `@` empty. The
  export's affiliate audit entries cover the partner's own orders only, so an order id that holds
  the partner's address keeps another partner's order, id and commission out of the export. In
  notification texts and in the details of affiliate audit entries, every e-mail address other than
  the partner's own reads `[e-mail]`.
- The page frame of the React panels has its phone menu, remembered menu width, grouped entries and
  saved theme from the first paint again. Notifications open translated and lead to the right screen,
  the assistant shows its proposals as confirmation cards, and registration, invitation, password
  reset and team screens check, explain and report every step. The new-partner notification leads to
  Partners. Dates and ages read the server's times as UTC on every screen.
- The audit log lists who changed what and when again, with filters and pages, and personal data of
  one e-mail address can be exported, or erased after a preview and a confirmation.
- The affiliate screens show orders to review with their reasons, discount codes, partner links with
  their results, the shop connection and every programme setting; partners see their link limit,
  codes and commission per link. Webhook history shows event, result, reason and attempts.
- Integrations have their switches, connection address, connected applications, API keys, data scope,
  limits, call log and usage back, and the consent page shows its safety warnings.
- The knowledge base shows space used and new documents, and downloads work for producers too.
- The dashboards and analytics show the same figures, charts, ranking and quick decisions as before
  the React rebuild, and links from them open the matching list. Partners see where the money for
  each lead stands.
- The assistant's texts fit every AI provider, a team member's accepted invitation is no longer
  announced as a partner's, the sign-in page has its logo in the dark theme, and the profile form
  keeps what is being typed when the account is read again.

## [0.2.0] - 2026-12-01

Recurring affiliate commission. Database migrations `0021_affiliate_subscriptions` and
`0022_affiliate_conv_sub_ref` are applied automatically on start; the new setting is off (0 months)
until an administrator turns it on.

### Added

- Affiliate recurring commissions: an administrator can set how many months (0–60, 0 by default,
  with a 3-day calendar grace period) a partner earns commission on paid subscription renewals.
  Subscriptions are tracked in `affiliate_subscriptions` (under row-level security and included in
  GDPR exports) for both the generic webhook (optional `subscription_id` on `order.paid`, including
  free-trial starts) and Stripe (`invoice.paid` with `billing_reason = subscription_cycle` across
  pre-`2025-03-31.basil` and `2025-03-31.basil` payload shapes, checking window eligibility against
  the invoice `created` time, ignoring mid-cycle `subscription_update` invoices, and deduplicating
  first payments and free trials). Assigning an unattributed first subscription payment records the
  subscription so future renewals go to that partner. Renewals are marked in the admin sales list
  and on the partner's referral card, where initial/one-time purchases and renewals are counted
  separately while pending and approved commission totals include both. Saving affiliate settings
  refreshes the admin sales list immediately; switching renewals off, deactivating a partner, or
  cancelling/fully refunding/rejecting/reversing the first subscription payment stops new renewals
  and blocks approval of pending ones (while partial refunds on the first payment and free trials
  remain unaffected), and Stripe subscription orders and renewals stay manual-approval only. See
  `docs/AFFILIATE.md`.
- AI assistant: the administrator can ask it to change how many units (for example licences) an
  open lead covers. The card shows the new quantity, the value recalculated from the deal's price
  per unit, the expected commission and, if asked, the new sales stage; nothing changes until the
  administrator confirms it.

### Changed

- The read-only team role is now called "Viewer" ("Przeglądający" in Polish), formerly "Observer".

## [0.1.0] - 2026-11-06

First public release.

### Added

- Partner portal and vendor dashboard: lead registration with duplicate checks and a client queue,
  custom deal stages, partner tiers, commission rules, bonuses, commissions and payouts.
- Local AI assistant (Ollama) that proposes changes; every write needs a separate human
  confirmation.
- Read-only API gateway: MCP endpoint (`/mcp`) with OAuth 2.1 for Claude, and REST `/api/v1` with API
  keys, field scopes, rate limits and a call log.
- Plugins ("blocks") for process-specific features.
- Knowledge base: the vendor's administrators and managers add PDF, Word, Excel, PowerPoint, PNG
  and JPG documents (up to 10 MB each, recognised by their bytes); every signed-in account,
  partners included, lists, searches and downloads them from a new Knowledge base page. The files
  live in PostgreSQL behind row-level security, so backups cover them; the operator sets the
  space per instance with `tools/instance.py knowledge-quota` (1024 MB by default). See
  `docs/KNOWLEDGE_BASE.md`.
- Operator tooling: an isolated Docker Compose project per installation, encrypted backups, restore
  drill and an optional public HTTPS proxy (Let's Encrypt).
- One-command local demo (`compose.demo.yaml`).
- English and Polish interface. The first visit follows the browser's language (anything the app
  does not speak gets English); the language switch is remembered. Server messages, e-mails and
  the assistant's answers follow the same choice.
- Community translations: a language is two JSON files (`locales/<code>.json`,
  `api/locale/<code>.json`) and no code. See `TRANSLATING.md`; `python3 -m tools.i18n_coverage`
  shows how complete each language is.
- Affiliate programme (off by default): each partner gets a personal referral link to the
  vendor's shop; the shop reports paid orders with a signed webhook (generic HMAC, or Stripe
  Checkout), and an approved order becomes the partner's won lead, so its commission follows the
  existing rules and reaches Payouts. Orders wait for the administrator's approval (optionally
  automatic after a refund window); refunds before and after approval are handled, and an unpaid
  commission of a refunded order can be reversed. A consent-first snippet for the shop, no buyer
  data stored. See `docs/AFFILIATE.md`.

### Changed

- Environment variables are renamed from `PARTNERHUB_*` to `PARTNERTYPE_*`. The old names still
  work and log one deprecation warning line.
- Mail has no default sender address any more: with a mail host but no `PARTNERTYPE_SMTP_FROM`,
  nothing is sent and the log says why.

### Security

- PostgreSQL row-level security (migration `0016_row_level_security`): the database itself refuses
  to show a partner other partners' leads, comments, payouts, bonuses, notifications or accounts,
  even if an application query forgets its filter. Partners never see internal comments. The vendor
  and their team keep the full view. Without a user or system context, protected tables return
  nothing.
- Partners see the vendor's staff accounts only as name, e-mail and role (migration
  `0017_staff_directory`); password hashes, second-factor data and other private fields of staff
  are out of reach of a partner context, even with raw SQL.
- Affiliate tables (migration `0018_affiliate`) are under row-level security: a partner sees only
  their own referral link, clicks and orders; the shop's signing secrets are readable by the instance
  and the administrator only, and are stored encrypted.
- A partner who opens another partner's lead by its number now gets 404 (not found) instead of
  403, so the response does not reveal that the lead exists.
- Security review of the whole codebase before release: every critical finding and all but one
  warning fixed, each with a regression test. Open: an attacker who knows an e-mail address can
  lock that account's password sign-in for 15 minutes (a password reset still works).
