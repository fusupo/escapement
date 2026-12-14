import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parseEscapementSettings } from "../init.ts";
import { mainRepoRoot } from "./context.ts";
import { existsAt, fileAt } from "./revision.ts";

/**
 * Which file a project's Escapement Settings come from (#133).
 *
 * A project can keep its settings out of its public CLAUDE.md in a
 * `.escapement.md` at the repository root, in the same `## Escapement
 * Settings` section format. For a run's worktree `dir`, the first match is
 * the only source (whole-file precedence, never a per-key merge, even when
 * that file has no section):
 *
 * 1. **committed**: `.escapement.md` in `dir`, tracked in `dir`'s index. It
 *    is read from the worktree and compared base vs head, like CLAUDE.md.
 * 2. **private**: `.escapement.md` in the main checkout, not tracked there
 *    (kept out of git, e.g. with `.git/info/exclude`). Every worktree sees
 *    it, a commit can't change it, and the factory fixes it at approval
 *    (`assertSettingsPinned` in runs.ts).
 * 3. **CLAUDE.md** in `dir`, as before.
 *
 * Reported as ignored: an untracked main-checkout copy when a committed one
 * wins; an untracked copy inside a linked run worktree (it isn't the main
 * checkout's file, and would change a run's policy with no diff); and
 * CLAUDE.md's section when it holds settings and `.escapement.md` wins.
 * Outside git, an existing `.escapement.md` in `dir` counts (labelled
 * untracked). CLAUDE.local.md is never read.
 */

export const ESCAPEMENT_FILE = ".escapement.md";
export const CLAUDE_FILE = "CLAUDE.md";
export const PRIVATE_LABEL = ".escapement.md (untracked, main checkout)";
export const UNTRACKED_LABEL = ".escapement.md (untracked)";

export type SettingsKind = "committed" | "private" | "claude" | "none";

export type SettingsSource = {
  kind: SettingsKind;
  /** How `factory check` and the baseline name it: `.escapement.md`, PRIVATE_LABEL, `CLAUDE.md`. */
  label: string;
  /** The file read, or null when there is none. */
  path: string | null;
  /** Its content, or null when there is none. */
  text: string | null;
  /** What was found but not read, each in words. */
  ignored: string[];
};

function gitOk(args: string[], cwd: string): boolean {
  try {
    execFileSync("git", args, { cwd, stdio: ["ignore", "ignore", "ignore"] });
    return true;
  } catch {
    return false;
  }
}

function inGit(dir: string): boolean {
  return gitOk(["rev-parse", "--is-inside-work-tree"], dir);
}

/** Whether git tracks `file` in `dir`'s index. */
export function tracked(dir: string, file: string): boolean {
  return gitOk(["ls-files", "--error-unmatch", "--", file], dir);
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

/** Whether CLAUDE.md text holds at least one Escapement setting in its section. */
function hasSection(text: string | null): boolean {
  return text !== null && parseEscapementSettings(text).size > 0;
}

/**
 * The main checkout's private `.escapement.md` for the repository holding
 * `dir`: existing there and not tracked there. Null outside git or when
 * there is none.
 */
export function privateSettingsFile(dir: string): { path: string; text: string } | null {
  if (!inGit(dir)) return null;
  let main: string;
  try {
    main = mainRepoRoot(dir);
  } catch {
    return null;
  }
  const path = join(main, ESCAPEMENT_FILE);
  if (!existsSync(path) || tracked(main, ESCAPEMENT_FILE)) return null;
  const text = read(path);
  return text === null ? null : { path, text };
}

/** The source that applies to the working copy at `dir` (see the module comment). */
export function settingsSource(dir: string): SettingsSource {
  const ignored: string[] = [];
  const claudePath = join(dir, CLAUDE_FILE);
  const claudeText = existsSync(claudePath) ? read(claudePath) : null;
  const here = join(dir, ESCAPEMENT_FILE);
  const ignoreClaude = () => {
    if (hasSection(claudeText)) ignored.push(`${CLAUDE_FILE}'s Escapement Settings section (ignored: ${ESCAPEMENT_FILE} wins)`);
  };

  if (!inGit(dir)) {
    if (existsSync(here)) {
      ignoreClaude();
      return { kind: "private", label: UNTRACKED_LABEL, path: here, text: read(here) ?? "", ignored };
    }
    return claudeText === null
      ? { kind: "none", label: CLAUDE_FILE, path: null, text: null, ignored }
      : { kind: "claude", label: CLAUDE_FILE, path: claudePath, text: claudeText, ignored };
  }

  let main = dir;
  try {
    main = mainRepoRoot(dir);
  } catch {
    // keep dir
  }
  const isMain = real(main) === real(dir);
  const mainFile = join(main, ESCAPEMENT_FILE);
  const mainPrivate = existsSync(mainFile) && !tracked(main, ESCAPEMENT_FILE);

  if (existsSync(here) && tracked(dir, ESCAPEMENT_FILE)) {
    if (!isMain && mainPrivate) {
      ignored.push(`${ESCAPEMENT_FILE} in the main checkout (untracked, ignored: the committed one wins)`);
    }
    ignoreClaude();
    return { kind: "committed", label: ESCAPEMENT_FILE, path: here, text: read(here) ?? "", ignored };
  }
  if (!isMain && existsSync(here)) {
    ignored.push(`${ESCAPEMENT_FILE} in the run worktree (untracked, ignored; the private file belongs in the main checkout)`);
  }
  if (mainPrivate) {
    ignoreClaude();
    return { kind: "private", label: PRIVATE_LABEL, path: mainFile, text: read(mainFile) ?? "", ignored };
  }
  return claudeText === null
    ? { kind: "none", label: CLAUDE_FILE, path: null, text: null, ignored }
    : { kind: "claude", label: CLAUDE_FILE, path: claudePath, text: claudeText, ignored };
}

/** The raw settings of a working copy, from the source that applies. */
export function settingsFromSource(src: SettingsSource): Map<string, string> {
  return src.text === null ? new Map() : parseEscapementSettings(src.text);
}

/**
 * The label of the source that applies at git revision `rev` in `worktree`:
 * a committed `.escapement.md` at `rev`, else the private main-checkout file
 * (the same at every revision), else CLAUDE.md at `rev`.
 */
export function settingsSourceAt(worktree: string, rev: string): string {
  if (existsAt(worktree, rev, ESCAPEMENT_FILE)) return ESCAPEMENT_FILE;
  if (privateSettingsFile(worktree)) return PRIVATE_LABEL;
  return CLAUDE_FILE;
}

/** The raw settings text that applies at `rev` (see settingsSourceAt), or null when there is none. */
export function settingsTextAt(worktree: string, rev: string): string | null {
  if (existsAt(worktree, rev, ESCAPEMENT_FILE)) return fileAt(worktree, rev, ESCAPEMENT_FILE) ?? "";
  const priv = privateSettingsFile(worktree);
  if (priv) return priv.text;
  return fileAt(worktree, rev, CLAUDE_FILE);
}

/** The file name a label refers to, for a finding's location. */
export function fileOfLabel(label: string): string {
  return label.startsWith(ESCAPEMENT_FILE) ? ESCAPEMENT_FILE : CLAUDE_FILE;
}
