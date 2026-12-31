import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { parseJunit } from "../junit.mjs";
import { readTestRun } from "../test-runs.mjs";

const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const harness = pathToFileURL(fileURLToPath(new URL("../test.mjs", import.meta.url))).href;
const stub = pathToFileURL(fileURLToPath(new URL("./browser-stub.mjs", import.meta.url))).href;
const UNSET = ["STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_HEAVY_LOCK_HOLDER", "STORYTREE_TEST_SCOPE", "STORYTREE_TEST_JOBS", "STORYTREE_TEST_DEADLINE", "STORYTREE_TEST_EVIDENCE", "STORYTREE_UNIT_LIMIT_MS", "CLAUDE_CODE_REMOTE", "NODE_TEST_CONTEXT"];

const lines = (file) => {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};

const ordered = (rows) => rows.toSorted((a, b) => JSON.stringify([a.file, a.name ?? a.test ?? ""]).localeCompare(JSON.stringify([b.file, b.name ?? b.test ?? ""])));

export function browserCheckout(t, files) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "browser-unit-")));
  t.after(() => removeTemp(dir));
  const root = path.join(dir, "checkout");
  const home = path.join(dir, "home");
  const log = path.join(dir, "starts.jsonl");
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  const packages = new Set(Object.keys(files).map((file) => file.split("/").slice(0, 2).join("/")));
  const all = {
    ".gitignore": ".pgtest/\n",
    "package.json": JSON.stringify({ name: "fixture", private: true, type: "module" }),
    ...Object.fromEntries([...packages].map((folder) => [`${folder}/package.json`, JSON.stringify({ name: `@fixture/${path.posix.basename(folder)}`, type: "module" })])),
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "base");

  return {
    dir,
    root,
    home,
    log,
    newCommit: () => git("commit", "-q", "--allow-empty", "-m", "again"),
    run(argv, { browser = true, env = {}, deadlineOnHang } = {}) {
      const own = { ...process.env, STORYTREE_HOME: home, STORYTREE_TEST_PG_URL: "postgres://unused", STUB_BROWSER_LOG: log };
      for (const name of UNSET) delete own[name];
      const entry = `const { testCommand } = await import(${JSON.stringify(harness)}); const { passDeadlineOnHang, stubBrowser } = await import(${JSON.stringify(stub)}); ${deadlineOnHang === undefined ? "" : `passDeadlineOnHang(${deadlineOnHang}, ${JSON.stringify(log)}); `}testCommand({ argv: ${JSON.stringify(argv)}, root: ${JSON.stringify(root)}${browser ? ", browser: stubBrowser" : ""} });`;
      const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", entry], { cwd: repoRoot, env: { ...own, ...env }, encoding: "utf8", timeout: 120_000 });
      return { status: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
    },
    starts: () => lines(log),
    reds: () => ordered(lines(path.join(root, ".pgtest", "red-runs.jsonl")).map(({ file, test }) => ({ file, test }))),
    kept: () => ordered(readTestRun(root, git("rev-parse", "HEAD"))),
    timings: () => lines(path.join(home, "test-timings.jsonl")),
  };
}

export function table(output) {
  return [...output.matchAll(/^ {2}(PASS|FAIL|NOT RUN) +(\S+)/gm)].map(([, result, unit]) => `${result} ${unit}`).sort();
}

export function junit(root, report) {
  const xml = readFileSync(report, "utf8");
  const rows = parseJunit(xml).map(({ file, name, suites, status }) => ({ file: path.relative(root, file).replaceAll("\\", "/"), name, suites, status }));
  return { documents: xml.match(/<testsuites[\s>]/g).length, rows: ordered(rows) };
}
