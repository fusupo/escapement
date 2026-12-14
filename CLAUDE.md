# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Escapement is a Claude Code plugin that provides reusable workflow modules for structured development. It works across multiple projects simultaneously and provides:
- **Skills**: Automated workflow modules invoked via natural language or `/escapement:skill-name`
- **Hooks**: Session archiving on compaction
- **Agents**: Specialized AI assistants (extensibility ready)
- **Multi-Project Support**: One plugin installation, per-project customization

## Architecture

Escapement is a Claude Code plugin with the following structure:

### Directory Structure

```
escapement/
├── .claude-plugin/
│   └── plugin.json      # Plugin manifest (name, version, author) and the bundled Playwright MCP server (mcpServers)
├── skills/              # Automated workflow modules
│   ├── setup-work/      # GitHub issue -> scratchpad -> branch
│   ├── commit-changes/  # Smart git commits with conventions
│   ├── create-pr/       # Context-aware pull request creation
│   ├── review-pr/       # Roadmap-aware PR review
│   ├── do-work/         # Execute work from scratchpad (authorized factory path)
│   ├── validate-work/   # Validate a factory run: checks, reviewer, verdict; manual checks in a browser; manual outcomes
│   ├── archive-work/    # Archive completed scratchpads (context-path aware)
│   ├── create-issue/    # Ad hoc GitHub issue creation
│   ├── stash-artifact/  # Save artifacts to context directory
│   ├── prime-session/   # Project orientation
│   ├── manifest-bootstrap/  # Bootstrap manifest dependency graph
│   ├── manifest-plan/  # Generate dispatch plan with parallel groups
│   ├── manifest-sync/  # Sync manifest after work completion
│   ├── manifest-check/ # Manifest health checks and drift detection
│   └── manifest-dispatch/ # Dispatch parallel work from manifest plan
├── hooks/
│   ├── hooks.json       # Hook configuration
│   ├── archive-session-log.sh  # PreCompact hook script
│   ├── load-project-lore.sh    # SessionStart hook: adds the project's PROJECT_LORE.md to the session
│   └── factory-exec-guard.sh   # PreToolUse hook: a factory run's checks go through `factory exec`
├── scripts/             # Reusable utility scripts for skills
│   ├── convert-session-log.py  # JSONL→markdown session log converter
│   ├── get-context-path.sh     # Shared context-path parser (section- and fence-aware; --absolute resolves from the main checkout)
│   ├── worktree.sh             # Creates, lists and removes worktrees in one per-user place (never next to the repo)
│   ├── manifest.sh             # Runs the manifest CLI from any cwd (skills call this, never manifest-cli.ts directly)
│   ├── factory.sh              # Runs the factory runner CLI from any cwd (docs/FACTORY_CLI.md)
│   └── slice-session-log.sh    # Writes the transcript part no earlier session log covers
├── schemas/factory/     # Published JSON Schemas for factory documents (contract, report, verdict, readiness, critique)
├── prompts/factory/     # Agent prompts the factory ships as data (validation-reviewer, plan-critic); hosts find them with `factory.sh prompt`
├── agents/              # Subagents: scratchpad-planner, plan-critic, validation-reviewer (the last two thin wrappers over prompts/factory/)
├── docs/                # Extended documentation
│   ├── WORKFLOW.md      # Workflow explanation
│   ├── CUSTOMIZATION.md # Customization guide
│   └── CONTEXT_PATH.md  # Context path design and usage
└── README.md            # User-facing documentation
```

### How It Works

1. **Plugin Loading**: `claude --plugin-dir /path/to/escapement` or marketplace install
2. **Skill Invocation**: Natural language or `/escapement:skill-name`
3. **Hooks**: Automatically registered from `hooks/hooks.json`
4. **Per-Project**: Each project repo has its own CLAUDE.md with custom modules/conventions

## Key Components

### Skills

**Skills are invoked automatically** based on natural language context or explicitly via `/escapement:skill-name`. Defined by frontmatter in `skills/{name}/SKILL.md`.

| Skill | Trigger Examples | Purpose |
|-------|-----------------|---------|
| `setup-work` | "Setup issue #42" | Fetch issue, create scratchpad, prepare branch |
| `commit-changes` | "Commit these changes" | Smart commits with project conventions |
| `create-pr` | "Create a PR" | Context-aware pull request creation |
| `review-pr` | "Review PR #123" | Roadmap-aware code review |
| `do-work` | "Start working on issue #42" | Execute tasks from scratchpad with TodoWrite; under an authorized factory run, through to an open PR without questions |
| `validate-work` | "Validate this work", "Run the manual check AC-2.e1" | Factory validation: `factory validate`, the validation-reviewer, `record-review`; carries out a manual check in the bundled browser for the operator to decide; manual outcomes (`record-manual --assisted`) |
| `archive-work` | "Archive this work" | Move completed scratchpads to archive (context-path aware) |
| `create-issue` | "Create an issue", "File a bug" | Ad hoc GitHub issue creation from natural language |
| `stash-artifact` | "Stash this script", "Save to context" | Save artifacts to context directory |
| `prime-session` | "Orient me", "What is this project" | Read project docs for context |
| `manifest-bootstrap` | "Bootstrap the manifest" | Build manifest dependency graph from GitHub issues |
| `manifest-plan` | "Plan the dispatch", "What can run in parallel" | Generate dispatch plan with parallel groups and overlaps |
| `manifest-sync` | "Sync the manifest", "Mark work done" | Mark items done, record actuals, recompute frontier |
| `manifest-check` | "Check manifest health", "Run manifest checks" | Detect stale items, reconcile predictions, find drift |
| `manifest-dispatch` | "Dispatch work", "Launch parallel agents" | Create worktrees, constraint blocks, launch parallel agents |

### Hooks

**PreCompact hook** archives session transcripts before compaction (auto and manual):
- Configured in `hooks/hooks.json`
- Uses `${CLAUDE_PLUGIN_ROOT}` for portable paths
- Always writes to the project root; `archive-work` moves logs to the context path
- Creates `SESSION_LOG_{N}.jsonl` files, each holding only the conversation since the previous log (via `scripts/slice-session-log.sh` and a per-session cursor)
- Requires `jq` to be installed

**SessionStart hook** `load-project-lore.sh` (matcher `startup|clear|compact`) adds the project's `PROJECT_LORE.md` to the session's context (#127): `{context-path}/PROJECT_LORE.md`, found with `scripts/get-context-path.sh --absolute`, else `PROJECT_LORE.md` in the main checkout's root. So the lore loads in any worktree, wherever it lives, and no CLAUDE.md imports it with an `@` line (a relative import breaks in a worktree that isn't next to the main checkout). A lore of up to 9,000 characters is added whole; a longer one, like Escapement's, is replaced by its path and an instruction to read it first, because Claude Code shows only a preview of hook output over 10,000 characters. A `PROJECT_LORE.md` that links to a file outside its folder is not loaded (#136): a symlink is followed only while its real path stays in the context directory or the main checkout, and a refused lore gives one line naming it and its folder, never the target, so a repository can't pull a private file into the session. Inside the main checkout, a linked lore must also point at a file git tracks there, so a committed link to `.env` or `.git/config` is refused the same way; a plain `PROJECT_LORE.md` loads, tracked or not. Outside git, or without a lore file, it prints nothing. Tests: `manifest/test-lore-hook.ts`.

**PreToolUse hook** `factory-exec-guard.sh` (matcher `Bash`): while a worktree's factory run is implemented under an authorization, refuses the project's `static`/`verify` commands outside `factory exec`. It reads only a marker the runner keeps in the worktree's git dir, so it is inert everywhere else; `exec-hook: off` opts a project out. Tests: `scripts/test-factory-hook.sh`.

**Authorized path:** `commit-changes`, `create-pr` and `do-work` drop their confirmations only when `factory authorization` matches. One exception: `archive-work` skips its Phase 5 question for a run whose PR has merged, on `factory status`'s active authorization and a merged PR read through MCP, not the matcher, which refuses past the run deadline and off the run's branch (#123). Everything the factory writes to GitHub (push, PR) goes through the runner as the AI agent's identity (`ESCAPEMENT_AGENT_GH_TOKEN`, from the environment or `~/.config/escapement/agent.env`), never as the operator, and never falls back to the operator. See `docs/FACTORY_CLI.md`. Outside a run the skills act as the agent too (see GitHub as the Agent below).

### Agents

**Agents are specialized subagents** for delegation. Defined as markdown files in `agents/`.

- `scratchpad-planner`: codebase analysis for `setup-work`.
- `plan-critic`: the factory's fresh-context plan critic, run once by `setup-work` before plan approval. Like the reviewer, its instructions live in `prompts/factory/plan-critic.md`; keep the agent file a thin wrapper.
- `validation-reviewer`: the factory's fresh-context reviewer. Its instructions live in `prompts/factory/validation-reviewer.md` so other runtimes can run the same reviewer; keep the agent file a thin wrapper that reads that prompt.

## Development Commands

### Running the Tests

```bash
bash scripts/run-tests.sh                        # every suite, one at a time (JUnit with --junit <path>)
bash scripts/run-tests.sh scripts/test-factory.sh  # one suite
```

This is also Escapement's factory `verify` (see Escapement Settings). Never run suites in parallel. The runner's crash tests use `ESCAPEMENT_FACTORY_FAULT` (testing only, docs/FACTORY_CLI.md).

### Testing Plugin

```bash
# Run Claude Code with the plugin
claude --plugin-dir /path/to/escapement

# Verify plugin loads
/help  # Should show escapement skills
```

### Creating New Skills

1. Create `skills/your-skill-name/SKILL.md`
2. Add frontmatter with name, description, tools
3. Document natural language triggers in description
4. Test with `claude --plugin-dir .`
5. Commit and push

**Skill Frontmatter Format:**
```yaml
---
name: skill-name
description: What this skill does. Invoke when user says "trigger phrase".
tools:
  - mcp__github__*
  - Read
  - Write
  - Bash:git *
---
```

### Creating New Agents

1. Create `agents/your-agent.md`
2. Define specialized expertise
3. List required tools in frontmatter
4. Test with `claude --plugin-dir .`

### Modifying Hooks

Edit `hooks/hooks.json` following Claude Code hooks documentation. Use `${CLAUDE_PLUGIN_ROOT}` for paths to ensure portability.

## File Patterns and Conventions

### Context Path (Optional)

Projects can redirect development artifacts (session logs, archives) to an external directory by adding to their CLAUDE.md:

```markdown
## Escapement Settings

- **context-path**: ../myproject-ctx
```

When set, `archive-work`, `stash-artifact` and the manifest skills write to this directory instead of the code repo. A relative value is resolved from the **main checkout** (the parent of `git rev-parse --git-common-dir`), never from the worktree, so every worktree finds the same directory wherever it lives (#88). The PreCompact hook still writes to the project root, and `archive-work` moves its logs. Only the first `## Escapement Settings` section is read, and fenced blocks such as the example above are ignored. Skills read the setting with `scripts/get-context-path.sh --absolute` and never grep for it. Worktrees are created with `scripts/worktree.sh`, in `${XDG_DATA_HOME:-~/.local/share}/escapement/worktrees/{owner}-{repo}/{name}`. See `docs/CONTEXT_PATH.md` for full design details.

### Scratchpad Files

- **Location**: Project root (created in user's project, not in muleteer)
- **Format**: `SCRATCHPAD_{issue_number}.md`
- **Created by**: `setup-work` skill
- **Purpose**: Implementation plan and progress tracking
- **Sync**: TodoWrite shows live progress, scratchpad is persistent record

### Project CLAUDE.md

Each project repo should have its own CLAUDE.md defining:
- Project modules with emojis
- Architecture overview
- Development priorities
- Branch naming conventions
- Testing standards

### GitHub as the Agent

Escapement's GitHub work is visibly the AI agent's, never the operator's (#80, `docs/FACTORY_DESIGN.md` §4.8). The GitHub MCP server is authenticated as the agent account; the `gh` CLI is logged in as the operator.

- **Skills use the GitHub MCP tools for everything on GitHub** (issues, PRs, comments, reviews, reads), with the server's current tool names (`issue_read`, `issue_write`, `pull_request_read`, `create_pull_request`, `pull_request_review_write`, …). Skills never call `gh` and never list `Bash:gh` in their tools. `manifest/test-skills-github.ts` enforces this.
- **The only remaining `gh` use is the runner** (`manifest/factory/`), always with the agent token as `GH_TOKEN`: the authorized path's PR and `factory agent`'s account lookup. It is a subprocess for hosts with no MCP client, so it can't use the MCP tools.
- **Pushes:** skills push with `factory push` (the current branch, with the agent token, never forced, never the base branch, origin's default branch, `main` or `master`), not `git push`. Under an authorized run, `factory pr` pushes. The agent token is only ever sent to github.com: any other origin host is refused with `not_github`.
- **Commits:** `commit-changes` commits with the `factory agent` identity, on the plain path too.
- **Without an agent identity** (`no_agent_token`), or off github.com for a push (`not_github`), plain `commit-changes` and `create-pr` fall back to the operator's git identity and `git push`, and say so in one line. A configured identity that fails (`agent_env_permissions`, a failed lookup or push) is reported, never retried as the operator. The authorized path never falls back.

### Commit Message Format

Default format (customizable per project):
```
{module emoji}{change type emoji} {type}({scope}): {description}

{optional body explaining what and why}
```

Module emojis are defined per-project in each repo's CLAUDE.md.

## Important Behavior Notes

### Multi-Project Awareness

Escapement is loaded **once as a plugin** but works across **all projects**:
- Skills detect current git repo context
- Read project's CLAUDE.md for conventions
- Apply project-specific module emojis and standards
- Each project maintains independent workflow state

### Skill Invocation

Skills can be invoked two ways:
1. **Natural Language**: "Commit these changes" -> `commit-changes` skill
2. **Explicit**: `/escapement:commit-changes`

### Workflow Philosophy

1. **Structured approach**: Issue -> Scratchpad -> Implementation -> PR
2. **Incremental progress**: Atomic commits, reviewable changes
3. **Project awareness**: Adapts to each project's conventions
4. **Quality focus**: Functional correctness over premature optimization

### Never Do

- Don't mix unrelated changes in single commit
- Don't modify project-specific files (each repo's CLAUDE.md) from muleteer repo
- Don't push directly to main (always PR)
- Don't call `gh` from a skill: use the GitHub MCP tools, and `factory push` for pushes
- Don't skip commit message descriptions
- Don't leave debugging code or console.logs

## Project Modules

Since Escapement is a plugin (not a traditional codebase), modules are organizational:

- **plugin** 🔌: Plugin manifest and configuration
- **skills** 🎯: Automated workflow skills
- **hooks** 🪝: Event hooks and scripts
- **docs** 📚: Extended documentation

## Current Development Focus

**Phase**: v2.0.0 (Plugin architecture)

**Completed**:
- Converted to Claude Code plugin architecture
- Moved hooks to `hooks/hooks.json` with `${CLAUDE_PLUGIN_ROOT}`
- Updated skill tool specifications
- Removed install.sh/uninstall.sh

**Priorities**:
1. Testing plugin across projects
2. Marketplace distribution
3. Claude Code affordances integration

**Future Extensibility**:
- Custom agents for specialized tasks
- Project templates for common stacks
- Additional hooks for workflow automation

## Testing Standards

Testing happens through actual usage:
- Test changes with `claude --plugin-dir .`
- Verify skills work via natural language and explicit invocation
- Ensure hooks trigger correctly
- Validate plugin loads without errors

## Contributing Guidelines

When modifying Escapement:

1. **Test thoroughly**: Use `claude --plugin-dir .` and test in multiple projects
2. **Preserve compatibility**: Don't break existing project CLAUDE.md files
3. **Document changes**: Update README.md and relevant docs
4. **Follow patterns**: Use established skill structure
5. **Keep it generic**: This is a multi-project system, avoid project-specific assumptions

## Critical Implementation Details

### Plugin Manifest

`.claude-plugin/plugin.json` defines:
- `name`: Plugin identifier and namespace prefix
- `version`: Semantic versioning
- `description`: Plugin purpose
- `author`: Attribution

### Skill Frontmatter Format

Required fields:
```yaml
---
name: skill-name
description: What this skill does. Invoke when user says "trigger phrase".
tools:
  - mcp__github__*
  - Read
  - Write
  - Bash:git *
---
```

The `description` field should include natural language trigger patterns so Claude knows when to invoke the skill.

### Hook Configuration

`hooks/hooks.json` uses `${CLAUDE_PLUGIN_ROOT}` for portable paths:
```json
{
  "hooks": {
    "PreCompact": [
      {
        "matcher": "auto",
        "hooks": [{
          "type": "command",
          "command": "${CLAUDE_PLUGIN_ROOT}/hooks/archive-session-log.sh"
        }]
      }
    ]
  }
}
```

## Key File References

- `README.md`: User-facing overview and installation
- `.claude-plugin/plugin.json`: Plugin manifest
- `hooks/hooks.json`: Hook configuration
- `docs/WORKFLOW.md`: Detailed workflow explanation
- `docs/CUSTOMIZATION.md`: Guide for per-project customization
- `docs/CONTEXT_PATH.md`: Context path design and usage

## Escapement Settings

- **context-path**: ../escapement-ctx
- **base-branch**: develop
- **static**: (cd manifest && npx tsc --noEmit) && for f in scripts/*.sh hooks/*.sh; do bash -n "$f" || exit 1; done
- **verify**: bash scripts/run-tests.sh
- **test-results**: junit:$FACTORY_RESULTS_DIR/junit.xml
- **test-files**: manifest/test-*.ts, manifest/factory/testkit.ts, manifest/factory/fixtures.ts, scripts/test-*, scripts/fixtures/
- **sensitive-paths**: skills/**, agents/**, hooks/**, CLAUDE.md, schemas/factory/**, prompts/factory/**, manifest/factory/**, manifest/migrations.ts
- **validation-files**: scripts/run-tests.sh, manifest/run-suites.ts, manifest/package.json, manifest/package-lock.json, manifest/tsconfig.json, CLAUDE.md
- **run-budget**: 4h

These make Escapement a factory project itself (#65): `verify` runs every suite one at a time and writes JUnit (`manifest/run-suites.ts`), so a contract can select one assertion as `manifest/test-x.ts::<message>`. A new worktree needs `npm ci --prefix manifest` once; `setup` is left unset so validations stay fast.
