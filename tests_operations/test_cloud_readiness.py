"""Operational tests for cloud-readiness scripts, compose overlay, and docs."""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_compose_cloud_pins_minio_digest_and_binds_loopback():
    text = (ROOT / "compose.cloud.yaml").read_text(encoding="utf-8")
    assert ":latest" not in text
    assert re.search(r"image:\s+\S+@sha256:[0-9a-f]{64}", text)
    assert '"127.0.0.1:9000:9000"' in text
    assert '"127.0.0.1:9001:9001"' in text
    assert "PARTNERTYPE_S3_ENDPOINT" in text
    assert "PARTNERTYPE_S3_BUCKET" in text


def test_backup_restore_and_safe_update_scripts_are_valid_strict_bash():
    for rel in ("scripts/backup.sh", "scripts/restore.sh", "scripts/safe-update.sh"):
        script = ROOT / rel
        assert script.is_file(), rel
        assert os.access(script, os.X_OK), f"{rel} must be executable"
        text = script.read_text(encoding="utf-8")
        assert "set -euo pipefail" in text, rel
        check = subprocess.run(["bash", "-n", str(script)], capture_output=True, text=True, check=False)
        assert check.returncode == 0, f"{rel}: {check.stderr}"


def test_cloud_operations_docs_cover_probes_storage_ai_and_backups():
    doc = (ROOT / "docs" / "operations" / "CLOUD-OPERATIONS.md").read_text(encoding="utf-8")
    for token in (
        "/healthz",
        "/readyz",
        "PARTNERTYPE_S3_ENDPOINT",
        "PARTNERTYPE_S3_BUCKET",
        "PARTNERTYPE_AI_PROVIDER",
        "ollama",
        "vllm",
        "claude",
        "tools.cloud_backup",
        "scripts/safe-update.sh",
    ):
        assert token in doc, f"Missing {token} in CLOUD-OPERATIONS.md"
