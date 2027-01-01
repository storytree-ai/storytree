import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { GRADUATED_CHECKS, graduatedChecks } from "./graduated.js";
import * as graduated from "./graduated.js";
import { COPIED_TO, copiedCheckout, LOST_COPY, MOVED_LIST, NAMES_LOST_COPY, put } from "../testing/copied-checkout.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

function write(root: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
}

function checkout(t: TestContext, base: Record<string, string>, withMain = true): string {
  const at = mkdtempSync(path.join(tmpdir(), "graduated-"));
  t.after(() => removeTemp(at));
  git(at, "init", "-q");
  write(at, base);
  git(at, "add", "-A");
  git(at, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
  if (withMain) git(at, "update-ref", "refs/remotes/origin/main", "HEAD");
  return at;
}

const OLD_TRIP = 'import assert from "node:assert/strict";\nconst LIMIT = 10;\nassert.equal(LIMIT, LIMIT);\n';

test("22.1 · each graduated check reports every place it trips in the files a branch changes, by name, file and line; tracked new files are checked, untracked and untouched files are not", (t: TestContext) => {
  const at = checkout(t, { "packages/cart/test/old.test.ts": OLD_TRIP, "packages/cart/test/cart.test.ts": "// nothing yet\n" });
  write(at, {
    "packages/cart/test/cart.test.ts": [
      'import assert from "node:assert/strict";',
      'import { LIMIT, total } from "../src/cart.js";',
      "assert.equal(LIMIT, LIMIT);",
      "assert.equal(total([1, 2]), 3);",
      "assert.deepStrictEqual(",
      "  total([1, 2]),",
      "  total( [1,  2] ),",
      '  "the same call on both sides",',
      ");",
      'assert.equal("a, b", "a, c");',
      "",
    ].join("\n"),
    "packages/cart/test/new.test.ts": "expect(LIMIT).toBe(LIMIT);\nexpect(LIMIT).toBe(10);\nexpect(LIMIT).not.toBe(LIMIT);\n",
    "packages/cart/test/zz-scratch.test.ts": "assert.equal(SCRATCH, SCRATCH);\n",
  });
  git(at, "add", "--", "packages/cart/test/new.test.ts");

  const found = graduatedChecks(at);

  assert.deepEqual(found, {
    ran: true,
    trips: [
      { check: "self-equal-assertion", file: "packages/cart/test/cart.test.ts", line: 3 },
      { check: "self-equal-assertion", file: "packages/cart/test/cart.test.ts", line: 5 },
      { check: "self-equal-assertion", file: "packages/cart/test/new.test.ts", line: 1 },
    ],
  });
  assert.deepEqual(GRADUATED_CHECKS, ["self-equal-assertion", "unkinded-skip", "hand-written-wait", "unnumbered-test-title", "unlocked-role-drop", "unlistened-pg-client", "unbounded-browser-file", "non-excluding-lock"]);
});

test("22.1 · a change that trips nothing reports nothing", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": OLD_TRIP });
  write(at, { "src/b.test.ts": 'assert.strict.equal(add(1, 2), 3);\nexpect(add(1, 2)).toEqual(3);\n' });
  git(at, "add", "-A");
  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

test("22.1 · a change whose diff passes 1 MB is still checked, its trips reported", (t: TestContext) => {
  const at = checkout(t, { "src/generated.ts": "// base\n", "src/a.test.ts": "// base\n" });
  const generated = Array.from({ length: 80_000 }, (_, index) => `export const value${index} = ${index};\n`).join("");
  write(at, { "src/generated.ts": generated, "src/a.test.ts": OLD_TRIP });

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "self-equal-assertion", file: "src/a.test.ts", line: 3 }] });
});

test("22.2 · it reads the checkout alone and writes nothing; without origin/main to compare with it has not run, never passed", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": "// base\n" }, false);
  write(at, { "src/a.test.ts": OLD_TRIP });
  const before = git(at, "status", "--porcelain");

  const found = graduatedChecks(at);

  assert.equal(found.ran, false);
  assert.match(found.ran ? "" : found.reason, /origin\/main/);
  assert.equal(git(at, "status", "--porcelain"), before);
});

test("22.2 · in a checkout that records a copied folder, where the checks run, no file, staged change or ref differs afterwards", async (t: TestContext) => {
  const at = await copiedCheckout({ "src/altered.mjs": OLD_TRIP }, { "src/altered.mjs": `${OLD_TRIP}export const added = LIMIT;\n` });
  t.after(() => removeTemp(at));
  const pending = `${COPIED_TO}/src/pending.mjs`;
  write(at, { [pending]: "export const staged = 1;\n" });
  git(at, "add", "--", pending);
  write(at, { [pending]: "export const unstaged = 2;\n", "untracked.txt": "untracked\n" });
  const state = () => ({
    status: git(at, "status", "--porcelain", "--untracked-files=all", "--ignored"),
    staged: git(at, "ls-files", "--stage"),
    head: git(at, "symbolic-ref", "HEAD"),
    refs: git(at, "for-each-ref"),
    files: readdirSync(at, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(at, path.join(entry.parentPath, entry.name)))
      .filter((file) => file.split(path.sep)[0] !== ".git")
      .sort()
      .map((file) => [file, readFileSync(path.join(at, file), "utf8")]),
  });
  const before = state();

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "self-equal-assertion", file: `${COPIED_TO}/src/altered.mjs`, line: 3 }] });

  assert.deepEqual(state(), before);
});

test("22.1 · a self-equal assertion written inside a string is not a trip, though a regex literal holding a quote comes before it", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": "// base\n" });
  write(at, {
    "src/a.test.ts": [
      "assert.match(line, /graduated to Architecture checks' self-equal-assertion/);",
      'const note = "don\'t";',
      'const fixture = "assert.equal(f(x), f(x));";',
      "const other = x / 2; assert.equal(LIMIT, LIMIT);",
      "",
    ].join("\n"),
  });
  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "self-equal-assertion", file: "src/a.test.ts", line: 4 }] });
});

test("22.1 · a regex literal after a keyword, holding a character class or an escaped slash, is skipped whole, and a lone slash with no close is not one", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": "// base\n" });
  write(at, {
    "src/a.test.ts": [
      "function f() { return /it's/; }",
      'const note = "don\'t";',
      'const fixture = "assert.equal(f(x), f(x));";',
      "assert.equal(/[a/']/, /[a/']/);",
      "assert.equal(/\\/'/, /\\/'/);",
      'const again = "assert.equal(g(y), g(y));";',
      "const el = <a>x</a>; assert.equal(LIMIT, LIMIT);",
      "",
    ].join("\n"),
  });
  assert.deepEqual(
    graduatedChecks(at),
    { ran: true, trips: [4, 5, 7].map((line) => ({ check: "self-equal-assertion", file: "src/a.test.ts", line })) },
  );
});

test("22.1 · in a file whose strings and comments hold emoji before and between assertions, the self-equal assertion check trips at exactly the self-equal assertions' own lines", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": "// base\n" });
  write(at, {
    "src/a.test.ts": [
      `const mood = "${"🎉".repeat(40)}";`,
      "assert.equal(LIMIT, LIMIT);",
      `// ${"🚀".repeat(40)}`,
      "assert.equal(total([1, 2]), 3);",
      "expect(LIMIT).toBe(LIMIT);",
      "",
    ].join("\n"),
  });
  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [2, 5].map((line) => ({ check: "self-equal-assertion", file: "src/a.test.ts", line })) });
});

test("22.3 · a node:test skip or todo whose reason is missing or not led by its kind trips the unkinded skip check, naming the test; kinded, unreadable and quoted ones do not", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": "// base\n", "src/cart.ts": "// base\n" });
  write(at, {
    "src/a.test.ts": [
      'import { describe, test } from "node:test";',
      'test.skip("1.1 · adds", () => {});',
      'test("1.2 · adds twice", { skip: true }, () => {});',
      'test("1.3 · on Windows", { skip: process.platform !== "win32" && "runs only on Windows" }, () => {});',
      'test("1.4 · on Windows too", { skip: process.platform !== "win32" && "platform:win32: reads the registry" }, () => {});',
      'test("1.5 · signed in", { skip: hasKey ? false : "owner: needs a key" }, () => {}); test("1.5 · on a Mac", { skip: !mac && "platform:darwin-arm64: an Apple Silicon Mac" }, () => {});',
      'test("1.6 · later", { todo: "not built yet" }, () => {});',
      'describe("1.7 · a group", { skip: reason }, () => {',
      '  test("1.8 · inside", (t) => {',
      "    if (missing) return t.skip(`pwsh unavailable here`);",
      "    if (gone) t.skip(`platform:${process.platform}: pwsh unavailable here`);",
      "    t.todo();",
      "  });",
      "});",
      "test.todo(`1.9 · ${name} later`);",
      'const fixture = "test.skip(\\"x\\", () => {})";',
      'it("1.10 · other kind", { skip: "other: fails on purpose" }, () => {});',
      'record({ skip: "owner" });',
      'test("2.1 · subtests", async (t) => {',
      '  await t.test("2.2 · sub", { skip: true }, () => {});',
      '  await t.test("2.3 · nested", { skip: a ? b ? "flaky" : false : "owner: a key" }, () => {});',
      '  await t.test("2.4 · nested kinded", { skip: a ? b ? "owner: a key" : false : "platform:win32: the registry" }, () => {});',
      "});",
      'test("2.5 · contexts", (ctx) => { ctx.skip("flaky on CI"); });',
      'test("2.6 · contexts", (context) => { context.todo(`later`); });',
      'test("2.7 · one word", { skip: "pending" }, () => {});',
      "",
    ].join("\n"),
    "src/cart.ts": 'export const t = { skip: () => 1 };\nt.skip();\ntest.skip("not a test file");\n',
  });

  const found = graduatedChecks(at);

  assert.deepEqual(found, {
    ran: true,
    trips: [
      { check: "unkinded-skip", file: "src/a.test.ts", line: 2, test: "1.1 · adds" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 3, test: "1.2 · adds twice" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 4, test: "1.3 · on Windows" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 7, test: "1.6 · later" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 10, test: "1.8 · inside" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 12, test: "1.8 · inside" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 15, test: "1.9 · ${name} later" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 20, test: "2.2 · sub" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 21, test: "2.3 · nested" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 24, test: "2.5 · contexts" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 25, test: "2.6 · contexts" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 26, test: "2.7 · one word" },
    ],
  });
});

test("22.3 · a skip reason given by a name the file declares once with const is read through its value, naming each test that uses it, also past a call in the value; a kinded value, a name declared otherwise or more than once, a call as the whole value and an interpolation do not trip", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": "// base\n" });
  write(at, {
    "src/a.test.ts": [
      'const PROCESS_SKIP = process.platform === "win32" ? "a fake kimi executable needs a POSIX shebang; the reading is covered elsewhere" : false;',
      'const KINDED = process.platform === "win32" ? "platform:win32: a fake kimi executable needs a POSIX shebang" : false;',
      'const PLAIN = "flaky";',
      'const TWICE = "flaky";',
      'const TWICE = "flaky";',
      'let LETTED = "flaky";',
      "const CALLED = reason();",
      "const INTERPOLATED = `${why}`;",
      'test("1.1 · first", { skip: PROCESS_SKIP }, () => {});',
      'test("1.2 · second", { skip: PROCESS_SKIP }, () => {});',
      'test("1.3 · plain", { skip: PLAIN }, () => {});',
      'test("2.1 · kinded", { skip: KINDED }, () => {});',
      'test("3.1 · undeclared", { skip: UNDECLARED }, () => {});',
      'test("3.2 · declared twice", { skip: TWICE }, () => {});',
      'test("3.3 · declared with let", { skip: LETTED }, () => {});',
      'test("3.4 · a call", { skip: CALLED }, () => {});',
      'test("3.5 · an interpolation", { skip: INTERPOLATED }, () => {});',
      'const AFTER_CALL = cond("x") ? "flaky" : false;',
      'test("1.4 · a call before the reason", { skip: AFTER_CALL }, () => {});',
      'const why$ = "flaky";',
      'test("1.5 · a dollar name", { skip: why$ }, () => {});',
      "",
    ].join("\n"),
  });

  const found = graduatedChecks(at);

  assert.deepEqual(found, {
    ran: true,
    trips: [
      { check: "unkinded-skip", file: "src/a.test.ts", line: 9, test: "1.1 · first" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 10, test: "1.2 · second" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 11, test: "1.3 · plain" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 19, test: "1.4 · a call before the reason" },
      { check: "unkinded-skip", file: "src/a.test.ts", line: 21, test: "1.5 · a dollar name" },
    ],
  });
});

test("22.4 · a bare sleep, a loop polling with a pause, or a removal of the test's own temp folder in a changed test file trips the hand-written wait check, naming the test-waits helper; a template string, a spawned script, a zero-delay yield, an injected sleep, removing what the test did not make as its temp folder and a pause marked as under test do not", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": "// base\n" });
  write(at, {
    "src/a.test.ts": [
      'const dir = mkdtempSync(path.join(tmpdir(), "a-"));',
      "await delay(50);",
      "await new Promise((resolve) => setTimeout(resolve, 20));",
      "for (const until = Date.now() + 2_000; !ready(); ) {",
      "  await delay(10);",
      "}",
      "while (!done()) await sleep(5);",
      "t.after(() => rmSync(dir, { recursive: true, force: true }));",
      "await rm(dir, { recursive: true, maxRetries: 5 });",
      "const child = `import { setTimeout } from 'node:timers/promises'; await setTimeout(100);`;",
      "await new Promise((resolve) => setTimeout(resolve, 0));",
      "await delay(30); // the pause is the behaviour under test",
      "// the injected sleep is the behaviour under test",
      "await sleep(40);",
      "await clock.sleep(10);",
      "rmSync(file);",
      "await waitUntil(() => ready(), 2_000, \"the server to start\");",
      "await removeTemp(dir);",
      "const engine = start({ sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) });",
      "rmSync(path.join(dir, \".git\"), { recursive: true, force: true });",
      "await scheduler.wait(15);",
      "rmdirSync(dir, { recursive: true });",
      "await rm(await mkdtemp(path.join(tmpdir(), \"b-\")), { recursive: true });",
      "for await (const line of lines)",
      "  await delay(10);",
      "do {",
      "  await sleep(5);",
      "} while (!ready());",
      "await rmdir(dir);",
      "await delay(30); /* the pause is the behaviour under test */",
      "await new Promise<void>((resolve) => setTimeout(resolve, 20));",
      "",
    ].join("\n"),
    "src/fake-engine.test.mjs": "#!/usr/bin/env node\nawait new Promise((r) => setTimeout(r, 50));\n",
    "test/engine.mjs": "await new Promise((r) => setTimeout(r, 50));\n",
    "src/wait.ts": "await delay(50);\n",
  });
  git(at, "add", "-A");

  const found = graduatedChecks(at);

  assert.deepEqual(found, {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/a.test.ts", line: 2, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 3, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 4, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 7, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 8, helper: "removeTemp" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 9, helper: "removeTemp" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 21, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 22, helper: "removeTemp" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 23, helper: "removeTemp" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 24, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 26, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 29, helper: "removeTemp" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 31, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.4 · an rm, rmSync, rmdir or rmdirSync of a folder the file made with mkdtemp wrapped in another call, such as realpathSync or an awaited realpath, trips the hand-written wait check naming removeTemp at the removal's line; removing a folder that call made from anything but mkdtemp does not", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": "// base\n" });
  write(at, {
    "src/a.test.ts": [
      'const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-factory-stale-")));',
      "t.after(() => rmSync(dir, { recursive: true, force: true }));",
      'const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "c-")));',
      "fs.rmSync(home, { recursive: true });",
      'const work = await realpath(await mkdtemp(path.join(tmpdir(), "d-")));',
      "await rm(work, { recursive: true, force: true });",
      'const inside = realpathSync(path.join(dir, "inside"));',
      "rmSync(inside, { recursive: true, force: true });",
      "rmdirSync(home);",
      "await rmdir(work);",
      "",
    ].join("\n"),
  });

  const found = graduatedChecks(at);

  assert.deepEqual(found, {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/a.test.ts", line: 2, helper: "removeTemp" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 4, helper: "removeTemp" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 6, helper: "removeTemp" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 9, helper: "removeTemp" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 10, helper: "removeTemp" },
    ],
  });
});

test("22.4 · in a test file origin/main already has, only the lines the branch adds, committed or not, trip the hand-written wait check, at their line in the changed file; every line of a tracked test file the branch adds, committed or not, counts as added", (t: TestContext) => {
  const at = checkout(t, {
    "src/b.test.ts": [
      'import { mkdtempSync, rmSync } from "node:fs";',
      'const dir = mkdtempSync(path.join(tmpdir(), "b-"));',
      "for (const until = Date.now() + 2_000; !ready(); ) {",
      "  await delay(10);",
      "}",
      "t.after(() => rmSync(dir, { recursive: true, force: true }));",
      "",
    ].join("\n"),
  });
  const committed = [
    'import { mkdtempSync, rmSync } from "node:fs";',
    'const dir = mkdtempSync(path.join(tmpdir(), "b-"));',
    "for (const until = Date.now() + 2_000; !ready(); ) {",
    "  await delay(10);",
    "}",
    "await delay(50);",
    "t.after(() => rmSync(dir, { recursive: true, force: true }));",
    "",
  ];
  write(at, { "src/b.test.ts": committed.join("\n"), "src/c.test.ts": "// new and committed\nawait delay(5);\n" });
  git(at, "add", "-A");
  git(at, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "branch");
  write(at, {
    "src/b.test.ts": [...committed.slice(0, 2), "await sleep(20);", ...committed.slice(2)].join("\n"),
    "src/d.test.ts": "// new and not committed\n\nawait sleep(5);\n",
  });
  git(at, "add", "--", "src/d.test.ts");

  const found = graduatedChecks(at);

  assert.deepEqual(found, {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/b.test.ts", line: 3, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/b.test.ts", line: 7, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/c.test.ts", line: 2, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/d.test.ts", line: 3, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.4 · in a test file origin/main already has, a wait line whose only change is a removed trailing comment does not trip the hand-written wait check; one whose code changed, its comment kept or not, still trips", (t: TestContext) => {
  const at = checkout(t, {
    "src/e.test.ts": [
      'import { delay } from "./delay.js";',
      "await new Promise((r) => setTimeout(r, 1_300)); // let the watcher settle",
      "const first = 1;",
      "await delay(50);",
      "const second = 2;",
      "await sleep(20); // the old pause",
      "",
    ].join("\n"),
  });
  write(at, {
    "src/e.test.ts": [
      'import { delay } from "./delay.js";',
      "await new Promise((r) => setTimeout(r, 1_300));",
      "const first = 1;",
      "await delay(60);",
      "const second = 2;",
      "await sleep(25); // the old pause",
      "",
    ].join("\n"),
  });

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/e.test.ts", line: 4, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/e.test.ts", line: 6, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.4 · in a test file origin/main already has, a wait line the branch re-adds in another hunk with the same call and arguments as one it removes, the code around it changed, does not trip the hand-written wait check; a wait it newly adds, or one it moves with another duration, still trips", (t: TestContext) => {
  const file = "packages/forest/testing/view/pathway-repair/capture.mjs";
  const filler = Array.from({ length: 10 }, (_, step) => `  await page.mouse.move(${step}, ${step});`);
  const base = [
    "export async function run(page) {",
    "  const select = async () => { await page.mouse.click(5, 5); };",
    "  const deselect = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(250); };",
    "  const settle = async () => { await page.keyboard.press('s'); await page.waitForTimeout(1000); };",
    "  await phase('detail-selection'); await select(); await page.waitForTimeout(3500);",
    ...filler,
    "  await deselect();",
    "  await settle();",
    "}",
    "",
  ];
  const at = checkout(t, { [file]: base.join("\n") });
  write(at, {
    [file]: [
      "export async function run(page) {",
      "  const select = async page => { await page.mouse.click(5, 5); };",
      "  await phase(page, 'detail-selection'); await select(page); await page.waitForTimeout(3500);",
      ...filler,
      "  await deselect(page);",
      "  await settle(page);",
      "  await page.waitForTimeout(77);",
      "}",
      "",
      "const deselect = async page => { await page.keyboard.press('Escape'); await page.waitForTimeout(250); };",
      "const settle = async page => { await page.keyboard.press('s'); await page.waitForTimeout(1200); };",
      "",
    ].join("\n"),
  });

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file, line: 16, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file, line: 20, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.4 · a removed wait answers one added call and no more: the same call added twice with one removal trips at its second line, in the first and the last of the files one diff changes", (t: TestContext) => {
  const first = "packages/forest/testing/a.mjs";
  const last = "packages/forest/testing/z.mjs";
  const filler = Array.from({ length: 10 }, (_, step) => `await page.mouse.move(${step}, ${step});`);
  const body = (wait: string) => [...filler, wait, ""].join("\n");
  const at = checkout(t, { [first]: body("await page.waitForTimeout(250);"), [last]: body("await page.waitForTimeout(300);") });
  write(at, {
    [first]: ["await page.waitForTimeout(250);", "await page.waitForTimeout(250);", ...filler, ""].join("\n"),
    [last]: ["await page.waitForTimeout(300);", "await page.waitForTimeout(250);", ...filler, ""].join("\n"),
  });

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: first, line: 2, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: last, line: 2, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.4 · a wait the branch removes from one test file and adds to another, as a split of the file does, does not trip the hand-written wait check; the same call added twice with one removal trips at its second line", (t: TestContext) => {
  const at = checkout(t, { "src/big.test.ts": ["const first = 1;", "await delay(50);", "await delay(70);", ""].join("\n") });
  write(at, {
    "src/big.test.ts": ["const first = 1;", ""].join("\n"),
    "src/split.test.ts": ["const third = 3;", "await delay(50);", ""].join("\n"),
    "src/twice.test.ts": ["await delay(70);", "await delay(70);", ""].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [{ check: "hand-written-wait", file: "src/twice.test.ts", line: 2, helper: "waitUntil or quietFor" }],
  });
});

test("22.4 · an rm, rmSync, rmdir or rmdirSync of the file's mkdtemp folder, removed from one test file and added byte-identically to another that makes its own folder, does not trip the hand-written wait check; a second such removal added with only one removed trips", (t: TestContext) => {
  const dir = ['import { mkdtempSync, rmSync } from "node:fs";', 'const dir = mkdtempSync(path.join(tmpdir(), "m-"));'];
  const remove = "t.after(() => rmSync(dir, { recursive: true, force: true }));";
  const at = checkout(t, { "src/big.test.ts": [...dir, "const first = 1;", remove, remove, ""].join("\n") });
  write(at, {
    "src/big.test.ts": [...dir, "const first = 1;", ""].join("\n"),
    "src/split.test.ts": [...dir, "const second = 2;", remove, ""].join("\n"),
    "src/twice.test.ts": [...dir, remove, remove, ""].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [{ check: "hand-written-wait", file: "src/twice.test.ts", line: 4, helper: "removeTemp" }],
  });
});

test("22.4 · a wait the branch rewrites with only its receiver or an identifier argument changed (`page.waitForTimeout(250)` to `this.page.waitForTimeout(250)`, `delay(ms)` to `delay(opts.ms)`) does not trip the hand-written wait check", (t: TestContext) => {
  const filler = Array.from({ length: 10 }, (_, step) => `await page.mouse.move(${step}, ${step});`);
  const at = checkout(t, {
    "src/a.test.ts": ["await page.waitForTimeout(250);", ...filler, "await delay(ms);", ""].join("\n"),
  });
  write(at, {
    "src/a.test.ts": ["await this.page.waitForTimeout(250);", ...filler, "await delay(opts.ms);", ""].join("\n"),
  });

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

test("22.4 · a wait line the branch rewrites with only a literal before the call changed (`r => (7, setTimeout(r, 50))` to `r => (8, setTimeout(r, 50))`) does not trip the hand-written wait check, its call keeping its own arguments", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": ["await new Promise(r => (7, setTimeout(r, 50)));", ""].join("\n") });
  write(at, { "src/a.test.ts": ["await new Promise(r => (8, setTimeout(r, 50)));", ""].join("\n") });

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

test("22.4 · a wait the branch rewrites with its literal duration changed (250 to 300), a literal replaced by a name or a name by a literal, or another kind of call, still trips the hand-written wait check", (t: TestContext) => {
  const filler = Array.from({ length: 10 }, (_, step) => `await page.mouse.move(${step}, ${step});`);
  const at = checkout(t, {
    "src/a.test.ts": ["await page.waitForTimeout(250);", ...filler, "await sleep(250);", ...filler, "await delay(ms);", ...filler, "await scheduler.wait(90);", ""].join("\n"),
  });
  write(at, {
    "src/a.test.ts": ["await this.page.waitForTimeout(300);", ...filler, "await sleep(opts.ms);", ...filler, "await delay(150);", ...filler, "await delay(90);", ""].join("\n"),
  });

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/a.test.ts", line: 1, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 12, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 23, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 34, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.4 · in a test file the branch moves to a new path, with or without an edit, the lines it already had at its old path do not trip the hand-written wait check; a wait line the move adds trips at its line in the moved file", (t: TestContext) => {
  const waits = [
    'import { mkdtempSync, rmSync } from "node:fs";',
    'const dir = mkdtempSync(path.join(tmpdir(), "m-"));',
    "for (const until = Date.now() + 2_000; !ready(); ) {",
    "  await delay(10);",
    "}",
    "await delay(50);",
    "t.after(() => rmSync(dir, { recursive: true, force: true }));",
    "",
  ];
  const at = checkout(t, { "src/old/pure.test.ts": waits.join("\n"), "src/old/edited.test.ts": waits.join("\n") });
  mkdirSync(path.join(at, "src/new"), { recursive: true });
  git(at, "mv", "src/old/pure.test.ts", "src/new/pure.test.ts");
  git(at, "mv", "src/old/edited.test.ts", "src/new/edited.test.ts");
  write(at, { "src/new/edited.test.ts": [...waits.slice(0, 6), "await sleep(20);", ...waits.slice(6)].join("\n") });
  git(at, "add", "-A");
  git(at, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "move");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [{ check: "hand-written-wait", file: "src/new/edited.test.ts", line: 7, helper: "waitUntil or quietFor" }],
  });
});

test("22.4 · a loop polling with a pause, or a pause written over two lines, that the branch moves to another test file with its duration changed still trips the hand-written wait check at its first line, though that line is one the branch removed", (t: TestContext) => {
  const body = (ms: number) => ["while (!ready()) {", `  await delay(${ms});`, "}", "await new Promise((resolve) =>", `  setTimeout(resolve, ${ms}));`];
  const at = checkout(t, { "src/big.test.ts": ["const first = 1;", ...body(20), ""].join("\n") });
  write(at, {
    "src/big.test.ts": ["const first = 1;", ""].join("\n"),
    "src/split.test.ts": ["const second = 2;", ...body(500), ""].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/split.test.ts", line: 2, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/split.test.ts", line: 5, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.15 · a pause in a sleep stand-in written for each case of a for-of loop in a test body trips the hand-written wait check at the pause\u0027s own line, naming waitUntil or quietFor, and the loop does not trip", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/leak.test.ts": [
      'test("each case", async () => {',
      "  for (const [b, looks] of cases) {",
      "    b.sleep = async () => {",
      "      await new Promise((go) => setTimeout(go, 10));",
      "      assert.ok(++looks < 500);",
      "    };",
      "  }",
      "});",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/leak.test.ts", line: 4, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.15 · a pause in an arrow without braces, an object method, a function expression or a function declaration written inside a loop trips the hand-written wait check at the pause\u0027s own line, naming waitUntil or quietFor; a loop that also pauses in its own function still trips at its line beside it", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/forms.test.ts": [
      "for (const c of cases)",
      "  test(c.name, async () => await delay(10));",
      "for (const c of cases) {",
      "  c.stand = {",
      "    async sleep() {",
      "      await sleep(10);",
      "    },",
      "  };",
      "}",
      "while (more()) {",
      "  test(next(), async function () {",
      "    await setTimeout(10);",
      "  });",
      "}",
      "for (const c of cases) {",
      "  c.sleep = async () => {",
      "    await delay(10);",
      "  };",
      "  await delay(20);",
      "}",
      "for (const c of cases) {",
      "  async function nap() {",
      "    await delay(10);",
      "  }",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/forms.test.ts", line: 2, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/forms.test.ts", line: 6, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/forms.test.ts", line: 12, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/forms.test.ts", line: 15, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/forms.test.ts", line: 17, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/forms.test.ts", line: 23, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.15 · a loop that polls with a pause inside a function written inside an outer loop, an arrow, a test body or an object method, trips the hand-written wait check at the inner loop\u0027s line, naming waitUntil, and the outer loop does not trip", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/inner.test.ts": [
      "for (const c of cases) {",
      "  const settle = async () => {",
      "    while (!c.done()) {",
      "      await delay(5);",
      "    }",
      "  };",
      "}",
      "for (const c of cases)",
      "  test(c.name, async () => {",
      "    for (;;) await delay(5);",
      "  });",
      "for (const c of cases) {",
      "  c.stand = {",
      "    async drain() {",
      "      do {",
      "        await sleep(5);",
      "      } while (c.busy);",
      "    },",
      "  };",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/inner.test.ts", line: 3, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/inner.test.ts", line: 10, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/inner.test.ts", line: 15, helper: "waitUntil" },
    ],
  });
});

test("22.15 · a pause, or a loop polling with one, that the branch adds in a function under a loop line origin/main already has trips the hand-written wait check at the added line", (t: TestContext) => {
  const at = checkout(t, {
    "src/kept.test.ts": [
      "for (const c of cases) {",
      "  c.sleep = async () => {",
      "    c.looks++;",
      "  };",
      "  c.settle = async () => {",
      "    c.settled++;",
      "  };",
      "}",
      "",
    ].join("\n"),
  });
  write(at, {
    "src/kept.test.ts": [
      "for (const c of cases) {",
      "  c.sleep = async () => {",
      "    await delay(10);",
      "    c.looks++;",
      "  };",
      "  c.settle = async () => {",
      "    while (!c.done()) await delay(5);",
      "    c.settled++;",
      "  };",
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/kept.test.ts", line: 3, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/kept.test.ts", line: 7, helper: "waitUntil" },
    ],
  });
});

test("22.15 · a loop that pauses in its own function, through an if or catch block, beside an arrow without braces, or in a method, still trips the hand-written wait check at the loop\u0027s line, naming waitUntil", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/own.test.ts": [
      'test("waits", async () => {',
      "  while (!ready()) {",
      "    const ids = rows.map((row) => row.id);",
      "    if (ids.length === 0) {",
      "      await delay(5);",
      "    }",
      "  }",
      "});",
      "const settle = async () => {",
      "  for (;;) {",
      "    try {",
      "      return read();",
      "    } catch (error) {",
      "      await sleep(5);",
      "    }",
      "  }",
      "};",
      "class Stand {",
      "  async drain() {",
      "    do {",
      "      await setTimeout(5);",
      "    } while (this.busy);",
      "  }",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/own.test.ts", line: 2, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/own.test.ts", line: 10, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/own.test.ts", line: 20, helper: "waitUntil" },
    ],
  });
});

test("22.15 · a pause in an arrow without braces that has a return type, an object method under a comment line, or a #private or generic method of a class, written inside a loop, trips the hand-written wait check at the pause\u0027s own line, naming waitUntil or quietFor", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/stands.test.ts": [
      "for (const c of cases) {",
      "  c.sleep = async (ms: number): Promise<void> => await delay(ms);",
      "}",
      "for (const c of cases) {",
      "  c.stand = {",
      "    // stands in for the real sleep",
      "    async sleep() {",
      "      await delay(10);",
      "    },",
      "  };",
      "}",
      "for (const c of cases) {",
      "  class Hidden {",
      "    async #nap() {",
      "      await delay(10);",
      "    }",
      "  }",
      "}",
      "for (const c of cases) {",
      "  class Typed {",
      "    async nap<T>(value: T) {",
      "      await delay(10);",
      "      return value;",
      "    }",
      "  }",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/stands.test.ts", line: 2, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/stands.test.ts", line: 8, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/stands.test.ts", line: 15, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/stands.test.ts", line: 22, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.15 · a pause in a function written inside a loop trips the hand-written wait check at the pause\u0027s own line, naming waitUntil or quietFor, in a file whose strings before the loop hold emoji and in a .test.tsx file holding JSX", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/emoji.test.ts": [
      `const moods = ["${"🎉".repeat(40)}", "${"🚀".repeat(40)}"];`,
      "for (const mood of moods) {",
      "  stand.sleep = async () => {",
      "    await delay(10);",
      "  };",
      "}",
      "",
    ].join("\n"),
    "src/panel.test.tsx": [
      "for (const c of cases) {",
      "  test(c.name, async () => {",
      "    render(<Panel title={c.name}>{c.body}</Panel>);",
      "    await delay(10);",
      "  });",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/emoji.test.ts", line: 4, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/panel.test.tsx", line: 4, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.16 · a while, do or for loop that awaits a zero-delay yield in its own function (setImmediate, scheduler.yield, a new Promise resolved by setImmediate or a zero setTimeout, or a delay, sleep or setTimeout of zero), a yield under an if, a loop whose condition joins a count to another test with && or ||, a counting loop with its own break or return (one with a semicolon inside a function in its header), a counting loop whose body also steps the counter and a loop polling inside a for-of each trip the hand-written wait check at that loop's line, naming waitUntil; the timers/promises import of those yields does not trip", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/yields.test.ts": [
      'import { scheduler, setImmediate, setTimeout as sleep } from "node:timers/promises";',
      "do await setImmediate(); while (!done && fileWorkUnderWay());",
      "while (!ready()) {",
      "  await scheduler.yield();",
      "}",
      "for (; !ready(); ) await new Promise((resolve) => setImmediate(resolve));",
      "while (!ready()) await new Promise(setImmediate);",
      "do {",
      "  await new Promise((resolve) => setTimeout(resolve, 0));",
      "} while (!ready());",
      "while (!ready()) await new Promise((resolve) => setTimeout(resolve));",
      "while (!ready()) await delay(0);",
      "while (!ready()) await sleep(0);",
      "while (!ready()) await setTimeout(0);",
      "for (let turn = 0; !ready(); turn++) await setImmediate();",
      "while (seen.length < 3) await setImmediate();",
      "for (let turn = 0; turn < 500; turn++) {",
      "  if (ready()) break;",
      "  await setImmediate();",
      "}",
      "async function drain() {",
      "  while (turns-- > 0) {",
      "    if (ready()) return;",
      "    await setImmediate();",
      "  }",
      "}",
      "for (const job of jobs) {",
      "  while (!job.done) await setImmediate();",
      "}",
      "while (!ready()) { if (busy()) await setImmediate(); }",
      "for (let turn = 0; turn < 10 && !done(); turn++) await setImmediate();",
      "for (let turn = 0, rows = read(() => { open(); return 1; }); turn < rows; turn++) { if (ready()) break; await setImmediate(); }",
      "for (let turn = 0; turn < 10; turn++) { if (busy()) turn--; await setImmediate(); }",
      "for (let turn = 0; turn < 10 || !done(); turn++) await setImmediate();",
      "while (!ready()) await new Promise<void>((resolve) => setImmediate(resolve));",
      "while (!ready()) {",
      "  await new Promise<Map<string, number>>((resolve) => setTimeout(resolve, 0));",
      "}",
      "for (let turn = 0; turn < 10; turn++) { switch (s) { case 1: return; } await setImmediate(); }",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [2, 3, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17, 22, 28, 30, 31, 32, 33, 34, 35, 36, 39].map((line) => ({ check: "hand-written-wait", file: "src/yields.test.ts", line, helper: "waitUntil" })),
  });
});

test("22.16 · a counting loop with no break or return of its own (one with a semicolon inside a function in its bound), a for-of (one with semicolons inside functions in its header), for await or for-in loop, a yield no loop awaits in its own function, a loop marked as under test and a loop written in a string or comment do not trip the hand-written wait check, while a counting loop pausing 10 ms and a loop polling on setImmediate in the same file do", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/turns.test.ts": [
      "await setImmediate();",
      "await scheduler.yield();",
      "await new Promise((resolve) => setImmediate(resolve));",
      "await delay(0);",
      "for (let turn = 0; turn < 10; turn++) await setImmediate();",
      "while (turns-- > 0) {",
      "  await new Promise((resolve) => setTimeout(resolve, 0));",
      "}",
      "for (let left = 500; left > 0; left -= 1) await scheduler.yield();",
      "do await setImmediate(); while (++spins < 5);",
      "for (const row of rows) await setImmediate();",
      "for await (const line of lines) await delay(0);",
      "for (const key in table) {",
      "  await scheduler.yield();",
      "}",
      "while (!stopped()) {",
      "  stand.nap = async () => {",
      "    await setImmediate();",
      "  };",
      "}",
      "while (more()) setImmediate(pump);",
      "for (let turn = 0; turn < 3; turn++) {",
      "  rows.find((row) => {",
      "    return row.turn === turn;",
      "  });",
      "  switch (kind) {",
      '    case "a": break;',
      "  }",
      "  for (const row of rows) { if (row) break; }",
      "  await setImmediate();",
      "}",
      "while (!done()) await setImmediate(); // the yielding is the behaviour under test",
      "// yielding until done is the behaviour under test",
      "do await setImmediate(); while (!done());",
      "const child = `while (!done) await setImmediate();`;",
      'const note = "do await setImmediate(); while (!done);";',
      "// while (!done) await setImmediate();",
      "/* for (;;) await scheduler.yield(); */",
      "for (let turn = 0; turn < 10; turn++) await delay(10);",
      "while (!done()) await setImmediate();",
      "for (const server of [",
      '  { ownDatabase: async () => { throw new Error("a"); } },',
      '  { ownDatabase: async () => ({ query: async () => { throw new Error("b"); } }) },',
      "]) {",
      "  await new Promise((resolve) => setImmediate(resolve));",
      "}",
      "for (let turn = 0; turn < rows.filter((row) => { return row.live; }).length; turn++) await setImmediate();",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [39, 40].map((line) => ({ check: "hand-written-wait", file: "src/turns.test.ts", line, helper: "waitUntil" })),
  });
});

test("22.16 · a zero-delay polling loop's line the branch moves to another test file, reindented and with a comment added, does not trip the hand-written wait check; a removed loop line added a second time trips", (t: TestContext) => {
  const leak = "do await setImmediate(); while (!done && fileWorkUnderWay());";
  const at = checkout(t, { "src/big.test.ts": ["const first = 1;", leak, "while (!settled()) {", "  await setImmediate();", "}", ""].join("\n") });
  write(at, {
    "src/big.test.ts": ["const first = 1;", ""].join("\n"),
    "src/split.test.ts": [
      'test("settles", async () => {',
      `    ${leak} // moved with its test`,
      "    while (!settled())   { // moved with its test",
      "      await setImmediate();",
      "    }",
      "});",
      "",
    ].join("\n"),
    "src/twice.test.ts": ["const third = 3;", leak, ""].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [{ check: "hand-written-wait", file: "src/twice.test.ts", line: 2, helper: "waitUntil" }],
  });
});

test("22.17 · an Atomics.wait whose timeout is given and not zero (in a nested stand-in, passed by name, awaited or written over several lines) trips the hand-written wait check at the call's line naming waitUntil or quietFor, and a loop pausing with one trips once, at the loop's line, naming waitUntil", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/blocks.test.ts": [
      'import { test } from "node:test";',
      'test("spends the nested budget", async (t) => {',
      '  t.mock.method(cp, "execFileSync", () => {',
      "    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_100);",
      '    return "";',
      "  });",
      "});",
      "const cell = new Int32Array(new SharedArrayBuffer(4));",
      "const budget = 2_100;",
      "Atomics.wait(cell, 0, 0, budget);",
      "await Atomics.wait(cell, 0, 0, 5);",
      "Atomics.wait(",
      "  cell,",
      "  0,",
      "  0,",
      "  20,",
      ");",
      "while (!ready()) {",
      "  Atomics.wait(cell, 0, 0, 10);",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/blocks.test.ts", line: 4, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/blocks.test.ts", line: 10, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/blocks.test.ts", line: 11, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/blocks.test.ts", line: 12, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/blocks.test.ts", line: 18, helper: "waitUntil" },
    ],
  });
});

test("22.17 · an Atomics.wait with no timeout, a timeout of Infinity or of zero (in a loop or not), one marked as under test, one in a string, template or comment and another object's wait are not hand-written wait trips, while an Atomics.wait of 100 ms in the same file is", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/open.test.ts": [
      "const cell = new Int32Array(new SharedArrayBuffer(4));",
      "Atomics.wait(cell, 0, 0);",
      "Atomics.wait(cell, 0, 0, Infinity);",
      "Atomics.wait(cell, 0, 0, 0);",
      "while (Atomics.load(cell, 0) === 0) Atomics.wait(cell, 0, 0);",
      "while (!ready()) Atomics.wait(cell, 0, 0, Infinity);",
      "while (!ready()) Atomics.wait(cell, 0, 0, 0);",
      "Atomics.wait(cell, 0, 0, 100); // the blocking is the behaviour under test",
      "// blocking the thread is the behaviour under test",
      "Atomics.wait(cell, 0, 0, 100);",
      "const child = `Atomics.wait(cell, 0, 0, 100);`;",
      'const note = "Atomics.wait(cell, 0, 0, 100);";',
      "// Atomics.wait(cell, 0, 0, 100);",
      "/* Atomics.wait(cell, 0, 0, 100); */",
      "latch.wait(cell, 0, 0, 100);",
      "Atomics.wait(cell, 0, 0, 100);",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [{ check: "hand-written-wait", file: "src/open.test.ts", line: 16, helper: "waitUntil or quietFor" }],
  });
});

test("22.17 · an Atomics.wait the branch only moves to another test file, its literal arguments the same and its names changed or not, does not trip the hand-written wait check; one moved with another duration, one added for a removed delay of the same duration and a second added for one removal trip", (t: TestContext) => {
  const leak = "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_100);";
  const at = checkout(t, { "src/big.test.ts": ["const first = 1;", leak, "Atomics.wait(cell, 0, 0, 500);", "Atomics.wait(cell, 1, 0, 300);", "await delay(700);", ""].join("\n") });
  write(at, {
    "src/big.test.ts": ["const first = 1;", ""].join("\n"),
    "src/split.test.ts": [
      "const second = 2;",
      leak,
      "Atomics.wait(this.cell, 0, 0, 500);",
      "Atomics.wait(cell, 1, 0, 900);",
      "Atomics.wait(cell, index, value, 700);",
      "Atomics.wait(cell, 0, 0, 500);",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [4, 5, 6].map((line) => ({ check: "hand-written-wait", file: "src/split.test.ts", line, helper: "waitUntil or quietFor" })),
  });
});

test("22.18 · the leaked sleeps on a setTimeout imported from node:timers/promises as pause (freeze-watch.test.ts lines 89 and 92, running-units.test.mjs lines 253 and 255) trip the hand-written wait check naming waitUntil or quietFor, with the import's line; its poll written inside a script's template string does not, and an import origin/main already has does not", (t: TestContext) => {
  const kept = 'import { setTimeout as pause } from "node:timers/promises";\nconst first = 1;\n';
  const at = checkout(t, { "packages/app/src/lag/kept.test.ts": kept });
  const freeze: string[] = Array.from({ length: 100 }, () => "");
  freeze[2] = 'import { test, type TestContext } from "node:test";';
  freeze[3] = 'import { setTimeout as pause } from "node:timers/promises";';
  freeze[36] = "  const delay = histogram();";
  freeze[82] = 'test("5.10 · a real stall of the event loop is read", async (t) => {';
  freeze[87] = "  t.after(() => watch.stop());";
  freeze[88] = "  await pause(100);";
  freeze[89] = "  const until = performance.now() + 400;";
  freeze[90] = "  while (performance.now() < until);";
  freeze[91] = "  await pause(100);";
  freeze[92] = "  t.mock.timers.tick(1_000);";
  freeze[99] = "});";
  const units: string[] = Array.from({ length: 260 }, () => "");
  units[5] = 'import { setTimeout as pause } from "node:timers/promises";';
  units[59] = "const looking = (root) => `import { test } from \"node:test\";";
  units[60] = 'import { setTimeout as pause } from "node:timers/promises";';
  units[62] = "const until = async (done) => { for (let tries = 0; tries < 400 && !done(); tries += 1) await pause(25); };";
  units[63] = "`;";
  units[249] = 'test("a second upload waits", async (t) => {';
  units[252] = "  await pause(50);";
  units[254] = "  await pause(50);";
  units[258] = "});";
  write(at, {
    "packages/app/src/lag/freeze-watch.test.ts": freeze.join("\n"),
    "packages/app/src/lag/kept.test.ts": `${kept}await pause(20);\n`,
    "packages/base-dev-loop/src/running-units.test.mjs": units.join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      ...[4, 89, 92].map((line) => ({ check: "hand-written-wait", file: "packages/app/src/lag/freeze-watch.test.ts", line, helper: "waitUntil or quietFor" })),
      { check: "hand-written-wait", file: "packages/app/src/lag/kept.test.ts", line: 3, helper: "waitUntil or quietFor" },
      ...[6, 253, 255].map((line) => ({ check: "hand-written-wait", file: "packages/base-dev-loop/src/running-units.test.mjs", line, helper: "waitUntil or quietFor" })),
    ],
  });
});

test("22.18 · a renamed scheduler's wait and a renamed setTimeout, imported from timers/promises over several lines, with other names beside them or under a name holding a dollar sign, are bare sleeps that trip the hand-written wait check at the call's line and at the import's line, naming waitUntil or quietFor", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/beside.test.ts": [
      "import { setInterval as every, setTimeout as pause } from 'timers/promises';",
      "await pause(2_100);",
      "",
    ].join("\n"),
    "src/lines.test.ts": [
      "import {",
      "  scheduler as timer,",
      "  setImmediate as yieldNow,",
      "  setTimeout as $nap,",
      '} from "timers/promises";',
      "",
      "await $nap(11_000);",
      "await timer.wait(15);",
      "await $nap(",
      "  budget,",
      ");",
      "",
    ].join("\n"),
    "src/scheduler.test.ts": 'import { scheduler as timer } from "node:timers/promises";\nawait timer.wait(600_000);\n',
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      ...[1, 2].map((line) => ({ check: "hand-written-wait", file: "src/beside.test.ts", line, helper: "waitUntil or quietFor" })),
      ...[1, 7, 8, 9].map((line) => ({ check: "hand-written-wait", file: "src/lines.test.ts", line, helper: "waitUntil or quietFor" })),
      ...[1, 2].map((line) => ({ check: "hand-written-wait", file: "src/scheduler.test.ts", line, helper: "waitUntil or quietFor" })),
    ],
  });
});

test("22.18 · a loop that pauses with a renamed setTimeout or scheduler wait, or polls on a zero-delay renamed setTimeout, renamed setImmediate or renamed scheduler yield, trips the hand-written wait check at the loop's line naming waitUntil; a counting loop with no break of its own does not, and the import's line does not", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/polls.test.mjs": [
      'import { scheduler as timer, setImmediate as yieldNow, setTimeout as pause } from "node:timers/promises";',
      "const until = async (done) => { for (let tries = 0; tries < 400 && !done(); tries += 1) await pause(25); };",
      "while (!ready()) {",
      "  await pause(10);",
      "}",
      "do {",
      "  await timer.wait(5);",
      "} while (!ready());",
      "while (!ready()) await pause(0);",
      "while (!ready()) await pause();",
      "do await yieldNow(); while (!done && fileWorkUnderWay());",
      "while (!ready()) {",
      "  await timer.yield();",
      "}",
      "for (let turn = 0; turn < 500; turn++) {",
      "  if (ready()) break;",
      "  await yieldNow();",
      "}",
      "for (let turn = 0; turn < 10; turn++) await yieldNow();",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [2, 3, 6, 9, 10, 11, 12, 15].map((line) => ({ check: "hand-written-wait", file: "src/polls.test.mjs", line, helper: "waitUntil" })),
  });
});

test("22.18 · a renamed wait at zero delay outside a polling loop, injected and not awaited, marked as under test, in a string, template or comment, or a member or longer name that only ends or starts like it, is not a hand-written wait trip nor is its file's import, while a renamed sleep in another file is", (t: TestContext) => {
  const imported = 'import { scheduler as timer, setImmediate as yieldNow, setTimeout as pause } from "node:timers/promises";';
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/exempt.test.ts": [
      imported,
      "await pause(0);",
      "await pause();",
      "await yieldNow();",
      "await timer.yield();",
      "await timer.wait(0);",
      "for (let turn = 0; turn < 10; turn++) await yieldNow();",
      "const engine = start({ sleep: pause, wait: (ms) => pause(ms), timer });",
      "await pause(30); // the pause is the behaviour under test",
      "// the wait is the behaviour under test",
      "await timer.wait(40);",
      "while (!ready()) await pause(10); // the polling is the behaviour under test",
      "const child = `await pause(100);`;",
      'const note = "await timer.wait(100);";',
      "// await pause(100);",
      "/* while (!done) await yieldNow(); */",
      "await clock.pause(100);",
      "await unpause(100);",
      "await pauseAll(100);",
      "await clock.timer.wait(100);",
      "",
    ].join("\n"),
    "src/leak.test.ts": `${imported}\nawait pause(100);\n`,
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [1, 2].map((line) => ({ check: "hand-written-wait", file: "src/leak.test.ts", line, helper: "waitUntil or quietFor" })),
  });
});

test("22.18 · a call by a name its own file does not import from timers/promises as a wait (a local function, another module's export, node:timers, setInterval, or an import written in a string or comment) is not a hand-written wait trip, though an earlier file imports that name so and trips", (t: TestContext) => {
  const names = "scheduler as timer, setImmediate as yieldNow, setTimeout as pause";
  const calls = ["await pause(100);", "await timer.wait(100);", "while (!ready()) await yieldNow();", "while (!ready()) await pause(100);", ""];
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/a-imported.test.ts": `import { ${names} } from "node:timers/promises";\nawait pause(100);\n`,
    "src/local.test.ts": [
      "const pause = (ms) => clock.advance(ms);",
      "const timer = clock();",
      "const yieldNow = () => timer.turn();",
      ...calls,
    ].join("\n"),
    "src/module.test.ts": [`import { ${names} } from "./clock.js";`, ...calls].join("\n"),
    "src/callback.test.ts": [`import { ${names} } from "node:timers";`, ...calls].join("\n"),
    "src/interval.test.ts": 'import { setInterval as every } from "node:timers/promises";\nawait every(100);\n',
    "src/quoted.test.ts": [
      `const child = \`import { ${names} } from "node:timers/promises";\`;`,
      `const note = 'import { ${names} } from "timers/promises";';`,
      `// import { ${names} } from "node:timers/promises";`,
      `/* import { ${names} } from "timers/promises"; */`,
      ...calls,
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [1, 2].map((line) => ({ check: "hand-written-wait", file: "src/a-imported.test.ts", line, helper: "waitUntil or quietFor" })),
  });
});

test("22.18 · a renamed wait the branch only moves between files that import it under other names, or keeps through a file rename, does not trip the hand-written wait check; one whose duration changed, one of another kind of call, one added for a removed local function of the same name and a second added for one removal do", (t: TestContext) => {
  const filler = Array.from({ length: 12 }, (_, at) => `const row${at} = ${at};`);
  const renamed = (name: string) => [`import { setTimeout as ${name} } from "node:timers/promises";`, ...filler];
  const target = (imported: string) => `import { ${imported} } from "node:timers/promises";\nconst second = 2;\n`;
  const to = target("scheduler, setImmediate as yieldNow, setTimeout as nap");
  const plain = target("setTimeout");
  const delayed = target("setTimeout as delay");
  const at = checkout(t, {
    "src/from.test.ts": [
      'import { scheduler as timer, setTimeout as pause } from "node:timers/promises";',
      "const first = 1;",
      "await pause(100);",
      "await timer.wait(200);",
      "while (!ready()) await pause(300);",
      "await pause(400);",
      "await timer.wait(500);",
      "while (!ready()) await pause(0);",
      "await pause(700);",
      "await pause(800);",
      "",
    ].join("\n"),
    "src/gone.test.ts": 'import { setTimeout as doze } from "node:timers/promises";\nawait doze(900);\n',
    "src/gone-local.test.ts": "const pause = (ms) => clock.advance(ms);\nawait pause(1_100);\n",
    "src/old-name.test.ts": [...renamed("pause"), "await pause(1_200);", ""].join("\n"),
    "src/to.test.ts": to,
    "src/to-plain.test.ts": plain,
    "src/to-delay.test.ts": delayed,
  });
  git(at, "mv", "src/old-name.test.ts", "src/new-name.test.ts");
  git(at, "rm", "-q", "src/gone.test.ts", "src/gone-local.test.ts");
  write(at, {
    "src/from.test.ts": "const first = 1;\n",
    "src/new-name.test.ts": [...renamed("pause"), "await pause(1_200, signal);", ""].join("\n"),
    "src/to.test.ts": to + [
      "await nap(100);",
      "await scheduler.wait(200);",
      "while (!ready()) await nap(300);",
      "await nap(450);",
      "await nap(500);",
      "while (!ready()) await nap(0);",
      "await nap(900);",
      "await nap(1_100);",
      "await nap(100);",
      "",
    ].join("\n"),
    "src/to-plain.test.ts": `${plain}await setTimeout(700);\n`,
    "src/to-delay.test.ts": `${delayed}await delay(800);\n`,
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [6, 7, 10, 11].map((line) => ({ check: "hand-written-wait", file: "src/to.test.ts", line, helper: "waitUntil or quietFor" })),
  });
});

test("22.18 · a zero-delay polling loop on a renamed setImmediate or a renamed scheduler's yield() that the branch only moves, to or from a file that imports it under another name or unrenamed, does not trip the hand-written wait check; one whose other code differs, one that swaps setImmediate for the scheduler's yield(), one added for a removed local function of the same name and a second added copy of one removed loop do", (t: TestContext) => {
  const imports = (names: string) => `import { ${names} } from "node:timers/promises";`;
  const renamed = imports("scheduler as timer, setImmediate as yieldNow");
  const unrenamed = imports("scheduler, setImmediate");
  const to = [imports("scheduler as ticker, setImmediate as turn"), "const second = 2;"];
  const plain = [unrenamed, "const third = 3;"];
  const at = checkout(t, {
    "src/from.test.ts": [
      renamed,
      "const first = 1;",
      "while (!ready()) await yieldNow();",
      "do await timer.yield(); while (!drained());",
      "while (!settled()) await yieldNow();",
      "while (!idle()) await timer.yield();",
      "while (!done()) await yieldNow();",
      "while (!sent()) await yieldNow();",
      "while (!flushed()) await yieldNow();",
      "do await timer.yield();",
      "while (!emptied());",
      "",
    ].join("\n"),
    "src/from-plain.test.ts": [unrenamed, "const fourth = 4;", "while (!open()) await setImmediate();", "do await scheduler.yield(); while (!free());", ""].join("\n"),
    "src/from-local.test.ts": ["const turn = () => clock.turn();", "const fifth = 5;", "while (!spun()) await turn();", ""].join("\n"),
    "src/to.test.ts": [...to, ""].join("\n"),
    "src/to-plain.test.ts": [...plain, ""].join("\n"),
  });
  write(at, {
    "src/from.test.ts": "const first = 1;\n",
    "src/from-plain.test.ts": "const fourth = 4;\n",
    "src/from-local.test.ts": "const fifth = 5;\n",
    "src/to.test.ts": [
      ...to,
      "while (!ready()) await turn();",
      "do await ticker.yield(); while (!drained());",
      "while (!open()) await turn();",
      "do await ticker.yield(); while (!free());",
      "while (!closed()) await turn();",
      "while (!sent()) await ticker.yield();",
      "while (!flushed()) await turn();",
      "while (!spun()) await turn();",
      "do await ticker.yield();",
      "while (!emptied());",
      "",
    ].join("\n"),
    "src/to-plain.test.ts": [...plain, "while (!settled()) await setImmediate();", "while (!idle()) await scheduler.yield();", ""].join("\n"),
    "src/twice.test.ts": [imports("setImmediate as spin"), "while (!flushed()) await spin();", ""].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      ...[7, 8, 10].map((line) => ({ check: "hand-written-wait", file: "src/to.test.ts", line, helper: "waitUntil" })),
      { check: "hand-written-wait", file: "src/twice.test.ts", line: 2, helper: "waitUntil" },
    ],
  });
});

test("22.6 · the node:timers/promises import of setTimeout, renamed or not, or of scheduler, that a tripping bare sleep calls trips the hand-written wait check at the import's line naming waitUntil or quietFor, when the branch adds that line; an import origin/main already has does not", (t: TestContext) => {
  const at = checkout(t, { "src/kept.test.ts": 'import { setTimeout as sleep } from "node:timers/promises";\nconst first = 1;\n', "src/gone.test.ts": 'import { setTimeout } from "node:timers/promises";\nconst gone = 1;\n' });
  write(at, {
    "src/gone.test.ts": "const gone = 1;\n",
    "src/kept.test.ts": 'import { setTimeout as sleep } from "node:timers/promises";\nconst first = 1;\nawait sleep(20);\n',
    "src/plain.test.ts": 'import { setTimeout } from "node:timers/promises";\nawait setTimeout(50);\n',
    "src/renamed.test.ts": [
      'import { mkdtempSync } from "node:fs";',
      'import { setTimeout as sleep } from "node:timers/promises";',
      "const ready = true;",
      "await sleep(11_000);",
      "",
    ].join("\n"),
    "src/scheduler.test.ts": "import { scheduler } from 'node:timers/promises';\n\nawait scheduler.wait(15);\n",
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/kept.test.ts", line: 3, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/plain.test.ts", line: 1, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/plain.test.ts", line: 2, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/renamed.test.ts", line: 2, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/renamed.test.ts", line: 4, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/scheduler.test.ts", line: 1, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/scheduler.test.ts", line: 3, helper: "waitUntil or quietFor" },
    ],
  });
});

test("22.6 · a node:timers/promises import whose sleep is only injected, awaited at zero delay or marked as the behaviour under test is not a trip, and a tripping sleep imported from elsewhere trips only at its call, not at a timers/promises import it does not call", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/injected.test.ts": 'import { setTimeout as sleep } from "node:timers/promises";\nconst engine = start({ sleep });\n',
    "src/local.test.ts": [
      'import { setImmediate } from "node:timers/promises";',
      'import { delay } from "./delay.js";',
      "await delay(50);",
      "await setImmediate();",
      "",
    ].join("\n"),
    "src/under-test.test.ts": 'import { setTimeout as delay } from "node:timers/promises";\nawait delay(30); // the pause is the behaviour under test\n',
    "src/zero.test.ts": 'import { setTimeout as sleep } from "node:timers/promises";\nawait sleep(0);\n',
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [{ check: "hand-written-wait", file: "src/local.test.ts", line: 3, helper: "waitUntil or quietFor" }],
  });
});

test("22.6 · an added node:timers/promises import of setTimeout, renamed or not, or of scheduler, whose only sleeps the branch moved into its file, a new file or one origin/main already has, does not trip the hand-written wait check, at the import's line or the sleep's", (t: TestContext) => {
  const timers = (names: string) => `import { ${names} } from "node:timers/promises";`;
  const at = checkout(t, {
    "src/renamed.test.ts": [timers("setTimeout as pause"), "const first = 1;", "await pause(100);", "await pause(200);", ""].join("\n"),
    "src/unrenamed.test.ts": [timers("setTimeout"), "const second = 2;", "await setTimeout(300);", ""].join("\n"),
    "src/scheduler.test.ts": [timers("scheduler"), "const third = 3;", "await scheduler.wait(400);", ""].join("\n"),
    "src/other.test.ts": [timers("setTimeout as doze"), "const fourth = 4;", "await doze(500);", ""].join("\n"),
    "src/held.test.ts": "const held = 5;\n",
  });
  write(at, {
    "src/renamed.test.ts": [timers("setTimeout as pause"), "const first = 1;", ""].join("\n"),
    "src/unrenamed.test.ts": "const second = 2;\n",
    "src/scheduler.test.ts": "const third = 3;\n",
    "src/other.test.ts": "const fourth = 4;\n",
    "src/held.test.ts": [timers("setTimeout as nap"), "const held = 5;", "await nap(500);", ""].join("\n"),
    "src/renamed-split.test.ts": [timers("setTimeout as pause"), "const sixth = 6;", "await pause(100);", "await pause(200);", ""].join("\n"),
    "src/unrenamed-split.test.ts": [timers("setTimeout"), "const seventh = 7;", "await setTimeout(300);", ""].join("\n"),
    "src/scheduler-split.test.ts": [timers("scheduler as timer"), "const eighth = 8;", "await timer.wait(400);", ""].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

test("22.6 · an added node:timers/promises import that calls a sleep the branch newly adds, beside sleeps it moved there, trips the hand-written wait check at the import's line and at the new sleep only, the same call added twice with one removal being one new sleep; an import beside it whose only sleep was moved does not, and an added import whose sleep is on a line the branch does not add trips at the import's line only", (t: TestContext) => {
  const timers = (names: string) => `import { ${names} } from "node:timers/promises";`;
  const at = checkout(t, {
    "src/from.test.ts": [timers("setTimeout as pause"), "const first = 1;", "await pause(100);", "await pause(200);", "await pause(300);", "await pause(400);", ""].join("\n"),
    "src/old.test.ts": ["const kept = 1;", "await sleep(700);", ""].join("\n"),
  });
  write(at, {
    "src/from.test.ts": "const first = 1;\n",
    "src/after.test.ts": [timers("setTimeout"), "await setTimeout(900);", "await setTimeout(200);", ""].join("\n"),
    "src/apart.test.ts": [timers("setTimeout as pause"), timers("scheduler"), "await pause(300);", "await scheduler.wait(800);", ""].join("\n"),
    "src/old.test.ts": [timers("setTimeout as sleep"), "const kept = 1;", "await sleep(700);", ""].join("\n"),
    "src/shared.test.ts": [timers("scheduler, setTimeout as pause"), "await scheduler.wait(600);", "await pause(400);", ""].join("\n"),
    "src/twice.test.ts": [timers("setTimeout as nap"), "await nap(100);", "await nap(100);", ""].join("\n"),
  });
  git(at, "add", "-A");

  const trip = (file: string, line: number) => ({ check: "hand-written-wait", file, line, helper: "waitUntil or quietFor" });
  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      trip("src/after.test.ts", 1),
      trip("src/after.test.ts", 2),
      trip("src/apart.test.ts", 2),
      trip("src/apart.test.ts", 4),
      trip("src/old.test.ts", 1),
      trip("src/shared.test.ts", 1),
      trip("src/shared.test.ts", 2),
      trip("src/twice.test.ts", 1),
      trip("src/twice.test.ts", 3),
    ],
  });
});

test("22.5 · a test a branch adds or retitles in a story's package without a contract number leading its title trips the unnumbered test title check, naming it; kept, numbered, unreadable and package-less tests do not", (t: TestContext) => {
  const old = 'import { test } from "node:test";\ntest("adds", () => {});\ntest("1.1 · totals", () => {});\n';
  const at = checkout(t, {
    "packages/cart/package.json": "{}",
    "packages/cart/test/cart.test.ts": old,
    "packages/cart/src/cart.ts": "// base\n",
    "infra/host/host.test.mjs": "// base\n",
  });
  write(at, {
    "packages/cart/test/cart.test.ts": [
      old.trimEnd(),
      'test("1.1 · totals twice", () => {});',
      'test("totals twice", () => {});',
      'it("empties", () => {});',
      'test.skip("owner: 1.2 later", () => {});',
      "test(`2.3 · ${name} sums`, () => {});",
      "test(`${number} · ${title}`, () => {});",
      "test(TITLE, () => {});",
      'test("cart 1.4 · as the cart story", () => {});',
      'test("12.10 thing", () => {}); test("app setup 1.13 · as another story", () => {});',
      'test("1.x · not a number", () => {});',
      'test("2.5 · subtests", async (t) => { await t.test("one sub", () => {}); });',
      'const fixture = "test(\\"no number\\", () => {})";',
      'describe("a group", () => {});',
      "",
    ].join("\n"),
    "packages/cart/src/cart.ts": 'test("not a test file", () => {});\n',
    "infra/host/host.test.mjs": 'import { test } from "node:test";\ntest("restarts the host", () => {});\n',
    "loose.test.ts": 'test("at the root", () => {});\n',
  });
  git(at, "add", "-A");

  const found = graduatedChecks(at);

  assert.ok(found.ran);
  assert.deepEqual(found.trips.filter(({ check }) => check === "unnumbered-test-title"), [
    { check: "unnumbered-test-title", file: "packages/cart/test/cart.test.ts", line: 5, test: "totals twice" },
    { check: "unnumbered-test-title", file: "packages/cart/test/cart.test.ts", line: 6, test: "empties" },
    { check: "unnumbered-test-title", file: "packages/cart/test/cart.test.ts", line: 7, test: "owner: 1.2 later" },
    { check: "unnumbered-test-title", file: "packages/cart/test/cart.test.ts", line: 13, test: "1.x · not a number" },
  ]);
});

test("22.5 · an unnumbered title moved unchanged into another changed test file does not trip when its source file remains or is deleted, while a title the branch adds or retitles still trips", (t: TestContext) => {
  const kept = "packages/cart/test/kept.test.ts";
  const deleted = "packages/cart/test/deleted.test.ts";
  const fromKept = "packages/cart/test/split-kept.test.ts";
  const fromDeleted = "packages/cart/test/split-deleted.test.ts";
  const at = checkout(t, {
    "packages/cart/package.json": "{}",
    [kept]: [
      'import { test } from "node:test";',
      'test("moves from kept", () => {});',
      'test("before retitle", () => {});',
      'test("1.1 · stays", () => {});',
      "",
    ].join("\n"),
    [deleted]: 'import { test } from "node:test";\ntest("moves from deleted", () => {});\n',
  });
  git(at, "rm", "-q", deleted);
  write(at, {
    [kept]: [
      'import { test } from "node:test";',
      'test("after retitle", () => {});',
      'test("1.1 · stays", () => {});',
      'test("newly added", () => {});',
      "",
    ].join("\n"),
    [fromKept]: 'import { test } from "node:test";\ntest("moves from kept", () => {});\n',
    [fromDeleted]: 'import { test } from "node:test";\ntest("moves from deleted", () => {});\n',
  });
  git(at, "add", "-A");

  const found = graduatedChecks(at);

  assert.ok(found.ran);
  assert.deepEqual(found.trips.filter(({ check }) => check === "unnumbered-test-title"), [
    { check: "unnumbered-test-title", file: kept, line: 2, test: "after retitle" },
    { check: "unnumbered-test-title", file: kept, line: 4, test: "newly added" },
  ]);
});

test("22.5 · a committed split whose deleted source Git pairs with one destination as a rename does not trip unchanged unnumbered titles in the renamed destination or the other destination", (t: TestContext) => {
  const source = "packages/cart/test/source.test.ts";
  const renamed = "packages/cart/test/renamed.test.ts";
  const sibling = "packages/cart/test/sibling.test.ts";
  const at = checkout(t, {
    "packages/cart/package.json": "{}",
    [source]: [
      'import { test } from "node:test";',
      'test("stays in rename", () => {});',
      'test("1.1 · numbered", () => {});',
      "const first = 1;",
      "const second = 2;",
      'test("moves to sibling", () => {});',
      "",
    ].join("\n"),
  });
  git(at, "mv", source, renamed);
  write(at, {
    [renamed]: [
      'import { test } from "node:test";',
      'test("stays in rename", () => {});',
      'test("1.1 · numbered", () => {});',
      "const first = 1;",
      "const second = 2;",
      "",
    ].join("\n"),
    [sibling]: 'import { test } from "node:test";\ntest("moves to sibling", () => {});\n',
  });
  git(at, "add", "-A");
  git(at, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "split");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

test("22.7 · a DROP OWNED BY in a string a .query( call takes in a changed test file trips the unlocked role drop check at its line when unguarded, a retry wrapper around withTestClient and a same-file function taking no lock included; one in the arguments of changeSharedTables or of a same-file function whose body takes a LOCK TABLE or sets lock_timeout, or after a LOCK TABLE or lock_timeout earlier in its innermost block, does not", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/teardown.test.ts": [
      'import { withTestClient } from "@storytree/library/testing/pg";',
      'import { changeSharedTables } from "../testing/shared-tables.js";',
      'const cloud = "cloud_role";',
      "await despiteDeadlocks(() => withTestClient(async (client) => {",
      '  await client.query(`DROP OWNED BY "${cloud}"`);',
      '  await client.query("DELETE FROM trunks WHERE project = $1", [project]);',
      "}, TRUNKS_DATABASE));",
      'await waitUntil(() => withTestClient((client) => client.query(`DROP OWNED BY "${cloud}"`)), 2_000, "the role dropped");',
      "await changeSharedTables(TRUNKS_DATABASE, async (client) => {",
      '  await client.query(`DROP OWNED BY "${cloud}"`);',
      '  await client.query("ALTER TABLE trunks DISABLE ROW LEVEL SECURITY");',
      "});",
      "async function lockingTheLedger(client, then) {",
      '  await client.query("BEGIN");',
      '  await client.query("LOCK TABLE ledger IN ACCESS EXCLUSIVE MODE");',
      "  return then();",
      "}",
      "await withTestClient((client) => lockingTheLedger(client, async () => {",
      '  await client.query(`DROP OWNED BY "${cloud}"`);',
      "}));",
      "async function shortLocked(client, then) {",
      '  await client.query("SET lock_timeout = 100");',
      "  return then();",
      "}",
      'await withTestClient((client) => shortLocked(client, () => client.query(`DROP OWNED BY "${cloud}"`)));',
      "async function plainly(client, then) {",
      '  await client.query("BEGIN");',
      "  return then();",
      "}",
      "await withTestClient((client) => plainly(client, async () => {",
      '  await client.query(`DROP OWNED BY "${cloud}"`);',
      "}));",
      "await withTestClient(async (client) => {",
      '  await client.query("SET lock_timeout = 100");',
      '  await client.query(`DROP OWNED BY "${cloud}"`);',
      "});",
      "await withTestClient(async (client) => {",
      '  await client.query(`DROP OWNED BY "${cloud}"`);',
      '  await client.query("SET lock_timeout = 100");',
      "});",
      "await withTestClient(async (client) => {",
      '  await client.query("BEGIN");',
      '  await client.query("LOCK TABLE trunks, activity IN ACCESS EXCLUSIVE MODE");',
      '  await client.query(`DROP OWNED BY "${cloud}"`);',
      '  await client.query("COMMIT");',
      "});",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [5, 8, 31, 38].map((line) => ({ check: "unlocked-role-drop", file: "src/teardown.test.ts", line })),
  });
});

test("22.7 · a DROP OWNED BY in a comment, in a changed source file that is not a test file, or in a test file the branch does not change is not an unlocked role drop trip; an unguarded one in the same changed test file is", (t: TestContext) => {
  const unguarded = 'const cloud = "cloud_role";\nawait withTestClient(async (client) => {\n  await client.query(`DROP OWNED BY "${cloud}"`);\n});\n';
  const at = checkout(t, { "src/kept.test.ts": unguarded, "src/teardown.ts": "// base\n" });
  write(at, {
    "src/teardown.ts": unguarded,
    "src/comment.test.ts": [
      'const cloud = "cloud_role";',
      '// await client.query(`DROP OWNED BY "${cloud}"`);',
      '/* await withTestClient((client) => client.query("DROP OWNED BY cloud_role")); */',
      'await withTestClient((client) => client.query("SELECT 1")); // then DROP OWNED BY the role',
      'await withTestClient((client) => client.query(`DROP OWNED BY "${cloud}"`));',
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [{ check: "unlocked-role-drop", file: "src/comment.test.ts", line: 5 }],
  });
});

test("22.7 · a DROP OWNED BY in a string or template no .query( call takes, a fixture's text or SQL inside an outer string included, is not an unlocked role drop trip; one a .query( call takes is", (t: TestContext) => {
  const at = checkout(t, { "src/base.test.ts": "// base\n" });
  write(at, {
    "src/fixture.test.ts": [
      'const cloud = "cloud_role";',
      'const teardown = `DROP OWNED BY "${cloud}"`;',
      'const script = \'await client.query("DROP OWNED BY cloud_role");\';',
      'write(at, { "a.test.ts": "await withTestClient((client) => client.query(\'DROP OWNED BY cloud_role\'));" });',
      'await withTestClient((client) => client.query(`DROP OWNED BY "${cloud}"`));',
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [{ check: "unlocked-role-drop", file: "src/fixture.test.ts", line: 5 }],
  });
});

test("22.8 · in a changed source file that is not a test file, each added line keeping a Postgres client under a name (new Client(, new pg.Client(, or an awaited .connect() assigned, in a function or an arrow) trips the unlistened Postgres client check when its innermost function never calls that name's .on( or .once( with \"error\", a listener for another event, for another client or in another function included; one whose function listens for \"error\" before or after its connect does not (escape_a00674eb02b5)", (t: TestContext) => {
  const at = checkout(t, { "src/base.ts": "// base\n" });
  write(at, {
    "src/db.ts": [
      'import pg from "pg";',
      'import { Client } from "pg";',
      "async function bare(url) {",
      "  const client = new Client({ connectionString: url });",
      "  await client.connect();",
      "  return client;",
      "}",
      "async function namespaced(url) {",
      "  let db = new pg.Client(url);",
      '  db.on("end", () => {});',
      "  await db.connect();",
      "}",
      "async function pooled(pool) {",
      "  const held = await pool.connect();",
      "  try {",
      '    return await held.query("SELECT 1");',
      "  } finally {",
      "    held.release();",
      "  }",
      "}",
      "async function listenedFirst(url) {",
      "  const client = new pg.Client(url);",
      '  client.on("error", () => {});',
      "  await client.connect();",
      "}",
      "async function listenedAfterConnect(url) {",
      "  var client = new Client(url);",
      "  await client.connect();",
      "  client.on('error', () => {});",
      "}",
      "async function onceFromPool(pool) {",
      "  const held = await pool.connect();",
      '  held.once("error", (error) => console.error(error));',
      "  held.release();",
      "}",
      "async function twoClients(url) {",
      "  const client = new Client(url);",
      "  const other = new Client(url);",
      '  other.on("error", () => {});',
      "  await Promise.all([client.connect(), other.connect()]);",
      "}",
      "async function first(url) {",
      "  const client = new Client(url);",
      "  await client.connect();",
      "}",
      "function second(client) {",
      '  client.on("error", () => {});',
      "}",
      "const viaArrow = async (pool) => {",
      "  const held = await pool.connect();",
      "  return held;",
      "};",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [4, 9, 14, 37, 43, 50].map((line) => ({ check: "unlistened-pg-client", file: "src/db.ts", line })),
  });
});

const CIRCLE_HEAD = [
  "import { readFileSync } from \"node:fs\";",
  "import path from \"node:path\";",
  "import { fileURLToPath } from \"node:url\";",
  "",
  "import { connectionString } from \"@storytree/library\";",
  "import { locateLibrary } from \"@storytree/project-and-caller\";",
  "import pg from \"pg\";",
  "",
  "const GRANTS = path.join(path.dirname(fileURLToPath(import.meta.url)), \"..\", \"box\", \"project-library-grants.sql\");",
  "const GONE = new Set([\"3D000\", \"42P01\", \"57P01\"]);",
  "",
  "export interface CircleOptions {",
  "  readonly url: string;",
  "  readonly factory: string;",
  "  readonly role?: string;",
  "  readonly log: (line: string) => void;",
  "}",
  "",
  "export function libraryUrl(home?: string): string {",
  "  const where = locateLibrary(home === undefined ? {} : { home });",
  "  if (!where.found) throw new Error(where.message);",
  "  const before = process.env.STORYTREE_HOME;",
  "  if (home !== undefined) process.env.STORYTREE_HOME = home;",
  "  try {",
  "    return connectionString(where.connect);",
  "  } finally {",
  "    if (before === undefined) delete process.env.STORYTREE_HOME;",
  "    else process.env.STORYTREE_HOME = before;",
  "  }",
  "}",
  "",
  "async function onDatabase<T>(url: string, database: string, work: (client: pg.Client) => Promise<T>): Promise<T> {",
];

test("22.8 · the escape's own instance: voice's circle.ts before 794d120, whose onDatabase makes a pg.Client and never listens for its errors, trips the unlistened Postgres client check at its new pg.Client line, and the fixed onDatabase, listening with client.on(\"error\" before its connect, trips nothing (escape_a00674eb02b5)", (t: TestContext) => {
  const at = checkout(t, { "plugins/voice/package.json": "{}\n" });
  write(at, {
    "plugins/voice/src/circle.ts": [
      ...CIRCLE_HEAD,
      "  const at = new URL(url);",
      "  at.pathname = `/${encodeURIComponent(database)}`;",
      "  const client = new pg.Client({ connectionString: at.href });",
      "  await client.connect();",
      "  try {",
      "    return await work(client);",
      "  } finally {",
      "    await client.end();",
      "  }",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");
  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unlistened-pg-client", file: "plugins/voice/src/circle.ts", line: 35 }] });

  write(at, {
    "plugins/voice/src/circle.ts": [
      ...CIRCLE_HEAD,
      "  const at = new URL(url);",
      "  at.pathname = `/${encodeURIComponent(database)}`;",
      "  const client = new pg.Client({ connectionString: at.href });",
      "  let lost: Error | undefined;",
      "  client.on(\"error\", (error) => {",
      "    lost ??= error;",
      "  });",
      "  await client.connect();",
      "  try {",
      "    return await work(client);",
      "  } catch (error) {",
      "    throw lost ?? error;",
      "  } finally {",
      "    await client.end();",
      "  }",
      "}",
      "",
    ].join("\n"),
  });
  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

test("22.8 · a Postgres client written in a comment or a string, or on a line origin/main already has in a file the branch changes elsewhere, is not an unlistened Postgres client trip; an unlistened one the branch adds, in that file or in a test file, is (escape_a00674eb02b5)", (t: TestContext) => {
  const kept = [
    'import { Client } from "pg";',
    "async function kept(url) {",
    "  const client = new Client(url);",
    "  await client.connect();",
    "  return client;",
    "}",
  ];
  const at = checkout(t, { "src/kept.ts": [...kept, ""].join("\n") });
  write(at, {
    "src/kept.ts": [
      ...kept,
      "async function added(url) {",
      "  const fresh = new Client(url);",
      "  await fresh.connect();",
      "  return fresh;",
      "}",
      "",
    ].join("\n"),
    "src/written.test.ts": [
      'import { Client } from "pg";',
      "async function written(url, pool) {",
      "  // const client = new Client(url);",
      "  /* const held = await pool.connect(); */",
      '  const script = "const client = new Client(url);";',
      "  const fixture = `const held = await pool.connect();`;",
      "  const client = new Client(url);",
      "  await client.connect();",
      "  return [script, fixture, client];",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "unlistened-pg-client", file: "src/kept.ts", line: 8 },
      { check: "unlistened-pg-client", file: "src/written.test.ts", line: 7 },
    ],
  });
});

test("22.8 · an unlistened Postgres client construction line the branch only moves into another file, its whitespace and comments changed, does not trip; one removed line answers one added line, and a genuinely new client still trips (escape_a00674eb02b5)", (t: TestContext) => {
  const source = "src/source.ts";
  const split = "src/split.ts";
  const at = checkout(t, {
    [source]: [
      'import { Client } from "pg";',
      "export async function old(url) {",
      "  const client = new Client(url);",
      "  await client.connect();",
      "}",
      "",
    ].join("\n"),
  });
  write(at, {
    [source]: [
      'import { Client } from "pg";',
      "export async function old(url) {",
      "  return url;",
      "}",
      "",
    ].join("\n"),
    [split]: [
      'import { Client } from "pg";',
      "async function moved(url) {",
      "  const client = new Client( url ); // moved",
      "  await client.connect();",
      "}",
      "async function duplicated(url) {",
      "  const client = new Client(url);",
      "  await client.connect();",
      "}",
      "async function added(url) {",
      "  const fresh = new Client({ connectionString: url });",
      "  await fresh.connect();",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "unlistened-pg-client", file: split, line: 7 },
      { check: "unlistened-pg-client", file: split, line: 11 },
    ],
  });
});

test("22.8 · a Client bound from pg trips the unlistened Postgres client check by a named import under another name, destructured from pg's default import, or as new <pg's import>.Client( from a namespace or default import of any name; a Client bound from another package (voice's MCP SDK client beside a pg import) and a client kept in a file that imports no pg do not (escape_a00674eb02b5)", (t: TestContext) => {
  const at = checkout(t, { "src/base.ts": "// base\n" });
  write(at, {
    "src/renamed.ts": [
      'import { Client as PgClient } from "pg";',
      "async function renamed(url) {",
      "  const client = new PgClient(url);",
      "  await client.connect();",
      "}",
      "",
    ].join("\n"),
    "src/destructured.ts": [
      'import pg from "pg";',
      "const { Client } = pg;",
      "async function destructured(url) {",
      "  const client = new Client(url);",
      "  await client.connect();",
      "}",
      "",
    ].join("\n"),
    "src/dollar.ts": [
      'import pg$ from "pg";',
      "import {",
      "  Client as Pg$,",
      '} from "pg";',
      "async function listened(url) {",
      "  const db$ = new Pg$(url);",
      '  db$.on("error", () => {});',
      "  const other$ = new pg$.Client(url);",
      '  other$.once("error", () => {});',
      "}",
      "async function named(url) {",
      "  const db$ = new Pg$(url);",
      "}",
      "async function whole(url) {",
      "  const db$ = new pg$.Client(url);",
      "}",
      "",
    ].join("\n"),
    "src/star.ts": [
      'import * as pg from "pg";',
      "async function star(url) {",
      "  const client = new pg.Client(url);",
      "  await client.connect();",
      "}",
      "",
    ].join("\n"),
    "src/postgres.ts": [
      'import postgres from "pg";',
      "async function named(url) {",
      "  const client = new postgres.Client(url);",
      "  await client.connect();",
      "}",
      "",
    ].join("\n"),
    "src/mcp.test.ts": [
      'import pg from "pg";',
      'import { Client } from "@modelcontextprotocol/client";',
      'import { InMemoryTransport } from "@modelcontextprotocol/server";',
      "async function talks(server) {",
      "  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();",
      "  await server.connect(serverSide);",
      '  const client = new Client({ name: "voice-test", version: "0.0.1" });',
      "  await client.connect(clientSide);",
      "  return client;",
      "}",
      "",
    ].join("\n"),
    "src/nopg.ts": [
      'import { Client } from "./client.js";',
      'import * as sql from "./sql.js";',
      "async function opens(url, pool) {",
      "  const client = new Client(url);",
      "  const db = new sql.Client(url);",
      "  const held = await pool.connect();",
      "  return [client, db, held];",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "unlistened-pg-client", file: "src/destructured.ts", line: 4 },
      { check: "unlistened-pg-client", file: "src/dollar.ts", line: 12 },
      { check: "unlistened-pg-client", file: "src/dollar.ts", line: 15 },
      { check: "unlistened-pg-client", file: "src/postgres.ts", line: 3 },
      { check: "unlistened-pg-client", file: "src/renamed.ts", line: 3 },
      { check: "unlistened-pg-client", file: "src/star.ts", line: 3 },
    ],
  });
});

test("22.8 · a client kept in a class method, static or with a TypeScript return type included, or in an object literal's method trips the unlistened Postgres client check when only a sibling method calls that name's .on( or .once( with \"error\"; one whose own method listens for \"error\" does not (escape_a00674eb02b5)", (t: TestContext) => {
  const at = checkout(t, { "src/base.ts": "// base\n" });
  write(at, {
    "src/store.ts": [
      'import pg from "pg";',
      "class Store {",
      "  static async open(url) {",
      "    const client = new pg.Client(url);",
      "    await client.connect();",
      "  }",
      "  async listened(url) {",
      "    const client = new pg.Client(url);",
      '    client.on("error", () => {});',
      "    await client.connect();",
      "  }",
      "}",
      "const store = {",
      "  async open(pool) {",
      "    const held = await pool.connect();",
      "    return held;",
      "  },",
      "  watch(held) {",
      '    held.on("error", () => {});',
      "  },",
      "  async listened(pool) {",
      "    const held = await pool.connect();",
      '    held.once("error", () => {});',
      "    return held;",
      "  },",
      "};",
      "class Typed {",
      "  async open(url: string): Promise<void> {",
      "    const client = new pg.Client(url);",
      "    await client.connect();",
      "  }",
      "  query(url: string): Promise<number> {",
      "    const client = new pg.Client(url);",
      "    return client.connect().then(() => 1);",
      "  }",
      "  watch(client: pg.Client): void {",
      '    client.on("error", () => {});',
      "  }",
      "}",
      "class Accessors {",
      "  static async *rows(url) {",
      "    const client = new pg.Client(url);",
      "    yield client.connect();",
      "  }",
      "  get db() {",
      "    const client = new pg.Client(this.url);",
      "    return client;",
      "  }",
      "  set target(url) {",
      "    const client = new pg.Client(url);",
      "    this.held = client;",
      "  }",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [4, 15, 29, 33, 42, 46, 50].map((line) => ({ check: "unlistened-pg-client", file: "src/store.ts", line })),
  });
});

test("22.9 · an added line calling, with an arrow or a function expression among its arguments, a same-file helper declared with function or assigned to a const or a let whose Postgres client has no error listener trips the unlistened Postgres client check at the call's line, the helper's own line on origin/main not; a call to a helper that listens for \"error\", one passing no function, one to an imported function, one in a comment or a string, and a call line origin/main already has do not (escape_a00674eb02b5)", (t: TestContext) => {
  const helpers = [
    'import pg from "pg";',
    'import { withImported } from "./elsewhere.js";',
    "async function withClient(url, use) {",
    "  const client = new pg.Client({ connectionString: url });",
    "  await client.connect();",
    "  try {",
    "    return await use(client);",
    "  } finally {",
    "    await client.end();",
    "  }",
    "}",
    "const withArrow = async (url, use) => {",
    "  const client = new pg.Client(url);",
    "  await client.connect();",
    "  return use(client);",
    "};",
    "let withLet = function (url, use) {",
    "  const client = new pg.Client(url);",
    "  return client.connect().then(() => use(client));",
    "};",
    "async function withListened(url, use) {",
    "  const client = new pg.Client(url);",
    '  client.on("error", () => {});',
    "  await client.connect();",
    "  return use(client);",
    "}",
    "async function onBase(url) {",
    '  await withClient(url, async (admin) => admin.query("SELECT 1"));',
    "}",
  ];
  const streams = [
    'import pg from "pg";',
    "async function* withStream(url, use) {",
    "  const client = new pg.Client(url);",
    "  yield await use(client);",
    "}",
  ];
  const at = checkout(t, { "src/helpers.ts": [...helpers, ""].join("\n"), "src/streams.ts": [...streams, ""].join("\n") });
  write(at, {
    "src/streams.ts": [...streams, 'withStream(url, async (admin) => admin.query("SELECT 9"));', ""].join("\n"),
    "src/helpers.ts": [
      ...helpers,
      "export async function added(url) {",
      "  await withClient(url, async (admin) => {",
      '    await admin.query("SELECT 2");',
      "  });",
      '  await withArrow(url, async function (db) { return db.query("SELECT 3"); });',
      '  await withLet(url, (c) => c.query("SELECT 4"));',
      '  await withListened(url, async (admin) => admin.query("SELECT 5"));',
      "  await withClient(url, 30_000);",
      '  await withImported(url, async (admin) => admin.query("SELECT 6"));',
      '  // await withClient(url, async (admin) => admin.query("SELECT 7"));',
      "  const text = 'await withArrow(url, async (db) => db.query(\"SELECT 8\"))';",
      "  return text;",
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      ...[31, 34, 35].map((line) => ({ check: "unlistened-pg-client", file: "src/helpers.ts", line })),
      { check: "unlistened-pg-client", file: "src/streams.ts", line: 6 },
    ],
  });
});

const SERVER_HEAD = [
  "import { setTimeout as sleep } from \"node:timers/promises\";",
  "",
  "import pg from \"pg\";",
  "",
  "async function provisionClient(installation: Installation, client: SignIn, port: number, log: (message: string) => void): Promise<void> {",
  "  const role = quoteIdentifier(client.user);",
  "  const handOver: string[] = await withClient(connectionUrl(installation, port), async (admin) => {",
  "    const exists = (await admin.query(\"SELECT 1 FROM pg_roles WHERE rolname = $1\", [client.user])).rows.length > 0;",
  "    const invalid = (await admin.query<{ datname: string }>(\"SELECT datname FROM pg_database WHERE datconnlimit = -2 ORDER BY datname\")).rows.map((row) => row.datname);",
  "    if (invalid.length > 0) log(`dropping ${invalid.length === 1 ? \"a database\" : \"databases\"} an interrupted run left invalid: ${invalid.join(\", \")}`);",
  "    for (const database of invalid) await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(database)}`);",
  "    if (!exists) log(`making the role ${client.user}, which clients sign in as`);",
  "    await admin.query(`${exists ? \"ALTER\" : \"CREATE\"} ROLE ${role} WITH LOGIN CREATEDB NOSUPERUSER NOCREATEROLE NOREPLICATION NOBYPASSRLS ` +",
  "      `PASSWORD '${scramVerifier(client.password)}'`);",
  "    const { rows } = await admin.query<{ datname: string }>(",
  "      \"SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn AND datdba <> (SELECT oid FROM pg_roles WHERE rolname = $1) ORDER BY datname\",",
  "      [client.user],",
  "    );",
  "    return rows.map((row) => row.datname);",
  "  });",
  "  for (const database of handOver) {",
  "    log(`handing the database ${database} to ${client.user}`);",
  "    await withClient(connectionUrl(installation, port, database), async (admin) => {",
  "      await admin.query(handOverObjects(role));",
  "      await admin.query(`ALTER DATABASE ${quoteIdentifier(database)} OWNER TO ${role}`);",
  "    });",
  "  }",
  "}",
  "",
  "async function withClient<T>(url: string, use: (client: pg.Client) => Promise<T>): Promise<T> {",
  "  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 30_000 });",
];

const SERVER_WITH_CLIENT_REST = [
  "  await client.connect();",
  "  try {",
  "    return await use(client);",
  "  } finally {",
  "    await client.end();",
  "  }",
  "}",
  "",
];

const SERVER_TAIL = [
  "function quoteIdentifier(name: string): string {",
  "  return `\"${name.replaceAll('\"', '\"\"')}\"`;",
  "}",
  "",
];

const WAIT_FOR_NO_OTHER_CLIENTS = [
  "export async function waitForNoOtherClients(url: string, timeoutMs = 10_000): Promise<void> {",
  "  await withClient(url, async (client) => {",
  "    const deadline = Date.now() + timeoutMs;",
  "    for (;;) {",
  "      const { rows } = await client.query<{ others: number }>(",
  "        \"SELECT count(*)::int AS others FROM pg_stat_activity WHERE datname = current_database() AND application_name = current_setting('application_name') AND pid <> pg_backend_pid()\",",
  "      );",
  "      if (rows[0]!.others === 0) return;",
  "      if (Date.now() > deadline) throw new Error(`other clients are still on the server after ${timeoutMs} ms`);",
  "      await sleep(100);",
  "    }",
  "  });",
  "}",
  "",
];

test("22.9 · the drill's own instance: drill_9cb5de963622's waitForNoOtherClients added to local-postgres's server.ts as at storytree e73f6ec5, polling the server's activity view inside withClient's callback, trips the unlistened Postgres client check exactly once, at its withClient call line, and with withClient listening with client.on(\"error\" it trips nothing (escape_a00674eb02b5)", (t: TestContext) => {
  const file = "packages/local-postgres/src/server.ts";
  const at = checkout(t, { [file]: [...SERVER_HEAD, ...SERVER_WITH_CLIENT_REST, ...SERVER_TAIL].join("\n") });
  write(at, { [file]: [...SERVER_HEAD, ...SERVER_WITH_CLIENT_REST, ...WAIT_FOR_NO_OTHER_CLIENTS, ...SERVER_TAIL].join("\n") });
  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unlistened-pg-client", file, line: 41 }] });

  write(at, {
    [file]: [...SERVER_HEAD, '  client.on("error", () => {});', ...SERVER_WITH_CLIENT_REST, ...WAIT_FOR_NO_OTHER_CLIENTS, ...SERVER_TAIL].join("\n"),
  });
  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

const PROOF = [
  "export async function run(page) {",
  "  const steady = async () => {",
  "    for (let rest = 0; rest < 60; rest++) {",
  "      await page.waitForTimeout(250);",
  "    }",
  "  };",
  "  const hold = async (key, ms) => {",
  "    await page.keyboard.down(key);",
  "    await page.waitForTimeout(ms);",
  "    await page.keyboard.up(key);",
  "    return steady();",
  "  };",
  "  for (let step = 1; step <= 8; step++) {",
  "    await page.mouse.move(step, step);",
  "    await page.waitForTimeout(40);",
  "  }",
  "}",
  "",
];

test("22.10 · a tracked testing/ script the branch adds, committed or not, trips the hand-written wait check on an awaited waitForTimeout: a polling loop at its loop line naming waitUntil, a bare sleep naming waitUntil or quietFor; a .test file's awaited waitForTimeout trips the same way", (t: TestContext) => {
  const at = checkout(t, { "packages/forest/testing/view/old.mjs": "// base\n", "src/a.test.ts": "// base\n" });
  write(at, {
    "packages/forest/testing/view/sheet-navigation/proof.mjs": PROOF.join("\n"),
    "src/a.test.ts": [
      "await page.waitForTimeout(250);",
      "for (let rest = 0; rest < 60; rest++) {",
      "  await page.waitForTimeout(250);",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");
  git(at, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "branch");
  write(at, { "packages/forest/testing/capture.mjs": "await page.waitForTimeout(500);\n" });
  git(at, "add", "--", "packages/forest/testing/capture.mjs");

  const found = graduatedChecks(at);

  assert.deepEqual(found, {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "packages/forest/testing/capture.mjs", line: 1, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "packages/forest/testing/view/sheet-navigation/proof.mjs", line: 3, helper: "waitUntil" },
      { check: "hand-written-wait", file: "packages/forest/testing/view/sheet-navigation/proof.mjs", line: 9, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "packages/forest/testing/view/sheet-navigation/proof.mjs", line: 13, helper: "waitUntil" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 1, helper: "waitUntil or quietFor" },
      { check: "hand-written-wait", file: "src/a.test.ts", line: 2, helper: "waitUntil" },
    ],
  });
});

test("22.10 · a waitForTimeout of zero, one not awaited, one in a string, template or comment, one marked as the behaviour under test, a script under testing/ that starts with a shebang, and a script in a folder only named like testing/ are not hand-written wait trips", (t: TestContext) => {
  const at = checkout(t, { "src/a.test.ts": "// base\n" });
  const exempt = [
    "await page.waitForTimeout(0);",
    "page.waitForTimeout(50);",
    "const nap = page.waitForTimeout(50);",
    "const pause = (ms) => page.waitForTimeout(ms);",
    'const text = "await page.waitForTimeout(100)";',
    "const child = `await page.waitForTimeout(100)`;",
    "// await page.waitForTimeout(100);",
    "/* await page.waitForTimeout(100); */",
    "await page.waitForTimeout(30); // the pause is the behaviour under test",
    "",
  ];
  write(at, {
    "packages/forest/testing/proof.mjs": exempt.join("\n"),
    "src/a.test.ts": exempt.join("\n"),
    "packages/forest/testing/spawned.mjs": "#!/usr/bin/env node\nawait page.waitForTimeout(50);\n",
    "packages/forest/contesting/proof.mjs": "await page.waitForTimeout(50);\n",
    "packages/forest/testing-tools/proof.mjs": "await page.waitForTimeout(50);\n",
    "packages/forest/src/proof.mjs": "await page.waitForTimeout(50);\n",
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

test("22.10 · in a testing/ script origin/main already has, only the lines the branch adds trip the hand-written wait check, at their line in the changed file", (t: TestContext) => {
  const base = ["const steady = async () => {", "  for (let rest = 0; rest < 60; rest++) {", "    await page.waitForTimeout(250);", "  }", "};", "await page.waitForTimeout(100);", ""];
  const at = checkout(t, { "packages/forest/testing/proof.mjs": base.join("\n") });
  write(at, { "packages/forest/testing/proof.mjs": [...base.slice(0, 5), "await page.waitForTimeout(40);", ...base.slice(5)].join("\n") });

  const found = graduatedChecks(at);

  assert.deepEqual(found, {
    ran: true,
    trips: [{ check: "hand-written-wait", file: "packages/forest/testing/proof.mjs", line: 6, helper: "waitUntil or quietFor" }],
  });
});

test("22.10 · a changed helper in a testing/ folder a src/ folder holds, however deep, has no hand-written wait trip for its polling loop or waitForTimeout; the same lines in a testing/ folder outside src/ trip", (t: TestContext) => {
  const at = checkout(t, { "packages/x/src/index.ts": "// base\n" });
  const retry = ["export async function retry(page) {", "  for (let attempt = 0; attempt < 20; attempt++) {", "    await page.waitForTimeout(50);", "  }", "}", ""].join("\n");
  write(at, {
    "packages/x/src/testing/drop.ts": retry,
    "packages/x/src/lib/testing/wait.ts": retry,
    "packages/x/testing/proof.mjs": retry,
  });
  git(at, "add", "-A");

  const found = graduatedChecks(at);

  assert.deepEqual(found, {
    ran: true,
    trips: [{ check: "hand-written-wait", file: "packages/x/testing/proof.mjs", line: 2, helper: "waitUntil" }],
  });
});

test("22.19 · the leak's own instance: session-manager's src/testing/private-home.ts as at f9a0c9d, removing its mkdtemp home by rmSync in a process exit handler, trips the hand-written wait check at line 8 naming removeTemp; the same helper removing it through removeTemp trips nothing", (t: TestContext) => {
  const file = "factory/plugins/session-manager/src/testing/private-home.ts";
  const head = [
    'import os from "node:os";',
    'import path from "node:path";',
  ];
  const home = [
    "",
    'const home = mkdtempSync(path.join(os.tmpdir(), "session-manager-home-"));',
    "process.env.HOME = home;",
    "process.env.USERPROFILE = home;",
  ];
  const at = checkout(t, { "factory/plugins/session-manager/src/index.ts": "// base\n" });
  write(at, { [file]: ['import { mkdtempSync, rmSync } from "node:fs";', ...head, ...home, 'process.on("exit", () => rmSync(home, { recursive: true, force: true }));', ""].join("\n") });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "hand-written-wait", file, line: 8, helper: "removeTemp" }] });

  write(at, {
    [file]: ['import { mkdtempSync } from "node:fs";', ...head, 'import { after } from "node:test";', 'import { removeTemp } from "@storytree/test-waits";', ...home, "after(() => removeTemp(home));", ""].join("\n"),
  });

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

test("22.19 · in a changed helper under a testing/ folder a src/ folder holds, however deep, an rm, rmSync, rmdir or rmdirSync of a folder the file made with mkdtemp trips the hand-written wait check at its line naming removeTemp; another removal, a removeTemp call, one marked as under test or in a string or comment, a helper starting with a shebang, and a file under src/ that no testing/ folder holds are not trips", (t: TestContext) => {
  const at = checkout(t, { "packages/x/src/index.ts": "// base\n" });
  const leak = ['const home = mkdtempSync(path.join(tmpdir(), "h-"));', 'process.on("exit", () => rmSync(home, { recursive: true, force: true }));', ""].join("\n");
  write(at, {
    "packages/x/src/lib/testing/deep/home.mjs": leak,
    "packages/x/src/testing/removals.ts": [
      'const made = mkdtempSync(path.join(tmpdir(), "a-"));',
      'const real = realpathSync(mkdtempSync(path.join(tmpdir(), "b-")));',
      'process.once("exit", () => rmSync(made, { recursive: true, force: true }));',
      "export async function dispose(t) {",
      "  t.after(() => rmdirSync(real));",
      '  const work = await mkdtemp(path.join(tmpdir(), "c-"));',
      "  try {",
      "    await run(work);",
      "  } finally {",
      "    await rm(work, { recursive: true, force: true });",
      "  }",
      "  await rmdir(work);",
      '  await rm(await mkdtemp(path.join(tmpdir(), "d-")), { recursive: true });',
      '  rmSync(path.join(made, "inside"), { recursive: true, force: true });',
      "  rmSync(other);",
      "  await removeTemp(made);",
      "  rmSync(made); // the removal is the behaviour under test",
      "  const child = `rmSync(made, { recursive: true })`;",
      '  const text = "rmSync(made)";',
      "  // rmSync(made);",
      "  /* rmSync(made); */",
      "}",
      "",
    ].join("\n"),
    "packages/x/src/testing/spawned.mjs": `#!/usr/bin/env node\n${leak}`,
    "packages/x/src/home.ts": leak,
    "packages/x/src/testing.ts": leak,
    "packages/x/src/testing-tools/home.ts": leak,
    "packages/x/src/contesting/home.ts": leak,
    "src/testing/at-root.js": leak,
  });
  git(at, "add", "-A");

  const trip = (file: string, line: number) => ({ check: "hand-written-wait", file, line, helper: "removeTemp" });
  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      trip("packages/x/src/lib/testing/deep/home.mjs", 2),
      ...[3, 5, 10, 12, 13].map((line) => trip("packages/x/src/testing/removals.ts", line)),
      trip("src/testing/at-root.js", 2),
    ],
  });
});

test("22.19 · in a src/testing/ helper a bare sleep, a polling loop or a timers/promises import its sleep calls is not a hand-written wait trip, and one sharing a line with a removal of the helper's mkdtemp folder, before or after it, leaves that line's trip naming removeTemp; a .test file under src/testing/ still trips on its sleep", (t: TestContext) => {
  const at = checkout(t, { "src/index.ts": "// base\n" });
  write(at, {
    "src/testing/helper.test.ts": "await delay(5);\n",
    "src/testing/waits.ts": [
      'import { mkdtempSync, rmSync } from "node:fs";',
      'import { setTimeout as pause } from "node:timers/promises";',
      'const dir = mkdtempSync("w-");',
      "export async function retry(page, ready, cell) {",
      "  await pause(100);",
      "  await delay(50);",
      "  await new Promise((resolve) => setTimeout(resolve, 20));",
      "  Atomics.wait(cell, 0, 0, 25);",
      "  while (!ready()) await sleep(5);",
      "  while (!ready()) await new Promise((resolve) => setImmediate(resolve));",
      "  for (let attempt = 0; attempt < 20; attempt++) {",
      "    rmSync(dir, { recursive: true, force: true });",
      "    await page.waitForTimeout(50);",
      "  }",
      "  await delay(10); rmSync(dir);",
      "  rmSync(dir); await delay(10);",
      "  rmSync(dir); await pause(10);",
      "  while (!ready()) await sleep(5); rmSync(dir);",
      "  rmSync(dir); while (!ready()) await sleep(5);",
      "  Atomics.wait(cell, 0, 0, 25); rmSync(dir);",
      "  rmSync(dir); Atomics.wait(cell, 0, 0, 25);",
      "}",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "hand-written-wait", file: "src/testing/helper.test.ts", line: 1, helper: "waitUntil or quietFor" },
      ...[12, 15, 16, 17, 18, 19, 20, 21].map((line) => ({ check: "hand-written-wait", file: "src/testing/waits.ts", line, helper: "removeTemp" })),
    ],
  });
});

test("22.19 · in src/testing/ helpers only the removals the branch adds trip the hand-written wait check: not one origin/main already has, one a file rename carries, or one the branch moves in from a test file, while a second added for one removed trips; a committed and a staged helper trip, an untracked one does not", (t: TestContext) => {
  const made = ['import { mkdtempSync, rmSync } from "node:fs";', 'const dir = mkdtempSync("m-");'];
  const remove = "t.after(() => rmSync(dir, { recursive: true, force: true }));";
  const at = checkout(t, {
    "src/big.test.ts": [...made, "const first = 1;", remove, remove, ""].join("\n"),
    "src/testing/home.ts": [...made, "const kept = 1;", remove, ""].join("\n"),
    "src/testing/was.ts": [...made, "const second = 2;", "const third = 3;", "process.on(\"exit\", () => rmdirSync(dir));", ""].join("\n"),
  });
  git(at, "mv", "src/testing/was.ts", "src/testing/renamed.ts");
  write(at, {
    "src/big.test.ts": [...made, "const first = 1;", ""].join("\n"),
    "src/testing/home.ts": [...made, "const kept = 1;", remove, "await rm(dir, { recursive: true });", ""].join("\n"),
    "src/testing/moved.ts": [...made, "const fourth = 4;", remove, ""].join("\n"),
    "src/testing/renamed.ts": [...made, "const second = 2;", "const third = 3;", "process.on(\"exit\", () => rmdirSync(dir));", "await rmdir(dir);", ""].join("\n"),
    "src/testing/twice.ts": [...made, remove, remove, ""].join("\n"),
  });
  git(at, "add", "-A");
  git(at, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "branch");
  write(at, { "src/testing/staged.ts": [...made, "process.on(\"exit\", () => rmdirSync(dir));", ""].join("\n") });
  git(at, "add", "--", "src/testing/staged.ts");
  write(at, { "src/testing/untracked.ts": [...made, "process.on(\"exit\", () => rmSync(dir));", ""].join("\n") });

  const trip = (file: string, line: number) => ({ check: "hand-written-wait", file, line, helper: "removeTemp" });
  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      trip("src/testing/home.ts", 5),
      trip("src/testing/renamed.ts", 6),
      trip("src/testing/staged.ts", 3),
      trip("src/testing/twice.ts", 4),
    ],
  });
});

test("22.19 · in a src/testing/ helper a removal the branch only moves in from a test file stays exempt when its line also gains a new sleep, before or after it, while a new removal, on a line of its own or beside a moved one, trips naming removeTemp; in a .test file such a line still trips for its sleep", (t: TestContext) => {
  const made = ['import { mkdtempSync, rmSync } from "node:fs";', 'const dir = mkdtempSync("m-");'];
  const remove = "rmSync(dir, { recursive: true, force: true });";
  const removeLater = "await rm(dir, { recursive: true });";
  const at = checkout(t, {
    "src/big.test.ts": [...made, remove, removeLater, "await rmdir(dir);", ""].join("\n"),
    "src/old.test.ts": [...made, "rmdirSync(dir);", ""].join("\n"),
  });
  write(at, {
    "src/big.test.ts": [...made, ""].join("\n"),
    "src/old.test.ts": [...made, ""].join("\n"),
    "src/split.test.ts": [...made, "rmdirSync(dir); await delay(10);", ""].join("\n"),
    "src/testing/home.ts": [
      ...made,
      `${remove} await delay(10);`,
      `await page.waitForTimeout(250); ${removeLater}`,
      `${remove} await delay(20);`,
      `await delay(30); ${removeLater}`,
      "await rmdir(dir); rmSync(dir); await delay(40);",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  const trip = (file: string, line: number, helper: string) => ({ check: "hand-written-wait", file, line, helper });
  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      trip("src/split.test.ts", 3, "waitUntil or quietFor"),
      trip("src/testing/home.ts", 5, "removeTemp"),
      trip("src/testing/home.ts", 6, "removeTemp"),
      trip("src/testing/home.ts", 7, "removeTemp"),
    ],
  });
});

const FORCED_EXIT = "setTimeout(() => process.exit(), 5000).unref();";

test("22.11 · a changed test file launching a browser through Playwright, by chromium, firefox or webkit .launch(, .launchServer( or .launchPersistentContext(, trips the unbounded browser file check at each launch line when only a close or a kill ends the browser; a connect to a launched server is not a launch (escape_0e086c8a3aca)", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  write(at, {
    "src/browser.test.ts": [
      'import { after, test } from "node:test";',
      'import { chromium, firefox, webkit } from "playwright-core";',
      "",
      "let browser;",
      "let server;",
      "after(async () => {",
      "  await browser.close();",
      "  await server.kill();",
      "});",
      "test(\"1.1 · opens a page\", async () => {",
      "  browser = await chromium.launch({ headless: true });",
      "  server = await chromium.launchServer({ headless: true });",
      "  const joined = await chromium.connect(server.wsEndpoint());",
      "  const other = await firefox.launchPersistentContext(\"/tmp/profile\");",
      "  const third = await webkit.launch();",
      "  await Promise.all([joined, other, third]);",
      "});",
      "",
    ].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "unbounded-browser-file", file: "src/browser.test.ts", line: 11 },
      { check: "unbounded-browser-file", file: "src/browser.test.ts", line: 12 },
      { check: "unbounded-browser-file", file: "src/browser.test.ts", line: 14 },
      { check: "unbounded-browser-file", file: "src/browser.test.ts", line: 15 },
    ],
  });
});

test("22.11 · a launching test file whose own text calls process.exit( inside a setTimeout( callback, its callback an arrow with an expression or a block or a function, trips nothing; a process.exit( outside any timer's callback still trips at the launch line (escape_0e086c8a3aca)", (t: TestContext) => {
  const launch = ['import { chromium } from "playwright";', "const browser = await chromium.launch();"];
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  write(at, {
    "src/arrow.test.ts": [...launch, FORCED_EXIT, ""].join("\n"),
    "src/block.test.ts": [...launch, "setTimeout(() => {", "  process.exit(1);", "}, 100);", ""].join("\n"),
    "src/function.test.ts": [...launch, "setTimeout(function () { process.exit(); }, 100).unref();", ""].join("\n"),
    "src/bare.test.ts": [...launch, "after(async () => {", "  await browser.close();", "  process.exit();", "});", ""].join("\n"),
    "src/timer-only.test.ts": [...launch, "setTimeout(() => browser.close(), 5000);", "const later = () => process.exit();", ""].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "unbounded-browser-file", file: "src/bare.test.ts", line: 2 },
      { check: "unbounded-browser-file", file: "src/timer-only.test.ts", line: 2 },
    ],
  });
});

test("22.11 · a launching test file importing by a relative path (./end-chrome.js, found as end-chrome.ts) a module that calls process.exit( inside a setTimeout( callback trips nothing; one importing a module without it, or one that is not there, trips at the launch line (escape_0e086c8a3aca)", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  const launching = (helper: string) => ['import { chromium } from "playwright-core";', `import { endChrome } from "${helper}";`, "const server = await chromium.launchServer();", "endChrome(server);", ""].join("\n");
  write(at, {
    "src/end-chrome.ts": `export function endChrome(server) {\n  ${FORCED_EXIT}\n  server.kill();\n}\n`,
    "src/plain-end.ts": "export function endChrome(server) {\n  server.kill();\n}\n",
    "src/bounded.test.ts": launching("./end-chrome.js"),
    "src/unbounded.test.ts": launching("./plain-end.js"),
    "src/missing.test.ts": launching("./gone.js"),
    "src/deep/nested.test.ts": launching("../end-chrome.js"),
    "src/reexported.test.ts": ['import { chromium } from "playwright-core";', 'export * from "./end-chrome.js";', "const server = await chromium.launchServer();", ""].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "unbounded-browser-file", file: "src/missing.test.ts", line: 3 },
      { check: "unbounded-browser-file", file: "src/unbounded.test.ts", line: 3 },
    ],
  });
});

test("22.11 · a browser launch written in a comment or a string, a file importing no Playwright, a changed file that is not a test file, and a launching test file the branch does not change are not unbounded browser file trips; a launching test file the branch does change is (escape_0e086c8a3aca)", (t: TestContext) => {
  const launching = ['import { chromium } from "playwright-core";', "const browser = await chromium.launch();", ""].join("\n");
  const at = checkout(t, { "src/untouched.test.ts": launching, "src/old.test.ts": "// base\n" });
  write(at, {
    "src/quoted.test.ts": [
      'import { chromium } from "playwright-core";',
      "// const browser = await chromium.launch();",
      "/* chromium.launchServer() */",
      'const script = "chromium.launch()";',
      "const fixture = `await chromium.launchPersistentContext(dir)`;",
      "export { chromium, script, fixture };",
      "",
    ].join("\n"),
    "src/other-launch.test.ts": 'import { chromium } from "puppeteer-fake";\nconst browser = await chromium.launch();\n',
    "src/no-import.test.ts": "const browser = await chromium.launch();\n",
    "src/launcher.ts": launching,
    "testing/capture.mjs": launching,
    "src/changed.test.ts": launching,
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "src/changed.test.ts", line: 2 }] });
});

test("22.11 · the escape's own instance: forest's forest-view-painted.test.ts with end-chrome.ts as at storytree 5ef39847 (PR #720, no forced exit) trips the unbounded browser file check at its chromium.launchServer line, and with end-chrome.ts as at 8070089f, force-exiting after 5 s from an unref'd timer, trips nothing (escape_0e086c8a3aca)", (t: TestContext) => {
  const at = checkout(t, { "packages/forest/package.json": "{}\n" });
  const view = [
    "/** Capability 3 · Story node render: the real forest view, in Chrome, says when it has painted the scene on show (3.75). */",
    'import assert from "node:assert/strict";',
    'import { after, test } from "node:test";',
    'import { chromium, type Browser, type BrowserServer } from "playwright-core";',
    'import { endChrome } from "./end-chrome.js";',
    "",
    "/** One browser for the file, launched on first use; each test opens its page in a context of its own. */",
    "let server: Promise<BrowserServer> | undefined;",
    "let launched: Promise<Browser> | undefined;",
    "after(async () => { endChrome(await server, await launched); });",
    "async function freshPage(t: { after(run: () => Promise<void>): void }) {",
    "  // Chrome is installed on the three CI runner images; no browser download during tests.",
    '  server ??= chromium.launchServer({ channel: "chrome", headless: true });',
    "  launched ??= server.then(running => chromium.connect(running.wsEndpoint()));",
    "  const page = await (await launched).newPage({ viewport: { width: 800, height: 600 } });",
    "  t.after(() => page.context().close());",
    "  return page;",
    "}",
    "",
    'test("3.75 · the globe says when it has painted a frame", async t => {',
    "  const page = await freshPage(t);",
    '  assert.ok(await page.evaluate(() => true), "the page runs");',
    "});",
    "",
  ].join("\n");
  const endChromeBefore = [
    'import type { ChildProcess } from "node:child_process";',
    "",
    "export type EndableServer = { kill(): Promise<void>; process(): ChildProcess };",
    "",
    "export function endChrome(server: EndableServer | undefined, browser: { close(): Promise<void> } | undefined): void {",
    "  browser?.close().catch(() => {});",
    "  if (server === undefined) return;",
    "  const child = server.process();",
    "  server.kill().catch(() => {});",
    "  for (const stream of child.stdio) stream?.destroy();",
    "  child.unref();",
    "}",
    "",
  ];
  const endChromeAfter = [...endChromeBefore];
  endChromeAfter.splice(4, 0, "const FORCE_EXIT_AFTER_MS = 5000;", "");
  endChromeAfter.splice(7, 0, "  setTimeout(() => process.exit(), FORCE_EXIT_AFTER_MS).unref();");
  write(at, { "packages/forest/src/view/forest-view-painted.test.ts": view, "packages/forest/src/view/end-chrome.ts": endChromeBefore.join("\n") });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "packages/forest/src/view/forest-view-painted.test.ts", line: 13 }] });

  write(at, { "packages/forest/src/view/end-chrome.ts": endChromeAfter.join("\n") });
  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [] });
});

const PAGE_HELPER = [
  'import { chromium, firefox, webkit } from "playwright-core";',
  "",
  "export function launchChrome() {",
  '  return chromium.launch({ channel: "chrome", headless: true });',
  "}",
  "",
  "export const launchServer = () => firefox.launchServer({ headless: true });",
  "",
  'export const launchWith = async function () { return webkit.launchPersistentContext("/tmp/profile"); };',
  "",
  "export async function bundled(name) {",
  "  return `bundle ${name}`;",
  "}",
  "",
].join("\n");

const calling = (...lines: string[]) => ['import { bundled, launchChrome, launchServer, launchWith } from "../testing/page.js";', 'import { test } from "node:test";', "", ...lines, ""].join("\n");

test("22.12 · a changed test file calling a function it imports by name from a relatively imported module importing Playwright, whose export of that name is a function declaration, an arrow or a function assigned to a const holding a browser launch, trips the unbounded browser file check at each calling line, once; the call to a launching helper is a launch even though the test file imports no Playwright", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  write(at, {
    "src/testing/page.ts": PAGE_HELPER,
    "src/testing/dollar-page.ts": [
      "import {",
      "  chromium,",
      '} from "playwright";',
      "function start$() {",
      "  return chromium.launch();",
      "}",
      "export function open$() {",
      "  return start$();",
      "}",
      "export async function* pages() {",
      "  yield await chromium.launch();",
      "}",
      "",
    ].join("\n"),
    "src/naming/dollar.test.ts": ["import {", "  open$,", "  pages as page$,", '} from "../testing/dollar-page.js";', "open$();", "page$();", ""].join("\n"),
    "src/naming/helper.test.ts": calling(
      'test("1.1 · opens", async () => {',
      "  const chrome = await launchChrome();",
      "  const server = await launchServer();",
      "  const persistent = await launchWith();",
      "  const pair = [await launchChrome(), await launchChrome()];",
      "  await Promise.all([chrome, server, persistent, pair]);",
      "});",
    ),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "unbounded-browser-file", file: "src/naming/dollar.test.ts", line: 5 },
      { check: "unbounded-browser-file", file: "src/naming/dollar.test.ts", line: 6 },
      { check: "unbounded-browser-file", file: "src/naming/helper.test.ts", line: 5 },
      { check: "unbounded-browser-file", file: "src/naming/helper.test.ts", line: 6 },
      { check: "unbounded-browser-file", file: "src/naming/helper.test.ts", line: 7 },
      { check: "unbounded-browser-file", file: "src/naming/helper.test.ts", line: 8 },
    ],
  });
});

test("22.12 · a call to an imported function that launches nothing (bundled, in the same module as a launching export), and an import of a launching name that is never called, are not trips; the launching call beside them is, at its own line only", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  write(at, {
    "src/testing/page.ts": PAGE_HELPER,
    "src/naming/quiet.test.ts": calling('test("1.1 · bundles", async () => {', '  const script = await bundled("naming");', "  assert.ok(script);", "});"),
    "src/naming/mixed.test.ts": calling('test("1.1 · opens", async () => {', '  const script = await bundled("naming");', "  const chrome = await launchChrome();", "  assert.ok(script && chrome);", "});"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "src/naming/mixed.test.ts", line: 6 }] });
});

test("22.12 · a launching helper called from a test file is bounded when the test file itself, the helper module or another module the test file imports by a relative path calls process.exit( inside a setTimeout( callback; the same call with no forced exit anywhere trips", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  const body = ['test("1.1 · opens", async () => {', "  const chrome = await launchChrome();", "  assert.ok(chrome);", "});"];
  write(at, {
    "src/testing/page.ts": PAGE_HELPER,
    "src/testing/exiting-page.ts": `${PAGE_HELPER}\n${FORCED_EXIT}\n`,
    "src/testing/end.ts": `export function end() {\n  ${FORCED_EXIT}\n}\n`,
    "src/naming/own.test.ts": [...calling(...body).split("\n"), FORCED_EXIT, ""].join("\n"),
    "src/naming/in-helper.test.ts": calling(...body).replace("../testing/page.js", "../testing/exiting-page.js"),
    "src/naming/in-other.test.ts": ['import { end } from "../testing/end.js";', calling(...body)].join("\n"),
    "src/naming/unbounded.test.ts": calling(...body),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "src/naming/unbounded.test.ts", line: 5 }] });
});

test("22.12 · a helper module importing no Playwright (its chromium from another package, or from nowhere) is not a launching helper, so a call to its export trips nothing; the same export in a helper importing Playwright does", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  const launcher = (head: string) => `${head}\nexport function launchChrome() {\n  return chromium.launch();\n}\n`;
  const body = ['test("1.1 · opens", async () => {', "  const chrome = await launchChrome();", "  assert.ok(chrome);", "});"];
  const using = (helper: string) => ['import { launchChrome } from "' + helper + '";', 'import { test } from "node:test";', "", ...body, ""].join("\n");
  write(at, {
    "src/testing/other-package.ts": launcher('import { chromium } from "puppeteer-fake";'),
    "src/testing/no-import.ts": launcher("const chromium = { launch: () => 1 };"),
    "src/testing/playwright.ts": launcher('import { chromium } from "playwright";'),
    "src/naming/other-package.test.ts": using("../testing/other-package.js"),
    "src/naming/no-import.test.ts": using("../testing/no-import.js"),
    "src/naming/playwright.test.ts": using("../testing/playwright.js"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "src/naming/playwright.test.ts", line: 5 }] });
});

test("22.12 · a call to a launching helper written in a line comment, a block comment, a string or a template is not a trip; a real call in the same file is, at its own line", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  write(at, {
    "src/testing/page.ts": PAGE_HELPER,
    "src/naming/quoted.test.ts": calling(
      "// const chrome = await launchChrome();",
      "/* launchServer() */",
      'const script = "launchChrome()";',
      "const fixture = `await launchWith()`;",
      "export { script, fixture, bundled };",
      "test(\"1.1 · opens\", async () => {",
      "  await launchChrome();",
      "});",
    ),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "src/naming/quoted.test.ts", line: 10 }] });
});

test("22.12 · the instance: surface-feedback's resolve.test.ts, calling launchChrome() at its line 17 from ../testing/page.js, whose page.ts exports launchChrome beside the non-launching bundled and pageWith, trips at line 17 and nowhere else", (t: TestContext) => {
  const at = checkout(t, { "packages/surface-feedback/package.json": "{}\n" });
  const page = [
    'import { fileURLToPath } from "node:url";',
    'import { build } from "esbuild";',
    'import { chromium, type Browser, type Page } from "playwright-core";',
    "",
    "export async function bundled({ entryPoints: [entry] }: { entryPoints: [URL] }, name: string): Promise<string> {",
    '  const result = await build({ entryPoints: [fileURLToPath(entry)], bundle: true, write: false, format: "iife", globalName: name });',
    "  return result.outputFiles[0]!.text;",
    "}",
    "",
    "export function launchChrome(): Promise<Browser> {",
    '  return chromium.launch({ channel: "chrome", headless: true });',
    "}",
    "",
    "export async function pageWith(browser: Browser, html: string, scripts: readonly string[] = []): Promise<Page> {",
    "  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });",
    "  await page.setContent(html);",
    "  for (const script of scripts) await page.addScriptTag({ content: script });",
    "  return page;",
    "}",
    "",
  ].join("\n");
  const resolve = [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    "",
    'import { bundled, launchChrome, pageWith } from "../testing/page.js";',
    "",
    "const PAGE = `",
    "  <style>[data-surface-id] { min-width: 10px; min-height: 10px; }</style>",
    '  <dialog id="consent"><section data-surface-id="journey-consent">consent</section></dialog>',
    '  <div id="menu" popover="auto"><section data-surface-id="menu:projects">projects</section></div>',
    '  <section data-surface-id="arcs" data-surface-layer="overlay" hidden>arcs</section>',
    '  <aside data-surface-id="story-panel" data-surface-layer="panel" hidden>story</aside>',
    '  <div id="closed" style="display: none"><section data-surface-id="never">never</section></div>',
    '  <main data-surface-id="globe"><div class="forest">globe</div></main>',
    "`;",
    "",
    'test("2.1 · the top-most named surface on show is recorded", async (t) => {',
    "  const browser = await launchChrome();",
    "  t.after(() => browser.close());",
    '  const page = await pageWith(browser, PAGE, [await bundled({ entryPoints: [new URL("./resolve.ts", import.meta.url)] }, "naming")]);',
    '  assert.equal(await page.evaluate("naming.surfaceInFront(document)"), "globe");',
    "});",
    "",
  ].join("\n");
  write(at, { "packages/surface-feedback/src/testing/page.ts": page, "packages/surface-feedback/src/naming/resolve.test.ts": resolve });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "packages/surface-feedback/src/naming/resolve.test.ts", line: 17 }] });
});

const CHAINED_HELPER = [
  'import { chromium } from "playwright-core";',
  "",
  "function startDeclared() {",
  "  return chromium.launch();",
  "}",
  "",
  "const startArrow = async () => chromium.launch({ headless: true });",
  "",
  "function innermost() {",
  "  return chromium.launch();",
  "}",
  "",
  "function middle() {",
  "  return innermost();",
  "}",
  "",
  "function tidy() {",
  "  return 1;",
  "}",
  "",
  "export function viaDeclared() {",
  "  return startDeclared();",
  "}",
  "",
  "export const viaArrow = () => startArrow();",
  "",
  "export async function viaChain() {",
  "  return middle();",
  "}",
  "",
  "export function quiet() {",
  "  return tidy();",
  "}",
  "",
  "export function mentioning() {",
  "  // startDeclared();",
  '  return "startArrow()";',
  "}",
  "",
].join("\n");

const chained = (...lines: string[]) => ['import { mentioning, quiet, viaArrow, viaChain, viaDeclared } from "../testing/chained.js";', 'import { test } from "node:test";', "", ...lines, ""].join("\n");

test("22.13 · a changed test file calling an export of a relatively imported Playwright module whose body calls an unexported module function (a function declaration or an arrow assigned to a const) holding a browser launch, or reaches one through a second unexported function, trips the unbounded browser file check at each calling line", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  write(at, {
    "src/testing/chained.ts": CHAINED_HELPER,
    "src/naming/chained.test.ts": chained(
      'test("1.1 · opens", async () => {',
      "  const declared = await viaDeclared();",
      "  const arrow = await viaArrow();",
      "  const chain = await viaChain();",
      "  await Promise.all([declared, arrow, chain]);",
      "});",
    ),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "unbounded-browser-file", file: "src/naming/chained.test.ts", line: 5 },
      { check: "unbounded-browser-file", file: "src/naming/chained.test.ts", line: 6 },
      { check: "unbounded-browser-file", file: "src/naming/chained.test.ts", line: 7 },
    ],
  });
});

test("22.13 · an export calling only unexported module functions that launch nothing, or naming a launching one only in a comment or a string, is not a launching export; a call to one in a test file's own comment or string is no trip; the launching call beside them is, at its own line only", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  write(at, {
    "src/testing/chained.ts": CHAINED_HELPER,
    "src/naming/quiet.test.ts": chained(
      "// await viaChain();",
      'const text = "viaDeclared()";',
      'test("1.1 · quiet", async () => {',
      "  assert.equal(quiet(), 1);",
      "  assert.ok(mentioning());",
      "  assert.ok(text);",
      "});",
      'test("1.2 · opens", async () => {',
      "  await viaChain();",
      "});",
    ),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "src/naming/quiet.test.ts", line: 12 }] });
});

test("22.13 · a test file calling an export that reaches a launch through unexported module functions is bounded when the test file, the helper module or another module the test file imports by a relative path calls process.exit( inside a setTimeout( callback; the same call with no forced exit anywhere trips", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  const body = ['test("1.1 · opens", async () => {', "  await viaChain();", "});"];
  write(at, {
    "src/testing/chained.ts": CHAINED_HELPER,
    "src/testing/exiting-chained.ts": `${CHAINED_HELPER}\n${FORCED_EXIT}\n`,
    "src/testing/end.ts": `export function end() {\n  ${FORCED_EXIT}\n}\n`,
    "src/naming/own.test.ts": [...chained(...body).split("\n"), FORCED_EXIT, ""].join("\n"),
    "src/naming/in-helper.test.ts": chained(...body).replace("../testing/chained.js", "../testing/exiting-chained.js"),
    "src/naming/in-other.test.ts": ['import { end } from "../testing/end.js";', chained(...body)].join("\n"),
    "src/naming/unbounded.test.ts": chained(...body),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "src/naming/unbounded.test.ts", line: 5 }] });
});

test("22.13 · the escape's own instance (drill_90122bdfe237, escape_0e086c8a3aca): teaching cards' stacking.test.ts, whose four tests call pageIn(t, viewport) from ./testing/chrome.js, whose pageIn calls an unexported startChrome() holding chromium.launch, trips at each of the four pageIn lines", (t: TestContext) => {
  const at = checkout(t, { "packages/teaching-cards/package.json": "{}\n" });
  const chrome = [
    'import type { TestContext } from "node:test";',
    'import { chromium } from "playwright-core";',
    "",
    "function startChrome() {",
    '  return chromium.launch({ channel: "chrome", headless: true });',
    "}",
    "",
    "export async function pageIn(t: TestContext, viewport: { width: number; height: number }) {",
    "  const browser = await startChrome();",
    "  t.after(() => browser.close());",
    "  return browser.newPage({ viewport });",
    "}",
    "",
  ].join("\n");
  const stacking = [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    "",
    'import { pageIn } from "./testing/chrome.js";',
    "",
    'test("3.4 · an open popover draws over the card on show", async t => {',
    "  const page = await pageIn(t, { width: 800, height: 600 });",
    '  await page.setContent(`<div id="menu" popover="auto">menu</div>`);',
    '  assert.equal(await page.locator("#menu").count(), 1);',
    "});",
    "",
    'test("3.1 · the decision card keeps Next and End tour on show", async t => {',
    "  const page = await pageIn(t, { width: 1440, height: 960 });",
    '  await page.setContent(`<main id="content"></main>`);',
    '  assert.equal(await page.locator("#content").count(), 1);',
    "});",
    "",
    'test("3.5 · with More open a card stays short", async t => {',
    "  const page = await pageIn(t, { width: 1440, height: 960 });",
    '  await page.setContent(`<main id="content"></main>`);',
    '  assert.equal(await page.locator("#content").count(), 1);',
    "});",
    "",
    'test("3.1 · nothing behind the decision card shows through it", async t => {',
    "  const page = await pageIn(t, { width: 1440, height: 960 });",
    '  await page.setContent(`<main id="content"></main>`);',
    '  assert.equal(await page.locator("#content").count(), 1);',
    "});",
    "",
  ].join("\n");
  write(at, { "packages/teaching-cards/src/view/testing/chrome.ts": chrome, "packages/teaching-cards/src/view/stacking.test.ts": stacking });
  git(at, "add", "-A");

  const file = "packages/teaching-cards/src/view/stacking.test.ts";
  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [7, 13, 19, 25].map((line) => ({ check: "unbounded-browser-file", file, line })),
  });
});

test("22.13 · an export written above the unexported functions it reaches a launch through (the export first, then an unexported middle, the unexported launcher last, as an arrow or a declaration) still trips at its calling line", (t: TestContext) => {
  const at = checkout(t, { "src/old.test.ts": "// base\n" });
  const exportFirst = [
    'import { chromium } from "playwright-core";',
    "",
    "export function viaChain() {",
    "  return middle();",
    "}",
    "",
    "const middle = () => innermost();",
    "",
    "function innermost() {",
    "  return chromium.launch();",
    "}",
    "",
  ].join("\n");
  write(at, {
    "src/testing/export-first.ts": exportFirst,
    "src/naming/export-first.test.ts": ['import { viaChain } from "../testing/export-first.js";', 'import { test } from "node:test";', "", 'test("1.1 · opens", async () => {', "  await viaChain();", "});", ""].join("\n"),
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "unbounded-browser-file", file: "src/naming/export-first.test.ts", line: 5 }] });
});

const stand = (body: string) => `const stand = { ${body} };`;

test("22.14 · nonExcludingLocks names the line of each lock, locked or mutex named stand-in (a property, string-keyed or not, a const, let or var, an assignment target or a member assignment; the name split at camelCase and at what is not a letter or a digit) that calls a plain-named parameter (a bare one, written without parentheses, too), a defaulted one too, before any await or .then( call that ends before the call, one awaiting or chaining after the call included (escape_a68ab6d46f4a)", () => {
  const trips = [
    stand('lock: async (fn) => { events.push("lock"); await fn(); events.push("unlock"); }'),
    stand("lock: (fn) => fn()"),
    "const withLock = async (fn) => fn();",
    "let mutex; mutex = async function (work) { return work(); };",
    "this.locked = async (fn) => { await fn(); };",
    stand('"lock": (fn) => fn()'),
    stand("runLocked: (fn = noop) => fn()"),
    stand("with_mutex: (fn) => fn()"),
    stand("LOCK: (fn) => fn()"),
    stand("lock: (fn) => { const r = fn(); tail.then(() => r); return r; }"),
    stand("lock: async (fn) => { const r = fn(); await tail; return r; }"),
    stand("lock: (fn) => tail.then(fn())"),
    stand("lock: async (fn) => { const wait = async () => { await tail; }; return fn(); }"),
    stand("lock: async (fn) => { await Promise.all([fn()]); }"),
    "var holder = {}; holder.fileLock = (run) => run();",
    stand("lock: fn => fn()"),
    "const withLock = async work => work();",
    stand("lock: function held(fn) { return fn(); }"),
    stand("lock: function* (fn) { yield fn(); }"),
    stand("lock: ($run) => $run()"),
  ];

  assert.deepEqual(graduated.nonExcludingLocks(trips.join("\n")), trips.map((_, index) => index + 1));
});

test("22.14 · nonExcludingLocks passes a stand-in chaining its caller on an earlier one (tail.then(async () => { …await fn()… })), awaiting an earlier holder first, or with a .then( call ending before the call, one handing its parameter to .then( without calling it, one that never calls a parameter or calls one only inside a nested function or by a destructured name, a clock, blocker or unlock named one, a lock2 named one, a function of another name, and a function written in a string, a template or a comment (escape_a68ab6d46f4a)", () => {
  const passes = [
    stand("lock: (fn) => { const run = tail.then(async () => { await fn(); }); tail = run.catch(() => {}); return run; }"),
    stand("withLock: async (fn) => { await previous; return fn(); }"),
    stand("lock: (fn) => queue.then(fn)"),
    stand("lock: (fn) => tail.then(() => 1).then(() => fn())"),
    stand("lock: (fn) => { tail.then(() => {}); return fn(); }"),
    stand("clock: async (fn) => fn()"),
    stand("blocker: (fn) => fn()"),
    stand("unlock: (fn) => fn()"),
    stand("lock2: (fn) => fn()"),
    stand('lock: async () => { events.push("lock"); }'),
    stand("lock: ({ run }) => run()"),
    stand("lock: (fn) => { helper(() => fn()); return 1; }"),
    stand("run: (fn) => fn()"),
    stand("lock: fn => tail.then(fn)"),
    'const text = "lock: (fn) => fn()";',
    "const quoted = `withLock = async (fn) => fn()`;",
    "// lock: (fn) => fn()",
    "/* const lock = (fn) => fn(); */",
  ];

  assert.deepEqual(graduated.nonExcludingLocks(passes.join("\n")), []);
});

test("22.14 · nonExcludingLocks reports a multi-line stand-in at the line its arrow or function starts, a function on the line after its const's equals sign at its own line, and each stand-in once (escape_a68ab6d46f4a)", () => {
  const text = [
    "const stand = {",
    "  lock: async (fn) => {",
    '    events.push("lock");',
    "    await fn();",
    '    events.push("unlock");',
    "  },",
    "  other: 1,",
    "};",
    "const withLock =",
    "  async (fn) => fn();",
    "",
  ].join("\n");

  assert.deepEqual(graduated.nonExcludingLocks(text), [2, 10]);
});

test("22.14 · a changed source file, a test file or not, holding a lock stand-in that runs its caller at once trips the non-excluding lock check at its line, in a line the branch did not change too; a changed file of another extension, an untouched file and a stand-in that chains its caller trip nothing (escape_a68ab6d46f4a)", (t: TestContext) => {
  const old = "const stand = {\n  lock: (fn) => fn(),\n};\n";
  const at = checkout(t, { "src/old.mjs": old, "src/untouched.mjs": old, "src/keep.mjs": "export const a = 1;\n" });
  write(at, {
    "src/old.mjs": `${old}export const b = 2;\n`,
    "src/runner.mjs": "const calls = [];\nconst stand = {\n  lock: async (fn) => { calls.push(1); await fn(); },\n};\n",
    "src/stand.test.ts": "const withLock = async (fn: () => Promise<void>) => fn();\n",
    "src/chained.test.mjs": "let tail = Promise.resolve();\nconst stand = {\n  lock: (fn) => { const run = tail.then(async () => { await fn(); }); tail = run.catch(() => {}); return run; },\n};\n",
    "notes.md": "lock: (fn) => fn()\n",
  });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [
      { check: "non-excluding-lock", file: "src/old.mjs", line: 2 },
      { check: "non-excluding-lock", file: "src/runner.mjs", line: 3 },
      { check: "non-excluding-lock", file: "src/stand.test.ts", line: 1 },
    ],
  });
});

test("22.14 · the escape's own instance: the agent runner's launch.test.mjs as at 898490a, whose four lock stand-ins (lines 42, 64, 183 and 210) run each caller at once, trips the non-excluding lock check at all four, and the fix that chains each caller on a tail trips nothing (escape_a68ab6d46f4a)", (t: TestContext) => {
  const rows = Array.from({ length: 212 }, () => "");
  rows[0] = "const stand = {";
  rows[41] = '    lock: async (fn) => { events.push("lock"); await fn(); events.push("unlock"); },';
  rows[63] = '    lock: async (fn) => { b.events.push("lock"); locked = true; await fn(); locked = false; b.events.push("unlock"); },';
  rows[182] = '    maxLanes: async () => 1, count, leases, slotKey: key, lock: async (fn) => fn(), prepare: async () => {}, sleep: sleeper("lane"), say: (line) => waits.push(line),';
  rows[209] = "    count: async () => 0, leases: unreachableLeases, slotKey: newKey(), lock: async (fn) => fn(), prepare: async () => assert.fail(), sleep: async () => assert.fail(),";
  rows[211] = "};";
  const fixed = [
    "let tail = Promise.resolve();",
    "const stand = {",
    '    lock: (fn) => { const run = tail.then(async () => { events.push("lock"); await fn(); events.push("unlock"); }); tail = run.catch(() => {}); return run; },',
    '    lock: (fn) => { const run = tail.then(async () => { b.events.push("lock"); locked = true; await fn(); locked = false; b.events.push("unlock"); }); tail = run.catch(() => {}); return run; },',
    "};",
    "",
  ].join("\n");
  const at = checkout(t, { "src/old.test.mjs": "// base\n" });
  write(at, { "plugins/micks-agent-runner/src/launch.test.mjs": rows.join("\n"), "plugins/micks-agent-runner/src/launch-fixed.test.mjs": fixed });
  git(at, "add", "-A");

  assert.deepEqual(graduatedChecks(at), {
    ran: true,
    trips: [42, 64, 183, 210].map((line) => ({ check: "non-excluding-lock", file: "plugins/micks-agent-runner/src/launch.test.mjs", line })),
  });
});

test("22.20 · in a folder recorded as copied, of two files that each trip a check only the one altered since the copy is checked; when the checkout lacks the copied files the checks do not run and the reason names the commit, the folder and the command", async (t: TestContext) => {
  const theirs = { "src/copied.mjs": OLD_TRIP, "src/altered.mjs": OLD_TRIP };
  const at = await copiedCheckout(theirs, { ...theirs, "src/altered.mjs": `${OLD_TRIP}export const added = LIMIT;\n` });
  t.after(() => removeTemp(at));

  assert.deepEqual(graduatedChecks(at), { ran: true, trips: [{ check: "self-equal-assertion", file: `${COPIED_TO}/src/altered.mjs`, line: 3 }] });

  put(at, { [MOVED_LIST]: JSON.stringify([LOST_COPY]) });
  git(at, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", "lost");
  const lost = graduatedChecks(at);
  assert.equal(lost.ran, false, JSON.stringify(lost));
  const reason = lost.ran ? "" : lost.reason;
  for (const named of NAMES_LOST_COPY) assert.ok(reason.includes(named), `the reason names ${named}: ${reason}`);
});
