import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";
import plugin from "./index.mjs";

const RULE = "storytree/no-file-url-pathname";
const ESCAPE = "escape_2ce6da2bac45";
const named = new RegExp(String.raw`^(?=[\s\S]*${ESCAPE})(?=[\s\S]*\bfileURLToPath\b)`);

const lint = (cases) => {
  const results = oxlint.ruleHits(cases.map(({ lines, filename }) => ({ file: filename, text: lines.join("\n") })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { lines, lineNumbers } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), lineNumbers, `case ${index}: ${lines.join(" / ")}`);
    hits.forEach((hit) => assert.match(hit.message, named, `case ${index}: ${lines.join(" / ")}`));
  });
};

const SOURCE = "packages/a/src/run.mjs";
const TEST = "packages/a/src/run.test.mjs";
const refused = (lines, ...lineNumbers) => [{ lines, filename: SOURCE, lineNumbers }, { lines, filename: TEST, lineNumbers }];
const passes = (lines) => [{ lines, filename: SOURCE, lineNumbers: [] }, { lines, filename: TEST, lineNumbers: [] }];

test("8.54 · storytree/no-file-url-pathname refuses, in test and non-test files, a .pathname read on import.meta.url, new URL(x, base) on a file base, new URL(import.meta.url), pathToFileURL(...), a file: URL or a same-file const bound to one, each message naming escape_2ce6da2bac45 and fileURLToPath; an assignment to .pathname, a postgres, http(s), request or non-file-base URL, an unbound parameter and fileURLToPath pass", () => {
  assert.ok(plugin.rules["no-file-url-pathname"], "the plugin registers storytree/no-file-url-pathname");

  lint([
    ...refused([`import { test } from "node:test";`, `const script = new URL('./firewall.sh', import.meta.url).pathname;`], 2),
    ...refused([
      `import { pathToFileURL } from "node:url";`,
      `const PACKAGE = new URL("../../", import.meta.url);`,
      `export async function load(file) {`,
      `  return await import(pathToFileURL(new URL(file, PACKAGE).pathname).href);`,
      `}`,
    ], 4),
    ...refused([`export const here = new URL(import.meta.url).pathname;`], 1),
    ...refused([`import { pathToFileURL } from "node:url";`, `export const path = (p) => pathToFileURL(p).pathname;`], 2),
    ...refused([`export const path = new URL("file:///x/y").pathname;`], 1),
    ...refused([`const root = new URL("..", import.meta.url);`, `export const folder = root.pathname;`], 2),
    ...refused([`import { pathToFileURL } from "node:url";`, `const base = pathToFileURL(process.cwd());`, `export const folder = base.pathname;`], 3),
    ...refused([`const base = "file:///x/y";`, `export const folder = new URL("z", base).pathname;`], 2),
    { lines: [`const PACKAGE = new URL("../../", import.meta.url);`, `export const at = (file: string) => new URL(file, PACKAGE).pathname;`], filename: "packages/plan-usage/src/usage/usage.test.ts", lineNumbers: [2] },
  ]);

  lint([
    ...passes([`const url = new URL("postgres://host/postgres");`, `url.pathname = "/db";`, `export default url;`]),
    ...passes([`const here = new URL("./", import.meta.url);`, `here.pathname = "/x";`, `export default here;`]),
    ...passes([`export const route = (req) => new URL(req.url, "http://localhost").pathname;`]),
    ...passes([`export const path = new URL("https://github.com/x").pathname;`]),
    ...passes([`export const path = (options) => new URL(options.path, "https://github.com").pathname;`]),
    ...passes([`export const route = (url) => url.pathname;`]),
    ...passes([`import { fileURLToPath } from "node:url";`, `export const script = fileURLToPath(new URL("./x.sh", import.meta.url));`]),
    ...passes([`const here = new URL("..", import.meta.url);`, `export const link = here.href;`]),
  ]);
});

test("8.54 · storytree/no-file-url-pathname refuses a destructured pathname from a file URL, in a declaration, an assignment or from a same-file const bound to one, each message naming escape_2ce6da2bac45 and fileURLToPath; a destructured pathname from an http(s) URL passes", () => {
  const ICONS = "packages/mark/src/icons.ts";

  lint([
    {
      lines: [
        "export function iconPath(colourway: string, file: string) {",
        "  const { pathname } = new URL(`../icons/${colourway}/${file}`, import.meta.url);",
        "  return decodeURIComponent(pathname);",
        "}",
      ],
      filename: ICONS,
      lineNumbers: [2],
    },
    ...refused([`let pathname;`, `({ pathname } = new URL("x", import.meta.url));`, `export default pathname;`], 2),
    ...refused([`const root = new URL("..", import.meta.url);`, `const { pathname } = root;`, `export default pathname;`], 2),
  ]);

  lint([
    ...passes([`export function route(req) {`, `  const { pathname } = new URL(req.url, "http://localhost");`, `  return pathname;`, `}`]),
    ...passes([`const { pathname } = new URL("https://github.com/x");`, `export default pathname;`]),
  ]);
});
