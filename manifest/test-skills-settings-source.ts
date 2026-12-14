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
  let fenced = false; // a heading inside a fenced example doesn't end the section
  const end = rest.findIndex((l) => {
    if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
    const m = fenced ? null : l.match(/^(#+) /);
    return m !== null && m[1].length <= level;
  });
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

/** Drop "As built" notes: paragraphs that start with one. */
const withoutAsBuilt = (text: string): string =>
  paragraphs(text)
    .filter((p) => !/^\*As built/.test(p.trim()))
    .join("\n\n");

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

  console.log("\nDocs name .escapement.md (#133)\n");

  {
    const design = withoutAsBuilt(sectionFrom(read("docs/FACTORY_DESIGN.md"), "## 8. Project Configuration"));
    const contextDoc = sectionFrom(read("docs/CONTEXT_PATH.md"), "### 1. ");
    assert(
      design.includes(".escapement.md") && design.includes("fixed at approval") && design.includes("validation-files") &&
        contextDoc.includes(".escapement.md") && contextDoc.includes(".git/info/exclude") && contextDoc.includes("CLAUDE.local.md"),
      "settings-source: FACTORY_DESIGN section 8 body and CONTEXT_PATH settings section name .escapement.md outside As-built notes",
    );
  }

  {
    const states = (text: string) =>
      text.includes(".escapement.md") &&
      /never merged/.test(text) && // precedence is whole-file
      /\.git\/info\/exclude/.test(text) &&
      /\.gitignore/.test(text) &&
      /fixed at approval/i.test(text) &&
      /`validation-files` matters only for a committed/.test(text);
    const readme = sectionFrom(read("README.md"), "## Escapement Settings");
    const cli = sectionFrom(read("docs/FACTORY_CLI.md"), "## Settings");
    assert(
      states(readme) && states(cli),
      "settings-source: README settings section and FACTORY_CLI Settings section state precedence, the private option with .git/info/exclude, fixed at approval, and validation-files for committed files only",
    );
  }

  {
    const workflow = read("docs/WORKFLOW.md").split("\n");
    const line = workflow.find((l) => /Read that project's .*for settings|Escapement Settings from/.test(l)) ?? "";
    assert(line.includes(".escapement.md"), "settings-source: WORKFLOW.md names .escapement.md where it says where settings are read");
  }

  {
    const cli = read("docs/FACTORY_CLI.md");
    const validateTable = sectionFrom(cli, "### validate").split("\n").filter((l) => l.startsWith("| `"));
    const codes = cli.split("\n").find((l) => l.startsWith("| `blocked` (exit 2) |")) ?? "";
    assert(
      validateTable.some((l) => l.startsWith("| `settings_changed` |")) &&
        /from validate also [^;]*`settings_changed`/.test(codes) &&
        /from pr [^;]*`settings_changed`/.test(codes),
      "settings-source: FACTORY_CLI error tables list settings_changed",
    );
  }

  {
    // The release: its changelog line and a minimum version, never the exact current one.
    const version = JSON.parse(read(".claude-plugin/plugin.json")).version as string;
    const [major, minor] = version.split(".").map(Number);
    const line = read("README.md").split("\n").find((l) => /^- 4\.11\.0 \(/.test(l)) ?? "";
    assert(
      (major > 4 || (major === 4 && minor >= 11)) && line.includes("#133") && line.includes(".escapement.md"),
      "settings-source: the 4.11.0 release has a changelog line for .escapement.md and the plugin is at least 4.11.0",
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
