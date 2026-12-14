# Escapement Context Path Extension

## Overview

Extension to Escapement that redirects session logs, scratchpads, and archives to a **sibling context directory** instead of polluting the code repo with development artifacts.

## Problem

Session logs and archives accumulate in `docs/dev/cc-archive/` inside the code repo, causing:
- Search pollution (grep/ripgrep/editor indexing hits log content)
- Repo bloat (session transcripts can be large)
- Noise in code review (archive commits mixed with feature work)

## Solution

A single config line in the project's Escapement Settings, in `.escapement.md` at the repository root (or in `CLAUDE.md` for a project without one), tells Escapement to write all development artifacts to a sibling directory:

```markdown
## Escapement Settings

- **context-path**: ../myproject-ctx
```

When set, the skills that write artifacts (archive-work, stash-artifact, the manifest skills) use this path instead of in-repo locations. Session logs from the PreCompact hook still start in the project root, and archive-work moves them. When unset, existing behavior is preserved.

## What Changes

### 1. The settings file

Projects opt in by adding an `Escapement Settings` section to `.escapement.md` at the repository root, or to `CLAUDE.md` (#133):

```markdown
## Escapement Settings

- **context-path**: ../myproject-ctx
```

A relative path is resolved against the **main checkout** of the repository (see [Worktrees](#worktrees)). Typical values:
- `../myproject-ctx` (sibling of the main checkout, most common)
- `/home/me/dev-context/myproject` (absolute path to a shared context location)

A leading `~` is not expanded: `~/dev-context/myproject` would be read as a relative path. Write the absolute path instead.

#### Which file

The settings are read from one file, chosen whole and never merged key by key (#133):

1. `.escapement.md` in the main checkout, if it exists. It can be committed, or private: untracked and kept out of git with `.git/info/exclude` (`factory.sh exclude /.escapement.md`), rather than `.gitignore`, which would itself be committed. A private file keeps the context-path, and the maintainer's folder layout it reveals, out of the public CLAUDE.md that every contributor's Claude Code loads.
2. Otherwise `CLAUDE.md`, as before.

When `.escapement.md` exists, CLAUDE.md's section is ignored, even if `.escapement.md` has no section; the script warns on stderr when that section still holds a setting. `CLAUDE.local.md` is never read. For a factory run, the same file holds the factory keys, a private one is fixed at approval, and `validation-files` matters only for a committed one: see [FACTORY_CLI.md](FACTORY_CLI.md#settings).

#### How the setting is read

Everything that needs the setting reads it with the same rules:
- `scripts/get-context-path.sh` for skills (`--absolute` also resolves it, below)
- `parseContextPath` in `manifest/init.ts` (`resolveContextPath` in `manifest/factory/context.ts` resolves it for the runner)
- `parse_context_path` in `scripts/migrate-archives.py` (`detect_context_path` resolves it)

The rules are:

- Only the first `## Escapement Settings` section counts. It runs until the next `#` or `##` heading, so `###` subheadings stay inside it.
- Lines inside fenced code blocks (```` ``` ```` or `~~~`) are ignored everywhere. This is what lets a CLAUDE.md show the setting as an example, as this document does, without the example being picked up.
- The setting line is `- **context-path**: <value>`, and `*` bullets also work. The value is the rest of the line with trailing whitespace trimmed and one pair of surrounding quotes or backticks removed, so paths with spaces work.
- A `context-path` line outside the section is ignored, and a warning goes to stderr.
- If there is no setting, the parser prints nothing, and in-repo mode applies.

Skills run the parser like this, and use the path as printed:

```bash
CONTEXT_PATH=$(bash "${CLAUDE_PLUGIN_ROOT}/scripts/get-context-path.sh" --absolute)
```

With `--absolute`, the script reads the main checkout's `.escapement.md`, or its CLAUDE.md when it has none, and prints an absolute path resolved from the main checkout. Without it, it prints the value as written from `./.escapement.md`, else `./CLAUDE.md` (or a file it is given, read as given).

The shared cases in `scripts/fixtures/context-path.md` describe the expected behavior, and all three implementations are tested against them:
- `scripts/test-get-context-path.sh`
- `manifest/test-init.ts`
- `scripts/test-migrate-archives.py`

The fixture's worktree cases run against a real repository with a linked worktree outside the repository's parent directory: `scripts/test-context-worktree.sh`, `manifest/test-context-worktree.ts` and `scripts/test-context-worktree.py`. The choice between `.escapement.md` and CLAUDE.md has its own cases in `scripts/fixtures/settings-source.md`, run by `scripts/test-settings-source.sh` and `scripts/test-settings-source.py`; the runner's rule is tested in `manifest/test-settings-source.ts`.

#### Worktrees

A relative context-path is resolved from the **main checkout**: the parent of `git rev-parse --git-common-dir`. In a bare repository's worktree, the worktree itself stands in, and outside git, the current directory. All three resolvers (the script with `--absolute`, the runner, and `migrate-archives.py`) follow this rule, so a skill, a factory run and the migration script find the same context directory from the main checkout, any subdirectory, or any worktree wherever it lives (#88). The setting is read from the main checkout's `.escapement.md` or CLAUDE.md, so a branch's own copy can't send a worktree somewhere else, and a private `.escapement.md` reaches every worktree.

Worktrees therefore don't have to sit next to the repository. Escapement creates them in one per-user place with `scripts/worktree.sh`:

```
${XDG_DATA_HOME:-~/.local/share}/escapement/worktrees/{owner}-{repo}/{name}
```

`{owner}-{repo}` comes from the main checkout's origin URL, or is the main checkout's directory name. `worktree.sh add|path|list|remove` creates, prints, lists and removes them; `manifest-dispatch` uses it. When the worktree is Escapement itself, `add` also runs `npm ci --prefix manifest`.

**The lore, without an import.** Claude Code resolves an `@` import relative to the file that holds it, and each worktree has its own copy of CLAUDE.md. A relative import of a context file, such as `@../myproject-ctx/PROJECT_LORE.md`, only works from a worktree next to the main checkout, and a home-relative one agrees with context-path only while the main checkout sits in one place. So don't import the lore at all: Escapement's SessionStart hook (`hooks/load-project-lore.sh`, #127) adds `{context-path}/PROJECT_LORE.md` to every session, found with `get-context-path.sh --absolute`, so it loads in the main checkout and in any worktree, wherever it lives. Without a context-path it reads `PROJECT_LORE.md` in the main checkout's root.

- A lore of up to 9,000 characters is added whole. A longer one is replaced by its absolute path and an instruction to read it before starting work, because Claude Code shows Claude only a preview of hook output over 10,000 characters.
- The hook runs on startup, `/clear` and compaction. It doesn't run on resume or fork, whose restored conversation already holds the lore.
- A `PROJECT_LORE.md` that links to a file outside its folder is not loaded (#136). The hook works out where a symlinked lore really points, from the links alone, and adds it only when that is inside the folder it was found in: the context directory or the main checkout. A symlinked context directory still loads. A lore linked to another file in the same folder loads too, except that inside the repository a linked lore must point at a file git tracks: a committed link to `.env` or `.git/config` is refused with one line naming the lore and the checkout, never the target. A plain `PROJECT_LORE.md` loads, tracked or not. A link out of the folder gives one line naming the lore and its folder instead, never the target, so a repository can't pull a private file, such as a token or a key, into the session.
- Outside git, or without a lore file, it adds nothing.

**Remove any existing lore import.** A project that still imports its lore, with a `@…/PROJECT_LORE.md` or `@PROJECT_LORE.md` line (archive-work offered to add one before 2.11.0), must remove that line from CLAUDE.md or CLAUDE.local.md: the hook loads the lore, and with the import it would load twice.

### 2. Context Directory Structure

The context directory uses a flat-on-main, directory-per-branch layout:

```
myproject-ctx/
├── INDEX.md
├── main/
│   ├── notes/
│   └── scripts/
├── 42-add-authentication/
│   ├── archive/
│   │   ├── SCRATCHPAD_42.md
│   │   ├── SESSION_LOG_1.md
│   │   ├── README.md
│   │   └── runs/acme-app#42-r1/   (copy: contract, reports, verdicts, PR body, plan critique, manual attachments)
│   ├── runs/
│   │   └── acme-app#42-r1/        (factory run artifacts, written by the runner)
│   ├── scripts/
│   │   └── test-auth-flow.sh
│   └── notes/
│       └── api-design-options.md
├── 43-fix-login-bug/
│   ├── archive/
│   │   ├── SCRATCHPAD_43.md
│   │   └── README.md
│   └── notes/
└── .gitignore
```

Key conventions:
- Top-level directories match code repo branch names
- `archive/` subdirectory replaces `docs/dev/cc-archive/{timestamp}-{issue}/`
- `scripts/` for ad hoc scripts that shouldn't be committed to code repo
- `notes/` for freeform dev notes, research, etc.
- `runs/{run_id}/` holds a factory run's artifacts (docs/FACTORY_CLI.md). They stay there, since the factory database records their paths; `archive-work` copies the contract, reports, verdicts, PR body, plan critique (`critique.json`) and the attachments of agent-assisted manual checks into `archive/runs/{run_id}/` and closes the run
- No timestamp prefix on branch directories (the branch name IS the identifier)
- Timestamp stays on archive artifacts if multiple archives per branch

### 3. Hook (archive-session-log.sh)

The hook always writes `SESSION_LOG_{N}.jsonl` to the **project root**, regardless of context-path configuration. This keeps session logs alongside the active scratchpad during work. The `archive-work` skill is responsible for moving session logs to the context directory at archive time. Each log holds only the conversation since the previous log (see [Session Archiving](SESSION-ARCHIVING.md#what-a-session-log-covers)).

### 4. Modified Skill (archive-work)

The archive-work skill gains context-path awareness:
1. Read the `context-path` setting with `scripts/get-context-path.sh` (see [How the setting is read](#how-the-setting-is-read))
2. If set, archive to `{context-path}/{branch}/archive/` instead of `docs/dev/cc-archive/`
3. Scratchpad is copied to context directory, then removed from code repo (`git rm`)
4. Session logs are moved from project root to the archive directory
5. README summary still generated
6. Commit in code repo only removes the scratchpad (clean)
7. Context directory changes are left for the operator to commit/push separately

### 5. INDEX.md Manifest

The `archive-work` skill maintains an `INDEX.md` file at the root of the context directory. Each time work is archived, a row is added to a chronological table:

```
{context-path}/INDEX.md
```

**Format:**

```markdown
# Archive Index

| Archived | Branch | Issue | Status |
|----------|--------|-------|--------|
| 2026-02-25 | 44-refactor-api | [#44](url) Refactor API | Merged |
| 2026-02-20 | 43-fix-login-bug | [#43](url) Fix login bug | Merged |
| 2026-02-13 | 42-add-authentication | [#42](url) Add authentication | Merged |
```

- Rows are newest-first (most recent archive at the top)
- Created automatically on first archive if it doesn't exist
- `Status` matches the archive README: `Merged`, `Completed`, or `Abandoned`
- Renders correctly in both Obsidian and GitHub markdown

The `INDEX.md` file is outside the code repo and not auto-committed. Commit it alongside other context directory changes when desired.

### 6. New Skill (stash-artifact)

A lightweight skill for saving ad hoc scripts and notes to the context directory:

Triggers: "stash this script", "save this to context", "keep this outside the repo"

Behavior:
1. Read context-path with `scripts/get-context-path.sh`
2. Determine current branch
3. Copy/write the artifact to `{context-path}/{branch}/scripts/` or `{context-path}/{branch}/notes/`
4. Report location

### 7. Manifest Database

The manifest database is **not** stored under context-path. It is one SQLite file per user, shared by every project, because work items carry their repo and dependencies cross repos. The manifest CLI (`scripts/manifest.sh`) finds it in this order:

1. `--data-dir <path>` uses `{path}/manifest.db`
2. `$ESCAPEMENT_MANIFEST_DIR/manifest.db`
3. `${XDG_DATA_HOME:-~/.local/share}/escapement/manifest.db`

`manifest.sh db-path` prints the location without opening the database. Seed files and other manifest artifacts that the skills write per project still go under `{context-path}/manifest/`.

The schema is versioned with `PRAGMA user_version` and upgraded in place by ordered migrations (`manifest/migrations.ts`).

## What Doesn't Change

- setup-work: still creates scratchpads in project root (they're active working files)
- do-work: still reads scratchpads from project root
- commit-changes: unchanged
- create-pr: unchanged
- review-pr: unchanged
- prime-session: unchanged (but could learn to read context dir for additional context)

## Backward Compatibility

- No `context-path` in CLAUDE.md -> everything works exactly as before
- Context path set -> only archive-work, stash-artifact and the manifest skills change behavior
- A `context-path` line that is not under `## Escapement Settings` is now ignored, with a warning (#57). Earlier versions accepted it anywhere in CLAUDE.md, including inside code examples
- Existing archives in `docs/dev/cc-archive/` are not migrated automatically
- Before #58 the manifest database was at `{context-path}/manifest/manifest.db`, found through the plugin's own CLAUDE.md. Copy an existing one to the shared location, or point `ESCAPEMENT_MANIFEST_DIR` at its directory

## Obsidian Compatibility

The context directory is plain markdown files in a git repo. If the operator points Obsidian at it, they get:
- Full-text search across all branches' artifacts
- Graph view linking sessions to issues
- Backlinks from notes to scratchpads
- Tags in frontmatter for filtering

This is not an Obsidian plugin. It's just a directory of markdown that Obsidian can consume.

## Future Considerations

- **Branch auto-creation**: setup-work could create the branch directory in context repo automatically
- **Context loading**: prime-session could read recent context from the sibling directory
- **Cross-project context**: multiple projects could share a context root (`~/dev-context/`)
