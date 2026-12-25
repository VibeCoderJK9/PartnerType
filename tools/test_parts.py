"""Split the backend test files into parts that CI runs side by side.

    python -m tools.test_parts 2/6

prints the files of part 2 of 6, one per line. Whole files are dealt out,
largest first, each to the part that has the fewest tests so far, so the parts
are of similar size and every file belongs to exactly one of them.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS = ROOT / "api" / "tests"


def weight(path: Path) -> int:
    """The number of test functions in a file, at least one."""
    return max(1, len(re.findall(r"^\s*(?:async )?def test_", path.read_text(encoding="utf-8"), re.M)))


def files(part: int, parts: int) -> list:
    """The test files of one part, counted from 1, as paths from the repository root."""
    everything = sorted(TESTS.rglob("test_*.py"))
    if not 1 <= part <= parts <= len(everything):
        raise ValueError(f"There is no part {part} of {parts}")
    loads = [0] * parts
    chosen = []
    for size, name in sorted(((weight(p), p.relative_to(ROOT).as_posix()) for p in everything),
                             key=lambda item: (-item[0], item[1])):
        lightest = loads.index(min(loads))
        loads[lightest] += size
        if lightest == part - 1:
            chosen.append(name)
    return sorted(chosen)


def main(argv: list) -> int:
    match = re.fullmatch(r"(\d+)/(\d+)", argv[0]) if len(argv) == 1 else None
    if not match:
        print("Usage: python -m tools.test_parts PART/PARTS, for example 2/6", file=sys.stderr)
        return 2
    try:
        print("\n".join(files(int(match[1]), int(match[2]))))
    except ValueError as error:
        print(error, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
