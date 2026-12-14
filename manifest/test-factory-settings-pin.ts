// Private settings are fixed at approval (#133): a private .escapement.md has
// no git history, so the approval records it and a mid-run change is refused
// until the operator re-approves.
import { appendFileSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "better-sqlite3";
import { projectContext } from "./factory/context.ts";
import { activeAuthorization, approveRun, startRun } from "./factory/runs.ts";
import { getRun, transitionRun } from "./factory/state.ts";
import { readSettings } from "./factory/settings.ts";
import { PRIVATE_LABEL } from "./factory/settings-source.ts";
import { validateRun } from "./factory/validate.ts";
import { openPr } from "./factory/pr.ts";
import { assert, cleanup, makeRepo, memDb, sh, stubGh, tempDir } from "./factory/testkit.ts";
import { owner, HOUR, SETTINGS, STATIC_SH, VERIFY_SH, PASSING, TEST_FILE, TEST_EV, commit, project } from "./factory/fixtures.ts";

const NO_SETTINGS = "# Project\n\nNothing about Escapement here.\n";
const PRIVATE = `# Escapement (private)\n\n${SETTINGS}`;
const TOKEN = "ghp_settings_pin_token";

const validate = (db: Database, runId: string) => validateRun(db, runId, { owner, lockWaitMs: 5_000, graceMs: 200 });

async function rejects(fn: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await fn();
  } catch (err) {
    return { code: String((err as { code?: string }).code), message: String((err as Error).message) };
  }
  return { code: "none", message: "" };
}

const attempts = (db: Database, runId: string) =>
  (db.prepare("SELECT COUNT(*) AS n FROM factory_attempts WHERE run_id = ?").get(runId) as { n: number }).n;
const baselineOf = (db: Database, runId: string) => JSON.parse(activeAuthorization(db, runId)!.baseline_json);

/**
 * A run in a main checkout whose settings live in a private .escapement.md
 * (excluded from git), started and approved on a feature branch. With
 * `privateSettings` null, the project has no settings file at approval.
 */
async function privateProject(privateSettings: string | null = PRIVATE, origin = false) {
  const db = await memDb();
  const root = realpathSync(makeRepo({ branch: "main", claudeMd: NO_SETTINGS }));
  commit(
    root,
    {
      "ci/static.sh": STATIC_SH,
      "ci/verify.sh": VERIFY_SH,
      "ci/static-exit": "0\n",
      "ci/verify-exit": "0\n",
      "ci/junit.xml": PASSING,
      "tests/auth.test.ts": TEST_FILE,
      "src/app.ts": "export const app = 1;\n",
    },
    "base",
  );
  appendFileSync(join(root, ".git", "info", "exclude"), "/.escapement.md\n");
  if (privateSettings !== null) writeFileSync(join(root, ".escapement.md"), privateSettings);
  if (origin) {
    const bare = join(tempDir(), "acme", "w.git");
    mkdirSync(bare, { recursive: true });
    sh("git", ["init", "-q", "--bare", bare], tempDir());
    sh("git", ["remote", "add", "origin", bare], root);
  }
  sh("git", ["checkout", "-q", "-b", "feature"], root);
  commit(root, { "src/app.ts": "export const app = 2;\n" }, "work");
  const run = startRun(db, { workItem: "#7", ctx: projectContext(root), artifactDir: tempDir("factory-art-"), targetRef: "main" });
  const contractFile = join(tempDir(), "contract.json");
  writeFileSync(
    contractFile,
    JSON.stringify({ version: 1, run_id: run.run_id, risk_tier_proposed: "standard", criteria: [{ id: "AC-1", text: "Expired tokens are rejected", evidence: [TEST_EV] }] }),
  );
  approveRun(db, run.run_id, { contractFile, budgetMs: 2 * HOUR });
  return { db, root, run: getRun(db, run.run_id), contractFile };
}

/** Mark the run validated with a passing report at HEAD, as the PR tests do. */
function markValidated(db: Database, runId: string): void {
  const run = getRun(db, runId);
  const head = sh("git", ["rev-parse", "HEAD"], run.worktree_path);
  transitionRun(db, runId, "implementing");
  transitionRun(db, runId, "validating");
  db.prepare(
    `INSERT INTO factory_attempts (run_id, attempt, status, outcome, head_sha, contract_digest, policy_version, started_at)
     VALUES (?, 1, 'complete', 'pass', ?, ?, 'p', ?)`,
  ).run(runId, head, run.contract_digest, new Date().toISOString());
  const dir = join(run.artifact_dir, "attempts", "1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "report.json"),
    JSON.stringify({
      version: 1, run_id: runId, attempt: 1, status: "complete", outcome: "pass", validation_scope: "branch", head_sha: head,
      target_ref: run.target_ref, target_sha: head, contract_digest: run.contract_digest,
      tier: { proposed: "standard", actual: "standard", reasons: [] },
      evidence: [{ id: "AC-1.e1", executed: "passed", supports_criterion: "yes" }], findings: [], flags: [],
    }),
  );
  transitionRun(db, runId, "validated");
}

async function run() {
  console.log("Settings fixed at approval (#133)\n");
  {
    const p = await privateProject();
    const b = baselineOf(p.db, p.run.run_id);
    assert(
      b.settings?.source === PRIVATE_LABEL && b.settings.private === true && b.settings.digest === readSettings(p.root).digest,
      "settings-pin: approve records the settings source and digest in baseline_json",
    );

    writeFileSync(join(p.root, ".escapement.md"), PRIVATE.replace("sh ci/static.sh", "true"));
    const r = await rejects(() => validate(p.db, p.run.run_id));
    assert(
      r.code === "settings_changed" && attempts(p.db, p.run.run_id) === 0 && getRun(p.db, p.run.run_id).state === "approved",
      "settings-pin: validate is refused with settings_changed when the private .escapement.md changes mid-run and uses no attempt",
    );
    assert(r.message.includes("re-run factory approve"), "settings-pin: the refusal message says to re-run factory approve");

    const before = activeAuthorization(p.db, p.run.run_id)!;
    const again = approveRun(p.db, p.run.run_id, { contractFile: p.contractFile, budgetMs: 2 * HOUR });
    const after = activeAuthorization(p.db, p.run.run_id)!;
    assert(
      again.settings_rebased && !again.changed && again.superseded === null && after.contract_digest === before.contract_digest &&
        after.status === "active" && after.approved_at === before.approved_at && JSON.parse(after.baseline_json).settings.digest === readSettings(p.root).digest &&
        getRun(p.db, p.run.run_id).deadline_at === p.run.deadline_at,
      "settings-pin: re-approving the same contract records the new baseline and keeps the authorization",
    );
    const once = activeAuthorization(p.db, p.run.run_id)!.baseline_json;
    const third = approveRun(p.db, p.run.run_id, { contractFile: p.contractFile, budgetMs: 2 * HOUR });
    assert(
      !third.settings_rebased && !third.changed && activeAuthorization(p.db, p.run.run_id)!.baseline_json === once,
      "settings-pin: re-approving the same contract with unchanged settings changes nothing",
    );
    const v = await validate(p.db, p.run.run_id);
    assert(v.attempt === 1 && v.status === "awaiting_review", "settings-pin: after re-approval validate runs on the new private settings");
  }

  {
    const created = await privateProject(null);
    writeFileSync(join(created.root, ".escapement.md"), PRIVATE);
    const deleted = await privateProject();
    unlinkSync(join(deleted.root, ".escapement.md"));
    const a = await rejects(() => validate(created.db, created.run.run_id));
    const b = await rejects(() => validate(deleted.db, deleted.run.run_id));
    assert(
      a.code === "settings_changed" && b.code === "settings_changed" && attempts(created.db, created.run.run_id) === 0 && attempts(deleted.db, deleted.run.run_id) === 0,
      "settings-pin: a private .escapement.md created or deleted mid-run is refused",
    );
  }

  {
    const p = await privateProject(PRIVATE, true);
    markValidated(p.db, p.run.run_id);
    writeFileSync(join(p.root, ".escapement.md"), PRIVATE.replace("src/auth/**", "nothing/**"));
    const stub = stubGh();
    const r = await rejects(() =>
      openPr(p.db, p.run.run_id, { owner, lockWaitMs: 2_000, title: "t", env: { ...process.env, PATH: stub.path, ESCAPEMENT_AGENT_GH_TOKEN: TOKEN } }),
    );
    const gates = (p.db.prepare("SELECT COUNT(*) AS n FROM factory_events WHERE run_id = ? AND kind = 'gate'").get(p.run.run_id) as { n: number }).n;
    assert(
      r.code === "settings_changed" && gates === 0 && stub.state().prs.length === 0 && getRun(p.db, p.run.run_id).pr_number === null,
      "settings-pin: factory pr is refused with settings_changed before it reads the gate limits",
    );
  }

  {
    const p = await privateProject();
    p.db.prepare("UPDATE factory_authorizations SET baseline_json = '{}' WHERE run_id = ?").run(p.run.run_id);
    writeFileSync(join(p.root, ".escapement.md"), PRIVATE.replace("sh ci/static.sh", "true"));
    const v = await validate(p.db, p.run.run_id);
    assert(v.attempt === 1 && v.status === "awaiting_review", "settings-pin: a run approved with an empty baseline is not refused");
  }

  {
    // Committed settings edited by the branch, after approval too: a visible policy change, not a refusal.
    const edited = SETTINGS.replace("src/auth/**", "src/auth/**, src/billing/**");
    const p = await project({ settings: NO_SETTINGS, base: { ".escapement.md": `# E\n\n${SETTINGS}` }, branch: { ".escapement.md": `# E\n\n${edited}` } });
    commit(p.root, { ".escapement.md": `# E\n\n${edited.replace("src/billing/**", "src/pay/**")}` }, "edit settings after approval");
    const v = await validate(p.db, p.run.run_id);
    const report = JSON.parse(readFileSync(v.report_path, "utf-8"));
    assert(
      v.attempt === 1 && report.findings.some((f: { id: string }) => f.id === "policy:.escapement.md") && v.tier.actual === "sensitive",
      "settings-pin: a branch that edits committed settings is validated and flagged, not refused",
    );
  }

  console.log("\nAll settings-pin tests passed.");
}

try {
  await run();
} finally {
  cleanup();
}
