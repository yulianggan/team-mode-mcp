#!/usr/bin/env python3
"""
Golden Rules -- universal code health checks for ccteam-anycli.

Copied from CCteam-creator and configured for this repository.
"""
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path


@dataclass
class CheckResult:
    fails: int = 0
    warns: int = 0
    infos: int = 0

    def fail(self, tag, msg, fix):
        self.fails += 1
        print(f"  [FAIL] [{tag}] {msg}")
        print(f"    FIX: {fix}\n")

    def warn(self, tag, msg, fix):
        self.warns += 1
        print(f"  [WARN] [{tag}] {msg}")
        print(f"    FIX: {fix}\n")

    def info(self, tag, msg, fix):
        self.infos += 1
        print(f"  [INFO] [{tag}] {msg}")
        print(f"    FIX: {fix}\n")


CODE_EXTENSIONS = {
    ".py", ".ts", ".tsx", ".js", ".jsx", ".vue", ".svelte",
    ".go", ".rs", ".java", ".kt", ".rb", ".php",
}

EXCLUDE_DIRS = {
    "node_modules", ".git", "__pycache__", ".venv", "venv",
    "dist", "build", ".next", ".nuxt", "coverage", ".plans",
}
SECRET_FILE_EXTENSIONS = CODE_EXTENSIONS | {".md", ".txt", ".json", ".yaml", ".yml"}
# .plans/ is documentation/planning content, not production code — exclude from secret scanning
SECRET_EXCLUDE_DIRS = EXCLUDE_DIRS


def _iter_code_files(src_dirs):
    for src_dir in src_dirs:
        root = Path(src_dir)
        if not root.exists():
            continue
        for f in root.rglob("*"):
            if not f.is_file():
                continue
            if f.suffix not in CODE_EXTENSIONS:
                continue
            if any(part in EXCLUDE_DIRS for part in f.parts):
                continue
            if ".min." in f.name:
                continue
            yield f


def check_file_size(src_dirs, result, warn_limit=800, fail_limit=1200):
    print("[GR-1] File Size Check")
    found = False
    for f in _iter_code_files(src_dirs):
        try:
            lines = len(f.read_text(encoding="utf-8", errors="ignore").splitlines())
        except Exception:
            continue
        if lines > fail_limit:
            result.fail("GR-FILE-SIZE", f"{f} -- {lines} lines (limit: {fail_limit})", "Split into smaller modules. Extract helper functions or classes.")
            found = True
        elif lines > warn_limit:
            result.warn("GR-FILE-SIZE", f"{f} -- {lines} lines (limit: {warn_limit})", "Consider splitting. Files over 800 lines are hard for agents to navigate.")
            found = True
    if not found:
        print("  [OK] All files within size limits.\n")


def _iter_secret_files(scan_paths):
    seen = set()
    for scan_path in scan_paths:
        root = Path(scan_path)
        if not root.exists():
            continue
        if root.is_file():
            if root.suffix not in SECRET_FILE_EXTENSIONS and root.name != "CLAUDE.md":
                continue
            resolved = root.resolve()
            if resolved in seen:
                continue
            seen.add(resolved)
            yield root
            continue
        for f in root.rglob("*"):
            if not f.is_file():
                continue
            if f.suffix not in SECRET_FILE_EXTENSIONS and f.name != "CLAUDE.md":
                continue
            if any(part in SECRET_EXCLUDE_DIRS for part in f.parts):
                continue
            resolved = f.resolve()
            if resolved in seen:
                continue
            seen.add(resolved)
            yield f


SECRET_PATTERNS = [
    (r"""['\"]sk-[a-zA-Z0-9]{20,}['\"]""", "Possible OpenAI/Stripe API key"),
    (r"""['\"]ghp_[a-zA-Z0-9]{30,}['\"]""", "Possible GitHub personal access token"),
    (r"""['\"]AKIA[A-Z0-9]{16}['\"]""", "Possible AWS access key"),
    (r"""(?i)(password|secret|api_key|apikey|token)\s*[:=]\s*['\"][^'\"]{8,}['\"]""", "Possible hardcoded secret"),
]
EXAMPLE_MARKERS = ("example", "placeholder", "your_key_here", "xxx", "changeme", "<your", "${", "$(", "env.")


def check_secrets(src_dirs, result, extra_paths=None):
    print("[GR-2] Hardcoded Secrets Check")
    found = False
    scan_paths = list(src_dirs)
    if extra_paths:
        scan_paths.extend(extra_paths)
    for f in _iter_secret_files(scan_paths):
        try:
            content = f.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        for i, line in enumerate(content.splitlines(), 1):
            stripped = line.strip()
            if any(marker in stripped.lower() for marker in EXAMPLE_MARKERS):
                continue
            for pattern, desc in SECRET_PATTERNS:
                if re.search(pattern, line):
                    result.fail("GR-SECRET", f"{f}:{i} -- {desc}", "Move to environment variable. Never commit secrets to code or planning/docs files.")
                    found = True
                    break
    if not found:
        print("  [OK] No hardcoded secrets detected.\n")


CONSOLE_PATTERN = re.compile(r"\bconsole\.(log|debug|info|warn|error)\b")
TEST_DIR_NAMES = {"test", "tests", "__tests__", "spec", "scripts", "e2e", "cypress"}


def _run_git_command(args):
    try:
        completed = subprocess.run(["git", *args], capture_output=True, text=True, timeout=10)
        return completed, None
    except FileNotFoundError:
        return None, "git executable not found in PATH"
    except subprocess.TimeoutExpired:
        return None, "git command timed out"
    except Exception as exc:
        return None, f"git command execution error: {exc}"


def check_console_log(src_dirs, result):
    print("[GR-3] Console Log Check")
    found = False
    for f in _iter_code_files(src_dirs):
        if f.suffix not in {".ts", ".tsx", ".js", ".jsx", ".vue", ".svelte"}:
            continue
        if any(part in TEST_DIR_NAMES for part in f.parts):
            continue
        try:
            content = f.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        for i, line in enumerate(content.splitlines(), 1):
            if CONSOLE_PATTERN.search(line):
                stripped = line.strip()
                if stripped.startswith("//"):
                    continue
                result.warn("GR-CONSOLE", f"{f}:{i} -- {stripped[:80]}", "Remove console.log from production code. Use a structured logger instead.")
                found = True
    if not found:
        print("  [OK] No console.log in production code.\n")


def check_doc_freshness(docs_dir, src_dirs, result, stale_commit_threshold=10):
    print("[GR-4] Doc Freshness Check")
    docs_path = Path(docs_dir)
    if not docs_path.exists():
        print("  [SKIP] docs/ directory not found. Skipping freshness check.\n")
        return

    git_probe, git_probe_error = _run_git_command(["rev-parse", "--is-inside-work-tree"])
    if git_probe_error:
        result.warn("GR-DOC-FRESHNESS-SKIPPED", f"Freshness check not executed successfully ({git_probe_error}).", "Run this script inside a valid git repository with git available in PATH.")
        return
    if git_probe is None or git_probe.returncode != 0 or git_probe.stdout.strip().lower() != "true":
        reason = (git_probe.stderr or git_probe.stdout or "git repo probe failed").strip() if git_probe else "git repo probe failed"
        result.warn("GR-DOC-FRESHNESS-SKIPPED", f"Freshness check not executed successfully ({reason}).", "Run this script inside a valid git repository with git available in PATH.")
        return

    doc_files = {
        "api-contracts.md": "API contract",
        "architecture.md": "architecture",
        "invariants.md": "invariants",
    }

    stale_found = False
    freshness_checked = False
    for doc_name, label in doc_files.items():
        doc_file = docs_path / doc_name
        if not doc_file.exists():
            continue

        log_result, log_error = _run_git_command(["log", "-1", "--format=%H", "--", str(doc_file)])
        if log_error:
            result.warn("GR-DOC-FRESHNESS-SKIPPED", f"{doc_file} -- freshness check failed ({log_error}).", "Ensure git is available and repository history is accessible, then rerun the check.")
            continue
        if log_result is None or log_result.returncode != 0:
            reason = (log_result.stderr or log_result.stdout or "git log failed").strip() if log_result else "git log failed"
            result.warn("GR-DOC-FRESHNESS-SKIPPED", f"{doc_file} -- freshness check failed ({reason}).", "Ensure git history is available and rerun the check.")
            continue

        last_doc_commit = log_result.stdout.strip()
        if not last_doc_commit:
            result.warn("GR-DOC-FRESHNESS-SKIPPED", f"{doc_file} -- no git commit found for this doc.", "Commit the docs file before relying on freshness check.")
            continue

        freshness_checked = True
        src_commits = 0
        src_count_failed = False
        for src_dir in src_dirs:
            if not Path(src_dir).exists():
                continue
            count_result, count_error = _run_git_command(["rev-list", "--count", f"{last_doc_commit}..HEAD", "--", src_dir])
            if count_error:
                result.warn("GR-DOC-FRESHNESS-SKIPPED", f"{doc_file} -- commit count failed for '{src_dir}' ({count_error}).", "Ensure git is available and repository history is accessible, then rerun the check.")
                src_count_failed = True
                break
            if count_result is None or count_result.returncode != 0:
                reason = (count_result.stderr or count_result.stdout or "git rev-list failed").strip() if count_result else "git rev-list failed"
                result.warn("GR-DOC-FRESHNESS-SKIPPED", f"{doc_file} -- commit count failed for '{src_dir}' ({reason}).", "Ensure git history is available and rerun the check.")
                src_count_failed = True
                break
            count = count_result.stdout.strip()
            if not count.isdigit():
                result.warn("GR-DOC-FRESHNESS-SKIPPED", f"{doc_file} -- invalid commit count output for '{src_dir}': {count!r}", "Ensure git returns numeric rev-list counts and rerun the check.")
                src_count_failed = True
                break
            src_commits += int(count)

        if src_count_failed:
            continue

        if src_commits >= stale_commit_threshold:
            quoted_dirs = " ".join(f'"{d}"' for d in src_dirs)
            result.warn("GR-DOC-STALE", f"{doc_file} -- {src_commits} source commits since last doc update", f"Review and update {label} docs. Run: git log --oneline {last_doc_commit}..HEAD -- {quoted_dirs}")
            stale_found = True

    if freshness_checked and not stale_found:
        print("  [OK] All docs appear fresh.\n")


def check_invariant_coverage(docs_dir, result):
    print("[GR-5] Invariant Coverage Check")
    inv_file = Path(docs_dir) / "invariants.md"
    if not inv_file.exists():
        print("  [SKIP] docs/invariants.md not found. Skipping.\n")
        return
    try:
        content = inv_file.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        print("  [SKIP] Could not read invariants.md.\n")
        return
    no_test_count = 0
    for i, line in enumerate(content.splitlines(), 1):
        if re.search(r"(?i)status:\s*no\s*test", line):
            result.info("GR-INV-NO-TEST", f"{inv_file}:{i} -- Invariant without automated test: {line.strip()[:80]}", "Write an automated test for this invariant. Untested invariants rely on human memory.")
            no_test_count += 1
    if no_test_count == 0:
        print("  [OK] All invariants have test coverage (or no invariants defined).\n")
    else:
        print(f"  {no_test_count} invariant(s) without automated tests.\n")


def check_all(src_dirs, docs_dir=None):
    result = CheckResult()
    print("=" * 60)
    print("Golden Rules Check")
    print("=" * 60 + "\n")
    check_file_size(src_dirs, result)
    secret_extra_paths = ["CLAUDE.md", *src_dirs]
    if docs_dir:
        secret_extra_paths.append(docs_dir)
    check_secrets(src_dirs, result, extra_paths=secret_extra_paths)
    check_console_log(src_dirs, result)
    if docs_dir:
        check_doc_freshness(docs_dir, src_dirs, result)
        check_invariant_coverage(docs_dir, result)
    print("=" * 60)
    print(f"Golden Rules Summary: {result.fails} FAIL, {result.warns} WARN, {result.infos} INFO")
    if result.fails > 0:
        print("Result: FAILED -- fix FAIL items before proceeding.")
    elif result.warns > 0:
        print("Result: PASSED with warnings -- review WARN items.")
    else:
        print("Result: PASSED")
    print("=" * 60)
    return result.fails, result.warns, result.infos


DEFAULT_SRC_DIRS = [".plans/ccteam-anycli"]
DEFAULT_DOCS_DIR = "docs"
ENV_DOCS_DIR = "GOLDEN_RULES_DOCS_DIR"
ENV_SRC_DIRS = "GOLDEN_RULES_SRC_DIRS"


def _parse_src_dirs(value: str):
    return [part.strip() for part in value.split(os.pathsep) if part.strip()]


def resolve_docs_dir(cli_docs=None):
    if cli_docs:
        return cli_docs
    env_docs = os.environ.get(ENV_DOCS_DIR, "").strip()
    if env_docs:
        return env_docs
    return DEFAULT_DOCS_DIR


def resolve_src_dirs(cli_src=None):
    if cli_src:
        return cli_src
    env_src = os.environ.get(ENV_SRC_DIRS, "").strip()
    if env_src:
        parsed = _parse_src_dirs(env_src)
        if parsed:
            return parsed
    return DEFAULT_SRC_DIRS


if __name__ == "__main__":
    args = sys.argv[1:]
    cli_docs = None
    cli_src = []
    i = 0
    while i < len(args):
        if args[i] == "--docs" and i + 1 < len(args):
            cli_docs = args[i + 1]
            i += 2
        else:
            cli_src.append(args[i])
            i += 1

    docs = resolve_docs_dir(cli_docs)
    src = resolve_src_dirs(cli_src)

    fails, warns, infos = check_all(src, docs_dir=docs)
    sys.exit(1 if fails > 0 else 0)
