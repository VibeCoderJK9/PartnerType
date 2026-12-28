# PartnerType: instructions for coding agents

Read this before you change, merge or release anything here with an AI agent (Claude Code, Codex,
Gemini, Cursor and others). People are welcome to read it too. Details live in
[CONTRIBUTING.md](CONTRIBUTING.md); this page is the short version an agent follows every time.

## Before you start

1. `git fetch` and look at `git status`, `git log` and the open pull requests. Another agent may be
   working in a different folder of the same repository.
2. Start every change on a fresh branch from `origin/main`, one branch per pull request:
   `feat/…`, `fix/…`, `docs/…`, `test/…`, `ci/…`, `chore/…`.

## Shipping a change

Every change reaches `main` through a pull request. Nobody pushes to `main` directly, and the history
of `main` is never rewritten or force-pushed.

1. **Tests.** Run what the change touches: `./run-tests.sh`, one part of the backend suite with
   `./scripts/test-postgres.sh N/6`, or the browser suite with `./scripts/test-e2e.sh`.
2. **Changelog.** Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md), in the right
   section (`Added`, `Changed`, `Fixed`, `Security`, `Development`). Write it for the people who run
   PartnerType: what they see now.
3. **Title.** The pull request title, and so the squashed commit on `main`, follows Conventional
   Commits: `type(scope): summary`, lower case, no full stop. A check on every pull request reads it.

   | Type | For |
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

   Scopes name the area: `leads`, `affiliate`, `webhooks`, `assistant`, `settings`, `ui`, `api`,
   `emails`, `i18n`, `cloud`, `deps`, `demo`, `e2e`. Examples:
   `feat(leads): lead inbox turns partners' e-mails into draft leads`,
   `fix(emails): end a sentence with one full stop after a company name`.
4. **Label.** Exactly one category label: `feature`, `bug`, `security`, `documentation`,
   `dependencies`, `refactor`, `ci` or `test`. Add `skip-changelog` to release pull requests. The label
   decides the section of the release notes ([.github/release.yml](.github/release.yml)).
5. **Milestone.** The milestone of the next release, named after its version (for example `v0.3.2`).
   Open milestones list the releases still to come.
6. **Body.** The template's two sections: what and why, and how it was tested. No tool attribution
   lines (`Co-Authored-By`, "Generated with …") in commits or pull requests.
7. **Merge.** Squash-merge once every check on GitHub is green. The branch is deleted on merge.

## Releasing a version

Releases are rarer than pull requests: changes collect under `Unreleased` until the maintainer asks
for a release. Propose a number from this table; the maintainer decides it.

| What changed since the last release | Number after 0.3.1 |
|---|---|
| fixes only | 0.3.1.1 |
| something large | 0.3.2 |
| something new and large | 0.4.0 |
| 1.0.0 | only with the maintainer's explicit approval |

Tagging and publishing a release always waits for the maintainer's yes. Then:

1. Open `chore(release): vX.Y.Z` with labels `release` and `skip-changelog`: move the Unreleased
   entries under `## [X.Y.Z] - YYYY-MM-DD` (the day of the release), add a one-paragraph summary and an
   "Upgrading from …" note, and set `version` in `package.json`.
2. After the merge, tag the merge commit `vX.Y.Z` and publish a GitHub release:
   - **name:** `vX.Y.Z` (the bare tag, as every earlier release),
   - **body:** `## Highlights` with one sentence and the main points, the upgrade note, a link to the
     changelog at the tag, then GitHub's generated `## What's Changed` list and the
     `**Full Changelog**: …/compare/vPREVIOUS...vX.Y.Z` line.
3. Close the `vX.Y.Z` milestone and open the next one.
4. Update the README screenshots and the website when the release changes what people see.

## Code rules

The rules for code (permissions on the server, no user text in `innerHTML`, texts in the locale
files, Alembic migrations, tests for every fix) are in [CONTRIBUTING.md](CONTRIBUTING.md#rules-for-code)
and the pull request template. The architecture is described in [ARCHITECTURE.md](ARCHITECTURE.md).
