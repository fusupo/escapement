---
name: archive-work
description: Archive completed scratchpads and session logs to project history. Invoke when user says "archive this work", "clean up scratchpad", "archive scratchpad", or after PR is merged.
tools:
  - Read
  - Write
  - Edit
  - Bash:mkdir *
  - Bash:mv *
  - Bash:cp *
  - Bash:realpath *
  - Bash:git *
  - Bash:python3 *
  - Bash:bash *
  - Bash:rm *
  - Bash:find *
  - Glob
  - Grep
  - AskUserQuestion
  - Skill
  - mcp__github__*
---

# Archive Work Skill

## Purpose

Archive completed scratchpads and development artifacts to maintain clean project roots while preserving work history for future reference. This skill organizes completed work into a structured archive.

**Context-path aware:** If the project's Escapement Settings (`.escapement.md`, else CLAUDE.md) define a `context-path`, archives are written to the external context directory instead of `docs/dev/cc-archive/`. This keeps the code repo clean of development artifacts.

## Natural Language Triggers

This skill activates when the user says things like:
- "Archive this work"
- "Clean up the scratchpad"
- "Archive scratchpad"
- "Move scratchpad to archive"
- "We're done, archive everything"
- After PR merge: "PR merged, let's clean up"

## Workflow Execution

### Phase 1: Detect Context Path

**Read the context-path setting** with the shared parser:

```bash
CONTEXT_PATH=$(bash "${CLAUDE_PLUGIN_ROOT}/scripts/get-context-path.sh" --absolute)
```

With `--absolute` it reads the main checkout's `.escapement.md`, or its CLAUDE.md when it has none (#133), and prints an absolute path resolved from the main checkout, so every worktree of the repository, wherever it lives, gets the same directory: use the path as printed (#88). It reads only the `## Escapement Settings` section and ignores fenced code blocks, so documentation examples such as this one never match:

```markdown
## Escapement Settings

- **context-path**: ../myproject-ctx
```

Empty output means context-path is not set. Don't grep or sed `.escapement.md` or CLAUDE.md for the setting yourself: the first match is often an example (#57), and only the script knows which file applies.

**If context-path is set** (non-empty output):
- Use the path as printed: it is already absolute
- Determine current branch name
- Target directory: `{context-path}/{branch}/archive/`
- Create the directory structure if it doesn't exist
- Set `ARCHIVE_MODE=context`

**If context-path is NOT set:**
- Fall back to `docs/dev/cc-archive/` (existing behavior)
- Set `ARCHIVE_MODE=in-repo`

### Phase 1.5: Capture Session Tail

The PreCompact hook only writes session logs at compaction, so the conversation since the last compaction (or the last archive) has no log yet. Save it now so it is archived with this work, not with whichever issue the next compaction happens in. Run this **before** Phase 2 so the new log is found with the others.

1. **Slice the current session's transcript** without moving its cursor yet:
   ```bash
   SLICER="${CLAUDE_PLUGIN_ROOT}/scripts/slice-session-log.sh"
   TRANSCRIPT=$(bash "$SLICER" find "${CLAUDE_CODE_SESSION_ID:-}") &&
     bash "$SLICER" slice "$TRANSCRIPT" . --no-advance
   ```
   - `find` fails (no `CLAUDE_CODE_SESSION_ID`, or no transcript): warn `Session tail not captured: {error}` and go on to Phase 2.
   - `EMPTY`: nothing new since the last log. Go on to Phase 2.
   - Otherwise it prints `FILE=… START=… END=… LINES=…`. Keep `FILE` and `END`.

2. **Check whose conversation it is.** Transcript entries record the git branch and the directory they happened in. `scripts/session-tail-gate.py` decides from them whether the tail is this issue's work (#123):
   ```bash
   BASE=$(bash "${CLAUDE_PLUGIN_ROOT}/scripts/factory.sh" --json check 2>/dev/null |
     python3 -I -c 'import json, sys; print(json.load(sys.stdin)["result"]["target_ref"] or "")' 2>/dev/null)
   if [ -z "$BASE" ]; then
     if git rev-parse --verify --quiet refs/remotes/origin/develop >/dev/null; then BASE=develop; else BASE=main; fi
   fi
   python3 -I "${CLAUDE_PLUGIN_ROOT}/scripts/session-tail-gate.py" "$FILE" \
     --branch "$(git branch --show-current)" --base "$BASE" --root "$(git rev-parse --show-toplevel)"
   ```
   The base branch is `factory check`'s `target_ref` (the project's `base-branch` setting, else `develop` when origin has it, else `main`), which `check` gives even for a project not set up for the factory. When the runner isn't installed, the block falls back to the same defaults.

   It prints one JSON line: `decision` (`include` or `ask`), `reason`, `branches` (entries per branch), and the `first` and `last` timestamps. The tail is this issue's work, and `decision` is `include`, when:
   - every entry from the first one on the current branch (the issue branch) onwards is on it;
   - every entry before that is on a detached `HEAD` or the base branch, as setup-work's often are;
   - and those earlier entries are in this worktree: its root or a directory below it, never the main checkout or another worktree.

   Any other named branch, `HEAD` or base-branch entries after the issue branch started, or no entry on the issue branch, gives `ask`. On the base branch itself or a detached HEAD (archiving from `develop` after a merge, say) there is no issue branch to anchor on, so the old rule applies: `include` only when every entry is on the current branch. Phase 1.6 runs the same script on the slice of every other session that worked on the issue (#89).

3. **Include or leave it,** from the script's `decision`:
   - **`include`:** include it without asking. Run `bash "$SLICER" commit "$TRANSCRIPT" "$END"` and report `Captured session tail: {LINES} lines -> {FILE}`.
   - **`ask`** (e.g. archiving from `develop` after a merge, or a session that moved on to other work), ask, with `{branch: count, ...}` from `branches` and `{first}` and `{last}` from the script:
     ```
     AskUserQuestion:
       question: "The session since the last log ({LINES} lines, {size}, {first} to {last}) ran on branches {branch: count, ...}. Include it in this archive?"
       header: "Session tail"
       options:
         - label: "Include in this archive"
           description: "Archive it with this work"
         - label: "Leave for the next log"
           description: "Don't archive it now; the next session log picks it up"
     ```
     - **Include:** run `bash "$SLICER" commit "$TRANSCRIPT" "$END"`
     - **Leave:** `rm "$FILE"`. The cursor stays put, so nothing is lost.
   - **No decision** (the script failed): ask the same question, with "branches unknown" in place of the counts.

The rest of this archive-work run lands in the session's next log.

### Phase 1.6: Capture Other Sessions

Phase 1.5 saves only this session. Other sessions that worked on the issue, such as a factory run in its own worktree, are only archived if they were compacted, and then only when their logs are in this root. Find and save them too, so compacting first is optional (#89). Run this **after** Phase 1.5 and **before** Phase 2.

`scripts/find-session-transcripts.py` finds them: the Claude Code transcripts of this repository's worktrees only, the main checkout, every worktree in `git worktree list`, every factory run recorded for this repository (`factory status --all`) and the worktrees `scripts/worktree.sh` keeps, removed ones included. A transcript counts only when it started in one of them, so a sibling repository whose path starts the same way is left out (#129). It is the issue's when it ran on the issue branch, or in the run's worktree during the run. It slices each with `slice-session-log.sh` and gates each slice with `session-tail-gate.py`, as Phase 1.5 does. Session logs the PreCompact hook wrote into another worktree's root are gated where they are, and moved here (`slice-session-log.sh adopt`) only when included. Subagent transcripts are never archived: only each session's main conversation.

1. **Block A: find and slice the sessions** without moving any cursor. It reads the run (the scratchpad's `**Run:**` line) and the issue branch (the run's branch, else the scratchpad's `**Feature branch:**`, else the current branch) itself:
   ```bash
   PLUGIN="${CLAUDE_PLUGIN_ROOT}"
   SCRATCHPAD="SCRATCHPAD_{issue_number}.md"
   BASE=$(bash "$PLUGIN/scripts/factory.sh" --json check 2>/dev/null |
     python3 -I -c 'import json, sys; print(json.load(sys.stdin)["result"]["target_ref"] or "")' 2>/dev/null)
   if [ -z "$BASE" ]; then
     if git rev-parse --verify --quiet refs/remotes/origin/develop >/dev/null; then BASE=develop; else BASE=main; fi
   fi
   RUN_ID=$(sed -n 's/^- \*\*Run:\*\* \([^ ]*\).*/\1/p' "$SCRATCHPAD" 2>/dev/null | head -n 1)
   STATUS=""
   [ -n "$RUN_ID" ] && STATUS=$(bash "$PLUGIN/scripts/factory.sh" --json status "$RUN_ID" 2>/dev/null)
   field() {
     printf '%s' "$STATUS" | python3 -I -c 'import json, sys; print(json.load(sys.stdin)["result"]["run"].get(sys.argv[1]) or "")' "$1" 2>/dev/null
   }
   ISSUE_BRANCH=$(field branch)
   [ -n "$ISSUE_BRANCH" ] || ISSUE_BRANCH=$(sed -n 's/^- \*\*Feature branch:\*\* \([^ ]*\).*/\1/p' "$SCRATCHPAD" 2>/dev/null | head -n 1)
   [ -n "$ISSUE_BRANCH" ] || ISSUE_BRANCH=$(git branch --show-current)
   if [ -z "$ISSUE_BRANCH" ] || [ "$ISSUE_BRANCH" = "$BASE" ]; then
     echo "Other sessions not searched: no issue branch"
   else
     set -- --branch "$ISSUE_BRANCH" --base "$BASE" --exclude-session "${CLAUDE_CODE_SESSION_ID:-}"
     MANAGED=$(bash "$PLUGIN/scripts/worktree.sh" path _ 2>/dev/null) && set -- "$@" --managed-base "$(dirname "$MANAGED")"
     WT=$(field worktree_path); [ -n "$WT" ] && set -- "$@" --extra-worktree "$WT"
     SINCE=$(field started_at); [ -n "$SINCE" ] && set -- "$@" --since "$SINCE"
     UNTIL=$(field ended_at); [ -n "$UNTIL" ] && set -- "$@" --until "$UNTIL"
     ALL=$(bash "$PLUGIN/scripts/factory.sh" --json status --all 2>/dev/null)
     printf '%s' "$ALL" | python3 -I "$PLUGIN/scripts/find-session-transcripts.py" prepare "$@" --runs-json -
   fi
   ```
   - `Other sessions not searched: no issue branch`: there is no branch to look for (archiving on the base branch with no run and no `**Feature branch:**`). Go on to Phase 2.
   - Otherwise it prints the pending list, also kept in the git dir as `escapement-session-pending.json` for block B. Each entry has a `key`, its `kind` (`slice`, or `hook_log` for a log in another worktree), the `root` it ran in, `lines`, `size`, `first` and `last` timestamps, `branches` (entries per branch) and the gate's `decision`. Slices wait in the git dir (`escapement-session-stage`), not in this root: block B numbers them together with the hook logs, in order. A leftover from an unfinished earlier block A is cleared first, but only files that are provably its slices; anything else is left in place with a `left in place: …` warning, so a newer log is never removed (#129).
   - Anything under `errors` (a slice that failed): report it in one line each and go on. That session's cursor hasn't moved, so nothing is lost.

2. **Ask once about the undecided ones.** Entries whose `decision` is `include` are this issue's work and need no question. If any entry's `decision` is `ask` (another branch, base-branch work after the issue branch, or a directory outside its worktree), ask about all of them in one `AskUserQuestion` call, one question per entry, up to four per call:
   ```
   AskUserQuestion:
     questions:   # one per `ask` entry
       - question: "{Session | Hook log} {key} ({root}, {lines} lines, {size}, {first} to {last}) ran on branches {branch: count, ...}. Include it in this archive?"
         header: "{key}"
         multiSelect: false
         options:
           - label: "Include in this archive"
             description: "Archive it with this work"
           - label: "Leave for a later log"
             description: "A slice is removed and its cursor stays put; a hook log stays in its worktree"
   ```
   With more than four, ask the rest the same way in further calls. With no `ask` entry, don't ask.

3. **Block B: keep what was included.** Always run it, even with nothing selected: it is what commits the cursors of the `include` entries:
   ```bash
   python3 -I "${CLAUDE_PLUGIN_ROOT}/scripts/find-session-transcripts.py" finish --include '{keys the operator included, comma-separated}'
   ```
   It brings each kept slice and hook log into this root through `slice-session-log.sh adopt`, under the next free number, in order: sessions by their first timestamp, and within a session its hook logs before its slice (#129). A slice's cursor is committed only once the slice is here. It removes each declined slice (its cursor stays, so a later log picks it up), and leaves each declined hook log where it is. It prints one line per entry, such as `SESSION_LOG_4 <- session 3ed564b9 (/home/me/run-wt, lines 1-1631)` or `declined: session 1a2b3c4d (…), left for a later log`. Keep those lines for Phase 4's Sessions table and Phase 7.

### Phase 2: Detect Artifacts (Parallel)

**Execute these searches in parallel** for faster detection:

1. **Find Scratchpads:**
   - `Glob: SCRATCHPAD_*.md` in project root
   - Identify issue numbers from filenames

2. **Find Session Logs:**
   - `Glob: SESSION_LOG_*.jsonl` in project root (current format — raw JSONL transcripts)
   - `Glob: SESSION_LOG_*.md` in project root (legacy format — pre-converted markdown)
   - These are created by the PreCompact hook at each compaction, by Phase 1.5 for the session tail, and by Phase 1.6 for the other sessions that worked on the issue (slices and adopted hook logs)
   - Each covers only the conversation since the previous log, not the whole session
   - Associate with scratchpad (same issue context)

3. **Find Other Related Files:**
   - Related temporary files
   - Claude Code conversation exports

4. **Check Git Status:**
   - Current branch for context
   - Recent commits for PR detection
   - HEAD SHA for linking

5. **Find a Factory Run:** setup-work records an authorized run in the scratchpad's `## Factory Run` section (`**Run:** {run_id}`). When there is one:
   ```bash
   FACTORY="${CLAUDE_PLUGIN_ROOT}/scripts/factory.sh"
   bash "$FACTORY" --json status '{run_id}'
   ```
   Note `.result.run.artifact_dir`, `.result.run.state` and `.result.run.pr_number` for Phase 6.5. Single-quote the run ID: it contains `#`. No section, or `status` fails (`no_such_run`), means there's no run to archive.

   **Is the run settled?** (#123) When `.result.run.state` is `pr_open` and `.result.authorization` is not null, read the run's PR as the agent with the GitHub MCP tools, owner and repo from `.result.run.repo` (`owner/repo`):
   ```
   mcp__github__pull_request_read:
     method: get
     owner: {owner}
     repo: {repo}
     pullNumber: {pr_number}
   ```
   When it reports the PR merged (`merged` is true, or `merged_at` is set), note `RUN_SETTLED`: the run's outcome is decided, and archiving and closing it are covered by its authorization, so Phase 5 doesn't ask. Anything else leaves it unset: no run, another state, no active authorization, a PR still open or closed unmerged, or a read that fails.

   This reads `status`'s `.result.authorization`, the run's active authorization, which only closing the run, revoking it or a new approval ends. It is not `factory authorization`, the matcher do-work and commit-changes use: that one refuses past the run deadline, which a merge usually comes after, and from any other branch or checkout, where an archive after a merge usually runs. The runner still reads the PR itself when Phase 6.5 closes the run, and records the outcome from that.

**After parallel detection, verify completion:**
- Check if scratchpad tasks are all complete
- Check if PR was created/merged
- Warn if work appears incomplete

### Phase 3: Determine Archive Location

**Context Mode (context-path set):**

```
{context-path}/
└── {branch-name}/
    └── archive/
        ├── SCRATCHPAD_{issue_number}.md
        ├── SESSION_LOG_1.md          # Converted from .jsonl during archive
        ├── SESSION_LOG_2.md          # (or legacy .md moved directly)
        └── README.md
```

No timestamp prefix on the branch directory — the branch name is the identifier.
If multiple archives exist for the same branch (rare), add a timestamp suffix to the archive directory.

**In-Repo Mode (no context-path):**

```
docs/dev/cc-archive/
└── {YYYYMMDDHHMM}-{issue-number}-{brief-description}/
    ├── SCRATCHPAD_{issue_number}.md
    ├── SESSION_LOG_1.md (converted or legacy)
    └── README.md (summary)
```

**Note:** The final archive always contains `.md` files only. Any `.jsonl` files are converted to markdown during archiving (see Phase 4).

### Phase 3.5: Convert JSONL Session Logs to Markdown

**For each `SESSION_LOG_*.jsonl` file found in Phase 2**, convert to markdown before archiving.

The conversion uses `scripts/convert-session-log.py` from the Escapement plugin directory (`${CLAUDE_PLUGIN_ROOT}`).

**For each `.jsonl` file:**

```bash
CODE_SHA=$(git rev-parse --short HEAD)
python3 "${CLAUDE_PLUGIN_ROOT}/scripts/convert-session-log.py" \
  SESSION_LOG_{N}.jsonl SESSION_LOG_{N}.md "$CODE_SHA"
rm SESSION_LOG_{N}.jsonl
```

This produces a markdown file with:
- Metadata table (session ID, branch, timestamp, code SHA)
- Conversation sections (`### User` / `### Assistant` / `### Summary`)
- Tool use in collapsible `<details>` blocks
- Thinking blocks and system messages stripped
- Long content truncated to 100 lines

Because each log covers only its own stretch of the session, the metadata Timestamp is when that stretch began (usually the previous compaction), not when the session started.

**The resulting `.md` file** is ready to be moved to the archive directory in Phase 4 (alongside any legacy `.md` session logs).

**Legacy `.md` files:** Session logs already in `.md` format (from before this change) need no conversion — they pass through to Phase 4 directly.

### Phase 4: Prepare Archive

1. **Create Archive Directory:**

   **Context mode:**
   ```bash
   CONTEXT_PATH=$(bash "${CLAUDE_PLUGIN_ROOT}/scripts/get-context-path.sh" --absolute)
   BRANCH=$(git branch --show-current)
   ARCHIVE_DIR="$CONTEXT_PATH/$BRANCH/archive"
   mkdir -p "$ARCHIVE_DIR"
   ```

   **In-repo mode:**
   ```bash
   TIMESTAMP=$(date +%Y%m%d%H%M)
   ARCHIVE_DIR="docs/dev/cc-archive/${TIMESTAMP}-{issue-number}-{description}"
   mkdir -p "$ARCHIVE_DIR"
   ```

2. **Generate Archive Summary:**
   Create `README.md` in archive folder:
   ```markdown
   # Issue #{issue_number} - {title}

   **Archived:** {date}
   **Branch:** {branch_name}
   **Code SHA:** {HEAD sha at time of archive}
   **PR:** #{pr_number} (if applicable)
   **Status:** {Completed/Merged/Abandoned}

   ## Summary
   {Brief description of what was accomplished}

   ## Key Decisions
   {Extract from scratchpad Decisions Made section}

   ## Files Changed
   {List of files that were modified}

   ## Lessons Learned
   {Any notable insights from Work Log}

   ## Sessions
   {One row per session log, from Phase 1.5 and Phase 1.6's lines; leave out when there are none}

   | Log | Session | Worktree | Lines |
   |---|---|---|---|
   | SESSION_LOG_{N} | {session id, first 8} | {root} | {START}-{END}, or "hook log" |
   ```

3. **Move Files:**

   **Context mode:**
   ```bash
   # Copy scratchpad to context directory FIRST (before git rm deletes it)
   cp SCRATCHPAD_{issue_number}.md "$ARCHIVE_DIR/"

   # Then remove scratchpad from code repo tracking
   git rm SCRATCHPAD_{issue_number}.md

   # Move converted session logs from project root (.md only — .jsonl already
   # converted and deleted in Phase 3.5)
   for log in SESSION_LOG_*.md; do
     if [ -f "$log" ]; then
       mv "$log" "$ARCHIVE_DIR/"
     fi
   done
   ```

   **In-repo mode (existing behavior):**
   ```bash
   git mv SCRATCHPAD_{issue_number}.md "$ARCHIVE_DIR/"

   for log in SESSION_LOG_*.md; do
     if [ -f "$log" ]; then
       mv "$log" "$ARCHIVE_DIR/"
     fi
   done
   git add "$ARCHIVE_DIR"/SESSION_LOG_*.md 2>/dev/null || true
   ```

   **Important (context mode):** Copy the scratchpad BEFORE `git rm` — `git rm` deletes
   the working tree copy. The scratchpad content is preserved in the context directory.
   The context directory is NOT a git repo managed by this skill — the operator handles
   that separately.

### Phase 4.5: Project Lore Retro

Before confirming the archive, perform a retro pass on `PROJECT_LORE.md` — the cumulative, cross-branch record of non-obvious project context. The archive moment is the highest-signal time for this: the work is done, but the mental model is still loaded.

**Lore file location (cumulative, NOT under `{branch}/`):**
- Context mode: `{context-path}/PROJECT_LORE.md`
- In-repo mode: `PROJECT_LORE.md` at project root

**What the lore file captures** (each entry: one line, tagged, with a *why*):
- `[invariant]` — load-bearing constraints that must hold
- `[gotcha]` — surprising behaviors in tools/libs/system
- `[glossary]` — project-specific vocabulary
- `[coupling]` — non-obvious "change X, check Y" relationships
- `[do-not-touch]` — looks refactorable, has hidden constraints

**Inclusion test:** *would a future session waste time, repeat a mistake, or make a wrong choice without this?* If no, skip.

**Out of scope:** what code does (readable from source), what changed (git history), current task state (scratchpad), retrospective narrative ("this was tricky"), full decision records (if still load-bearing, it's an invariant).

**Format bias:** high-signal, grep-able one-liners over narrative. Context is expensive.

#### Steps

1. **Identify scope of work:**
   ```bash
   MERGE_BASE=$(git merge-base HEAD origin/main 2>/dev/null || git merge-base HEAD main)
   CHANGED_FILES=$(git diff --name-only "$MERGE_BASE" HEAD)
   ```

2. **Reconcile (edit/remove stale entries):**
   If `PROJECT_LORE.md` exists at the resolved path:
   - Read it
   - Identify entries that reference files or domains in `$CHANGED_FILES`
   - Surface those entries to the user as "potentially affected by this work"
   - For each flagged entry, ask the user whether to keep / edit / remove:
     ```
     AskUserQuestion:
       question: "This lore entry may be stale after this work. Action?"
       header: "Reconcile"
       options:
         - "Keep as-is"
         - "Edit (I'll provide replacement text)"
         - "Remove"
     ```
   - Apply user choices. Skip this step if no entries are flagged.

3. **Capture new entries:**
   Ask the user whether the completed work surfaced lore worth capturing:
   ```
   AskUserQuestion:
     question: "Any new project lore from this work?"
     header: "Capture"
     options:
       - "Yes, walk me through categories"
       - "No, skip"
   ```
   If yes, for each category prompt the user for entries, applying the inclusion test. When in doubt, **don't add** — noise is worse than omission.

4. **Write `PROJECT_LORE.md`:**
   Maintain this structure (initialize if newly creating):
   ```markdown
   # Project Lore

   Non-obvious context for future sessions. Each entry: one-line rule, *why*.
   Inclusion test: would a future session waste time, repeat a mistake, or
   make a wrong choice without this?

   ## Invariants
   - rule — *why: reason*

   ## Gotchas
   - rule — *why: reason*

   ## Glossary
   - term — *why: definition/context*

   ## Coupling
   - rule — *why: reason*

   ## Do-not-touch
   - rule — *why: reason*
   ```

5. **First-run nudge (CLAUDE.md reference):**
   If `PROJECT_LORE.md` was **newly created** in this retro, check whether the project's `CLAUDE.md` already references it:
   ```bash
   grep -q "PROJECT_LORE" CLAUDE.md
   ```
   If no match, offer to add a reference so the file auto-loads in future sessions:
   ```
   AskUserQuestion:
     question: "Add @{lore-path}/PROJECT_LORE.md reference to CLAUDE.md so it auto-loads?"
     header: "Auto-load"
     options:
       - "Yes, add reference"
       - "No, I'll handle it manually"
   ```
   If yes, append to CLAUDE.md under an appropriate section (e.g., after "Escapement Settings" or in a "Project Context" section):
   ```markdown
   ## Project Context

   @{relative-path-to-lore-file}
   ```
   - Context mode: `@../myproject-ctx/PROJECT_LORE.md` (or whatever the resolved path is)
   - In-repo mode: `@PROJECT_LORE.md`

   This is a **one-time nudge**, not enforcement — the user retains control.

#### Skip condition

If all of the following are true, skip the retro entirely:
- No scratchpad tasks completed
- No code changes (empty `$CHANGED_FILES`)
- No existing `PROJECT_LORE.md` to reconcile

In that case, there is nothing to reconcile and unlikely genuine lore to capture.

### Phase 5: Confirm with User

**A settled run (`RUN_SETTLED`, Phase 2 step 5): don't ask.** Its PR has merged and its authorization is active, so archiving and closing it are covered. Show the destination info below and the factory-run preview, say in one line `Not asking: PR #{pr_number} of factory run {run_id} has merged`, and go on as **Yes, archive and commit**: Phase 6, then Phase 6.5 copies the run's artifacts and closes it with `--close`.

**Otherwise ask, as always:** no factory run, a run with no active authorization, a PR still open, a PR closed unmerged, or a PR read that failed.

```
AskUserQuestion:
  question: "Ready to archive this work?"
  header: "Archive"
  options:
    - "Yes, archive and commit"
      description: "Move files to archive and create commit"
    - "Archive without commit"
      description: "Move files but don't commit yet"
    - "Show me what will be archived"
      description: "Preview the archive operation"
    - "Cancel"
      description: "Keep scratchpad in current location"
```

**Context mode additional info:**
```
Archive destination: {resolved context path}/{branch}/archive/
   (outside code repo — context directory)

Code repo changes:
   - SCRATCHPAD_{issue_number}.md will be removed (git rm)

Context directory changes:
   - Scratchpad, session logs, and summary will be written
   - You'll need to commit the context directory separately if it's git-tracked
```

**With a factory run (Phase 2, step 5), also show:**
```
Factory run {run_id} ({state}, PR #{pr_number}):
   - contract, reports, verdicts, PR body, plan critique and manual-check attachments copied to {archive}/runs/{run_id}/
   - the run is closed: merged if its PR merged, otherwise abandoned
```

### Phase 6: Execute Archive

1. **Move Files** (per Phase 4 instructions based on mode)

2. **Write README.md** to archive directory

3. **Update INDEX.md** (context mode only)

   **Skip this step entirely if `ARCHIVE_MODE=in-repo`.**

   When `ARCHIVE_MODE=context`, maintain a chronological manifest at the context-path root:

   ```
   INDEX_FILE="{context-path}/INDEX.md"
   ```

   **Algorithm:**

   1. Read `INDEX_FILE` with the Read tool (if it exists)
   2. If the file does not exist, initialize it with this header:
      ```markdown
      # Archive Index

      | Archived | Branch | Issue | Status |
      |----------|--------|-------|--------|
      ```
   3. Build a new row from the archive metadata (already available from Phase 2/4):
      ```
      | {YYYY-MM-DD} | {branch} | [#{issue_number}]({issue_github_url}) {issue_title} | {status} |
      ```
      - `{YYYY-MM-DD}`: today's date
      - `{branch}`: the branch being archived (from `git branch --show-current`)
      - `{issue_number}`, `{issue_title}`, `{issue_github_url}`: from the scratchpad
      - `{status}`: the same value used in the archive README (Merged, Completed, or Abandoned)
   4. Append the new row **at the end** of the table so that entries are in chronological order (oldest first, newest last)
   5. Write the full updated content back with the Write tool

   **Example result after two archives:**
   ```markdown
   # Archive Index

   | Archived | Branch | Issue | Status |
   |----------|--------|-------|--------|
   | 2026-02-20 | 43-fix-login-bug | [#43](https://github.com/owner/repo/issues/43) Fix login bug | Merged |
   | 2026-02-25 | 44-refactor-api | [#44](https://github.com/owner/repo/issues/44) Refactor API | Merged |
   ```

4. **Commit in Code Repo:**
   If user opted to commit:

   **Context mode:**
   ```
   Skill: commit-changes

   # Commit message will be:
   # 📚🗃️ chore(docs): Archive work for issue #{issue_number}
   #
   # Scratchpad archived to context directory
   # PR: #{pr_number}
   ```

   The commit only contains the removal of the scratchpad from project root.
   No archive files are added to the code repo.

   **In-repo mode:**
   ```
   Skill: commit-changes

   # Commit message will be:
   # 📚🗃️ chore(docs): Archive work for issue #{issue_number}
   #
   # Completed work archived to docs/dev/cc-archive/
   # PR: #{pr_number}
   ```

### Phase 6.5: Archive the Factory Run

Only when Phase 2 found a run. Its artifacts stay where they are (the factory database records their paths); the archive keeps a copy of what explains the outcome. Logs, test results and review snapshots are left out: they are large, and they stay in the artifact dir. The attachments of agent-assisted manual checks (`manual/{evidence_id}/`: observations and screenshots, #103) are copied: a report's `manual_outcomes` names them as evidence for a human's outcome. So is the plan critique (`critique.json`, written by `factory record-critique`, #99) when the run has one: it records what the critic found before approval and what became of each finding.

1. **Copy** the contract, every report revision, the verdicts, the PR body, the plan critique and the manual-check attachments into `{ARCHIVE_DIR}/runs/{run_id}/`, keeping their layout:
   ```bash
   ART='{artifact_dir}'
   DEST="$ARCHIVE_DIR/runs/{run_id}"
   (cd "$ART" && find . -type f \( -name contract.json -o -name review.json -o -name report.json -o -name 'report.r[0-9]*.json' -o -path ./pr/body.md -o -path ./critique.json -o -path './manual/*' \)) |
     while IFS= read -r f; do mkdir -p "$DEST/$(dirname "$f")" && cp "$ART/$f" "$DEST/$f"; done
   ```
   In in-repo mode, also `git add "$DEST"` so the copy is committed with the archive.

2. **Record it and close the run**, so the worktree can start its next run:
   ```bash
   bash "$FACTORY" --json archive '{run_id}' --path "$DEST" --close
   ```
   - **`.ok`:** the run is `closed`, as `.result.closed` (`merged` when its PR merged, `abandoned` when it had none or it was closed unmerged). `.result.operator_action` records what the operator did with the PR, for judging the gate later (#110): `merged_as_is` (merged at the validated head with no changes requested), `changes_requested` (merged after a change request or with commits pushed after validation), `rejected` (closed unmerged after a change request) or `abandoned`. Report it in Phase 7; `.result.closed` is unchanged, so route on that as before. `.result.merge_sha` is the PR's merge commit, recorded on the run (#117): report it in Phase 7. It is null when the run was abandoned, or when GitHub reported no merge commit.
   - **Refused `pr_open`:** the PR is still open. Ask:
     ```
     AskUserQuestion:
       question: "PR #{pr_number} of factory run {run_id} is still open. Close the run anyway?"
       header: "Factory run"
       options:
         - label: "Leave the run open"
           description: "Record the archive path only; close it after the PR is merged or closed"
         - label: "Close as abandoned"
           description: "The PR stays as it is; the run is closed as abandoned"
     ```
     **Leave open:** `factory archive '{run_id}' --path "$DEST"`. **Close:** add `--abandon`.
   - **Refused `no_agent_token`:** reading the PR's state needs the agent's GitHub token. Record the path without `--close`, and tell the operator to close the run later with `factory archive '{run_id}' --path "$DEST" --close`.
   - **Refused `not_github`:** reading the PR's state needs the agent's token, which is only ever sent to github.com, and origin is now on another host (the message names it). Record the path without `--close`, and tell the operator why: the run can be closed with `--close` once origin is back on github.com, or with `--abandon`.

3. **Sweep for reverts** of this repository's merged runs (#117), after a close that succeeded (`.result.closed` set). It runs every time, with no question to the operator:
   ```bash
   bash "$FACTORY" --json reverts
   ```
   It reads local git only: `origin/{target}`, else the local target branch. It never fetches and never asks GitHub. Each newly found revert of a run's merged work (a commit saying `This reverts commit <sha>` for the run's merge SHA or one of its PR's own commits) is recorded once, as a `revert` event on that run.
   - **`.ok`:** in Phase 7, report each of `.result.recorded` (run, revert commit, the commit it reverts), and each `.result.scanned` ref with the tip it read, so a stale branch shows.
   - **Any failure or refusal:** one line in Phase 7, `reverts not checked: {message}`. It never undoes or blocks closing the run, which is already done, and it isn't retried. The next archive sweeps again.

### Phase 7: Report Result

**Context mode:**
```
Work archived successfully.

Context archive:
   {context-path}/{branch}/archive/

Files archived (to context directory):
   - SCRATCHPAD_{issue_number}.md
   - SESSION_LOG_*.md (if any existed)
   - README.md (summary generated)

Sessions (Phase 1.6, if any):
   - SESSION_LOG_{N} <- session {id} ({root}, lines {START}-{END} | hook log)
   - declined: {session or hook log} ({root}), left for a later log

Factory run (if any):
   - {run_id}: closed ({merged|abandoned}; operator action: {operator_action}; merge: {merge_sha}), or left open
   - Reverts: {N} recorded ({run_id}: {revert_sha} reverts {reverted_sha}), scanned {ref} at {tip}; or "reverts not checked: {message}"
   - Artifacts copied to {context-path}/{branch}/archive/runs/{run_id}/

INDEX.md updated:
   - {context-path}/INDEX.md
   - Added row: {date} | {branch} | #{issue_number} | {status}

Project lore (if changed):
   - {context-path}/PROJECT_LORE.md
   - {N} entries added / {M} reconciled

Code repo cleanup:
   - Removed SCRATCHPAD_{issue_number}.md (git rm)
   - Removed SESSION_LOG_*.md from project root

{If committed}
Code repo committed: {commit hash}
   - Removed: SCRATCHPAD_{issue_number}.md

Note: context directory changes are not auto-committed.
   If your context directory is git-tracked, commit separately:
   cd {context-path} && git add -A && git commit -m "Archive {branch} work"
```

**In-repo mode:**
```
Work archived successfully.

Archive location:
   docs/dev/cc-archive/{YYYYMMDDHHMM}-{issue-number}-{description}/

Files archived:
   - SCRATCHPAD_{issue_number}.md
   - SESSION_LOG_*.md (if any existed)
   - README.md (summary generated)

Cleaned up:
   - Removed scratchpad from project root (tracked via git mv)
   - Removed session logs from project root

Project lore (if changed):
   - PROJECT_LORE.md
   - {N} entries added / {M} reconciled

{If committed}
Committed: {commit hash}
   - Added: archive directory with scratchpad, session logs, README
   - Removed: SCRATCHPAD_{issue_number}.md from project root
   - Removed: SESSION_LOG_*.md from project root
   - Modified: PROJECT_LORE.md (if changed)
```

## Archive Options

### Option 1: Full Archive (Default)
- Move scratchpad to archive
- Generate summary README
- Commit the archive

### Option 2: Delete Only
If user prefers not to keep history (a factory run is left untouched: not copied, not closed):
```
AskUserQuestion:
  question: "How to handle the scratchpad?"
  options:
    - "Archive (keep history)"
    - "Delete (no history)"
    - "Keep in place"
```

### Option 3: Custom Location
Allow user to specify different archive location:
```
AskUserQuestion:
  question: "Archive to default location?"
  options:
    - "Yes, use {detected location}"
    - "Specify custom location"
```

## Error Handling

### No Scratchpad Found
```
No scratchpad found to archive.
   Looking for: SCRATCHPAD_*.md in project root
```

### Work Incomplete
```
Scratchpad has incomplete tasks:
   - {unchecked task 1}
   - {unchecked task 2}

   Archive anyway?
   1. Yes, archive incomplete work
   2. No, continue working first
```

### Context Path Not Found
```
Context path configured but directory not found:
   {context-path}

   Options:
   1. Create it now
   2. Fall back to in-repo archive
   3. Cancel
```

### Archive Directory Exists
```
Archive already exists for this branch
   {context-path}/{branch}/archive/

   Options:
   1. Merge into existing archive
   2. Create timestamped subdirectory
   3. Cancel
```

### No PR Created
```
No PR found for this work.

   Archive anyway?
   1. Yes, archive without PR reference
   2. No, create PR first
```

## Integration with Other Skills

**Invoked by:**
- `do-work` skill - After completing all tasks
- User directly after PR is merged

**Invokes:**
- `commit-changes` skill - To commit archive

**Calls:**
- `scripts/factory.sh` `status`, `archive` and `reverts` for a factory run (Phase 6.5)

**Reads from:**
- Scratchpad - Content to archive
- Git history - PR information
- CLAUDE.md - Context path setting

## Best Practices

### DO:
- Archive after PR is merged
- Include summary README
- Preserve decision history
- Use consistent archive location
- Commit code repo changes (scratchpad removal)
- Remember to commit context directory separately if git-tracked
- Use `git rm` for scratchpads in context mode (clean code repo history)
- Copy scratchpad to context dir BEFORE running git rm

### DON'T:
- Archive incomplete work without noting it
- Delete without archiving (lose history)
- Mix archives from different projects in one context directory
- Skip the summary README
- Leave scratchpads in project root long-term
- Assume the context directory auto-commits (it doesn't)
- Run `git rm` before copying the file (it deletes the working copy)

---

**Version:** 2.10.0
**Last Updated:** 2026-12-13
**Maintained By:** Escapement
**Changelog:**
- v2.10.0: Context-path comes from the project's `.escapement.md` when it has one (committed, or private and untracked in the main checkout), else CLAUDE.md, through `get-context-path.sh --absolute` (#133)
- v2.9.1: Phase 1.6 searches only this repository's worktrees: block A passes the runs recorded for it (`factory status --all`), and a transcript counts only when it started in one of them. Slices wait in the git dir and block B numbers a session's logs in order, hook logs first. A stale block A's leftovers are removed only when provably its slices (#129)
- v2.9.0: Phase 1.6 archives every other session that worked on the issue, with no compaction first: `scripts/find-session-transcripts.py` finds them (the issue branch, or the run's worktree during the run, removed worktrees included), slices each from its cursor and gates it; hook logs in other worktrees are adopted through `slice-session-log.sh adopt` when included; one question for what the gate can't decide; Phase 4's README gets a Sessions table. Subagent transcripts aren't archived (#89)
- v2.8.1: Read context-path with `get-context-path.sh --absolute`, resolved from the main checkout, so archives land in the same context directory from any worktree (#88)
- v2.8.0: Phase 1.5 decides the session tail with `scripts/session-tail-gate.py`: detached `HEAD` and base-branch entries before the issue branch, in the same worktree, are the issue's work, so setup's entries no longer trigger the question. Phase 2 reads a `pr_open` run's PR with the GitHub MCP tools (`mcp__github__*`), and Phase 5 doesn't ask for a run whose PR merged and whose authorization is active (#123)
- v2.7.0: Phase 6.5 reports the run's merge SHA, which `factory archive --close` now records, and then sweeps the repository for reverts of merged runs with `factory reverts`; a failed sweep is reported in one line and never blocks the close (#117)
- v2.6.1: Phase 6.5 handles `not_github` from `archive --close` (origin off github.com) like `no_agent_token`: record the path without `--close` and say why (#87)
- v2.6.0: Phase 6.5 reports the run's `operator_action` (`merged_as_is`, `changes_requested`, `rejected` or `abandoned`), which `factory archive --close` now records; `.result.closed` is unchanged (#110)
- v2.5.2: Phase 6.5 also copies the run's plan critique (`critique.json`) when it has one (#101)
- v2.5.1: Phase 6.5 also copies the attachments of agent-assisted manual checks (`manual/{evidence_id}/`) (#103)
- v2.5.0: Phase 6.5 archives a factory run: copies its contract, reports, verdicts and PR body, records archive_path and closes the run (merged or abandoned, from its PR) (#64)
- v2.4.1: Read context-path with scripts/get-context-path.sh, which ignores examples in fenced blocks and outside `## Escapement Settings` (#57)
- v2.4.0: Added Phase 1.5 Capture Session Tail — save the conversation since the last session log, with a branch check before including another branch's work (#55)
- v2.3.0: Added Phase 4.5 Project Lore Retro — reconcile + capture non-obvious context (invariants, gotchas, glossary, coupling, do-not-touch) at archive time
- v2.2.1: Extract JSONL→markdown conversion to reusable script (scripts/convert-session-log.py)
- v2.2.0: Maintain INDEX.md manifest at context-path root on archive (#25)
- v2.1.0: Added JSONL→markdown conversion (Phase 3.5) for simplified PreCompact hook (#27)
- v2.0.0: Added context-path support for external archive directories
- v1.3.0: Added parallel execution for artifact detection
- v1.2.0: Added SESSION_LOG_*.md detection and archiving (from PreCompact hook)
- v1.1.0: Added timestamp prefix for chronological sorting; use git mv for proper tracking
- v1.0.0: Initial conversion from commands/archive-dev.md
