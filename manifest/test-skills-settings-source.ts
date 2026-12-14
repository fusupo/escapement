// The skills, the planner agent and the docs name .escapement.md where they
// say where Escapement Settings are read (#133). Each check reads the
// operative passage, never the changelog or an "As built" note, so a
// changelog line alone can't satisfy it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert } from "./factory/testkit.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf-8");

/** A skill's text before its changelog. */
function body(rel: string): string {
  const text = read(rel);
  const at = text.indexOf("**Changelog:**");
  return at < 0 ? text : text.slice(0, at);
}

const paragraphs = (text: string): string[] => text.split(/\n[ \t]*\n/);

/** The text under a heading line that starts with `start`, up to the next heading of the same level or higher. */
function sectionFrom(text: string, start: string): string {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => l.startsWith(start));
  if (i < 0) return "";
  const level = start.match(/^#+/)![0].length;
  const rest = lines.slice(i + 1);
  const end = rest.findIndex((l) => {
    const m = l.match(/^(#+) /);
    return m !== null && m[1].length <= level;
  });
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

const CONTEXT_PATH_SKILLS = [
  "setup-work",
  "archive-work",
  "stash-artifact",
  "manifest-bootstrap",
  "manifest-sync",
  "manifest-check",
  "manifest-dispatch",
];

function run() {
  console.log("Skills name .escapement.md (#133)\n");

  {
    const missing: string[] = [];
    for (const skill of CONTEXT_PATH_SKILLS) {
      const text = body(`skills/${skill}/SKILL.md`);
      // The paragraph that explains get-context-path.sh --absolute: it names the flag and the main checkout.
      const about = paragraphs(text).filter((p) => /--absolute/.test(p) && /main checkout/.test(p));
      const stale = paragraphs(text).some((p) => /reads the main checkout's CLAUDE\.md/.test(p));
      if (about.length === 0 || !about.some((p) => p.includes(".escapement.md")) || stale) missing.push(skill);
    }
    if (missing.length) console.error(`  skills without it: ${missing.join(", ")}`);
    assert(missing.length === 0, "settings-source: the get-context-path paragraph of each skill names .escapement.md outside its changelog");
  }

  {
    const stash = body("skills/stash-artifact/SKILL.md");
    const start = stash.indexOf("**Suggest** (but don't auto-edit)");
    const fenceOpen = stash.indexOf("```", start);
    const suggestion = start < 0 || fenceOpen < 0 ? "" : stash.slice(start, stash.indexOf("```", fenceOpen + 3));
    const setup = sectionFrom(body("skills/setup-work/SKILL.md"), "### Phase 0.5");
    assert(
      suggestion.includes(".escapement.md") && suggestion.includes(".git/info/exclude") &&
        setup.includes(".escapement.md") && setup.includes("settings_source"),
      "settings-source: stash-artifact's setup suggestion and setup-work's availability passage name .escapement.md",
    );
  }

  {
    const planner = read("agents/scratchpad-planner.md");
    const sentence = planner.split("\n").find((l) => l.includes("**Proposed risk tier.**")) ?? "";
    assert(
      sentence.includes("sensitive-paths") && sentence.includes(".escapement.md"),
      "settings-source: scratchpad-planner's sensitive-paths sentence names .escapement.md",
    );
  }

  {
    const doWork = body("skills/do-work/SKILL.md").split("\n").filter((l) => l.includes("settings_changed"));
    const validate = body("skills/validate-work/SKILL.md").split("\n").filter((l) => l.includes("settings_changed"));
    assert(
      doWork.length >= 2 &&
        doWork.every((l) => l.includes("factory approve") && /without escalating|don't escalate/.test(l)) &&
        validate.length >= 1 &&
        validate.every((l) => l.includes("factory approve")),
      "settings-source: do-work and validate-work handle settings_changed by asking for factory approve",
    );
  }

  console.log("\nAll skills settings-source tests passed.");
}

try {
  run();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
