"""A local test run builds its own images; the scripts take them away with everything else."""
import os
import re
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
REMOVER = ROOT / "scripts/remove-test-images.sh"
SCRIPTS = ("test-postgres.sh", "test-focused.sh", "test-e2e.sh")


def _run(tmp_path, project, images):
    """Runs the remover with a stand-in docker that lists `images` and records every call."""
    log = tmp_path / "calls"
    docker = tmp_path / "docker"
    docker.write_text(
        '#!/bin/sh\necho "$*" >> "%s"\n[ "$1" = images ] && printf "%%b" "%s"\nexit 0\n'
        % (log, "".join(f"{image}\\n" for image in images))
    )
    docker.chmod(0o755)
    env = {**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}"}
    done = subprocess.run([str(REMOVER), project], env=env, capture_output=True, text=True, timeout=20)
    return done, log.read_text().splitlines() if log.exists() else []


def test_only_the_images_of_the_given_run_are_removed(tmp_path):
    done, calls = _run(tmp_path, "ph-tests-1-2", ["aaa", "bbb"])

    assert done.returncode == 0, done.stderr
    assert calls[0] == "images -q --filter label=com.docker.compose.project=ph-tests-1-2"
    removed = [word for call in calls[1:] for word in call.split()[2:]]
    assert all(call.startswith("image rm ") for call in calls[1:])
    assert removed == ["aaa", "bbb"]


def test_a_run_that_built_nothing_removes_nothing(tmp_path):
    done, calls = _run(tmp_path, "ph-tests-1-2", [])

    assert done.returncode == 0, done.stderr
    assert len(calls) == 1


@pytest.mark.parametrize("project", ["", "partnertype-demo", "ph-development-film"])
def test_a_project_that_is_not_a_test_run_is_refused(tmp_path, project):
    done, calls = _run(tmp_path, project, ["aaa"])

    assert done.returncode != 0
    assert calls == []


@pytest.mark.parametrize("name", SCRIPTS)
def test_every_cleanup_also_removes_the_images(name):
    text = (ROOT / "scripts" / name).read_text()
    cleanups = re.findall(r"^\s*cleanup\w*\(\) \{ docker compose .*$", text, re.M)

    assert cleanups
    for line in cleanups:
        project = re.search(r"docker compose -p (\"\$\w+\")", line).group(1)
        assert f"./scripts/remove-test-images.sh {project}" in line.split(" down ", 1)[1], line
