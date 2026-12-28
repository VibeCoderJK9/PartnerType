# Contributing to PartnerType

Thank you for helping. Bug reports, fixes, documentation, translations and new plugins ("blocks") are
all welcome. To translate PartnerType into your language, follow [TRANSLATING.md](TRANSLATING.md).

## Before you start

- **Security problems:** do not open a public issue; follow [SECURITY.md](SECURITY.md).
- **Bigger changes:** open an issue first so we can agree on the approach before you write code.
- **Architecture rules:** read [ARCHITECTURE.md](ARCHITECTURE.md) before changing the code.

## Run it locally

The fastest way to see the app:

```sh
docker compose -f compose.demo.yaml up --build
```

Then open http://localhost:8000. The demo accounts are printed in the log.

## Run the tests

Requirements: Docker with Compose v2, Python 3.12, Node.js 26.

```sh
pip install -r requirements-dev.txt
npm ci
npm run typecheck                                # TypeScript strict check
npm run build                                    # Vite React production bundle
./run-tests.sh                                   # backend (Docker + throwaway PostgreSQL) and frontend
python -m pytest tests_operations -o addopts=''  # operator tooling
node scripts/security-sink-audit.mjs             # frontend XSS/HTML-sink gate (React/TS + legacy)
./scripts/test-e2e.sh                            # browser end-to-end suite (Docker + Playwright)
./scripts/test-e2e.sh --project=pl               # the same in one language, as GitHub runs it
```

All of these run in CI on every pull request and must pass. While you work, run only the tests
you touched: `./scripts/test-focused.sh api/tests/unit/test_users.py`.

## Rules for code

- **Every fix and feature comes with a test.** A bug fix needs a regression test that fails without
  the fix.
- **Permissions are checked on the server.** The UI may hide a button, but the API must refuse the
  action for a role that may not do it.
- **Text typed by people is rendered with `textContent`, never `innerHTML`.** New HTML sinks need a
  review entry in `security-sink-allowlist.json`.
- **SQL uses parameters only.** Never build SQL from user input.
- **The AI proposes, a human confirms.** Anything the AI assistant changes goes through a separate
  confirmation click (see ARCHITECTURE.md).
- **Database changes go through Alembic migrations** in `migrations/versions/`, with one head.
- Comments describe behaviour in plain English. User-facing text goes into the locale files, never
  into code: add the key to `locales/en.json` and `locales/pl.json` (screens) or wrap the English in
  `t()` and add the Polish to `api/locale/pl.json` (server). See [TRANSLATING.md](TRANSLATING.md).

## Pull requests

Working with an AI coding agent? It follows [AGENTS.md](AGENTS.md), the short version of this page.

1. Fork, create a branch, make focused commits.
2. Run the tests above.
3. Open a pull request and fill in the template.

### Titles

Pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):
`type(scope): summary`, in lower case, without a full stop. A check on every pull request reads the title.
Pull requests are squash-merged, so the title becomes the commit on `main`.

| Type | Use it for |
|---|---|
| `feat` | a new feature or capability |
| `fix` | a bug fix |
| `docs` | README, guides, changelog |
| `refactor` | the same behaviour, different code |
| `perf` | faster or lighter |
| `test` | tests only |
| `build` | dependencies, Docker, the build |
| `ci` | GitHub workflows |
| `chore` | releases and housekeeping |

The scope names the area, for example `leads`, `affiliate`, `webhooks`, `assistant`, `settings`, `ui`,
`api`, `i18n`, `cloud` or `deps`. Examples: `feat(leads): lead inbox turns partners' e-mails into draft
leads`, `fix(ui): stop message timers when the screen closes`.

Each pull request also gets one category label (`feature`, `bug`, `security`, `documentation`,
`dependencies`, `refactor`, `ci`, `test`) and the milestone of the release it goes into, such as `v0.3.2`.

## Releases

Versions follow `MAJOR.MINOR.PATCH`. Every merged change goes under `## [Unreleased]` in
[CHANGELOG.md](CHANGELOG.md) until the release.

1. Open `chore(release): vX.Y.Z`: move the Unreleased entries under `## [X.Y.Z] - YYYY-MM-DD` and set
   `version` in `package.json`.
2. After the merge, tag the merge commit `vX.Y.Z` and publish a GitHub release named `vX.Y.Z`:
   a short Highlights section, an upgrade note, then GitHub's generated list of pull requests, grouped by
   [.github/release.yml](.github/release.yml).
3. Close the `vX.Y.Z` milestone and open the next one.

By contributing you agree that your contribution is licensed under the
[GNU Affero General Public License v3.0](LICENSE), the licence of this project.
