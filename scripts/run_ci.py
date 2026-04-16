#!/usr/bin/env python3
"""Project CI entrypoint for ccteam-anycli."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from golden_rules import check_all, resolve_docs_dir, resolve_src_dirs


def run_step(name: str, command: list[str]) -> int:
    print(f"[CI-STEP] {name}")
    print(f"  RUN: {' '.join(command)}")
    completed = subprocess.run(command, shell=(sys.platform == "win32"))
    if completed.returncode != 0:
        print(f"[CI-FAIL] {name}")
        print(f"  FIX: Run {' '.join(command)} locally, inspect the failing output above, and fix the reported issues before retrying.")
    else:
        print(f"[CI-OK] {name}\n")
    return completed.returncode


def main() -> int:
    docs_dir = resolve_docs_dir()
    src_dirs = resolve_src_dirs()

    fails, _, _ = check_all(src_dirs, docs_dir=docs_dir)
    if fails > 0:
        print("[CI-FAIL] golden-rules")
        print("  FIX: Resolve the [FAIL] items reported above in scripts/golden_rules.py output.")
        return 1

    steps = [
        ("typecheck", ["npm", "run", "typecheck"]),
        ("test", ["npm", "test"]),
    ]

    for name, command in steps:
        if run_step(name, command) != 0:
            return 1

    print("[CI-OK] all checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
