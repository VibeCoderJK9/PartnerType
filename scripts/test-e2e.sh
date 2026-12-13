#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

# Optional external target mode: ./scripts/test-e2e.sh --url http://127.0.0.1:8002 [playwright args...]
if [ "${1:-}" = "--url" ]; then
  shift
  TARGET_URL="${1:?missing URL after --url}"
  shift
  if [ -z "${PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:-}" ] \
     && [ ! -d "${HOME}/Library/Caches/ms-playwright" ] \
     && [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
    export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  fi
  E2E_BASE_URL="$TARGET_URL" exec npx playwright test "$@"
fi

E2E_PROJECT="ph-e2e-$(date +%s)-$$"
cleanup() { docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml down --volumes --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

if [ "$#" -gt 0 ]; then
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml build db app e2e
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml up -d db app
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml run --rm e2e "$@"
else
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml up --build --abort-on-container-exit --exit-code-from e2e
fi
