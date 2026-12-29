import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { ALONE } from "../door/test.mjs";
import { RULES } from "./index.mjs";

const RULE = "run-alone-files";

function temporaryRoot(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "run-alone-files-"));
  t.after(() => removeTemp(root));
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), "");
  }
  return root;
}

function assertOneProblemEach(problems, entries) {
  assert.equal(problems.length, entries.length, `one problem for each of ${entries.join(", ")}:\n${problems.join("\n")}`);
  for (const entry of entries) {
    const found = problems.filter((problem) => problem.includes(entry));
    assert.equal(found.length, 1, `one problem names ${entry}:\n${problems.join("\n")}`);
    assert.match(found[0], /\bnew path\b/, `says to point it at the file's new path: ${found[0]}`);
    assert.match(found[0], /\bremove\b/i, `says to remove it otherwise: ${found[0]}`);
  }
}

test("14.20 · runAloneFilesProblems reports each entry that names no file under the root it is given (a deleted file, one moved to another folder, a folder, a file only this checkout has), naming the entry and saying to point it at the file's new path or remove it, and passes an entry whose file exists", async (t) => {
  const { runAloneFilesProblems } = await import("./run-alone-files.mjs");
  const present = ["packages/a/src/here.test.ts", "factory/plugins/b/src/moved/there.test.ts"];
  const missing = [
    "packages/a/src/deleted.test.ts",
    "factory/plugins/b/src/there.test.ts",
    "factory/plugins/b/src/moved",
    "packages/repo-checks/src/lint/run-alone-files.test.mjs",
  ];
  const root = temporaryRoot(t, present);

  assertOneProblemEach(await runAloneFilesProblems(root, [missing[0], present[0], missing[1], missing[2], present[1], missing[3]]), missing);
  assert.deepEqual(await runAloneFilesProblems(root, present), []);
});

test(`14.20 · pnpm lint's rules are RULES and one more, ${RULE}, which reports every entry of storytree's ALONE under a root holding none of them and finds no problem in this checkout`, async (t) => {
  const { rules } = await import("../door/lint.mjs");
  assert.ok(Array.isArray(rules), "packages/repo-checks/src/door/lint.mjs exports no rules");
  assert.deepEqual(rules.filter(({ name }) => name !== RULE), RULES);
  assert.equal(rules.length, RULES.length + 1, rules.map(({ name }) => name).join(", "));
  const rule = rules.find(({ name }) => name === RULE);

  assertOneProblemEach(await rule.problems(temporaryRoot(t, []), { log: () => {} }), ALONE);
  assert.deepEqual(await rule.problems(fileURLToPath(new URL("../../../..", import.meta.url)), { log: () => {} }), []);
});

const REAL_LINT_WITH_EVERY_OTHER_RULE_SILENCED = `
import { registerHooks } from "node:module";
const index = ${JSON.stringify(new URL("./index.mjs", import.meta.url).href)};
const source = \`
import * as real from "\${index}?real";
export const RULES = real.RULES;
export const lint = (options) => real.lint({ ...options, rules: (options.rules ?? real.RULES).map((rule) => rule.name === "${RULE}" ? rule : { name: rule.name, problems: () => [] }) });
\`;
registerHooks({ load: (url, context, next) => url === index ? { format: "module", source, shortCircuit: true } : next(url, context) });
`;

test(`14.20 · the program pnpm lint runs, door/lint.mjs, hands lint() the ${RULE} rule: run on this checkout with every other rule silenced, it ends clean and names ${RULE} among the rules it ran`, () => {
  const preload = `data:text/javascript,${encodeURIComponent(REAL_LINT_WITH_EVERY_OTHER_RULE_SILENCED)}`;
  const run = spawnSync(process.execPath, ["--import", "tsx", "--import", preload, "packages/repo-checks/src/door/lint.mjs"],
    { cwd: fileURLToPath(new URL("../../../..", import.meta.url)), encoding: "utf8" });
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, output);
  const ran = /^lint: clean \((.*)\)$/m.exec(run.stdout);
  assert.ok(ran, output);
  assert.ok(ran[1].split(", ").includes(RULE), `lint ran no ${RULE} rule: ${ran[1]}`);
});
