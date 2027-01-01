import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkoutOf, heavyLockOf, reach } from "./reach.mjs";

const { MAP_FILE, TEST_FILE, CODE_FILE, addExecution, browserProofs, executedFiles, sorted, sourceRoots } = await reach(checkoutOf(), "@storytree/repo-checks/coverage-map");
const { runUnit } = await reach(checkoutOf(), "@storytree/base-dev-loop/unit-run");
const { isBrowserTest, WORKSPACE_ROOTS } = await reach(checkoutOf(), "@storytree/base-dev-loop/test-scope");
const SURVEYED = WORKSPACE_ROOTS.filter((base) => base !== "apps");

const NUMBERED_TEST = /\b(?:test|it|describe)\s*\(\s*["'`](?:([a-z][a-z0-9-]*)\s+)?(\d+)\.\d+\b/g;
const SKIPPED = new Set(["node_modules", "dist", "out", "evidence"]);

async function browserRunner() {
  const { browserTestCommand } = await reach(checkoutOf(), "@storytree/browser-pictures/runner", ["@storytree/repo-checks/coverage-map"]);
  return browserTestCommand;
}

function codeFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : codeFiles(full);
    return CODE_FILE.test(entry.name) ? [full] : [];
  });
}

export async function coverageOf({ root, pkgDir: given, env, log = () => {}, failed = () => {} }) {
  const pkgDir = realpathSync(given);
  const ownPackage = path.basename(pkgDir);
  const tally = new Map();
  for (const map of Object.values(browserProofs(pkgDir))) {
    for (const [file, counts] of Object.entries(map)) {
      if (!existsSync(path.join(pkgDir, file))) continue;
      const counted = tally.get(file) ?? new Map();
      for (const [number, count] of Object.entries(counts)) counted.set(number, (counted.get(number) ?? 0) + count);
      tally.set(file, counted);
    }
  }
  for (const testFile of sourceRoots(pkgDir).flatMap(src => codeFiles(path.resolve(pkgDir, src))).filter((file) => TEST_FILE.test(file)).sort()) {
    const counts = new Map();
    const local = path.relative(pkgDir, testFile).startsWith(`src${path.sep}`);
    for (const [, prefix, number] of readFileSync(testFile, "utf8").matchAll(NUMBERED_TEST)) {
      if ((local && prefix === undefined) || prefix === ownPackage) counts.set(number, (counts.get(number) ?? 0) + 1);
    }
    if (counts.size === 0) continue;
    const coverageDir = mkdtempSync(path.join(tmpdir(), "survey-coverage-"));
    try {
      const browser = isBrowserTest(testFile) ? await browserRunner() : undefined;
      const run = await runUnit({ root, files: [testFile], env: { ...env, NODE_V8_COVERAGE: coverageDir }, stdio: "ignore", browser });
      const name = path.relative(root, testFile);
      log(`${name}: ${run.code === 0 ? "passed" : "did not pass"} (${Math.round(run.ms / 1000)} s)`);
      if (run.code === 0) addExecution(tally, pkgDir, executedFiles(coverageDir), counts);
      else failed(name);
    } finally {
      rmSync(coverageDir, { recursive: true, force: true });
    }
  }
  return sorted(tally);
}

const USAGE = "storytree coverage survey [-- <package> …]";

export function packagesNamed(root, named) {
  if (named.length === 0) {
    const bases = SURVEYED.filter((base) => base === "packages" || existsSync(path.join(root, base)));
    return bases.flatMap((base) => readdirSync(path.join(root, base)).map((name) => path.join(root, base, name)));
  }
  return named.map((given) => {
    const form = given.replace(/(?<![\\/])[\\/]+$/, "").replaceAll("\\", "/");
    const base = SURVEYED.find((one) => form.startsWith(`${one}/`));
    const name = base === undefined ? form : form.slice(base.length + 1);
    const pkgDir = path.join(root, base ?? "packages", name);
    if (name.includes("/") || name === "" || !existsSync(pkgDir)) {
      throw Object.assign(new Error(`no package ${JSON.stringify(given)} in this checkout: name one as <name>, packages/<name> or factory/plugins/<name>\nusage: ${USAGE}`), { refused: true });
    }
    return pkgDir;
  });
}

async function main() {
  const root = process.cwd();
  let packages;
  try {
    packages = packagesNamed(root, process.argv.slice(2).filter((arg) => arg !== "--"));
  } catch (error) {
    if (!error.refused) throw error;
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  const { start } = await reach(checkoutOf(), "@storytree/local-postgres");
  const { acquireHeavyLock } = await heavyLockOf().module();
  const { takeWorktreeRun } = await reach(checkoutOf(), "@storytree/base-dev-loop/worktree-run");
  const release = await acquireHeavyLock({ root, what: "a `pnpm survey:coverage` run" });
  let slot;
  try {
    let env = process.env;
    let server;
    if (!env.STORYTREE_TEST_PG_URL) {
      const work = path.join(root, ".pgtest");
      slot = await takeWorktreeRun(work, { what: "a `pnpm survey:coverage` run" });
      server = await start({ dataDir: path.join(work, "data"), serverLog: path.join(work, "pg.log"), toolLog: path.join(work, "tools.log"), owner: "a `pnpm survey:coverage` run", superuserUrl: true, log: (message) => console.log(`test Postgres: ${message}`) });
      env = { ...env, STORYTREE_TEST_PG_URL: server.url, STORYTREE_TEST_PG_ADMIN_URL: server.superuserUrl, STORYTREE_TEST_PG_DATA: server.dataDir };
    } else if (!env.STORYTREE_TEST_PG_ADMIN_URL) {
      env = { ...env, STORYTREE_TEST_PG_ADMIN_URL: env.STORYTREE_TEST_PG_URL };
    }
    try {
      for (const pkgDir of packages) {
        const failures = [];
        const map = await coverageOf({ root, pkgDir, env: { ...env, STORYTREE_EMBEDDER: "off" }, log: (line) => console.log(line), failed: (file) => failures.push(file) });
        if (failures.length > 0) {
          console.error(`${path.relative(root, path.join(pkgDir, MAP_FILE))} left as it was: these test files did not pass: ${failures.join(", ")}`);
          process.exitCode = 1;
          continue;
        }
        if (Object.keys(map).length === 0 && !existsSync(path.join(pkgDir, MAP_FILE))) continue;
        writeFileSync(path.join(pkgDir, MAP_FILE), `${JSON.stringify(map, null, 1)}\n`);
        console.log(`wrote ${path.relative(root, path.join(pkgDir, MAP_FILE))}: ${Object.keys(map).length} files`);
      }
    } finally {
      await server?.stop();
    }
  } finally {
    slot?.release();
    await release();
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
