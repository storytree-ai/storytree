import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { parseXml, testcases, type Testcase } from "../testing/junit-read.js";
import { config, fixtureFolder, once, playwrightTest, runnerCommand, testFile, write, type Ran } from "../testing/playwright-run.js";

const made: string[] = [];
after(async () => { for (const folder of made) await removeTemp(folder); });

async function reported(files: Record<string, string>, env: Record<string, string> = {}, modules: Record<string, string> = {}): Promise<{ folder: string; ran: Ran; cases: () => Testcase[] }> {
  const folder = fixtureFolder("health-report-");
  made.push(folder);
  const results = path.join(folder, "health.xml");
  config(folder, { results });
  for (const [name, body] of Object.entries(files)) testFile(folder, name, body);
  for (const [name, body] of Object.entries(modules)) write(folder, path.join("tests", name), body);
  write(folder, path.join("tests", "not-a-browser.test.ts"), "throw new Error('a node:test file is not a browser test');\n");
  const ran = await playwrightTest(folder, env);
  const cases = () => {
    let xml: string;
    try { xml = readFileSync(results, "utf8"); } catch (error) { throw new Error(`no results file at ${results}:\n${ran.output}`, { cause: error }); }
    return testcases(parseXml(xml));
  };
  return { folder, ran, cases };
}

const REASON = 'platform:win32: only <Windows> has a "shell" & more';
const SUITE = 'a <group> & its "suite"';
const UNFIXED = 'until:#12 the <pane> "flickers" & jumps';

const finished = once(() => reported({
  "first.browser.test.ts": `
test('holds <b> & "quotes"', async () => {});
test("breaks", async () => { expect(1, 'wanted <two> & "three"').toBe(2); });
test.describe(${JSON.stringify(SUITE)}, () => { test.describe("inner", () => { test("nested", async () => {}); }); });
test("left out", async () => { test.skip(true, ${JSON.stringify(REASON)}); });
test("to be fixed", async () => { test.fixme(true, ${JSON.stringify(UNFIXED)}); });`,
  "second.browser.test.ts": `test("in another file", async () => {});`,
}, { FORCE_COLOR: "1" }));

const byName = <T extends { name: string }>(rows: T[]) => rows.sort((a, b) => a.name.localeCompare(b.name));

test("6.1 · the results file asked for holds one testcase a browser test, with its file, its title, its describe blocks as suites around it, and whether it passed, failed or was skipped", async () => {
  const { folder, cases } = await finished();
  const first = path.join(folder, "tests", "first.browser.test.ts");
  const second = path.join(folder, "tests", "second.browser.test.ts");
  assert.deepEqual(byName(cases().map(({ name, file, suites, status }) => ({ name, file, suites, status }))), byName([
    { name: 'holds <b> & "quotes"', file: first, suites: [], status: "passed" },
    { name: "breaks", file: first, suites: [], status: "failed" },
    { name: "nested", file: first, suites: [SUITE, "inner"], status: "passed" },
    { name: "left out", file: first, suites: [], status: "skipped" },
    { name: "to be fixed", file: first, suites: [], status: "skipped" },
    { name: "in another file", file: second, suites: [], status: "passed" },
  ]));
});

test("6.1 · a skipped test's reason, a fixme's too, is written as given and a failed test's message with its text kept, in well-formed XML with no colour codes", async () => {
  const { cases } = await finished();
  const written = cases();
  assert.equal(written.find(({ name }) => name === "left out")?.message, REASON);
  assert.equal(written.find(({ name }) => name === "to be fixed")?.message, UNFIXED);
  const failed = written.find(({ name }) => name === "breaks");
  assert.ok(failed, JSON.stringify(written));
  assert.ok(failed.message?.includes('wanted <two> & "three"'), JSON.stringify(failed));
  assert.doesNotMatch(`${failed.message}${failed.body}`, /\[\d+m/);
});

test("6.1 · a run asked for a results file still names each failed test and its message on the terminal", async () => {
  const { ran } = await finished();
  const said = ran.output.replace(/\u001b\[[0-9;]*m/g, "");
  assert.match(said, /first\.browser\.test\.ts:\d+:\d+ › breaks/, ran.output);
  assert.ok(said.includes('wanted <two> & "three"'), ran.output);
});

const THROWN = 'boom as <it> "loads" & dies';
const BROKEN: Record<string, { body: string; error: RegExp }> = {
  "throws.browser.test.ts": { body: `throw new Error(${JSON.stringify(THROWN)});`, error: /boom as <it> "loads" & dies/ },
  "missing.browser.test.ts": { body: `import "./not-here.js";`, error: /Cannot find module[^\n]*not-here\.js/ },
  "syntax.browser.test.ts": { body: "const = ;", error: /SyntaxError/ },
};

const COULD_NOT_LOAD = /cause: 'test failed',\s*exitCode: [1-9]\d*,\s*signal: null/;

function assertNamesUnloaded(written: Testcase[], folder: string, names: string[], output: string): void {
  assert.deepEqual(written.map(({ file, status }) => ({ file, status })).sort((a, b) => a.file.localeCompare(b.file)),
    [...names].sort().map(name => ({ file: path.join(folder, "tests", name), status: "failed" })), output);
  for (const each of written) {
    const name = path.basename(each.file);
    assert.deepEqual(each.suites, []);
    assert.ok(each.name.endsWith(".browser.test.ts") && each.file.replaceAll("\\", "/").endsWith(each.name.replaceAll("\\", "/")), `${each.name} is not named after ${each.file}`);
    assert.match(`${each.message}\n${each.body}`, BROKEN[name]!.error);
    assert.match(each.body, COULD_NOT_LOAD);
  }
}

test("6.2 · each browser test file that throws as it loads, imports what is not there or does not parse is written as one failure naming that file and its error, as health reads a file that could not load, and no test of any file is reported passed or skipped", async () => {
  const sound = `test("sound", async () => {});\ntest("left out", async () => { test.skip(true, "host: none"); });`;
  const { folder, ran, cases } = await reported({ ...Object.fromEntries(Object.entries(BROKEN).map(([name, { body }]) => [name, body])), "sound.browser.test.ts": sound });
  assert.equal(ran.status, 1, ran.output);
  assertNamesUnloaded(cases(), folder, Object.keys(BROKEN), ran.output);
});

test("6.2 · a run whose only file does not load writes that file's failure and no other testcase", async () => {
  const { folder, ran, cases } = await reported({ "missing.browser.test.ts": BROKEN["missing.browser.test.ts"]!.body });
  assert.equal(ran.status, 1, ran.output);
  assertNamesUnloaded(cases(), folder, ["missing.browser.test.ts"], ran.output);
});

const NAMES_NO_TEST_FILE: Record<string, { helper: string; binding: string; error: RegExp }> = {
  "a named export the helper does not provide": { helper: "export const here = 1;", binding: "gone", error: /does not provide an export named 'gone'/ },
  "a helper that throws as it loads": { helper: 'export const here = 1;\nthrow new Error("the helper blew up");', binding: "here", error: /the helper blew up/ },
  "a helper that imports what is not there": { helper: 'import "./not-here.js";\nexport const here = 1;', binding: "here", error: /Cannot find module[^\n]*not-here\.js/ },
};

const usingHelper = (binding: string) => `import { ${binding} } from "./helper.js";\ntest("uses it", async () => { expect(${binding}).toBe(1); });`;
const SOUND = `test("sound", async () => {});`;

async function ranListed(listed: string[], helper: string, binding: string): Promise<{ folder: string; ran: Ran; written: Testcase[] }> {
  const folder = fixtureFolder("health-report-listed-");
  made.push(folder);
  const results = path.join(folder, "health.xml");
  testFile(folder, "uses.browser.test.ts", usingHelper(binding));
  testFile(folder, "sound.browser.test.ts", SOUND);
  write(folder, path.join("tests", "helper.js"), `${helper}\n`);
  const ran = await runnerCommand({ root: folder, files: listed.map(name => `tests/${name}`), output: path.join(folder, "output"), results });
  let xml: string;
  try { xml = readFileSync(results, "utf8"); } catch (error) { throw new Error(`no results file at ${results}:\n${ran.output}`, { cause: error }); }
  return { folder, ran, written: testcases(parseXml(xml)) };
}

test("6.2 · in a run of one file, a load error that names no test file, as a fault in a helper it imports, is written as one failure of that file carrying the error", async () => {
  for (const [fault, { helper, binding, error }] of Object.entries(NAMES_NO_TEST_FILE)) {
    const { folder, ran, written } = await ranListed(["uses.browser.test.ts"], helper, binding);
    const file = path.join(folder, "tests", "uses.browser.test.ts");
    assert.equal(ran.status, 1, `${fault}:\n${ran.output}`);
    assert.deepEqual(written.map(({ name, file, suites, status }) => ({ name, file, suites, status })),
      [{ name: file, file, suites: [], status: "failed" }], `${fault}:\n${ran.output}`);
    assert.match(`${written[0]!.message}\n${written[0]!.body}`, error);
    assert.match(written[0]!.body, COULD_NOT_LOAD);
  }
});

test("6.2 · in a run of several files, a load error that names no test file is written as one failure of the run's test folder carrying the error, and no test is reported passed or skipped", async () => {
  const { helper, binding, error } = NAMES_NO_TEST_FILE["a helper that throws as it loads"]!;
  const { folder, ran, written } = await ranListed(["uses.browser.test.ts", "sound.browser.test.ts"], helper, binding);
  assert.equal(ran.status, 1, ran.output);
  assert.deepEqual(written.map(({ name, file, suites, status }) => ({ name, file, suites, status })),
    [{ name: "a browser test file that did not load", file: folder, suites: [], status: "failed" }], ran.output);
  assert.match(`${written[0]!.message}\n${written[0]!.body}`, error);
  assert.match(written[0]!.body, COULD_NOT_LOAD);
});

test("6.2 · a load failure whose error names no file, as a missing named export's does, in a run of several is written as one failure of the test folder carrying that error", async () => {
  const importing = `import { gone } from "./helper.js";\ntest("uses it", async () => { expect(gone).toBe(1); });`;
  const { folder, ran, cases } = await reported({ "no-export.browser.test.ts": importing, "sound.browser.test.ts": SOUND }, {}, { "helper.js": "export const here = 1;\n" });
  assert.equal(ran.status, 1, ran.output);
  const written = cases();
  assert.deepEqual(written.map(({ name, file, suites, status }) => ({ name, file, suites, status })),
    [{ name: "a browser test file that did not load", file: path.join(folder, "tests"), suites: [], status: "failed" }], ran.output);
  assert.match(`${written[0]!.message}\n${written[0]!.body}`, /does not provide an export named 'gone'/);
  assert.match(written[0]!.body, COULD_NOT_LOAD);
});

const LEFT = 'the worker\'s <server> did not stop & "stayed"';

test("6.1 · an error Playwright reports outside any test, as a worker fixture's teardown throwing is, is written as one failure carrying it beside the tests' own results, and not as a file that did not load", async () => {
  const { folder, ran, cases } = await reported({ "held.browser.test.ts": `
const held = test.extend({ server: [async ({}, use) => { await use(1); throw new Error(${JSON.stringify(LEFT)}); }, { scope: "worker" }] });
held("used the server", async ({ server }) => { expect(server).toBe(1); });
test("needed none", async () => {});` });
  assert.equal(ran.status, 1, ran.output);
  const file = path.join(folder, "tests", "held.browser.test.ts");
  const written = cases();
  const own = ["used the server", "needed none"];
  assert.deepEqual(byName(written.filter(({ name }) => own.includes(name)).map(({ name, file, suites, status }) => ({ name, file, suites, status }))), byName([
    { name: "used the server", file, suites: [], status: "passed" },
    { name: "needed none", file, suites: [], status: "passed" },
  ]), ran.output);
  const outside = written.filter(({ name }) => !own.includes(name));
  assert.equal(outside.length, 1, ran.output);
  assert.equal(outside[0]!.status, "failed");
  assert.ok(`${outside[0]!.message}\n${outside[0]!.body}`.includes(LEFT), JSON.stringify(outside[0]));
  assert.doesNotMatch(`${outside[0]!.name}\n${outside[0]!.message}\n${outside[0]!.body}`, /\[\d+m/);
  assert.notEqual(outside[0]!.name, "a browser test file that did not load");
  assert.ok(!outside[0]!.name.endsWith(".browser.test.ts"), outside[0]!.name);
  assert.doesNotMatch(outside[0]!.body, COULD_NOT_LOAD);
});
