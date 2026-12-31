import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { removeTemp } from "@storytree/test-waits";
import { CATALOGUE } from "@storytree/map-renderer/actions";
import { type CandidatePorts, type LagVerdict, type PublishedBuild, stableCandidate } from "./stable-candidate.js";
import { appCode, lagVerdicts, releaseCommit, releasePlatforms, releaseRunPassed, sameAppCode } from "./stable-github.js";
import * as stableGithub from "./stable-github.js";
import type { StableManifest } from "./stable-pin.js";

type HealthRun = Parameters<typeof stableGithub.lagReadings>[2][number];

const NOW = "2026-10-16T12:00:00.000Z";
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3600_000).toISOString();
const pin = { version: "0.3.10", pin: { covers: ["windows", "mac", "linux"] } } as unknown as StableManifest;

const lagWithin = (commit: string, run = 7): LagVerdict[] => [
  { contract: "contract_island", state: "passing", commit, note: `open-most-island within the margin of its baseline c10; close-panel within the margin of its baseline c10, evidence pnpm lag:box, run ${run}, at commit ${commit}` },
  { contract: "contract_start", state: "passing", commit, note: `open-app-kept within the margin of its baseline c10, evidence pnpm lag:box, run ${run}, at commit ${commit}` },
];

function fixture() {
  const state = {
    builds: [
      { version: "0.3.15", publishedAt: hoursAgo(2), platforms: ["windows", "mac", "linux"] },
      { version: "0.3.14", publishedAt: hoursAgo(30), platforms: ["windows", "linux"] },
      { version: "0.3.13", publishedAt: hoursAgo(40), platforms: ["windows", "mac", "linux"] },
      { version: "0.3.12", publishedAt: hoursAgo(50), platforms: ["windows", "mac", "linux"] },
      { version: "0.3.11", publishedAt: hoursAgo(60), platforms: ["windows", "mac", "linux"] },
    ] as PublishedBuild[],
    failed: new Set(["0.3.13"]),
    concerns: [] as { id: string; title: string; text: string }[],
    checked: [] as string[],
    lag: [11, 12, 13, 14, 15].flatMap(n => lagWithin(`c${n}`)),
    sameApp: new Set<string>(),
  };
  const ports: CandidatePorts = {
    pinned: async () => pin,
    builds: async () => state.builds,
    runs: async build => {
      state.checked.push(build.version);
      return state.failed.has(build.version)
        ? { passed: false, evidence: `release run 3${build.version.slice(4)} failed in mac-acceptance` }
        : { passed: true, evidence: `release run 3${build.version.slice(4)} passed, mac-acceptance included` };
    },
    concerns: async () => state.concerns,
    lag: async () => ({ contracts: ["contract_island", "contract_start"], verdicts: state.lag }),
    commit: async build => `c${build.version.slice(4)}`,
    sameApp: async (commit, later) => commit === later || state.sameApp.has(`${commit}>${later}`),
    notes: async version => `# storytree ${version}\n- Stable updates (#532)`,
    now: () => NOW,
  };
  return { state, ports };
}

test("4.23 the stable candidate is the newest build that covers the pin's platforms, passed its release and acceptance runs and has run for a day, with its evidence and notes", async () => {
  const { state, ports } = fixture();
  const found = await stableCandidate(ports);
  assert.equal(found.candidate?.version, "0.3.12");
  assert.deepEqual(found.passedOver.map(b => b.version), ["0.3.15", "0.3.14", "0.3.13"]);
  assert.match(found.passedOver[0]!.reasons.join(" "), /published 2 hours ago/);
  assert.match(found.passedOver[1]!.reasons.join(" "), /no Mac build/);
  assert.match(found.passedOver[2]!.reasons.join(" "), /failed in mac-acceptance/);
  assert.match(found.candidate!.evidence.join("\n"), /Windows, Mac and Linux/);
  assert.match(found.candidate!.evidence.join("\n"), /passed, mac-acceptance included/);
  assert.match(found.candidate!.evidence.join("\n"), /50 hours/);
  assert.match(found.candidate!.notes, /Stable updates/);
  assert.deepEqual(state.checked, ["0.3.13", "0.3.12"]);
});

test("4.23 GitHub's release says which platforms it carries, and a release run passes only when it published and its Mac acceptance run passed", () => {
  const asset = (name: string) => ({ name, browser_download_url: "", id: 1, size: 1 });
  assert.deepEqual(releasePlatforms({ tag_name: "v0.3.5", assets: ["storytree-0.3-0.3.5-setup.exe", "storytree-0.3-0.3.5-linux-x86_64.AppImage", "latest-linux.yml", "latest.yml"].map(asset) }), ["windows", "linux"]);
  assert.deepEqual(releasePlatforms({ tag_name: "v0.3.5", assets: ["storytree-0.3-0.3.4-setup.exe", "storytree-0.3-0.3.5-mac-arm64.zip", "latest-mac.yml"].map(asset) }), ["mac"]);
  const split = (...arches: string[]) => arches.map(arch => `storytree-0.3-0.3.5-windows-${arch}-setup.exe`);
  assert.deepEqual(releasePlatforms({ tag_name: "v0.3.5", assets: [...split("x64", "arm64"), "latest.yml"].map(asset) }), ["windows"]);
  assert.deepEqual(releasePlatforms({ tag_name: "v0.3.5", assets: [...split("x64"), "latest.yml"].map(asset) }), []);
  assert.deepEqual(releasePlatforms({ tag_name: "v0.3.5", assets: ["storytree-0.3-0.3.5-setup.exe", "latest.yml", "latest-mac.yml", "latest-linux.yml"].map(asset) }), ["windows"]);
  const run = (id: number, publish: string, acceptance: string | null) => ({ id, jobs: [{ name: "source", conclusion: "success" }, { name: "publish", conclusion: publish }, { name: "mac-acceptance / run", conclusion: acceptance }] });
  assert.equal(releaseRunPassed([]).passed, false);
  assert.equal(releaseRunPassed([run(1, "skipped", "skipped")]).passed, false);
  const failed = releaseRunPassed([run(1, "success", "failure")]);
  assert.equal(failed.passed, false);
  assert.match(failed.evidence, /acceptance.*did not pass.*runs\/1/);
  const rerun = releaseRunPassed([run(1, "success", "failure"), run(2, "success", "success")]);
  assert.equal(rerun.passed, true);
  assert.match(rerun.evidence, /Release run 2 published it.*acceptance run passed/);
});

test("4.23 an open friction or question naming a regression in a build passes over it and every later build; nothing fit names no candidate", async () => {
  const { state, ports } = fixture();
  state.concerns.push({ id: "friction_a", title: "The forest is blank", text: "Regression since 0.3.11: the forest draws nothing" });
  const found = await stableCandidate(ports);
  assert.equal(found.candidate, undefined);
  assert.deepEqual(found.passedOver.map(b => b.version), ["0.3.15", "0.3.14", "0.3.13", "0.3.12", "0.3.11"]);
  assert.match(found.passedOver[3]!.reasons.join(" "), /friction_a.*0\.3\.11/);
  assert.match(found.passedOver[4]!.reasons.join(" "), /friction_a/);
  state.concerns.splice(0, 1, { id: "question_b", title: "Is 0.3.12 slow to start?", text: "It took a minute once" },
    { id: "friction_c", title: "Regression", text: "broke in 0.3.110" });
  assert.equal((await stableCandidate(ports)).candidate?.version, "0.3.12");
});

test("4.23 a concern naming a build more than once passes over each build for it once", async () => {
  const { state, ports } = fixture();
  state.concerns.push({ id: "friction_a", title: "Stable acceptance run: a regression in 0.3.11", text: "The run failed for 0.3.11.\nVERDICT: FAIL on 0.3.11" });
  const found = await stableCandidate(ports);
  assert.deepEqual(found.passedOver.map(b => b.reasons.filter(r => r.includes("friction_a")).length), [1, 1, 1, 1, 1]);
});

test("4.23 a build's tag is checked against its version from a shallow clone too, as a cloud session's checkout is", t => {
  const root = mkdtempSync(join(tmpdir(), "release-commit-"));
  t.after(() => removeTemp(root));
  const gitIn = (cwd: string) => (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const origin = join(root, "origin");
  mkdirSync(join(origin, "apps", "desktop"), { recursive: true });
  const og = gitIn(origin);
  og("init", "-q", "-b", "main");
  for (const n of [1, 2, 3]) {
    writeFileSync(join(origin, "apps", "desktop", "package.json"), JSON.stringify({ version: "0.3.0", releaseCountOffset: 10, n }));
    og("add", ".");
    og("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", `build ${n}`);
  }
  og("tag", "v0.3.13");
  og("tag", "v0.3.14");
  execFileSync("git", ["clone", "-q", "--depth", "1", "--", `file://${origin}`, join(root, "clone")]);
  const clone = gitIn(join(root, "clone"));
  assert.equal(releaseCommit(clone, "0.3.13"), og("rev-parse", "HEAD"));
  assert.throws(() => releaseCommit(clone, "0.3.14"), /Release tag and merged build version do not match/);
});

test("4.23 a build the lag run found an action slower in is passed over, naming that action", async () => {
  const { state, ports } = fixture();
  state.lag.push({ contract: "contract_island", state: "failing", commit: "c12",
    note: "open-most-island slower since c12 against its baseline c10, evidence pnpm lag:box, run 8, at commit c12" });
  const found = await stableCandidate(ports);
  assert.equal(found.candidate?.version, "0.3.11");
  assert.match(found.passedOver.find(b => b.version === "0.3.12")!.reasons.join(" "), /lag run.*open-most-island slower since c12.*run 8/);
});

test("4.23 a build the lag run has not measured, nor any later build with the same app code, is passed over until it has", async () => {
  const { state, ports } = fixture();
  state.lag = state.lag.filter(v => v.commit !== "c12");
  const found = await stableCandidate(ports);
  assert.equal(found.candidate?.version, "0.3.11");
  assert.match(found.passedOver.find(b => b.version === "0.3.12")!.reasons.join(" "), /lag run has not measured it/);
  state.lag.push(lagWithin("c12")[0]!);
  const partly = await stableCandidate(ports);
  assert.equal(partly.candidate?.version, "0.3.11");
  assert.match(partly.passedOver.find(b => b.version === "0.3.12")!.reasons.join(" "), /not measured it.*for the actions of contract_start$/);
  state.lag = state.lag.filter(v => v.commit !== "c12");
  state.sameApp.add("c12>c13");
  const later = await stableCandidate(ports);
  assert.equal(later.candidate?.version, "0.3.12");
  assert.match(later.candidate!.evidence.join("\n"), /at commit c13/);
});

test("4.23 the candidate is a build whose lag run found nothing slower, printing the run, its commit and each action's verdict", async () => {
  const { ports } = fixture();
  const found = await stableCandidate(ports);
  assert.equal(found.candidate?.version, "0.3.12");
  const evidence = found.candidate!.evidence.join("\n");
  assert.match(evidence, /open-most-island within the margin.*close-panel within the margin.*run 7, at commit c12/);
  assert.match(evidence, /open-app-kept within the margin.*run 7, at commit c12/);
});

test("4.23 a later build has the same app code when it changed nothing the desktop app reaches, and the lag run's verdicts are read with the commit each measured", () => {
  const app = appCode([
    { folder: "apps/desktop", json: { name: "@storytree/desktop", devDependencies: { "@storytree/forest": "workspace:*" } } },
    { folder: "packages/forest", json: { name: "@storytree/forest", dependencies: { "@storytree/library": "workspace:*" }, devDependencies: { "@storytree/cli": "workspace:*" } } },
    { folder: "packages/library", json: { name: "@storytree/library" } },
    { folder: "packages/cli", json: { name: "@storytree/cli", dependencies: { "@storytree/forest": "workspace:*" } } },
  ]);
  assert.equal(app("packages/library/src/api/library.ts"), true);
  assert.equal(app("apps/desktop/src/main.ts"), true);
  assert.equal(app("pnpm-lock.yaml"), true);
  assert.equal(app("packages/cli/src/main.ts"), false);
  assert.equal(app("packages/forest-world/src/globe.ts"), false);
  const sha = "3fc702fdeb51528568d627e98cd84be20d407696";
  assert.deepEqual(lagVerdicts("contract_island", [
    { column: "verified", state: "passing", note: `open-most-island within the margin of its baseline 3fc702fd, evidence pnpm lag:box, run 251, at commit ${sha}` },
    { column: "verified", state: "not-checked", note: "NOT RUN: the box is busy" },
    { column: "reported", state: "failing", note: `at commit ${sha}` },
  ]), [{ contract: "contract_island", state: "passing", commit: sha, note: `open-most-island within the margin of its baseline 3fc702fd, evidence pnpm lag:box, run 251, at commit ${sha}` }]);
});

test("4.23 a later main commit measures the same app only when it follows the build and changed nothing the app reaches, read from a shallow clone too", async t => {
  const root = mkdtempSync(join(tmpdir(), "same-app-"));
  t.after(() => removeTemp(root));
  const gitIn = (cwd: string) => (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const origin = join(root, "origin");
  const og = gitIn(origin);
  const write = (path: string, text: string) => {
    mkdirSync(join(origin, path, ".."), { recursive: true });
    writeFileSync(join(origin, path), text);
  };
  const commit = (message: string) => {
    og("add", ".");
    og("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
    return og("rev-parse", "HEAD");
  };
  mkdirSync(origin, { recursive: true });
  og("init", "-q", "-b", "main");
  write("apps/desktop/package.json", JSON.stringify({ name: "@storytree/desktop", devDependencies: { "@storytree/forest": "workspace:*" } }));
  write("packages/forest/package.json", JSON.stringify({ name: "@storytree/forest" }));
  write("packages/forest/src/a.ts", "1");
  write("packages/cli/package.json", JSON.stringify({ name: "@storytree/cli", dependencies: { "@storytree/forest": "workspace:*" } }));
  write("packages/cli/src/a.ts", "1");
  const build = commit("build");
  write("packages/cli/src/a.ts", "2");
  const cliOnly = commit("cli");
  og("branch", "side");
  write("packages/forest/src/a.ts", "2");
  const forest = commit("forest");
  og("checkout", "-q", "side");
  write("packages/cli/src/b.ts", "3");
  const offMain = commit("off main");
  og("checkout", "-q", "main");
  execFileSync("git", ["clone", "-q", "--depth", "1", "--", `file://${origin}`, join(root, "clone")]);
  const same = sameAppCode(gitIn(join(root, "clone")));
  assert.equal(await same(build, build), true);
  assert.equal(await same(build, cliOnly), true);
  assert.equal(await same(build, forest), false);
  assert.equal(await same(cliOnly, build), false);
  assert.equal(await same(build, offMain), false);
});

const CONTRACTS = ["contract_island", "contract_start"];
const sha = (build: number): string => build.toString(16).padStart(40, "0");
const hourOf = (build: number): string => new Date(Date.parse(NOW) - (100 - build) * 3600_000).toISOString();
const lagNote = (build: number, what: string): string => `${what}, evidence pnpm lag:box, run ${build}, at commit ${sha(build)}`;
const SLOWER = "open-most-island slower than its baseline";

function perCommit(build: number, slower = false): { contract: string; state: "passing" | "failing"; note: string }[] {
  return CONTRACTS.map(contract => slower && contract === "contract_island"
    ? { contract, state: "failing", note: lagNote(build, SLOWER) }
    : { contract, state: "passing", note: lagNote(build, `${contract === "contract_island" ? "open-most-island" : "open-app-kept"} within the margin of its baseline`) });
}

function runOf(build: number, slower = false): HealthRun {
  return { commit: sha(build), at: hourOf(build), by: "pnpm lag:box", source: "local", run: String(build), verdicts: perCommit(build, slower) };
}

function stateChanges(builds: readonly { build: number; slower?: boolean }[]): Map<string, { column: string; state: LagVerdict["state"]; note: string; at: string }[]> {
  return new Map(CONTRACTS.map(contract => [contract, builds.map(({ build, slower }) => {
    const { state, note } = perCommit(build, slower).find(v => v.contract === contract)!;
    return { column: "verified", state, note, at: hourOf(build) };
  })]));
}

function withLag(state: ReturnType<typeof fixture>["state"], verdicts: readonly LagVerdict[]): CandidatePorts {
  const { ports } = fixture();
  return { ...ports, builds: async () => state.builds, commit: async build => sha(Number(build.version.slice(4))), lag: async () => ({ contracts: CONTRACTS, verdicts }), sameApp: async (commit, later) => commit === later || state.sameApp.has(`${commit}>${later}`) };
}

const perCommitHistory = (slowAt?: number): LagVerdict[] => [11, 12, 13, 14, 15].flatMap(build => perCommit(build, build === slowAt).map(v => ({ ...v, commit: sha(build) })));

test("4.52 the lag verdicts are the verified history entries carrying a commit plus each run's verdicts for the asked contracts, the run's commit and the note as stored, in time order", () => {
  const history = new Map([
    ["contract_island", [
      { column: "verified", state: "passing" as const, at: hourOf(11), note: lagNote(11, "island within") },
      { column: "reported", state: "passing" as const, at: hourOf(11), note: `reported, at commit ${sha(11)}` },
      { column: "verified", state: "failing" as const, at: hourOf(13), note: lagNote(13, "island slower") },
      { column: "verified", state: "not-checked" as const, at: hourOf(13), note: "NOT RUN: the box is busy" },
    ]],
    ["contract_start", []],
  ]);
  const runs: HealthRun[] = [
    { commit: sha(14), at: hourOf(14), by: "pnpm lag:box", source: "local", run: "14", verdicts: [{ contract: "contract_start", state: "passing", note: "start ok, run 14" }] },
    { commit: sha(12), at: hourOf(12), by: "pnpm lag:box", source: "local", run: "12", verdicts: [
      { contract: "contract_island", state: "passing", note: "island ok, run 12" },
      { contract: "contract_other", state: "failing", note: "someone else's" },
      { contract: "contract_start", state: "passing", note: "start ok, run 12" },
    ] },
  ];
  assert.deepEqual(stableGithub.lagReadings(CONTRACTS, history, runs), [
    { contract: "contract_island", state: "passing", commit: sha(11), note: lagNote(11, "island within") },
    { contract: "contract_island", state: "passing", commit: sha(12), note: "island ok, run 12" },
    { contract: "contract_start", state: "passing", commit: sha(12), note: "start ok, run 12" },
    { contract: "contract_island", state: "failing", commit: sha(13), note: lagNote(13, "island slower") },
    { contract: "contract_start", state: "passing", commit: sha(14), note: "start ok, run 14" },
  ]);
});

test("4.52 the stable picker's lag evidence asks health history and health runs for every contract the action catalogue names and answers the verdicts of both in time order", async () => {
  const catalogued = [...new Set(CATALOGUE.map(action => action.owner.contract))];
  assert.ok(catalogued.length > 1, "the catalogue names more than one contract");
  const first = catalogued[0]!, last = catalogued.at(-1)!;
  const historyAsked: string[] = [];
  const runsAsked: string[] = [];
  const evidence = await stableGithub.lagEvidence({
    healthHistory: async contract => {
      historyAsked.push(contract);
      return contract !== first ? [] : [
        { column: "verified", state: "passing", at: hourOf(11), note: lagNote(11, "first within") },
        { column: "verified", state: "failing", at: hourOf(13), note: lagNote(13, "first slower") },
      ];
    },
    healthRuns: async contracts => {
      runsAsked.push(...contracts);
      return [{ commit: sha(12), at: hourOf(12), by: "pnpm lag:box", source: "local", run: "12", verdicts: [
        { contract: last, state: "passing", note: "last ok, run 12" },
        { contract: "contract_uncatalogued", state: "failing", note: "someone else's" },
      ] }];
    },
  });
  assert.deepEqual(evidence.verdicts, [
    { contract: first, state: "passing", commit: sha(11), note: lagNote(11, "first within") },
    { contract: last, state: "passing", commit: sha(12), note: "last ok, run 12" },
    { contract: first, state: "failing", commit: sha(13), note: lagNote(13, "first slower") },
  ]);
  assert.deepEqual(evidence.contracts.toSorted(), catalogued.toSorted());
  assert.deepEqual(historyAsked.toSorted(), catalogued.toSorted());
  assert.deepEqual([...new Set(runsAsked)].sort(), catalogued.toSorted());
});

test("4.52 the stable picker names the same candidate and evidence from the lag run's health runs and a history of only its state changes as from the full per-commit history", async () => {
  const { state } = fixture();
  const fromFull = await stableCandidate(withLag(state, perCommitHistory()));
  const changes = stateChanges([{ build: 11 }]);
  const fromRuns = await stableCandidate(withLag(state, stableGithub.lagReadings(CONTRACTS, changes, [12, 13, 14, 15].map(build => runOf(build)))));
  assert.equal(fromFull.candidate?.version, "0.3.12");
  assert.match(fromFull.candidate!.evidence.join("\n"), new RegExp(`run 12, at commit ${sha(12)}`));
  assert.deepEqual(fromRuns, fromFull, "the same candidate, evidence and builds passed over");
  const changesOnly = await stableCandidate(withLag(state, stableGithub.lagReadings(CONTRACTS, changes, [])));
  assert.equal(changesOnly.candidate?.version, "0.3.11", "control: the changes alone say nothing of the later builds");
});

test("4.52 a build the lag run found slower, recorded in its health runs, is passed over naming that action as from the full per-commit history, and a later same-app build's passing run stands over it", async () => {
  const { state } = fixture();
  const changes = stateChanges([{ build: 11 }, { build: 12, slower: true }, { build: 13 }]);
  const runs = [11, 12, 13, 14, 15].map(build => runOf(build, build === 12));
  const fromFull = await stableCandidate(withLag(state, perCommitHistory(12)));
  const fromRuns = await stableCandidate(withLag(state, stableGithub.lagReadings(CONTRACTS, changes, runs)));
  assert.equal(fromFull.candidate?.version, "0.3.11");
  assert.match(fromFull.passedOver.find(b => b.version === "0.3.12")!.reasons.join(" "), /lag run found an action slower: open-most-island slower than its baseline.*run 12/);
  assert.deepEqual(fromRuns, fromFull);

  state.sameApp.add(`${sha(12)}>${sha(13)}`);
  const clearedFull = await stableCandidate(withLag(state, perCommitHistory(12)));
  const clearedRuns = await stableCandidate(withLag(state, stableGithub.lagReadings(CONTRACTS, changes, runs)));
  assert.equal(clearedFull.candidate?.version, "0.3.12", "control: build 13 passing over 12's slower reading");
  assert.deepEqual(clearedRuns, clearedFull);
});
