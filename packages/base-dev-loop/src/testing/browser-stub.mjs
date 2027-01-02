import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const self = fileURLToPath(import.meta.url);

export function stubBrowser(options) {
  return { args: [self], env: { STUB_BROWSER_RUN: JSON.stringify(options) } };
}

export function browserSpec(spec) {
  return `import { test } from "node:test";\ntest("9.9 · run under node", () => {});\nexport const spec = ${JSON.stringify(spec)};\n`;
}

const hungMarker = (log) => `${log}.hung`;

export function passDeadlineOnHang(deadlineMs, log) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (callback, ms, ...rest) => {
    if (ms !== deadlineMs) return real(callback, ms, ...rest);
    const poll = setInterval(() => {
      if (!existsSync(hungMarker(log))) return;
      clearInterval(poll);
      rmSync(hungMarker(log), { force: true });
      callback();
    }, 20);
    return poll.unref();
  };
}

async function hang() {
  writeFileSync(hungMarker(process.env.STUB_BROWSER_LOG), "");
  process.stdout.write("stub hangs\n");
  setInterval(() => {}, 1_000);
  await new Promise(() => {});
}

const posix = (file) => file.split(path.sep).join("/");

const escaped = (text) => text.replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character]);

function suite(type, title, parent, location) {
  const node = { type, title, parent, location, suites: [], tests: [] };
  node.allTests = () => [...node.tests, ...node.suites.flatMap((child) => child.allTests())];
  node.titlePath = () => [...(parent?.titlePath() ?? []), title];
  parent?.suites.push(node);
  return node;
}

function testCase(parent, file, at, entry, timeout) {
  const skipped = entry.result === "skip";
  const declared = entry.result === "fails-as-declared" || entry.result === "passes-though-declared";
  const node = { type: "test", id: `${file}-${at}`, title: entry.title, parent, location: { file, line: at + 1, column: 1 }, annotations: skipped ? [{ type: "skip" }] : [], tags: [], expectedStatus: skipped ? "skipped" : declared ? "failed" : "passed", timeout, retries: 0, repeatEachIndex: 0, results: [] };
  node.titlePath = () => [...parent.titlePath(), entry.title];
  node.outcome = () => (skipped ? "skipped" : node.results.at(-1)?.status === node.expectedStatus ? "expected" : "unexpected");
  node.ok = () => node.outcome() !== "unexpected";
  parent.tests.push(node);
  return node;
}

function resultOf(entry, timeout) {
  const status = { pass: "passed", fail: "failed", skip: "skipped", timeout: "timedOut", hang: "skipped", open: "skipped", interrupt: "skipped", "fails-as-declared": "failed", "passes-though-declared": "passed" }[entry.result];
  const message = entry.result === "fail" ? `${entry.title} went wrong` : entry.result === "timeout" ? `Test timeout of ${timeout}ms exceeded.` : undefined;
  const error = message === undefined ? undefined : { message, stack: `Error: ${message}` };
  return { retry: 0, workerIndex: 0, parallelIndex: 0, startTime: new Date(), duration: entry.result === "timeout" ? timeout : (entry.ms ?? 5), status, error, errors: error ? [error] : [], annotations: [], attachments: [], stdout: [], stderr: [], steps: [] };
}

const testcase = (name, file, inside) => `<testcase name="${escaped(name)}" file="${escaped(file)}">${inside}</testcase>`;
const failure = (message) => `<failure type="testCodeFailure" message="${escaped(message)}">${escaped(message)}</failure>`;

function plannedTests({ specs, project, root, titles, timeout }) {
  const planned = [];
  for (const { file, spec } of specs) {
    const inFile = suite("file", posix(path.relative(root, file)), project, { file, line: 0, column: 0 });
    spec.forEach((entry, at) => {
      if (entry.title === undefined) return;
      if (titles.length > 0 && !titles.some((pattern) => new RegExp(pattern).test(entry.title))) return;
      let parent = inFile;
      for (const title of entry.suites ?? []) parent = parent.suites.find((child) => child.title === title) ?? suite("describe", title, parent, { file, line: 1, column: 1 });
      planned.push({ entry, file, test: testCase(parent, file, at, entry, timeout) });
    });
  }
  return planned;
}

async function run() {
  const options = JSON.parse(process.env.STUB_BROWSER_RUN);
  const root = process.cwd();
  const files = options.files.map((file) => path.resolve(root, file));
  const titles = options.titles ?? [];
  process.stdout.write(`stub ran ${files.map((file) => posix(path.relative(root, file))).sort().join(" ")}\n`);
  appendFileSync(process.env.STUB_BROWSER_LOG, `${JSON.stringify({ files: files.map((file) => posix(path.relative(root, file))).sort(), titles, timeoutMs: options.timeoutMs })}\n`);
  if (options.output) {
    mkdirSync(path.resolve(root, options.output), { recursive: true });
    writeFileSync(path.resolve(root, options.output, "trace.zip"), "");
  }
  const reporters = [];
  for (const module of options.reporters ?? []) {
    const { default: Reporter } = await import(pathToFileURL(module).href);
    reporters.push(new Reporter({ configDir: root }));
  }
  const tell = async (method, ...given) => {
    for (const reporter of reporters) await reporter[method]?.(...given);
  };
  const config = { rootDir: root, projects: [], workers: 1 };
  const top = suite("root", "", undefined);
  const project = suite("project", "", top);
  const specs = files.map((file) => ({ file, spec: JSON.parse(/^export const spec = (.*);$/m.exec(readFileSync(file, "utf8"))[1]) }));
  const broken = specs.flatMap(({ file, spec }) => spec.filter((entry) => entry.broken !== undefined).map((entry) => ({ file, ...entry })));
  const rows = [];
  const also = specs.flatMap(({ spec }) => spec.filter((entry) => entry.title === undefined && entry.broken === undefined));
  let failed = broken.length > 0;
  if (broken.length > 0) {
    await tell("onBegin", config, top);
    for (const { file, broken: message, at } of broken) {
      const where = at === "self" ? file : at && path.resolve(root, at);
      await tell("onError", { message: `Error: ${message}`, stack: `Error: ${message}`, ...(where ? { location: { file: where, line: 1, column: 1 } } : {}) });
      const named = where?.endsWith(".browser.test.ts") ? where : files.length === 1 ? files[0] : undefined;
      rows.push(testcase(named ?? "a browser test file that did not load", named ?? root, failure(message)));
    }
  } else {
    const planned = plannedTests({ specs, project, root, titles, timeout: options.timeoutMs });
    await tell("onBegin", config, top);
    for (const { entry, file, test } of planned) {
      const result = resultOf(entry, options.timeoutMs);
      test.results.push(result);
      await tell("onTestBegin", test, result);
      if (entry.result === "open") continue;
      if (entry.result === "interrupt") process.kill(process.ppid, "SIGINT");
      if (entry.result === "hang" || entry.result === "interrupt") await hang();
      await tell("onTestEnd", test, result);
      const unexpected = test.outcome() === "unexpected";
      if (unexpected) failed = true;
      const inside = entry.result === "skip" ? '<skipped message=""/>' : unexpected ? failure(result.error?.message ?? result.status) : "";
      rows.push((entry.suites ?? []).reduceRight((within, name) => `<testsuite name="${escaped(name)}">${within}</testsuite>`, testcase(entry.title, file, inside)));
    }
  }
  for (const { teardown } of also.filter((entry) => entry.teardown !== undefined && rows.length > 0)) {
    await tell("onError", { message: `Error: ${teardown}`, stack: `Error: ${teardown}` });
    rows.push(testcase("an error outside any test", root, failure(teardown)));
    failed = true;
  }
  if (also.some((entry) => entry.crash)) process.exit(1);
  if (options.output && also.some((entry) => entry.locked)) chmodSync(path.resolve(root, options.output), 0o500);
  if (options.results) {
    const results = path.resolve(root, options.results);
    mkdirSync(path.dirname(results), { recursive: true });
    writeFileSync(results, `<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n${rows.join("\n")}\n</testsuites>\n`);
  }
  await tell("onEnd", { status: failed ? "failed" : "passed", startTime: new Date(), duration: 1 });
  await tell("onExit");
  if (also.some((entry) => entry.hangAtExit)) await hang();
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === self) await run();
