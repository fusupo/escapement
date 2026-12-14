#!/usr/bin/env bash
#
# Tests get-context-path.sh's choice of settings file (#133): the project's
# .escapement.md when it has one, else its CLAUDE.md, never CLAUDE.local.md.
#
# Runs every case in scripts/fixtures/settings-source.md (format described
# there) three ways:
#   1. in a plain directory, without --absolute (no git: the file need not
#      be tracked);
#   2. from a linked worktree outside the repository's parent, with
#      --absolute, the files being untracked in the main checkout (a private
#      .escapement.md every worktree sees);
#   3. with an explicit CLAUDE.md argument, which is read as given.
# The same cases run against migrate-archives.py (test-settings-source.py).
#
# Usage: bash scripts/test-settings-source.sh
#

set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
parser="$here/get-context-path.sh"
cases="$here/fixtures/settings-source.md"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
pass=0
fail=0

ok() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); echo "FAIL $*"; }

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid

# Split the fixture into one directory per case under $work/cases/N, with
# name, expect and warnings files beside the case's files.
n=0
dir=""
file=""
while IFS= read -r line || [[ -n "$line" ]]; do
  if [[ "$line" =~ ^===\ case:\ (.*)\ \|\ expect:\ (.*)\ \|\ warnings:\ ([0-9]+)$ ]]; then
    n=$((n + 1))
    dir="$work/cases/$n"
    mkdir -p "$dir/files"
    printf '%s' "${BASH_REMATCH[1]}" > "$dir/name"
    printf '%s' "${BASH_REMATCH[2]}" > "$dir/expect"
    printf '%s' "${BASH_REMATCH[3]}" > "$dir/warnings"
    file=""
  elif [[ -n "$dir" && "$line" =~ ^---\ file:\ (.*)$ ]]; then
    file="$dir/files/${BASH_REMATCH[1]}"
    : > "$file"
  elif [[ -n "$file" ]]; then
    printf '%s\n' "$line" >> "$file"
  fi
done < "$cases"

if [[ $n -lt 8 ]]; then bad "fixture: expected at least 8 cases, found $n"; fi

warnings_in() { grep -c "Escapement Settings ignored because .escapement.md exists" "$1"; }

for i in $(seq 1 "$n"); do
  d="$work/cases/$i"
  name="$(cat "$d/name")"
  expect="$(cat "$d/expect")"
  [[ "$expect" == "(none)" ]] && expect=""
  want_warn="$(cat "$d/warnings")"

  # 1. a plain directory, no git, no --absolute
  plain="$work/plain/$i"
  mkdir -p "$plain"
  cp -a "$d/files/." "$plain/"
  out="$(cd "$plain" && bash "$parser" 2>"$work/err")"
  got_warn="$(warnings_in "$work/err")"
  if [[ "$out" == "$expect" && "$got_warn" == "$want_warn" ]]; then ok; else bad "[$name] plain: got '$out' ($got_warn warnings), want '$expect' ($want_warn)"; fi

  # 2. --absolute from a linked worktree outside the repo's parent; the
  # files are untracked in the main checkout.
  main="$work/repos/$i/main"
  mkdir -p "$main"
  git -C "$main" init -q -b main
  echo readme > "$main/README.md"
  git -C "$main" add README.md
  git -C "$main" commit -q -m init
  wt="$work/elsewhere/$i/deep/wt"
  mkdir -p "$(dirname "$wt")"
  git -C "$main" worktree add -q -b run "$wt"
  cp -a "$d/files/." "$main/"
  main_real="$(cd "$main" && pwd -P)"
  want_abs=""
  [[ -n "$expect" ]] && want_abs="$(dirname "$main_real")/${expect#../}"
  out="$(cd "$wt" && bash "$parser" --absolute 2>"$work/err")"
  got_warn="$(warnings_in "$work/err")"
  if [[ "$out" == "$want_abs" && "$got_warn" == "$want_warn" ]]; then ok; else bad "[$name] --absolute from a worktree: got '$out' ($got_warn warnings), want '$want_abs' ($want_warn)"; fi
done

# 3. an explicit file is read as given, whatever .escapement.md says.
both="$work/explicit"
mkdir -p "$both"
printf '## Escapement Settings\n\n- **context-path**: ../esc-ctx\n' > "$both/.escapement.md"
printf '## Escapement Settings\n\n- **context-path**: ../claude-ctx\n' > "$both/CLAUDE.md"
out="$(cd "$both" && bash "$parser" CLAUDE.md 2>"$work/err")"
if [[ "$out" == "../claude-ctx" && "$(warnings_in "$work/err")" == 0 ]]; then ok; else bad "explicit CLAUDE.md argument: got '$out'"; fi
out="$(cd "$both" && bash "$parser" 2>/dev/null)"
if [[ "$out" == "../esc-ctx" ]]; then ok; else bad "default file: got '$out'"; fi

echo "$pass passed, $fail failed"
[[ $fail -eq 0 ]]
