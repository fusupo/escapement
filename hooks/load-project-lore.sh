#!/bin/bash
#
# load-project-lore.sh
#
# SessionStart hook (matcher: startup|clear|compact). Adds the project's
# PROJECT_LORE.md to the session's context, so no CLAUDE.md has to import it
# with an `@` line (#127). An `@` import resolves relative to the CLAUDE.md
# that holds it, and every worktree has its own copy, so an import of a
# sibling context folder breaks in a worktree that isn't next to the main
# checkout (#88).
#
# The lore file is {context-path}/PROJECT_LORE.md, with context-path read by
# scripts/get-context-path.sh --absolute: from the main checkout's
# .escapement.md or CLAUDE.md, resolved against the main checkout, so the
# main checkout, any subdirectory and any worktree, wherever it lives, find
# the same file. Without a context-path it is PROJECT_LORE.md in the main
# checkout's root (the rule is main_root below, the same as the script's).
#
# Claude Code caps a hook's output at 10,000 characters and, above that,
# shows Claude only a file path and a short preview. So a lore of at most
# LIMIT characters is printed whole, and a longer one is replaced by its
# absolute path and an instruction to read it before starting work.
#
# resume and fork are left out of the matcher: they restore a conversation
# that already holds the lore. clear and compact drop or summarize it, so the
# lore comes again.
#
# The hook never fails a session: outside git, without git, without a lore
# file, with an empty or unreadable one, or on any unexpected input it prints
# nothing and exits 0, with nothing on stderr. jq is optional: it only reads
# the session's cwd from stdin, else the hook's own working directory is
# used.
#
# Input (stdin): the SessionStart JSON (cwd, source, ...)
# Output (stdout): the lore, or the message naming its path, added to the
# session's context. Exit: always 0.
#

LIMIT=9000

IFS= read -r -d '' input || true
command -v git >/dev/null 2>&1 || exit 0

cwd=""
if command -v jq >/dev/null 2>&1; then
  cwd=$(jq -r '.cwd // empty' <<<"$input" 2>/dev/null) || cwd=""
fi
[[ -n "$cwd" ]] || cwd="$PWD"
[[ -d "$cwd" ]] || exit 0

# Outside git there is no main checkout, so there is no lore to load.
git -C "$cwd" rev-parse --git-dir >/dev/null 2>&1 || exit 0

# The main checkout of the repository that holds directory $1, as a physical
# path: the parent of the git common dir, else the toplevel (a bare
# repository's worktree). Same rule as scripts/get-context-path.sh.
main_root() {
  local dir="$1" common top
  common="$(git -C "$dir" rev-parse --git-common-dir 2>/dev/null)" || return 1
  [[ -n "$common" ]] || return 1
  common="$(cd "$dir" 2>/dev/null && cd "$common" 2>/dev/null && pwd -P)" || return 1
  if [[ "$(basename "$common")" == ".git" ]]; then
    dirname "$common"
    return 0
  fi
  top="$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)" || return 1
  [[ -n "$top" ]] || return 1
  (cd "$top" 2>/dev/null && pwd -P)
}

plugin_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd)" || exit 0
ctx="$(cd "$cwd" 2>/dev/null && bash "$plugin_root/scripts/get-context-path.sh" --absolute 2>/dev/null)" || ctx=""
if [[ -n "$ctx" ]]; then
  lore="$ctx/PROJECT_LORE.md"
else
  root="$(main_root "$cwd")" || exit 0
  [[ -n "$root" ]] || exit 0
  lore="$root/PROJECT_LORE.md"
fi

[[ -f "$lore" && -r "$lore" ]] || exit 0
grep -q '[^[:space:]]' "$lore" 2>/dev/null || exit 0

# Characters, not bytes. Where the UTF-8 locale is missing wc counts bytes,
# which is never fewer, so the fallback only ever errs toward the path form.
chars="$( (LC_ALL=C.UTF-8 wc -m <"$lore") 2>/dev/null)"
chars="${chars//[^0-9]/}"
if [[ -z "$chars" ]]; then
  chars="$(wc -c <"$lore" 2>/dev/null)"
  chars="${chars//[^0-9]/}"
fi
[[ -n "$chars" ]] || exit 0

if (( chars <= LIMIT )); then
  body="$(cat -- "$lore" 2>/dev/null)" || exit 0
  printf '# Project lore\n\nThis is the project'\''s PROJECT_LORE.md (%s), loaded by Escapement at session start.\n\n%s\n' "$lore" "$body"
else
  printf 'Project lore: this project keeps its rules and gotchas in %s (%s characters, too long to add here). Read that file now, before doing anything else.\n' "$lore" "$chars"
fi
exit 0
