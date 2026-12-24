"""Operational invariants for the Dockerized Playwright E2E safety net."""

import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_e2e_compose_uses_tmpfs_postgres_and_pinned_playwright_image():
    compose = (ROOT / "compose.e2e.yaml").read_text()
    dockerfile_e2e = (ROOT / "Dockerfile.e2e").read_text()
    pkg = json.loads((ROOT / "package.json").read_text())

    pw_version = pkg["devDependencies"]["@playwright/test"]
    assert re.fullmatch(r"\d+\.\d+\.\d+", pw_version), f"Expected exact Playwright version, got {pw_version!r}"
    assert f"mcr.microsoft.com/playwright:v{pw_version}-noble" in dockerfile_e2e
    assert f"@playwright/test@{pw_version}" in dockerfile_e2e
    assert ":latest" not in compose and ":latest" not in dockerfile_e2e
    assert "tmpfs:" in compose and "/var/lib/postgresql/data" in compose
    assert "PARTNERTYPE_BASE_URL: http://e2e-app:8000" in compose
    assert "init: true" in compose
    assert "shm_size:" in compose


def test_e2e_runner_script_is_executable_and_cleans_up_volumes():
    runner = ROOT / "scripts/test-e2e.sh"
    assert runner.is_file()
    assert os.access(runner, os.X_OK), "scripts/test-e2e.sh must be executable"
    text = runner.read_text()
    assert "compose.e2e.yaml" in text
    assert "down --volumes" in text
    assert "trap cleanup EXIT" in text


def test_release_image_excludes_e2e_directory():
    dockerfile = (ROOT / "Dockerfile").read_text()
    stages = dict(re.findall(r"(?ms)^FROM \S+ AS (\S+)\n(.*?)(?=^FROM |\Z)", dockerfile))
    runtime = stages["runtime"]
    assert "e2e" not in runtime
    assert "playwright" not in runtime.lower()
