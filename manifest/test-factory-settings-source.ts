// The factory and a project's settings source (#133): runs in other
// worktrees see .escapement.md, the source that applies is read at each
// revision, and a branch that edits or moves the settings is a policy change.
import { appendFileSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { classifyChanges, settingsAt, type Classification } from "./factory/classify.ts";
import { changedFiles } from "./factory/revision.ts";
import { readSettings } from "./factory/settings.ts";
import { resolveContextPath } from "./factory/context.ts";
import { PRIVATE_LABEL } from "./factory/settings-source.ts";
import { validateRun } from "./factory/validate.ts";
import { checkReadiness, readinessText } from "./factory/readiness.ts";
import { schemaErrors } from "./factory/schemas.ts";
import { assert, cleanup, makeRepo, sh, tempDir } from "./factory/testkit.ts";
import { owner, SETTINGS, project } from "./factory/fixtures.ts";

const NO_SETTINGS = "# Project\n\nNothing about Escapement here.\n";
const POLICY = `# Escapement\n\n${SETTINGS}- **context-path**: ../policy-ctx\n`;

function rev(root: string): string {
  return sh("git", ["rev-parse", "HEAD"], root);
}

function commitFiles(root: string, files: Record<string, string | null>, msg: string): string {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) sh("git", ["rm", "-q", path], root);
    else writeFileSync(join(root, path), content);
  }
  sh("git", ["add", "-A"], root);
  sh("git", ["commit", "-q", "--allow-empty", "-m", msg], root);
  return rev(root);
}

/** A main branch with `base` committed, then a feature branch with `head` committed; classifies base..head. */
function branchChange(base: Record<string, string | null>, head: Record<string, string | null>) {
  const root = realpathSync(makeRepo({ branch: "main", claudeMd: NO_SETTINGS }));
  const baseSha = commitFiles(root, base, "base");
  sh("git", ["checkout", "-q", "-b", "feature"], root);
  const headSha = commitFiles(root, head, "head");
  const c: Classification = classifyChanges({
    worktree: root,
    base: baseSha,
    head: headSha,
    files: changedFiles(root, baseSha, headSha),
    headSettings: readSettings(root).settings,
  });
  return { root, baseSha, headSha, c };
}

const policyItems = (c: Classification) => c.items.filter((i) => i.class === "execution_policy");

async function run() {
  console.log("Runs in other worktrees (#133)\n");
  {
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: NO_SETTINGS }));
    commitFiles(root, { ".escapement.md": POLICY }, "policy in .escapement.md");
    const wt = join(realpathSync(tempDir("settings-far-")), "deep", "run");
    sh("git", ["worktree", "add", "-q", "-b", "run", wt], root);
    const r = readSettings(wt);
    assert(
      r.kind === "committed" && r.settings.static === "sh ci/static.sh" && r.settings.sensitivePaths.includes("src/auth/**") &&
        resolveContextPath(wt) === join(root, "..", "policy-ctx"),
      "settings-source: a worktree outside the repo parent reads policy settings from the committed .escapement.md",
    );
  }
  {
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: NO_SETTINGS }));
    writeFileSync(join(root, ".escapement.md"), POLICY);
    appendFileSync(join(root, ".git", "info", "exclude"), "/.escapement.md\n");
    const wt = join(realpathSync(tempDir("settings-far-")), "deep", "run");
    sh("git", ["worktree", "add", "-q", "-b", "run", wt], root);
    const r = readSettings(wt);
    assert(
      r.kind === "private" && r.label === PRIVATE_LABEL && r.settings.verify === "sh ci/verify.sh" && r.settings.validationFiles.includes("ci/**") &&
        sh("git", ["status", "--porcelain"], wt) === "",
      "settings-source: a worktree outside the repo parent reads policy settings from the private main-checkout .escapement.md",
    );
  }
  {
    // CLAUDE.md at base, a committed .escapement.md at head.
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: `# P\n\n${SETTINGS}` }));
    const baseSha = rev(root);
    const headSha = commitFiles(root, { ".escapement.md": `# E\n\n## Escapement Settings\n\n- **static**: echo head\n` }, "add .escapement.md");
    assert(
      settingsAt(root, baseSha).get("static") === "sh ci/static.sh" && settingsAt(root, headSha).get("static") === "echo head",
      "settings-source: settingsAt reads the source that applies at each revision",
    );
  }

  console.log("\nA branch that changes committed settings\n");
  {
    const { c } = branchChange({ ".escapement.md": POLICY }, { ".escapement.md": POLICY.replace("sh ci/verify.sh", "true") });
    const item = policyItems(c).find((i) => i.detail.startsWith("factory settings changed"));
    assert(
      item?.location === ".escapement.md" && item.detail.includes("verify") && c.policy_reasons.some((r) => r.includes("in .escapement.md")),
      "settings-source: editing a committed .escapement.md is an execution_policy change with the file as location",
    );
  }
  {
    const weakened = POLICY.replace("- **validation-files**: ci/**\n", "- **validation-files**: ci/**\n- **required-checks**: verify\n");
    const p = await project({ settings: NO_SETTINGS, base: { ".escapement.md": POLICY }, branch: { ".escapement.md": weakened } });
    const r = await validateRun(p.db, p.run.run_id, { owner, lockWaitMs: 5_000, graceMs: 200 });
    const report = JSON.parse(readFileSync(r.report_path, "utf-8"));
    const finding = report.findings.find((f: { id: string }) => f.id === "policy:.escapement.md");
    assert(
      r.tier.actual === "sensitive" && finding?.detail.includes("required-checks weakened: dropped static") && r.status !== "complete",
      "settings-source: factory validate flags a branch that weakens a committed .escapement.md as sensitive",
    );
  }

  console.log("\nMoving the settings\n");
  {
    const { c } = branchChange({ "CLAUDE.md": `# P\n\n${SETTINGS}` }, { "CLAUDE.md": NO_SETTINGS, ".escapement.md": POLICY });
    const items = policyItems(c);
    assert(items.some((i) => i.location === ".escapement.md"), "settings-source: moving settings from CLAUDE.md to .escapement.md unchanged is an execution_policy finding");
    assert(
      items.some((i) => i.detail === "factory settings moved from CLAUDE.md to .escapement.md (values unchanged)") &&
        c.policy_reasons.includes("execution policy: factory settings moved from CLAUDE.md to .escapement.md (values unchanged)"),
      "settings-source: the move finding text says moved from CLAUDE.md to .escapement.md (values unchanged)",
    );
    assert(
      !items.some((i) => i.detail.includes("factory settings changed") || i.detail.includes("dropped")),
      "settings-source: a move never reads as all settings dropped",
    );
  }
  {
    const moved = POLICY.replace("- **validation-files**: ci/**\n", "- **validation-files**: ci/**\n- **required-checks**: verify\n");
    const { c } = branchChange({ "CLAUDE.md": `# P\n\n${SETTINGS}` }, { "CLAUDE.md": NO_SETTINGS, ".escapement.md": moved });
    assert(
      policyItems(c).some(
        (i) => i.location === ".escapement.md" &&
          i.detail === "factory settings changed: required-checks; moved from CLAUDE.md to .escapement.md; required-checks weakened: dropped static",
      ),
      "settings-source: a move that also drops a required check reports the dropped check",
    );
  }
  {
    // The main checkout keeps a private .escapement.md; a branch in a linked
    // worktree commits one with the same settings (with -f past the exclude).
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: NO_SETTINGS }));
    writeFileSync(join(root, ".escapement.md"), POLICY);
    appendFileSync(join(root, ".git", "info", "exclude"), "/.escapement.md\n");
    const baseSha = rev(root);
    const wt = join(realpathSync(tempDir("settings-commit-")), "wt");
    sh("git", ["worktree", "add", "-q", "-b", "feature", wt], root);
    writeFileSync(join(wt, ".escapement.md"), POLICY);
    sh("git", ["add", "-f", ".escapement.md"], wt);
    sh("git", ["commit", "-q", "-m", "commit the settings"], wt);
    const headSha = rev(wt);
    const c = classifyChanges({ worktree: wt, base: baseSha, head: headSha, files: changedFiles(wt, baseSha, headSha), headSettings: readSettings(wt).settings });
    assert(
      policyItems(c).some((i) => i.location === ".escapement.md" && i.detail === `factory settings moved from ${PRIVATE_LABEL} to .escapement.md (values unchanged)`),
      "settings-source: committing .escapement.md over a private one is a move finding",
    );
  }

  console.log("\nvalidation-files for a committed .escapement.md\n");
  {
    const withSelf = POLICY.replace("- **validation-files**: ci/**", "- **validation-files**: ci/**, .escapement.md");
    const { c } = branchChange({ ".escapement.md": withSelf }, { ".escapement.md": withSelf + "\nA note about the checks.\n" });
    assert(
      policyItems(c).some((i) => i.location === ".escapement.md" && i.detail.startsWith("validation file changed (matches .escapement.md)")) &&
        c.policy_reasons.some((r) => r.startsWith("execution policy: .escapement.md")),
      "settings-source: a validation-files entry for .escapement.md kept in .escapement.md itself makes the run sensitive",
    );
  }

  console.log("\nfactory check reports the source (#133)\n");
  {
    // Committed .escapement.md wins: CLAUDE.md's section and a private copy in the main checkout are ignored.
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: `# P\n\n${SETTINGS}` }));
    commitFiles(root, { ".escapement.md": POLICY }, "committed settings");
    const wt = join(realpathSync(tempDir("settings-check-")), "wt");
    sh("git", ["worktree", "add", "-q", "-b", "run", wt], root);
    const priv = realpathSync(makeRepo({ branch: "main", claudeMd: `# P\n\n${SETTINGS}` }));
    const privWt = join(realpathSync(tempDir("settings-check-")), "wt");
    sh("git", ["worktree", "add", "-q", "-b", "run", privWt], priv);
    writeFileSync(join(privWt, ".escapement.md"), POLICY);
    const a = checkReadiness({ projectDir: wt, source: "" });
    const b = checkReadiness({ projectDir: privWt, source: "" });
    assert(
      a.settings_source === ".escapement.md" && a.settings_ignored!.some((i) => i.startsWith("CLAUDE.md's Escapement Settings section")) &&
        b.settings_source === "CLAUDE.md" && b.settings_ignored!.some((i) => i.includes("in the run worktree (untracked, ignored")) &&
        readinessText(a).includes("settings: .escapement.md (ignored: CLAUDE.md's Escapement Settings section"),
      "settings-source: factory check reports the settings source and what was ignored, a CLAUDE.md section or an untracked copy",
    );
  }
  {
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: NO_SETTINGS }));
    writeFileSync(join(root, ".escapement.md"), POLICY);
    appendFileSync(join(root, ".git", "info", "exclude"), "/.escapement.md\n");
    const wt = join(realpathSync(tempDir("settings-check-")), "wt");
    sh("git", ["worktree", "add", "-q", "-b", "run", wt], root);
    const r = checkReadiness({ projectDir: wt, source: "" });
    assert(
      r.settings_source === ".escapement.md (untracked, main checkout)" && r.status === "ready" && readinessText(r).includes("settings: .escapement.md (untracked, main checkout)"),
      "settings-source: factory check labels a private source as untracked, main checkout",
    );
  }
  {
    const root = realpathSync(makeRepo({ branch: "main", claudeMd: `# P\n\n${SETTINGS}` }));
    commitFiles(root, { ".escapement.md": POLICY }, "both files");
    const r = checkReadiness({ projectDir: root, source: "" });
    const ok = schemaErrors("readiness", r).length === 0 && typeof r.settings_source === "string" && Array.isArray(r.settings_ignored) && r.settings_ignored.length > 0;
    const badSource = schemaErrors("readiness", { ...r, settings_source: 42 }).length > 0;
    const badIgnored = schemaErrors("readiness", { ...r, settings_ignored: "CLAUDE.md" }).length > 0 && schemaErrors("readiness", { ...r, settings_ignored: [7] }).length > 0;
    assert(
      ok && badSource && badIgnored,
      "settings-source: factory check output with settings_source and settings_ignored validates against the readiness schema and a wrong type is refused",
    );
  }

  console.log("\nAll factory settings-source tests passed.");
}

try {
  await run();
} finally {
  cleanup();
}
