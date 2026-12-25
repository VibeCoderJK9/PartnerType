"""Multi-worker Uvicorn ASGI entrypoint for PartnerType.

Assistant conversations are stored in PostgreSQL, so running multiple worker
processes is safe. Access logging stays off because invitation and reset URLs
can carry bearer tokens.
"""
import os

import uvicorn

from api import storage


def worker_count() -> int:
    raw = os.environ.get("PARTNERTYPE_WORKERS", "2")
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError("PARTNERTYPE_WORKERS must be an integer between 1 and 16") from exc
    if not 1 <= value <= 16:
        raise ValueError("PARTNERTYPE_WORKERS must be between 1 and 16")
    return value


def main():
    # Before the workers exist, so it happens once.
    storage.prepare_bucket()
    uvicorn.run(
        "server:create_app",
        factory=True,
        host=os.environ.get("PARTNERTYPE_HOST", "0.0.0.0"),
        port=int(os.environ.get("PORT", "8000")),
        workers=worker_count(),
        # URLs can carry invitation and password-reset tokens.
        access_log=False,
        # Stays above AGENT_REQUEST_BUDGET_SECONDS in api/agent.py.
        timeout_graceful_shutdown=210,
    )


if __name__ == "__main__":
    main()
