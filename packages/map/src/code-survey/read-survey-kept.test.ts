import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { appendFile, chmod, copyFile, mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import type { AnnotatedTree } from "@storytree/library";

import { codeSurveyReader, offThreadSurveyReader, surveyCodeName } from "./read-survey.js";
import "./survey-worker.js";

const tree = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }] }] } as unknown as AnnotatedTree;

test("8.16 a survey read on a worker thread answers what one read in place does, and the asking thread's event loop stays free", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-worker-"));
  const reader = offThreadSurveyReader(new URL("./survey-worker.ts", import.meta.url), { execArgv: ["--import", "tsx"] });
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@x/shop" }));
    const body = Array.from({ length: 120 }, (_, n) => `export function step${n}(a: number): number { return a * ${n} + [${n}, ${n + 1}].reduce((x, y) => x + y, 0); }`).join("\n");
    for (let n = 0; n < 300; n++) {
      await writeFile(path.join(root, `src/part${n}.ts`), `${body}\n`);
      await writeFile(path.join(root, `src/part${n}.test.ts`), `import { step0 } from "./part${n}.js";\ntest("3.${n + 1} part ${n} steps", () => step0(1));\n`);
    }
    const busy = async <T>(read: () => Promise<T>) => {
      const start = performance.eventLoopUtilization();
      const result = await read();
      return { result, utilization: performance.eventLoopUtilization(start).utilization };
    };
    const offThread = await busy(() => reader.read(folder, tree));
    const inPlace = await busy(() => codeSurveyReader().read(folder, tree));
    assert.deepEqual(offThread.result, inPlace.result);
    assert.equal(offThread.result["story-shop"]?.files?.length, 300);
    assert.ok(offThread.utilization < 0.5 && offThread.utilization < inPlace.utilization / 2,
      `the asking thread's loop was busy ${(offThread.utilization * 100).toFixed(0)}% of an off-thread read, ${(inPlace.utilization * 100).toFixed(0)}% of one in place`);
  } finally {
    await reader.close();
    await removeTemp(folder);
  }
});

test("8.16 a process holding an open off-thread reader that answered once exits by itself", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-unref-"));
  try {
    const src = path.join(folder, "packages", "shop", "src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "value.ts"), "export const value = 1;\n");
    const script = `import { offThreadSurveyReader } from ${JSON.stringify(new URL("./read-survey.ts", import.meta.url).href)};
const reader = offThreadSurveyReader(new URL(${JSON.stringify(new URL("./survey-worker.ts", import.meta.url).href)}), { execArgv: ["--import", "tsx"] });
const survey = await reader.read(${JSON.stringify(folder)}, ${JSON.stringify(tree)});
console.log(survey["story-shop"].files.length);`;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
    let out = "";
    let exited: { code: number | null; out: string } | undefined;
    child.stdout.on("data", chunk => { out += chunk; });
    child.on("exit", code => { exited = { code, out }; });
    try {
      await waitUntil(() => exited, 30_000, "the process that answered once to exit by itself");
    } finally {
      if (exited === undefined) child.kill();
    }
    assert.deepEqual(exited, { code: 0, out: "1\n" });
  } finally {
    await removeTemp(folder);
  }
});

async function offThreadWatched(t: TestContext) {
  await new Promise(setImmediate);
  let started = 0;
  const count = () => { started += 1; };
  process.on("worker", count);
  const reader = offThreadSurveyReader(new URL("./survey-worker.ts", import.meta.url), { execArgv: ["--import", "tsx"] });
  t.after(async () => {
    process.off("worker", count);
    await reader.close();
  });
  const outcome = (read: Promise<unknown>) => {
    let said: string | undefined;
    read.then(() => { said = "answered"; }, (error: Error) => { said = error.message; });
    return () => waitUntil(() => said, 2_000, "the read to be answered or refused");
  };
  return { reader, outcome, started: async () => (await new Promise(setImmediate), started) };
}

test("8.76 · a read still waiting when an off-thread survey reader closes is refused saying the reader is closed", async (t) => {
  const { reader, outcome, started } = await offThreadWatched(t);
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-closed-"));
  t.after(() => removeTemp(folder));
  const waiting = [outcome(reader.read(path.join(folder, "one"), tree)), outcome(reader.read(path.join(folder, "two"), tree))];
  await reader.close();
  for (const read of waiting) assert.equal(await read(), "The code survey reader is closed.");
  assert.equal(await started(), 1);
});

test("8.76 · a read asked after an off-thread survey reader's close is refused saying the reader is closed, and starts no worker", async (t) => {
  const { reader, outcome, started } = await offThreadWatched(t);
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-closed-"));
  t.after(() => removeTemp(folder));
  await reader.close();
  assert.equal(await outcome(reader.read(folder, tree))(), "The code survey reader is closed.");
  assert.equal(await started(), 0, "a worker started after the close");
});

test("8.25 a start whose fetched main is the commit last surveyed, with the same plan and survey code, answers from the kept survey without reading a file", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-kept-"));
  const checkout = path.join(folder, "checkout");
  const kept = path.join(folder, "kept");
  const code = path.join(folder, "code");
  const here = path.dirname(fileURLToPath(import.meta.url));
  await mkdir(path.join(code, "src"), { recursive: true });
  await symlink(path.resolve(here, "../../node_modules"), path.join(code, "node_modules"), "junction");
  for (const name of await readdir(here)) if (name.endsWith(".ts") && !name.endsWith(".test.ts")) await copyFile(path.join(here, name), path.join(code, "src", name));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, encoding: "utf8", stdio: "pipe", windowsHide: true }).trim();
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture");
    git("push", "--quiet", "origin", "main");
  };
  const start = () => offThreadSurveyReader(path.join(code, "src", "survey-worker.ts"), { execArgv: ["--import", "tsx"], keptIn: kept });
  const surveyed = async (plan: AnnotatedTree) => {
    const reader = start();
    try {
      return await reader.read(checkout, plan);
    } finally {
      await reader.close();
    }
  };
  const forgetContents = async () => {
    for (const line of git("ls-tree", "-r", "HEAD", "packages/shop").split("\n")) {
      const sha = line.split(/\s+/)[2]!;
      const object = path.join(checkout, ".git/objects", sha.slice(0, 2), sha.slice(2));
      await chmod(object, 0o666);
      await rm(object);
    }
  };
  try {
    const src = path.join(checkout, "packages/shop/src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "claim.ts"), "export const claim = 1;\n");
    await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1 a claim holds", () => claim);\n');
    execFileSync("git", ["init", "-b", "main", checkout], { stdio: "pipe", windowsHide: true });
    execFileSync("git", ["init", "--bare", path.join(folder, "origin.git")], { stdio: "pipe", windowsHide: true });
    git("remote", "add", "origin", path.join(folder, "origin.git"));
    commit();
    const first = await surveyed(tree);
    assert.deepEqual(first["story-shop"]?.files, [{ path: "src/claim.ts", lines: 1, capability: "cap-claims" }]);

    await forgetContents();
    assert.deepEqual(await surveyed(tree), first, "main unmoved and the same plan: no file is read");
    const renamed = { arcs: [], stories: [{ ...tree.stories[0], capabilities: [{ id: "cap-claims", title: "3 · Claimed" }] }] } as unknown as AnnotatedTree;
    await assert.rejects(surveyed(renamed), "another plan is surveyed afresh, reading the files");
    await appendFile(path.join(code, "src", "code-survey.ts"), "// changed\n");
    await assert.rejects(surveyed(tree), "a change to the survey's code beside its worker surveys afresh, reading the files");

    await writeFile(path.join(src, "claim.ts"), "export const claim = 1;\nexport const twice = 2;\n");
    await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1 a claim still holds", () => claim);\n');
    commit();
    const moved = await surveyed(tree);
    assert.equal(moved["story-shop"]?.files[0]?.lines, 2, "a newer main is surveyed afresh");
    await forgetContents();
    assert.deepEqual(await surveyed(tree), moved, "and kept in its turn");
  } finally {
    await removeTemp(folder);
  }
});

test("8.42 a current-checkout reader given its code's name answers a fresh start on an unchanged checkout from the survey kept in its Git directory, reading no file", async () => {
  const folder = realpathSync.native(await mkdtemp(path.join(tmpdir(), "code-survey-kept-current-")));
  const src = path.join(folder, "packages/shop/src");
  const read: string[] = [];
  const surveyed = (code: string | undefined = "code-a") => codeSurveyReader({ checkout: "current", codeName: () => code, readFile: (file) => (read.push(file), readFile(file, "utf8")) }).read(folder, tree);
  const reads = async (code?: string) => {
    read.length = 0;
    const survey = await surveyed(code);
    return { survey, read: read.map((file) => path.relative(folder, file).split(path.sep).join("/")).sort() };
  };
  try {
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "claim.ts"), "export const claim = 1;\n");
    await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1 a claim holds", () => claim);\n');
    const first = await reads();
    assert.equal(first.read.length, 2, "a folder with no Git keeps nothing");
    assert.deepEqual((await reads()).read, first.read);

    execFileSync("git", ["init", "-q", "-b", "main", folder], { stdio: "pipe", windowsHide: true });
    assert.equal((await reads()).read.length, 2);
    const kept = await reads();
    assert.deepEqual(kept, { survey: first.survey, read: [] }, "an unchanged checkout is answered from the kept survey");
    assert.equal((await reads("code-b")).read.length, 2, "a survey kept by other code is not used");
    assert.equal((await reads(undefined)).read.length, 2, "a reader whose code has no name keeps nothing");

    await writeFile(path.join(src, "claim.ts"), "export const claim = 1;\nexport const twice = 2;\n");
    const changed = await reads();
    assert.equal(changed.survey["story-shop"]?.files[0]?.lines, 2, "a changed file is surveyed afresh");
    assert.deepEqual((await reads()).read, [], "and kept in its turn");
    await writeFile(path.join(src, "cart.ts"), "export const cart = 1;\n");
    assert.ok((await reads()).read.includes("packages/shop/src/cart.ts"), "an added file is read");
    await rm(path.join(src, "cart.ts"));
    assert.deepEqual((await reads()).survey, changed.survey, "a removed file leaves the survey");
    const renamed = { arcs: [], stories: [{ ...tree.stories[0], capabilities: [{ id: "cap-claims", title: "3 · Claimed" }] }] } as unknown as AnnotatedTree;
    read.length = 0;
    await codeSurveyReader({ checkout: "current", codeName: () => "code-a", readFile: (file) => (read.push(file), readFile(file, "utf8")) }).read(folder, renamed);
    assert.equal(read.length, 2, "another plan is surveyed afresh");
  } finally {
    await removeTemp(folder);
  }
});

test("8.43 the survey code's name changes when any of the survey's own source files changes, or its bundle does, and is none when they cannot be read", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-code-name-"));
  try {
    await writeFile(path.join(folder, "read-survey.ts"), "export const read = 1;\n");
    await writeFile(path.join(folder, "code-survey.ts"), "export const survey = 1;\n");
    await writeFile(path.join(folder, "code-survey.test.ts"), "test('8.1', () => {});\n");
    await writeFile(path.join(folder, "notes.md"), "not code\n");
    const at = pathToFileURL(path.join(folder, "read-survey.ts"));
    const name = surveyCodeName(at);
    assert.match(name ?? "", /^[0-9a-f]{64}$/);
    assert.equal(surveyCodeName(path.join(folder, "read-survey.ts")), name, "a path names it as its URL does");
    assert.equal(surveyCodeName(at.href), name);
    await writeFile(path.join(folder, "code-survey.test.ts"), "test('8.2', () => {});\n");
    await writeFile(path.join(folder, "notes.md"), "still not code\n");
    assert.equal(surveyCodeName(at), name, "a test or a file that is not code leaves it");
    await writeFile(path.join(folder, "code-survey.ts"), "export const survey = 2;\n");
    const changed = surveyCodeName(at);
    assert.notEqual(changed, name, "a change to any of its source files changes it, not only the file asking");

    const bundle = path.join(folder, "out");
    await mkdir(bundle);
    await writeFile(path.join(bundle, "main.js"), "var survey = 1;\n");
    const bundled = surveyCodeName(path.join(bundle, "main.js"));
    await writeFile(path.join(bundle, "main.js"), "var survey = 2;\n");
    assert.notEqual(surveyCodeName(path.join(bundle, "main.js")), bundled);

    assert.equal(surveyCodeName(path.join(folder, "gone", "read-survey.ts")), undefined);
    await mkdir(path.join(folder, "tests-only"));
    await writeFile(path.join(folder, "tests-only", "code-survey.test.ts"), "test('8.1', () => {});\n");
    assert.equal(surveyCodeName(path.join(folder, "tests-only", "code-survey.test.ts")), undefined, "a folder with no source names no code");
  } finally {
    await removeTemp(folder);
  }
});
