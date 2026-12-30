import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { browserTests } from "./index.js";
import { config, filesUnder, fixtureFolder, once, playwrightTest, testFile, write } from "../testing/playwright-run.js";

const made: string[] = [];
after(async () => { for (const folder of made) await removeTemp(folder); });

function fixture(prefix: string): string {
  const folder = fixtureFolder(prefix);
  made.push(folder);
  return folder;
}

const posix = { skip: process.platform === "win32" && "platform:posix: the stand-in browser is a shell script" };
const NO_BROWSER_NAMED = { CAPTURE_CHROMIUM: undefined, PLANET_CHROMIUM: undefined, CAPTURE_CHANNEL: undefined };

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
