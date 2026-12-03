// Capability 8 · Storytree's own test and gate entries.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["no-silent-derived-folder"];
const RULE = "storytree/no-silent-derived-folder";
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const shaped = (messageId, data = {}) => new RegExp(`^${rule.meta.messages[messageId].split(/\{\{\s*(\w+)\s*\}\}/).map((part, at) => at % 2 === 0 ? escaped(part) : data[part] === undefined ? "[\\s\\S]+?" : escaped(String(data[part]))).join("")}$`);
const lint = ({ valid, invalid }, extension = "mjs") => {
  const cases = [...valid.map((entry) => ({ errors: [], ...(typeof entry === "string" ? { code: entry } : entry) })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code, filename = `packages/x/src/case.${extension}` }) => ({ file: filename, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, errors } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), errors.map(({ line }) => line), `case ${index}: ${code}`);
    hits.forEach((hit, at) => {
      const { messageId, data, message } = errors[at];
      assert.match(hit.message, message ?? shaped(messageId, data), `case ${index}: ${code}`);
    });
  });
};
const SOURCE = "packages/repo-checks/src/test-run/factory-run.mjs";
const code = (...lines) => lines.join("\n").replaceAll("#{", "${").replaceAll("'", "`");
const refused = (text, line, filename = SOURCE) => ({ code: text, filename, errors: [{ messageId: "dropped", line }] });
const passes = (text, filename = SOURCE) => ({ code: text, filename });

const FACTORY_PLUGINS = code(
  "import { existsSync } from \"node:fs\";",
  "import path from \"node:path\";",
  "import { packageOf } from \"./test-run.mjs\";",
  "export function factoryPlugins(stories, factory) {",
  "  return stories",
  "    .map((story) => ({ story, folder: 'plugins/#{story.plugin ?? packageOf(story)}' }))",
  "    .filter(({ folder }) => existsSync(path.join(factory, folder, \"package.json\")));",
  "}",
);

const BARE_FILTER = code(
  "import { existsSync } from \"node:fs\";",
  "import path from \"node:path\";",
  "import { packagesOf } from \"./package-of.js\";",
  "export function folders(story, root) {",
  "  return packagesOf(story).map((name) => path.join(root, \"packages\", name)).filter(existsSync);",
  "}",
);

const IN_CALLBACK = code(
  "import { existsSync } from \"node:fs\";",
  "import path from \"node:path\";",
  "import { packageOf } from \"./package-of.js\";",
  "export function present(stories, root) {",
  "  return stories.filter((story) => existsSync(path.join(root, \"packages\", packageOf(story), \"package.json\")));",
  "}",
);

const MEMBER_CALLS = code(
  "import fs from \"node:fs\";",
  "import * as survey from \"./code-survey/code-survey.js\";",
  "export function present(stories) {",
  "  return stories.map((s) => survey.packageOf(s)).filter((f) => fs.existsSync(f));",
  "}",
);

const MEMBER_EXISTS = code(
  "import fs from \"node:fs\";",
  "import path from \"node:path\";",
  "import { packageOf } from \"./package-of.js\";",
  "export function present(stories, root) {",
  "  return stories.filter((story) => fs.existsSync(path.join(root, \"packages\", packageOf(story))));",
  "}",
);

const MEMBER_DERIVES = code(
  "import { existsSync } from \"node:fs\";",
  "import * as survey from \"./code-survey/code-survey.js\";",
  "export function present(story) {",
  "  return survey.packagesOf(story).filter(existsSync);",
  "}",
);

test("8.33 · storytree/no-silent-derived-folder refuses, in a non-test source file under packages/repo-checks, packages/map or packages/app-setup, a .filter whose callback calls existsSync or is existsSync over a list derived by packageOf or packagesOf, each called bare or as a member (fs.existsSync, survey.packageOf), called in the filtered expression (factoryPlugins as it stood, a .filter(existsSync) on a packagesOf result) or in the callback; its message names escape_ea60149a4f42; an existsSync filter over a list no packageOf or packagesOf derives, a packageOf .map with no existsSync filter, a test file and a file under another package pass", () => {
  assert.match(rule?.meta?.messages?.dropped ?? "", /escape_ea60149a4f42/);

  lint({
    valid: [
      passes(code(
        "import { existsSync } from \"node:fs\";",
        "import path from \"node:path\";",
        "export function present(dirs, root) {",
        "  return dirs.filter((dir) => existsSync(path.join(root, dir)));",
        "}",
      )),
      passes(code(
        "import { packageOf } from \"./test-run.mjs\";",
        "export function folders(stories) {",
        "  return stories.map((story) => 'plugins/#{story.plugin ?? packageOf(story)}');",
        "}",
      )),
      passes(code(
        "import { packageOf } from \"./test-run.mjs\";",
        "export function folders(stories) {",
        "  return stories.map(packageOf).filter((name) => name !== \"app\");",
        "}",
      )),
      passes(FACTORY_PLUGINS, "packages/repo-checks/src/test-run/factory-run.test.mjs"),
      passes(FACTORY_PLUGINS, "packages/code-measures/src/record.ts"),
    ],
    invalid: [
      refused(FACTORY_PLUGINS, 5),
      refused(BARE_FILTER, 5, "packages/map/src/code-survey/read-survey.ts"),
      refused(IN_CALLBACK, 5, "packages/app-setup/src/stories.ts"),
      refused(IN_CALLBACK, 5),
      refused(FACTORY_PLUGINS, 5, "packages/map/src/graph.ts"),
      refused(MEMBER_CALLS, 4, "packages/map/src/affected.ts"),
      refused(MEMBER_EXISTS, 5),
      refused(MEMBER_DERIVES, 4, "packages/app-setup/src/stories.ts"),
    ],
  }, "ts");
});

test("8.33 · through pnpm lint's config, factoryPlugins as it stood in packages/repo-checks/src/test-run/factory-run.mjs is one storytree/no-silent-derived-folder hit naming escape_ea60149a4f42, and the same text in a test file or under packages/code-measures is none", () => {
  const [hits, inTest, elsewhere] = oxlint.ruleHits(["packages/repo-checks/src/test-run/factory-run.mjs", "packages/repo-checks/src/test-run/factory-run.test.mjs", "packages/code-measures/src/record.ts"].map((file) => ({ file, text: FACTORY_PLUGINS })))
    .map((each) => each.filter(({ rule: id }) => id === "storytree/no-silent-derived-folder"));
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /escape_ea60149a4f42/);

  assert.deepEqual(inTest, []);
  assert.deepEqual(elsewhere, []);
});
