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


def _run_safe_update(tmp_path, **environment):
    """Run the update with stand-ins for docker and curl; the app never becomes ready."""
    programs = tmp_path / "bin"
    programs.mkdir()
    for name, body in {
        "docker": 'echo "docker $*" >> "$CALLS"\ncase "$*" in *pg_dump*) echo "-- dump";; esac\n',
        "curl": "exit 22\n",
        "python3": 'echo "python3 $*" >> "$CALLS"\n',
        "sleep": "",
    }.items():
        program = programs / name
        program.write_text("#!/bin/sh\n" + body)
        program.chmod(0o755)
    clean = {key: value for key, value in os.environ.items() if not key.endswith("DATABASE_URL")}
    result = subprocess.run(
        ["bash", str(ROOT / "scripts" / "safe-update.sh"), "--project", "demo"],
        env={**clean, "PATH": f"{programs}:{os.environ['PATH']}", "CALLS": str(tmp_path / "calls"),
             "PARTNERTYPE_BACKUP_DIR": str(tmp_path / "backups"), "PARTNERTYPE_READY_TIMEOUT": "1", **environment},
        capture_output=True, text=True, check=False)
    return result, (tmp_path / "calls").read_text()


def test_failed_update_prints_a_rollback_that_fits_the_backup_it_took(tmp_path):
    result, calls = _run_safe_update(tmp_path)

    assert result.returncode == 1
    backup, = (tmp_path / "backups").iterdir()
    assert backup.name.endswith(".sql.gz")
    assert backup.stat().st_mode & 0o077 == 0
    # The dump recreates the whole database, so tables added by the update go too.
    assert "--clean --if-exists --create" in calls
    steps = result.stderr
    assert "restore.sh" not in steps
    assert steps.index("stop app") < steps.index(f"gzip -dc {backup}") < steps.index("Check out the previous version")
    assert "psql -v ON_ERROR_STOP=1" in steps


def test_failed_update_with_a_database_address_points_to_the_restore_script(tmp_path):
    result, _ = _run_safe_update(tmp_path, DATABASE_URL="postgresql://db.example/partnertype")

    assert result.returncode == 1
    assert "./scripts/restore.sh" in result.stderr
    assert "empty database" in result.stderr
    assert "gzip -dc" not in result.stderr


def test_backup_scripts_keep_their_files_private():
    for rel in ("scripts/backup.sh", "scripts/safe-update.sh"):
        assert "umask 077" in (ROOT / rel).read_text(encoding="utf-8"), rel
