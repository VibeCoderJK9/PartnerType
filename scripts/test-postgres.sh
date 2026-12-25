#!/bin/sh
# Run the backend tests against a throwaway PostgreSQL.
#
#   ./scripts/test-postgres.sh        the whole suite, with the coverage gate
#   ./scripts/test-postgres.sh 2/6    part 2 of 6; the coverage data is written
#                                     to .artifacts/coverage-2 and the gate is
#                                     left to whoever combines the parts
set -eu
cd "$(dirname "$0")/.."
TEST_PROJECT="ph-tests-$(date +%s)-$$"
cleanup() { docker compose -p "$TEST_PROJECT" -f compose.test.yaml down --volumes; ./scripts/remove-test-images.sh "$TEST_PROJECT" || true; }
trap cleanup EXIT INT TERM
if [ $# -eq 0 ]; then
    docker compose -p "$TEST_PROJECT" -f compose.test.yaml up --build --abort-on-container-exit --exit-code-from tests
    exit
fi
FILES=$(python3 -m tools.test_parts "$1")
mkdir -p .artifacts
chmod 777 .artifacts
# The file names come from the repository and hold no spaces.
# shellcheck disable=SC2086
docker compose -p "$TEST_PROJECT" -f compose.test.yaml run --build --rm -T \
    -v "$PWD/.artifacts:/artifacts" -e COVERAGE_FILE="/artifacts/coverage-${1%%/*}" \
    tests python -m pytest --cov-fail-under=0 --cov-report= $FILES
