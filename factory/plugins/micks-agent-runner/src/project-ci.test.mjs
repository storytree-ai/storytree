import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { connect } from "@storytree/library";
import { pluginServices } from "@storytree/plugin-loader";
import { removeTemp } from "@storytree/test-waits";

import { appHome } from "./fixtures/github-app.mjs";
import { FACTORY } from "./pool-config.mjs";

const skip = process.platform !== "linux" && "platform:linux: box/gh/gh, which the service signs in through, is the Mint box's bash script";
const PLUGIN = fileURLToPath(new URL("../", import.meta.url));
const SERVICE = new URL("./project-ci.mjs", import.meta.url).href;
const TOKEN = ["ghs", "16C7e42F292c6912E7710c838347Ae178B4a"].join("_");

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const [verb, route] = process.argv.slice(2);
const { commit, log } = JSON.parse(readFileSync(join(__dirname, "world.json"), "utf8"));
appendFileSync(join(__dirname, "asked"), JSON.stringify({ route: route.split("?")[0], token: process.env.GH_TOKEN ?? null }) + "\\n");
const where = route.split("?")[0];
const run = { id: 7, workflow_id: 99, conclusion: "success", head_sha: commit, head_branch: "main", html_url: "https://github.com/acme/shop/actions/runs/7" };
const answers = {
  "repos/acme/shop": { default_branch: "main" },
  "repos/acme/shop/actions/workflows/storytree.yml/runs": { workflow_runs: [run] },
  "repos/acme/shop/actions/runs": { workflow_runs: [run] },
  "repos/acme/shop/actions/runs/7/jobs": { jobs: [{ id: 70, conclusion: "success", name: "test (ubuntu-latest)" }] },
};
if (verb === "api" && where === "repos/acme/shop/actions/jobs/70/logs") process.stdout.write(log);
else if (verb === "api" && answers[where]) process.stdout.write(JSON.stringify(answers[where]));
else {
  process.stderr.write("gh: Not Found (HTTP 404)\\n");
  process.exitCode = 1;
}
`;

const TURN = `
const { projectCi } = await import(${JSON.stringify(SERVICE)});
const { waitUntil } = await import("@storytree/test-waits");
const lines = [];
await projectCi.start({ log: (line) => lines.push(line), stopping: new AbortController().signal });
const sockets = () => process.getActiveResourcesInfo().filter((kind) => kind.startsWith("TCP")).length;
const closed = await waitUntil(() => sockets() === 0, 5_000, "the library's connections to close").then(() => true, () => false);
process.stdout.write("\\nTURN " + JSON.stringify({ lines, closed }) + "\\n");
`;

async function folder(t, name) {
  const path = await mkdtemp(join(tmpdir(), `${name}-`));
  t.after(() => removeTemp(path));
  return path;
}

async function checkout(t, repository) {
  const path = await folder(t, "project-ci-checkout");
  const git = (...args) => execFileSync("git", ["-C", path, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  await mkdir(join(path, "packages/check-out/src"), { recursive: true });
  await writeFile(join(path, "packages/check-out/src/checkout.test.js"), [
    `import { test } from "node:test";`,
    `test("1.1 your information page shows the form", () => {});`,
    `test("1.2 missing details show the error", () => {});`,
  ].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "checkout");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  return { path, commit: git("rev-parse", "HEAD") };
}

async function shopLibrary(t, url) {
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const story = await library.addStory({ title: "Check out" });
  const capability = await library.addCapability({ title: "1 · Checkout pages", story: story.id, proposed: false });
  const contracts = [];
  for (const title of ["1.1 · Your information page shows the form", "1.2 · Missing details show the error"]) {
    contracts.push((await library.addContract({ title, capability: capability.id })).id);
  }
  return { project, library, contracts };
}

async function storytreeHome(t, address) {
  const path = await folder(t, "project-ci-storytree");
  await writeFile(join(path, "settings.json"), JSON.stringify({ library: { location: "postgres", address } }));
  return path;
}

async function unopenedLibrary(t) {
  const reached = { count: 0 };
  const server = createServer((socket) => {
    reached.count += 1;
    socket.destroy();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  return { address: `postgres://storytree@127.0.0.1:${server.address().port}/storytree`, reached };
}

function turn(env) {
  return new Promise((done, fail) => {
    execFile(process.execPath, ["--import", "tsx", "--input-type=module", "-e", TURN], { cwd: PLUGIN, env, encoding: "utf8", timeout: 120_000 }, (error, stdout, stderr) => {
      const said = stdout.split("\n").find((line) => line.startsWith("TURN "));
      if (error || said === undefined) fail(new assert.AssertionError({ message: `a turn of the project-ci service failed: ${error?.message ?? "it said nothing"}\n${stderr}` }));
      else done(JSON.parse(said.slice(5)));
    });
  });
}

test("38.1 · Mick's agent runner declares the project-ci service, run every five minutes, from its ./project-ci export, and storytree loads it", async () => {
  const manifest = JSON.parse(await readFile(join(PLUGIN, "package.json"), "utf8"));
  assert.deepEqual(manifest.storytree.services.filter(({ name }) => name === "project-ci"),
    [{ name: "project-ci", from: "./project-ci", export: "projectCi", run: { every: "5m" } }]);
  assert.equal(manifest.exports["./project-ci"], "./src/project-ci.mjs");
  const { projectCi } = await import("./project-ci.mjs");
  assert.equal(typeof projectCi?.start, "function", "./project-ci.mjs exports the projectCi service the manifest names");
  const loaded = pluginServices(FACTORY, "micks-agent-runner").filter(({ name }) => name === "project-ci");
  assert.deepEqual(loaded.map(({ run, start }) => ({ run, start: typeof start })), [{ run: { every: "5m" }, start: "function" }]);
});

test("38.1 · A turn of project-ci reads each configured project that names a checkout, with the App's token on gh, into the library the machine is set to, and says what it read and what failed; storytree's entry is not asked for, and the next turn reads the run no more and opens no library", { skip }, async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "run the tests via `pnpm test`, which starts a local Postgres");
  const address = new URL(url);
  const password = decodeURIComponent(address.password);
  address.password = "";

  const { project, library, contracts } = await shopLibrary(t, url);
  const shop = await checkout(t, "acme/shop");
  const broken = await checkout(t, "acme/broken");
  const own = await checkout(t, "acme/factory");
  const bin = await folder(t, "project-ci-bin");
  await writeFile(join(bin, "gh"), FAKE_GH, { mode: 0o755 });
  await writeFile(join(bin, "world.json"), JSON.stringify({ commit: shop.commit, log: [
    "2026-11-23T11:50:26.1100000Z TAP version 13",
    "2026-11-23T11:50:26.1300000Z ok 1 - 1.1 your information page shows the form",
    "2026-11-23T11:50:26.1700000Z ok 2 - 1.2 missing details show the error",
  ].join("\n") }));
  const lanes = await folder(t, "project-ci-lanes");
  const config = join(await folder(t, "project-ci-config"), "agent-pool.json");
  await writeFile(config, JSON.stringify({ checkout: own.path, lanes, projects: [
    { name: "storytree" }, { name: "broken-shop", checkout: broken.path }, { name: project, checkout: shop.path },
  ] }));
  const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString() } });
  const { LANES_DIR: _lanes, STORYTREE_GITHUB_AS: _as, ...inherited } = process.env;
  const env = { ...inherited, HOME: home, AGENT_POOL_CONFIG: config, STORYTREE_HOME: await storytreeHome(t, address.href), PGPASSWORD: password,
    GH_TOKEN: "gho_owners0wnL0gin", PATH: [bin, process.env.PATH].join(delimiter) };
  const asked = async () => (await readFile(join(bin, "asked"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));

  const first = await turn(env);
  const calls = await asked();
  assert.deepEqual([...new Set(calls.map(({ route }) => route.split("/").slice(0, 3).join("/")))].sort(), ["repos/acme/broken", "repos/acme/shop"], JSON.stringify(first.lines));
  assert.deepEqual([...new Set(calls.map(({ token }) => token))], [TOKEN], "every gh call carries the App's token");
  const read = first.lines.filter((line) => line.includes(project) && /actions\/runs\/7\b/.test(line));
  assert.equal(read.length, 1, JSON.stringify(first.lines));
  assert.match(read[0], /\b2\b[^,;0-9]*passing/);
  assert.equal(first.lines.filter((line) => line.includes("broken-shop") && line.includes("HTTP 404")).length, 1, JSON.stringify(first.lines));
  assert.equal(first.closed, true, "the library is closed at the end of the turn");
  assert.deepEqual(JSON.parse(await readFile(join(lanes, "project-ci.json"), "utf8")), { [project]: 7 });
  const { contractHealth } = await import("@storytree/contract-health");
  const verified = await Promise.all(contracts.map(async (id) => (await contractHealth(library).health(id)).verified));
  assert.deepEqual(verified.map(({ state, by, source }) => [state, by, source]), [["passing", "the project's CI", "ci"], ["passing", "the project's CI", "ci"]]);

  const elsewhere = await unopenedLibrary(t);
  const second = await turn({ ...env, STORYTREE_HOME: await storytreeHome(t, elsewhere.address) });
  const again = (await asked()).slice(calls.length).map(({ route }) => route);
  assert.deepEqual(again.filter((route) => route.startsWith("repos/acme/shop")), ["repos/acme/shop", "repos/acme/shop/actions/workflows/storytree.yml/runs"], JSON.stringify(second.lines));
  assert.ok(again.includes("repos/acme/broken"), "the project that failed is looked at again");
  assert.equal(elsewhere.reached.count, 0, "with no run to read the library is not opened");
  assert.deepEqual(second.lines.filter((line) => line.includes(project) && /passing/.test(line)), []);
});
