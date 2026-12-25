import { readFile } from "node:fs/promises";
import path from "node:path";

import { commands, gitFiles, nodeScript, readYaml, SCRIPT_FILE } from "./workflow-env.mjs";

const ESCAPE = "escape_a7ff38152c69";
const TEST_SCRIPT = /^test(?::|$)/;

function nodeWords(command) {
  const at = command.indexOf("node");
  return at < 0 ? null : command.slice(at + 1);
}

async function testEntries(root) {
  const { scripts = {} } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  return new Set(Object.entries(scripts).filter(([name]) => TEST_SCRIPT.test(name)).flatMap(([, script]) => {
    const node = nodeScript(nodeWords(commands(script).filter((command) => command.length > 0).at(-1) ?? []) ?? []);
    return node === null ? [] : [node.script, ...node.args].filter((word) => SCRIPT_FILE.test(word)).map((word) => path.posix.normalize(word));
  }));
}

export async function bareTestHarnessProblems(root) {
  const harness = await testEntries(root);
  const problems = [];
  for (const workflow of await gitFiles(root, ".github/workflows/*.yml", ".github/workflows/*.yaml")) {
    const { jobs = {} } = readYaml(await readFile(path.join(root, workflow), "utf8"));
    for (const [job, { steps } = {}] of Object.entries(jobs)) {
      for (const command of (Array.isArray(steps) ? steps : []).flatMap((step) => commands(step?.run))) {
        const words = nodeWords(command);
        if (words === null) continue;
        const entry = words.map((word) => path.posix.normalize(word)).find((word) => harness.has(word));
        const what = entry !== undefined ? `on the test entry ${entry}` : (nodeScript(words)?.flags ?? words).includes("--test") ? "with --test" : null;
        if (what === null) continue;
        problems.push(`${workflow} job ${job}: runs node ${what}, which sets no npm_execpath as only a pnpm script run does, and some tests cannot do without it ` +
          `(${ESCAPE}): run it through a pnpm script`);
      }
    }
  }
  return problems;
}
