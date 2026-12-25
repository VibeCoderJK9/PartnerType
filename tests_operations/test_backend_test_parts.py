"""Splitting the backend suite for CI must never lose a test file."""
import subprocess
import sys
from pathlib import Path

import pytest

from tools import test_parts

ROOT = Path(__file__).resolve().parents[1]
EVERY_FILE = sorted(p.relative_to(ROOT).as_posix() for p in (ROOT / "api/tests").rglob("test_*.py"))


def _workflow():
    return (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")


@pytest.mark.parametrize("parts", [1, 2, 6, 13])
def test_every_test_file_is_in_exactly_one_part(parts):
    split = [test_parts.files(n, parts) for n in range(1, parts + 1)]

    assert sorted(name for part in split for name in part) == EVERY_FILE
    assert all(split)


def test_the_parts_are_of_similar_size():
    sizes = [sum(test_parts.weight(ROOT / name) for name in test_parts.files(n, 6)) for n in range(1, 7)]

    assert max(sizes) <= 1.2 * min(sizes)


@pytest.mark.parametrize("part", ["0/6", "7/6", "1/0", "1", "a/b", "1/500"])
def test_an_impossible_part_is_an_error_and_not_an_empty_run(part):
    done = subprocess.run([sys.executable, "-m", "tools.test_parts", part],
                          cwd=ROOT, capture_output=True, text=True)

    assert done.returncode != 0
    assert done.stdout == ""


def test_ci_runs_every_part_and_the_required_check_waits_for_all_of_them():
    workflow = _workflow()

    assert "part: [1, 2, 3, 4, 5, 6]" in workflow
    assert "./scripts/test-postgres.sh ${{ matrix.part }}/6" in workflow
    required = workflow.split("name: Backend tests (PostgreSQL)\n", 1)[1].split("\n  frontend:", 1)[0]
    assert "needs: backend-parts" in required
    # Without always() a failed part would skip this job, and GitHub counts a
    # skipped required check as passed.
    assert "if: always()" in required
    assert '[ "${{ needs.backend-parts.result }}" = success ]' in required
    assert "coverage report" in required
