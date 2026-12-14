#!/usr/bin/env python3
"""Tests migrate-archives.py's choice of settings file (#133).

Runs every case in scripts/fixtures/settings-source.md (format described
there) against detect_context_path: the main checkout's .escapement.md when it
has one, else its CLAUDE.md, never CLAUDE.local.md, with a warning when a
CLAUDE.md section is ignored. Each case runs from the main checkout and from a
linked worktree outside the repository's parent, the files being untracked in
the main checkout (a private .escapement.md every worktree sees). The same
cases run against get-context-path.sh (scripts/test-settings-source.sh).

Usage: python3 scripts/test-settings-source.py
"""

import contextlib
import importlib.util
import io
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# Loading migrate-archives.py would otherwise leave scripts/__pycache__ behind.
sys.dont_write_bytecode = True

HERE = Path(__file__).resolve().parent
CASES = HERE / "fixtures" / "settings-source.md"
CASE_RE = re.compile(r"^=== case: (.*) \| expect: (.*) \| warnings: (\d+)$")
FILE_RE = re.compile(r"^--- file: (.*)$")
WARNING = "Escapement Settings ignored because .escapement.md exists"

spec = importlib.util.spec_from_file_location("migrate_archives", HERE / "migrate-archives.py")
migrate_archives = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migrate_archives)


def git(*args, cwd):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
         "-c", "core.hooksPath=/dev/null", *args],
        cwd=cwd, check=True, capture_output=True,
    )


def load_cases():
    cases = []
    current_file = None
    for line in CASES.read_text().split("\n"):
        m = CASE_RE.match(line)
        if m:
            expect = "" if m[2] == "(none)" else m[2]
            cases.append({"name": m[1], "expect": expect, "warnings": int(m[3]), "files": {}})
            current_file = None
            continue
        f = FILE_RE.match(line)
        if f and cases:
            current_file = f[1]
            cases[-1]["files"][current_file] = []
        elif current_file is not None:
            cases[-1]["files"][current_file].append(line)
    for case in cases:
        # Each file holds its lines up to the next marker, as the bash test writes them.
        case["files"] = {name: "".join(l + "\n" for l in lines) for name, lines in case["files"].items()}
    return cases


def detect(directory):
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        got = migrate_archives.detect_context_path(directory)
    return ("" if got is None else str(got)), err.getvalue().count(WARNING)


def main():
    cases = load_cases()
    if len(cases) < 8:
        print(f"FAIL: only {len(cases)} cases parsed from {CASES}")
        return 1

    tmp = Path(tempfile.mkdtemp()).resolve()
    far = Path(tempfile.mkdtemp()).resolve()
    results = []

    def check(name, got, want):
        if got == want:
            results.append(True)
        else:
            print(f"FAIL {name}: {got!r}, want {want!r}")
            results.append(False)

    try:
        for i, case in enumerate(cases, start=1):
            main_dir = tmp / f"repo{i}" / "main"
            main_dir.mkdir(parents=True)
            git("init", "-q", "-b", "main", cwd=main_dir)
            (main_dir / "README.md").write_text("readme\n")
            git("add", "README.md", cwd=main_dir)
            git("commit", "-q", "-m", "init", cwd=main_dir)
            wt = far / f"elsewhere{i}" / "deep" / "wt"
            wt.parent.mkdir(parents=True)
            git("worktree", "add", "-q", "-b", "run", str(wt), cwd=main_dir)
            for name, text in case["files"].items():
                (main_dir / name).write_text(text)
            want = str((main_dir / case["expect"]).resolve()) if case["expect"] else ""
            for where, directory in (("main checkout", main_dir), ("linked worktree", wt)):
                got, warnings = detect(directory)
                check(f"[{case['name']}] from the {where}", (got, warnings), (want, case["warnings"]))

        # settings_file itself: .escapement.md wins even when it is empty.
        lone = tmp / "lone"
        lone.mkdir()
        (lone / "CLAUDE.md").write_text("## Escapement Settings\n\n- **context-path**: ../c\n")
        (lone / ".escapement.md").write_text("")
        with contextlib.redirect_stderr(io.StringIO()):
            check("settings_file prefers an empty .escapement.md", migrate_archives.settings_file(lone).name, ".escapement.md")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        shutil.rmtree(far, ignore_errors=True)

    passed = sum(results)
    print(f"{passed} passed, {len(results) - passed} failed")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
