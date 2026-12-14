# Settings source cases (#133)

Which file the context-path readers take their settings from. The section and
fence rules are the ones in `context-path.md`; these cases cover only the
choice between `.escapement.md` and `CLAUDE.md`. They run against
`scripts/get-context-path.sh` (`scripts/test-settings-source.sh`) and
`scripts/migrate-archives.py` (`scripts/test-settings-source.py`), and the
runner's own rule is tested in `manifest/test-settings-source.ts`.

Format: a line `=== case: NAME | expect: VALUE | warnings: N` starts a case.
`VALUE` is the context-path printed without `--absolute`, or `(none)`. `N` is
how many "Escapement Settings ignored because .escapement.md exists" warnings
the reader prints. Each `--- file: NAME` line starts a file in the case's
directory, holding the lines up to the next `--- file:` or `===` line.

=== case: escapement only | expect: ../esc-ctx | warnings: 0
--- file: .escapement.md
# Escapement

## Escapement Settings

- **context-path**: ../esc-ctx

=== case: both files, .escapement.md wins | expect: ../esc-ctx | warnings: 1
--- file: .escapement.md
## Escapement Settings

- **context-path**: ../esc-ctx
--- file: CLAUDE.md
# Project

## Escapement Settings

- **context-path**: ../claude-ctx

=== case: .escapement.md with no section still wins | expect: (none) | warnings: 1
--- file: .escapement.md
# Escapement

Nothing configured yet.
--- file: CLAUDE.md
## Escapement Settings

- **context-path**: ../claude-ctx

=== case: .escapement.md without context-path still wins | expect: (none) | warnings: 1
--- file: .escapement.md
## Escapement Settings

- **static**: true
--- file: CLAUDE.md
## Escapement Settings

- **context-path**: ../claude-ctx

=== case: no warning when CLAUDE.md has no settings | expect: ../esc-ctx | warnings: 0
--- file: .escapement.md
## Escapement Settings

- **context-path**: ../esc-ctx
--- file: CLAUDE.md
# Project

Contributors' notes, and an example that is not a setting:

```markdown
## Escapement Settings

- **context-path**: ../fenced-ctx
```

=== case: CLAUDE.md alone | expect: ../claude-ctx | warnings: 0
--- file: CLAUDE.md
## Escapement Settings

- **context-path**: ../claude-ctx

=== case: CLAUDE.local.md is never read | expect: ../claude-ctx | warnings: 0
--- file: CLAUDE.md
## Escapement Settings

- **context-path**: ../claude-ctx
--- file: CLAUDE.local.md
## Escapement Settings

- **context-path**: ../local-ctx

=== case: CLAUDE.local.md alone is never read | expect: (none) | warnings: 0
--- file: CLAUDE.local.md
## Escapement Settings

- **context-path**: ../local-ctx
