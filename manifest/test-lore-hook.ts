/**
 * The SessionStart lore hook (#127): hooks/load-project-lore.sh adds the
 * project's PROJECT_LORE.md to a session's context from the main checkout's
 * context-path, so no CLAUDE.md imports it with an `@` line.
 *
 * The main checkout and its linked worktree live in different temporary
 * directories, so the worktree sits outside the repository's parent
 * directory, where a relative `@` import would point nowhere (#88). The hook
 * is run with an unrelated working directory: only the `cwd` in its stdin
 * JSON may decide which project it reads.
 */
import { spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, cleanup, sh, tempDir } from "./factory/testkit.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "load-project-lore.sh");
const LIMIT = 9000;

type Result = { status: number | null; stdout: string; stderr: string };

/** Run the hook as Claude Code would, from an unrelated directory. */
function hook(input: string, opts: { env?: NodeJS.ProcessEnv; cwd?: string; cmd?: string[] } = {}): Result {
  const [cmd, ...args] = opts.cmd ?? ["bash", HOOK];
  const r = spawnSync(cmd, args, {
    input,
    cwd: opts.cwd ?? unrelated,
    encoding: "utf-8",
    env: opts.env ?? process.env,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const start = (cwd: string) => JSON.stringify({ session_id: "s", hook_event_name: "SessionStart", source: "startup", cwd });

/** Exit 0, nothing on stdout or stderr. */
const quiet = (r: Result) => r.status === 0 && r.stdout === "" && r.stderr === "";
/** Exit 0, nothing on stderr, and the lore text in the output exactly once. */
const gives = (r: Result, lore: string) => r.status === 0 && r.stderr === "" && r.stdout.split(lore).length === 2;

const unrelated = realpathSync(tempDir("lore-elsewhere-"));

/**
 * A repository whose main checkout is {parent}/main, with a linked worktree
 * in another temporary root. CLAUDE.md is committed with `claudeMd`.
 */
function repo(claudeMd: string) {
  const parent = join(realpathSync(tempDir("lore-repo-")), "repo");
  const main = join(parent, "main");
  mkdirSync(join(main, "sub", "deeper"), { recursive: true });
  sh("git", ["init", "-q", "-b", "main"], main);
  writeFileSync(join(main, "CLAUDE.md"), claudeMd);
  sh("git", ["add", "CLAUDE.md"], main);
  sh("git", ["commit", "-q", "-m", "init"], main);
  const wt = join(realpathSync(tempDir("lore-far-")), "a", "b", "wt");
  sh("git", ["worktree", "add", "-q", "-b", "127-wt", wt], main);
  mkdirSync(join(wt, "sub"));
  return { parent, main, wt };
}

const settings = (ctx: string) => `# Project\n\n## Escapement Settings\n\n- **context-path**: ${ctx}\n`;

function contextPath() {
  console.log("Finding the lore\n");

  const { parent, main, wt } = repo(settings("../proj-ctx"));
  assert(!wt.startsWith(parent + "/"), "the worktree is outside the repository's parent directory");
  const lore = "- The frobnicator is never restarted on Tuesdays — *why: #1*\n";
  mkdirSync(join(parent, "proj-ctx"));
  writeFileSync(join(parent, "proj-ctx", "PROJECT_LORE.md"), lore);

  const fromWt = hook(start(wt));
  assert(
    gives(fromWt, lore) && fromWt.stdout.includes(join(parent, "proj-ctx", "PROJECT_LORE.md")),
    "lore-hook: a linked worktree outside the repository's parent directory gets the context-path lore of the main checkout",
  );

  const outputs = [join(wt, "sub"), main, join(main, "sub", "deeper")].map((d) => hook(start(d)));
  assert(
    outputs.every((r) => gives(r, lore) && r.stdout === fromWt.stdout),
    "lore-hook: a subdirectory of the worktree and of the main checkout get the same lore",
  );

  // No context-path: PROJECT_LORE.md in the main checkout's root, which the
  // worktree doesn't have (it is untracked there).
  const plain = repo("# Project\n\nNo settings here.\n");
  const rootLore = "- In-repo lore entry about the widget cache — *why: #2*\n";
  writeFileSync(join(plain.main, "PROJECT_LORE.md"), rootLore);
  const inRepo = [plain.main, join(plain.main, "sub"), plain.wt, join(plain.wt, "sub")].map((d) => hook(start(d)));
  assert(
    inRepo.every((r) => gives(r, rootLore) && r.stdout.includes(join(plain.main, "PROJECT_LORE.md"))),
    "lore-hook: without a context-path the lore is read from the main checkout's root, from a worktree too",
  );

  // #133's main case: context-path only in a private (untracked)
  // .escapement.md in the main checkout; CLAUDE.md says nothing.
  const priv = repo("# Project\n\nNothing about Escapement here.\n");
  writeFileSync(join(priv.main, ".escapement.md"), settings("../private-ctx"));
  const privLore = "- Private lore: the sprocket table is append-only — *why: #3*\n";
  mkdirSync(join(priv.parent, "private-ctx"));
  writeFileSync(join(priv.parent, "private-ctx", "PROJECT_LORE.md"), privLore);
  const privWt = hook(start(priv.wt));
  assert(
    !priv.wt.startsWith(priv.parent + "/") && gives(privWt, privLore),
    "lore-hook: context-path only in an untracked .escapement.md of the main checkout gives a worktree outside the repository's parent directory its lore",
  );

  // Both files carry settings: get-context-path.sh warns on stderr, which
  // the hook must not pass on. .escapement.md wins.
  const both = repo(settings("../wrong-ctx"));
  writeFileSync(join(both.main, ".escapement.md"), settings("../right-ctx"));
  const bothLore = "- Right lore — *why: #4*\n";
  mkdirSync(join(both.parent, "right-ctx"));
  writeFileSync(join(both.parent, "right-ctx", "PROJECT_LORE.md"), bothLore);
  mkdirSync(join(both.parent, "wrong-ctx"));
  writeFileSync(join(both.parent, "wrong-ctx", "PROJECT_LORE.md"), "- Wrong lore\n");
  const bothR = [both.main, both.wt].map((d) => hook(start(d)));
  assert(
    bothR.every((r) => gives(r, bothLore) && !r.stdout.includes("Wrong lore")),
    "lore-hook: a project with settings in both CLAUDE.md and .escapement.md gives its lore and nothing on stderr",
  );
}

type HookEntry = { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] };

function registration() {
  console.log("\nRegistration\n");

  const config = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf-8")) as { hooks: Record<string, HookEntry[]> };
  const lore = (c: string) => c.includes("load-project-lore.sh");
  const all = Object.entries(config.hooks).flatMap(([event, entries]) =>
    entries.flatMap((e) => e.hooks.map((h) => ({ event, matcher: e.matcher ?? "", ...h }))),
  );
  const ours = all.filter((h) => lore(h.command));
  const entry = ours[0];

  // Claude Code matches the session's source against the matcher as a
  // regular expression over the whole value.
  const fires = (source: string) => new RegExp(`^(?:${entry?.matcher ?? "(?!)"})$`).test(source);
  const script = (entry?.command ?? "").replace("${CLAUDE_PLUGIN_ROOT}", ROOT);
  let executable = false;
  try {
    accessSync(script, constants.X_OK);
    executable = true;
  } catch {
    executable = false;
  }
  assert(
    entry !== undefined &&
      entry.event === "SessionStart" &&
      entry.type === "command" &&
      ["startup", "clear", "compact"].every(fires) &&
      !["resume", "fork"].some(fires) &&
      typeof entry.timeout === "number" &&
      entry.timeout <= 10 &&
      entry.command.startsWith("${CLAUDE_PLUGIN_ROOT}/hooks/") &&
      existsSync(script) &&
      executable,
    "lore-hook: hooks.json registers the hook for SessionStart on startup, clear and compact only, with a short timeout",
  );

  // Run the registered command string itself, as Claude Code would: from
  // the project directory, with CLAUDE_PLUGIN_ROOT set and the stdin JSON
  // naming the session's cwd (here a subdirectory of a far worktree).
  const { parent, wt } = repo(settings("../reg-ctx"));
  const text = "- Registered lore about the gearbox — *why: #5*\n";
  mkdirSync(join(parent, "reg-ctx"));
  writeFileSync(join(parent, "reg-ctx", "PROJECT_LORE.md"), text);
  const registered = hook(JSON.stringify({ session_id: "s", hook_event_name: "SessionStart", source: "startup", cwd: join(wt, "sub") }), {
    cmd: ["sh", "-c", entry?.command ?? "false"],
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_PROJECT_DIR: unrelated },
  });
  assert(
    gives(registered, text),
    "lore-hook: run as registered, the hook reads the session's cwd from stdin and prints the lore on stdout, exit 0, nothing on stderr",
  );

  assert(
    ours.length === 1 && gives(registered, text),
    "lore-hook: hooks.json registers exactly one lore hook and its output holds the lore text once",
  );
}

/** The doc's lines outside fenced code blocks (``` or ~~~). */
function unfenced(text: string): string[] {
  const out: string[] = [];
  let fence = "";
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = "";
      continue;
    }
    if (m) {
      fence = m[1];
      continue;
    }
    out.push(line);
  }
  return out;
}

const read = (rel: string) => readFileSync(join(ROOT, rel), "utf-8");

function claudeMd() {
  console.log("\nEscapement's own CLAUDE.md\n");

  const lines = unfenced(read("CLAUDE.md"));
  assert(
    !lines.some((l) => /^\s*@/.test(l) && /PROJECT_LORE/.test(l)) && !lines.some((l) => /^##\s+Project Context\s*$/.test(l)),
    "lore-hook: Escapement's CLAUDE.md has no @ import of PROJECT_LORE.md and no Project Context section",
  );
}

/** The text from heading `start` to the next heading of the same or a higher level. */
function section(text: string, start: string): string {
  const at = text.indexOf(start);
  if (at < 0) return "";
  const level = start.match(/^#+/)?.[0].length ?? 2;
  const rest = text.slice(at + start.length);
  const end = rest.search(new RegExp(`\\n#{1,${level}} `));
  return start + (end < 0 ? rest : rest.slice(0, end));
}

/** a >= b, comparing dotted version numbers. */
function atLeast(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return true;
}

function archiveWork() {
  console.log("\narchive-work's lore retro\n");

  const skill = read("skills/archive-work/SKILL.md");
  assert(
    !/First-run nudge|Auto-load|auto-loads|@\{lore-path\}|@\{relative-path-to-lore-file\}|Add @.*PROJECT_LORE/.test(skill) &&
      !/^\s*@\.\.\/myproject-ctx\/PROJECT_LORE\.md/m.test(skill),
    "lore-hook: archive-work has no first-run nudge to import the lore in CLAUDE.md",
  );

  const retro = section(skill, "### Phase 4.5: Project Lore Retro");
  assert(
    retro.includes("Context mode: `{context-path}/PROJECT_LORE.md`") &&
      retro.includes("In-repo mode: `PROJECT_LORE.md` at project root") &&
      retro.includes("**Reconcile (edit/remove stale entries):**") &&
      retro.includes("**Capture new entries:**") &&
      retro.includes("**Write `PROJECT_LORE.md`:**") &&
      retro.includes("#### Skip condition"),
    "lore-hook: archive-work's Phase 4.5 still reconciles and writes PROJECT_LORE.md",
  );

  const version = skill.match(/^\*\*Version:\*\* (\d+\.\d+\.\d+)$/m)?.[1] ?? "0";
  assert(
    atLeast(version, "2.11.0") && /^- v2\.11\.0: .*\(#127\)$/m.test(skill),
    "lore-hook: archive-work is at least 2.11.0 with a changelog line for #127",
  );
}

function docs() {
  console.log("\nDocs\n");

  const contextDoc = unfenced(read("docs/CONTEXT_PATH.md")).join("\n");
  const note = contextDoc.slice(contextDoc.indexOf("**The lore, without an import.**"), contextDoc.indexOf("### 2. Context Directory Structure"));
  assert(
    note.startsWith("**The lore, without an import.**") &&
      /SessionStart hook/.test(note) &&
      note.includes("hooks/load-project-lore.sh") &&
      note.includes("get-context-path.sh --absolute") &&
      !/@~\//.test(contextDoc) &&
      !/home-relative path instead/.test(contextDoc) &&
      !/as Escapement's own CLAUDE\.md does/.test(contextDoc),
    "lore-hook: CONTEXT_PATH.md's note on @ imports names the SessionStart hook and no longer recommends an @~/ import",
  );

  const readme = read("README.md");
  const hooks = section(readme, "## Hooks");
  const tree = section(readme, "## Structure");
  const claude = read("CLAUDE.md");
  const claudeHooks = section(claude, "### Hooks");
  assert(
    /\*\*SessionStart hook\*\* \(`load-project-lore\.sh`\)/.test(hooks) &&
      /load-project-lore\.sh\s+# SessionStart hook/.test(tree) &&
      /\*\*SessionStart hook\*\* `load-project-lore\.sh`/.test(claudeHooks) &&
      /load-project-lore\.sh\s+# SessionStart hook/.test(claude),
    "lore-hook: README and CLAUDE.md describe the SessionStart hook and list the script",
  );

  const outside = /links to a file outside its folder is not loaded/;
  assert(
    outside.test(note) && outside.test(unfenced(hooks).join("\n")) && outside.test(unfenced(claudeHooks).join("\n")),
    "lore-hook: CLAUDE.md, the README's Hooks section and CONTEXT_PATH.md say a lore linking outside its folder is not loaded",
  );

  // #136, AC-6: a linked lore in the repository loads only from a tracked
  // file, and no sentence still says a linked lore simply loads.
  const docs = [note, unfenced(hooks).join("\n"), unfenced(claudeHooks).join("\n")];
  const tracked = /linked lore must (?:also )?point at a file git tracks/;
  const unqualified = (text: string) =>
    text
      .split(/(?<=[.;])\s+/)
      .some((s) => /lore linked/.test(s) && /still (?:loads|works)/.test(s) && !/git tracks|tracked/.test(s));
  assert(
    docs.every((d) => tracked.test(d) && !unqualified(d)),
    "lore-hook: CLAUDE.md, the README's Hooks section and CONTEXT_PATH.md say a linked lore inside the repository must point at a file git tracks",
  );
}

/** A changelog entry: its line and the indented lines under it. */
function changelogEntry(readme: string, version: string): string {
  const lines = readme.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`- ${version} (`));
  if (at < 0) return "";
  const out = [lines[at]];
  for (const l of lines.slice(at + 1)) {
    if (!/^\s+\S/.test(l)) break;
    out.push(l);
  }
  return out.join("\n");
}

function release() {
  console.log("\nRelease\n");

  const readme = read("README.md");
  const entry = changelogEntry(readme, "4.12.0");
  const removal = (text: string) =>
    /[Rr]emove any existing lore import/.test(text) && /\bCLAUDE\.md\b/.test(text) && /\bCLAUDE\.local\.md\b/.test(text);
  const contextDoc = read("docs/CONTEXT_PATH.md");
  assert(
    removal(contextDoc.slice(contextDoc.indexOf("**Remove any existing lore import.**"))) &&
      removal(section(readme, "## Hooks")) &&
      removal(entry),
    "lore-hook: CONTEXT_PATH.md, the README and the 4.12.0 changelog line tell projects to remove any PROJECT_LORE.md import from CLAUDE.md or CLAUDE.local.md",
  );

  const plugin = JSON.parse(read(".claude-plugin/plugin.json")) as { version: string };
  const current = readme.match(/^\*\*Current:\*\* (\d+\.\d+\.\d+)$/m)?.[1] ?? "0";
  assert(
    atLeast(plugin.version, "4.12.0") && atLeast(current, "4.12.0") && /^- 4\.12\.0 \(\d{4}-\d{2}-\d{2}\): .*\(#127\)$/m.test(readme),
    "release 4.12.0: plugin.json and README Current at least 4.12.0, with a changelog line for #127",
  );

  assert(
    atLeast(plugin.version, "4.12.1") && atLeast(current, "4.12.1") && /^- 4\.12\.1 \(\d{4}-\d{2}-\d{2}\): .*\(#136\)$/m.test(readme),
    "release 4.12.1: plugin.json and README Current at least 4.12.1, with a changelog line for #136",
  );
}

function nothing() {
  console.log("\nWhen there is nothing to load\n");

  const plain = repo("# Project\n");
  assert(
    [plain.main, plain.wt, join(plain.main, "sub")].every((d) => quiet(hook(start(d)))),
    "lore-hook: no context-path and no lore file in the project root prints nothing, exit 0, no stderr",
  );

  const { main, wt, parent } = repo(settings("../empty-ctx"));
  mkdirSync(join(parent, "empty-ctx"));
  writeFileSync(join(main, "PROJECT_LORE.md"), "- An in-repo file is not read when a context-path is set\n");
  assert(
    [main, wt].every((d) => quiet(hook(start(d)))),
    "lore-hook: a context-path whose directory has no PROJECT_LORE.md prints nothing, exit 0, no stderr",
  );

  // Outside git: a directory that would otherwise give lore both ways.
  const loose = join(realpathSync(tempDir("lore-nogit-")), "proj");
  mkdirSync(loose);
  writeFileSync(join(loose, "PROJECT_LORE.md"), "- Loose lore\n");
  writeFileSync(join(loose, "CLAUDE.md"), settings("../loose-ctx"));
  mkdirSync(join(dirname(loose), "loose-ctx"));
  writeFileSync(join(dirname(loose), "loose-ctx", "PROJECT_LORE.md"), "- Loose ctx lore\n");
  assert(
    quiet(hook(start(loose))) && quiet(hook("", { cwd: loose })),
    "lore-hook: outside git, a directory holding a PROJECT_LORE.md and a CLAUDE.md whose context-path points at a non-empty lore prints nothing, exit 0, no stderr",
  );

  const e = repo(settings("../e-ctx"));
  mkdirSync(join(e.parent, "e-ctx"));
  const eLore = join(e.parent, "e-ctx", "PROJECT_LORE.md");
  writeFileSync(eLore, "");
  const empty = hook(start(e.wt));
  writeFileSync(eLore, "\n  \n\t\n");
  const blank = hook(start(e.wt));
  writeFileSync(eLore, "- Secret lore\n");
  chmodSync(eLore, 0o000);
  const unreadable = process.getuid?.() === 0 ? { status: 0, stdout: "", stderr: "" } : hook(start(e.wt));
  chmodSync(eLore, 0o644);
  assert(
    quiet(empty) && quiet(blank) && quiet(unreadable),
    "lore-hook: an empty or unreadable lore file prints nothing, exit 0, no stderr",
  );

  const missing = join(unrelated, "does", "not", "exist");
  assert(
    [hook(""), hook("{not json"), hook(start(missing)), hook(JSON.stringify({ cwd: 42 }))].every(quiet),
    "lore-hook: empty stdin, malformed JSON or a cwd that does not exist exit 0 with no stderr",
  );
}

function size() {
  console.log("\nThe 10,000-character cap\n");

  const { main, wt, parent } = repo(settings("../size-ctx"));
  mkdirSync(join(parent, "size-ctx"));
  const file = join(parent, "size-ctx", "PROJECT_LORE.md");

  const exact = "- " + "x".repeat(LIMIT - 3) + "\n";
  writeFileSync(file, exact);
  const atLimit = hook(start(wt));
  assert(
    exact.length === LIMIT && gives(atLimit, exact) && atLimit.stdout.length < 10000,
    "lore-hook: a lore of exactly the inline limit is inlined and the whole output stays under 10,000 characters",
  );

  const over = "- " + "y".repeat(LIMIT - 2) + "\n";
  writeFileSync(file, over);
  const overR = hook(start(main));
  assert(
    over.length === LIMIT + 1 &&
      overR.status === 0 &&
      overR.stderr === "" &&
      !overR.stdout.includes("yyyy") &&
      overR.stdout.includes(file) &&
      /Read that file now, before doing anything else/.test(overR.stdout) &&
      overR.stdout.length < 1000,
    "lore-hook: a lore one character over the limit is not inlined; the output gives its absolute path and tells Claude to read it before starting work",
  );

  // 4,000 em dashes: 12,000 bytes, but under the limit in characters. Run
  // with LANG=C too, so the hook can't rely on the caller's locale.
  const wide = "- " + "—".repeat(4000) + "\n";
  writeFileSync(file, wide);
  const envC = { ...process.env, LANG: "C", LC_ALL: "C" };
  assert(
    Buffer.byteLength(wide) > LIMIT && gives(hook(start(wt)), wide) && gives(hook(start(wt), { env: envC }), wide),
    "lore-hook: the limit counts characters, so a multibyte lore under the limit in characters is still inlined",
  );
}

/** The refusal line for a lore found at `lore` in `folder` (#136). */
const refusal = (lore: string, folder: string) => `Project lore not loaded: ${lore} links to a file outside ${folder}.\n`;

/**
 * Exit 0, nothing on stderr, exactly one line on stdout that is a refusal,
 * and nothing of the outside file: neither its text nor its path.
 */
const refused = (r: Result, secretText: string, secretPath: string) =>
  r.status === 0 &&
  r.stderr === "" &&
  r.stdout.startsWith("Project lore not loaded: ") &&
  r.stdout.endsWith("\n") &&
  r.stdout.split("\n").length === 2 &&
  !r.stdout.includes(secretText) &&
  !r.stdout.includes(secretPath) &&
  !/Read that file now/.test(r.stdout);

/** A private file outside every project folder, like an agent token. */
function secret(text = "ESCAPEMENT_AGENT_GH_TOKEN=ghp_notarealtoken123") {
  const dir = realpathSync(tempDir("lore-secret-"));
  const path = join(dir, "agent.env");
  writeFileSync(path, text + "\n");
  return { dir, path, text };
}

/** A repository with a context directory {parent}/{name}, returned as `ctx`. */
function withCtx(name: string) {
  const r = repo(settings(`../${name}`));
  const ctx = join(r.parent, name);
  mkdirSync(ctx);
  return { ...r, ctx, lore: join(ctx, "PROJECT_LORE.md") };
}

function symlinks() {
  console.log("\nSymlinked lore files (#136)\n");

  // AC-1: links that leave the folder.
  {
    const s = secret();
    const p = withCtx("s1-ctx");
    symlinkSync(s.path, p.lore);
    assert(
      [p.main, p.wt].map((d) => hook(start(d))).every((r) => refused(r, s.text, s.path)),
      "lore-hook: a PROJECT_LORE.md symlinked to a file outside the context directory is refused with one line, and neither the target's text nor its path appears",
    );
  }
  {
    const s = secret();
    const plain = repo("# Project\n\nNo settings here.\n");
    symlinkSync(s.path, join(plain.main, "PROJECT_LORE.md"));
    assert(
      [plain.main, plain.wt, join(plain.wt, "sub")].map((d) => hook(start(d))).every((r) => refused(r, s.text, s.path)),
      "lore-hook: a PROJECT_LORE.md symlinked to a file outside the main checkout, without a context-path, is refused the same way",
    );
  }
  {
    const s = secret("- " + "z".repeat(LIMIT + 500));
    const p = withCtx("s3-ctx");
    symlinkSync(s.path, p.lore);
    const r = hook(start(p.wt));
    assert(
      refused(r, "zzzz", s.path) && !r.stdout.includes(s.dir),
      "lore-hook: a symlink to a file outside that is longer than the inline limit gets the same one-line refusal, never the path form",
    );
  }
  {
    const p = withCtx("pc");
    const evil = join(p.parent, "pc-evil");
    mkdirSync(evil);
    const evilFile = join(evil, "lore.md");
    writeFileSync(evilFile, "- Sibling secret\n");
    symlinkSync(evilFile, p.lore);
    assert(
      refused(hook(start(p.wt)), "Sibling secret", evilFile),
      "lore-hook: a symlink into a sibling directory whose name starts with the folder's name is refused",
    );
  }
  {
    const s = secret();
    const p = withCtx("s5-ctx");
    symlinkSync(s.path, join(p.ctx, "hop2.md"));
    symlinkSync("hop2.md", join(p.ctx, "hop1.md"));
    symlinkSync("hop1.md", p.lore);
    assert(
      refused(hook(start(p.wt)), s.text, s.path),
      "lore-hook: a chain of symlinks whose last link leaves the folder is refused",
    );
  }
  {
    // Through a directory symlink inside the folder, and with a relative
    // ../ target: both look inside from the link text alone.
    const s = secret();
    const viaDir = withCtx("s6a-ctx");
    symlinkSync(s.dir, join(viaDir.ctx, "sub"));
    symlinkSync("sub/agent.env", viaDir.lore);
    const viaDirR = hook(start(viaDir.wt));

    const up = withCtx("s6b-ctx");
    const upSecret = join(up.parent, "secret.md");
    writeFileSync(upSecret, "- Up-one secret\n");
    symlinkSync("../secret.md", up.lore);
    const upR = hook(start(up.wt));

    const upViaDir = withCtx("s6c-ctx");
    const deep = join(s.dir, "deep");
    mkdirSync(deep);
    symlinkSync(deep, join(upViaDir.ctx, "d"));
    symlinkSync("d/../agent.env", upViaDir.lore);
    const upViaDirR = hook(start(upViaDir.wt));
    assert(
      refused(viaDirR, s.text, s.path) &&
        refused(upR, "Up-one secret", upSecret) &&
        refused(upViaDirR, s.text, s.path),
      "lore-hook: a symlink that leaves the folder through a directory symlink inside it, or with a relative ../ target, is refused with one line, and neither the target's text nor its path appears",
    );
  }

  {
    // review:1 of attempt 1: command substitution dropped the trailing
    // newline of "Y\n", so the check saw "Y", a link out of the folder.
    const s = secret();
    const p = withCtx("nl-ctx");
    mkdirSync(join(p.ctx, "Y\n"));
    symlinkSync(s.dir, join(p.ctx, "Y"));
    symlinkSync("Y\n", join(p.ctx, "X"));
    symlinkSync("X/agent.env", p.lore);
    assert(
      [p.main, p.wt].map((d) => hook(start(d))).every(quiet),
      "lore-hook: a directory whose name ends in a newline, beside a same-named symlink out of the folder, gives nothing of the outside file, exit 0, no stderr",
    );
  }

  // AC-2: the refusal line, and dangling links.
  {
    const s = secret();
    const p = withCtx("r-ctx");
    symlinkSync(s.path, p.lore);
    const want = refusal(p.lore, p.ctx);
    const plain = repo("# Project\n");
    symlinkSync(s.path, join(plain.main, "PROJECT_LORE.md"));
    const wantRoot = refusal(join(plain.main, "PROJECT_LORE.md"), plain.main);
    const outs = [hook(start(p.main)), hook(start(p.wt)), hook(start(join(p.wt, "sub")))];
    const rootOuts = [hook(start(plain.main)), hook(start(plain.wt))];
    assert(
      outs.every((r) => r.status === 0 && r.stderr === "" && r.stdout === want) &&
        rootOuts.every((r) => r.status === 0 && r.stderr === "" && r.stdout === wantRoot),
      "lore-hook: a refusal is one line on stdout naming the lore and its folder, exit 0, nothing on stderr, from a worktree too",
    );
  }
  {
    const inside = withCtx("d1-ctx");
    symlinkSync("missing.md", inside.lore);
    const nowhere = withCtx("d2-ctx");
    symlinkSync(join(unrelated, "no", "such", "dir", "lore.md"), nowhere.lore);
    const s = secret();
    const outside = withCtx("d3-ctx");
    const gone = join(s.dir, "missing.env");
    symlinkSync(gone, outside.lore);
    const outR = hook(start(outside.wt));
    assert(
      quiet(hook(start(inside.wt))) &&
        quiet(hook(start(nowhere.wt))) &&
        outR.status === 0 &&
        outR.stderr === "" &&
        outR.stdout === refusal(outside.lore, outside.ctx),
      "lore-hook: a dangling symlink inside the folder, or one into a directory that does not exist, prints nothing, and a dangling one into an existing directory outside gets the one-line refusal, exit 0, no stderr",
    );
  }

  {
    const text = "- Lore behind a newline — *why: #9*\n";
    const mid = withCtx("nl-mid-ctx");
    writeFileSync(join(mid.ctx, "a\nb.md"), text);
    symlinkSync("a\nb.md", mid.lore);
    const end = withCtx("nl-end-ctx");
    writeFileSync(join(end.ctx, "lore.md\n"), text);
    symlinkSync("lore.md\n", end.lore);
    const dir = withCtx("nl-dir-ctx");
    mkdirSync(join(dir.ctx, "D\nE"));
    writeFileSync(join(dir.ctx, "D\nE", "lore.md"), text);
    symlinkSync("D\nE", join(dir.ctx, "dl"));
    symlinkSync("dl/lore.md", dir.lore);
    assert(
      [mid, end, dir].every((p) => quiet(hook(start(p.wt)))),
      "lore-hook: a link text or directory that contains a newline, in the middle or at the end, prints nothing, exit 0, no stderr",
    );
  }

  // AC-3: lore that really is inside its folder still loads.
  {
    const r = repo(settings("../linked-ctx"));
    const real = join(realpathSync(tempDir("lore-realctx-")), "real-ctx");
    mkdirSync(real);
    const text = "- Lore in a symlinked context directory — *why: #6*\n";
    writeFileSync(join(real, "PROJECT_LORE.md"), text);
    symlinkSync(real, join(r.parent, "linked-ctx"));
    assert(
      [r.main, r.wt].map((d) => hook(start(d))).every((o) => gives(o, text)),
      "lore-hook: a context-path that is itself a symlinked directory still gives its lore",
    );
  }
  {
    const p = withCtx("in-ctx");
    const text = "- Lore kept under another name — *why: #7*\n";
    writeFileSync(join(p.ctx, "lore-file.md"), text);
    symlinkSync("lore-file.md", p.lore);
    const plain = repo("# Project\n");
    mkdirSync(join(plain.main, "docs"));
    writeFileSync(join(plain.main, "docs", "lore.md"), text);
    commit(plain.main, "docs/lore.md");
    symlinkSync("docs/lore.md", join(plain.main, "PROJECT_LORE.md"));
    assert(
      gives(hook(start(p.wt)), text) && gives(hook(start(plain.wt)), text),
      "lore-hook: a PROJECT_LORE.md symlinked to another file in the same directory is inlined",
    );
  }
  {
    const p = withCtx("chain-ctx");
    const text = "- Lore at the end of a chain — *why: #8*\n";
    mkdirSync(join(p.ctx, "notes"));
    writeFileSync(join(p.ctx, "notes", "b.md"), text);
    symlinkSync("notes", join(p.ctx, "n"));
    symlinkSync("n/b.md", join(p.ctx, "a.md"));
    symlinkSync("a.md", p.lore);
    assert(
      gives(hook(start(p.wt)), text),
      "lore-hook: a chain of symlinks that ends inside the folder is loaded",
    );
  }
  {
    const p = withCtx("long-ctx");
    const real = join(p.ctx, "big.md");
    writeFileSync(real, "- " + "q".repeat(LIMIT) + "\n");
    symlinkSync("big.md", p.lore);
    const r = hook(start(p.wt));
    assert(
      r.status === 0 &&
        r.stderr === "" &&
        r.stdout.includes(real) &&
        !r.stdout.includes(p.lore) &&
        !r.stdout.includes("qqqq") &&
        /Read that file now, before doing anything else/.test(r.stdout),
      "lore-hook: a long lore reached through an in-folder symlink gives the real path inside the folder in the path form, not the link's path",
    );
  }
}

/** Commit `files` in the checkout `dir`. */
function commit(dir: string, ...files: string[]) {
  sh("git", ["add", "--", ...files], dir);
  sh("git", ["commit", "-q", "-m", `add ${files.join(" ")}`], dir);
}

/** The refusal line for a linked lore whose target git doesn't track (#136). */
const untracked = (lore: string, root: string) => `Project lore not loaded: ${lore} links to a file git doesn't track in ${root}.\n`;

function trackedLinks() {
  console.log("\nLinked lore inside the checkout (#136)\n");

  {
    const env = repo("# Project\n");
    writeFileSync(join(env.main, ".env"), "SECRET_DOTENV=dotenvvalue42\n");
    symlinkSync(".env", join(env.main, "PROJECT_LORE.md"));

    const ign = repo("# Project\n");
    writeFileSync(join(ign.main, ".gitignore"), "secret.txt\n");
    commit(ign.main, ".gitignore");
    writeFileSync(join(ign.main, "secret.txt"), "IGNORED_SECRET=ignoredvalue42\n");
    symlinkSync("secret.txt", join(ign.main, "PROJECT_LORE.md"));

    const cfg = repo("# Project\n");
    sh("git", ["config", "escapement.probe", "gitconfigvalue42"], cfg.main);
    symlinkSync(".git/config", join(cfg.main, "PROJECT_LORE.md"));

    const ok = (r: Result, main: string, secretText: string, name: string) =>
      r.status === 0 &&
      r.stderr === "" &&
      r.stdout === untracked(join(main, "PROJECT_LORE.md"), main) &&
      !r.stdout.includes(secretText) &&
      !r.stdout.includes(name);
    assert(
      [env.main, env.wt].every((d) => ok(hook(start(d)), env.main, "dotenvvalue42", ".env")) &&
        [ign.main, ign.wt].every((d) => ok(hook(start(d)), ign.main, "ignoredvalue42", "secret.txt")) &&
        [cfg.main, cfg.wt].every((d) => ok(hook(start(d)), cfg.main, "gitconfigvalue42", ".git/config")),
      "lore-hook: without a context-path, a PROJECT_LORE.md symlinked to an untracked or ignored file in the checkout (.env) or into .git (.git/config) is refused with the one line naming the lore, never the target, and neither file's text appears",
    );
  }
  {
    const p = repo(settings("ctx"));
    const ctx = join(p.main, "ctx");
    mkdirSync(ctx);
    writeFileSync(join(ctx, ".env"), "CTX_SECRET=ctxvalue42\n");
    symlinkSync(".env", join(ctx, "PROJECT_LORE.md"));
    const want = untracked(join(ctx, "PROJECT_LORE.md"), p.main);
    assert(
      [p.main, p.wt].map((d) => hook(start(d))).every((r) => r.status === 0 && r.stderr === "" && r.stdout === want && !r.stdout.includes("ctxvalue42")),
      "lore-hook: a context-path inside the checkout whose PROJECT_LORE.md links to an untracked file there is refused the same way",
    );
  }
  {
    const p = repo("# Project\n");
    const text = "- Lore committed under another name — *why: #10*\n";
    mkdirSync(join(p.main, "notes"));
    writeFileSync(join(p.main, "notes", "lore.md"), text);
    commit(p.main, "notes/lore.md");
    symlinkSync("notes/lore.md", join(p.main, "PROJECT_LORE.md"));
    assert(
      [p.main, p.wt].every((d) => gives(hook(start(d)), text)),
      "lore-hook: without a context-path, a PROJECT_LORE.md symlinked to a file git tracks is inlined",
    );
  }
  {
    const p = repo(settings("ctx"));
    const ctx = join(p.main, "ctx");
    mkdirSync(ctx);
    const text = "- Lore committed in an in-checkout context directory — *why: #11*\n";
    writeFileSync(join(ctx, "lore-file.md"), text);
    commit(p.main, "ctx/lore-file.md");
    symlinkSync("lore-file.md", join(ctx, "PROJECT_LORE.md"));
    assert(
      [p.main, p.wt].every((d) => gives(hook(start(d)), text)),
      "lore-hook: a context-path inside the checkout whose PROJECT_LORE.md links to a file git tracks there still loads",
    );
  }
  {
    const p = repo("# Project\n");
    const text = "- Lore that is committed as is — *why: #12*\n";
    writeFileSync(join(p.main, "PROJECT_LORE.md"), text);
    commit(p.main, "PROJECT_LORE.md");
    assert(
      [p.main, p.wt].every((d) => gives(hook(start(d)), text)),
      "lore-hook: a plain PROJECT_LORE.md that git tracks is inlined, in the main checkout and from a worktree",
    );
  }
}

try {
  contextPath();
  registration();
  claudeMd();
  archiveWork();
  docs();
  release();
  nothing();
  size();
  symlinks();
  trackedLinks();
  console.log("\nAll lore hook tests passed.");
} finally {
  cleanup();
}
