import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { get } from "node:http";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { chromium, errors, type Browser, type Page } from "playwright-core";

import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { openActivityLog } from "@storytree/session-management";
import { removeTemp } from "@storytree/test-waits";

import type { CaptureView } from "./runner.js";
import * as capture from "./index.js";
import { browserProcess, captureSeed, closeBrowser, fakeBridge, outputFolder, pageErrors, pageStorage, runCapture, settle, settledMap, withCapture } from "./index.js";
import { liveAnswers } from "./live.js";

setTimeout(() => process.exit(), 600_000).unref();

async function launchChrome(): Promise<Browser> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await chromium.launch({ channel: "chrome", headless: true, timeout: 60_000 });
    } catch (error) {
      if (attempt === 3 || !(error instanceof errors.TimeoutError)) throw error;
    }
  }
}

test("14.1 · capture settling awaits each requested frame after invalidating the globe", async t => {
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.evaluate(`(() => {
    globalThis.events = [];
    globalThis.__globe = { invalidate() { events.push("invalidate"); } };
    // A stand-in frame clock: Windows CI's headless Chrome can take seconds per real frame.
    globalThis.requestAnimationFrame = callback => setTimeout(() => {
      events.push("frame");
      callback(performance.now());
    }, 0);
  })()`);

  for (const frames of [3, undefined, 0]) {
    await page.evaluate("events.length = 0");
    await settle(page, frames);
    assert.deepEqual(await page.evaluate("events"),
      Array.from({ length: frames ?? 12 }, () => ["invalidate", "frame"]).flat(),
      "each redraw request is followed by a completed frame before settling returns");
  }

  await page.evaluate("delete globalThis.__globe; events.length = 0");
  await settle(page, 2);
  assert.deepEqual(await page.evaluate("events"), ["frame", "frame"],
    "a page without a globe hook still awaits its frames");
});

test("14.3 · a capture's stand-in bridge opens the page with the first-run guide already seen, unless the capture pictures the guide", async t => {
  const browser = await launchChrome();
  t.after(() => browser.close());
  const guideSeen = async (options?: { guide: "unseen" }) => {
    const page = await browser.newPage();
    await page.route("http://capture.test/**", route => route.fulfill({ contentType: "text/html", body: "<body>capture fixture</body>" }));
    await fakeBridge({}, options).install(page);
    await page.goto("http://capture.test/index.html");
    const seen = await page.evaluate(() => localStorage.getItem("storytree:setup:guide-seen:v1"));
    await page.close();
    return seen;
  };
  assert.equal(await guideSeen(), "yes", "the renderer's guideOffered reads exactly 'yes' as seen, so the page opens on the globe");
  assert.equal(await guideSeen({ guide: "unseen" }), null, "a capture of the guide itself opts back in to a first launch");
});

test("14.6 · a capture's stand-in bridge hides every teaching card the page shows, unless the capture pictures the cards", async t => {
  const browser = await launchChrome();
  t.after(() => browser.close());
  const cardsShown = async (options?: { teaching: "shown" }) => {
    const page = await browser.newPage();
    await page.route("http://capture.test/**", route => route.fulfill({ contentType: "text/html", body: `<body><div class="teaching-card">first</div><script>setTimeout(() => { const late = document.createElement("div"); late.className = "teaching-card"; late.textContent = "later"; document.body.append(late); document.body.dataset.state = "ready"; }, 50);</script></body>` }));
    await fakeBridge({}, options).install(page);
    await page.goto("http://capture.test/index.html");
    await page.waitForFunction(() => document.body.dataset.state === "ready");
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const shown = await page.locator(".teaching-card").evaluateAll(cards => cards.map(card => getComputedStyle(card).display !== "none"));
    await page.close();
    return shown;
  };
  assert.deepEqual(await cardsShown(), [false, false], "a card already in the page and one added later are both hidden, so none intercepts a capture's clicks");
  assert.deepEqual(await cardsShown({ teaching: "shown" }), [true, true], "a capture of the cards themselves opts back in to seeing them");
});

test("14.17 · a capture opens its seed's map with the layouts the seed kept already on the page, and waits for the map to say it has settled", async t => {
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("http://capture.test/**", route => route.fulfill({ contentType: "text/html", body: `<body><script>
    const mark = on => { document.querySelector("[data-layout]")?.remove(); const m = document.createElement("div"); m.dataset.layout = on ? "settled" : "laying-out"; document.body.append(m); };
    mark(false);
    let frame = 0;
    let now = 0;
    performance.now = () => now;
    const marks = { 3: true, 5: false, 20: true };
    requestAnimationFrame = callback => setTimeout(() => { frame++; now++; if (frame in marks) mark(marks[frame]); callback(now); }, 0);
    window.lastMarkAt = () => frame >= 20 ? frame : undefined;
  </script></body>` }));
  const layouts = { "storytree.territories.story_a": "kept-a", "storytree.roads.story_a": "roads-a" };
  await fakeBridge({}, { layouts }).install(page);
  await page.goto("http://capture.test/index.html");
  await page.evaluate(() => localStorage.setItem("storytree.territories.story_a", "searched-again"));
  await page.reload();
  assert.deepEqual(await pageStorage(page), { ...layouts, "storytree.territories.story_a": "searched-again", "storytree:setup:guide-seen:v1": "yes" },
    "the seed's layouts are on the page before its scripts run, and one the page kept since is not put back over");
  await settledMap(page, { frames: 12, timeoutMs: 30_000 });
  assert.equal(await page.evaluate("lastMarkAt()"), 31, "a settled mark that goes again within the frames held is not taken as settled: the wait ends 12 frames after the last mark came");
  await page.evaluate(`(() => {
    document.querySelector("[data-layout]")?.remove();
    const m = document.createElement("div");
    m.dataset.layout = "laying-out";
    m.dataset.layoutIslands = JSON.stringify([{ story: "story_b", state: "searching" }, { story: "story_c", state: "queued" }]);
    m.textContent = "laying out 2 of 6 islands";
    document.body.append(m);
    window.storytreeGlobe = { islands: () => [{ story: "story_b", title: "Beta story" }, { story: "story_c", title: "Gamma story" }] };
  })()`);
  await assert.rejects(settledMap(page, { timeoutMs: 20 }), (error: Error) => {
    assert.match(error.message, /Beta story \(story_b\).*searching/, "the active island's title, id and state");
    assert.match(error.message, /Gamma story \(story_c\).*queued/, "the queued island's title, id and state");
    assert.match(error.message, /laying out 2 of 6 islands/, "the aggregate progress remains beside them");
    return true;
  });
  await page.evaluate(() => document.querySelector("[data-layout]")!.remove());
  await assert.rejects(settledMap(page, { timeoutMs: 20 }), /the map did not say it had settled within 20 ms/);
  for (const name of ["code-rows", "forest"] as const) {
    const { seed, layouts } = captureSeed(name);
    const stories = seed.tree.stories.map(story => story.id).sort();
    const kept = (shelf: string) => Object.keys(layouts).filter(key => key.startsWith(shelf)).map(key => key.slice(shelf.length)).sort();
    assert.deepEqual(kept("storytree.roads."), stories, `the shared ${name} seed keeps roads for every island it draws`);
    const arrangeable = seed.tree.stories.filter(story => story.capabilities.length > 1).map(story => story.id).sort();
    assert.deepEqual(kept("storytree.territories."), arrangeable, `and an arrangement for each island with more than one capability, and for no other`);
  }
});

test("14.20 · a capture's settling, while the map says it is laying out its islands, waits until the map says it has settled", async t => {
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("http://capture.test/**", route => route.fulfill({ contentType: "text/html", body: `<body><script>
    const mark = on => { document.querySelector("[data-layout]")?.remove(); const m = document.createElement("div"); m.dataset.layout = on ? "settled" : "laying-out"; document.body.append(m); };
    mark(false);
    window.frame = 0;
    requestAnimationFrame = callback => setTimeout(() => { frame++; if (frame === 30) mark(true); callback(performance.now()); }, 0);
  </script></body>` }));
  await page.goto("http://capture.test/index.html");
  await settle(page, 4);
  assert.equal(await page.evaluate("frame"), 33, "settling outlasts its own frames while the map lays out, until the settled mark has held 4 frames");
  await page.evaluate(() => document.querySelector("[data-layout]")!.remove());
  await settle(page, 4);
  assert.equal(await page.evaluate("frame"), 37, "a page with no layout mark settles over its frames alone");
});

test("14.21 · a capture's stand-in bridge opens the page with the kept layouts of the shared seed the capture read, unless the capture hands it its own", async t => {
  const browser = await launchChrome();
  t.after(() => browser.close());
  const kept = async (options?: { layouts: Record<string, string> }) => {
    const page = await browser.newPage();
    await page.route("http://capture.test/**", route => route.fulfill({ contentType: "text/html", body: "<body>capture fixture</body>" }));
    await fakeBridge({}, options).install(page);
    await page.goto("http://capture.test/index.html");
    const storage = await pageStorage(page);
    await page.close();
    return storage;
  };
  const guide = { "storytree:setup:guide-seen:v1": "yes" };
  for (const name of ["forest", "code-rows"] as const) {
    const { layouts } = captureSeed(name);
    assert.deepEqual(await kept(), { ...layouts, ...guide }, `a capture that read the ${name} seed and names no layouts opens with that seed's islands laid out`);
  }
  assert.deepEqual(await kept({ layouts: {} }), guide, "one handed its own layouts opens with those alone");
});

function readPage(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    let failure: Error | undefined;
    const request = get(url, { agent: false }, response => {
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("error", error => { failure = error; });
    });
    request.on("error", error => { failure = error; });
    request.on("close", () => { if (failure) reject(failure); else resolve(body); });
  });
}

test("14.19 · a capture named by its prefix or label keeps the other side-by-side run's scratch pictures", async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-named-"));
  const scratch = outputFolder(folder);
  t.after(async () => { await removeTemp(folder); await removeTemp(scratch); });
  t.mock.method(console, "error", () => {});
  mkdirSync(scratch, { recursive: true });
  for (const file of ["before-tunnel-1.png", "after-tunnel-1.png"]) writeFileSync(path.join(scratch, file), "earlier");
  const browser = Object.assign(new EventEmitter(), { isConnected: () => true, async close() {} }) as unknown as Browser;
  t.mock.method(chromium, "launch", async () => browser);
  assert.equal(await withCapture({ folder, name: "before" }, async ({ out }) => out), scratch);
  assert.deepEqual(readdirSync(scratch), ["after-tunnel-1.png"]);
});

test("a seed-and-views capture uses workspace Playwright and quiet bridge reads, and closes its server and browser", async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-runner-"));
  t.after(async () => { await removeTemp(folder); await removeTemp(outputFolder(folder)); });
  writeFileSync(path.join(folder, "index.html"), "<body>capture fixture</body>");
  let call!: (method: string, args: unknown[]) => Promise<unknown>;
  let origin = "", closed = 0;
  const page = {
    on() { return page; },
    async exposeFunction(_name: string, fn: typeof call) { call = fn; },
    async addInitScript() {},
    async goto(url: string) {
      origin = new URL(url).origin;
      assert.equal(await readPage(url), "<body>capture fixture</body>");
      assert.deepEqual(await call("listProjects", []), ["sample"]);
      assert.deepEqual(await call("readSignIn", []), { available: false, on: false });
    },
    async waitForFunction() {},
    async evaluate() {},
    async close() {},
  } as unknown as Page;
  const browser = Object.assign(new EventEmitter(), { isConnected: () => true, async newPage() { return page; }, async close() { closed++; } }) as unknown as Browser;
  const launch = t.mock.method(chromium, "launch", async () => browser);
  const seed = { projects: ["sample"], tree: { stories: [], arcs: [] }, changes: { changes: [], cursor: 0 }, lines: { lines: [], cursor: 0 }, covers: {} };
  await runCapture({ folder, dist: folder, seed, views: [{ name: "quiet", picture: false,
    measure: async ({ bridge }) => bridge.call("agentConnections", []),
    expect: value => assert.deepEqual(value, []),
  }] });
  assert.equal(launch.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(readFileSync(path.join(outputFolder(folder), "quiet.json"), "utf8")), []);
  assert.equal(closed, 1);
  await assert.rejects(readPage(origin));

  await assert.rejects(runCapture({ folder, dist: folder, seed, views: [{ name: "broken", picture: false,
    prepare: () => { throw new Error("view failed"); },
  }] }), /view failed/);
  assert.equal(closed, 2, "a failed view also closes the browser");
  await assert.rejects(readPage(origin), "a failed view also closes the server");
});

test("14.16 · a capture whose page never reaches ready fails naming the errors the page logged meanwhile", async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-not-ready-"));
  t.after(async () => { await removeTemp(folder); await removeTemp(outputFolder(folder)); });
  writeFileSync(path.join(folder, "index.html"), "<body>never ready</body>");
  const handlers: Record<string, (event: unknown) => void> = {};
  const page = {
    on(event: string, handler: (event: unknown) => void) { handlers[event] = handler; return page; },
    async exposeFunction() {},
    async addInitScript() {},
    async goto() {
      handlers.pageerror!(new Error("the forest of storytree could not be read"));
      handlers.console!({ type: () => "error", text: () => "a projectTree read failed" });
    },
    async waitForFunction() { throw new Error("page.waitForFunction: Timeout 60000ms exceeded."); },
    async close() {},
  } as unknown as Page;
  const browser = Object.assign(new EventEmitter(), { isConnected: () => true, async newPage() { return page; }, async close() {} }) as unknown as Browser;
  t.mock.method(chromium, "launch", async () => browser);
  const seed = { projects: ["sample"], tree: { stories: [], arcs: [] }, changes: { changes: [], cursor: 0 }, lines: { lines: [], cursor: 0 }, covers: {} };

  await assert.rejects(runCapture({ folder, dist: folder, seed, views: [] }), (error: Error) => {
    assert.match(error.message, /Timeout 60000ms exceeded/, "the timeout itself is still named");
    assert.match(error.message, /the forest of storytree could not be read/, "the page's script error is named");
    assert.match(error.message, /a projectTree read failed/, "the page's console error is named");
    return true;
  });
});

const NO_BUFFER_SPACE = "Failed to load resource: net::ERR_NO_BUFFER_SPACE";

async function captureLogging(t: TestContext, log: (handlers: Record<string, (event: unknown) => void>) => void, view: Partial<CaptureView> = {}): Promise<unknown[]> {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-logging-"));
  writeFileSync(path.join(folder, "index.html"), "<body>logging</body>");
  const handlers: Record<string, (event: unknown) => void> = {};
  const page = {
    on(event: string, handler: (event: unknown) => void) {
      const earlier = handlers[event];
      handlers[event] = earlier === undefined ? handler : (message: unknown) => { earlier(message); handler(message); };
      return page;
    },
    async exposeFunction() {},
    async addInitScript() {},
    async goto() { log(handlers); },
    async waitForFunction() {},
    async evaluate() {},
    async close() {},
  } as unknown as Page;
  const browser = Object.assign(new EventEmitter(), { isConnected: () => true, async newPage() { return page; }, async close() {} }) as unknown as Browser;
  const launch = t.mock.method(chromium, "launch", async () => browser);
  const seed = { projects: ["sample"], tree: { stories: [], arcs: [] }, changes: { changes: [], cursor: 0 }, lines: { lines: [], cursor: 0 }, covers: {} };
  try {
    return await runCapture({ folder, dist: folder, seed, views: [{ name: "quiet", picture: false, ...view }] });
  } finally {
    launch.mock.restore();
    await removeTemp(folder);
    await removeTemp(outputFolder(folder));
  }
}

const consoleLine = (type: string, text: string) => ({ type: () => type, text: () => text });

test("14.25 · a capture ignores the page's net::ERR_NO_BUFFER_SPACE console line, and still fails on any other console error or script error", async t => {
  assert.deepEqual(await captureLogging(t, handlers => handlers.console!(consoleLine("error", NO_BUFFER_SPACE))), [undefined],
    "the exact resource-exhaustion line does not fail the capture");

  await captureLogging(t, handlers => {
    handlers.console!(consoleLine("warning", "a deprecated call"));
    handlers.console!(consoleLine("error", NO_BUFFER_SPACE));
    handlers.console!(consoleLine("log", "a plain log"));
  }, { expect: (_, { warnings, errors }) => {
    assert.deepEqual(warnings, ["a deprecated call"], "a view's context holds the page's console warnings");
    assert.deepEqual(errors, [], "and none of its errors");
  } });

  await assert.rejects(captureLogging(t, handlers => handlers.console!(consoleLine("error", "Failed to load resource: net::ERR_CONNECTION_REFUSED"))),
    /the captured page has no script or console errors/, "another failed-resource line still fails it");
  await assert.rejects(captureLogging(t, handlers => handlers.console!(consoleLine("error", `${NO_BUFFER_SPACE} (extra)`))),
    /the captured page has no script or console errors/, "only that exact line is ignored");
  await assert.rejects(captureLogging(t, handlers => handlers.pageerror!(new Error(NO_BUFFER_SPACE))),
    /the captured page has no script or console errors/, "a script error carrying the same words still fails it");
  await assert.rejects(captureLogging(t, handlers => {
    handlers.console!(consoleLine("error", NO_BUFFER_SPACE));
    handlers.console!(consoleLine("error", "a projectTree read failed"));
  }), /a projectTree read failed/, "an ignored line does not hide the error beside it");
});

test("14.25 · a script's own page collects its script errors and console errors, except the net::ERR_NO_BUFFER_SPACE line, and no warning", () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const page = { on(event: string, handler: (event: unknown) => void) { handlers[event] = handler; return page; } } as unknown as Page;
  const errors = pageErrors(page);
  assert.deepEqual(errors, [], "nothing is collected before the page logs");

  handlers.console!(consoleLine("error", NO_BUFFER_SPACE));
  handlers.console!(consoleLine("warning", "a deprecated call"));
  handlers.console!(consoleLine("log", "a plain log"));
  assert.deepEqual(errors, [], "the ignored line, a warning and a log are not collected");

  handlers.console!(consoleLine("error", "a projectTree read failed"));
  handlers.console!(consoleLine("error", "Failed to load resource: net::ERR_CONNECTION_REFUSED"));
  handlers.pageerror!(new Error("the forest of storytree could not be read"));
  assert.deepEqual(errors, [
    "a projectTree read failed",
    "Failed to load resource: net::ERR_CONNECTION_REFUSED",
    "Error: the forest of storytree could not be read",
  ], "other console errors and script errors are collected in order, in the array handed back");
});

test("14.12 · a capture on a live library answers the page with the app's own reads, its first activity read bounded to the newest lines and its changes folded and thinned by the page's filter", async t => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined || url === "") throw new Error("STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres.");
  const project = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  const log = await openActivityLog(url);
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-live-"));
  t.after(async () => {
    await log.close();
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
    await removeTemp(folder);
    await removeTemp(outputFolder(folder));
  });
  writeFileSync(path.join(folder, "index.html"), "<body>capture fixture</body>");
  const library = await storytree.openProject(project);
  const story = await library.addStory({ title: "Visitor can sign up", text: "Prose no surface reads" });
  await library.editStory(story.id, { title: "Visitor can join" });
  await library.addStory({ title: "Visitor can sign in" });
  await library.editStory(story.id, { title: "Visitor can join today" });
  for (let n = 0; n < 8; n++) await log.append(project, { session: `S${n}`, source: "hook", kind: "session-started" });

  let call!: (method: string, args: unknown[]) => Promise<unknown>;
  const read: Record<string, unknown> = {};
  const page = {
    on() { return page; },
    async exposeFunction(_name: string, fn: typeof call) { call = fn; },
    async addInitScript() {},
    async goto() {
      read.selection = await call("projectSelection", []);
      read.chosen = await call("chooseProject", [project]);
      const first = await call("linesSince", [project, 0]) as { lines: { session: string }[]; cursor: number };
      read.first = first.lines.map(line => line.session);
      await log.append(project, { session: "S8", source: "hook", kind: "session-started" });
      read.next = (await call("linesSince", [project, first.cursor]) as { lines: { session: string }[] }).lines.map(line => line.session);
      read.changes = (await call("changesSince", [project, 0]) as { changes: { recordId: string; action: string; record: { fields: { title?: string } } }[] }).changes
        .map(change => [change.action, change.record.fields.title]);
      read.thinned = (await call("changesSince", [project, 0, { fields: ["title"], healthColumns: ["reported"] }]) as { changes: { record: { fields: Record<string, unknown> } }[] }).changes
        .map(change => change.record.fields);
      read.tree = (await call("projectTree", [project]) as { stories: { title: string }[] }).stories.map(each => each.title);
    },
    async waitForFunction() {},
    async evaluate() {},
    async close() {},
  } as unknown as Page;
  const browser = Object.assign(new EventEmitter(), { isConnected: () => true, async newPage() { return page; }, async close() {} }) as unknown as Browser;
  t.mock.method(chromium, "launch", async () => browser);

  const live = await liveAnswers({ storytree, project, lines: 3 });
  try {
    await runCapture({ folder, dist: folder, answers: live.answers, views: [] });
  } finally {
    await live.close();
  }

  assert.deepEqual((read.selection as { current: string }).current, project, "the page opens on the project the capture names");
  assert.deepEqual((read.chosen as { current: string }).current, project, "a project the page chooses is on show");
  assert.deepEqual(read.first, ["S5", "S6", "S7"], "the first activity read holds only the newest lines up to the bound");
  assert.deepEqual(read.next, ["S8"], "a later read follows on from the first's cursor");
  assert.deepEqual(read.changes, [["created", "Visitor can sign up"], ["created", "Visitor can sign in"], ["updated", "Visitor can join today"]],
    "each record's creation and only its latest later change, in the order they happened");
  assert.deepEqual(read.thinned, [{ title: "Visitor can sign up" }, { title: "Visitor can sign in" }, { title: "Visitor can join today" }],
    "a filter the page gives thins the changes as the app's own read does");
  assert.deepEqual((read.tree as string[]).toSorted(), ["Visitor can join today", "Visitor can sign in"], "the other reads are the app's own, on the live library");

  const projects = await storytree.listProjects();
  const unnamed = await liveAnswers({ storytree });
  t.after(() => unnamed.close());
  assert.equal((await unnamed.answers.projectSelection!()).current, projects[0], "a capture naming no project opens on the library's first");
  await assert.rejects(liveAnswers({ storytree, project: "t-absent" }), /no project called "t-absent"/, "a project the library lacks is refused, naming it");
});

test("14.4 · a capture whose browser disconnects but whose close never returns still ends, its server closed", { timeout: 10_000 }, async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-hung-close-"));
  t.after(async () => { await removeTemp(folder); await removeTemp(outputFolder(folder)); });
  writeFileSync(path.join(folder, "index.html"), "<body>hung close</body>");
  const events = new EventEmitter();
  const browser = Object.assign(events, {
    isConnected: () => true,
    close() { setImmediate(() => events.emit("disconnected")); return new Promise<void>(() => {}); },
  }) as unknown as Browser;
  t.mock.method(chromium, "launch", async () => browser);
  let origin = "";
  assert.equal(await withCapture({ folder, dist: folder, closeGraceMs: 0 }, async context => { origin = context.origin!; return "captured"; }), "captured");
  await assert.rejects(readPage(origin), "the capture's server is closed too");
});

test("14.5 · a real capture browser whose close hangs after disconnect is killed, so its pipes no longer hold the run open", async () => {
  const browser = await launchChrome();
  const child = browserProcess(browser);
  assert.ok(child?.pid, "the kit finds the process Playwright launched");
  const close = browser.close.bind(browser);
  browser.close = () => { void close().catch(() => {}); return new Promise<void>(() => {}); };
  assert.equal(await closeBrowser(browser, { afterDisconnectMs: 0 }), "killed");
  assert.ok(child.stdio.every(stream => stream == null || stream.destroyed), "the browser's pipes are let go");
});

const launchedChrome = chromium.launch.bind(chromium);

async function liveCapture(t: TestContext, page: string, run: (folder: string) => Promise<unknown>): Promise<void> {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-live-page-"));
  t.after(async () => { await removeTemp(folder); await removeTemp(outputFolder(folder)); });
  writeFileSync(path.join(folder, "index.html"), page);
  t.mock.method(chromium, "launch", () => launchedChrome({ channel: "chrome", headless: true, timeout: 60_000 }));
  await run(folder);
}

const READY_PAGE = `<body><script>
  window.openedWith = JSON.stringify(Object.fromEntries(Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)])));
  document.body.dataset.state = "ready";
</script></body>`;

test("14.26 · a capture handed a live library's layouts opens its page with them, unless it names its own, and hands keep the page's storage after each settling", async t => {
  const layouts = { "storytree.territories.story_a": "last-a", "storytree.roads.story_a": "roads-a" };
  const guide = { "storytree:setup:guide-seen:v1": "yes" };
  const opened = async (page: Page) => JSON.parse(await page.evaluate<string>("window.openedWith")) as Record<string, string>;
  await liveCapture(t, READY_PAGE, async folder => {
    const kept: Record<string, string>[] = [];
    const seen: unknown[] = [];
    const live = { layouts, keep: async (storage: Record<string, string>) => { kept.push(storage); } };
    const settledTo = (story: string) => ({
      name: story, picture: false,
      prepare: async ({ page }: { page: Page }) => { await page.evaluate(`localStorage.setItem("storytree.territories.${story}", "settled-${story}")`); },
      measure: async ({ page }: { page: Page }) => { seen.push({ opened: await opened(page), keeps: kept.length }); },
    });
    await runCapture({ folder, dist: folder, answers: {}, live, views: [settledTo("story_b"), settledTo("story_c")] } as Parameters<typeof runCapture>[0]);
    assert.deepEqual(seen, [
      { opened: { ...layouts, ...guide }, keeps: 1 },
      { opened: { ...layouts, ...guide }, keeps: 2 },
    ], "the page opened with the live layouts before its scripts ran, and keep had been handed storage once per settling by each view's measure");
    assert.deepEqual(kept, [
      { ...layouts, ...guide, "storytree.territories.story_b": "settled-story_b" },
      { ...layouts, ...guide, "storytree.territories.story_b": "settled-story_b", "storytree.territories.story_c": "settled-story_c" },
    ], "each keep was handed the page's whole storage as the settling left it, which the file's keep then filters");
  });

  await liveCapture(t, READY_PAGE, async folder => {
    const own = { "storytree.territories.mine": "mine" };
    const kept: Record<string, string>[] = [];
    let first: Record<string, string> = {};
    await runCapture({ folder, dist: folder, answers: {}, layouts: own, live: { layouts, keep: async (storage: Record<string, string>) => { kept.push(storage); } },
      views: [{ name: "own", picture: false, measure: async ({ page }) => { first = await opened(page); } }] } as Parameters<typeof runCapture>[0]);
    assert.deepEqual(first, { ...own, ...guide }, "a capture that names its own layouts opens with those alone");
    assert.equal(kept.length, 1, "and still keeps what its map settles to");
  });
});

const VIRTUAL_CLOCK_PAGE = (stepMs: number, settledAt: number | null) => `<body><script>
  const mark = on => { document.querySelector("[data-layout]")?.remove(); const m = document.createElement("div"); m.dataset.layout = on ? "settled" : "laying-out";
    if (!on) { m.dataset.layoutIslands = JSON.stringify([{ story: "story_b", state: "searching" }, { story: "story_c", state: "queued" }]); m.textContent = "laying out 2 of 35 islands"; }
    document.body.append(m); };
  window.storytreeGlobe = { islands: () => [{ story: "story_b", title: "Beta story" }, { story: "story_c", title: "Gamma story" }] };
  document.body.dataset.state = "ready";
  mark(false);
  let frame = 0, now = 0;
  performance.now = () => now;
  requestAnimationFrame = callback => setTimeout(() => { frame++; now += ${stepMs}; if (frame === ${settledAt ?? -1}) mark(true); callback(now); }, 0);
</script></body>`;

test("14.26 · a live capture's settling waits for a map that settles after three minutes, up to an hour, and a timeout still names every unsettled island and its state", async t => {
  const view = { name: "forest", picture: false } as const;
  const live = { layouts: {}, keep: async () => {} };
  const run = (folder: string, withLive: boolean) => runCapture({ folder, dist: folder, answers: {}, ...(withLive ? { live } : {}), views: [view] } as Parameters<typeof runCapture>[0]);

  await liveCapture(t, VIRTUAL_CLOCK_PAGE(10_000, 40), async folder => {
    await assert.rejects(run(folder, false), /did not say it had settled within 180000 ms/, "a seeded capture keeps its three-minute bound against a map that settles after seven");
    await run(folder, true);
  });

  await liveCapture(t, VIRTUAL_CLOCK_PAGE(60_000, null), async folder => {
    await assert.rejects(run(folder, true), (error: Error) => {
      assert.match(error.message, /did not say it had settled within 3600000 ms/, "a live capture's bound is an hour");
      assert.match(error.message, /Beta story \(story_b\).*searching/, "the searching island is named with its state");
      assert.match(error.message, /Gamma story \(story_c\).*queued/, "the queued island is named with its state");
      assert.match(error.message, /laying out 2 of 35 islands/, "beside the aggregate progress");
      return true;
    });
  });
});

test("14.27 · a settle wait prints how many islands have settled and each unsettled island once per interval of page time, and prints nothing when the map settles first", async t => {
  const browser = await launchChrome();
  t.after(() => browser.close());
  const lines: string[] = [];
  const opened = async (settledAt: number) => {
    const page = await browser.newPage();
    await page.setContent(VIRTUAL_CLOCK_PAGE(10, settledAt));
    return page;
  };

  let page = await opened(35);
  await settledMap(page, { frames: 2, progressMs: 100, progress: line => { lines.push(line); } });
  assert.equal(lines.length, 3, "a map settling at 350 ms of page time is reported at 100, 200 and 300 ms, and not again once it settled");
  for (const line of lines) {
    assert.match(line, /33 of 35 islands settled/, "the count of settled islands of the total");
    assert.match(line, /Beta story \(story_b\): searching/, "the searching island's title, id and state");
    assert.match(line, /Gamma story \(story_c\): queued/, "the queued island's title, id and state");
  }

  lines.length = 0;
  page = await opened(5);
  await settledMap(page, { frames: 2, progressMs: 100, progress: line => { lines.push(line); } });
  assert.deepEqual(lines, [], "a map settling at 50 ms, before the first interval, prints nothing");

  const written: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => { written.push(String(chunk)); return true; });
  page = await opened(35);
  await settledMap(page, { frames: 2, progressMs: 100 });
  t.mock.restoreAll();
  assert.equal(written.filter(chunk => /33 of 35 islands settled/.test(chunk)).length, 3, "with no callback given, each line goes to the error stream");
});

const territory = (story: string): string => `storytree.territories.${story}`;
const roads = (story: string): string => `storytree.roads.${story}`;

async function refreshingLayouts(t: TestContext, kept: Record<string, string>, settle: (page: Page) => Promise<void>): Promise<{ result: PromiseSettledResult<number>; file: string }> {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "storytree-capture-layouts-")), "layouts.json.gz");
  t.after(() => removeTemp(path.dirname(file)));
  writeFileSync(file, gzipSync(JSON.stringify(kept)));
  let result: PromiseSettledResult<number> | undefined;
  await liveCapture(t, READY_PAGE, async folder => {
    result = (await Promise.allSettled([capture.refreshSeedLayouts("code-rows", { dist: folder, folder, file, settle })]))[0];
  });
  return { result: result!, file };
}

const keptFile = (file: string): Record<string, string> => JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as Record<string, string>;

test("14.32 · a seed's layout refresh opens its page with the layouts its file keeps and, once the settle resolves, writes the seed's layout entries to that file with territories checked and returns their count", async t => {
  const [first, second] = captureSeed("code-rows").seed.tree.stories.map(story => story.id) as [string, string];
  const kept = { [territory(first)]: JSON.stringify({ cells: 1 }), [roads(first)]: "roads-first" };
  let opened: Record<string, string> = {};
  const { result, file } = await refreshingLayouts(t, kept, async page => {
    opened = await pageStorage(page);
    await page.evaluate(`localStorage.setItem(${JSON.stringify(roads(second))}, "roads-second")`);
  });
  assert.equal(result.status, "fulfilled", result.status === "rejected" ? String(result.reason) : "");
  assert.deepEqual({ [territory(first)]: opened[territory(first)], [roads(first)]: opened[roads(first)] }, kept, "the page opened with the file's kept layouts");
  assert.deepEqual(keptFile(file), { [territory(first)]: JSON.stringify({ cells: 1, checked: true }), [roads(first)]: "roads-first", [roads(second)]: "roads-second" });
  assert.equal(result.value, 3, "it returns the entries it wrote");
});

test("14.32 · a settle that throws after some islands settled still writes their layouts to the file, kept ones included, and the refresh rejects with the settle's error", async t => {
  const [first, second] = captureSeed("code-rows").seed.tree.stories.map(story => story.id) as [string, string];
  const kept = { [territory(first)]: JSON.stringify({ cells: 1, checked: true }) };
  const { result, file } = await refreshingLayouts(t, kept, async page => {
    await page.evaluate(`localStorage.setItem(${JSON.stringify(territory(second))}, ${JSON.stringify(JSON.stringify({ cells: 2 }))}); localStorage.setItem(${JSON.stringify(roads(second))}, "roads-second")`);
    throw new Error("the map did not settle in time");
  });
  assert.equal(result.status, "rejected");
  assert.equal((result as PromiseRejectedResult).reason.message, "the map did not settle in time");
  assert.deepEqual(keptFile(file), {
    [territory(first)]: JSON.stringify({ cells: 1, checked: true }),
    [territory(second)]: JSON.stringify({ cells: 2, checked: true }),
    [roads(second)]: "roads-second",
  });
});

test("14.32 · a layout refresh writes no entry for a story the seed lacks, and none for a key that is not a territory or roads layout", async t => {
  const [first] = captureSeed("code-rows").seed.tree.stories.map(story => story.id) as [string];
  const { result, file } = await refreshingLayouts(t, {}, async page => {
    await page.evaluate(`localStorage.setItem(${JSON.stringify(territory(first))}, ${JSON.stringify(JSON.stringify({ cells: 1 }))}); localStorage.setItem("storytree.territories.story_not_in_seed", "{}"); localStorage.setItem("storytree.roads.story_not_in_seed", "x"); localStorage.setItem("storytree.other.${first}", "x"); localStorage.setItem("storytree.territories", "x")`);
  });
  assert.equal(result.status, "fulfilled", result.status === "rejected" ? String(result.reason) : "");
  assert.deepEqual(keptFile(file), { [territory(first)]: JSON.stringify({ cells: 1, checked: true }) });
  assert.equal(result.value, 1);
});

test("14.32 · a layout refresh whose capture fails before its settle runs rejects with that failure and leaves the kept file byte for byte as it was", async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-capture-layouts-not-ready-"));
  t.after(async () => { await removeTemp(folder); await removeTemp(outputFolder(folder)); });
  writeFileSync(path.join(folder, "index.html"), "<body>never ready</body>");
  const file = path.join(folder, "layouts.json.gz");
  const [first] = captureSeed("code-rows").seed.tree.stories.map(story => story.id) as [string];
  writeFileSync(file, gzipSync(JSON.stringify({ [territory(first)]: JSON.stringify({ cells: 1, checked: true }), [roads(first)]: "roads-first" })));
  const before = readFileSync(file);
  const page = {
    on() { return page; },
    async exposeFunction() {},
    async addInitScript() {},
    async goto() {},
    async waitForFunction() { throw new Error("page.waitForFunction: Timeout 60000ms exceeded."); },
    async close() {},
  } as unknown as Page;
  const browser = Object.assign(new EventEmitter(), { isConnected: () => true, async newPage() { return page; }, async close() {} }) as unknown as Browser;
  t.mock.method(chromium, "launch", async () => browser);
  let settled = false;

  await assert.rejects(capture.refreshSeedLayouts("code-rows", { dist: folder, folder, file, settle: async () => { settled = true; } }), /Timeout 60000ms exceeded/);
  assert.equal(settled, false, "the capture failed before its settle ran");
  assert.ok(readFileSync(file).equals(before), "the kept layouts file was not rewritten");
});
