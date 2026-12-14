// Where a project's Escapement Settings come from (#133): a committed
// .escapement.md, the main checkout's private one, else CLAUDE.md.
import { writeFileSync, realpathSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { readSettings } from "./factory/settings.ts";
import { resolveContextPath } from "./factory/context.ts";
import { PRIVATE_LABEL, UNTRACKED_LABEL } from "./factory/settings-source.ts";
import { assert, cleanup, makeRepo, sh, tempDir } from "./factory/testkit.ts";

const section = (lines: string[]) => `# Project\n\n## Escapement Settings\n\n${lines.map((l) => `- ${l}`).join("\n")}\n`;
const ESC = section(["**static**: echo from-escapement", "**verify**: echo verify-escapement", "**context-path**: ../esc-ctx"]);
const CLAUDE = section(["**static**: echo from-claude", "**context-path**: ../claude-ctx"]);

function commitAll(root: string, msg: string) {
  sh("git", ["add", "-A"], root);
  sh("git", ["commit", "-q", "-m", msg], root);
}

/** A repo whose CLAUDE.md has its own settings, plus a linked worktree outside its parent. */
function repoWithWorktree(claudeMd = CLAUDE) {
  const root = realpathSync(makeRepo({ branch: "main", claudeMd }));
  const wt = join(realpathSync(tempDir("settings-wt-")), "wt");
  sh("git", ["worktree", "add", "-q", "-b", "work", wt], root);
  return { root, wt };
}

async function run() {
  console.log("Settings source (#133)\n");

  {
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: "# Project\n\nNo settings here.\n" }));
    writeFileSync(join(root, ".escapement.md"), ESC);
    commitAll(root, "settings in .escapement.md");
    const r = readSettings(root);
    assert(
      r.kind === "committed" && r.label === ".escapement.md" && r.settings.static === "echo from-escapement" && r.settings.verify === "echo verify-escapement",
      "settings-source: a committed .escapement.md in the worktree supplies the factory settings",
    );
  }

  {
    const { root, wt } = repoWithWorktree();
    writeFileSync(join(root, ".escapement.md"), ESC);
    appendFileSync(join(root, ".git", "info", "exclude"), "/.escapement.md\n");
    const r = readSettings(wt);
    assert(
      r.kind === "private" && r.label === PRIVATE_LABEL && r.settings.static === "echo from-escapement" && r.source === join(root, ".escapement.md"),
      "settings-source: an untracked .escapement.md in the main checkout supplies the settings to a linked worktree",
    );
    assert(readSettings(root).kind === "private", "the main checkout itself reads its private file too");
  }

  {
    const { root, wt } = repoWithWorktree();
    writeFileSync(join(root, ".escapement.md"), ESC);
    assert(
      resolveContextPath(wt) === join(root, "..", "esc-ctx") && resolveContextPath(root) === join(root, "..", "esc-ctx"),
      "settings-source: resolveContextPath reads context-path from .escapement.md in the main checkout",
    );
  }

  {
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: CLAUDE }));
    writeFileSync(join(root, ".escapement.md"), section(["**verify**: echo only-verify"]));
    commitAll(root, "both");
    const r = readSettings(root);
    assert(
      r.label === ".escapement.md" && r.settings.static === null && r.settings.verify === "echo only-verify",
      "settings-source: .escapement.md wins over a CLAUDE.md that also has the section",
    );
    assert(r.ignored.some((i) => i.startsWith("CLAUDE.md's Escapement Settings section")), "the ignored CLAUDE.md section is reported");
  }

  {
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: CLAUDE }));
    writeFileSync(join(root, ".escapement.md"), "# Escapement\n\nNothing configured yet.\n");
    commitAll(root, "empty");
    const r = readSettings(root);
    assert(
      r.kind === "committed" && r.settings.static === null && r.settings.verify === null && r.digest === readSettings(makeRepo()).digest,
      "settings-source: an .escapement.md with no section still wins and yields no settings",
    );
  }

  {
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: CLAUDE }));
    writeFileSync(join(root, ".escapement.md"), ESC);
    commitAll(root, "committed settings");
    const r = readSettings(root);
    assert(
      r.source === join(root, ".escapement.md") && r.label === ".escapement.md" && r.ignored.length === 1 && r.ignored[0].includes("CLAUDE.md"),
      "settings-source: readSettings reports the source and the ignored CLAUDE.md section",
    );
  }

  {
    // A branch commits .escapement.md; the main checkout also keeps a private one.
    const { root, wt } = repoWithWorktree();
    writeFileSync(join(wt, ".escapement.md"), section(["**static**: echo committed-in-branch"]));
    commitAll(wt, "committed in the branch");
    writeFileSync(join(root, ".escapement.md"), ESC);
    appendFileSync(join(root, ".git", "info", "exclude"), "/.escapement.md\n");
    const r = readSettings(wt);
    assert(
      r.kind === "committed" && r.settings.static === "echo committed-in-branch" &&
        r.ignored.some((i) => i.includes("main checkout") && i.includes("the committed one wins")),
      "settings-source: a tracked worktree copy wins over an untracked main-checkout copy, which is reported ignored",
    );
  }

  {
    const { root, wt } = repoWithWorktree();
    writeFileSync(join(wt, ".escapement.md"), section(["**static**: true", "**verify**: true"]));
    appendFileSync(join(root, ".git", "info", "exclude"), "/.escapement.md\n");
    const r = readSettings(wt);
    assert(
      r.kind === "claude" && r.settings.static === "echo from-claude" && r.ignored.some((i) => i.includes("in the run worktree (untracked, ignored")),
      "settings-source: an untracked .escapement.md planted in a linked run worktree is ignored and reported",
    );
  }

  {
    const dir = realpathSync(tempDir("settings-nogit-"));
    writeFileSync(join(dir, "CLAUDE.md"), CLAUDE);
    writeFileSync(join(dir, ".escapement.md"), ESC);
    const r = readSettings(dir);
    assert(
      r.kind === "private" && r.label === UNTRACKED_LABEL && r.settings.static === "echo from-escapement",
      "settings-source: outside git an existing .escapement.md counts and is labelled untracked",
    );
  }

  {
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: CLAUDE }));
    writeFileSync(join(root, "CLAUDE.local.md"), section(["**static**: echo from-local", "**context-path**: ../local-ctx"]));
    const r = readSettings(root);
    assert(
      r.settings.static === "echo from-claude" && resolveContextPath(root) === join(root, "..", "claude-ctx") && !JSON.stringify(r).includes("from-local"),
      "settings-source: CLAUDE.local.md is never read",
    );
  }

  {
    const { root, wt } = repoWithWorktree();
    const r = readSettings(wt);
    assert(
      r.kind === "claude" && r.label === "CLAUDE.md" && r.settings.static === "echo from-claude" && r.ignored.length === 0 &&
        resolveContextPath(wt) === join(root, "..", "claude-ctx"),
      "settings-source: CLAUDE.md alone still supplies the settings",
    );
  }

  console.log("\nAll settings-source tests passed.");
}

try {
  await run();
} finally {
  cleanup();
}
