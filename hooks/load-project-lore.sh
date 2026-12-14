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
# The lore is added only when its real path is inside the folder it was
# found in: the context directory, or the main checkout without a
# context-path, both resolved physically (#136). A PROJECT_LORE.md that is a
# symlink leaving that folder (directly, through a chain, through a directory
# symlink inside it, or with a ../ target) could otherwise pull any file the
# user can read, such as an agent token or an SSH key, into the session
# without a prompt. Where the link leads is worked out from the link texts
# and the folders alone (readlink, cd -P), so nothing of the target is read
# before the decision. A refused lore gives one line naming the lore and its
# folder, never the target. A link that can't be resolved (its target's
# folder doesn't exist, or a path part or link text holds a newline), or a
# dangling one inside the folder, prints nothing.
#
# Inside the main checkout (no context-path, or a context directory inside
# it), a linked lore must also point at a file git tracks there: a committed
# link to a file the user never commits, such as .env or .git/config, is
# refused with one line naming the lore and the checkout. A plain, unlinked
# PROJECT_LORE.md loads, tracked or not.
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

# A physical directory path, printed without a trailing newline. Command
# substitution drops trailing newlines, so a directory named "Y<newline>"
# would read as "Y", which may be a symlink somewhere else (#136, review:1):
# the output is captured with a sentinel and any newline in it fails.
NL=$'\n'
phys_dir() {
  local out
  out="$(cd -P -- "$1" 2>/dev/null && pwd -P && printf x)" || return 1
  out="${out%x}"
  out="${out%"$NL"}"
  [[ -n "$out" && "$out" != *"$NL"* ]] || return 1
  printf '%s' "$out"
}

# The physical path that $1 (absolute) names, following every symlink on the
# way: each step resolves the directory part with cd -P (so `..` is taken
# after directory links, as the kernel does) and follows a link in the last
# part with readlink, which reads only the link text. Path parts come from
# parameter expansion, never from dirname or basename. The file finally named
# is never opened or read. Fails, so the hook prints nothing, when a
# directory on the way doesn't exist, when a path part or link text holds a
# newline, on an empty, "." or ".." last part, or after 40 links.
real_path() {
  local p="$1" dir base link hops=0
  while :; do
    [[ "$p" == /* && "$p" != *"$NL"* ]] || return 1
    dir="${p%/*}"
    [[ -n "$dir" ]] || dir="/"
    base="${p##*/}"
    [[ -n "$base" && "$base" != "." && "$base" != ".." ]] || return 1
    dir="$(phys_dir "$dir")" || return 1
    if [[ "$dir" == "/" ]]; then p="/$base"; else p="$dir/$base"; fi
    if [[ ! -L "$p" ]]; then
      printf '%s' "$p"
      return 0
    fi
    hops=$((hops + 1))
    (( hops <= 40 )) || return 1
    link="$(readlink -- "$p" 2>/dev/null && printf x)" || return 1
    link="${link%x}"
    link="${link%"$NL"}"
    [[ -n "$link" && "$link" != *"$NL"* ]] || return 1
    case "$link" in
      /*) p="$link" ;;
      *) p="$dir/$link" ;;
    esac
  done
}

plugin_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd)" || exit 0
ctx="$(cd "$cwd" 2>/dev/null && bash "$plugin_root/scripts/get-context-path.sh" --absolute 2>/dev/null)" || ctx=""
root="$(main_root "$cwd")" || root=""
if [[ -n "$ctx" ]]; then
  lore="$ctx/PROJECT_LORE.md"
  folder="$(phys_dir "$ctx")" || exit 0
else
  [[ -n "$root" ]] || exit 0
  lore="$root/PROJECT_LORE.md"
  folder="$root"
fi
[[ -n "$folder" ]] || exit 0

# The link itself first: nothing about the target is asked before the
# containment check below.
[[ -L "$lore" || -e "$lore" ]] || exit 0
real="$(real_path "$lore")" || exit 0
[[ -n "$real" ]] || exit 0
if [[ "$real" != "$folder"/* ]]; then
  printf 'Project lore not loaded: %s links to a file outside %s.\n' "$lore" "$folder"
  exit 0
fi

# From here on only $real, inside the folder, is touched.
[[ -f "$real" && -r "$real" ]] || exit 0

# Inside the main checkout, a linked lore must point at a file git tracks:
# otherwise a committed PROJECT_LORE.md -> .env (or -> .git/config) would
# load a local file the user never committed. A plain PROJECT_LORE.md is the
# user's own and loads, tracked or not. Any git failure refuses.
if [[ -n "$root" && "$real" == "$root"/* && "$real" != "$folder/PROJECT_LORE.md" ]]; then
  if ! git --literal-pathspecs -C "$root" ls-files --error-unmatch -- "${real#"$root"/}" >/dev/null 2>&1; then
    printf 'Project lore not loaded: %s links to a file git doesn'\''t track in %s.\n' "$lore" "$root"
    exit 0
  fi
fi
grep -q '[^[:space:]]' "$real" 2>/dev/null || exit 0

# Characters, not bytes. Where the UTF-8 locale is missing wc counts bytes,
# which is never fewer, so the fallback only ever errs toward the path form.
chars="$( (LC_ALL=C.UTF-8 wc -m <"$real") 2>/dev/null)"
chars="${chars//[^0-9]/}"
if [[ -z "$chars" ]]; then
  chars="$(wc -c <"$real" 2>/dev/null)"
  chars="${chars//[^0-9]/}"
fi
[[ -n "$chars" ]] || exit 0

if (( chars <= LIMIT )); then
  body="$(cat -- "$real" 2>/dev/null)" || exit 0
  printf '# Project lore\n\nThis is the project'\''s PROJECT_LORE.md (%s), loaded by Escapement at session start.\n\n%s\n' "$lore" "$body"
else
  printf 'Project lore: this project keeps its rules and gotchas in %s (%s characters, too long to add here). Read that file now, before doing anything else.\n' "$real" "$chars"
fi
exit 0
