import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";

import { removeTemp, scaled } from "@storytree/test-waits";
import { chromium } from "playwright-core";

import { browserTests } from "./index.js";
import { parseXml, testcases } from "../testing/junit-read.js";
import { config, filesUnder, fixtureFolder, NO_BROWSER_NAMED, once, playwrightTest, runnerCommand, testFile, testSource, write } from "../testing/playwright-run.js";

setTimeout(() => process.exit(), 600_000).unref();

const made: string[] = [];
after(async () => { for (const folder of made) await removeTemp(folder); });

function fixture(prefix: string): string {
  const folder = fixtureFolder(prefix);
  made.push(folder);
  return folder;
}

const posix = { skip: process.platform === "win32" && "platform:posix: the stand-in browser is a shell script" };

function onePage(prefix: string): string {
  const folder = fixture(prefix);
  config(folder);
  testFile(folder, "page.browser.test.ts", `test("opens a page", async ({ page }) => { await page.setContent("<p>here</p>"); });`);
  return folder;
}

function standInBrowser(file: string, record: string): void {
  write(path.dirname(file), path.basename(file), `#!/bin/sh\necho "$0" >> '${record}'\nexit 1\n`);
  chmodSync(file, 0o755);
}

const startedBy = (record: string) => filesUnder(path.dirname(record)).includes(path.basename(record)) ? [...new Set(readFileSync(record, "utf8").trim().split("\n"))] : [];

test("5.1 · a browser test starts the Chromium the environment names by path, though a channel is named too", posix, async () => {
  const folder = onePage("runner-named-");
  const named = path.join(folder, "named", "chrome");
  const record = path.join(folder, "started.log");
  standInBrowser(named, record);
  const ran = await playwrightTest(folder, { ...NO_BROWSER_NAMED, CAPTURE_CHROMIUM: named, CAPTURE_CHANNEL: "chrome" }, ["--reporter=line"]);
  assert.deepEqual(startedBy(record), [named], ran.output);
});

test("5.1 · with no browser named and Playwright's pinned one missing, a browser test starts the newest Chromium installed", posix, async () => {
  const folder = onePage("runner-installed-");
  const browsers = path.join(folder, "browsers");
  const newest = path.join(browsers, "chromium-999999", "chrome-linux64", "chrome");
  const record = path.join(folder, "started.log");
  standInBrowser(path.join(browsers, "chromium-999998", "chrome-linux64", "chrome"), record);
  standInBrowser(newest, record);
  const ran = await playwrightTest(folder, { ...NO_BROWSER_NAMED, PLAYWRIGHT_BROWSERS_PATH: browsers }, ["--reporter=line"]);
  assert.deepEqual(startedBy(record), [newest], ran.output);
});

test("5.1 · a browser test asks for the channel the environment names", async () => {
  const folder = onePage("runner-channel-");
  const ran = await playwrightTest(folder, { ...NO_BROWSER_NAMED, CAPTURE_CHANNEL: "storytree-no-such-channel" }, ["--reporter=line"]);
  assert.ok(ran.output.includes('Unsupported chromium channel "storytree-no-such-channel"'), ran.output);
});

test("5.2 · a failing browser test is run once and keeps its trace in the output folder, and a passing one is run once and keeps none", async () => {
  const folder = fixture("runner-trace-");
  const attempts = path.join(folder, "attempts.log");
  config(folder);
  testFile(folder, "page.browser.test.ts", `
import { appendFileSync } from "node:fs";
for (const [name, wanted] of [["holds", "here"], ["breaks", "elsewhere"]]) {
  test(name, async ({ page }) => {
    appendFileSync(${JSON.stringify(attempts)}, name + "\\n");
    await page.setContent("<p>here</p>");
    expect(await page.locator("p").textContent()).toBe(wanted);
  });
}`);
  const ran = await playwrightTest(folder, {}, ["--reporter=line"]);
  assert.match(ran.output, /1 failed[\s\S]*1 passed/, ran.output);
  assert.deepEqual(readFileSync(attempts, "utf8").trim().split("\n").sort(), ["breaks", "holds"], ran.output);
  const output = path.join(folder, "output");
  const traces = filesUnder(output).filter(file => path.basename(file) === "trace.zip");
  assert.equal(traces.length, 1, `${filesUnder(output).join(", ")}\n${ran.output}`);
  assert.match(traces[0]!, /breaks/);
  assert.ok(statSync(path.join(output, traces[0]!)).size > 0);
});

test("5.4 · a browser test draws in software even when the environment asks captures for the graphics card", t => {
  const before = process.env.CAPTURE_GRAPHICS;
  process.env.CAPTURE_GRAPHICS = "card";
  t.after(() => {
    if (before === undefined) delete process.env.CAPTURE_GRAPHICS;
    else process.env.CAPTURE_GRAPHICS = before;
  });
  const args = browserTests({ testDir: "tests", output: "output" }).use?.launchOptions?.args ?? [];
  assert.deepEqual(args.filter(arg => !["--no-sandbox", "--disable-dev-shm-usage"].includes(arg)).toSorted(),
    ["--enable-unsafe-swiftshader", "--in-process-gpu", "--use-angle=swiftshader-webgl", "--use-gl=angle"]);
});

const compared = once(async () => {
  const folder = fixture("runner-pictures-");
  const pictures = path.join(folder, "pictures");
  config(folder, { pictures });
  testFile(folder, "card.browser.test.ts", `
const card = async page => page.setContent('<body style="margin:0;height:100vh;background:' + (process.env.SHADE ?? "rgb(10, 20, 30)") + '"></body>');
test("asks", async ({ page }) => { await card(page); await expect(page).toHaveScreenshot("card.png"); });
test("does not ask", async ({ page }) => { await card(page); await page.screenshot(); });`);
  const run = (env: Record<string, string> = {}, args: string[] = []) => playwrightTest(folder, env, ["--reporter=line", ...args]);
  const read = (file: string) => readFileSync(path.join(pictures, file));

  const unsaved = await run();
  const afterUnsaved = filesUnder(pictures);
  const saving = await run({}, ["--update-snapshots"]);
  const saved = filesUnder(pictures);
  assert.equal(saved.length, 1, `saving the one asked picture:\n${saving.output}`);
  const [picture] = saved as [string];
  const bytes = read(picture);
  const same = await run();
  const changed = await run({ SHADE: "rgb(200, 40, 40)" });
  const afterChanged = { files: filesUnder(pictures), bytes: read(picture) };
  const foreign = picture.replaceAll(process.platform, process.platform === "linux" ? "win32" : "linux");
  mkdirSync(path.dirname(path.join(pictures, foreign)), { recursive: true });
  renameSync(path.join(pictures, picture), path.join(pictures, foreign));
  const elsewhere = await run();
  return { pictures, picture, foreign, bytes, unsaved, afterUnsaved, same, changed, afterChanged, elsewhere, afterElsewhere: filesUnder(pictures) };
});

const onlyTheAskingOneFailed = /1 failed[\s\S]*card\.browser\.test\.ts[^\n]*asks[\s\S]*1 passed/;

test("5.3 · with no saved picture, a browser test that asks to be compared fails naming the picture it looked for and writes none, while one that does not ask passes", async () => {
  const { pictures, picture, unsaved, afterUnsaved } = await compared();
  assert.equal(unsaved.status, 1, unsaved.output);
  assert.match(unsaved.output, onlyTheAskingOneFailed);
  assert.ok(unsaved.output.includes(path.join(pictures, picture)), unsaved.output);
  assert.deepEqual(afterUnsaved, []);
});

test("5.3 · a saved picture is kept in the pictures folder under its system's name, and the same page passes against it", async () => {
  const { picture, same } = await compared();
  assert.ok(picture.includes(process.platform) && picture.endsWith(".png"), picture);
  assert.equal(same.status, 0, same.output);
  assert.match(same.output, /2 passed/);
});

test("5.3 · a changed page fails against its saved picture, which is left as it was, while a test that does not ask is not compared", async () => {
  const { picture, bytes, changed, afterChanged } = await compared();
  assert.equal(changed.status, 1, changed.output);
  assert.match(changed.output, onlyTheAskingOneFailed);
  assert.deepEqual(afterChanged.files, [picture]);
  assert.ok(afterChanged.bytes.equals(bytes), "the saved picture was rewritten by a plain run");
});

test("5.3 · with only another system's picture saved, the test fails naming its own system's picture and writes none", async () => {
  const { pictures, picture, foreign, elsewhere, afterElsewhere } = await compared();
  assert.notEqual(foreign, picture);
  assert.equal(elsewhere.status, 1, elsewhere.output);
  assert.match(elsewhere.output, onlyTheAskingOneFailed);
  assert.ok(elsewhere.output.includes(path.join(pictures, picture)), elsewhere.output);
  assert.deepEqual(afterElsewhere, [foreign]);
});

const lines = (file: string) => filesUnder(path.dirname(file)).includes(path.basename(file)) ? readFileSync(file, "utf8").trim().split("\n").sort() : [];

test("5.5 · the command for a list of files runs those files and no other, under the shared setting and the given time limit, with results in the given file and each further reporter told each test", async () => {
  const root = fixture("runner-command-");
  const ran = path.join(root, "ran.log");
  const file = (name: string, body: string) => write(root, name, testSource(`
import { appendFileSync } from "node:fs";
const ran = name => appendFileSync(${JSON.stringify(ran)}, JSON.stringify([name, test.info().timeout, test.info().retry, test.info().project.retries, test.info().project.use.trace,
  test.info().project.use.launchOptions.args.includes("--use-angle=swiftshader-webgl"), test.info().project.outputDir, test.info().config.updateSnapshots]) + "\\n");
${body}`));
  const relative = "packages/a/src/one.browser.test.ts";
  const listed = file(relative, `test("first passes", () => { ran("first passes"); });\ntest("first fails", () => { ran("first fails"); expect("here").toBe("elsewhere"); });`);
  const absolute = file("packages/a/src/two (new)+.browser.test.ts", `test("absolute passes", () => { ran("absolute passes"); });`);
  file(`copies/${relative}`, `test("a copy's", () => { ran("a copy's"); });`);
  file("packages/a/src/phone.browser.test.ts", `test("a neighbour's", () => { ran("a neighbour's"); });`);
  const reporters = ["first", "second"].map(name => write(root, `reporters/${name}.mjs`, `import { appendFileSync } from "node:fs";
export default class { onTestEnd(test, result) { appendFileSync(${JSON.stringify(path.join(root, `${name}.log`))}, test.title + ": " + result.status + "\\n"); } }
`));
  const output = path.join(root, "kept traces");
  const results = path.join(root, "results.xml");

  const run = await runnerCommand({ root, files: [relative, absolute], output, results, timeoutMs: 45_678, reporters });

  assert.equal(run.status, 1, run.output);
  assert.deepEqual(lines(ran), ["absolute passes", "first fails", "first passes"].map(name => JSON.stringify([name, 45_678, 0, 0, "retain-on-failure", true, output, "none"])), run.output);
  assert.deepEqual(testcases(parseXml(readFileSync(results, "utf8"))).map(({ name, file, status }) => [name, file, status]).sort(), [
    ["absolute passes", absolute, "passed"],
    ["first fails", listed, "failed"],
    ["first passes", listed, "passed"],
  ], run.output);
  for (const name of ["first", "second"]) {
    assert.deepEqual(lines(path.join(root, `${name}.log`)), ["absolute passes: passed", "first fails: failed", "first passes: passed"], `${name} reporter:\n${run.output}`);
  }
});

function onePageRun(prefix: string, body: string): { root: string; files: string[]; output: string } {
  const root = fixture(prefix);
  write(root, "src/page.browser.test.ts", testSource(body));
  return { root, files: ["src/page.browser.test.ts"], output: path.join(root, "output") };
}

test("5.5 · a relative output folder and results file are taken against the root the command is given", async () => {
  const run = onePageRun("runner-relative-", `
import { writeFileSync } from "node:fs";
test("says where", () => writeFileSync("output.log", test.info().project.outputDir));`);
  const ran = await runnerCommand({ ...run, output: "kept/traces", results: "run.xml" });
  assert.equal(ran.status, 0, ran.output);
  assert.equal(readFileSync(path.join(run.root, "output.log"), "utf8"), path.join(run.root, "kept", "traces"));
  assert.ok(filesUnder(run.root).includes("run.xml"), `${filesUnder(run.root).join(", ")}\n${ran.output}`);
  assert.deepEqual(testcases(parseXml(readFileSync(path.join(run.root, "run.xml"), "utf8"))).map(({ name, status }) => [name, status]), [["says where", "passed"]]);
});

test("5.5 · the command runs installed Chrome when the environment names no browser", async t => {
  const asked = "channel.log";
  const ranBrands = "brands.log";
  const address = "https://fixture.invalid/";
  const served = { contentType: "text/html", body: "<p>here</p>" };
  const readBrands = "navigator.userAgentData.brands.map(each => each.brand)";
  const run = onePageRun("runner-chrome-", `
import { writeFileSync } from "node:fs";
test("opens a page", async ({ page, channel }) => {
  await page.route(${JSON.stringify(address)}, route => route.fulfill(${JSON.stringify(served)}));
  await page.goto(${JSON.stringify(address)});
  writeFileSync(${JSON.stringify(ranBrands)}, JSON.stringify(await page.evaluate(${JSON.stringify(readBrands)})));
  writeFileSync(${JSON.stringify(asked)}, String(channel));
});`);
  const noBundled = path.join(run.root, "no-bundled-browsers");
  mkdirSync(noBundled);
  const ran = await runnerCommand(run, { PLAYWRIGHT_BROWSERS_PATH: noBundled });
  assert.equal(ran.status, 0, ran.output);
  assert.equal(readFileSync(path.join(run.root, asked), "utf8"), "chrome", ran.output);
  const installed = await chromium.launch({ channel: "chrome", args: ["--no-sandbox"] });
  t.after(() => installed.close());
  const page = await installed.newPage();
  await page.route(address, route => route.fulfill(served));
  await page.goto(address);
  assert.deepEqual(JSON.parse(readFileSync(path.join(run.root, ranBrands), "utf8")), await page.evaluate(readBrands), ran.output);
});

test("5.5 · the command leaves a channel the environment names in place of installed Chrome", async () => {
  const run = onePageRun("runner-command-channel-", `test("opens a page", async ({ page }) => { await page.setContent("<p>here</p>"); });`);
  const ran = await runnerCommand(run, { ...NO_BROWSER_NAMED, CAPTURE_CHANNEL: "storytree-no-such-channel" });
  assert.equal(ran.status, 1, ran.output);
  assert.ok(ran.output.includes('Unsupported chromium channel "storytree-no-such-channel"'), ran.output);
});

const titled = once(async () => {
  const root = fixture("runner-titles-");
  write(root, "src/words.browser.test.ts", testSource(`
import { appendFileSync } from "node:fs";
const ran = name => appendFileSync(process.env.RAN_LOG, name + "\\n");
test("9.1 · good", () => ran("9.1 · good"));
test("9.10 · other", () => ran("9.10 · other"));
test.describe("grouped", () => { test("9.3 · inside", () => ran("9.3 · inside")); });`));
  let count = 0;
  return async (titles: string[]) => {
    const log = path.join(root, `ran-${count += 1}.log`);
    const results = path.join(root, `results-${count}.xml`);
    const run = await runnerCommand({ root, files: ["src/words.browser.test.ts"], output: path.join(root, "output"), results, titles }, { RAN_LOG: log });
    return { ...run, ran: lines(log), results };
  };
});

async function picks(patterns: string[], names: string[]): Promise<void> {
  const run = await (await titled())(patterns);
  assert.deepEqual(run.ran, names, `${patterns.join(" and ")}:\n${run.output}`);
  assert.equal(run.status, 0, run.output);
}

test("5.6 · a title pattern anchored to the title's start and end picks the one test with that title, in a describe block or out of one", async () => {
  await picks(["^(?:9\\.1 · good)$"], ["9.1 · good"]);
  await picks(["^9\\.3 · inside$"], ["9.3 · inside"]);
});

test("5.6 · each of several title patterns picks its own tests, anchored ones included, and one with no anchor picks every title holding it", async () => {
  await picks(["^9\\.1 · good$", "^9\\.3 · inside$"], ["9.1 · good", "9.3 · inside"]);
  await picks(["9\\.1"], ["9.1 · good", "9.10 · other"]);
});

test("5.6 · a ^ that negates a character class in a title pattern is left as it is", async () => {
  await picks(["^9\\.[^1]"], ["9.3 · inside"]);
});

test("5.6 · a title pattern that matches no test passes with nothing run and no result", async () => {
  const run = await (await titled())(["^(?:no such title)$"]);
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(run.ran, []);
  assert.deepEqual(testcases(parseXml(readFileSync(run.results, "utf8"))), []);
});

const TITLES = `
const ran = name => () => appendFileSync(process.env.RAN_LOG, name + "\\n");
test("saved", ran("saved"));
test("5.2 it is saved", ran("5.2 it is saved"));
test("saved twice", ran("saved twice"));
test("pings @home", ran("pings @home"));
test(" padded ", ran("padded"));
describe("grouped", () => { test("saved", ran("grouped > saved")); test("kept", ran("grouped > kept")); });
describe("outer", () => { describe("inner", () => { test("deep", ran("outer > inner > deep")); }); });`;

const sameTitles = once(async () => {
  const root = fixture("runner-exact-");
  write(root, "src/words.browser.test.ts", testSource(`import { appendFileSync } from "node:fs";\nconst describe = (name, body) => test.describe(name, body);${TITLES}`));
  write(root, "words.test.mjs", `import { appendFileSync } from "node:fs";\nimport { describe, test } from "node:test";${TITLES}\n`);
  let count = 0;
  const node = (patterns: string[]) => {
    const log = path.join(root, `node-${count += 1}.log`);
    const env: NodeJS.ProcessEnv = { ...process.env, RAN_LOG: log };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ["--test", ...patterns.map(pattern => `--test-name-pattern=${pattern}`), "words.test.mjs"], { cwd: root, env, encoding: "utf8", timeout: scaled(60_000) });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    return lines(log);
  };
  const runner = async (titles: string[]) => {
    const log = path.join(root, `runner-${count += 1}.log`);
    const results = path.join(root, `results-${count}.xml`);
    const run = await runnerCommand({ root, files: ["src/words.browser.test.ts"], output: path.join(root, "output"), results, titles }, { RAN_LOG: log });
    assert.equal(run.status, 0, run.output);
    return { ran: lines(log), output: run.output, results: () => testcases(parseXml(readFileSync(results, "utf8"))) };
  };
  return { node, runner };
});

async function picksAsNode(cases: [string[], string[]][]): Promise<void> {
  const { node, runner } = await sameTitles();
  for (const [patterns, picked] of cases) {
    const said = patterns.join(" and ");
    assert.deepEqual(node(patterns), picked, `what node picks with ${said}`);
    const { ran, output } = await runner(patterns);
    assert.deepEqual(ran, picked, `${said}:\n${output}`);
  }
}

test("5.6 · a title pattern anchored to a title picks each test whose own title it is, in a suite or out, never one that only ends with those words after a space, and reports no other", async () => {
  await picksAsNode([
    [["^saved$"], ["grouped > saved", "saved"]],
    [["^saved"], ["grouped > saved", "saved", "saved twice"]],
    [["^ saved"], []],
    [["^pings @home$"], ["pings @home"]],
  ]);
  const { runner } = await sameTitles();
  const { results, output } = await runner(["^saved$"]);
  assert.deepEqual(results().map(({ name, suites, status }) => [...suites, name, status].join(" > ")).sort(), ["grouped > saved > passed", "saved > passed"], output);
});

test("5.6 · a title pattern picks by a test's full name with its suites, and by a suite's own or full name every test in it, but not by the tail of a full name", async () => {
  await picksAsNode([
    [["^grouped saved$"], ["grouped > saved"]],
    [["^grouped$"], ["grouped > kept", "grouped > saved"]],
    [["^inner$"], ["outer > inner > deep"]],
    [["^outer inner$"], ["outer > inner > deep"]],
    [["^outer inner deep$"], ["outer > inner > deep"]],
    [["^inner deep$"], []],
    [["^inner$", "^saved twice$"], ["outer > inner > deep", "saved twice"]],
  ]);
});

test("5.6 · a title pattern never picks a test by its file's path", async () => {
  await picksAsNode([
    [["words\\.browser"], []],
    [["^src"], []],
  ]);
});

test("5.6 · a title pattern written /source/flags picks as the expression it spells, with its flags, and one with text before the first slash or after the flags is taken as written", async () => {
  await picksAsNode([
    [["/^SAVED$/i"], ["grouped > saved", "saved"]],
    [["/^saved twice$/"], ["saved twice"]],
    [["x/saved/"], []],
    [["/saved/ twice"], []],
  ]);
});

test("5.6 · a title written with spaces around it is picked by a pattern anchored to the words between them, as node picks it", async () => {
  await picksAsNode([[["^padded$"], ["padded"]]]);
});

const shut = { skip: (process.platform === "win32" && "platform:win32: a folder's mode does not stop its reading") || (process.getuid?.() === 0 && "host:root: a folder's mode does not stop root") };

test("5.5 · an empty list of title patterns runs every test of the files given, and of no other file whose path only begins with one of theirs", async () => {
  const root = fixture("runner-unfiltered-");
  const log = path.join(root, "ran.log");
  const source = (title: string) => testSource(`import { appendFileSync } from "node:fs";\ntest(${JSON.stringify(title)}, () => appendFileSync(process.env.RAN_LOG, ${JSON.stringify(`${title}\n`)}));`);
  write(root, "src/page.browser.test.ts", source("listed"));
  write(root, "src/page.browser.test.tsx", source("a longer name's"));
  const run = await runnerCommand({ root, files: ["src/page.browser.test.ts"], output: path.join(root, "output"), titles: [] }, { RAN_LOG: log });
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(lines(log), ["listed"], run.output);
});

test("5.5 · the command's search of the root goes into no git-ignored folder", shut, async () => {
  const run = onePageRun("runner-ignored-", `test("runs", () => {});`);
  write(run.root, ".gitignore", "kept-out/\n");
  write(run.root, "kept-out/file.txt", "");
  chmodSync(path.join(run.root, "kept-out"), 0o000);
  try {
    const ran = await runnerCommand(run);
    assert.equal(ran.status, 0, ran.output);
  } finally {
    chmodSync(path.join(run.root, "kept-out"), 0o755);
  }
});
