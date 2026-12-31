import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { joinReports } from "./junit.mjs";
import { isBrowserTest } from "./test-scope/index.mjs";
import { runUnit } from "./unit-run.mjs";

const REPORTER = "--test-reporter=";
const DESTINATION = "--test-reporter-destination=";
const REACHES_BROWSER_TESTS = ["--test-name-pattern=", "--test-timeout=", REPORTER, DESTINATION];
const EACH_ALONE = "test harness: several browser test files ran together and one did not load: running each file by itself\n";

export async function runBrowserUnit(options, { stopped = () => false } = {}) {
  const started = Date.now();
  const together = await runUnit(options);
  if (!together.loadFailed || options.files.length < 2 || together.timedOut) return together;
  if (!options.hold) process.stdout.write(EACH_ALONE);
  const alone = [];
  let cut = false;
  for (const file of options.files) {
    const left = options.unitLimitMs - (Date.now() - started);
    cut = left <= 0;
    if (cut || stopped()) break;
    alone.push(await runUnit({ ...options, files: [file], unitLimitMs: left }));
  }
  const every = alone.length === options.files.length;
  if (every && together.evidenceFolder !== undefined) rmSync(together.evidenceFolder, { recursive: true, force: true });
  const all = (key) => alone.flatMap((run) => run[key]);
  const reports = (every ? alone : [together, ...alone]).map((run) => run.junit);
  return {
    ...together,
    ms: Date.now() - started,
    timedOut: cut || alone.some((run) => run.timedOut),
    running: all("running"),
    idle: all("idle"),
    exitHung: all("exitHung"),
    spared: all("spared"),
    tests: all("tests"),
    skippedTests: all("skippedTests"),
    unloaded: all("unloaded"),
    skipped: alone.reduce((sum, run) => sum + run.skipped, 0),
    junit: options.junit ? joinReports(reports) : undefined,
    ...(options.hold ? { output: [together.output, EACH_ALONE, ...alone.map((run) => run.output)].join("") } : {}),
  };
}

const posix = (file) => file.replaceAll("\\", "/");

function filesNamed(root, arg) {
  if (existsSync(path.resolve(root, arg))) return [arg];
  if (!/[*?{[]/.test(arg)) return [];
  return globSync(arg, { cwd: root, exclude: (name) => path.basename(String(name)) === "node_modules" });
}

export function splitByRunner({ root, testArgs }) {
  const nodeArgs = [];
  const browserFiles = new Set();
  for (const arg of testArgs) {
    const files = arg.startsWith("-") ? [] : filesNamed(root, arg).map(posix);
    const browser = files.filter(isBrowserTest);
    if (browser.length === 0) {
      nodeArgs.push(arg);
      continue;
    }
    for (const file of browser) browserFiles.add(posix(path.relative(root, path.resolve(root, file))));
    nodeArgs.push(...files.filter((file) => !isBrowserTest(file)));
  }
  return { nodeArgs, browserFiles: [...browserFiles].sort() };
}

export function notForBrowserTests(testArgs, { junit }) {
  const reporters = testArgs.filter((arg) => arg.startsWith(REPORTER));
  const unmet = testArgs.filter((arg) => arg.startsWith("-") && !REACHES_BROWSER_TESTS.some((prefix) => arg.startsWith(prefix)));
  return [...unmet, ...reporters.filter((arg) => !junit || arg !== `${REPORTER}junit`)];
}

export function holdJunit(root, testArgs) {
  const reporters = testArgs.filter((arg) => arg.startsWith(REPORTER)).map((arg) => arg.slice(REPORTER.length));
  const destinations = testArgs.filter((arg) => arg.startsWith(DESTINATION)).map((arg) => arg.slice(DESTINATION.length));
  const asked = reporters.flatMap((reporter, at) => (reporter === "junit" ? [at] : []));
  if (asked.length === 0) return { asked: false, args: testArgs, write: () => {} };
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-junit-"));
  const held = (at) => path.join(folder, `${at}.xml`);
  let seen = 0;
  const args = testArgs.map((arg) => {
    if (!arg.startsWith(DESTINATION)) return arg;
    const at = seen++;
    return asked.includes(at) ? `${DESTINATION}${held(at)}` : arg;
  });
  args.push(...asked.filter((at) => at >= destinations.length).map((at) => `${DESTINATION}${held(at)}`));
  const write = (browserReport) => {
    for (const at of asked) {
      const node = existsSync(held(at)) ? readFileSync(held(at), "utf8") : "";
      const report = joinReports([node, browserReport ?? ""]);
      const destination = destinations[at] ?? "stdout";
      if (destination === "stdout" || destination === "stderr") process[destination].write(report);
      else {
        mkdirSync(path.dirname(path.resolve(root, destination)), { recursive: true });
        writeFileSync(path.resolve(root, destination), report);
      }
    }
    rmSync(folder, { recursive: true, force: true });
  };
  return { asked: true, args, write };
}
