import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { contractHealth } from "@storytree/contract-health";
import type { Library } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";

import { notFound, projectFolder, shopGitHub, shopLibrary } from "../../testing/shop.js";
import { gitIn, VERIFIED_BY_PROJECT_CI, type Git, type GitHub } from "./read-ci.js";

type Entry = { name: string; folder: string; identity: string };

type Pass = { projects: Entry[]; open: (name: string) => Promise<Library>; state: string; log: (line: string) => void; github?: GitHub; git?: (folder: string) => Git };

async function pass(options: Pass): Promise<void> {
  const { readProjectsCi } = await import("./projects-ci.js");
  await readProjectsCi(options);
}

const entry = (name: string, folder: string, identity = `db.local:5432/${name}#16384`): Entry => ({ name, folder, identity });

function plainFolder(t: { after(fn: () => void): void }): string {
  const folder = mkdtempSync(path.join(tmpdir(), "projects-ci-plain-"));
  t.after(() => removeTemp(folder));
  return folder;
}

function stateFile(t: { after(fn: () => void): void }): string {
  const folder = mkdtempSync(path.join(tmpdir(), "projects-ci-"));
  t.after(() => removeTemp(folder));
  return path.join(folder, "project-ci.json");
}

function opening(libraries: Record<string, Library>): { opened: string[]; open: (name: string) => Promise<Library> } {
  const opened: string[] = [];
  return {
    opened,
    open: async (name) => {
      opened.push(name);
      const library = libraries[name];
      assert.ok(library !== undefined, `no library for ${name}`);
      return library;
    },
  };
}

function several(byRepository: Record<string, GitHub>): GitHub {
  const of = (route: string) => byRepository[route.split("?")[0]!.split("/").slice(1, 3).join("/")]!;
  return { json: (route) => of(route).json(route), text: (route) => of(route).text(route) };
}

const logsAsked = (asked: readonly string[]) => asked.filter((route) => /\/jobs(?:\/\d+\/logs)?$/.test(route));

const verified = (library: Library, contracts: readonly string[]) =>
  Promise.all(contracts.map(async (id) => (await contractHealth(library).health(id)).verified));

const states = async (library: Library, contracts: readonly string[]) => (await verified(library, contracts)).map(({ state }) => state);

function assertSaid(lines: readonly string[], project: string, patterns: readonly RegExp[]): void {
  const naming = lines.filter((line) => line.includes(project) && patterns.every((pattern) => pattern.test(line)));
  assert.equal(naming.length, 1, `one line naming ${project} matching ${patterns.join(" ")}: ${JSON.stringify(lines)}`);
}

const counts = (passing: number, failing: number, notChecked: number) => [
  new RegExp(`\\b${passing}\\b[^,;0-9]*passing`),
  new RegExp(`\\b${failing}\\b[^,;0-9]*failing`),
  new RegExp(`\\b${notChecked}\\b[^,;0-9]*not checked`),
];

test("3.32 · With no map open, a pass reads a project's newest finished run into verified health from CI and says the run, commit and counts; a later pass with the same state file asks for no jobs or logs and does not open the library, and reads a newer run", async (t) => {
  const { project, library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const github = shopGitHub(commit);
  const { opened, open } = opening({ [project]: library });
  const lines: string[] = [];
  const options = { projects: [entry(project, folder)], open, state: stateFile(t), log: (line: string) => void lines.push(line), github };

  await pass(options);
  assert.deepEqual((await verified(library, contracts)).map(({ state, by, source }) => [state, by, source]), [["passing", VERIFIED_BY_PROJECT_CI, "ci"], ["passing", VERIFIED_BY_PROJECT_CI, "ci"]], JSON.stringify(lines));
  assertSaid(lines, project, [/actions\/runs\/7\b/, new RegExp(commit.slice(0, 7)), ...counts(2, 0, 0)]);
  assert.deepEqual(opened, [project]);

  const asked = github.asked.length;
  const said = lines.length;
  await pass(options);
  assert.deepEqual(github.asked.slice(asked).map((route) => route.split("?")[0]), ["repos/acme/shop", "repos/acme/shop/actions/workflows/storytree.yml/runs"], JSON.stringify(lines));
  assert.deepEqual(opened, [project], "the library is not opened for a run already read");
  assert.deepEqual(lines.slice(said).filter((line) => /passing/.test(line)), [], "nothing is said to have been read");

  github.newest.id = 8;
  github.newest.second = "not ok";
  await pass(options);
  assert.deepEqual(await states(library, contracts), ["passing", "failing"], JSON.stringify(lines));
  assertSaid(lines, project, [/actions\/runs\/8\b/, ...counts(1, 1, 0)]);

  const read = logsAsked(github.asked).length;
  await pass(options);
  assert.equal(logsAsked(github.asked).length, read, "the newer run is read once");
});

test("3.32 · A project with no storytree.yml workflow, or no finished push run of it, is passed over: not opened, nothing said of it, and the project after it is read", async (t) => {
  const { project, library, contracts } = await shopLibrary(t);
  const bare = projectFolder(t, "acme/bare");
  const idle = projectFolder(t, "acme/idle");
  const shop = projectFolder(t);
  const bareGitHub = shopGitHub(bare.commit, { repository: "acme/bare", wired: false });
  const idleGitHub = shopGitHub(idle.commit, { repository: "acme/idle", finished: false });
  const github = several({ "acme/bare": bareGitHub, "acme/idle": idleGitHub, "acme/shop": shopGitHub(shop.commit) });
  const { opened, open } = opening({ [project]: library });
  const lines: string[] = [];

  await pass({ projects: [entry("bare-project", bare.folder), entry("idle-project", idle.folder), entry(project, shop.folder)], open, state: stateFile(t), log: (line) => void lines.push(line), github });

  assert.deepEqual(await states(library, contracts), ["passing", "passing"], JSON.stringify(lines));
  assert.deepEqual(opened, [project]);
  assert.deepEqual(logsAsked([...bareGitHub.asked, ...idleGitHub.asked]), []);
  assert.deepEqual(lines.filter((line) => /bare-project|idle-project/.test(line)), [], "neither is a failure");
});

test("3.32 · A project whose look fails is said with its name and the failure, the projects after it are read, and it is read on a later pass while one already read is not", async (t) => {
  const broken = await shopLibrary(t);
  const shop = await shopLibrary(t);
  const goneFolder = projectFolder(t, "acme/gone");
  const brokenFolder = projectFolder(t, "acme/broken");
  const shopFolder = projectFolder(t);
  let failing = true;
  const goneGitHub = shopGitHub(goneFolder.commit, { repository: "acme/gone", before: async (route) => { throw notFound(route); } });
  const brokenGitHub = shopGitHub(brokenFolder.commit, {
    repository: "acme/broken",
    before: async (route) => { if (failing && route.endsWith("/jobs")) throw new Error(`Command failed: gh api ${route}\ngh: Server Error (HTTP 500)\n`); },
  });
  const shopHub = shopGitHub(shopFolder.commit);
  const github = several({ "acme/gone": goneGitHub, "acme/broken": brokenGitHub, "acme/shop": shopHub });
  const { open } = opening({ [broken.project]: broken.library, [shop.project]: shop.library });
  const lines: string[] = [];
  const options = {
    projects: [entry("gone-project", goneFolder.folder), entry(broken.project, brokenFolder.folder), entry(shop.project, shopFolder.folder)],
    open, state: stateFile(t), log: (line: string) => void lines.push(line), github,
  };

  await pass(options);
  assert.deepEqual(await states(shop.library, shop.contracts), ["passing", "passing"], JSON.stringify(lines));
  assertSaid(lines, "gone-project", [/Not Found \(HTTP 404\)/]);
  assertSaid(lines, broken.project, [/Server Error \(HTTP 500\)/]);
  assertSaid(lines, shop.project, counts(2, 0, 0));
  assert.deepEqual(await states(broken.library, broken.contracts), ["not-checked", "not-checked"]);

  failing = false;
  const shopRead = logsAsked(shopHub.asked).length;
  await pass(options);
  assert.deepEqual(await states(broken.library, broken.contracts), ["passing", "passing"], JSON.stringify(lines));
  assert.equal(logsAsked(shopHub.asked).length, shopRead, "the project already read is not read again");

  const brokenRead = logsAsked(brokenGitHub.asked).length;
  await pass(options);
  assert.equal(logsAsked(brokenGitHub.asked).length, brokenRead, "both runs are kept as read");
  assert.equal(logsAsked(shopHub.asked).length, shopRead);
});

test("3.32 · A reading that wrote nothing, its commit neither in the clone nor fetchable, is said with its why and tried again on the next pass", async (t) => {
  const { project, library, contracts } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const github = shopGitHub(commit);
  const { open } = opening({ [project]: library });
  const lines: string[] = [];
  let missing = true;
  const git = (where: string): Git => {
    const real = gitIn(where);
    return async (args) => {
      if (missing && ["ls-tree", "show", "fetch"].includes(args[0]!)) throw new Error("fatal: Not a valid object name");
      return real(args);
    };
  };
  const options = { projects: [entry(project, folder)], open, state: stateFile(t), log: (line: string) => void lines.push(line), github, git };

  await pass(options);
  const why = `Run https://github.com/acme/shop/actions/runs/7 tested commit ${commit}, which this clone does not have and could not fetch; pull, then read again.`;
  assert.equal(lines.filter((line) => line.includes(project) && line.includes(why)).length, 1, JSON.stringify(lines));
  assert.deepEqual(await states(library, contracts), ["not-checked", "not-checked"]);

  missing = false;
  await pass(options);
  assert.deepEqual(await states(library, contracts), ["passing", "passing"], JSON.stringify(lines));
});

test("3.32 · A state file that is not readable JSON reads as none: the run is read again, and the pass after does not read it", async (t) => {
  const { project, library } = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const github = shopGitHub(commit);
  const { open } = opening({ [project]: library });
  const lines: string[] = [];
  const state = stateFile(t);
  const options = { projects: [entry(project, folder)], open, state, log: (line: string) => void lines.push(line), github };

  await pass(options);
  const once = logsAsked(github.asked).length;
  assert.equal(once, 2, JSON.stringify(lines));
  writeFileSync(state, "{ half a fi");
  await pass(options);
  assert.equal(logsAsked(github.asked).length, 2 * once, JSON.stringify(lines));
  await pass(options);
  assert.equal(logsAsked(github.asked).length, 2 * once, "the state file is whole again");
});

const unreadable: { what: string; folder: (t: { after(fn: () => void): void }) => string }[] = [
  { what: "whose checkout folder is missing", folder: (t) => path.join(plainFolder(t), "moved-away") },
  { what: "whose checkout folder is not a git repository", folder: plainFolder },
  { what: "whose checkout has no origin remote", folder: (t) => {
    const { folder } = projectFolder(t, "acme/lost");
    execFileSync("git", ["-C", folder, "remote", "remove", "origin"]);
    return folder;
  } },
  { what: "whose origin is not on GitHub", folder: (t) => {
    const { folder } = projectFolder(t, "acme/lost");
    execFileSync("git", ["-C", folder, "remote", "set-url", "origin", "https://gitlab.com/acme/lost.git"]);
    return folder;
  } },
];

for (const { what, folder: lost } of unreadable) {
  test(`3.32 · A project ${what} is said by name, not opened, and the project after it is read`, async (t) => {
    const { project, library, contracts } = await shopLibrary(t);
    const shop = projectFolder(t);
    const github = shopGitHub(shop.commit);
    const { opened, open } = opening({ [project]: library });
    const lines: string[] = [];

    await pass({ projects: [entry("lost-project", lost(t)), entry(project, shop.folder)], open, state: stateFile(t), log: (line) => void lines.push(line), github });

    assert.deepEqual(await states(library, contracts), ["passing", "passing"], JSON.stringify(lines));
    assertSaid(lines, "lost-project", [/origin|repository|checkout|folder|director/i]);
    assert.deepEqual(lines.filter((line) => line.includes("lost-project") && /passing/.test(line)), [], "nothing is said to have been read");
    assert.deepEqual(opened, [project]);
    assert.deepEqual(github.asked.filter((route) => !/^repos\/acme\/shop(?:[/?]|$)/.test(route)), []);
  });
}

test("3.32 · The last run read is kept under the project's identity: the same name under another identity with the same state file is read again, into its library, and the first identity's entry is kept", async (t) => {
  const first = await shopLibrary(t);
  const second = await shopLibrary(t);
  const { folder, commit } = projectFolder(t);
  const github = shopGitHub(commit);
  const lines: string[] = [];
  const state = stateFile(t);
  const passAs = (identity: string, library: Library) => pass({ projects: [entry("shop", folder, identity)], open: opening({ shop: library }).open, state, log: (line) => void lines.push(line), github });
  const before = "db.old:5432/shop#16384";
  const after = "db.new:5432/shop#16384";

  await passAs(before, first.library);
  const kept = JSON.parse(readFileSync(state, "utf8"));
  const once = logsAsked(github.asked).length;

  await passAs(after, second.library);
  assert.equal(logsAsked(github.asked).length, 2 * once, `read again under the new identity: ${JSON.stringify(lines)}`);
  assert.deepEqual(await states(second.library, second.contracts), ["passing", "passing"], JSON.stringify(lines));
  assert.deepEqual(kept, { [before]: 7 });
  assert.deepEqual(JSON.parse(readFileSync(state, "utf8")), { [before]: 7, [after]: 7 });

  await passAs(before, first.library);
  await passAs(after, second.library);
  assert.equal(logsAsked(github.asked).length, 2 * once, "each identity's run is kept as read");
});

test("3.34 · The line a pass says counts as not checked every planned contract with no passing or failing verdict, one no test matched, on an edge or in a proposed part included", async (t) => {
  const { project, library, story, capability, contracts } = await shopLibrary(t);
  await library.addContract({ title: "1.3 · A saved basket is restored", capability });
  const proved = await library.addContract({ title: "1.4 · A paid order is not charged twice", capability });
  await contractHealth(library).recordVerified(proved.id, "passing", { by: VERIFIED_BY_PROJECT_CI, source: "ci" });
  const payment = await library.addCapability({ title: "2 · Payment pages", story, proposed: true });
  await library.addContract({ title: "2.1 · The card form refuses an expired card", capability: payment.id });
  const edge = await library.addEdge({ from: capability, to: payment.id });
  await library.addContract({ title: "The basket total reaches the payment page", edge: edge.id });
  const { folder, commit } = projectFolder(t);
  const github = shopGitHub(commit);
  github.newest.second = "not ok";
  const { open } = opening({ [project]: library });
  const lines: string[] = [];
  const options = { projects: [entry(project, folder)], open, state: stateFile(t), log: (line: string) => void lines.push(line), github };

  await pass(options);
  assert.deepEqual(await states(library, contracts), ["passing", "failing"], JSON.stringify(lines));
  assertSaid(lines, project, [/actions\/runs\/7\b/, ...counts(1, 1, 3)]);

  github.newest.id = 8;
  github.newest.second = "skipped";
  await pass(options);
  assert.deepEqual(await states(library, contracts), ["passing", "not-checked"], JSON.stringify(lines));
  assertSaid(lines, project, [/actions\/runs\/8\b/, ...counts(1, 0, 4)]);
});
