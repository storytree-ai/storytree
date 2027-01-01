import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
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
const { commit, log, repositories } = JSON.parse(readFileSync(join(__dirname, "world.json"), "utf8"));
appendFileSync(join(__dirname, "asked"), JSON.stringify({ route: route.split("?")[0], token: process.env.GH_TOKEN ?? null }) + "\\n");
const where = route.split("?")[0];
const run = { id: 7, workflow_id: 99, conclusion: "success", head_sha: commit, head_branch: "main", html_url: "https://github.com/acme/shop/actions/runs/7" };
const answers = Object.fromEntries(repositories.flatMap((repository) => [
  ["repos/" + repository, { default_branch: "main" }],
  ["repos/" + repository + "/actions/workflows/storytree.yml/runs", { workflow_runs: [run] }],
  ["repos/" + repository + "/actions/runs", { workflow_runs: [run] }],
  ["repos/" + repository + "/actions/runs/7/jobs", { jobs: [{ id: 70, conclusion: "success", name: "test (ubuntu-latest)" }] }],
]));
if (verb === "api" && repositories.some((repository) => where === "repos/" + repository + "/actions/jobs/70/logs")) process.stdout.write(log);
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

const unique = (stem) => `${stem}-${randomBytes(4).toString("hex")}`;

async function fill(library) {
  const story = await library.addStory({ title: "Check out" });
  const capability = await library.addCapability({ title: "1 · Checkout pages", story: story.id, proposed: false });
  const contracts = [];
  for (const title of ["1.1 · Your information page shows the form", "1.2 · Missing details show the error"]) {
    contracts.push((await library.addContract({ title, capability: capability.id })).id);
  }
  return contracts;
}

async function shopLibrary(t, url, project = unique("t")) {
  const storytree = await connect({ url });
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  return { storytree, project, library, contracts: await fill(library) };
}

async function storytreeHome(t, address) {
  const path = await folder(t, "project-ci-storytree");
  await writeFile(join(path, "settings.json"), JSON.stringify({ library: { location: "postgres", address } }));
  return path;
}

async function forwarder(t, target, opened = []) {
  const sockets = new Set();
  const server = createServer((socket) => {
    const upstream = createConnection({ host: target.hostname, port: Number(target.port) });
    socket.once("data", (startup) => {
      const fields = startup.subarray(8).toString().split("\0");
      opened.push(fields[fields.indexOf("database") + 1]);
    });
    for (const [end, other] of [[socket, upstream], [upstream, socket]]) {
      sockets.add(end);
      end.on("error", () => other.destroy());
      end.pipe(other);
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((done) => server.close(done));
  });
  return server.address().port;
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

function server() {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "run the tests via `pnpm test`, which starts a local Postgres");
  const address = new URL(url);
  const password = decodeURIComponent(address.password);
  address.password = "";
  return { url, address, password };
}

async function box(t, { projects, checkout: own, commit, repositories = ["acme/shop"] }) {
  const { address, password } = server();
  const bin = await folder(t, "project-ci-bin");
  await writeFile(join(bin, "gh"), FAKE_GH, { mode: 0o755 });
  await writeFile(join(bin, "world.json"), JSON.stringify({ commit, repositories, log: [
    "2026-11-23T11:50:26.1100000Z TAP version 13",
    "2026-11-23T11:50:26.1300000Z ok 1 - 1.1 your information page shows the form",
    "2026-11-23T11:50:26.1700000Z ok 2 - 1.2 missing details show the error",
  ].join("\n") }));
  const lanes = await folder(t, "project-ci-lanes");
  const config = join(await folder(t, "project-ci-config"), "agent-pool.json");
  await writeFile(config, JSON.stringify({ checkout: own, lanes, projects }));
  const home = await appHome(t, { cache: { token: TOKEN, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString() } });
  const { LANES_DIR: _lanes, STORYTREE_GITHUB_AS: _as, ...inherited } = process.env;
  const env = { ...inherited, HOME: home, AGENT_POOL_CONFIG: config, STORYTREE_HOME: await storytreeHome(t, address.href), PGPASSWORD: password,
    GH_TOKEN: "gho_owners0wnL0gin", PATH: [bin, process.env.PATH].join(delimiter) };
  const asked = async () => (await readFile(join(bin, "asked"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const turnAgainst = async (other) => turn({ ...env, STORYTREE_TEST_PG_URL: other, STORYTREE_HOME: await storytreeHome(t, other) });
  const kept = async () => JSON.parse(await readFile(join(lanes, "project-ci.json"), "utf8"));
  return { turn: () => turn(env), turnAgainst, asked, kept };
}

const routes = (calls) => calls.map(({ route }) => route);
const jobsAndLogs = (calls) => routes(calls).filter((route) => /\/jobs(?:\/\d+\/logs)?$/.test(route));
const saidRead = (lines, project) => lines.filter((line) => line.includes(project) && /actions\/runs\/7\b/.test(line));

async function verified(library, contracts) {
  const { contractHealth } = await import("@storytree/contract-health");
  return Promise.all(contracts.map(async (id) => (await contractHealth(library).health(id)).verified));
}

const passingByCi = [["passing", "the project's CI", "ci"], ["passing", "the project's CI", "ci"]];
const entries = (list) => list.map(({ state, by, source }) => [state, by, source]);

test("38.1 · A turn of project-ci reads each configured project that names a checkout, with the App's token on gh, into the library the machine is set to, and says what it read and what failed; storytree's entry is not asked for, and the next turn reads the run no more and opens no project's library", { skip }, async (t) => {
  const { url, address } = server();
  const { project, library, contracts } = await shopLibrary(t, url);
  const failing = await shopLibrary(t, url, unique("broken-shop"));
  const shop = await checkout(t, "acme/shop");
  const broken = await checkout(t, "acme/broken");
  const own = await checkout(t, "acme/factory");
  const pool = await box(t, { checkout: own.path, commit: shop.commit, projects: [
    { name: "storytree" }, { name: failing.project, checkout: broken.path }, { name: project, checkout: shop.path },
  ] });

  const opened = [];
  const through = Object.assign(new URL(address.href), { hostname: "127.0.0.1", port: String(await forwarder(t, address, opened)) }).href;
  const libraries = () => [...new Set(opened.filter((database) => database.startsWith("storytree_")))];

  const first = await pool.turnAgainst(through);
  assert.deepEqual(libraries(), [`storytree_${project}`], `only the library of the project with a run to read is opened: ${JSON.stringify(first.lines)}`);
  const calls = await pool.asked();
  assert.deepEqual([...new Set(routes(calls).map((route) => route.split("/").slice(0, 3).join("/")))].sort(), ["repos/acme/broken", "repos/acme/shop"], JSON.stringify(first.lines));
  assert.deepEqual([...new Set(calls.map(({ token }) => token))], [TOKEN], "every gh call carries the App's token");
  const read = saidRead(first.lines, project);
  assert.equal(read.length, 1, JSON.stringify(first.lines));
  assert.match(read[0], /\b2\b[^,;0-9]*passing/);
  assert.equal(first.lines.filter((line) => line.includes(failing.project) && line.includes("HTTP 404")).length, 1, JSON.stringify(first.lines));
  assert.equal(first.closed, true, "the library is closed at the end of the turn");
  assert.deepEqual(Object.values(await pool.kept()), [7]);
  assert.deepEqual(entries(await verified(library, contracts)), passingByCi);

  opened.length = 0;
  const second = await pool.turnAgainst(through);
  assert.ok(opened.length > 0, "the second turn reached the library server");
  assert.deepEqual(libraries(), [], `with no run to read no project's library is opened: ${JSON.stringify(second.lines)}`);
  const again = (await pool.asked()).slice(calls.length);
  assert.deepEqual(routes(again).filter((route) => route.startsWith("repos/acme/shop")), ["repos/acme/shop", "repos/acme/shop/actions/workflows/storytree.yml/runs"], JSON.stringify(second.lines));
  assert.deepEqual(jobsAndLogs(again), [], "no run is read again");
  assert.ok(routes(again).includes("repos/acme/broken"), "the project that failed is looked at again");
  assert.equal(second.closed, true, "the library is closed at the end of the turn");
  assert.deepEqual(second.lines.filter((line) => line.includes(project) && /passing/.test(line)), []);
});

test("38.1 · A configured project whose checkout folder is missing is said by name and not asked for on GitHub, and the project after it is read", { skip }, async (t) => {
  const { url } = server();
  const { project, library, contracts } = await shopLibrary(t, url);
  const lost = await shopLibrary(t, url, unique("lost-shop"));
  const shop = await checkout(t, "acme/shop");
  const pool = await box(t, { checkout: shop.path, commit: shop.commit, projects: [
    { name: lost.project, checkout: join(await folder(t, "project-ci-gone"), "moved-away") }, { name: project, checkout: shop.path },
  ] });

  const { lines } = await pool.turn();

  assert.deepEqual(entries(await verified(library, contracts)), passingByCi, JSON.stringify(lines));
  const said = lines.filter((line) => line.includes(lost.project));
  assert.equal(said.length, 1, `one line naming ${lost.project}: ${JSON.stringify(lines)}`);
  assert.match(said[0], /origin|repository|checkout|folder|director/i);
  assert.doesNotMatch(said[0], /passing/);
  assert.deepEqual(routes(await pool.asked()).filter((route) => !/^repos\/acme\/shop(?:\/|$)/.test(route)), []);
});

test("38.1 · A configured project with a checkout that the library server holds no library for is said by name, is not asked for on GitHub, and no library is created for it", { skip }, async (t) => {
  const { url } = server();
  const { storytree, project, library, contracts } = await shopLibrary(t, url);
  const ghost = unique("ghost");
  t.after(async () => {
    const other = await connect({ url });
    try {
      if ((await other.listProjects()).includes(ghost)) await other.dropProject(ghost);
    } finally {
      await other.close();
    }
  });
  const shop = await checkout(t, "acme/shop");
  const clone = join(await folder(t, "project-ci-ghost"), "ghost");
  execFileSync("git", ["clone", "-q", "--", shop.path, clone]);
  execFileSync("git", ["-C", clone, "remote", "set-url", "origin", "https://github.com/acme/ghost.git"]);
  const pool = await box(t, { checkout: shop.path, commit: shop.commit, repositories: ["acme/shop", "acme/ghost"], projects: [
    { name: ghost, checkout: clone }, { name: project, checkout: shop.path },
  ] });

  const { lines } = await pool.turn();

  assert.deepEqual(entries(await verified(library, contracts)), passingByCi, JSON.stringify(lines));
  assert.equal((await storytree.listProjects()).includes(ghost), false, `no library is created for ${ghost}: ${JSON.stringify(lines)}`);
  assert.deepEqual(routes(await pool.asked()).filter((route) => route.startsWith("repos/acme/ghost")), [], JSON.stringify(lines));
  const said = lines.filter((line) => line.includes(ghost));
  assert.equal(said.length, 1, `one line naming ${ghost}: ${JSON.stringify(lines)}`);
  assert.match(said[0], /librar/i);
});

test("38.1 · A turn after the project's library was dropped and recreated under the same name reads the same run again, into the new library", { skip }, async (t) => {
  const { url } = server();
  const { storytree, project, library, contracts } = await shopLibrary(t, url);
  const shop = await checkout(t, "acme/shop");
  const pool = await box(t, { checkout: shop.path, commit: shop.commit, projects: [{ name: project, checkout: shop.path }] });

  const first = await pool.turn();
  assert.deepEqual(entries(await verified(library, contracts)), passingByCi, JSON.stringify(first.lines));
  const calls = await pool.asked();

  await storytree.dropProject(project);
  const recreated = await storytree.openProject(project);
  const fresh = await fill(recreated);

  const second = await pool.turn();
  assert.equal(jobsAndLogs((await pool.asked()).slice(calls.length)).length, 2, `the run is read again: ${JSON.stringify(second.lines)}`);
  assert.equal(saidRead(second.lines, project).length, 1, JSON.stringify(second.lines));
  assert.deepEqual(entries(await verified(recreated, fresh)), passingByCi);
});

test("38.1 · A turn after the machine's library setting names the server by another port, or another host, reads the same run again", { skip }, async (t) => {
  const { url, address } = server();
  const { project } = await shopLibrary(t, url);
  const shop = await checkout(t, "acme/shop");
  const pool = await box(t, { checkout: shop.path, commit: shop.commit, projects: [{ name: project, checkout: shop.path }] });
  const port = await forwarder(t, address);
  const at = (hostname) => Object.assign(new URL(address.href), { hostname, port: String(port) }).href;

  const first = await pool.turn();
  assert.equal(saidRead(first.lines, project).length, 1, JSON.stringify(first.lines));

  for (const [change, other] of [["another port", at("127.0.0.1")], ["another host", at("localhost")]]) {
    const before = (await pool.asked()).length;
    const moved = await pool.turnAgainst(other);
    assert.equal(jobsAndLogs((await pool.asked()).slice(before)).length, 2, `the run is read again after ${change}: ${JSON.stringify(moved.lines)}`);
    assert.equal(saidRead(moved.lines, project).length, 1, JSON.stringify(moved.lines));
  }
});

test("38.1 · A turn whose library server is not reachable says so in one line of its log and asks GitHub nothing", { skip }, async (t) => {
  const { address } = server();
  const shop = await checkout(t, "acme/shop");
  const pool = await box(t, { checkout: shop.path, commit: shop.commit, projects: [{ name: unique("t"), checkout: shop.path }] });
  let tried = 0;
  const dead = createServer((socket) => {
    tried += 1;
    socket.destroy();
  });
  await new Promise((done) => dead.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => dead.close(done)));

  const { lines } = await pool.turnAgainst(Object.assign(new URL(address.href), { hostname: "127.0.0.1", port: String(dead.address().port) }).href);

  assert.ok(tried > 0, "the turn tried the server the machine is set to");
  assert.equal(lines.length, 1, JSON.stringify(lines));
  assert.match(lines[0], /librar[^\n]*(?:not reachable|unreachable|could not be reached)/i);
  assert.doesNotMatch(lines[0], /\n/);
  assert.deepEqual(await pool.asked(), []);
});
