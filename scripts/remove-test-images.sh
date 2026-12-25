#!/bin/sh
# Remove the images one local test run built. `docker compose down --rmi local` keeps them when the
# tests ran through `compose run --rm`, because no container of that service is left to name them.
#
#   ./scripts/remove-test-images.sh ph-tests-1700000000-123
set -eu
PROJECT="${1:-}"
case "$PROJECT" in
    ph-tests-*|ph-focus-*|ph-e2e-*) ;;
    *) echo "Not a test run: '$PROJECT'" >&2; exit 2 ;;
esac
for IMAGE in $(docker images -q --filter "label=com.docker.compose.project=$PROJECT"); do
    docker image rm "$IMAGE" >/dev/null || true
done
