import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { GITHUB_REMOTES } from "@storytree/project-and-caller/testing/github-remotes";
import { removeTemp } from "@storytree/test-waits";

import { contractHealth } from "@storytree/contract-health";
import { connect, type Library } from "@storytree/library";
import { ghApi, gitIn, readProjectCi, repositoryOf, uncreditedContractsAt, VERIFIED_BY_PROJECT_CI, type Git, type GitHub } from "../index.js";

async function shopLibrary(t: { after(fn: () => Promise<void>): void }): Promise<{ library: Library; capability: string; contracts: string[] }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(name);
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  const story = await library.addStory({ title: "Check out" });
  const capability = await library.addCapability({ title: "1 · Checkout pages", story: story.id, proposed: false });
  const contracts = [];
  for (const title of ["1.1 · Your information page shows the form", "1.2 · Missing details show the error"]) {
    const contract = await library.addContract({ title, capability: capability.id });
    await contractHealth(library).reportHealth(contract.id, "passing", { by: "an agent" });
    contracts.push(contract.id);
  }
  return { library, capability: capability.id, contracts };
}

function projectFolder(t: { after(fn: () => void): void }, origin: string | null = "https://github.com/acme/shop.git", tests = "src"): { folder: string; commit: string } {
  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(path.join(folder, "packages/check-out", tests), { recursive: true });
  writeFileSync(path.join(folder, "packages/check-out", tests, "checkout.test.js"), [
    `import { test } from "node:test";`,
    `test("1.1 your information page shows the form", () => {});`,
    `test("1.2 missing details show the error", () => {});`,
  ].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "checkout");
  if (origin !== null) git("remote", "add", "origin", origin);
  return { folder, commit: git("rev-parse", "HEAD") };
}

function github(runs: (query: URLSearchParams) => object[], log: string, jobs: { id: number; conclusion: string; name?: string; labels?: string[] }[] = [{ id: 70, conclusion: "success" }, { id: 71, conclusion: "skipped" }]): GitHub & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async json(route) {
      asked.push(route);
      const [where, query = ""] = route.split("?");
      if (where === "repos/acme/shop") return { default_branch: "trunk" };
      if (where === "repos/acme/shop/actions/runs") return { workflow_runs: runs(new URLSearchParams(query)) };
      if (where === "repos/acme/shop/actions/runs/7/jobs") return { jobs };
      throw new Error(`no such route: ${route}`);
    },
    async text(route) {
      asked.push(route);
      if (route === "repos/acme/shop/actions/jobs/70/logs") return log;
      if (route === "repos/acme/shop/actions/jobs/71/logs") throw new Error(`gh api ${route}: HTTP 404`);
      throw new Error(`no such route: ${route}`);
    },
  };
}

const tap = (second: "ok" | "not ok") => [
  "2026-10-03T20:20:26.1100000Z TAP version 13",
  "2026-10-03T20:20:26.1300000Z ok 1 - 1.1 your information page shows the form",
  `2026-10-03T20:20:26.1700000Z ${second} 2 - 1.2 missing details show the error`,
].join("\n");

const pushRunsOnTrunk = (commit: string) => (query: URLSearchParams) =>
  query.get("branch") === "trunk" && query.get("event") === "push" && query.get("status") === "completed"
    ? [{ id: 7, head_sha: commit, html_url: "https://github.com/acme/shop/actions/runs/7" }]
    : [];

test("3.1, 3.17 reading a project's CI writes each contract's verified column from the newest finished push run on the default branch, by the project's CI with its tally, commit and run; the agent's reported column is never written, so CI alone turns the capability unhealthy or healthy", async (t) => {
  const { library, capability, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const word = async () => (await contractHealth(library).projectTree()).stories[0]!.capabilities.find(({ id }) => id === capability)!.status;

  const failing = github(pushRunsOnTrunk(commit), tap("not ok"));
  const read = await readProjectCi({ library, git: gitIn(folder), github: failing });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(await word(), "unhealthy", "the agent reports both passing; CI failed one");
  const [first, second] = await Promise.all(contracts.map((id) => contractHealth(library).health(id)));
  assert.equal(first!.verified.state, "passing");
  assert.equal(second!.verified.state, "failing");
  assert.equal(second!.verified.by, VERIFIED_BY_PROJECT_CI);
  assert.equal(second!.verified.source, "ci", "read from CI");
  assert.match(second!.verified.note ?? "", new RegExp(`0/1 tests passed, at commit ${commit.slice(0, 12)}, run https://github\\.com/acme/shop/actions/runs/7`));
  assert.equal(second!.reported.state, "passing", "the agent's word stays the agent's");
  assert.equal(second!.reported.by, "an agent");

  await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), tap("ok")) });
  assert.equal(await word(), "healthy", "CI passed both");
});

test("3.1 · a run whose commit this clone lacks is read all the same: the commit is fetched from origin, with -- before it, and its files then read", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder: origin, commit } = projectFolder(t, null);
  const clone = mkdtempSync(path.join(tmpdir(), "ci-health-clone-"));
  t.after(() => removeTemp(clone));
  execFileSync("git", ["init", "-q", clone]);
  execFileSync("git", ["-C", clone, "remote", "add", "origin", origin]);
  const real = gitIn(clone);
  const ran: string[][] = [];
  const git: Git = async (args) => {
    ran.push(args);
    return args[0] === "remote" && args[1] === "get-url" ? "https://github.com/acme/shop.git\n" : real(args);
  };

  const read = await readProjectCi({ library, git, github: github(pushRunsOnTrunk(commit), tap("ok")) });
  assert.equal(read.written, true, read.written ? "" : read.why);
  const fetches = ran.filter(([first]) => first === "fetch");
  assert.equal(fetches.length, 1, JSON.stringify(ran));
  const [fetch] = fetches;
  assert.ok(fetch!.includes("origin"), `fetched from origin: ${JSON.stringify(fetch)}`);
  assert.deepEqual(fetch!.slice(-2), ["--", commit], "the commit comes after --, so it is never read as an option");
  const [first, second] = await Promise.all(contracts.map((id) => contractHealth(library).health(id)));
  assert.equal(first!.verified.state, "passing", "the fetched commit's tests were read and judged");
  assert.equal(second!.verified.state, "passing");
  assert.match(second!.verified.note ?? "", new RegExp(`at commit ${commit.slice(0, 12)}`));
});

test("3.2 a project with no GitHub origin, or with no finished push run on its default branch, writes nothing and says why; its contracts keep reading not checked", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const noOrigin = projectFolder(t, null);
  const unasked = github(() => [], "");
  const withoutOrigin = await readProjectCi({ library, git: gitIn(noOrigin.folder), github: unasked });
  assert.equal(withoutOrigin.written, false);
  assert.match(withoutOrigin.written ? "" : withoutOrigin.why, /GitHub/);
  assert.deepEqual(unasked.asked, [], "GitHub is not asked about a project that is not on it");

  const onGitHub = projectFolder(t);
  const noRuns = await readProjectCi({ library, git: gitIn(onGitHub.folder), github: github(() => [], tap("ok")) });
  assert.equal(noRuns.written, false);
  assert.match(noRuns.written ? "" : noRuns.why, /no finished push run on trunk/);

  for (const id of contracts) assert.equal((await contractHealth(library).health(id)).verified.state, "not-checked");
  assert.equal((await contractHealth(library).projectTree()).unverified, true, "nothing verifies the project's health");
});

test("3.2 · an SSH host-alias origin (git@github.com-website:owner/repo.git) reads as owner/repo, plain github.com origins read as before, and a non-GitHub origin reads undefined", () => {
  assert.equal(repositoryOf("git@github.com-website:storytree-ai/storytree-website.git"), "storytree-ai/storytree-website");
  assert.equal(repositoryOf("git@github.com-website:storytree-ai/storytree-website"), "storytree-ai/storytree-website");
  assert.equal(repositoryOf("https://github.com/acme/shop.git"), "acme/shop");
  assert.equal(repositoryOf("git@github.com:acme/shop.git"), "acme/shop");
  assert.equal(repositoryOf("git@git.example.com:acme/shop.git"), undefined);
});

test("3.3 a job log holding terminal escape sequences is read all the same, from a gh that refuses to print one unless allowed (gh 2.102) as from one that prints it as it is", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-gh-"));
  t.after(() => removeTemp(folder));
  const log = "test\tRun npm test\t\u001b[32mok 1 - 1.1 · Your information page shows the form\u001b[0m\n";
  const strict = path.join(folder, "gh-strict.mjs");
  writeFileSync(strict, `if (!process.argv.includes("--allow-escape-sequences")) { process.stderr.write("the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway\\n"); process.exit(1); }\nprocess.stdout.write(${JSON.stringify(log)});\n`);
  const plain = path.join(folder, "gh-plain.mjs");
  writeFileSync(plain, `if (process.argv.includes("--allow-escape-sequences")) { process.stderr.write("unknown flag: --allow-escape-sequences\\n"); process.exit(1); }\nprocess.stdout.write(${JSON.stringify(log)});\n`);
  assert.equal(await ghApi(process.execPath, [strict]).text("repos/acme/shop/actions/jobs/1/logs"), log, path.basename(strict));
  assert.equal(await ghApi(process.execPath, [plain]).text("repos/acme/shop/actions/jobs/1/logs"), log, path.basename(plain));
});

test("3.18 · a Python story's pytest tests are verified from its CI as a JavaScript story's are: the run's commit's .py files under packages are read beside its JS and TS", async (t) => {
  const { library, capability } = await shopLibrary(t);
  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(path.join(folder, "packages/check-out/tests"), { recursive: true });
  writeFileSync(path.join(folder, "packages/check-out/pyproject.toml"), `[project]\nname = "check-out"\n`);
  writeFileSync(path.join(folder, "packages/check-out/tests/test_checkout.py"), ["def test_1_1_shows_the_form():", "    pass", "", "def test_1_2_shows_the_error():", "    pass"].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "checkout");
  git("remote", "add", "origin", "https://github.com/acme/shop.git");
  const log = [
    "2026-11-04T10:00:01.3000000Z PASSED tests/test_checkout.py::test_1_1_shows_the_form",
    "2026-11-04T10:00:01.4000000Z PASSED tests/test_checkout.py::test_1_2_shows_the_error",
  ].join("\n");
  const read = await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(git("rev-parse", "HEAD")), log) });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal((await contractHealth(library).projectTree()).stories[0]!.capabilities.find(({ id }) => id === capability)!.status, "healthy", "both contracts verified passing from packages/check-out/tests/test_checkout.py");
});

test("3.19 · on an imported repository, reading its CI writes each explored capability's own reading from the newest run's tests no contract claims, from CI with its commit and run; a reading no such test makes any more turns not checked", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(name);
  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-"));
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
      await removeTemp(folder);
    }
  });
  const { added: [story] } = await library.mapStories(folder, [{ package: ".", title: "shop", folders: ["./shop"] }]);
  const total = await library.addCapability({ story: story!.id, title: "Totals", covers: ["shop/src/total.js"] });
  const tax = await library.addCapability({ story: story!.id, title: "Tax", covers: ["shop/src/tax.js"] });
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(path.join(folder, "shop/src"), { recursive: true });
  mkdirSync(path.join(folder, "tools"));
  writeFileSync(path.join(folder, "tools/total.test.js"), `import { test } from "node:test";\ntest("sums the cart", () => {});\n`);
  writeFileSync(path.join(folder, "shop/src/total.js"), "export const total = () => 0;\n");
  writeFileSync(path.join(folder, "shop/src/tax.js"), "export const tax = () => 0;\n");
  writeFileSync(path.join(folder, "shop/src/total.test.js"), `import { test } from "node:test";\nimport { total } from "./total.js";\ntest("sums the cart", () => {});\n`);
  writeFileSync(path.join(folder, "shop/src/tax.test.js"), `import { test } from "node:test";\nimport { tax } from "./tax.js";\ntest("adds the tax", () => {});\n`);
  git("add", ".");
  git("commit", "-q", "-m", "shop");
  git("remote", "add", "origin", "https://github.com/acme/shop.git");
  const commit = git("rev-parse", "HEAD");
  const log = (...lines: string[]) => ["2026-11-07T10:00:00.0000000Z TAP version 13", ...lines.map((line) => `2026-11-07T10:00:00.1000000Z ${line}`)].join("\n");
  const unclaimed = async (id: string) => (await contractHealth(library).projectTree()).stories[0]!.capabilities.find((capability) => capability.id === id)!.unclaimed;

  const first = await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), log("not ok 1 - sums the cart", "ok 2 - adds the tax")) });
  assert.equal(first.written, true, first.written ? "" : first.why);
  assert.equal((await contractHealth(library).health(total.id)).verified.state, "failing", "its failing test, which no contract claims, reaches shop/src/total.js");
  assert.equal((await contractHealth(library).health(tax.id)).verified.state, "passing");
  assert.equal((await contractHealth(library).health(story!.id)).verified.state, "failing", "the island reads red");
  const reading = await unclaimed(total.id);
  assert.equal(reading?.by, VERIFIED_BY_PROJECT_CI);
  assert.match(reading?.note ?? "", new RegExp(`at commit ${commit.slice(0, 12)}.*actions/runs/7`), reading?.note);

  await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), log("not ok 1 - sums the cart")) });
  assert.equal((await unclaimed(tax.id))?.state, "not-checked", "the tax test is gone from the newest run");
  assert.equal((await contractHealth(library).health(total.id)).verified.state, "failing");
});

test("3.4 a story whose tests live in its package's own test folder, outside src, is verified from its CI as one with them under src is", async (t) => {
  const { library, capability } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t, "https://github.com/acme/shop.git", "test");
  const read = await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), tap("ok")) });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal((await contractHealth(library).projectTree()).stories[0]!.capabilities.find(({ id }) => id === capability)!.status, "healthy", "both contracts verified passing from packages/check-out/test");
});

test("3.5 a job the run skipped, which has no log, is passed over: the run's other jobs are read all the same", async (t) => {
  const { library, capability } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const asked = github(pushRunsOnTrunk(commit), tap("ok"));
  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(read.written && read.tests, 2, "the job that ran is read");
  assert.equal(asked.asked.includes("repos/acme/shop/actions/jobs/71/logs"), false, "the skipped job's log is not asked for");
  assert.equal((await contractHealth(library).projectTree()).stories[0]!.capabilities.find(({ id }) => id === capability)!.status, "healthy");
});

test("3.6 a cancelled job without a log leaves available results readable and contracts without evidence not checked", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const asked = github(pushRunsOnTrunk(commit), "ok 1 - 1.1 your information page shows the form", [
    { id: 70, conclusion: "success" }, { id: 71, conclusion: "cancelled" },
  ]);
  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(read.written && read.tests, 1);
  assert.equal(read.written && read.passing, 1);
  assert.equal((await contractHealth(library).health(contracts[0]!)).verified.state, "passing");
  assert.equal((await contractHealth(library).health(contracts[1]!)).verified.state, "not-checked", "no result must not become a pass");
});

test("3.6 available test results in a cancelled job beside a whole one still count, including failures", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const asked = github(pushRunsOnTrunk(commit), tap("not ok"), [{ id: 70, conclusion: "cancelled" }, { id: 72, conclusion: "success" }]);
  const readLog = asked.text;
  asked.text = async (route) => (route.endsWith("/72/logs") ? "ok 1 - 1.1 your information page shows the form" : readLog(route));
  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written && read.tests, 3);
  assert.equal((await contractHealth(library).health(contracts[0]!)).verified.state, "passing");
  assert.equal((await contractHealth(library).health(contracts[1]!)).verified.state, "failing");
});

test("3.6 authentication and unrelated log errors remain visible without writing partial verdicts", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  for (const [conclusion, message] of [
    ["cancelled", "HTTP 401"], ["cancelled", "HTTP 403"], ["cancelled", "HTTP 500"],
    ["cancelled", "connection reset"], ["success", "HTTP 404"], ["failure", "HTTP 404"],
  ]) {
    const asked = github(pushRunsOnTrunk(commit), tap("ok"), [{ id: 70, conclusion: "success" }, { id: 71, conclusion: conclusion! }]);
    const readLog = asked.text;
    const error = Object.assign(new Error("gh failed"), { stderr: `gh: ${message}` });
    asked.text = async (route) => {
      if (route.endsWith("/71/logs")) throw error;
      return readLog(route);
    };
    await assert.rejects(readProjectCi({ library, git: gitIn(folder), github: asked }), (caught) => caught === error, `${conclusion}: ${message}`);
    for (const id of contracts) assert.equal((await contractHealth(library).health(id)).verified.state, "not-checked");
  }
});

test("3.7 each job's results are read as its platform's: a test skipped on Windows for a platform reason and passed on the Linux and macOS jobs verifies passing, and a contract a skip leaves not checked records the skip's kind", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const posixSkip = "ok 1 - 1.1 your information page shows the form # SKIP platform:posix: a stand-in gh on PATH must be an .exe on Windows";
  const logs: Record<number, string> = {
    70: [posixSkip, "ok 2 - 1.2 missing details show the error # SKIP owner: needs a signed-in account"].join("\n"),
    71: ["ok 1 - 1.1 your information page shows the form", "ok 2 - 1.2 missing details show the error # SKIP owner: needs a signed-in account"].join("\n"),
    72: ["ok 1 - 1.1 your information page shows the form", "ok 2 - 1.2 missing details show the error # SKIP owner: needs a signed-in account"].join("\n"),
  };
  const asked = github(pushRunsOnTrunk(commit), "", [
    { id: 70, conclusion: "success", name: "verify on Windows", labels: ["windows-latest"] },
    { id: 71, conclusion: "success", name: "verify on Linux", labels: ["ubuntu-latest"] },
    { id: 72, conclusion: "success", name: "verify on macOS", labels: ["macos-latest"] },
  ]);
  asked.text = async (route) => logs[Number(/jobs\/(\d+)\/logs$/.exec(route)?.[1])] ?? "";
  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written, true, read.written ? "" : read.why);
  const [first, second] = await Promise.all(contracts.map((id) => contractHealth(library).health(id)));
  assert.equal(first!.verified.state, "passing", "Linux and macOS, the platforms it needs, passed it");
  assert.equal(second!.verified.state, "not-checked");
  assert.equal(second!.verified.skip, "owner", "the skip's kind is recorded, so the worklist says who moves it");
});

test("3.16 · a reading whose run had no macOS job leaves a contract's earlier macOS pass standing against its platform:darwin skip, and one whose macOS job skipped it takes the pass away", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const darwinSkip = "ok 1 - 1.1 your information page shows the form # SKIP platform:darwin-arm64: only an Apple Silicon Mac can run it";
  const job = (id: number, name: string, label: string) => ({ id, conclusion: "success", name, labels: [label] });
  const read = async (jobs: { id: number; conclusion: string; name: string; labels: string[] }[], logs: Record<number, string>) => {
    const asked = github(pushRunsOnTrunk(commit), "", jobs);
    asked.text = async (route) => [logs[Number(/jobs\/(\d+)\/logs$/.exec(route)?.[1])], "ok 2 - 1.2 missing details show the error"].join("\n");
    const reading = await readProjectCi({ library, git: gitIn(folder), github: asked });
    assert.equal(reading.written, true, reading.written ? "" : reading.why);
    return (await contractHealth(library).health(contracts[0]!))!.verified;
  };
  const linux = job(71, "verify on Linux", "ubuntu-latest");
  const windows = job(72, "verify on Windows", "windows-latest");
  const mac = job(73, "verify on macOS", "macos-latest");
  assert.equal((await read([linux, mac], { 71: darwinSkip, 73: "ok 1 - 1.1 your information page shows the form" })).state, "passing", "the macOS job passed it");
  assert.equal((await read([linux, windows], { 71: darwinSkip, 72: darwinSkip })).state, "passing", "a run with no macOS job could not re-run it, so the macOS pass stands");
  const taken = await read([linux, mac], { 71: darwinSkip, 73: darwinSkip });
  assert.equal(taken.state, "not-checked", "a run whose macOS job skipped it did not reproduce the pass");
  assert.equal(taken.skip, "platform:darwin");
});

test("3.8 a cancelled push run, superseded before its slowest job finished, is passed over: the newest finished push run that ran to its end is read, and a branch whose every finished run was cancelled writes nothing and says why", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const runs = (conclusions: string[]) => (query: URLSearchParams) =>
    pushRunsOnTrunk(commit)(query).length === 0 ? [] : conclusions.map((conclusion, at) => ({ id: at === conclusions.length - 1 ? 7 : 90 + at, conclusion, head_sha: commit, html_url: `https://github.com/acme/shop/actions/runs/${at === conclusions.length - 1 ? 7 : 90 + at}` }));
  const asked = github(runs(["cancelled", "cancelled", "success"]), tap("ok"));
  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(read.written && read.run, "https://github.com/acme/shop/actions/runs/7", "the run that ran to its end is read");
  assert.equal(asked.asked.some((route) => /runs\/9\d\/jobs/.test(route)), false, "no cancelled run's jobs are asked for");
  for (const id of contracts) assert.equal((await contractHealth(library).health(id)).verified.state, "passing");

  const { library: other, contracts: untouched } = await shopLibrary(t);
  const none = await readProjectCi({ library: other, git: gitIn(folder), github: github(runs(["cancelled", "cancelled"]), tap("ok")) });
  assert.equal(none.written, false);
  assert.match(none.written ? "" : none.why, /cancelled/);
  for (const id of untouched) assert.equal((await contractHealth(other).health(id)).verified.state, "not-checked");
});

test("3.8 a push run that concludes failure only because a newer push cancelled the jobs that ran its tests is passed over like a cancelled run: the next run back is read, while a run with one whole test job beside a cancelled one is read", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const jobsOf: Record<number, { id: number; conclusion: string; name: string }[]> = {
    91: [{ id: 80, conclusion: "cancelled", name: "verify on Linux" }, { id: 81, conclusion: "cancelled", name: "verify on Windows" }, { id: 82, conclusion: "failure", name: "verify" }],
    7: [{ id: 70, conclusion: "success", name: "verify on Linux" }, { id: 72, conclusion: "success", name: "verify" }],
  };
  const logs: Record<number, string> = { 80: tap("not ok").split("\n").slice(0, 2).join("\n"), 81: "", 82: "verify on Linux: cancelled", 70: tap("ok"), 72: "all platforms passed" };
  const run = (id: number, conclusion: string) => ({ id, conclusion, head_sha: commit, html_url: `https://github.com/acme/shop/actions/runs/${id}` });
  const fake = (runs: object[]) => {
    const asked = github((query) => (pushRunsOnTrunk(commit)(query).length === 0 ? [] : runs), "");
    const json = asked.json;
    asked.json = async (route) => {
      const id = /actions\/runs\/(\d+)\/jobs$/.exec(route)?.[1];
      return id === undefined ? json(route) : { jobs: jobsOf[Number(id)] ?? [] };
    };
    asked.text = async (route) => logs[Number(/jobs\/(\d+)\/logs$/.exec(route)?.[1])] ?? "";
    return asked;
  };

  const read = await readProjectCi({ library, git: gitIn(folder), github: fake([run(91, "failure"), run(7, "success")]) });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(read.written && read.run, "https://github.com/acme/shop/actions/runs/7", "the run whose test jobs were cancelled is passed over");
  for (const id of contracts) assert.equal((await contractHealth(library).health(id)).verified.state, "passing");

  jobsOf[92] = [{ id: 70, conclusion: "success", name: "verify on Linux" }, { id: 81, conclusion: "cancelled", name: "verify on Windows" }, { id: 82, conclusion: "failure", name: "verify" }];
  const partly = await readProjectCi({ library, git: gitIn(folder), github: fake([run(92, "failure"), run(7, "success")]) });
  assert.equal(partly.written && partly.run, "https://github.com/acme/shop/actions/runs/92");

  const { library: other, contracts: untouched } = await shopLibrary(t);
  const none = await readProjectCi({ library: other, git: gitIn(folder), github: fake([run(91, "failure")]) });
  assert.equal(none.written, false);
  assert.match(none.written ? "" : none.why, /cancelled/);
  for (const id of untouched) assert.equal((await contractHealth(other).health(id)).verified.state, "not-checked");
});

test("3.10 on a branch that merges through GitHub's merge queue, whose push runs are cancelled by the next merge, the queue's finished run of a commit the default branch holds is read in its push run's place; a queue run of a commit that never reached the default branch, or of another branch's queue, is not", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const other = "f".repeat(40);
  const queue = (id: number, sha: string, branch = "trunk") => ({ id, conclusion: "success", head_sha: sha, head_branch: `gh-readonly-queue/${branch}/pr-${id}-${"0".repeat(40)}`, html_url: `https://github.com/acme/shop/actions/runs/${id}` });
  const asked = github((query) => {
    if (query.get("status") !== "completed") return [];
    if (query.get("event") === "push" && query.get("branch") === "trunk") return [{ id: 95, conclusion: "cancelled", head_sha: commit, html_url: "https://github.com/acme/shop/actions/runs/95" }];
    if (query.get("event") === "merge_group") return [queue(97, other), queue(96, commit, "main"), queue(7, commit)];
    return [];
  }, tap("ok"));
  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(read.written && read.run, "https://github.com/acme/shop/actions/runs/7", "the queue's run of the default branch's commit is read");
  assert.equal(read.written && read.commit, commit);
  assert.equal(asked.asked.some((route) => /runs\/9\d\/jobs/.test(route)), false, "neither the cancelled push run nor a queue run of another commit or branch is read");
  for (const id of contracts) assert.equal((await contractHealth(library).health(id)).verified.state, "passing");
});

test("3.11 of the merge queue's runs of a commit, only the one of the push run's own workflow is read: a newer queue run of another workflow, which uploads no test results, is passed over", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const queue = (id: number, workflow_id: number) => ({ id, workflow_id, conclusion: "success", head_sha: commit, head_branch: `gh-readonly-queue/trunk/pr-${id}-${"0".repeat(40)}`, html_url: `https://github.com/acme/shop/actions/runs/${id}` });
  const asked = github((query) => {
    if (query.get("status") !== "completed") return [];
    if (query.get("event") === "push" && query.get("branch") === "trunk") return [{ id: 95, workflow_id: 1, conclusion: "cancelled", head_sha: commit, html_url: "https://github.com/acme/shop/actions/runs/95" }];
    if (query.get("event") === "merge_group") return [queue(98, 2), queue(7, 1)];
    return [];
  }, tap("ok"));
  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(read.written && read.run, "https://github.com/acme/shop/actions/runs/7", "the CI workflow's queue run is read");
  assert.equal(asked.asked.some((route) => route.includes("runs/98/")), false, "the other workflow's queue run is never read");
  for (const id of contracts) assert.equal((await contractHealth(library).health(id)).verified.state, "passing");
});

test("3.15 a push run that ran no tests, because it stands on the merge queue's run of its commit, is passed over: the queue's run is read and judges every story, rather than the empty push run ending the looking", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const run = (id: number, extra: object = {}) => ({ id, workflow_id: 1, conclusion: "success", head_sha: commit, html_url: `https://github.com/acme/shop/actions/runs/${id}`, ...extra });
  const logs: Record<number, string> = { 80: "The merge queue's run passed verify on this commit; this push stands on it.", 70: tap("ok") };
  const asked = github((query) => {
    if (query.get("status") !== "completed") return [];
    if (query.get("event") === "push" && query.get("branch") === "trunk") return [run(8)];
    if (query.get("event") === "merge_group") return [run(7, { head_branch: `gh-readonly-queue/trunk/pr-7-${"0".repeat(40)}` })];
    return [];
  }, "");
  const json = asked.json;
  asked.json = async (route) => {
    const id = /actions\/runs\/(\d+)\/jobs$/.exec(route)?.[1];
    return id === undefined ? json(route) : { jobs: [{ id: Number(id) * 10, conclusion: "success", name: "verify on Linux" }, { id: Number(id) * 10 + 1, conclusion: "skipped" }] };
  };
  asked.text = async (route) => logs[Number(/jobs\/(\d+)\/logs$/.exec(route)?.[1])] ?? "";
  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(read.written && read.run, "https://github.com/acme/shop/actions/runs/7", "the queue's run, which ran the tests, is the reading's");
  assert.equal(read.written && read.tests, 2);
  for (const id of contracts) assert.equal((await contractHealth(library).health(id)).verified.state, "passing");
});

test("3.13 each run is scoped by the 'scope:' line its log opens with: a contract whose package the newest run left out is verified from the newest run that scoped it in, and a run that scoped every package in ends the looking", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const at = "2026-10-10T08:35:05.2765737Z";
  const affected = (...dirs: string[]) => `${at} scope: affected — ${dirs.join(", ") || "nothing"} — changed: ${dirs[0] ?? "nothing"}`;
  const logs: Record<number, string> = {
    70: affected("packages/arc-surface"),
    60: [affected("packages/check-out", "packages/web"), tap("ok")].join("\n"),
    50: [`${at} scope: full — everything — a root file changed`, tap("not ok")].join("\n"),
  };
  const run = (id: number) => ({ id, conclusion: "success", head_sha: commit, html_url: `https://github.com/acme/shop/actions/runs/${id}` });
  const fake = (runs: object[]) => {
    const asked = github((query) => (pushRunsOnTrunk(commit)(query).length === 0 ? [] : runs), "");
    const json = asked.json;
    asked.json = async (route) => {
      const id = /actions\/runs\/(\d+)\/jobs$/.exec(route)?.[1];
      return id === undefined ? json(route) : { jobs: [{ id: Number(id) * 10, conclusion: "success", name: "verify on Linux" }] };
    };
    asked.text = async (route) => logs[Number(/jobs\/(\d+)\/logs$/.exec(route)?.[1])] ?? "";
    return asked;
  };

  const asked = fake([run(7), run(6), run(5)]);
  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(read.written && read.run, "https://github.com/acme/shop/actions/runs/7", "the newest run is the reading's");
  for (const id of contracts) {
    const { verified } = await contractHealth(library).health(id);
    assert.equal(verified.state, "passing", "the newest run that scoped check-out in passed both");
    assert.match(verified.note ?? "", /run https:\/\/github\.com\/acme\/shop\/actions\/runs\/6$/, "the verdict names the run it came from");
  }
  assert.equal(asked.asked.some((route) => route.includes("runs/5/")), false, "once every package is scoped in, no older run is read");

  const whole = fake([run(5), run(6)]);
  await readProjectCi({ library, git: gitIn(folder), github: whole });
  assert.equal((await contractHealth(library).health(contracts[1]!)).verified.state, "failing");
  assert.equal(whole.asked.some((route) => route.includes("runs/6/")), false);
});

async function voicePlugin(library: Library, folder: string): Promise<{ contract: string; commit: string }> {
  const imported = await library.importPluginPlan("voice", {
    story: { title: "Talk by voice" },
    capabilities: [{ title: "1 · Listening", proposed: false, contracts: [{ title: "1.1 · Listening hears a word" }] }],
  });
  const story = (await library.projectTree()).stories.find(({ id }) => id === imported.story)!;
  mkdirSync(path.join(folder, "factory/plugins/voice/src"), { recursive: true });
  writeFileSync(path.join(folder, "factory/plugins/voice/src/listen.test.js"), `import { test } from "node:test";\ntest("1.1 listening hears a word", () => {});\n`);
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("add", ".");
  git("commit", "-q", "-m", "voice");
  return { contract: story.capabilities[0]!.contracts[0]!.id, commit: git("rev-parse", "HEAD") };
}

const heard = (result: "ok" | "not ok") => ["2026-10-10T08:35:06.0000000Z TAP version 13", `2026-10-10T08:35:06.1000000Z ${result} 1 - 1.1 listening hears a word`].join("\n");

test("3.1 · a plugin story's tests under factory/plugins/<name>/ in the run's commit are read and credit its contract", async (t) => {
  const { library } = await shopLibrary(t);
  const { folder } = projectFolder(t);
  const { contract, commit } = await voicePlugin(library, folder);

  const read = await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), heard("ok")) });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal((await contractHealth(library).health(contract)).verified.state, "passing");
});

test("3.13 · a run whose 'scope:' line names factory/plugins/<name> judges that plugin's contracts, and a plugin the newest run left out is verified from the newest run that scoped it in", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder } = projectFolder(t);
  const { contract, commit } = await voicePlugin(library, folder);
  const affected = (dir: string) => `2026-10-10T08:35:05.2765737Z scope: affected — ${dir} — changed: ${dir}`;
  const logs: Record<number, string> = {
    70: [affected("packages/check-out"), tap("ok")].join("\n"),
    60: [affected("factory/plugins/voice"), heard("not ok")].join("\n"),
    50: ["2026-10-10T08:35:05.2765737Z scope: full — everything — a root file changed", tap("not ok"), heard("ok")].join("\n"),
  };
  const run = (id: number) => ({ id, conclusion: "success", head_sha: commit, html_url: `https://github.com/acme/shop/actions/runs/${id}` });
  const asked = github((query) => (pushRunsOnTrunk(commit)(query).length === 0 ? [] : [run(7), run(6), run(5)]), "");
  const json = asked.json;
  asked.json = async (route) => {
    const id = /actions\/runs\/(\d+)\/jobs$/.exec(route)?.[1];
    return id === undefined ? json(route) : { jobs: [{ id: Number(id) * 10, conclusion: "success", name: "verify on Linux" }] };
  };
  asked.text = async (route) => logs[Number(/jobs\/(\d+)\/logs$/.exec(route)?.[1])] ?? "";

  const read = await readProjectCi({ library, git: gitIn(folder), github: asked });
  assert.equal(read.written, true, read.written ? "" : read.why);
  const { verified } = await contractHealth(library).health(contract);
  assert.equal(verified.state, "failing", "the run that scoped the plugin in failed its test");
  assert.match(verified.note ?? "", /run https:\/\/github\.com\/acme\/shop\/actions\/runs\/6$/);
  for (const id of contracts) assert.equal((await contractHealth(library).health(id)).verified.state, "passing", "check-out is read from the newest run");
});

test("4.2 a CI reading writes a skip as a test run does: a verdict the newest run skipped is marked not re-run at its commit and run, carrying that verdict, and the same mark is not written again", async (t) => {
  const { library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), tap("ok")) });
  const passed = (await contractHealth(library).health(contracts[1]!)).verified;
  assert.equal(passed.state, "passing");

  const skipped = [tap("ok").split("\n")[1]!, "ok 2 - 1.2 missing details show the error # SKIP owner: needs a signed-in account"].join("\n");
  await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), skipped) });
  const marked = (await contractHealth(library).health(contracts[1]!)).verified;
  assert.equal(marked.state, "not-checked");
  assert.equal(marked.skip, "owner");
  assert.deepEqual(marked.was, { state: "passing", at: passed.at }, "the verdict it did not reproduce is carried");
  assert.match(marked.note ?? "", new RegExp(`^not re-run at commit ${commit.slice(0, 12)}, run https://github\\.com/acme/shop/actions/runs/7: 1 of 1 tests skipped`));

  await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), skipped) });
  assert.equal((await contractHealth(library).healthHistory(contracts[1]!)).filter(({ column }) => column === "verified").length, 2, "an entry already saying the same is not written again");
});

test("3.28 · reading a project's CI reads the run's commit's files under a planned story's folders, the project's top included, so a numbered pytest test in tests/ credits that story's contract", async (t) => {
  const { library } = await shopLibrary(t);
  const api = await library.addStory({ title: "Api", folders: ["."] });
  const capability = await library.addCapability({ title: "2 · Api", story: api.id, proposed: false });
  const contract = await library.addContract({ title: "2.1 · it answers", capability: capability.id });
  const { folder } = projectFolder(t);
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  mkdirSync(path.join(folder, "tests"));
  writeFileSync(path.join(folder, "tests/test_2_1_api.py"), "def test_2_1_answers():\n    pass\n");
  git("add", ".");
  git("commit", "-q", "-m", "api tests");
  const commit = git("rev-parse", "HEAD");
  const log = [tap("ok"), "2026-11-23T10:00:01.3000000Z PASSED tests/test_2_1_api.py::test_2_1_answers"].join("\n");

  const read = await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), log) });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.deepEqual(read.written && read.uncredited, []);
  const health = await contractHealth(library).health(contract.id);
  assert.equal(health!.verified.state, "passing");
  assert.match(health!.verified.note ?? "", new RegExp(`1/1 tests passed, at commit ${commit.slice(0, 12)}`));
});

test("3.30 · reading a project's CI credits a planned story's numbered node:test test in src/x.test.ts under its folders, the project's top included, from a spec-reporter log, as it does its pytest tests", async (t) => {
  const { library } = await shopLibrary(t);
  const api = await library.addStory({ title: "Api", folders: ["."] });
  const capability = await library.addCapability({ title: "2 · Api", story: api.id, proposed: false });
  const contract = await library.addContract({ title: "2.1 · it answers", capability: capability.id });
  const { folder } = projectFolder(t);
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  mkdirSync(path.join(folder, "src"));
  writeFileSync(path.join(folder, "src/x.test.ts"), [`import { test } from "node:test";`, `test("2.1 · it answers", () => {});`].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "api tests");
  const commit = git("rev-parse", "HEAD");
  const log = [tap("ok"), "2026-11-23T10:00:01.3000000Z ✔ 2.1 · it answers (1.2ms)"].join("\n");

  const read = await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(commit), log) });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.deepEqual(read.written && read.uncredited, []);
  const health = await contractHealth(library).health(contract.id);
  assert.equal(health!.verified.state, "passing");
  assert.match(health!.verified.note ?? "", new RegExp(`1/1 tests passed, at commit ${commit.slice(0, 12)}`));
});

test("3.26 · reading a project's CI returns every contract-numbered test of the newest run it credited to no story, with its reason and the one story its number would have matched: a numbered pytest test in a file outside every story's folder is named", async (t) => {
  const { library } = await shopLibrary(t);
  const story = (await library.projectTree()).stories[0]!.id;
  const { folder } = projectFolder(t);
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  mkdirSync(path.join(folder, "tests"));
  writeFileSync(path.join(folder, "tests/test_api.py"), "def test_1_2_answers():\n    pass\n");
  git("add", ".");
  git("commit", "-q", "-m", "api tests");
  const log = [tap("ok"), "2026-11-23T10:00:01.3000000Z PASSED tests/test_api.py::test_1_2_answers"].join("\n");

  const read = await readProjectCi({ library, git: gitIn(folder), github: github(pushRunsOnTrunk(git("rev-parse", "HEAD")), log) });
  assert.equal(read.written, true, read.written ? "" : read.why);
  assert.equal(read.written && read.tests, 3);
  assert.deepEqual(read.written && read.uncredited, [
    { test: "tests/test_api.py::test_1_2_answers", number: "1.2", reason: "no story's folder holds its file", story },
  ], "the checkout's two TAP tests are credited, so only the root's pytest test is named");
});

test("3.2 · repositoryOf gives every row of the shared GitHub remotes table its owner/name answer, or none", () => {
  for (const row of GITHUB_REMOTES) {
    const said = JSON.stringify(row.remote.slice(0, 80));
    const started = performance.now();
    const read = repositoryOf(row.remote);
    const took = performance.now() - started;
    assert.equal(read, row.repository === undefined ? undefined : `${row.repository.owner}/${row.repository.name}`, said);
    if (row.withinMs !== undefined) assert.ok(took < row.withinMs, `${said} took ${took}ms, over ${row.withinMs}ms`);
  }
});

test("2.15 · uncreditedContractsAt names every linked test-criterion contract without a creditable test at the commit, accepts numbered, helper-titled, pytest and provedBy tests and both non-test proof kinds, and ignores unlinked contracts and an increment with no links", async (t) => {
  const { library, capability, contracts } = await shopLibrary(t);
  const [credited, miscredited] = contracts;
  const explicit = await library.addContract({ title: "1.3 · An explicitly named test proves it", capability, provedBy: ["an unnumbered acceptance test"] });
  const agentic = await library.addContract({ title: "1.4 · A user accepts it", capability, proof: { by: "agentic-user-acceptance-testing", reason: "A user judges the result." } });
  const observed = await library.addContract({ title: "1.5 · The running system proves it", capability, proof: { by: "observability-as-proof", reason: "Only the running system shows it.", freshness: "2d", watcher: "the activity watcher" } });
  const missingTitle = "1.6 · A second missing guarantee is named";
  const missing = await library.addContract({ title: missingTitle, capability });
  await library.addContract({ title: "1.7 · An unlinked contract does not block", capability });
  const helped = await library.addContract({ title: "1.8 · A helper-titled test proves it", capability });
  const python = await library.addContract({ title: "1.9 · A pytest test proves it", capability });
  const otherStory = await library.addStory({ title: "Other" });
  const otherCapability = await library.addCapability({ title: "9 · Other work", story: otherStory.id });
  await library.addContract({ title: "1.2 · The other story's guarantee", capability: otherCapability.id });
  const arc = await library.createArc({ title: "Prove the work", intent: "Credit every guarantee", endState: "Every linked contract has proof" });
  const linked = [credited!, miscredited!, explicit.id, agentic.id, observed.id, missing.id, helped.id, python.id];
  const increment = await library.addIncrement({ arc: arc.id, title: "Prove the work", objective: "Credit every guarantee", body: "Read the tests at the head.", links: linked });
  const empty = await library.addIncrement({ arc: arc.id, title: "No guarantees", objective: "Change no contract", body: "No contract links." });
  const { folder } = projectFolder(t, null);
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  const commit = (message: string) => {
    git("add", ".");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  writeFileSync(path.join(folder, "packages/check-out/src/checkout.test.js"), [
    `import { test } from "node:test";`,
    `test("1.1 your information page shows the form", () => {});`,
    `test("an unnumbered acceptance test", () => {});`,
    "  const contract = (number, title, body) => test(number + \" [memory] \" + title, body);",
    `contract("1.8", "a helper-titled test proves it", () => {});`,
  ].join("\n"));
  mkdirSync(path.join(folder, "packages/check-out/tests"), { recursive: true });
  writeFileSync(path.join(folder, "packages/check-out/tests/test_checkout.py"), "def test_1_9_a_pytest_test_proves_it():\n    pass\n");
  mkdirSync(path.join(folder, "packages/other/src"), { recursive: true });
  writeFileSync(path.join(folder, "packages/other/src/other.test.js"), `import { test } from "node:test";\ntest("1.2 missing details show the error", () => {});\n`);
  const before = commit("tests before the missing guarantees are added");
  const health = await import("../index.js") as typeof import("../index.js") & {
    uncreditedContractsAt?: (args: { library: Library; git: Git; increment: string; commit: string }) => Promise<string[]>;
  };
  assert.ok(health.uncreditedContractsAt, "CI health exports uncreditedContractsAt beside readProjectCi");
  const uncredited = (id: string, at: string) => health.uncreditedContractsAt!({ library, git: gitIn(folder), increment: id, commit: at });
  assert.deepEqual(await uncredited(increment.id, before), ["1.2 · Missing details show the error", missingTitle],
    "both missing contracts are named in full; the other story's identical test title credits only that story");
  assert.deepEqual(await uncredited(empty.id, before), [], "an increment linking no contracts has nothing to refuse");
  await assert.rejects(uncredited(increment.id, "f".repeat(40)), "a commit the clone can neither read nor fetch is a failed check, not an acceptance");

  appendFileSync(path.join(folder, "packages/check-out/src/checkout.test.js"), [
    `\ntest("1.2 missing details show the error", () => {});`,
    `test("1.6 a second missing guarantee is named", () => {});`,
  ].join("\n"));
  const after = commit("numbered tests for the linked contracts");
  assert.deepEqual(await uncredited(increment.id, after), [], "the same linked contracts are accepted once their numbered tests are at the head");
  assert.deepEqual(await uncredited(increment.id, before), ["1.2 · Missing details show the error", missingTitle], "the earlier commit is still judged as it was");
});

test("2.15 · a linked contract on a story edge without a creditable test is named in full", async (t) => {
  const { library, capability } = await shopLibrary(t);
  const story = (await library.projectTree()).stories[0]!.id;
  const payment = await library.addCapability({ title: "2 · Payment pages", story });
  const edge = await library.addEdge({ from: capability, to: payment.id });
  const title = "1.3 · The checkout total reaches the payment page";
  const contract = await library.addContract({ title, edge: edge.id });
  const arc = await library.createArc({ title: "Prove the edge", intent: "Credit edge contracts", endState: "The edge contract has proof" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Prove the edge", objective: "Credit the edge contract", body: "Read the head tests.", links: [contract.id] });
  const { folder, commit } = projectFolder(t, null);
  assert.deepEqual(await uncreditedContractsAt({ library, git: gitIn(folder), increment: increment.id, commit }), [title]);
});

test("2.15 · an explicit test-criterion contract without a creditable test is named in full", async (t) => {
  const { library, capability } = await shopLibrary(t);
  const title = "1.3 · An explicit test criterion proves the checkout";
  const contract = await library.addContract({ title, capability, proof: { by: "test-criterion", reason: "A test judges the checkout." } });
  const arc = await library.createArc({ title: "Prove the criterion", intent: "Credit explicit test criteria", endState: "The explicit criterion has proof" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Prove the criterion", objective: "Credit the explicit criterion", body: "Read the head tests.", links: [contract.id] });
  const { folder, commit } = projectFolder(t, null);
  assert.deepEqual(await uncreditedContractsAt({ library, git: gitIn(folder), increment: increment.id, commit }), [title]);
});

test("2.15 · an increment linking only exempt non-test-proof contracts is accepted without reading the commit", async (t) => {
  const { library, capability } = await shopLibrary(t);
  const agentic = await library.addContract({ title: "1.3 · A user accepts the checkout", capability, proof: { by: "agentic-user-acceptance-testing", reason: "A user judges the result." } });
  const observed = await library.addContract({ title: "1.4 · The running checkout proves itself", capability, proof: { by: "observability-as-proof", reason: "Only the running system shows it.", freshness: "2d", watcher: "the checkout watcher" } });
  const arc = await library.createArc({ title: "Exempt proofs", intent: "Accept non-test proof", endState: "The exempt proofs need no tests" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Exempt proofs", objective: "Accept the non-test proofs", body: "No test criteria are linked.", links: [agentic.id, observed.id] });
  const { folder } = projectFolder(t, null);
  assert.deepEqual(await uncreditedContractsAt({ library, git: gitIn(folder), increment: increment.id, commit: "f".repeat(40) }), []);
});

test("2.15 · a pytest provedBy node id is credited with its file, class and test name", async (t) => {
  const { library, capability } = await shopLibrary(t);
  const node = "packages/check-out/tests/test_checkout.py::TestCheckout::test_unnumbered_acceptance";
  const contract = await library.addContract({ title: "1.3 · An unnumbered pytest node proves the checkout", capability, provedBy: [node] });
  const arc = await library.createArc({ title: "Prove the pytest node", intent: "Credit an explicit pytest node", endState: "The pytest node has proof" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Prove the pytest node", objective: "Credit the explicit pytest node", body: "Read the head tests.", links: [contract.id] });
  const { folder } = projectFolder(t, null);
  mkdirSync(path.join(folder, "packages/check-out/tests"), { recursive: true });
  writeFileSync(path.join(folder, "packages/check-out/tests/test_checkout.py"), "class TestCheckout:\n    def test_unnumbered_acceptance(self):\n        pass\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("add", ".");
  git("commit", "-q", "-m", "explicit pytest proof");
  const commit = git("rev-parse", "HEAD");
  assert.deepEqual(await uncreditedContractsAt({ library, git: gitIn(folder), increment: increment.id, commit }), []);
});
