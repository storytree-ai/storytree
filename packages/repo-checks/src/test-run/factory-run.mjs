import { execFileSync, spawn } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { isBrowserTest } from "@storytree/base-dev-loop/test-scope";

import { checkStory } from "./record-run.mjs";
import { parseJunit, packageOf } from "./test-run.mjs";

export const VERIFIED_BY_FACTORY = "factory test run";

export function factoryPlugins(stories, factory, missing = []) {
  const plugins = [];
  for (const story of stories) {
    const folder = `plugins/${story.plugin ?? packageOf(story)}`;
    if (existsSync(path.join(factory, folder, "package.json"))) plugins.push({ story, folder });
    else if (story.plugin !== undefined) missing.push({ story, folder });
  }
  return plugins;
}

export function factoryArgument(args, chosen) {
  const at = args.indexOf("--factory");
  if (at === -1) return undefined;
  const named = args[at + 1];
  return { folder: path.resolve(named === undefined || named.startsWith("--") ? chosen() : named), unrecorded: args.includes("--unrecorded") };
}

export async function recordFactory(library, stories, linked, { unrecorded = false, loadedFrom = () => undefined, env = process.env, runTests = (folder) => runFactoryTests(linked, folder, env), log = (line) => console.log(line), error = (line) => console.error(line) } = {}) {
  const factory = realpathSync(linked);
  const writer = { by: VERIFIED_BY_FACTORY, source: "local", commit: factoryCommit(factory) };
  const missing = [];
  const held = factoryPlugins(stories, factory, missing);
  for (const { story, folder } of missing) log(`"${story.title}" names its plugin at ${folder}, but the factory at ${factory} has no ${folder}/package.json, so it is not recorded.`);
  const plugins = held.filter(({ folder }) => {
    const from = loadedFrom(path.posix.basename(folder));
    if (from === undefined || (existsSync(from) && realpathSync(from) === factory)) return true;
    log(`${folder} is left out: the plugin loader takes it from ${from}, not from the factory at ${factory}, so it is not recorded from here.`);
    return false;
  });
  if (held.length === 0) {
    error(`the factory at ${factory}, commit ${writer.commit}: no plugin is a story's package, so nothing is recorded and the commit stays unrecorded`);
    return 1;
  }
  if (plugins.length === 0) return 0;
  log(`the factory at ${factory}, commit ${writer.commit}: ${plugins.map(({ folder }) => folder).join(", ")}`);
  let code = 0;
  for (const { story, folder } of plugins) {
    if (unrecorded && recordedAt(story, writer.commit)) {
      log(`\n"${story.title}" (${folder}) is already recorded at commit ${writer.commit}, so its tests are not run again.`);
      continue;
    }
    if (!(await checkStory(library, story, writer, { root: factory, folders: [folder], loadFailures: true, runTests: () => runTests(folder), log, error }))) code = 1;
  }
  return code;
}

export function recordedAt(story, commit) {
  return story.capabilities.some((capability) =>
    capability.contracts.some(({ health: { verified } }) => verified.by === VERIFIED_BY_FACTORY && (verified.note ?? "").includes(` at commit ${commit}`)),
  );
}

export function factoryCommit(factory) {
  const head = (cwd) => execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = head(factory);
  const storytree = path.join(factory, "storytree");
  if (!existsSync(path.join(storytree, ".git"))) return commit;
  return `${commit} with storytree ${head(storytree)}`;
}

export async function runFactoryTests(factory, folder, env) {
  const work = mkdtempSync(path.join(tmpdir(), "storytree-factory-health-"));
  try {
    const { NODE_TEST_CONTEXT: _, ...own } = env;
    const root = realpathSync(factory);
    const files = globSync(`${folder}/**/*.test.{ts,mts,js,mjs}`, { cwd: root, exclude: (name) => path.basename(String(name)) === "node_modules" });
    const browser = files.filter(isBrowserTest);
    const named = browser.length === 0 ? [folder] : files.filter((file) => !isBrowserTest(file));
    const runs = [];
    const start = async (args, added, report) => {
      const code = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, { cwd: root, stdio: "inherit", env: { ...own, ...added } });
        child.on("error", reject);
        child.on("exit", (exitCode) => resolve(exitCode ?? 1));
      });
      runs.push({ code, xml: existsSync(report) ? readFileSync(report, "utf8") : "" });
    };
    if (named.length > 0) {
      const report = path.join(work, "tests.xml");
      const options = [env.NODE_OPTIONS, "--test-reporter=junit", `--test-reporter-destination="${report.replace(/[\\"]/g, "\\$&")}"`].filter(Boolean).join(" ");
      await start(["--import", "tsx", path.join("scripts", "test.mjs"), ...named], { NODE_OPTIONS: options }, report);
    }
    for (const [at, file] of browser.entries()) {
      const results = path.join(work, `browser-${at}.xml`);
      const run = { root, files: [file], output: path.join(work, `browser-${at}`), results };
      const command = browserCommand(path.join(root, file), run, path.join(work, `browser-${at}.json`), own);
      await start(command.args, command.env, results);
    }
    const whole = runs.every(({ xml }) => xml.includes("<testsuites"));
    return { code: runs.find(({ code }) => code !== 0)?.code ?? 0, results: whole ? runs.flatMap(({ xml }) => parseJunit(xml)) : undefined };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function browserCommand(file, run, out, env) {
  const runner = "@storytree/browser-pictures/runner";
  let found = import.meta.resolve(runner);
  try {
    found = pathToFileURL(createRequire(file).resolve(runner)).href;
  } catch {}
  const script = `import { writeFileSync } from "node:fs";
const [found, run, out] = process.argv.slice(1);
const { browserTestCommand } = await import(found);
writeFileSync(out, JSON.stringify(browserTestCommand(JSON.parse(run))));`;
  execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e", script, found, JSON.stringify(run), out], { env, stdio: "inherit" });
  return JSON.parse(readFileSync(out, "utf8"));
}
