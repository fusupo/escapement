#!/usr/bin/env python3
"""Migrate in-repo archives to context-path directory structure.

Scans docs/dev/cc-archive/ for archived development work and copies it
into the context-path structure used by Escapement's archive-work skill,
backfilling INDEX.md with entries for each migrated archive.

Usage:
    python3 migrate-archives.py [--dry-run] [--source DIR] [--context-path DIR]

Examples:
    # Auto-detect context-path from the main checkout's .escapement.md or CLAUDE.md, default source
    python3 scripts/migrate-archives.py --dry-run

    # Explicit paths
    python3 scripts/migrate-archives.py --source docs/dev/cc-archive/ --context-path ../project-ctx/
"""

import argparse
import re
import shutil
import subprocess
import sys
from pathlib import Path

TIMESTAMP_PREFIX_RE = re.compile(r"^\d{12}-")
ARCHIVED_DATE_RE = re.compile(r"\*\*Archived:\*\*\s*(\d{4}-\d{2}-\d{2})")
PR_NUMBER_RE = re.compile(r"\*\*PR:\*\*\s*#?(\d+)")
PR_URL_RE = re.compile(r"pull/(\d+)")
STATUS_RE = re.compile(r"\*\*Status:\*\*\s*(.+?)$", re.MULTILINE)
TITLE_RE = re.compile(r"^# (.+)$", re.MULTILINE)
GITHUB_URL_RE = re.compile(r"\*\*GitHub URL:\*\*\s*(https://github\.com/\S+)")
ISSUE_NUMBER_FROM_URL_RE = re.compile(r"/issues/(\d+)")
SCRATCHPAD_TITLE_RE = re.compile(r"^# (.+?) - #\d+$", re.MULTILINE)
SETTINGS_HEADING_RE = re.compile(r"^##[ \t]+Escapement Settings[ \t]*$")
HEADING_RE = re.compile(r"^##?[ \t]")
FENCE_OPEN_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})")
FENCE_CLOSE_RE = re.compile(r"^[ \t]*(`+|~+)[ \t]*$")
CONTEXT_PATH_RE = re.compile(r"^[ \t]*[-*][ \t]+\*\*context-path\*\*:[ \t]*(.*)$")

INDEX_HEADER = """# Archive Index

| Archived | Branch | Issue | Status |
|----------|--------|-------|--------|
"""
INDEX_SEPARATOR = "|----------|--------|-------|--------|"

STATUS_NORMALIZE = {
    "completed/merged": "Merged",
    "completed and merged": "Merged",
    "merged": "Merged",
    "completed": "Completed",
}


def parse_context_path(text, warn=lambda line: None):
    """Extract the context-path value from CLAUDE.md text.

    Same rules as scripts/get-context-path.sh (keep them in sync; the shared
    fixtures in scripts/fixtures/context-path.md are checked by
    scripts/test-migrate-archives.py): only the first "## Escapement
    Settings" section counts, up to the next "#" or "##" heading; fenced code
    blocks are ignored; the value is the rest of the line with trailing
    whitespace trimmed and one pair of surrounding quotes or backticks
    removed. Unfenced settings outside the section are ignored and passed to
    `warn` by 1-based line number.

    Returns None when the setting is absent or empty.
    """
    fence = ""
    in_section = False
    seen_section = False
    value = None
    for lineno, line in enumerate(text.split("\n"), start=1):
        line = line.removesuffix("\r")
        if fence:
            close = FENCE_CLOSE_RE.match(line)
            if close and close.group(1)[0] == fence[0] and len(close.group(1)) >= len(fence):
                fence = ""
            continue
        opening = FENCE_OPEN_RE.match(line)
        if opening:
            fence = opening.group(1)
            continue
        if HEADING_RE.match(line):
            in_section = not seen_section and bool(SETTINGS_HEADING_RE.match(line))
            seen_section = seen_section or in_section
            continue
        setting = CONTEXT_PATH_RE.match(line)
        if not setting:
            continue
        if not in_section:
            warn(lineno)
        elif value is None:
            value = strip_quotes(setting.group(1).rstrip(" \t"))
    return value or None


SETTING_RE = re.compile(r"^[ \t]*[-*][ \t]+\*\*[^*]+\*\*:")


def has_escapement_settings(text):
    """Whether the first "## Escapement Settings" section holds a setting.

    Same section and fence rules as parse_context_path. Used to warn when a
    CLAUDE.md section is ignored because .escapement.md wins (#133).
    """
    fence = ""
    in_section = False
    seen_section = False
    for line in text.split("\n"):
        line = line.removesuffix("\r")
        if fence:
            close = FENCE_CLOSE_RE.match(line)
            if close and close.group(1)[0] == fence[0] and len(close.group(1)) >= len(fence):
                fence = ""
            continue
        opening = FENCE_OPEN_RE.match(line)
        if opening:
            fence = opening.group(1)
            continue
        if HEADING_RE.match(line):
            in_section = not seen_section and bool(SETTINGS_HEADING_RE.match(line))
            seen_section = seen_section or in_section
            continue
        if in_section and SETTING_RE.match(line):
            return True
    return False


def settings_file(directory):
    """The settings file in `directory`: .escapement.md if it exists, else CLAUDE.md.

    .escapement.md wins whole, even with no "## Escapement Settings" section,
    tracked by git or not (#133); a CLAUDE.md section that still holds a
    setting is then ignored, with a warning on stderr. CLAUDE.local.md is
    never read. Same rule as scripts/get-context-path.sh.
    """
    escapement_md = directory / ".escapement.md"
    claude_md = directory / "CLAUDE.md"
    if escapement_md.exists():
        if claude_md.exists() and has_escapement_settings(claude_md.read_text()):
            print(
                "warning: CLAUDE.md: Escapement Settings ignored because .escapement.md exists",
                file=sys.stderr,
            )
        return escapement_md
    return claude_md


def strip_quotes(s):
    if len(s) >= 2 and s[0] == s[-1] and s[0] in "\"'`":
        return s[1:-1]
    return s


def _git(args, cwd):
    try:
        out = subprocess.run(
            ["git", *args], cwd=cwd, capture_output=True, text=True, check=True
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None
    return out or None


def main_checkout(project_root):
    """The main checkout of the repository that holds project_root.

    It is the parent of `git rev-parse --git-common-dir`, so every worktree
    of a repository shares it (#88). In a bare repository's worktree it is
    the worktree itself, and outside git it is project_root. Matches
    scripts/get-context-path.sh --absolute and resolveContextPath in
    manifest/factory/context.ts.
    """
    common = _git(["rev-parse", "--git-common-dir"], project_root)
    if common is not None:
        common_dir = (Path(project_root) / common).resolve()
        if common_dir.name == ".git":
            return common_dir.parent
        top = _git(["rev-parse", "--show-toplevel"], project_root)
        if top is not None:
            return Path(top).resolve()
    return Path(project_root).resolve()


def detect_context_path(project_root):
    """Read context-path from the main checkout's settings file, resolved against the main checkout.

    The settings file is the main checkout's .escapement.md if it has one,
    else its CLAUDE.md (settings_file, #133).
    """
    main = main_checkout(project_root)
    settings_md = settings_file(main)
    if not settings_md.exists():
        return None

    def warn(lineno):
        print(
            f'warning: {settings_md}:{lineno}: context-path outside "## Escapement Settings" is ignored',
            file=sys.stderr,
        )

    value = parse_context_path(settings_md.read_text(), warn)
    if value is None:
        return None
    return (main / value).resolve()


def derive_branch_name(dirname):
    """Strip YYYYMMDDHHMM- timestamp prefix if present."""
    return TIMESTAMP_PREFIX_RE.sub("", dirname)


def parse_timestamp_prefix(dirname):
    """Extract date from YYYYMMDDHHMM- prefix, if present."""
    match = re.match(r"^(\d{4})(\d{2})(\d{2})\d{4}-", dirname)
    if match:
        return f"{match.group(1)}-{match.group(2)}-{match.group(3)}"
    return None


def normalize_status(raw):
    """Normalize status string to canonical form."""
    if raw is None:
        return "Completed"
    return STATUS_NORMALIZE.get(raw.strip().lower(), raw.strip())


def parse_readme(readme_path):
    """Extract metadata from an archive README.md."""
    text = readme_path.read_text()

    title_m = TITLE_RE.search(text)
    archived_m = ARCHIVED_DATE_RE.search(text)
    pr_m = PR_NUMBER_RE.search(text)
    if not pr_m:
        pr_m = PR_URL_RE.search(text)
    status_m = STATUS_RE.search(text)

    return {
        "title": title_m.group(1).strip() if title_m else None,
        "archived_date": archived_m.group(1) if archived_m else None,
        "pr_number": pr_m.group(1) if pr_m else None,
        "status": normalize_status(status_m.group(1) if status_m else None),
    }


def parse_scratchpad(archive_dir):
    """Find SCRATCHPAD file and extract issue URL/number."""
    candidates = sorted(archive_dir.glob("SCRATCHPAD_*.md")) + sorted(
        archive_dir.glob("SCRATCHPAD.md")
    )
    if not candidates:
        return {"issue_url": None, "issue_number": None, "issue_title": None}

    text = candidates[0].read_text()

    url_match = GITHUB_URL_RE.search(text)
    issue_url = url_match.group(1) if url_match else None

    issue_number = None
    if issue_url:
        num_match = ISSUE_NUMBER_FROM_URL_RE.search(issue_url)
        issue_number = num_match.group(1) if num_match else None

    title_match = SCRATCHPAD_TITLE_RE.search(text)
    issue_title = title_match.group(1).strip() if title_match else None

    return {
        "issue_url": issue_url,
        "issue_number": issue_number,
        "issue_title": issue_title,
    }


def scan_archives(source_dir):
    """Scan source directory and collect metadata for each archive."""
    archives = []
    warnings = []

    for entry in sorted(source_dir.iterdir()):
        if not entry.is_dir():
            continue

        dirname = entry.name
        branch = derive_branch_name(dirname)

        # Parse README
        readme_path = entry / "README.md"
        if readme_path.exists():
            readme_meta = parse_readme(readme_path)
        else:
            readme_meta = {
                "title": None,
                "archived_date": None,
                "pr_number": None,
                "status": "Completed",
            }
            warnings.append((dirname, "No README.md found"))

        # Parse scratchpad
        scratchpad_meta = parse_scratchpad(entry)

        # Date fallback: README > timestamp prefix > unknown
        archived_date = readme_meta["archived_date"]
        if not archived_date:
            archived_date = parse_timestamp_prefix(dirname)
        if not archived_date:
            archived_date = "unknown"
            warnings.append((dirname, "Could not determine archived date"))

        # Title: README title preferred, then scratchpad title, then branch
        title = (
            readme_meta["title"] or scratchpad_meta["issue_title"] or branch
        )

        # Warnings for missing data
        if not scratchpad_meta["issue_url"]:
            warnings.append((dirname, "No GitHub URL found in scratchpad"))

        archives.append(
            {
                "source_dir": entry,
                "dirname": dirname,
                "branch": branch,
                "archived_date": archived_date,
                "title": title,
                "pr_number": readme_meta["pr_number"],
                "status": readme_meta["status"],
                "issue_url": scratchpad_meta["issue_url"],
                "issue_number": scratchpad_meta["issue_number"],
            }
        )

    return archives, warnings


def migrate_archive(archive_meta, context_path, dry_run=False):
    """Copy archive contents to context-path structure.

    Returns (dest_dir, files_copied, skipped).
    """
    branch = archive_meta["branch"]
    dest_dir = context_path / branch / "archive"

    if dest_dir.exists():
        return dest_dir, [], True

    files_copied = []
    for src_file in sorted(archive_meta["source_dir"].iterdir()):
        if src_file.is_file():
            dest_file = dest_dir / src_file.name
            if not dry_run:
                dest_dir.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_file, dest_file)
            files_copied.append(src_file.name)

    return dest_dir, files_copied, False


def build_index_row(meta):
    """Build a single INDEX.md table row."""
    date = meta["archived_date"]
    branch = meta["branch"]
    status = meta["status"]

    if meta["issue_url"] and meta["issue_number"]:
        issue_cell = f"[#{meta['issue_number']}]({meta['issue_url']}) {meta['title']}"
    else:
        issue_cell = meta["title"]

    return f"| {date} | {branch} | {issue_cell} | {status} |"


INDEX_ROW_RE = re.compile(
    r"^\| (\S+) \| (\S+) \| .+ \|$", re.MULTILINE
)


def parse_index_rows(content):
    """Parse existing INDEX.md rows into (date, branch, full_line) tuples."""
    rows = []
    for line in content.split("\n"):
        match = re.match(r"^\| (\S+) \| (\S+) \|", line)
        if match and match.group(1) != "Archived" and match.group(1) != "----------":
            rows.append((match.group(1), match.group(2), line))
    return rows


def update_index(index_path, archive_metas, dry_run=False):
    """Update INDEX.md with new entries, merging and sorting all rows.

    Returns (new_content, rows_added).
    """
    if index_path.exists():
        content = index_path.read_text()
    else:
        content = INDEX_HEADER

    # Parse existing rows
    existing_rows = parse_index_rows(content)
    existing_branches = {branch for _, branch, _ in existing_rows}

    # Filter to only new entries
    new_metas = [m for m in archive_metas if m["branch"] not in existing_branches]

    if not new_metas:
        # Still re-sort existing rows for consistency
        if existing_rows:
            existing_rows.sort(
                key=lambda r: "0000-00-00" if r[0] == "unknown" else r[0],
            )
            all_lines = "\n".join(line for _, _, line in existing_rows)
            new_content = INDEX_HEADER + all_lines + "\n"
            if new_content != content and not dry_run:
                index_path.write_text(new_content)
            return new_content, 0
        return content, 0

    # Build new row lines
    new_rows = [(m["archived_date"], m["branch"], build_index_row(m)) for m in new_metas]

    # Merge all rows and sort by date descending (newest first), unknowns last
    all_rows = existing_rows + new_rows
    all_rows.sort(
        key=lambda r: "0000-00-00" if r[0] == "unknown" else r[0],
    )

    all_lines = "\n".join(line for _, _, line in all_rows)
    new_content = INDEX_HEADER + all_lines + "\n"

    if not dry_run:
        index_path.parent.mkdir(parents=True, exist_ok=True)
        index_path.write_text(new_content)

    return new_content, len(new_metas)


def print_report(results, warnings, index_rows_added, index_path, dry_run):
    """Print migration summary report."""
    migrated = sum(1 for _, _, skipped in results if not skipped)
    skipped = sum(1 for _, _, s in results if s)

    mode = " (dry-run)" if dry_run else ""
    print(f"\nMigration complete{mode}")
    print("=" * 40)
    print(f"  Migrated:  {migrated} archives")
    print(f"  Skipped:   {skipped} (already migrated)")
    print(f"  Warnings:  {len(warnings)}")
    print(f"  INDEX.md:  {index_rows_added} rows added -> {index_path}")

    if warnings:
        print(f"\nWarnings:")
        for dirname, msg in warnings:
            print(f"  [WARN] {dirname}: {msg}")


def main():
    parser = argparse.ArgumentParser(
        description="Migrate in-repo archives to context-path structure."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Show what would be done without writing files",
    )
    parser.add_argument(
        "--source",
        type=Path,
        help="Source archive directory (default: docs/dev/cc-archive/)",
    )
    parser.add_argument(
        "--context-path",
        type=Path,
        help="Target context-path directory (default: auto-detect from .escapement.md or CLAUDE.md)",
    )
    parser.add_argument(
        "--project-root",
        type=Path,
        default=Path.cwd(),
        help="Project root directory (default: current directory)",
    )
    args = parser.parse_args()

    project_root = args.project_root.resolve()

    # Resolve source directory
    source_dir = args.source or (project_root / "docs" / "dev" / "cc-archive")
    source_dir = source_dir.resolve()
    if not source_dir.is_dir():
        print(f"Error: Source directory not found: {source_dir}", file=sys.stderr)
        sys.exit(1)

    # Resolve context-path
    context_path = args.context_path
    if context_path is None:
        context_path = detect_context_path(project_root)
        if context_path is None:
            print(
                "Error: No context-path found in .escapement.md or CLAUDE.md. "
                "Use --context-path to specify explicitly.",
                file=sys.stderr,
            )
            sys.exit(1)
    context_path = context_path.resolve()
    if not context_path.is_dir():
        print(
            f"Error: Context-path directory not found: {context_path}",
            file=sys.stderr,
        )
        sys.exit(1)

    mode = "DRY RUN" if args.dry_run else "LIVE"
    print(f"Archive Migration ({mode})")
    print(f"  Source:       {source_dir}")
    print(f"  Context-path: {context_path}")
    print()

    # Phase 1: Scan and collect metadata
    archives, warnings = scan_archives(source_dir)
    if not archives:
        print("No archive directories found in source.")
        sys.exit(0)

    # Phase 2: Migrate each archive
    results = []
    for meta in archives:
        dest_dir, files_copied, skipped = migrate_archive(
            meta, context_path, dry_run=args.dry_run
        )

        if skipped:
            print(f"[SKIP] {meta['dirname']} (already migrated)")
        else:
            print(f"[MIGRATE] {meta['dirname']}")
            print(f"  Branch: {meta['branch']}")
            print(f"  Dest:   {dest_dir}")
            print(f"  Files:  {', '.join(files_copied)}")
            print(f"  Date:   {meta['archived_date']}")
            if meta["issue_url"]:
                print(f"  Issue:  #{meta['issue_number']} {meta['issue_url']}")
            print(f"  Status: {meta['status']}")

        results.append((dest_dir, files_copied, skipped))

    # Phase 3: Update INDEX.md
    index_path = context_path / "INDEX.md"
    migrated_metas = [
        meta
        for meta, (_, _, skipped) in zip(archives, results)
        if not skipped
    ]
    _, index_rows_added = update_index(
        index_path, migrated_metas, dry_run=args.dry_run
    )

    # Phase 4: Summary
    print_report(results, warnings, index_rows_added, index_path, args.dry_run)


if __name__ == "__main__":
    main()
