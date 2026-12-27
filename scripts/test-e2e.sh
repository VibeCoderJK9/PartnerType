#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

# Optional external target mode: ./scripts/test-e2e.sh --url http://127.0.0.1:8002 [playwright args...]
# Runs inside the pinned Playwright container so host Node/browser versions never drift.
# When targeting localhost/127.0.0.1, a local loopback bridge forwards to host.docker.internal
# so the browser sends the exact Origin expected by the demo server's CSRF guard.
if [ "${1:-}" = "--url" ]; then
  shift
  TARGET_URL="${1:?missing URL after --url}"
  shift
  E2E_PROJECT="ph-e2e-url-$(date +%s)-$$"
  cleanup_url() { docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml down --remove-orphans >/dev/null 2>&1 || true; ./scripts/remove-test-images.sh "$E2E_PROJECT" || true; }
  trap cleanup_url EXIT INT TERM
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml build e2e
  mkdir -p playwright-report
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml run --rm --no-deps \
    --entrypoint sh \
    -v "$PWD/playwright-report:/e2e/playwright-report" \
    -e E2E_BASE_URL="$TARGET_URL" \
    e2e -c '
      set -eu
      BRIDGE_PID=""
      cleanup_bridge() { [ -n "$BRIDGE_PID" ] && kill "$BRIDGE_PID" 2>/dev/null || true; }
      trap cleanup_bridge EXIT INT TERM
      PORT=$(node -e "const u = new URL(process.env.E2E_BASE_URL); if (u.hostname === \"127.0.0.1\" || u.hostname === \"localhost\") console.log(u.port || (u.protocol === \"https:\" ? 443 : 80));")
      if [ -n "$PORT" ]; then
        node -e "
          const net = require(\"net\");
          const port = Number(process.argv[1]);
          const srv = net.createServer((s) => {
            const u = net.connect(port, \"host.docker.internal\");
            s.pipe(u); u.pipe(s);
            s.on(\"error\", () => u.destroy());
            u.on(\"error\", () => s.destroy());
          });
          srv.listen(port, \"127.0.0.1\");
        " "$PORT" &
        BRIDGE_PID=$!
        sleep 0.2
      fi
      npx playwright test "$@"
    ' -- "$@"
  exit $?
fi

E2E_PROJECT="ph-e2e-$(date +%s)-$$"
cleanup() { docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml down --volumes --remove-orphans >/dev/null 2>&1 || true; ./scripts/remove-test-images.sh "$E2E_PROJECT" || true; }
trap cleanup EXIT INT TERM

if [ "$#" -gt 0 ]; then
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml build db app e2e
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml up -d db app
  # Screenshots and traces of a failed test stay in .artifacts/e2e.
  mkdir -p .artifacts/e2e
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml run --rm \
    -v "$PWD/.artifacts/e2e:/e2e/test-results" e2e "$@"
else
  docker compose -p "$E2E_PROJECT" -f compose.e2e.yaml up --build --abort-on-container-exit --exit-code-from e2e
fi
