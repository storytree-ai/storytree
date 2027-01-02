import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { removeTemp, waitUntil } from "@storytree/test-waits";
import { checkBranch } from "@storytree/repo-checks/capability-list";

import type { Library } from "@storytree/library";
import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";
import type { SessionVerbContext } from "@storytree/session-management/verbs";
import { changeSharedTables } from "@storytree/session-management/testing/shared-tables";
import { PLUGIN_INTERFACE } from "@storytree/plugin-loader/factory";
import { workRecords } from "@storytree/work-records";

import "../testing/no-host-factory.js";
import { withLibrary } from "../testing/pg.js";
import { branchCheckout, clean, codeCheck, commitLane, cutNextLane, DIFF, drivenCheckout, drivenStory, judged, leftToDrives, LANE_FILE, plan, planReturn, lineNaming, sliceReturn, unverifying, type PlanHit } from "../testing/review-fixtures.js";
import { QUALITY_FAMILIES } from "../verbs.js";
import { RED_RUN } from "./review.js";
import * as qa from "../index.js";
import { briefText, COVERING_TEST, drillChange, factoryPlugins, LEDGER_DATABASE, openLedger, openReviews, qualityTools, REVIEW_LIMIT, standingText, takenText, worktreeChange, type Brief, type ReviewReturn } from "../index.js";
import type { PanelMember, PanelVerdict } from "../index.js";

const GRANTING: PanelMember[] = [
  { role: "first blind judge", verdict: "grant", reason: "the hit names a line the fix rewrote" },
  { role: "second blind judge", verdict: "grant", reason: "the rejection's reason holds on the diff" },
  { role: "adversary", verdict: "grant", reason: "no defect survives the rejection" },
];

const SPLIT: PanelMember[] = [
  { role: "first blind judge", verdict: "grant", reason: "the hit names a line the fix rewrote" },
  { role: "second blind judge", verdict: "escalate", reason: "the expected value is computed as zoom computes it" },
  { role: "adversary", verdict: "grant", reason: "no defect survives the rejection" },
];

function reviewer(library: Library, storytree: Parameters<typeof openReviews>[0], change: string, checks: readonly string[], contracts: readonly string[]) {
  return async (iteration: number, found: { file: string; line: number; found: string }[] = []) => {
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const brief = await reviews.brief(library, change, DIFF);
    const taken = await reviews.take(library.name, change, { ...clean(checks, contracts, { [checks[0]!]: found }, iteration), rejections: brief.judge.map((hit) => ({ hit, accepted: false, why: "still a defect" })) });
    for (const { id } of taken.hits) await ledger.answer(library.name, id, { answer: "rejected", reason: "the expected value is a worked number" });
    return taken;
  };
}

test("17.1 · a change's standing findings are its unanswered hits and unaccepted rejections; a hit answered fixed does not stand, and with none the change reads ready", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);
    const file = "packages/forest-world/src/camera.test.ts";
    const { hits: [fixed, rejected] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "a" }, { file, line: 3, found: "b" }] }));

    assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [fixed!.id, rejected!.id]);
    await ledger.answer(library.name, fixed!.id, { answer: "fixed" });
    await ledger.answer(library.name, rejected!.id, { answer: "rejected", reason: "BASE is a worked number" });
    assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [rejected!.id]);

    const second = await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, { ...clean(checks, contracts, {}, 2), rejections: second.judge.map((hit) => ({ hit, accepted: true, why: "the reason holds on the diff" })) });
    assert.deepEqual(await reviews.standing(library.name, increment), []);
  });
});

test("17.1 · a contract the latest review found not met stands, and take and standing do not read ready, until a later review finds it met", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, DIFF);
    const taken = await reviews.take(library.name, increment, { ...clean(checks, contracts), contracts: [{ contract: contracts[0]!, met: false, why: "a bad email is kept" }, { contract: contracts[1]!, met: true, touched: false }] });

    assert.deepEqual(taken.standing, []);
    assert.doesNotMatch(takenText(taken), /ready for the gate/);
    assert.deepEqual(await reviews.unmet(library, increment), [{ contract: contracts[0], why: "a bad email is kept" }]);
    assert.doesNotMatch(standingText(await reviews.standing(library.name, increment), await reviews.unmet(library, increment)), /ready for the gate/);
    assert.match(standingText([], await reviews.unmet(library, increment)), new RegExp(`contract ${contracts[0]} not met: a bad email is kept`));

    await reviews.brief(library, increment, DIFF);
    const met = await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
    assert.deepEqual(await reviews.unmet(library, increment), []);
    assert.match(takenText(met), /ready for the gate/);
  });
});

test("17.7 · a contract found not met stops standing, and stops counting toward the review limit, once the increment no longer names its capability", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, { ...clean(checks, contracts, {}, iteration), contracts: [{ contract: contracts[0]!, met: false, why: "a bad email is kept" }, { contract: contracts[1]!, met: true, touched: false }] });
    }
    assert.deepEqual(await reviews.unmet(library, increment), [{ contract: contracts[0], why: "a bad email is kept" }]);
    await assert.rejects(reviews.brief(library, increment, DIFF), new RegExp(`contract ${contracts[0]} not met`));

    const story = (await library.get(capability))!.fields as { story: string };
    const kept = await library.addCapability({ title: "3 · Welcome page", story: story.story });
    await workRecords(library).editIncrement(increment, { capabilities: [kept.id] }, { read: { capabilities: [capability] } });
    assert.deepEqual(await reviews.unmet(library, increment), []);
    assert.match(standingText(await reviews.standing(library.name, increment), await reviews.unmet(library, increment)), /ready for the gate/);
    assert.equal((await reviews.brief(library, increment, DIFF)).iteration, REVIEW_LIMIT + 1);
  });
});

test("17.7 · a contract found not met stops standing once the increment retires it, pending its merge", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, { ...clean(checks, contracts), contracts: [{ contract: contracts[0]!, met: false, why: "a bad email is kept" }, { contract: contracts[1]!, met: false, why: "a good email is lost" }] });
    await workRecords(library).advanceIncrement(increment, "active");

    await workRecords(library).pendChange(increment, { record: contracts[0]!, retire: "overtaken by 1.2" });

    assert.deepEqual(await reviews.unmet(library, increment), [{ contract: contracts[1], why: "a good email is lost" }]);
  });
});

test("17.2 · the second brief holds each earlier hit with its answer, and a return that leaves a rejection unjudged is refused naming it, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);
    const file = "packages/forest-world/src/camera.test.ts";
    const { hits: [fixed, rejected] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "a" }, { file, line: 3, found: "b" }] }));
    await ledger.answer(library.name, fixed!.id, { answer: "fixed" });
    await ledger.answer(library.name, rejected!.id, { answer: "rejected", reason: "BASE is a worked number" });

    const second = await reviews.brief(library, increment, DIFF);
    assert.equal(second.iteration, 2);
    assert.deepEqual(second.earlier.map(({ id, answer, reason }) => ({ id, answer, reason })), [
      { id: fixed!.id, answer: "fixed", reason: undefined },
      { id: rejected!.id, answer: "rejected", reason: "BASE is a worked number" },
    ]);
    assert.deepEqual(second.judge, [rejected!.id]);

    const before = await ledger.rows(library.name);
    await assert.rejects(reviews.take(library.name, increment, clean(checks, contracts, {}, 2)), new RegExp(`${rejected!.id}`));
    await assert.rejects(reviews.take(library.name, increment, { ...clean(checks, contracts, {}, 2), rejections: [{ hit: rejected!.id, accepted: true, why: "the reason holds on the diff" }, { hit: fixed!.id, accepted: true, why: "the reason holds on the diff" }] }), new RegExp(`${fixed!.id}`));
    assert.deepEqual(await ledger.rows(library.name), before);

    await reviews.take(library.name, increment, { ...clean(checks, contracts, {}, 2), rejections: [{ hit: rejected!.id, accepted: false, why: "BASE is imported from the code" }] });
    assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [rejected!.id]);
  });
});

test("17.2 · a return accepting a rejection with no why, or a blank one, is refused naming the hit and recording nothing; the why it accepts with is kept on the hit and shown in a later brief, and the accepted rejection stands no longer (17.1)", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);
    const file = "packages/forest-world/src/camera.test.ts";
    const { hits: [rejected] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "BASE is a worked number" }] }));
    await ledger.answer(library.name, rejected!.id, { answer: "rejected", reason: "BASE is a worked number" });
    await reviews.brief(library, increment, DIFF);

    const before = await ledger.rows(library.name);
    for (const why of [undefined, "", "   "]) {
      const rejections = [{ hit: rejected!.id, accepted: true, ...(why === undefined ? {} : { why }) }];
      await assert.rejects(reviews.take(library.name, increment, { ...clean(checks, contracts, {}, 2), rejections }), new RegExp(`hit ${rejected!.id}\\b`));
    }
    assert.deepEqual(await ledger.rows(library.name), before);
    assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [rejected!.id]);

    const why = "BASE is imported from camera.ts, so the test and the code share one source";
    await reviews.take(library.name, increment, { ...clean(checks, contracts, {}, 2), rejections: [{ hit: rejected!.id, accepted: true, why }] });
    assert.deepEqual(await reviews.standing(library.name, increment), []);
    assert.equal((await ledger.rows(library.name)).hits.find(({ id }) => id === rejected!.id)!.acceptedWhy, why);
    const third = await reviews.brief(library, increment, DIFF);
    assert.equal(third.earlier.find(({ id }) => id === rejected!.id)!.acceptedWhy, why);
    assert.ok(briefText(third).includes(why), briefText(third));
    assert.ok(briefText(third).includes(`${file}:2  BASE is a worked number\n`), briefText(third));
  });
});

test("17.8 · a finding a later review returns again whose earlier rejection was accepted, a covering-test hit for the same contract or a check's hit at the same file with the same words, is not taken as a new hit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const file = "packages/forest-world/src/camera.test.ts";
    const returned = (review: number, line: number, rejections?: ReviewReturn["rejections"]): ReviewReturn => ({
      ...clean(checks, [], { [checks[0]!]: [{ file, line, found: "BASE is computed as zoom computes it" }] }, review),
      contracts: [{ contract: contracts[0]!, met: true, touched: true, at: { file: "packages/library/src/a.ts", line } }, { contract: contracts[1]!, met: true, touched: false }],
      ...(rejections === undefined ? {} : { rejections }),
    });
    await reviews.brief(library, increment, DIFF);
    const first = await reviews.take(library.name, increment, returned(1, 1));
    assert.deepEqual(first.hits.map(({ check }) => check).sort(), [checks[0], COVERING_TEST].sort());
    for (const { id } of first.hits) await ledger.answer(library.name, id, { answer: "rejected", reason: "a root-only script: no test can reach it" });

    const second = await reviews.brief(library, increment, DIFF);
    const accepted = await reviews.take(library.name, increment, returned(2, 2, second.judge.map((hit) => ({ hit, accepted: true, why: "the reason holds on the diff" }))));
    assert.deepEqual(accepted.hits, []);
    assert.deepEqual(accepted.standing, []);

    await reviews.brief(library, increment, DIFF);
    const again = await reviews.take(library.name, increment, returned(3, 3));
    assert.deepEqual(again.hits, []);
    assert.deepEqual(await reviews.standing(library.name, increment), []);
    assert.equal((await reviews.brief(library, increment, DIFF)).iteration, REVIEW_LIMIT + 1);

    const other = await reviews.take(library.name, increment, {
      ...clean(checks, [], { [checks[0]!]: [{ file, line: 4, found: "BASE is computed as zoom computes it" }, { file, line: 4, found: "a test skips silently" }] }, REVIEW_LIMIT + 1),
      contracts: [{ contract: contracts[0]!, met: true, touched: true, at: { file: "packages/library/src/a.ts", line: 4 } }, { contract: contracts[1]!, met: true, touched: true, at: { file: "packages/library/src/a.ts", line: 4 } }],
    });
    assert.deepEqual(other.hits.map(({ check, found }) => ({ check, found })).sort((a, b) => a.check.localeCompare(b.check)), [
      { check: checks[0], found: "a test skips silently" },
      { check: COVERING_TEST, found: `contract ${contracts[1]} (1.2 · A good email is kept): the change touches it and no test covers the changed behaviour; add one` },
    ].sort((a, b) => a.check!.localeCompare(b.check!)));
  });
});

test("17.8 · a red-run hit whose rejection was accepted is not taken again for the same test read from another checkout", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const dir = branchCheckout();
    const other = branchCheckout();
    try {
      mkdirSync(join(other, "plugins/voice/src"), { recursive: true });
      writeFileSync(join(other, "plugins/voice/src/door.test.ts"), 'import { test } from "node:test";\ntest("1.2 · moved here with its code", () => {});\n');
      execFileSync("git", ["add", "--", "plugins/voice/src/door.test.ts"], { cwd: other });

      await reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(other)]);
      const first = await reviews.take(library.name, increment, clean(checks, contracts, {}, 1));
      assert.deepEqual(first.hits.map(({ check, file }) => ({ check, file })), [{ check: RED_RUN, file: "plugins/voice/src/door.test.ts" }]);
      await ledger.answer(library.name, first.hits[0]!.id, { answer: "rejected", reason: "moved, not new: it ran green on main" });

      const second = await reviews.brief(library, increment, worktreeChange(other));
      assert.deepEqual(second.reds?.map(({ file, test, red }) => ({ file, test, red })), [{ file: "plugins/voice/src/door.test.ts", test: "1.2 · moved here with its code", red: false }]);
      const accepted = await reviews.take(library.name, increment, { ...clean(checks, contracts, {}, 2), rejections: second.judge.map((hit) => ({ hit, accepted: true, why: "the reason holds on the diff" })) });
      assert.deepEqual(accepted.hits, []);
      assert.deepEqual(accepted.standing, []);
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

test("17.3 · with a finding standing after the third review a fourth brief is refused naming the arc and the findings; with none standing it is not", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const file = "packages/forest-world/src/camera.test.ts";
    let open: number | undefined;
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
      const brief = await reviews.brief(library, increment, DIFF);
      assert.equal(brief.iteration, iteration);
      const { hits } = await reviews.take(library.name, increment, clean(checks, contracts, iteration === 1 ? { [checks[0]!]: [{ file, line: 2, found: "a" }] } : {}, iteration));
      open ??= hits[0]!.id;
    }
    assert.equal(REVIEW_LIMIT, 3);
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => error.message.includes(arc) && error.message.includes(`${open}`));
    assert.equal((await workRecords(library).questions(arc)).length, 0);

    await (await openLedger(storytree)).answer(library.name, open!, { answer: "fixed" });
    assert.equal((await reviews.brief(library, increment, DIFF)).iteration, 4);
  });
});

test("17.5 · from the second review on, a brief read from the worktree holds only what changed since the last review taken, naming it; after the branch takes in its default branch it holds the whole diff again", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
      const changed = (diff: string) => diff.split("\n").filter((line) => /^[+-](?![+-])/.test(line));
      const first = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(changed(first.diff), ["+export const b = 2;"]);
      assert.equal(first.since, undefined);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 1));

      const reviewed = git("rev-parse", "HEAD").trim();
      writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
      git("commit", "-qam", "answer the review");
      writeFileSync(join(dir, "packages/library/src/new.ts"), "export const d = 4;\n");
      git("add", "--", "packages/library/src/new.ts");
      const second = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(changed(second.diff), ["+export const c = 3;", "+export const d = 4;"]);
      assert.deepEqual(second.since, { review: 1, head: reviewed, files: ["packages/library/src/a.ts", "packages/library/src/new.ts"] });
      assert.deepEqual(second.packages, ["library"]);
      assert.match(briefText(second), new RegExp(`^The diff of what changed since review 1 \\(commit ${reviewed.slice(0, 12)}\\)`, "m"));
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));

      rmSync(join(dir, "packages/library/src/new.ts"));
      git("checkout", "-q", "-b", "upstream", "origin/main");
      writeFileSync(join(dir, "packages/library/src/z.ts"), "export const z = 26;\n");
      git("add", ".");
      git("commit", "-qm", "main moves on");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      git("checkout", "-q", "-");
      git("merge", "-q", "--no-edit", "origin/main");
      const third = await reviews.brief(library, increment, worktreeChange(dir));
      assert.equal(third.since, undefined);
      assert.deepEqual(changed(third.diff), ["+export const b = 2;", "+export const c = 3;"]);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.5 · a branch built on an earlier lane's pushed branch that merges origin/main after its first review gets a brief of the whole diff against origin/main again, holding the earlier lane's file and its own and none of main's lines, and no since-the-last-review reading", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
      const changed = (diff: string) => diff.split("\n").filter((line) => /^[+-](?![+-])/.test(line));
      git("checkout", "-q", "-b", "claude/compassionate-babbage-5jebhv", "origin/main");
      writeFileSync(join(dir, "packages/library/src/held.ts"), "export const held = 1;\n");
      git("add", ".");
      git("commit", "-qm", "an earlier lane's work");
      git("update-ref", "refs/remotes/origin/claude/compassionate-babbage-5jebhv", "HEAD");
      git("checkout", "-q", "-b", "claude/increment-6cd572da54b9-a1b2c3");
      writeFileSync(join(dir, "packages/library/src/own.ts"), "export const own = 2;\n");
      git("add", ".");
      git("commit", "-qm", "the lane's own change");

      await reviews.brief(library, increment, worktreeChange(dir));
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 1));

      git("checkout", "-q", "-b", "upstream", "origin/main");
      writeFileSync(join(dir, "packages/library/src/z.ts"), "export const z = 26;\n");
      git("add", ".");
      git("commit", "-qm", "main moves on");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      git("checkout", "-q", "claude/increment-6cd572da54b9-a1b2c3");
      git("merge", "-q", "--no-edit", "origin/main");
      writeFileSync(join(dir, "packages/library/src/own.ts"), "export const own = 2;\nexport const fix = 3;\n");
      git("commit", "-qam", "answer the review");

      const second = await reviews.brief(library, increment, worktreeChange(dir));
      assert.equal(second.since, undefined);
      assert.deepEqual(changed(second.diff), ["+export const held = 1;", "+export const own = 2;", "+export const fix = 3;"]);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.5 · a commit in the change's other half since the last review is a change: the brief names that checkout and its commits, never saying nothing changed", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    const half = branchCheckout();
    try {
      await reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(half)]);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 1));
      const reviewed = execFileSync("git", ["rev-parse", "HEAD"], { cwd: half, encoding: "utf8" }).trim();

      const still = await reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(half)]);
      assert.match(briefText(still), /^Nothing changed since review 1 /m);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));

      writeFileSync(join(half, "packages/library/src/a.ts"), "export const a = 1;\nexport const b = 2;\nexport const fix = 3;\n");
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", "answer the review in the other half"], { cwd: half });
      const moved = execFileSync("git", ["rev-parse", "HEAD"], { cwd: half, encoding: "utf8" }).trim();
      const third = await reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(half)]);
      assert.equal(third.diff, "");
      const text = briefText(third);
      assert.doesNotMatch(text, /^Nothing changed since/m);
      assert.ok(text.includes(`the checkout ${half} moved from commit ${reviewed.slice(0, 12)} to ${moved.slice(0, 12)}`), text.slice(-400));
      assert.deepEqual(third.since?.moved, [{ folder: half, from: reviewed, to: moved }]);
    } finally {
      await removeTemp(dir);
      await removeTemp(half);
    }
  });
});

test("17.5 · a commit in the factory worktree since the last review is a change: the brief names that checkout and its commits", async () => {
  const factory = mkdtempSync(join(tmpdir(), "qa-factory-"));
  const worktree = join(mkdtempSync(join(tmpdir(), "qa-factory-wt-")), "wt");
  const dir = branchCheckout();
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
    mkdirSync(join(factory, "plugins/voice"), { recursive: true });
    writeFileSync(join(factory, "plugins/voice/package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
    writeFileSync(join(factory, "plugins/voice/plan.json"), JSON.stringify({ story: { title: "Talk by voice" }, capabilities: [{ title: "1 · Connector", proposed: false, contracts: [{ title: "1.1 · A wrong secret is answered 404" }] }] }));
    git(factory, "init", "-q", "-b", "main");
    git(factory, "add", ".");
    git(factory, "commit", "-qm", "first");
    git(factory, "update-ref", "refs/remotes/origin/main", "HEAD");
    await withLibrary(async (library, storytree) => {
      const imported = await library.importPluginPlan("voice", JSON.parse(readFileSync(join(factory, "plugins/voice/plan.json"), "utf8")));
      const capability = (await library.list("capability")).find(({ fields }) => fields.story === imported.story)!;
      const contracts = (await library.list("contract")).filter(({ fields }) => fields.capability === capability.id).map(({ id }) => id);
      const arc = await workRecords(library).createArc({ title: "Voice grows", intent: "Voice does more", endState: "Voice does more", stories: [imported.story] });
      const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [capability.id] });
      const reviews = await openReviews(storytree);
      git(factory, "worktree", "add", "-q", "-b", `claude/increment-${increment.id.slice("increment_".length)}-a1b2c3`, worktree, "main");
      mkdirSync(join(worktree, "plugins/voice/src"));
      writeFileSync(join(worktree, "plugins/voice/src/door.ts"), "export const timeout = 30;\n");
      git(worktree, "add", ".");
      git(worktree, "commit", "-qm", "the door");
      const reviewed = git(worktree, "rev-parse", "HEAD").trim();

      const first = await reviews.brief(library, increment.id, worktreeChange(dir), undefined, factoryPlugins(factory, increment.id));
      await reviews.take(library.name, increment.id, clean(first.checks.map(({ id }) => id), contracts, {}, 1));
      writeFileSync(join(worktree, "plugins/voice/src/door.ts"), "export const timeout = 10;\n");
      git(worktree, "commit", "-qam", "answer the review in the factory");
      const moved = git(worktree, "rev-parse", "HEAD").trim();
      const second = await reviews.brief(library, increment.id, worktreeChange(dir), undefined, factoryPlugins(factory, increment.id));
      assert.equal(second.diff, "");
      assert.doesNotMatch(briefText(second), /^Nothing changed since/m);
      assert.deepEqual(second.since?.moved?.map(({ from, to }) => ({ from, to })), [{ from: reviewed, to: moved }]);
      assert.equal(realpathSync.native(second.since!.moved![0]!.folder), realpathSync.native(worktree));
    });
  } finally {
    await removeTemp(dir);
    await removeTemp(factory);
    await removeTemp(join(worktree, ".."));
  }
});

function sincePart(text: string, head: string): string {
  const whole = text.replaceAll("\n⤷ ", "");
  const at = whole.indexOf(head.slice(0, 12));
  assert.ok(at >= 0, `the brief names the commit of the review it reads from: ${whole.slice(-600)}`);
  return whole.slice(whole.lastIndexOf("\n", at) + 1).split("\ndiff --git ")[0]!;
}

function assertOwnLine(part: string, { record, title, action }: { record: string; title: string; action: string }): void {
  const own = part.split("\n").filter((line) => line.includes(record));
  assert.equal(own.length, 1, `${record} has a line of its own: ${part}`);
  for (const told of [title, action]) assert.ok(own[0]!.includes(told), `the line naming ${record} says ${told}: ${own[0]}`);
}

const byRecord = <T extends { record: string }>(entries: readonly T[]) => [...entries].sort((a, b) => a.record.localeCompare(b.record));

test("17.30 · a later brief names, by id, title and what happened, each library record and pending plan change written, edited, retired or withdrawn since the last review's brief was issued, alone or beside the diff, and none unchanged; with none it says nothing changed", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const add = async (title: string) => (await library.addContract({ capability, title })).id;
    const [kept, reworded] = contracts as [string, string];
    const withdrawn = await add("1.3 · An empty form is refused");
    const pended = await add("1.4 · A long address is kept");
    const dropped = await add("1.5 · A pasted address is kept");
    const by = { actor: "session:S" };
    const steps = { description: "A sweep.", statement: "Release a quiet claim.", trigger: "Every two hours.", steps: "Release.", surfaces: "Sessions.", failureModes: "A live claim released." };
    const write = async (title: string) => (await library.writeKnowledge("process", { title, ...steps }, by)).id;
    const edited = await write("Label cut lanes");
    const from = new Date().toISOString();
    const writers = [{ actor: "session:S", from }];
    await library.editNote(edited, { statement: "Label a cut lane." }, by);
    const quiet = await write("Sweep stale claims");
    const gone = await write("Prune merged branches");
    await workRecords(library).advanceIncrement(increment, "active", by);
    await workRecords(library).pendChange(increment, { record: kept, fields: { description: "No @, no account, and say why.", title: "1.1 · A bad email is refused" } });
    await workRecords(library).pendChange(increment, { record: reworded, fields: { description: "Kept." } });
    await workRecords(library).pendChange(increment, { record: withdrawn, fields: { description: "Refused." } });
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
      const briefed = () => reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [], writers);
      const take = async (brief: Awaited<ReturnType<typeof briefed>>) => reviews.take(library.name, increment, clean(checks, brief.contracts.map(({ id }) => id), {}, brief.iteration));
      const reviewed = git("rev-parse", "HEAD").trim();
      await take(await briefed());

      const still = await briefed();
      assert.deepEqual(still.since, { review: 1, head: reviewed, files: ["packages/library/src/a.ts"] }, "nothing written since: no list of records");
      assert.match(briefText(still), /^Nothing changed since review 1 /m);
      await library.editNote(edited, { statement: "Label a cut lane before it starts." }, by);
      await take(still);

      const made = await write("Close spent worktrees");
      await library.retire(gone, "the watcher prunes them now", by);
      await workRecords(library).pendChange(increment, { record: reworded, fields: { description: "Kept, and confirmed." } });
      await workRecords(library).pendChange(increment, { record: pended, fields: { description: "Kept whole." } });
      await workRecords(library).pendChange(increment, { record: dropped, retire: "overtaken by 1.4" });
      await workRecords(library).dropPending(increment, withdrawn, "not wanted");
      const later = await briefed();
      assert.equal(later.diff, "");
      const expected = byRecord([
        { record: edited, title: "Label cut lanes", action: "updated" },
        { record: made, title: "Close spent worktrees", action: "created" },
        { record: gone, title: "Prune merged branches", action: "retired" },
        { record: reworded, title: "1.2 · A good email is kept", action: "pending" },
        { record: pended, title: "1.4 · A long address is kept", action: "pending" },
        { record: dropped, title: "1.5 · A pasted address is kept", action: "retired" },
        { record: withdrawn, title: "1.3 · An empty form is refused", action: "withdrawn" },
      ]);
      assert.deepEqual(byRecord(later.since?.records ?? []), expected);
      const text = briefText(later);
      assert.doesNotMatch(text, /Nothing changed since/);
      const named = sincePart(text, reviewed);
      for (const entry of expected) assertOwnLine(named, entry);
      for (const unchanged of [quiet, kept]) assert.ok(!named.includes(unchanged), `${unchanged} is unchanged and not named: ${named}`);
      await take(later);

      commitLane(dir, "fix");
      await library.editNote(quiet, { statement: "Release a claim quiet for two hours." }, by);
      const both = await briefed();
      assert.deepEqual(both.since?.records, [{ record: quiet, title: "Sweep stale claims", action: "updated" }]);
      assert.match(both.diff, /^\+export const fix = 3;$/m);
      const beside = sincePart(briefText(both), git("rev-parse", "HEAD~1").trim());
      assertOwnLine(beside, { record: quiet, title: "Sweep stale claims", action: "updated" });
      assert.match(briefText(both), /^\+export const fix = 3;$/m);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.30 · a code slice's later brief names the record written and the plan change pended since its last review, and a test slice's, which lists no library record, names none", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts } = await plan(library);
    await codeCheck(library);
    const by = { actor: "session:S" };
    const writers = [{ actor: "session:S", from: new Date().toISOString() }];
    await workRecords(library).advanceIncrement(increment, "active", by);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
      const codeChange = qa.sliceChange(increment, "code");
      const testChange = qa.sliceChange(increment, "test");
      const briefed = (change: string) => reviews.brief(library, change, worktreeChange(dir), undefined, undefined, [], writers);
      const reviewed = git("rev-parse", "HEAD").trim();
      for (const change of [codeChange, testChange]) await reviews.take(library.name, change, sliceReturn(await briefed(change)));

      const made = (await library.writeKnowledge("process", { title: "Close spent worktrees", description: "A sweep.", statement: "Remove a spent worktree.", trigger: "A lane lands.", steps: "Remove.", surfaces: "Worktrees.", failureModes: "Work lost." }, by)).id;
      await workRecords(library).pendChange(increment, { record: contracts[1]!, fields: { description: "Kept, and confirmed." } });
      writeFileSync(join(dir, "packages/library/src/a.test.ts"), "export const t = 1;\n");
      git("add", ".");
      git("commit", "-qm", "a test answering the review");

      const code = await briefed(codeChange);
      assert.deepEqual(byRecord(code.since?.records ?? []), byRecord([
        { record: made, title: "Close spent worktrees", action: "created" },
        { record: contracts[1]!, title: "1.2 · A good email is kept", action: "pending" },
      ]));

      const tests = await briefed(testChange);
      assert.equal(tests.since?.review, 1);
      assert.equal(tests.since.records, undefined);
      const named = sincePart(briefText(tests), reviewed);
      for (const id of [made, contracts[1]!]) assert.ok(!named.includes(id), `the test slice names no record: ${named}`);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.6 · reviews whose commit the default branch has taken in, an earlier merged pull request's, do not count toward the next branch's three; one branch still stops at three", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
      const file = "packages/library/src/a.ts";
      for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
        await reviews.brief(library, increment, worktreeChange(dir));
        await reviews.take(library.name, increment, clean(checks, contracts, iteration === 1 ? { [checks[0]!]: [{ file, line: 2, found: "a" }] } : {}, iteration));
      }
      await assert.rejects(reviews.brief(library, increment, worktreeChange(dir)), (error: Error) => error.message.includes(arc));

      git("checkout", "-q", "-b", "next", "origin/main");
      git("merge", "-q", "--no-ff", "--no-edit", "-");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      writeFileSync(join(dir, "packages/library/src/next.ts"), "export const n = 1;\n");
      git("add", ".");
      git("commit", "-qm", "the second pull request");
      for (let iteration = REVIEW_LIMIT + 1; iteration <= 2 * REVIEW_LIMIT; iteration += 1) {
        assert.equal((await reviews.brief(library, increment, worktreeChange(dir))).iteration, iteration);
        await reviews.take(library.name, increment, clean(checks, contracts, iteration === REVIEW_LIMIT + 1 ? { [checks[0]!]: [{ file: "packages/library/src/next.ts", line: 1, found: "n" }] } : {}, iteration));
      }
      await assert.rejects(reviews.brief(library, increment, worktreeChange(dir)), (error: Error) => error.message.includes(arc));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.6 · reviews of another branch of the same increment, whose commit the repository holds but this branch's history does not, do not count toward this branch's three; this branch still stops at three", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
      const file = "packages/library/src/a.ts";
      for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
        await reviews.brief(library, increment, worktreeChange(dir));
        await reviews.take(library.name, increment, clean(checks, contracts, iteration === 1 ? { [checks[0]!]: [{ file, line: 2, found: "a" }] } : {}, iteration));
      }
      git("checkout", "-q", "-b", "mine", "origin/main");
      writeFileSync(join(dir, file), "export const a = 1;\nexport const c = 3;\n");
      git("commit", "-qam", "this lane's change");
      for (let iteration = REVIEW_LIMIT + 1; iteration <= 2 * REVIEW_LIMIT; iteration += 1) {
        assert.equal((await reviews.brief(library, increment, worktreeChange(dir))).iteration, iteration);
        await reviews.take(library.name, increment, clean(checks, contracts, iteration === REVIEW_LIMIT + 1 ? { [checks[0]!]: [{ file, line: 2, found: "c" }] } : {}, iteration));
      }
      await assert.rejects(reviews.brief(library, increment, worktreeChange(dir)), (error: Error) => error.message.includes(arc));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.22 · a brief read from a branch cut after another branch's reviews holds none of those reviews' hits, answered fixed or rejected and unaccepted, among its earlier hits or those to judge", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const dir = branchCheckout();
    try {
      await reviews.brief(library, increment, worktreeChange(dir));
      const { hits: [fixed, rejected] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: LANE_FILE, line: 1, found: "a" }, { file: LANE_FILE, line: 2, found: "b" }] }));
      await ledger.answer(library.name, fixed!.id, { answer: "fixed" });
      await ledger.answer(library.name, rejected!.id, { answer: "rejected", reason: "b is a worked number" });
      cutNextLane(dir);

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.earlier.map(({ id }) => id), []);
      assert.deepEqual(brief.judge, []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.22 · a slice's brief read from a branch cut after another branch's reviews is not refused for a hit that branch's last review taken left unanswered, and holds it nowhere", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = branchCheckout();
    try {
      await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, worktreeChange(dir)), { [code]: [{ file: LANE_FILE, line: 2, found: "rebuilt on news" }] }));
      cutNextLane(dir);

      const brief = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.equal(brief.iteration, 2);
      assert.deepEqual(brief.earlier.map(({ id }) => id), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.22 · a drive another branch's review judged failed does not stand after a brief read from a branch cut after it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    await library.editStory(story, { title: "Library", guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story}#1`;
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      writeFileSync(join(dir, "packages/library/src/capability.json"), JSON.stringify({ capability: "1 · Email form" }));
      await reviews.brief(library, increment, worktreeChange(dir));
      await reviews.take(library.name, increment, clean(checks, contracts));
      await reviews.drove(library.name, increment, { review: 1, drives: [{ guardrail, verdict: "failed", why: "the card floats", pictures: ["a.png"], trace: "t" }] });
      assert.deepEqual((await reviews.failed(library.name, increment)).map((drive) => drive.guardrail), [guardrail]);
      cutNextLane(dir);

      await reviews.brief(library, increment, worktreeChange(dir));

      assert.deepEqual(await reviews.failed(library.name, increment), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.22 · a brief names the reviews of another branch it does not count, in its apart list and in its text; a brief read from the branch that took the reviews names none", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      await reviews.brief(library, increment, worktreeChange(dir));
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 1));
      const own = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(own.apart ?? [], []);
      assert.doesNotMatch(briefText(own), /another branch/);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
      cutNextLane(dir);

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.apart, [1, 2]);
      const line = briefText(brief).split("\n").find((one) => /another branch/.test(one));
      assert.ok(line !== undefined, "the brief's text says nothing of another branch's reviews");
      assert.match(line, /reviews 1, 2\b/);
      assert.match(line, /not counted/);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.22 · after a brief read from a branch cut after another branch's reviews, quality standing lists none of that branch's hits, none of the contract its latest review found not met and none of the check it left unverified, and that brief names no such check", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      await reviews.brief(library, increment, worktreeChange(dir));
      const why = "the desktop app would not build";
      await reviews.take(library.name, increment, unverifying({ ...clean(checks, contracts, { [checks[0]!]: [{ file: LANE_FILE, line: 2, found: "a" }] }), contracts: [{ contract: contracts[0]!, met: false, why: "a bad email is kept" }, { contract: contracts[1]!, met: true, touched: false }] }, { [checks[1]!]: why }));
      assert.equal((await reviews.standing(library.name, increment)).length, 1);
      assert.deepEqual(await reviews.unmet(library, increment), [{ contract: contracts[0], why: "a bad email is kept" }]);
      assert.deepEqual((await reviews.unverified(library.name, increment)).map((left) => [left.check, left.why]), [[checks[1], why]]);
      cutNextLane(dir);

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(await reviews.standing(library.name, increment), []);
      assert.deepEqual(await reviews.unmet(library, increment), []);
      assert.deepEqual(await reviews.unverified(library.name, increment), []);
      const read = await qa.standingOf(reviews, library, increment);
      assert.deepEqual([read.standing, read.unmet, read.unverified], [[], [], []]);
      assert.deepEqual(brief.unverified ?? [], []);
      assert.ok(!briefText(brief).includes(why), briefText(brief));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.1 · a brief issued while another connection holds quality_hits against writes waits holding no lock on quality_briefs, and is issued and recorded once quality_hits is free", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await storytree.ownDatabase(LEDGER_DATABASE);
    const application = (await ledger.query<{ name: string }>("SELECT current_setting('application_name') AS name")).rows[0]!.name;
    let issuing: Promise<Brief> | undefined;
    let waiting: number | undefined;
    let onBriefs: string[] = [];
    await changeSharedTables(LEDGER_DATABASE, async (holder) => {
      await holder.query("BEGIN");
      try {
        await holder.query("LOCK TABLE quality_hits IN SHARE MODE");
        const held = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
        let settled = false;
        issuing = reviews.brief(library, increment, DIFF).finally(() => { settled = true; });
        issuing.catch(() => undefined);
        await waitUntil(async () => {
          waiting = (await ledger.query<{ pid: number }>(
            `SELECT a.pid FROM pg_stat_activity a JOIN pg_locks l ON l.pid = a.pid
              WHERE a.application_name = $2 AND $1 = ANY(pg_blocking_pids(a.pid)) AND l.relation = 'quality_hits'::regclass AND NOT l.granted`,
            [held, application],
          )).rows[0]?.pid;
          return settled || waiting !== undefined;
        }, 10_000, "the brief to wait to write quality_hits, or finish");
        if (waiting !== undefined) onBriefs = (await ledger.query<{ mode: string }>("SELECT mode FROM pg_locks WHERE pid = $1 AND relation = 'quality_briefs'::regclass AND granted", [waiting])).rows.map(({ mode }) => mode);
      } finally {
        await holder.query("ROLLBACK");
      }
    });
    const brief = await issuing!;

    assert.ok(waiting !== undefined, "the brief finished while quality_hits was held against writes, so it never waited to write it");
    assert.deepEqual(onBriefs, [], "the brief waiting to write quality_hits holds a lock on quality_briefs that an ACCESS EXCLUSIVE lock would wait for");
    assert.equal(brief.iteration, 1);
    const recorded = await ledger.query<{ iteration: number; diff: string }>("SELECT iteration, brief->>'diff' AS diff FROM quality_briefs WHERE project = $1 AND change = $2", [library.name, increment]);
    assert.deepEqual(recorded.rows, [{ iteration: 1, diff: DIFF }]);
  });
});

test("17.22 · a brief read from a branch cut after another branch's reviews, with the checkout that took them passed as an outside checkout, does not set those reviews apart: their hit stays among its earlier hits, those to judge and standing, and its text names no other branch", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const taking = branchCheckout();
    const reading = branchCheckout();
    try {
      await reviews.brief(library, increment, worktreeChange(taking));
      const { hits: [rejected] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: LANE_FILE, line: 2, found: "b" }] }));
      await ledger.answer(library.name, rejected!.id, { answer: "rejected", reason: "b is a worked number" });
      cutNextLane(reading);

      const brief = await reviews.brief(library, increment, worktreeChange(reading), undefined, undefined, [worktreeChange(taking)]);
      assert.deepEqual(brief.apart ?? [], []);
      assert.deepEqual(brief.earlier.map(({ id }) => id), [rejected!.id]);
      assert.deepEqual(brief.judge, [rejected!.id]);
      assert.doesNotMatch(briefText(brief), /another branch/);
      assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [rejected!.id]);
    } finally {
      await removeTemp(taking);
      await removeTemp(reading);
    }
  });
});

test("17.22 · a hit a review of the branch itself made still stands, and is held among its earlier hits and those to judge, beside none of the other branch's", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const dir = branchCheckout();
    try {
      await reviews.brief(library, increment, worktreeChange(dir));
      await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: LANE_FILE, line: 2, found: "elsewhere" }] }));
      cutNextLane(dir);

      await reviews.brief(library, increment, worktreeChange(dir));
      const { hits: [mine] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: LANE_FILE, line: 2, found: "here" }] }, 2));
      assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [mine!.id]);
      await ledger.answer(library.name, mine!.id, { answer: "rejected", reason: "here is a worked number" });

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.earlier.map(({ id }) => id), [mine!.id]);
      assert.deepEqual(brief.judge, [mine!.id]);
      assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [mine!.id]);
    } finally {
      await removeTemp(dir);
    }
  });
});

async function standsOn(library: Library, storytree: Parameters<typeof openReviews>[0], dir: string, increment: string, change: string) {
  const event = join(dir, ".git", "merge-group.json");
  const branch = `claude/increment-${increment.slice("increment_".length)}-abc123`;
  writeFileSync(event, JSON.stringify({ merge_group: { head_commit: { message: `Merge pull request #1 from storytree-ai/${branch}` } } }));
  const { code, out, err } = await checkBranch({
    root: dir,
    env: { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: event },
    reach: (read) => read(library, { ownDatabase: (name) => storytree.ownDatabase(name) }),
    changedFiles: () => [],
  });
  const said = [...out, ...err].join("\n");
  const ci = [...err.join("\n").matchAll(/finding (\d+) stands/g)].map((found) => Number(found[1]));
  assert.equal(out.includes(`${increment} has no review finding standing`), ci.length === 0, said);
  assert.equal(code, ci.length === 0 ? 0 : 1, said);
  const standing = (await (await openReviews(storytree)).standing(library.name, change)).map(({ id }) => id);
  return { standing, ci };
}

const onBoth = (...ids: number[]) => ({ standing: ids, ci: ids });

test("17.22 · a rejected, unaccepted hit of another branch's review stands neither in quality standing nor in CI's review check after a brief read from the new branch, while the new branch's own hit stands in both; after a later brief read from the first branch it stands in both again, and the new branch's hit in neither", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = branchCheckout();
    try {
      const review = async (found: string) => {
        const brief = await reviews.brief(library, codeChange, worktreeChange(dir));
        const { hits: [hit] } = await reviews.take(library.name, codeChange, sliceReturn(brief, { [code]: [{ file: LANE_FILE, line: 2, found }] }));
        await ledger.answer(library.name, hit!.id, { answer: "rejected", reason: "the surface asked for it" });
        return hit!.id;
      };
      const read = () => standsOn(library, storytree, dir, increment, codeChange);
      const theirs = await review("rebuilt on news");
      assert.deepEqual(await read(), onBoth(theirs));
      const back = cutNextLane(dir);

      await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(await read(), onBoth());

      const mine = await review("rebuilt on a tick");
      await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(await read(), onBoth(mine));

      back();
      await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(await read(), onBoth(theirs));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.22 · an unanswered hit of another branch's review of the whole change stands neither in quality standing nor in CI's review check after a brief read from the new branch, and stands in both again after a later brief read from the first branch", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      await reviews.brief(library, increment, worktreeChange(dir));
      const { hits: [theirs] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: LANE_FILE, line: 2, found: "b" }] }));
      const read = () => standsOn(library, storytree, dir, increment, increment);
      assert.deepEqual(await read(), onBoth(theirs!.id));
      const back = cutNextLane(dir);

      await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(await read(), onBoth());

      back();
      await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(await read(), onBoth(theirs!.id));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.9 · a finding standing only on a line the branch's diff does not change does not refuse the fourth brief, which judges it; with it still standing after the fourth, the fifth is refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      let open: number | undefined;
      for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
        await reviews.brief(library, increment, worktreeChange(dir));
        const { hits } = await reviews.take(library.name, increment, clean(checks, contracts, iteration === 1 ? { [checks[0]!]: [{ file: "packages/library/src/a.ts", line: 1, found: "a" }] } : {}, iteration));
        open ??= hits[0]!.id;
      }
      assert.equal((await reviews.brief(library, increment, worktreeChange(dir))).iteration, REVIEW_LIMIT + 1);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, REVIEW_LIMIT + 1));
      await assert.rejects(reviews.brief(library, increment, worktreeChange(dir)), (error: Error) => error.message.includes(arc) && error.message.includes(`${open}`));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.6 · reviews whose commit the repository does not hold at all, another repository's, do not count toward the branch's three", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const old = branchCheckout();
    const dir = branchCheckout();
    try {
      const commit = (cwd: string, file: string, message: string) => {
        const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
        writeFileSync(join(cwd, "packages/library/src", file), `export const ${message} = 1;\n`);
        git("add", ".");
        git("commit", "-qm", message);
      };
      commit(old, "old.ts", "old");
      for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
        await reviews.brief(library, increment, worktreeChange(old));
        await reviews.take(library.name, increment, clean(checks, contracts, iteration === 1 ? { [checks[0]!]: [{ file: "packages/library/src/a.ts", line: 2, found: "a" }] } : {}, iteration));
      }
      commit(dir, "fresh.ts", "fresh");
      assert.equal((await reviews.brief(library, increment, worktreeChange(dir))).iteration, REVIEW_LIMIT + 1);
    } finally {
      await removeTemp(old);
      await removeTemp(dir);
    }
  });
});

test("17.9 · a finding standing on a line the factory worktree's diff changes is on the change: the fourth brief is refused", async () => {
  const factory = mkdtempSync(join(tmpdir(), "qa-factory-"));
  const worktree = join(mkdtempSync(join(tmpdir(), "qa-factory-wt-")), "wt");
  const dir = branchCheckout();
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
    mkdirSync(join(factory, "plugins/voice"), { recursive: true });
    writeFileSync(join(factory, "plugins/voice/package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
    writeFileSync(join(factory, "plugins/voice/plan.json"), JSON.stringify({ story: { title: "Talk by voice" }, capabilities: [{ title: "1 · Connector", proposed: false, contracts: [{ title: "1.1 · A wrong secret is answered 404" }] }] }));
    git(factory, "init", "-q", "-b", "main");
    git(factory, "add", ".");
    git(factory, "commit", "-qm", "first");
    git(factory, "update-ref", "refs/remotes/origin/main", "HEAD");
    await withLibrary(async (library, storytree) => {
      const imported = await library.importPluginPlan("voice", JSON.parse(readFileSync(join(factory, "plugins/voice/plan.json"), "utf8")));
      const capability = (await library.list("capability")).find(({ fields }) => fields.story === imported.story)!;
      const contracts = (await library.list("contract")).filter(({ fields }) => fields.capability === capability.id).map(({ id }) => id);
      const arc = await workRecords(library).createArc({ title: "Voice grows", intent: "Voice does more", endState: "Voice does more", stories: [imported.story] });
      const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [capability.id] });
      const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
      await library.writeKnowledge("check", { title: "Silent skip", description: "Tests that skip without saying so.", question: "Does any test skip silently?", enforces: [principle.id] });
      const reviews = await openReviews(storytree);
      git(factory, "worktree", "add", "-q", "-b", `claude/increment-${increment.id.slice("increment_".length)}-a1b2c3`, worktree, "main");
      mkdirSync(join(worktree, "plugins/voice/src"));
      writeFileSync(join(worktree, "plugins/voice/src/door.ts"), "export const timeout = 30;\n");
      git(worktree, "add", ".");
      git(worktree, "commit", "-qm", "the door");
      for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
        const brief = await reviews.brief(library, increment.id, worktreeChange(dir), undefined, factoryPlugins(factory, increment.id));
        const checks = brief.checks.map(({ id }) => id);
        await reviews.take(library.name, increment.id, clean(checks, contracts, iteration === 1 ? { [checks[0]!]: [{ file: "plugins/voice/src/door.ts", line: 1, found: "d" }] } : {}, iteration));
      }
      await assert.rejects(reviews.brief(library, increment.id, worktreeChange(dir), undefined, factoryPlugins(factory, increment.id)), (error: Error) => error.message.includes(arc.id));
    });
  } finally {
    await removeTemp(dir);
    await removeTemp(factory);
    await removeTemp(join(worktree, ".."));
  }
});

test("17.4 · the tools this package registers record the same answer to a hit and give the same standing findings as the package's API the command line calls", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);
    const file = "packages/forest-world/src/camera.test.ts";
    const { hits: [byTool, byApi] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "a" }, { file, line: 3, found: "b" }] }));

    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const folder = branchCheckout();
    const call = { library, storytree, project: library.name, folder };

    await assert.rejects(tools.quality_answer!({ hit: byTool!.id, answer: "rejected" }, call), /reason/);
    assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [byTool!.id, byApi!.id]);
    assert.deepEqual(await tools.quality_answer!({ hit: byTool!.id, answer: "fixed" }, call), { text: `Answered hit ${byTool!.id}: fixed.`, data: { hit: byTool!.id, answer: "fixed" } });
    await ledger.answer(library.name, byApi!.id, { answer: "rejected", reason: "BASE is a worked number" });

    const standing = await reviews.standing(library.name, increment);
    assert.deepEqual(standing.map(({ id, answer, reason }) => ({ id, answer, reason })), [{ id: byApi!.id, answer: "rejected", reason: "BASE is a worked number" }]);
    try {
      assert.deepEqual(await tools.quality_standing!({ increment }, call), { text: standingText(standing), data: { standing, unmet: [], failed: [], inconclusive: [], onMain: [], unverified: [] } });
    } finally {
      await removeTemp(folder);
    }
  });
});

test("14.4 · the quality tools and verbs that write the library are declared as writes, so the server takes the project, arc or increment they write to, and a tool keeps its rows under the library the server hands it, the project the call names, not the folder's (ADR-1348 D3)", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, DIFF);
    const { hits: [hit] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "a" }] }));

    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string }>> = {};
    const writes: string[] = [];
    qualityTools().registerTools!((name, _description, _input, act, options) => {
      tools[name] = act as never;
      if (options?.writes === true) writes.push(name);
    });
    const writing = ["graduate_check", "quality_answer", "quality_false_alarm", "quality_grant", "quality_on_main", "quality_panel", "quality_take"];
    assert.deepEqual(writes.sort(), writing, "every tool that writes, and no reader, is declared as writing");
    const verbs = QUALITY_FAMILIES.flatMap((family) => family.verbs).filter((verb) => "writes" in verb && verb.writes === true).map((verb) => ("name" in verb.command ? verb.command.name : ""));
    for (const name of ["take", "on-main", "false-alarm", "answer", "grant", "panel", "graduate"]) assert.ok(verbs.includes(name), `quality ${name} is declared as writing`);

    await tools.quality_answer!({ hit: hit!.id, answer: "fixed" }, { library, storytree, project: "the-folders-own" });
    assert.deepEqual(await reviews.standing(library.name, increment), [], "the answer is kept under the named project's ledger");
  });
});

test("17.4 · the `quality answer` and `quality standing` verbs record the same answer to a hit and give the same standing findings as the package's API, refusing an answer that is neither fixed nor rejected or a rejection without its reason", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, DIFF);
    const file = "packages/forest-world/src/camera.test.ts";
    const { hits: [fixed, rejected] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "a" }, { file, line: 3, found: "b" }] }));

    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const act = (verb: string, inputs: Record<string, unknown>) => verbs.get(verb)!.act(inputs as never, context, words);

    await assert.rejects(act("answer", { hit: String(fixed!.id), how: "rejected" }), (error: unknown) => error instanceof VerbRefusal && error.misuse === true && /--reason/.test(error.message));
    await assert.rejects(act("answer", { hit: String(fixed!.id), how: "ignored" }), (error: unknown) => error instanceof VerbRefusal && error.misuse === true && /not ignored/.test(error.message));
    assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [fixed!.id, rejected!.id], "a refused answer records nothing");

    assert.equal((await act("answer", { hit: String(fixed!.id), how: "fixed" })).text, `Answered hit ${fixed!.id}: fixed.`);
    assert.equal((await act("answer", { hit: String(rejected!.id), how: "rejected", reason: "BASE is a worked number" })).text, `Answered hit ${rejected!.id}: rejected.`);

    const standing = await reviews.standing(library.name, increment);
    assert.deepEqual(standing.map(({ id, answer, reason }) => ({ id, answer, reason })), [{ id: rejected!.id, answer: "rejected", reason: "BASE is a worked number" }]);
    assert.equal((await act("standing", { increment })).text, standingText(standing));
  });
});

test("17.10 · a review whose every hit sits on a line the change's diff does not change does not count toward the three, and the brief and the refusal name the reviews that counted", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const found = [[{ file: "packages/library/src/a.ts", line: 1, found: "outside" }], [{ file: "packages/library/src/a.ts", line: 2, found: "inside" }], []];
      for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
        await reviews.brief(library, increment, worktreeChange(dir));
        await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: found[iteration - 1]! }, iteration));
        if (iteration === 1) writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
      }
      const fourth = await reviews.brief(library, increment, worktreeChange(dir));
      assert.equal(fourth.iteration, REVIEW_LIMIT + 1);
      assert.deepEqual(fourth.rounds, { counted: [2, 3], outside: [1] });
      assert.match(briefText(fourth), /Reviews counted toward the three: 2, 3; not counted, every finding outside the change: 1\./);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, REVIEW_LIMIT + 1));
      await assert.rejects(reviews.brief(library, increment, worktreeChange(dir)), (error: Error) => error.message.includes(arc) && /reviews 2, 3, 4 counted; review 1 did not/.test(error.message));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.10 · a review whose only finding is a drive judged failed on pictures another increment's review made does not count toward the three; one on its own pictures does", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    const pictures = ["/tmp/qa-increment_0123456789ab-pictures/card.png", `/tmp/qa-${increment}-pictures/card.png`, "/tmp/qa/card.png"];
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
      const picture = pictures[iteration - 1]!;
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, iteration));
      await reviews.drove(library.name, increment, { review: iteration, drives: [{ guardrail, verdict: "failed", why: "the card floats", pictures: [picture], trace: "t" }] });
    }
    const fourth = await reviews.brief(library, increment, DIFF);
    assert.deepEqual(fourth.rounds, { counted: [2, 3], outside: [1] });
  });
});

test("17.10 · a drive standing failed on another increment's pictures does not refuse the fourth brief on its own, so that review judges it; the refusal after names the reviews that counted and the one that did not", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const capability = (await library.get(increment))!.fields as { capabilities: string[] };
    const story = (await library.get(capability.capabilities[0]!))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    const own = `/tmp/qa-${increment}-pictures/card.png`;
    const foreign = "/tmp/qa-increment_0123456789ab-pictures/card.png";
    const drives: [string, "passed" | "failed"][] = [[own, "passed"], [own, "passed"], [foreign, "failed"], [foreign, "failed"]];
    for (let iteration = 1; iteration <= REVIEW_LIMIT + 1; iteration += 1) {
      const [picture, verdict] = drives[iteration - 1]!;
      await reviews.brief(library, increment, DIFF);
      const { hits } = await reviews.take(library.name, increment, clean(checks, contracts, iteration === REVIEW_LIMIT ? { [checks[0]!]: [{ file: "packages/library/src/a.ts", line: 1, found: "a" }] } : {}, iteration));
      for (const hit of hits) await openLedger(storytree).then((ledger) => ledger.answer(library.name, hit.id, { answer: "fixed" }));
      await reviews.drove(library.name, increment, { review: iteration, drives: [{ guardrail, verdict, ...(verdict === "failed" ? { why: "the card floats" } : {}), pictures: [picture], trace: "t" }] });
    }
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => error.message.includes(arc) && /reviews 1, 2, 3 counted; review 4 did not, every finding outside the change/.test(error.message));
  });
});

test("17.11 · a drive answered on main after the third review does not refuse the fourth brief, whose drive agent judges it; turned down there and answered again, the fifth is refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    const review = async (iteration: number, onMain?: boolean) => {
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, iteration));
      await reviews.drove(library.name, increment, { review: iteration, drives: [{ guardrail, verdict: "failed", why: "the card floats", pictures: ["a.png"], trace: "t", ...(onMain === undefined ? {} : { onMain }) }] });
    };
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) await review(iteration);
    await assert.rejects(reviews.brief(library, increment, DIFF), new RegExp(`guardrail ${guardrail} failed`));

    await reviews.answerOnMain(library.name, increment, { guardrail, pictures: ["main.png"], trace: "main-t" });
    await review(REVIEW_LIMIT + 1, false);
    await reviews.answerOnMain(library.name, increment, { guardrail, pictures: ["main.png"], trace: "main-t" });
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => /no further review runs/.test(error.message) && new RegExp(`guardrail ${guardrail} failed`).test(error.message));
  });
});

test("17.11 · a drive answered on main does not lift the cap while a hit on the change also stands", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean(checks, contracts, iteration === REVIEW_LIMIT ? { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "a" }] } : {}, iteration));
      await reviews.drove(library.name, increment, { review: iteration, drives: [{ guardrail, verdict: "failed", why: "the card floats", pictures: ["a.png"], trace: "t" }] });
    }
    await reviews.answerOnMain(library.name, increment, { guardrail, pictures: ["main.png"], trace: "main-t" });
    await assert.rejects(reviews.brief(library, increment, DIFF), /no further review runs/);
  });
});

test("17.12 · capped with only a drive answered on main standing, the refusal sends the session to the fix, not the owner; once the fix it waits on lands the bound resets, and three more reviews run before an owner question", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    const review = async (iteration: number, onMain?: boolean) => {
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, iteration));
      await reviews.drove(library.name, increment, { review: iteration, drives: [{ guardrail, verdict: "failed", why: "the card floats", pictures: ["a.png"], trace: "t", ...(onMain === undefined ? {} : { onMain }) }] });
    };
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) await review(iteration);
    await reviews.answerOnMain(library.name, increment, { guardrail, pictures: ["main.png"], trace: "main-t" });
    await review(REVIEW_LIMIT + 1, false);
    await reviews.answerOnMain(library.name, increment, { guardrail, pictures: ["main.png"], trace: "main-t" });

    const toFix = (error: Error) => /ADR-1325/.test(error.message) && /park one on the arc that owns the defect/.test(error.message) && !/Raise an open question/.test(error.message);
    await assert.rejects(reviews.brief(library, increment, DIFF), toFix);
    const fix = await workRecords(library).addIncrement({ arc, title: "Fix the floating card", objective: "The card sits in its column", body: "Main's own defect" });
    await workRecords(library).addWait(increment, fix.id, "Its drive re-runs on top of the fix");
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => toFix(error) && error.message.includes(fix.id));

    await workRecords(library).closeIncrement(fix.id, { disposition: "landed", pr: "#12" });
    const redrive = await reviews.brief(library, increment, DIFF);
    assert.deepEqual(redrive.rounds, { counted: [], outside: [] });
    assert.match(briefText(redrive), new RegExp(`bound reset after review ${REVIEW_LIMIT + 1}, once ${fix.id}`));
    await reviews.take(library.name, increment, clean(checks, contracts, {}, REVIEW_LIMIT + 2));
    await reviews.drove(library.name, increment, { review: REVIEW_LIMIT + 2, drives: [{ guardrail, verdict: "failed", why: "the card overlaps", pictures: ["a.png"], trace: "t", onMain: false }] });
    await review(REVIEW_LIMIT + 3);
    await review(REVIEW_LIMIT + 4);
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => error.message.includes(arc) && error.message.includes(`quality panel ${increment}`) && !/Raise an open question/.test(error.message) && /reviews 5, 6, 7 counted/.test(error.message));
  });
});

test("17.13 · an owner's settled answer granting one more review lets the capped change's next brief run once, naming the grant; with a finding standing after it, the brief is refused again", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const notMet = (iteration: number): ReviewReturn => ({ ...clean(checks, contracts, {}, iteration), contracts: [{ contract: contracts[0]!, met: false, why: "a bad email is kept" }, { contract: contracts[1]!, met: true, touched: false }] });
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, notMet(iteration));
    }
    const toPanel = (error: Error) => error.message.includes(arc) && error.message.includes(`contract ${contracts[0]} not met`) && error.message.includes(`quality panel ${increment}`) && !/Raise an open question/.test(error.message);
    await assert.rejects(reviews.brief(library, increment, DIFF), toPanel);

    const question = await workRecords(library).raiseQuestion({ arc, title: "One more review?", stakes: "The form is capped", statement: "Let it run one more review?", context: "The finding came from a stale branch", options: "A. One more review. B. Start over.", links: [increment] });
    const elsewhere = await workRecords(library).raiseQuestion({ arc, title: "Another thing?", stakes: "s", statement: "s", context: "c", options: "A. B." });
    await assert.rejects(reviews.grant(library, increment, question.id), /not settled/);
    await workRecords(library).settleQuestion(elsewhere.id, { answer: "Yes" });
    await assert.rejects(reviews.grant(library, increment, elsewhere.id), new RegExp(`does not link ${increment}`));
    await workRecords(library).settleQuestion(question.id, { answer: "Yeah, sure: option A" });
    const grant = await reviews.grant(library, increment, question.id);
    assert.deepEqual(grant, { question: question.id, answer: "Yeah, sure: option A", after: REVIEW_LIMIT });

    const granted = await reviews.brief(library, increment, DIFF);
    assert.equal(granted.iteration, REVIEW_LIMIT + 1);
    assert.deepEqual(granted.grant, grant);
    assert.match(briefText(granted), new RegExp(`${question.id}.*Yeah, sure: option A`));
    await reviews.take(library.name, increment, notMet(REVIEW_LIMIT + 1));
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => toPanel(error) && /reviews 1, 2, 3, 4 counted/.test(error.message));
    await assert.rejects(reviews.grant(library, increment, question.id), /settled before review 4/);
  });
});

test("17.13 · the `quality grant` verb and the quality_grant tool record the owner's grant as the package's API does, and refuse a question he has not settled", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "a" }] }));
    const question = await workRecords(library).raiseQuestion({ arc, title: "One more review?", stakes: "s", statement: "s", context: "c", options: "A. B.", links: [increment] });

    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };

    await assert.rejects(verbs.get("grant")!.act({ increment, question: question.id } as never, context, words), /not settled/);
    await assert.rejects(tools.quality_grant!({ increment, question: question.id }, call), /not settled/);
    await workRecords(library).settleQuestion(question.id, { answer: "Yes" });
    const grant = { question: question.id, answer: "Yes", after: 1 };
    const text = `Recorded the owner's grant of one more review of ${increment} after review 1: ${question.id}, answered "Yes". The next brief runs once past the bound (ADR-1327); with a finding standing after it, the brief after is refused again.`;
    assert.deepEqual(await tools.quality_grant!({ increment, question: question.id }, call), { text, data: grant });
    assert.equal((await verbs.get("grant")!.act({ increment, question: question.id } as never, context, words)).text, text);
  });
});

test("17.13 · an owner's settled answer to a question that only held the capped increment when he settled it grants the next review; a hold taken off before he settled, one added after, and a hold on another increment grant nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const second = (await workRecords(library).addIncrement({ arc, title: "Second", objective: "Do a second thing", body: "Second breakdown.", noneNeeded: "nothing to build" })).id;
    const reviews = await openReviews(storytree);
    const notMet = (iteration: number): ReviewReturn => ({ ...clean(checks, contracts, {}, iteration), contracts: [{ contract: contracts[0]!, met: false, why: "a bad email is kept" }, { contract: contracts[1]!, met: true, touched: false }] });
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, notMet(iteration));
    }
    const ask = async (title: string) => (await workRecords(library).raiseQuestion({ arc, title, stakes: "s", statement: "s", context: "c", options: "A. B." })).id;

    const takenOff = await ask("A hold taken off?");
    await workRecords(library).editIncrement(increment, { heldOn: [takenOff] });
    await workRecords(library).editIncrement(increment, { heldOn: undefined }, { read: { heldOn: [takenOff] } });
    await workRecords(library).settleQuestion(takenOff, { answer: "Yes" });
    await assert.rejects(reviews.grant(library, increment, takenOff), new RegExp(`does not link ${increment}`));

    const addedAfter = await ask("A hold added after?");
    await workRecords(library).settleQuestion(addedAfter, { answer: "Yes" });
    await workRecords(library).editIncrement(increment, { heldOn: [addedAfter] });
    await assert.rejects(reviews.grant(library, increment, addedAfter), new RegExp(`does not link ${increment}`));
    await workRecords(library).editIncrement(increment, { heldOn: undefined }, { read: { heldOn: [addedAfter] } });

    const onSecond = await ask("A hold on another increment?");
    await workRecords(library).editIncrement(second, { heldOn: [onSecond] });
    await workRecords(library).settleQuestion(onSecond, { answer: "Yes" });
    await assert.rejects(reviews.grant(library, increment, onSecond), new RegExp(`does not link ${increment}`));

    const holding = await ask("One more review?");
    await workRecords(library).editIncrement(increment, { heldOn: [holding] });
    await workRecords(library).settleQuestion(holding, { answer: "Yes, one more" });
    await workRecords(library).editQuestion(holding, { links: [second] });
    const released = await library.get(increment);
    assert.equal((released!.fields as { heldOn?: string[] }).heldOn, undefined);

    const grant = await reviews.grant(library, increment, holding);
    assert.deepEqual(grant, { question: holding, answer: "Yes, one more", after: REVIEW_LIMIT });
    const granted = await reviews.brief(library, increment, DIFF);
    assert.equal(granted.iteration, REVIEW_LIMIT + 1);
    assert.deepEqual(granted.grant, grant);

    await codeCheck(library);
    const codeChange = qa.sliceChange(increment, "code");
    await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, DIFF), {}));
    const holdingSlice = await ask("One more code review?");
    await workRecords(library).editIncrement(increment, { heldOn: [holdingSlice] });
    await workRecords(library).settleQuestion(holdingSlice, { answer: "Yes, for the code" });
    assert.deepEqual(await reviews.grant(library, codeChange, holdingSlice), { question: holdingSlice, answer: "Yes, for the code", after: 1 });
  });
});

async function refusalOf(asked: Promise<unknown>): Promise<string> {
  return (await asked.then(() => assert.fail("the grant was recorded, not refused"), (error: Error) => error)).message;
}

test("17.26 · every refusal of an owner's grant names the command that puts it right, and the link it names, keeping the question's links, records the grant when run", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment } = await plan(library);
    const another = async (title: string) => (await workRecords(library).addIncrement({ arc, title, objective: "Do another thing", body: "Breakdown.", noneNeeded: "nothing to build" })).id;
    const [second, third] = [await another("Second"), await another("Third")];
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const ask = async (title: string, links?: string[]) => (await workRecords(library).raiseQuestion({ arc, title, stakes: "s", statement: "s", context: "c", options: "A. B.", ...(links === undefined ? {} : { links }) })).id;

    const early = await ask("Asked before any review?", [increment]);
    await workRecords(library).settleQuestion(early, { answer: "Yes" });
    const open = await ask("Still open?", [increment]);

    const noQuestion = await refusalOf(reviews.grant(library, increment, "question_missing"));
    const notSettled = await refusalOf(reviews.grant(library, increment, open));
    const noReview = await refusalOf(reviews.grant(library, increment, early));
    const noSliceReview = await refusalOf(reviews.grant(library, codeChange, early));

    await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, DIFF), {}));
    const tooEarly = await refusalOf(reviews.grant(library, codeChange, early));

    const linksOthers = await ask("Links others only?", [second!, third!]);
    await workRecords(library).settleQuestion(linksOthers, { answer: "Yes, link it" });
    const notLinked = await refusalOf(reviews.grant(library, codeChange, linksOthers));
    const linksNone = await ask("Links nothing?");
    await workRecords(library).settleQuestion(linksNone, { answer: "Yes" });
    const noLinks = await refusalOf(reviews.grant(library, codeChange, linksNone));
    const newestEntry = async (id: string) => (await library.history({ id })).at(-1)!.seq;

    const named: [string, string][] = [
      [noQuestion, `storytree question list --arc ${arc}`],
      [notSettled, `storytree question settle ${open} --answer "<his answer>" --project ${library.name}`],
      [noReview, `storytree quality brief ${increment}`],
      [noSliceReview, `storytree quality brief ${increment} --slice code`],
      [tooEarly, `storytree question new --arc ${arc} `],
      [tooEarly, `--hold ${increment}`],
      [notLinked, `storytree library edit ${linksOthers} --links ${second},${third},${increment} --project ${library.name} --read ${await newestEntry(linksOthers)}`],
      [noLinks, `storytree library edit ${linksNone} --links ${increment} --project ${library.name} --read ${await newestEntry(linksNone)}`],
    ];
    assert.deepEqual(named.filter(([refusal, command]) => !refusal.includes(command)), []);
    assert.doesNotMatch(noReview, /--slice/);
    assert.doesNotMatch(tooEarly, new RegExp(`--hold ${increment}#`));

    const links = / --links (\S+) --project /.exec(notLinked)![1]!.split(",");
    await workRecords(library).editQuestion(linksOthers, { links }, { read: { links: [second!, third!] } });
    assert.deepEqual(await reviews.grant(library, codeChange, linksOthers), { question: linksOthers, answer: "Yes, link it", after: 1 });
  });
});

test("17.14 · a drill review of an increment never counts toward that increment's review cap, nor its standing findings toward its own", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const file = "packages/forest-world/src/camera.test.ts";
    const drill = drillChange(increment);
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
      await reviews.brief(library, drill, DIFF);
      await reviews.take(library.name, drill, clean(checks, contracts, { [checks[0]!]: [{ file, line: iteration + 1, found: `plant ${iteration}` }] }, iteration));
    }
    assert.equal((await reviews.standing(library.name, drill)).length, REVIEW_LIMIT);

    const first = await reviews.brief(library, increment, DIFF);
    assert.deepEqual([first.iteration, first.earlier, first.drill], [1, [], undefined], "the real change's first brief holds no drill review");
    const { hits: [open] } = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "a" }] }));
    assert.deepEqual((await reviews.standing(library.name, increment)).map(({ id }) => id), [open!.id]);
    for (let iteration = 2; iteration <= REVIEW_LIMIT; iteration += 1) {
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, iteration));
    }
    await assert.rejects(reviews.brief(library, increment, DIFF), new RegExp(`3 reviews of ${increment} have run and 1 finding still stands.*reviews 1, 2, 3 counted\\.`));
  });
});

test("16.12 · `quality standing <increment>` lists every slice's findings standing, each with its slice and the agent that answers it, and reads the change ready only when none stands in any slice; the tool gives the same", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, checks } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, DIFF)));
    const { hits: [hit] } = await reviews.take(library.name, testChange, sliceReturn(await reviews.brief(library, testChange, DIFF), { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "a tautology" }] }));

    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };

    const standing = (await verbs.get("standing")!.act({ increment } as never, context, words)).text;
    const line = standing.split("\n").find((one) => one.includes(`hit ${hit!.id} `));
    assert.ok(line !== undefined, standing);
    assert.match(line, /\btest slice\b/);
    assert.match(line, /\btest-writer\b/);
    assert.doesNotMatch(standing, /ready for the gate/);
    const tool = await tools.quality_standing!({ increment }, call);
    assert.equal(tool.text, standing);
    assert.deepEqual((tool.data!["standing"] as { id: number; slice?: string; agent?: string }[]).map(({ id, slice, agent }) => ({ id, slice, agent })), [{ id: hit!.id, slice: "test", agent: "test-writer" }]);

    await (await openLedger(storytree)).answer(library.name, hit!.id, { answer: "fixed" });
    assert.match((await verbs.get("standing")!.act({ increment } as never, context, words)).text, /ready for the gate/);
  });
});

test("16.12 · a contract the code slice's latest review found not met stands in `quality standing <increment>`, listed with its slice and the builder, and the change does not read ready", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    await reviews.take(library.name, testChange, sliceReturn(await reviews.brief(library, testChange, DIFF)));
    const brief = await reviews.brief(library, codeChange, DIFF);
    const answer = sliceReturn(brief);
    await reviews.take(library.name, codeChange, { ...answer, contracts: answer.contracts.map((one, index) => (index === 0 ? { contract: one.contract, met: false, why: "a bad email is kept" } : one)) });

    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const standing = (await verbs.get("standing")!.act({ increment } as never, context, words)).text;
    const line = standing.split("\n").find((one) => one.includes(`contract ${contracts[0]} not met`));
    assert.ok(line !== undefined, standing);
    assert.match(line, /\bcode slice\b/);
    assert.match(line, /\bbuilder\b/);
    assert.match(line, /a bad email is kept/);
    assert.doesNotMatch(standing, /ready for the gate/);
  });
});

test("16.12 · `quality standing <increment> --drill`, and the tool with drill, name no slice as unreviewed and carry none in their data, while the increment's own standing names both", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const dir = branchCheckout();
    try {
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code", "test"]);

      const { verb, tool } = doors(library, storytree, dir);
      const text = await verb("standing", { increment, drill: true });
      const answer = await tool("quality_standing", { increment, drill: true });
      assert.equal(text, "No finding stands: the change is ready for the gate.");
      assert.equal(answer.text, text);
      assert.ok(answer.data !== undefined, answer.text);
      assert.equal("unreviewed" in answer.data, false, JSON.stringify(answer.data));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("16.12, 17.1 · quality standing names each slice with no review of the current change, names only the other after one slice is reviewed, and reads ready after a current code and test pair or one whole-change review, with both doors agreeing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const codeChange = qa.sliceChange(increment, "code");
      const testChange = qa.sliceChange(increment, "test");
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code", "test"]);

      await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, worktreeChange(dir))));
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);

      await reviews.take(library.name, testChange, sliceReturn(await reviews.brief(library, testChange, worktreeChange(dir))));
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      const { increment: whole } = await plan(library);
      const wholeBrief = await reviews.brief(library, whole, worktreeChange(dir));
      await reviews.take(library.name, whole, clean(wholeBrief.checks.map(({ id }) => id), wholeBrief.contracts.map(({ id }) => id)));
      assertUnreviewed(await standingAt(library, storytree, dir, whole), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("16.12, 17.1 · a production commit after the reviews reopens code only, a test commit reopens test only, and an empty commit reopens neither, each until that slice is reviewed at the current change", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const codeChange = qa.sliceChange(increment, "code");
      const testChange = qa.sliceChange(increment, "test");
      await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, worktreeChange(dir))));
      await reviews.take(library.name, testChange, sliceReturn(await reviews.brief(library, testChange, worktreeChange(dir))));

      commitLane(dir, "laterProduction");
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code"]);
      await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, worktreeChange(dir))));
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      writeFileSync(join(dir, "packages/library/src/a.test.ts"), "export const laterTest = 2;\n");
      execFileSync("git", ["add", "packages/library/src/a.test.ts"], { cwd: dir });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "later test"], { cwd: dir });
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);
      await reviews.take(library.name, testChange, sliceReturn(await reviews.brief(library, testChange, worktreeChange(dir))));

      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "nothing in either slice"], { cwd: dir });
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

function inCheckout(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
}

function committed(dir: string, file: string, contents: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), contents);
  inCheckout(dir, "add", "--", file);
  inCheckout(dir, "commit", "-qm", `write ${file}`);
}

function bothSlicesCheckout(): string {
  const dir = branchCheckout();
  committed(dir, "packages/library/src/a.test.ts", "export const pinned = 1;\n");
  return dir;
}

async function reviewSlice(library: Library, reviews: Awaited<ReturnType<typeof openReviews>>, change: string, checkout: string, also: readonly string[] = [], tripped: Parameters<typeof sliceReturn>[1] = {}) {
  const brief = await reviews.brief(library, change, worktreeChange(checkout), undefined, undefined, also.map((other) => worktreeChange(other)));
  return reviews.take(library.name, change, sliceReturn(brief, tripped));
}

async function reviewBothSlices(library: Library, reviews: Awaited<ReturnType<typeof openReviews>>, increment: string, checkout: string, also: readonly string[] = []) {
  await reviewSlice(library, reviews, qa.sliceChange(increment, "code"), checkout, also);
  await reviewSlice(library, reviews, qa.sliceChange(increment, "test"), checkout, also);
}

const STEPS = Array.from({ length: 30 }, (_, index) => `  step(${index + 1});`);
const MAINS_IMPORTS = Array.from({ length: 8 }, (_, index) => `import { helper${index} } from "./a-module-main-brought-in-number-${index}.js";`);

function paged(heading: string, addedAfter?: number, above: readonly string[] = []): string {
  const steps = addedAfter === undefined ? STEPS : [...STEPS.slice(0, addedAfter), "  added();", ...STEPS.slice(addedAfter)];
  return [...above, `export function ${heading}() {`, ...steps, "}", ""].join("\n");
}

test("16.12, 17.1 · a merge of a main that changed other files, or a distant part of production and test files the branch changes or renames, into the change after the reviews leaves both slices reviewed, and a later branch commit that changes a binary file it adds, or moves an added line elsewhere in its file, reopens that slice", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const dir = branchCheckout();
    const production = "packages/library/src/long.ts";
    const tests = "packages/library/src/long.test.ts";
    const kept = "packages/library/src/kept.ts";
    const moved = "packages/library/src/moved.ts";
    const icon = "packages/library/src/icon.bin";
    try {
      inCheckout(dir, "reset", "-q", "--hard", "origin/main");
      committed(dir, production, paged("head"));
      committed(dir, tests, paged("pinned"));
      committed(dir, kept, paged("kept"));
      inCheckout(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
      inCheckout(dir, "checkout", "-q", "-b", "lane");
      committed(dir, production, paged("head", 25));
      committed(dir, tests, paged("pinned", 25));
      inCheckout(dir, "mv", kept, moved);
      committed(dir, moved, paged("kept", 25));
      committed(dir, icon, "\u0000\u0001\u0002");
      await reviewBothSlices(library, reviews, increment, dir);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);
      const read = worktreeChange(dir).diff;

      inCheckout(dir, "checkout", "-q", "-b", "trunk", "origin/main");
      committed(dir, "packages/library/src/other.ts", "export const other = 1;\n");
      committed(dir, "packages/library/src/other.test.ts", "export const otherPinned = 1;\n");
      committed(dir, production, paged("renamedHead", undefined, MAINS_IMPORTS));
      committed(dir, tests, paged("renamedPinned", undefined, MAINS_IMPORTS));
      committed(dir, kept, paged("renamedKept", undefined, MAINS_IMPORTS));
      inCheckout(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
      inCheckout(dir, "checkout", "-q", "lane");
      inCheckout(dir, "merge", "-q", "--no-edit", "origin/main");

      const similarity = (diff: string) => /^similarity index (\d+)%$/m.exec(diff)?.[1];
      const merged = worktreeChange(dir).diff;
      assert.notEqual(similarity(merged), similarity(read), merged);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      committed(dir, icon, "\u0000\u0001\u0003");
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code"]);
      await reviewSlice(library, reviews, codeChange, dir);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      committed(dir, production, paged("renamedHead", 8, MAINS_IMPORTS));
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code"]);
      await reviewSlice(library, reviews, codeChange, dir);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      committed(dir, tests, paged("renamedPinned", 8, MAINS_IMPORTS));
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);
      await reviewSlice(library, reviews, testChange, dir);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("16.12, 17.1 · a commit in an --also checkout after the reviews reopens only the slice it touches; that checkout moved leaves the slices it changed unreviewed, until a brief of each, refused there as nothing new to review, reads it reviewed", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const dir = bothSlicesCheckout();
    const other = branchCheckout();
    const parent = mkdtempSync(join(tmpdir(), "qa-moved-"));
    try {
      commitLane(other, "alsoHalf");
      await reviewBothSlices(library, reviews, increment, dir, [other]);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      committed(other, "packages/library/src/other.test.ts", "export const otherPinned = 1;\n");
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);
      await reviewSlice(library, reviews, testChange, dir, [other]);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      const moved = join(parent, "moved");
      renameSync(other, moved);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code", "test"]);

      const nothingNew = (slice: string) => (error: Error) => new RegExp(`${slice} slice[^]*nothing new to review`).test(error.message);
      await assert.rejects(reviews.brief(library, codeChange, worktreeChange(dir), undefined, undefined, [worktreeChange(moved)]), nothingNew("code"));
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);
      await assert.rejects(reviews.brief(library, testChange, worktreeChange(dir), undefined, undefined, [worktreeChange(moved)]), nothingNew("test"));
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
      await removeTemp(parent);
    }
  });
});

test("16.12, 17.1 · an --also checkout with no change in either slice when reviewed, committed to and then removed, leaves both slices unreviewed, until each slice is briefed again", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const dir = bothSlicesCheckout();
    const idle = branchCheckout();
    try {
      inCheckout(idle, "reset", "-q", "--hard", "origin/main");
      await reviewBothSlices(library, reviews, increment, dir, [idle]);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      committed(idle, "packages/library/src/idle.test.ts", "export const idlePinned = 1;\n");
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);

      await removeTemp(idle);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code", "test"]);

      await reviewSlice(library, reviews, qa.sliceChange(increment, "code"), dir);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);
      await reviewSlice(library, reviews, qa.sliceChange(increment, "test"), dir);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);
    } finally {
      await removeTemp(dir);
      await removeTemp(idle);
    }
  });
});

test("16.12, 17.1 · a change reviewed from a checkout outside the project reads ready by both doors called in the project's folder, a later commit there reopens its slice, and that checkout no longer readable leaves both slices unreviewed with no error", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const project = branchCheckout();
    const outside = bothSlicesCheckout();
    try {
      commitLane(outside, "outsideOnly");
      await reviewBothSlices(library, reviews, increment, outside, [outside]);
      assertUnreviewed(await standingAt(library, storytree, project, increment), []);

      commitLane(outside, "laterOutside");
      assertUnreviewed(await standingAt(library, storytree, project, increment), ["code"]);

      await removeTemp(join(outside, ".git"));
      assertUnreviewed(await standingAt(library, storytree, project, increment), ["code", "test"]);
    } finally {
      await removeTemp(project);
      await removeTemp(outside);
    }
  });
});

test("16.12, 17.1 · the reviewed worktree removed leaves both slices unreviewed with the standing finding still listed by both doors and no error, though the session claims its branch, and the increment's next worktree on a branch carrying its id reads reviewed", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, checks } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const primary = bothSlicesCheckout();
    const lanes = mkdtempSync(join(tmpdir(), "qa-lanes-"));
    const carried = `claude/${increment.replace("_", "-")}`;
    const first = join(lanes, "first");
    const resumed = join(lanes, "resumed");
    try {
      inCheckout(primary, "worktree", "add", "-q", "-b", `${carried}-first`, first, "HEAD");
      inCheckout(primary, "reset", "-q", "--hard", "origin/main");
      await reviewSlice(library, reviews, qa.sliceChange(increment, "code"), first);
      const { hits: [hit] } = await reviewSlice(library, reviews, qa.sliceChange(increment, "test"), first, [], { [checks[0]!]: [{ file: "packages/library/src/a.test.ts", line: 1, found: "a tautology" }] });
      const read = () => standingAt(library, storytree, primary, increment, `${carried}-first`);
      assertUnreviewed(await read(), [], hit!.id);

      inCheckout(primary, "worktree", "remove", "--force", first);
      assertUnreviewed(await read(), ["code", "test"], hit!.id);

      inCheckout(primary, "worktree", "add", "-q", "-b", `${carried}-resumed`, resumed, `${carried}-first`);
      assertUnreviewed(await read(), [], hit!.id);
    } finally {
      await removeTemp(primary);
      await removeTemp(lanes);
    }
  });
});

test("16.12, 17.1 · the reviewed worktree of a code-only change removed with no other worktree of the increment leaves both slices unreviewed, whether the folder asked in holds no change or the same one, until a worktree on a branch carrying its id", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const primary = branchCheckout();
    const lanes = mkdtempSync(join(tmpdir(), "qa-code-only-lanes-"));
    const carried = `claude/${increment.replace("_", "-")}`;
    const first = join(lanes, "first");
    const resumed = join(lanes, "resumed");
    try {
      inCheckout(primary, "worktree", "add", "-q", "-b", `${carried}-first`, first, "HEAD");
      inCheckout(primary, "reset", "-q", "--hard", "origin/main");
      await reviewBothSlices(library, reviews, increment, first);
      const read = () => standingAt(library, storytree, primary, increment, `${carried}-first`);
      assertUnreviewed(await read(), []);

      inCheckout(primary, "worktree", "remove", "--force", first);
      assertUnreviewed(await read(), ["code", "test"]);

      inCheckout(primary, "reset", "-q", "--hard", `${carried}-first`);
      assertUnreviewed(await read(), ["code", "test"]);

      inCheckout(primary, "worktree", "add", "-q", "-b", `${carried}-resumed`, resumed, `${carried}-first`);
      assertUnreviewed(await read(), []);
    } finally {
      await removeTemp(primary);
      await removeTemp(lanes);
    }
  });
});

test("16.12, 17.1 · a factory worktree of the increment first committed to after the reviews leaves the slice it changes unreviewed, and recreated at another path it reads reviewed; removed with its branch kept, whether or not a review read it, it leaves both slices unreviewed with no error", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const testChange = qa.sliceChange(increment, "test");
    const dir = bothSlicesCheckout();
    const factory = branchCheckout();
    const beside = branchCheckout();
    const lanes = mkdtempSync(join(tmpdir(), "qa-factory-lanes-"));
    const branch = `claude/${increment.replace("_", "-")}-factory`;
    const half = join(lanes, "half");
    const recreated = join(lanes, "recreated");
    const ambient = process.env.STORYTREE_FACTORY;
    process.env.STORYTREE_FACTORY = factory;
    try {
      await reviewBothSlices(library, reviews, increment, dir);
      inCheckout(factory, "worktree", "add", "-q", "-b", branch, half, "origin/main");
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      committed(half, "plugins/voice/src/door.test.ts", "export const doorPinned = 1;\n");
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);

      inCheckout(factory, "worktree", "remove", half);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code", "test"]);
      inCheckout(factory, "worktree", "add", "-q", half, branch);
      committed(beside, "packages/library/src/beside.test.ts", "export const besidePinned = 1;\n");
      await reviewSlice(library, reviews, testChange, dir, [half, beside]);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      inCheckout(factory, "worktree", "remove", half);
      inCheckout(factory, "worktree", "add", "-q", recreated, branch);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      inCheckout(factory, "worktree", "remove", recreated);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code", "test"]);
    } finally {
      if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
      else process.env.STORYTREE_FACTORY = ambient;
      await removeTemp(dir);
      await removeTemp(factory);
      await removeTemp(beside);
      await removeTemp(lanes);
    }
  });
});

test("16.12, 17.1 · the newest review of a slice, its own or the whole change's, decides, so an older one matching the change does not keep it reviewed until a brief of that slice, refused as nothing new to review, confirms it, and a later whole-change review outranks that confirmation; a review given only a diff counts until the slice is reviewed again", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const dir = bothSlicesCheckout();
    const at = () => inCheckout(dir, "rev-parse", "HEAD").trim();
    try {
      await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, DIFF)));
      await reviews.take(library.name, testChange, sliceReturn(await reviews.brief(library, testChange, DIFF)));
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);

      await reviewSlice(library, reviews, codeChange, dir);
      const first = at();
      commitLane(dir, "second");
      committed(dir, "packages/library/src/a.test.ts", "export const pinned = 2;\n");
      const second = at();
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code"]);

      const reviewWhole = async (iteration: number) => {
        const whole = await reviews.brief(library, increment, worktreeChange(dir));
        await reviews.take(library.name, increment, clean(whole.checks.map(({ id }) => id), whole.contracts.map(({ id }) => id), {}, iteration));
      };
      await reviewWhole(1);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), []);
      inCheckout(dir, "reset", "-q", "--hard", first);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code", "test"]);

      await assert.rejects(reviews.brief(library, codeChange, worktreeChange(dir)), (error: Error) => /code slice[^]*nothing new to review/.test(error.message));
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);

      inCheckout(dir, "reset", "-q", "--hard", second);
      await reviewWhole(2);
      inCheckout(dir, "reset", "-q", "--hard", first);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code", "test"]);

      commitLane(dir, "third");
      await reviewSlice(library, reviews, codeChange, dir);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["test"]);
      inCheckout(dir, "reset", "-q", "--hard", second);
      assertUnreviewed(await standingAt(library, storytree, dir, increment), ["code"]);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.1 · the take of one slice with nothing standing or unverified never reads the change ready, saying only that no finding stands in that slice, by takenText and both doors; a whole review's take still reads ready", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const { verb, tool } = doors(library, storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const planChange = qa.sliceChange(increment, "plan");
    const sliceAlone = (text: string, slice: string) => {
      assert.doesNotMatch(text, /ready for the gate/, text);
      assert.match(text, new RegExp(`^No finding stands in (?:the ${slice}|that|this) slice\\b`, "m"), text);
    };

    const codeBrief = await reviews.brief(library, codeChange, DIFF);
    sliceAlone(await verb("take", { increment, slice: "code", diff: DIFF, return: JSON.stringify(sliceReturn(codeBrief)) }), "code");
    const testBrief = await reviews.brief(library, testChange, DIFF);
    sliceAlone((await tool("quality_take", { increment, slice: "test", return: sliceReturn(testBrief) })).text, "test");
    const planBrief = await reviews.brief(library, planChange, "");
    sliceAlone(takenText(await reviews.take(library.name, planChange, planReturn(planBrief))), "plan");

    const { increment: whole } = await plan(library);
    const wholeBrief = await reviews.brief(library, whole, DIFF);
    const taken = await reviews.take(library.name, whole, clean(wholeBrief.checks.map(({ id }) => id), wholeBrief.contracts.map(({ id }) => id)));
    assert.match(takenText(taken), /^No finding stands: the change is ready for the gate\.$/m);
  });
});

test("17.15 · the review bound counts per slice: a slice's fourth brief is refused while a finding stands in it, naming the slice; the other slice's reviews and findings neither count toward it nor refuse it; the owner's grant, given its slice, lets only that slice's next brief run", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, checks } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const ledger = await openLedger(storytree);
    const review = async (change: string, tripped: Parameters<typeof sliceReturn>[1] = {}) => {
      const brief = await reviews.brief(library, change, DIFF);
      const taken = await reviews.take(library.name, change, { ...sliceReturn(brief, tripped), rejections: brief.judge.map((hit) => ({ hit, accepted: false, why: "still a defect" })) });
      for (const { id } of taken.hits) await ledger.answer(library.name, id, { answer: "rejected", reason: "not a defect" });
      return taken;
    };

    await review(codeChange, { [code]: [{ file: "packages/library/src/a.ts", line: 1, found: "rebuilt on news" }] });
    await review(testChange, { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "a tautology" }] });
    await review(codeChange);
    await review(codeChange);
    await assert.rejects(reviews.brief(library, codeChange, DIFF), (error: Error) => /\bcode slice\b/.test(error.message) && error.message.includes(arc));

    await review(testChange);
    await review(testChange);
    await assert.rejects(reviews.brief(library, testChange, DIFF), (error: Error) => /\btest slice\b/.test(error.message) && error.message.includes(arc));

    const question = await workRecords(library).raiseQuestion({ arc, title: "One more code review?", stakes: "s", statement: "s", context: "c", options: "A. B.", links: [increment] });
    await workRecords(library).settleQuestion(question.id, { answer: "Yes, one more for the code" });
    assert.equal((await reviews.grant(library, codeChange, question.id)).after, REVIEW_LIMIT);
    assert.equal((await reviews.brief(library, codeChange, DIFF)).iteration, REVIEW_LIMIT + 1);
    await assert.rejects(reviews.brief(library, testChange, DIFF), /\btest slice\b/);
  });
});

test("17.16 · a slice whose diff has not changed since its last review taken and that has nothing standing gets no brief, saying it has nothing new to review; a slice's first brief always runs, a code-only change's test slice too", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const codeOnly = "diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts\n+export const a = 1;";

    const first = await reviews.brief(library, testChange, codeOnly);
    assert.equal(first.iteration, 1);
    await reviews.take(library.name, testChange, sliceReturn(first));
    await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, codeOnly)));
    const nothingNew = (slice: string) => (error: Error) => error.message.includes(`${slice} slice`) && error.message.includes("nothing new to review");
    await assert.rejects(reviews.brief(library, codeChange, codeOnly), nothingNew("code"));

    const changed = codeOnly.replace("a = 1", "a = 2");
    await assert.rejects(reviews.brief(library, testChange, changed), nothingNew("test"));
    assert.equal((await reviews.brief(library, codeChange, changed)).iteration, 2);
  });
});

test("17.17 · a slice whose diff has not changed since its last review taken but whose contracts to answer have, a capability added to the increment or taken off it, is briefed with the contracts it now holds, never refused as having nothing new to review", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const first = await reviews.brief(library, codeChange, DIFF);
    assert.deepEqual(first.contracts.map(({ id }) => id).sort(), [...contracts].sort());
    assert.deepEqual((await reviews.take(library.name, codeChange, sliceReturn(first))).standing, []);

    const story = (await library.get(capability))!.fields as { story: string };
    const added = await library.addCapability({ title: "3 · Welcome page", story: story.story });
    const welcome = await library.addContract({ capability: added.id, title: "3.1 · A new visitor is greeted by name" });
    await workRecords(library).editIncrement(increment, { capabilities: [capability, added.id] }, { read: { capabilities: [capability] } });
    const second = await reviews.brief(library, codeChange, DIFF);
    assert.equal(second.iteration, 2);
    assert.deepEqual(second.contracts.map(({ id }) => id).sort(), [...contracts, welcome.id].sort());
    await reviews.take(library.name, codeChange, sliceReturn(second));

    await workRecords(library).editIncrement(increment, { capabilities: [added.id] }, { read: { capabilities: [capability, added.id] } });
    const third = await reviews.brief(library, codeChange, DIFF);
    assert.equal(third.iteration, 3);
    assert.deepEqual(third.contracts.map(({ id }) => id), [welcome.id]);
  });
});

test("17.17 · a code slice whose diff has not changed since its last review taken but whose change now touches another listed contract, by a test file hunk naming its number, is briefed requiring that contract, and once that review is taken is refused as having nothing new to review", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts: [, kept] } = await plan(library);
    const { story } = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story, { title: "Library" });
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const codeOnly = "diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts\n+export const a = 1;";
    const first = await reviews.brief(library, codeChange, codeOnly);
    assert.deepEqual(first.answer, []);
    await reviews.take(library.name, codeChange, sliceReturn(first));

    const withTest = `${codeOnly}\ndiff --git a/packages/library/src/a.test.ts b/packages/library/src/a.test.ts\n+test("1.2 · A good email is kept", () => {});`;
    const second = await reviews.brief(library, codeChange, withTest);
    assert.equal(second.iteration, 2);
    assert.equal(second.diff, first.diff);
    assert.deepEqual(second.answer, [kept]);
    await reviews.take(library.name, codeChange, sliceReturn(second));

    await assert.rejects(reviews.brief(library, codeChange, withTest), (error: Error) => error.message.includes("code slice") && error.message.includes("nothing new to review"));
  });
});

const CODE_HUNK = "diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts\n+export const a = 1;";
const testHunk = (line: string) => `diff --git a/packages/library/src/a.test.ts b/packages/library/src/a.test.ts\n+${line}`;
const NAMES_1_2 = testHunk('test("1.2 · A good email is kept", () => {});');

async function libraryPlan(library: Library) {
  const made = await plan(library);
  const { story } = (await library.get(made.capability))!.fields as { story: string };
  await library.editStory(story, { title: "Library" });
  await codeCheck(library);
  return made;
}

const refusedAsNothingNew = (error: Error) => error.message.includes("code slice") && error.message.includes("nothing new to review");

test("17.17 · a code slice whose diff has not changed since its last review taken but whose increment now plans another listed contract, by a link to it, is briefed requiring that contract, and once that review is taken is refused as having nothing new to review", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts: [, kept] } = await libraryPlan(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const first = await reviews.brief(library, codeChange, CODE_HUNK);
    assert.deepEqual(first.answer, []);
    await reviews.take(library.name, codeChange, sliceReturn(first));

    await workRecords(library).editIncrement(increment, { links: [kept!] });
    const second = await reviews.brief(library, codeChange, CODE_HUNK);
    assert.equal(second.iteration, 2);
    assert.equal(second.diff, first.diff);
    assert.deepEqual(second.answer, [kept]);
    await reviews.take(library.name, codeChange, sliceReturn(second));

    await assert.rejects(reviews.brief(library, codeChange, CODE_HUNK), refusedAsNothingNew);
  });
});

test("17.17 · a code slice whose diff has not changed since its last review taken but whose change no longer touches a listed contract, the test file hunk naming it taken back, is briefed no longer requiring it, and once that review is taken is refused as having nothing new to review", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts: [, kept] } = await libraryPlan(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const first = await reviews.brief(library, codeChange, `${CODE_HUNK}\n${NAMES_1_2}`);
    assert.deepEqual(first.answer, [kept]);
    await reviews.take(library.name, codeChange, sliceReturn(first));

    const second = await reviews.brief(library, codeChange, CODE_HUNK);
    assert.equal(second.iteration, 2);
    assert.equal(second.diff, first.diff);
    assert.deepEqual(second.answer, []);
    await reviews.take(library.name, codeChange, sliceReturn(second));

    await assert.rejects(reviews.brief(library, codeChange, CODE_HUNK), refusedAsNothingNew);
  });
});

test("17.16 · a code slice of a test-only change already reviewed clean, which must answer no contract, is still refused as having nothing new to review when a test hunk comes to name another listed contract", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await libraryPlan(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const namesNone = testHunk("const BASE = 4;");
    const first = await reviews.brief(library, codeChange, namesNone);
    assert.equal(first.empty, true);
    assert.equal(first.answer, undefined);
    await reviews.take(library.name, codeChange, sliceReturn(first));

    await assert.rejects(reviews.brief(library, codeChange, `${namesNone}\n${NAMES_1_2}`), refusedAsNothingNew);
  });
});

test("17.17 · a code slice whose diff has not changed since its last review taken but whose increment no longer plans a listed contract, its link to it removed, is briefed no longer requiring it, and once that review is taken is refused as having nothing new to review", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts: [, kept] } = await libraryPlan(library);
    await workRecords(library).editIncrement(increment, { links: [kept!] });
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const first = await reviews.brief(library, codeChange, CODE_HUNK);
    assert.deepEqual(first.answer, [kept]);
    await reviews.take(library.name, codeChange, sliceReturn(first));

    await workRecords(library).editIncrement(increment, { links: [] }, { read: { links: [kept!] } });
    const second = await reviews.brief(library, codeChange, CODE_HUNK);
    assert.equal(second.iteration, 2);
    assert.equal(second.diff, first.diff);
    assert.deepEqual(second.answer, []);
    await reviews.take(library.name, codeChange, sliceReturn(second));

    await assert.rejects(reviews.brief(library, codeChange, CODE_HUNK), refusedAsNothingNew);
  });
});

test("17.17 · a drill's code slice whose diff has not changed since its last review taken but whose contracts to answer have, a listed contract renumbered to the number its test hunk names, is briefed requiring that contract, and once that review is taken is refused as having nothing new to review", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts: [, kept] } = await libraryPlan(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(drillChange(increment), "code");
    const diff = `${CODE_HUNK}\n${testHunk('test("1.3 · A good email is kept", () => {});')}`;
    const first = await reviews.brief(library, codeChange, diff);
    assert.equal(first.drill, true);
    assert.deepEqual(first.answer, []);
    await reviews.take(library.name, codeChange, sliceReturn(first));

    await library.editContract(kept!, { title: "1.3 · A good email is kept" });
    const second = await reviews.brief(library, codeChange, diff);
    assert.equal(second.iteration, 2);
    assert.equal(second.diff, first.diff);
    assert.deepEqual(second.contracts.map(({ id }) => id).sort(), first.contracts.map(({ id }) => id).sort());
    assert.deepEqual(second.answer, [kept]);
    await reviews.take(library.name, codeChange, sliceReturn(second));

    await assert.rejects(reviews.brief(library, codeChange, diff), refusedAsNothingNew);
  });
});

test("17.17 · a test slice whose diff has not changed since its last review taken but whose increment now plans a listed contract, by a link to it, or no longer does, the link removed, is briefed requiring it or no longer requiring it, and once that review is taken is refused as having nothing new to review", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts: [, kept] } = await libraryPlan(library);
    const reviews = await openReviews(storytree);
    const testChange = qa.sliceChange(increment, "test");
    const diff = testHunk("const BASE = 4;");
    const refused = (error: Error) => error.message.includes("test slice") && error.message.includes("nothing new to review");
    const first = await reviews.brief(library, testChange, diff);
    assert.equal(first.empty, undefined);
    assert.deepEqual(first.answer, []);
    await reviews.take(library.name, testChange, sliceReturn(first));

    await workRecords(library).editIncrement(increment, { links: [kept!] });
    const second = await reviews.brief(library, testChange, diff);
    assert.equal(second.iteration, 2);
    assert.equal(second.diff, first.diff);
    assert.deepEqual(second.answer, [kept]);
    await reviews.take(library.name, testChange, sliceReturn(second));
    await assert.rejects(reviews.brief(library, testChange, diff), refused);

    await workRecords(library).editIncrement(increment, { links: [] }, { read: { links: [kept!] } });
    const third = await reviews.brief(library, testChange, diff);
    assert.equal(third.iteration, 3);
    assert.equal(third.diff, first.diff);
    assert.deepEqual(third.answer, []);
    await reviews.take(library.name, testChange, sliceReturn(third));
    await assert.rejects(reviews.brief(library, testChange, diff), refused);
  });
});

test("17.19 · a slice's brief is refused while a hit its last review taken made has no recorded answer, naming that hit and not the one answered, and the quality answer command, recording no brief; once answered, the next brief is the slice's second iteration", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const file = "packages/library/src/a.ts";
    const { hits: [answered, unanswered] } = await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, DIFF), { [code]: [{ file, line: 1, found: "rebuilt on news" }, { file, line: 2, found: "rebuilt on every write" }] }));
    await ledger.answer(library.name, answered!.id, { answer: "fixed" });

    const fixedDiff = DIFF.replace("a = 1", "a = 2");
    await assert.rejects(reviews.brief(library, codeChange, fixedDiff), (error: Error) =>
      new RegExp(`\\bhit ${unanswered!.id}\\b`).test(error.message) && !new RegExp(`\\bhit ${answered!.id}\\b`).test(error.message) && error.message.includes("quality answer"));
    await assert.rejects(reviews.take(library.name, codeChange, { review: 2, checks: [], contracts: [] }), /no brief for .* awaiting a review's return/);

    await ledger.answer(library.name, unanswered!.id, { answer: "fixed" });
    assert.equal((await reviews.brief(library, codeChange, fixedDiff)).iteration, 2);
  });
});

test("17.3, 17.20 · capped with a hit standing, the refusal sends the session to the review panel, not the owner; a panel of two is refused; a unanimous panel's grant is recorded with the finding it judged and lets the next brief run once, naming it; with the hit standing after it, the refusal goes to the owner and a second panel is refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const review = reviewer(library, storytree, increment, checks, contracts);
    const { hits: [open] } = await review(1, [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "BASE is computed as zoom computes it" }]);
    await review(2);
    await review(3);

    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => {
      assert.doesNotMatch(error.message, /ADR-1643|origin\/main/);
      return error.message.includes(arc) && error.message.includes(`hit ${open!.id}`) && error.message.includes(`quality panel ${increment}`) && !error.message.includes(`quality panel ${increment} --slice`) && !error.message.includes("Raise an open question");
    });
    assert.equal((await workRecords(library).questions(arc)).length, 0);

    const brief = qa.panelBriefText(await reviews.panelBrief(library, increment));
    assert.ok(brief.includes(`hit ${open!.id}`), brief);
    assert.ok(brief.includes("the expected value is a worked number"), brief);
    for (const contract of contracts) assert.ok(brief.includes(contract), brief);
    assert.ok(brief.includes("ADR-1423"), brief);

    await assert.rejects(reviews.panel(library, increment, GRANTING.slice(0, 2)));
    await assert.rejects(reviews.panel(library, increment, [...GRANTING.slice(0, 2), { role: "adversary", verdict: "grant", reason: "" }]));
    assert.deepEqual(await reviews.panels(library.name, increment), []);

    const verdict = await reviews.panel(library, increment, GRANTING);
    const expected: PanelVerdict = { verdict: "grant", after: REVIEW_LIMIT, findings: [`hit ${open!.id}`], members: GRANTING };
    assert.deepEqual(verdict, expected);
    assert.deepEqual(await reviews.panels(library.name, increment), [expected]);

    const granted = await reviews.brief(library, increment, DIFF);
    assert.equal(granted.iteration, REVIEW_LIMIT + 1);
    assert.deepEqual(granted.grant, { panel: expected, after: REVIEW_LIMIT });
    assert.match(briefText(granted), /panel/);
    assert.match(briefText(granted), /ADR-1423/);
    await reviews.take(library.name, increment, { ...clean(checks, contracts, {}, REVIEW_LIMIT + 1), rejections: granted.judge.map((hit) => ({ hit, accepted: false, why: "still a defect" })) });

    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => error.message.includes(arc) && error.message.includes("Raise an open question") && !error.message.includes("quality panel"));
    await assert.rejects(reviews.panel(library, increment, GRANTING), /already granted/);
    assert.deepEqual(await reviews.panels(library.name, increment), [expected]);
  });
});

test("17.20 · a split panel records escalate with each member's reason, read back from the ledger; the next brief is refused to the owner saying the panel escalated, and a second verdict on the same review is refused, writing nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const review = reviewer(library, storytree, increment, checks, contracts);
    const { hits: [open] } = await review(1, [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "BASE is computed as zoom computes it" }]);
    await review(2);
    await review(3);

    const verdict = await reviews.panel(library, increment, SPLIT);
    const expected: PanelVerdict = { verdict: "escalate", after: REVIEW_LIMIT, findings: [`hit ${open!.id}`], members: SPLIT };
    assert.deepEqual(verdict, expected);
    assert.deepEqual(await reviews.panels(library.name, increment), [expected]);

    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => error.message.includes(arc) && error.message.includes("Raise an open question") && error.message.includes("escalated") && !error.message.includes("quality panel"));
    await assert.rejects(reviews.panel(library, increment, GRANTING));
    assert.deepEqual(await reviews.panels(library.name, increment), [expected]);
  });
});

test("17.20 · a panel is refused, writing nothing, before three reviews are taken and with nothing standing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const review = reviewer(library, storytree, increment, checks, contracts);
    const { hits: [open] } = await review(1, [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "BASE is computed as zoom computes it" }]);
    await review(2);
    await assert.rejects(reviews.panel(library, increment, GRANTING));
    assert.deepEqual(await reviews.panels(library.name, increment), []);

    await review(3);
    await (await openLedger(storytree)).answer(library.name, open!.id, { answer: "fixed" });
    await assert.rejects(reviews.panel(library, increment, GRANTING));
    assert.deepEqual(await reviews.panels(library.name, increment), []);
  });
});

const WHY_UNMET = ["a bad email is kept", "a good email is lost"];
const GRANT_ONLY_ON_MAINS_GAP = /\bgrant\b[^.]*\bonly\b[^.]*\borigin\/main\b[^.]*\bfix[^.]*\btest that failed before the fix\b/i;
const GRANT_ALSO_ON_OWN_GAP = /\b(grant|ground)\b[^.]*\bchange's own code\b[^.]*\bfix[^.]*\btest that failed before the fix\b/i;

async function cappedNotMet(library: Library, storytree: Parameters<typeof openReviews>[0], change: string, contracts: readonly string[], checks: readonly string[], unmet = 1) {
  const reviews = await openReviews(storytree);
  const review = (iteration: number): ReviewReturn => ({ ...clean(checks, contracts, {}, iteration), contracts: contracts.map((contract, index) => (index < unmet ? { contract, met: false, why: WHY_UNMET[index]! } : { contract, met: true, touched: false })) });
  for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
    await reviews.brief(library, change, DIFF);
    await reviews.take(library.name, change, review(iteration));
  }
  return review;
}

async function another(library: Library, arc: string, capability: string, number: number) {
  const story = ((await library.get(capability))!.fields as { story: string }).story;
  const own = await library.addCapability({ title: `${number} · Sign-up case ${number}`, story });
  const first = await library.addContract({ capability: own.id, title: `${number}.1 · A bad email is refused in case ${number}` });
  const second = await library.addContract({ capability: own.id, title: `${number}.2 · A good email is kept in case ${number}` });
  const increment = await workRecords(library).addIncrement({ arc, title: `Case ${number}`, objective: `Build case ${number}`, body: `Case ${number}`, capabilities: [own.id] });
  return { change: increment.id, contracts: [first.id, second.id] };
}

function onMainsGap(contract: string) {
  return GRANTING.map((member, index) => ({ ...member, ground: { kind: "main-gap" as const, contract, gap: `origin/main keeps a bad email at signup.ts:${index + 7}`, test: `signup.test.ts › refuses bad email ${index + 1}, red before the fix` } }));
}

function onOwnGap(contract: string) {
  return GRANTING.map((member, index) => ({ ...member, ground: { kind: "own-gap" as const, contract, fix: `signup.ts:${index + 11} now refuses a bad email`, test: `signup.test.ts › refuses bad email ${index + 1}, red before the fix` } }));
}

test("17.3, 17.20 · capped with one contract standing not met the refusal sends the session to the review panel, not the owner; with two not met it goes straight to the owner, and a unanimous panel's verdict is escalate", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await cappedNotMet(library, storytree, increment, contracts, checks);
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => {
      assert.ok(error.message.includes(arc) && error.message.includes(`contract ${contracts[0]} not met`), error.message);
      assert.ok(error.message.includes(`quality panel ${increment}`), error.message);
      assert.match(error.message, GRANT_ONLY_ON_MAINS_GAP);
      assert.doesNotMatch(error.message, /Raise an open question/);
      return true;
    });

    const twice = await another(library, arc, capability, 3);
    await cappedNotMet(library, storytree, twice.change, twice.contracts, checks, 2);
    await assert.rejects(reviews.brief(library, twice.change, DIFF), (error: Error) => error.message.includes(arc) && error.message.includes("Raise an open question") && !error.message.includes("quality panel"));
    const expected: PanelVerdict = { verdict: "escalate", after: REVIEW_LIMIT, findings: twice.contracts.map((contract) => `contract ${contract}`), members: GRANTING };
    assert.deepEqual(await reviews.panel(library, twice.change, GRANTING), expected);
    assert.deepEqual(await reviews.panels(library.name, twice.change), [expected]);
    await assert.rejects(reviews.brief(library, twice.change, DIFF), (error: Error) => error.message.includes("Raise an open question") && error.message.includes("escalated"));
  });
});

test("17.27, 17.3 · over one contract not met, a panel whose every member grants and states main's gap, what shows it and the test records grant, each ground read back, and the next brief runs once; with it still not met after that, the refusal goes to the owner and a second panel is refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const review = await cappedNotMet(library, storytree, increment, contracts, checks);
    const members = onMainsGap(contracts[0]!);
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => {
      assert.match(error.message, GRANT_ONLY_ON_MAINS_GAP);
      return true;
    });

    const verdict = await reviews.panel(library, increment, members);
    const expected: PanelVerdict = { verdict: "grant", after: REVIEW_LIMIT, findings: [`contract ${contracts[0]}`], members };
    assert.deepEqual(verdict, expected);
    assert.deepEqual(await reviews.panels(library.name, increment), [expected]);

    const granted = await reviews.brief(library, increment, DIFF);
    assert.equal(granted.iteration, REVIEW_LIMIT + 1);
    assert.deepEqual(granted.grant, { panel: expected, after: REVIEW_LIMIT });
    await reviews.take(library.name, increment, review(REVIEW_LIMIT + 1));

    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => error.message.includes(arc) && error.message.includes("Raise an open question") && !error.message.includes("quality panel"));
    await assert.rejects(reviews.panel(library, increment, members), /already granted/);
    assert.deepEqual(await reviews.panels(library.name, increment), [expected]);
  });
});

test("17.27 · a panel over a contract not met records escalate, never refusing, however its reasons argue main's gap, when a member gives no ground, no test, no gap, another contract or another kind of ground, when one member escalates, or when a second contract stands not met; each ground given reads back and the next brief goes to the owner", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    type Case = (at: { unmet: string; other: string }) => PanelMember[];
    const argued = (unmet: string) => (member: PanelMember): PanelMember => ({ ...member, reason: `contract ${unmet} is not met only through a gap origin/main already has, shown at signup.ts:7, and the change now fixes it with signup.test.ts, red before the fix` });
    const complete: Case = ({ unmet }) => onMainsGap(unmet).map(argued(unmet));
    const last = (at: { unmet: string; other: string }, change: (member: PanelMember) => PanelMember) => [...complete(at).slice(0, 2), change(complete(at)[2]!)];
    const ground = (fields: (other: string) => Record<string, unknown>): Case => (at) => last(at, (member) => ({ ...member, ground: { ...member.ground, ...fields(at.other) } as never }));
    const without = (key: string): Case => (at) => last(at, (member) => ({ ...member, ground: Object.fromEntries(Object.entries(member.ground!).filter(([name]) => name !== key)) as never }));
    const cases: readonly (readonly [string, Case, number?])[] = [
      ["no member gives a ground", ({ unmet }) => GRANTING.map(argued(unmet))],
      ["one member gives no ground", (at) => last(at, () => argued(at.unmet)(GRANTING[2]!))],
      ["one ground has no test", without("test")],
      ["one ground has a blank test", ground(() => ({ test: "   " }))],
      ["one ground has no gap", without("gap")],
      ["one ground has a blank gap", ground(() => ({ gap: "   " }))],
      ["one ground names another contract", ground((other) => ({ contract: other }))],
      ["one ground is of another kind", ground(() => ({ kind: "something-else" }))],
      ["one member escalates", (at) => last(at, (member) => ({ ...member, verdict: "escalate" }))],
      ["a second contract stands not met", complete, 2],
    ];

    for (const [index, [name, gives, count = 1]] of cases.entries()) {
      const capped = index === 0 ? { change: increment, contracts } : await another(library, arc, capability, index + 3);
      await cappedNotMet(library, storytree, capped.change, capped.contracts, checks, count);
      const members = gives({ unmet: capped.contracts[0]!, other: capped.contracts[1]! });
      const expected: PanelVerdict = { verdict: "escalate", after: REVIEW_LIMIT, findings: capped.contracts.slice(0, count).map((contract) => `contract ${contract}`), members };
      const verdict = await reviews.panel(library, capped.change, members);
      assert.equal(verdict.verdict, "escalate", name);
      assert.deepEqual(verdict, expected, name);
      assert.deepEqual(await reviews.panels(library.name, capped.change), [expected], name);
      await assert.rejects(reviews.brief(library, capped.change, DIFF), (error: Error) => error.message.includes("Raise an open question") && error.message.includes("escalated"), name);
    }
  });
});

test("17.28, 17.20, 17.3 · over one contract not met, the refusal tells of the change's own gap beside main's; a panel whose every member grants and names that contract, the fix and the test records grant, each ground read back, and the next brief runs once; with it still not met after that, the refusal goes to the owner and a second panel is refused; members granting on different grounds record grant too", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const review = await cappedNotMet(library, storytree, increment, contracts, checks);
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => {
      assert.ok(error.message.includes(`quality panel ${increment}`), error.message);
      assert.match(error.message, GRANT_ONLY_ON_MAINS_GAP);
      assert.match(error.message, GRANT_ALSO_ON_OWN_GAP);
      return true;
    });

    const members = onOwnGap(contracts[0]!);
    const expected: PanelVerdict = { verdict: "grant", after: REVIEW_LIMIT, findings: [`contract ${contracts[0]}`], members };
    assert.deepEqual(await reviews.panel(library, increment, members), expected);
    assert.deepEqual(await reviews.panels(library.name, increment), [expected]);

    const granted = await reviews.brief(library, increment, DIFF);
    assert.equal(granted.iteration, REVIEW_LIMIT + 1);
    assert.deepEqual(granted.grant, { panel: expected, after: REVIEW_LIMIT });
    await reviews.take(library.name, increment, review(REVIEW_LIMIT + 1));
    await assert.rejects(reviews.brief(library, increment, DIFF), (error: Error) => error.message.includes(arc) && error.message.includes("Raise an open question") && !error.message.includes("quality panel"));
    await assert.rejects(reviews.panel(library, increment, members), /already granted/);
    assert.deepEqual(await reviews.panels(library.name, increment), [expected]);

    const other = await another(library, arc, capability, 3);
    await cappedNotMet(library, storytree, other.change, other.contracts, checks);
    const own = onOwnGap(other.contracts[0]!);
    const mixed: PanelMember[] = [own[0]!, onMainsGap(other.contracts[0]!)[1]!, own[2]!];
    const both: PanelVerdict = { verdict: "grant", after: REVIEW_LIMIT, findings: [`contract ${other.contracts[0]}`], members: mixed };
    assert.deepEqual(await reviews.panel(library, other.change, mixed), both);
    assert.equal((await reviews.brief(library, other.change, DIFF)).iteration, REVIEW_LIMIT + 1);
  });
});

test("17.28 · a panel over a contract not met records escalate, never refusing, however its reasons argue the fix, when a ground leaves out the fix or the test, is of another kind or of none, names another contract or gives the other ground's evidence, when one member escalates, or when a second contract stands not met, though the same grounds complete over one contract record grant; each ground given reads back and the next brief goes to the owner", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    type Case = (at: { unmet: string; other: string }) => PanelMember[];
    const argued = (unmet: string) => (member: PanelMember): PanelMember => ({ ...member, reason: `contract ${unmet} was left unmet by the change's own code, and the change now fixes it at signup.ts:11 with signup.test.ts, red before the fix` });
    const complete: Case = ({ unmet }) => onOwnGap(unmet).map(argued(unmet));
    const last = (at: { unmet: string; other: string }, change: (member: PanelMember) => PanelMember) => [...complete(at).slice(0, 2), change(complete(at)[2]!)];
    const ground = (fields: (other: string) => Record<string, unknown>): Case => (at) => last(at, (member) => ({ ...member, ground: { ...member.ground, ...fields(at.other) } as never }));
    const without = (key: string, fields: Record<string, unknown> = {}): Case => (at) => last(at, (member) => ({ ...member, ground: { ...Object.fromEntries(Object.entries(member.ground!).filter(([name]) => name !== key)), ...fields } as never }));

    await cappedNotMet(library, storytree, increment, contracts, checks);
    assert.equal((await reviews.panel(library, increment, complete({ unmet: contracts[0]!, other: contracts[1]! }))).verdict, "grant");

    const cases: readonly (readonly [string, Case, number?])[] = [
      ["one ground has no fix", without("fix")],
      ["one ground has a blank fix", ground(() => ({ fix: "   " }))],
      ["one ground has no test", without("test")],
      ["one ground has a blank test", ground(() => ({ test: "   " }))],
      ["one ground names another contract", ground((other) => ({ contract: other }))],
      ["one ground is of another kind, though it names the contract, a fix and a test", ground(() => ({ kind: "something-else" }))],
      ["one ground is of no kind, though it names the contract, a fix and a test", without("kind")],
      ["one own-gap ground gives what shows a gap on main in place of the fix", without("fix", { gap: "origin/main keeps a bad email at signup.ts:9" })],
      ["one main-gap ground gives the fix in place of what shows the gap on main", ground(() => ({ kind: "main-gap" }))],
      ["one member escalates", (at) => last(at, (member) => ({ ...member, verdict: "escalate" }))],
      ["a second contract stands not met", complete, 2],
    ];

    for (const [index, [name, gives, count = 1]] of cases.entries()) {
      const capped = await another(library, arc, capability, index + 3);
      await cappedNotMet(library, storytree, capped.change, capped.contracts, checks, count);
      const members = gives({ unmet: capped.contracts[0]!, other: capped.contracts[1]! });
      const expected: PanelVerdict = { verdict: "escalate", after: REVIEW_LIMIT, findings: capped.contracts.slice(0, count).map((contract) => `contract ${contract}`), members };
      assert.deepEqual(await reviews.panel(library, capped.change, members), expected, name);
      assert.deepEqual(await reviews.panels(library.name, capped.change), [expected], name);
      await assert.rejects(reviews.brief(library, capped.change, DIFF), (error: Error) => error.message.includes("Raise an open question") && error.message.includes("escalated"), name);
    }
  });
});

test("17.27, 17.28 · the review panel's brief tells its members they may grant when the only contract not met is left by a gap origin/main already has, or by the change's own code, and the change now fixes it with a test that failed before the fix, naming in a ground the contract, the test and what shows the gap or the fix; that a second contract not met, a gap not fixed or fixed with no such test, a contract change beside it, or a member who can show neither ground still escalates; and no longer that every gap of the change's own escalates (ADR-1643 D1, ADR-1660 D1)", () => {
  const brief = qa.panelBriefText({ change: "increment_x", after: REVIEW_LIMIT, standing: [], unmet: [{ contract: "contract_x", why: "a bad email is kept" }], failed: [], contracts: [{ id: "contract_x", title: "1.1 · A bad email is refused" }], diff: DIFF });
  const sentences = brief.split("Findings standing:")[0]!.replace(/\s+/g, " ").trim().split(/(?<=\.) (?=[A-Z])/);
  const all = sentences.join(" ");
  assert.match(all, /ADR-1643 D1\b/);

  const granting = sentences.filter((sentence) => /\bgrant/i.test(sentence) && /origin\/main already has/i.test(sentence)).join(" ");
  assert.ok(granting, `no sentence grants over a gap origin/main already has: ${all}`);
  assert.match(granting, /only (contract (judged |found )?(not met|unmet)|unmet contract)/i);
  assert.match(granting, /fix(es|ed)/i);
  assert.match(granting, /test that failed before the fix/i);

  const naming = sentences.find((sentence) => /\bnam(es|ing)\b/i.test(sentence) && /what shows the gap/i.test(sentence)) ?? "";
  assert.ok(naming, `no sentence says what a granting member names: ${all}`);
  assert.match(naming, /\bcontract\b/i);
  assert.match(naming, /\btest\b/i);

  assert.match(all, /ADR-1660 D1\b/);
  const overOwnGap = sentences.find((sentence) => /\bmay\b[^.]*\bgrant\b/i.test(sentence) && /change's own code/i.test(sentence) && /only (contract (judged |found )?(not met|unmet)|unmet contract)/i.test(sentence) && /fix(es|ed)/i.test(sentence) && /test that failed before the fix/i.test(sentence));
  assert.ok(overOwnGap, `no sentence says a member may grant over the only contract the change's own code left not met, once fixed with a red-first test: ${all}`);
  const namingFix = sentences.find((sentence) => /\bnam(es|ing)\b/i.test(sentence) && /\bcontract\b/i.test(sentence) && /\btest\b/i.test(sentence) && /(?<!before )\bthe fix\b/i.test(sentence));
  assert.ok(namingFix, `no sentence says a member granting over the change's own gap names the contract, the fix and the test: ${all}`);
  assert.doesNotMatch(all, /escalate when a contract is not met by the change's own code(, or|\.|;| or the call)/i);

  const escalating = sentences.filter((sentence) => /\bescalat/i.test(sentence) && !/(not|never) (be )?escalate/i.test(sentence)).join(" ");
  assert.match(escalating, /(second|another|more than one) (contract (judged |found )?(not met|unmet)|unmet contract)/i);
  assert.match(escalating, /gap not (yet )?fixed/i);
  assert.match(escalating, /no such test|without (such )?a test/i);
  assert.match(escalating, /(?<!second )contract change beside/i);
  assert.match(escalating, /can show neither|(cannot|can't|can not) show (either|any|one)/i);
  assert.doesNotMatch(escalating, /change's own gap(,| and |\.|;)/i);

  const record = brief.split("Record the verdict:")[1] ?? "";
  for (const part of [/"ground"/, /"main-gap"/, /"contract"/, /"gap"/, /"test"/, /"own-gap"/, /"fix"/]) assert.match(record, part);
});

test("17.27 · the `quality panel` verb and the quality_panel tool both carry each member's ground through to the record, and the text each returns shows it", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await cappedNotMet(library, storytree, increment, contracts, checks);
    const other = await another(library, arc, capability, 3);
    await cappedNotMet(library, storytree, other.change, other.contracts, checks);

    const verbs = new Map(QUALITY_FAMILIES.flatMap((family) => family.verbs).map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    const inputs: Record<string, { parse: (input: object) => object }> = {};
    qualityTools().registerTools!((name, _description, input, act) => { tools[name] = act as never; inputs[name] = input as never; });
    const call = { library, storytree, project: library.name };

    const members = onMainsGap(contracts[0]!);
    const byVerb = (await verbs.get("panel")!.act({ increment, members: JSON.stringify(members) } as never, context, words)).text;
    const granted: PanelVerdict = { verdict: "grant", after: REVIEW_LIMIT, findings: [`contract ${contracts[0]}`], members };
    assert.deepEqual(await reviews.panels(library.name, increment), [granted], byVerb);
    assert.equal(byVerb, qa.panelText(increment, granted));
    for (const { ground } of members) assert.ok(byVerb.includes(ground!.gap) && byVerb.includes(ground!.test), byVerb);

    const grounded = onMainsGap(other.contracts[0]!);
    const mixed = [grounded[0]!, { ...grounded[1]!, ground: { ...grounded[1]!.ground!, test: "" } }, { ...grounded[2]!, ground: { ...grounded[2]!.ground!, contract: other.contracts[1]! } }];
    const byTool = await tools.quality_panel!(inputs.quality_panel!.parse({ increment: other.change, members: mixed }), call);
    const escalated: PanelVerdict = { verdict: "escalate", after: REVIEW_LIMIT, findings: [`contract ${other.contracts[0]}`], members: mixed };
    assert.deepEqual(await reviews.panels(library.name, other.change), [escalated], byTool.text);
    assert.deepEqual(byTool, { text: qa.panelText(other.change, escalated), data: { ...escalated } });
    for (const { ground } of mixed) assert.ok(byTool.text.includes(ground!.contract) && byTool.text.includes(ground!.gap) && byTool.text.includes(ground!.test), byTool.text);
  });
});

test("17.28 · the `quality panel` verb and the quality_panel tool both carry each member's own-gap ground, its fix included, through to a recorded grant, and the text each returns shows it", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await cappedNotMet(library, storytree, increment, contracts, checks);
    const other = await another(library, arc, capability, 3);
    await cappedNotMet(library, storytree, other.change, other.contracts, checks);
    const { verb, tool } = doors(library, storytree);

    const members = onOwnGap(contracts[0]!);
    const byVerb = await verb("panel", { increment, members: JSON.stringify(members) });
    const granted: PanelVerdict = { verdict: "grant", after: REVIEW_LIMIT, findings: [`contract ${contracts[0]}`], members };
    assert.deepEqual(await reviews.panels(library.name, increment), [granted], byVerb);
    assert.equal(byVerb, qa.panelText(increment, granted));
    for (const { ground } of members) assert.ok(byVerb.includes(ground.fix) && byVerb.includes(ground.test), byVerb);

    const given = onOwnGap(other.contracts[0]!);
    const byTool = await tool("quality_panel", { increment: other.change, members: given });
    const toolGranted: PanelVerdict = { verdict: "grant", after: REVIEW_LIMIT, findings: [`contract ${other.contracts[0]}`], members: given };
    assert.deepEqual(await reviews.panels(library.name, other.change), [toolGranted], byTool.text);
    assert.deepEqual(byTool, { text: qa.panelText(other.change, toolGranted), data: { ...toolGranted } });
    for (const { ground } of given) assert.ok(byTool.text.includes(ground.contract) && byTool.text.includes(ground.fix) && byTool.text.includes(ground.test), byTool.text);
  });
});

test("17.21 · the review panel's brief tells its members that, for contract 7.3 only, an addition a new numbered contract of the change defines, queued as a pending change, is bookkeeping and not a contract change to escalate, while removing or renaming a public name, or adding one no new contract defines, still escalates unless 17.25 lets a member grant it, and that 7.3's text against its test is not checked (ADR-1484 D1)", () => {
  const brief = qa.panelBriefText({ change: "increment_x", after: REVIEW_LIMIT, standing: [], unmet: [], failed: [], contracts: [{ id: "7.3", title: "the library package's exact public API" }], diff: DIFF }).replace(/\s+/g, " ");
  assert.match(brief, /ADR-1484/);
  assert.match(brief, /7\.3 only/);
  assert.match(brief, /new numbered contract of the (same )?change defines/);
  assert.match(brief, /pending change/);
  assert.match(brief, /is bookkeeping, not a contract change to escalate|is bookkeeping and not a contract change to escalate/);
  assert.match(brief, /removing or renaming a public name/);
  assert.match(brief, /no new contract of the (same )?change defines/);
  assert.match(brief, /still escalates?/);
  assert.match(brief, /nothing about whether 7\.3's text matches its test/);
});

test("17.25 · the review panel's brief tells its members that, when the only contract change is one a decision of the owner's already calls for, on 7.3 as on any contract, and no contract is unmet, a member may grant, naming that decision in its reason, while a contract change no decision of his calls for, a second contract change beside it, or a member who cannot name the decision still escalates, and that the 7.3 sentence and the general contract-change escalation defer to it (ADR-1630 D1)", () => {
  const brief = qa.panelBriefText({ change: "increment_x", after: REVIEW_LIMIT, standing: [], unmet: [], failed: [], contracts: [], diff: DIFF });
  const sentences = brief.split("Findings standing:")[0]!.replace(/\s+/g, " ").trim().split(/(?<=\.) (?=[A-Z])/);
  const all = sentences.join(" ");
  const grant = sentences.find((sentence) => /\bmember may (vote to )?grant\b/i.test(sentence)) ?? "";
  assert.ok(grant, `no sentence says a member may grant: ${all}`);
  assert.match(grant, /only contract change/i);
  assert.match(grant, /decision of (the owner's|his)( own)? already calls for|(the owner's|his)( own)? decision already calls for/i);
  assert.match(grant, /7\.3 as (on )?any( other)? contract|(including|even) (on |for )?(contract )?7\.3|7\.3 (included|too|as well)/i);
  assert.match(grant, /no contract (is |stands )?(unmet|not met)/i);
  assert.match(grant, /nam(es|ing|ed?) (that|the) decision in (its|his|their|the) reason/i);
  assert.match(all, /ADR-1630 D1\b/);

  const escalating = sentences.filter((sentence) => /\bescalat/i.test(sentence) && !/(not|never) (be )?escalate/i.test(sentence)).join(" ");
  assert.match(escalating, /no decision of (the owner's|his)( own)? calls for/i);
  assert.match(escalating, /(second|another|more than one|any other) contract change/i);
  assert.match(escalating, /(cannot|can't|can not) name (the|that|a|which) decision/i);

  const defersToIt = /\b(unless|except|other than|apart from|save|subject to)\b[^.]*\b(next|below|following|follows|ADR-1630)\b/i;
  const sevenThree = sentences.find((sentence) => /removing or renaming a public name/.test(sentence)) ?? "";
  assert.match(sevenThree, defersToIt, `the 7.3 sentence does not defer to the rule: ${sevenThree}`);
  const general = sentences.find((sentence) => /a trade-off, a contract change/.test(sentence)) ?? "";
  assert.match(general, /a contract change,? \(?(unless|except|other than|apart from|save|outside|not covered)\b[^.]*\b(two|both|rules|kinds|exceptions|cases|ADR-1630)\b/i, `the general "a contract change" escalation does not defer to the rule: ${general}`);
});

test("17.20 · the review panel's brief opens naming the change it sits on: the slice and its increment for a slice's change, the change itself for a whole one", () => {
  const brief = (change: string) => qa.panelBriefText({ change, after: REVIEW_LIMIT, standing: [], unmet: [], failed: [], contracts: [], diff: DIFF });
  assert.ok(brief(qa.sliceChange("increment_x", "code")).startsWith(`The review panel on the code slice of increment_x, capped after review ${REVIEW_LIMIT} (ADR-1423).`));
  assert.ok(brief(qa.sliceChange("increment_x", "test")).startsWith(`The review panel on the test slice of increment_x, capped after review ${REVIEW_LIMIT} (ADR-1423).`));
  assert.ok(brief("increment_x").startsWith(`The review panel on increment_x, capped after review ${REVIEW_LIMIT} (ADR-1423).`));
});

test("17.15, 17.20 · the review panel is each slice's own: the refusal names the slice's panel, and a panel's grant on the code slice lets only the code slice's next brief run", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, checks } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const ledger = await openLedger(storytree);
    const review = async (change: string, tripped: Parameters<typeof sliceReturn>[1] = {}) => {
      const brief = await reviews.brief(library, change, DIFF);
      const taken = await reviews.take(library.name, change, { ...sliceReturn(brief, tripped), rejections: brief.judge.map((hit) => ({ hit, accepted: false, why: "still a defect" })) });
      for (const { id } of taken.hits) await ledger.answer(library.name, id, { answer: "rejected", reason: "not a defect" });
      return taken;
    };
    const { hits: [codeHit] } = await review(codeChange, { [code]: [{ file: "packages/library/src/a.ts", line: 1, found: "rebuilt on news" }] });
    await review(testChange, { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "a tautology" }] });
    await review(codeChange);
    await review(codeChange);
    await review(testChange);
    await review(testChange);
    await assert.rejects(reviews.brief(library, codeChange, DIFF), (error: Error) => error.message.includes(arc) && error.message.includes(`quality panel ${increment} --slice code`) && !error.message.includes("Raise an open question"));
    await assert.rejects(reviews.brief(library, testChange, DIFF), (error: Error) => error.message.includes(arc) && error.message.includes(`quality panel ${increment} --slice test`) && !error.message.includes("Raise an open question"));

    const verdict = await reviews.panel(library, codeChange, GRANTING);
    assert.deepEqual(verdict, { verdict: "grant", after: REVIEW_LIMIT, findings: [`hit ${codeHit!.id}`], members: GRANTING });
    assert.equal((await reviews.brief(library, codeChange, DIFF)).iteration, REVIEW_LIMIT + 1);
    assert.deepEqual(await reviews.panels(library.name, testChange), []);
    await assert.rejects(reviews.brief(library, testChange, DIFF), (error: Error) => error.message.includes(`quality panel ${increment} --slice test`));
  });
});

test("17.20 · the `quality panel` verb and the quality_panel tool give the panel's brief and record its verdict as the package's API does, the verb refusing --members that is not JSON as misuse naming its shape, writing nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const review = reviewer(library, storytree, increment, checks, contracts);
    const { hits: [open] } = await review(1, [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "BASE is computed as zoom computes it" }]);
    await review(2);
    await review(3);
    const code = await codeCheck(library);
    for (let iteration = 1; iteration <= REVIEW_LIMIT; iteration += 1) {
      const brief = await reviews.brief(library, codeChange, DIFF);
      const { hits } = await reviews.take(library.name, codeChange, { ...sliceReturn(brief, iteration === 1 ? { [code]: [{ file: "packages/library/src/a.ts", line: 1, found: "rebuilt on news" }] } : {}), rejections: brief.judge.map((hit) => ({ hit, accepted: false, why: "still a defect" })) });
      for (const { id } of hits) await (await openLedger(storytree)).answer(library.name, id, { answer: "rejected", reason: "not a defect" });
    }

    const verbs = new Map(QUALITY_FAMILIES.flatMap((family) => family.verbs).map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };

    assert.equal((await verbs.get("panel")!.act({ increment } as never, context, words)).text, qa.panelBriefText(await reviews.panelBrief(library, increment)));
    await assert.rejects(verbs.get("panel")!.act({ increment, members: "[{role: judge}" } as never, context, words), (error: unknown) => error instanceof VerbRefusal && error.misuse === true && /JSON array of \{role, verdict, reason\b[^\n]*\bground\b/.test(error.message));
    assert.deepEqual(await reviews.panels(library.name, increment), []);
    const byVerb = (await verbs.get("panel")!.act({ increment, members: JSON.stringify(SPLIT) } as never, context, words)).text;
    const [recorded] = await reviews.panels(library.name, increment);
    assert.deepEqual(recorded, { verdict: "escalate", after: REVIEW_LIMIT, findings: [`hit ${open!.id}`], members: SPLIT });
    assert.equal(byVerb, qa.panelText(increment, recorded!));

    assert.equal((await tools.quality_panel!({ increment, slice: "code" }, call)).text, qa.panelBriefText(await reviews.panelBrief(library, codeChange)));
    const byTool = await tools.quality_panel!({ increment, slice: "code", members: GRANTING }, call);
    const [granted] = await reviews.panels(library.name, codeChange);
    assert.equal(granted!.verdict, "grant");
    assert.deepEqual(granted!.members, GRANTING);
    assert.deepEqual(byTool, { text: qa.panelText(codeChange, granted!), data: { ...granted! } });
  });
});

async function reviewOf(library: Library, storytree: Parameters<typeof openReviews>[0], change: string, tripped: Record<string, (PlanHit | { file: string; line: number; found: string })[]> = {}) {
  const reviews = await openReviews(storytree);
  const ledger = await openLedger(storytree);
  const planned = qa.sliceOf(change) === "plan";
  const brief = await reviews.brief(library, change, planned ? "" : DIFF);
  const answer = planned ? planReturn(brief, tripped as Record<string, PlanHit[]>) : sliceReturn(brief, tripped as Parameters<typeof sliceReturn>[1]);
  const taken = await reviews.take(library.name, change, { ...answer, rejections: brief.judge.map((hit) => ({ hit, accepted: false, why: "still a defect" })) });
  for (const { id } of taken.hits) await ledger.answer(library.name, id, { answer: "rejected", reason: "not a defect" });
  return taken;
}

const THIN: Record<string, PlanHit[]> = { "plan-done": [{ part: "done", found: "Done names no check an agent can run" }] };

test("17.23 · with a plan finding standing after three plan reviews the fourth plan brief is refused, naming the plan slice, the plan reviews that counted, the arc and the review panel; with none standing it is not", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = qa.sliceChange(increment, "plan");

    const { hits: [open] } = await reviewOf(library, storytree, change, THIN);
    await reviewOf(library, storytree, change);
    await reviewOf(library, storytree, change);

    await assert.rejects(reviews.brief(library, change, ""), (error: Error) =>
      /\bplan slice\b/.test(error.message) && error.message.includes(arc) && error.message.includes(`hit ${open!.id}`) && /reviews 1, 2, 3 counted/.test(error.message)
      && error.message.includes(`quality panel ${increment} --slice plan`) && !error.message.includes("Raise an open question"));
    assert.equal(await reviews.awaiting(library.name, change), undefined);

    await ledger.answer(library.name, open!.id, { answer: "fixed" });
    assert.equal((await reviews.brief(library, change, "")).iteration, REVIEW_LIMIT + 1);
  });
});

test("17.23 · every plan review taken counts, a clean one included, and the plan slice counts on its own: three code reviews and one standing code finding neither count toward the plan's three nor refuse its briefs, nor do the plan's toward the code's", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const planChange = qa.sliceChange(increment, "plan");
    const codeChange = qa.sliceChange(increment, "code");
    const codeHit = { [code]: [{ file: "packages/library/src/a.ts", line: 1, found: "rebuilt on news" }] };

    await reviewOf(library, storytree, codeChange, codeHit);
    await reviewOf(library, storytree, codeChange);
    await reviewOf(library, storytree, codeChange);
    await assert.rejects(reviews.brief(library, codeChange, DIFF), /\bcode slice\b/);

    const first = await reviews.brief(library, planChange, "");
    assert.equal(first.iteration, 1);
    const { hits } = await reviews.take(library.name, planChange, planReturn(first, THIN));
    for (const { id } of hits) await (await openLedger(storytree)).answer(library.name, id, { answer: "rejected", reason: "not a defect" });
    await reviewOf(library, storytree, planChange);
    await reviewOf(library, storytree, planChange);
    await assert.rejects(reviews.brief(library, planChange, ""), (error: Error) => /\bplan slice\b/.test(error.message) && /reviews 1, 2, 3 counted/.test(error.message) && !/\bcode slice\b/.test(error.message));
    await assert.rejects(reviews.brief(library, codeChange, DIFF), (error: Error) => /\bcode slice\b/.test(error.message) && /reviews 1, 2, 3 counted/.test(error.message) && !/\bplan slice\b/.test(error.message));
  });
});

test("17.23 · the plan slice's three are its own: three plan reviews with a plan finding standing do not refuse the code slice's second brief, and the plan's fourth stays refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const planChange = qa.sliceChange(increment, "plan");
    const codeChange = qa.sliceChange(increment, "code");

    await reviewOf(library, storytree, planChange, THIN);
    await reviewOf(library, storytree, planChange);
    await reviewOf(library, storytree, planChange);
    await reviewOf(library, storytree, codeChange, { [code]: [{ file: "packages/library/src/a.ts", line: 1, found: "rebuilt on news" }] });

    assert.equal((await reviews.brief(library, codeChange, DIFF)).iteration, 2);
    await assert.rejects(reviews.brief(library, planChange, ""), /\bplan slice\b/);
  });
});

test("17.23 · the review panel and the owner's grant are the plan slice's own, on both front doors: a unanimous panel's grant or a settled answer lets only the plan slice's next brief run once", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment } = await plan(library);
    const second = (await workRecords(library).addIncrement({ arc, title: "Second", objective: "Do a second thing", body: "Second breakdown.", noneNeeded: "nothing to build" })).id;
    const reviews = await openReviews(storytree);
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;
    const inputs: Record<string, { parse(args: object): object }> = {};
    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, input, act) => { tools[name] = act as never; inputs[name] = input as never; });
    const call = { library, storytree, project: library.name };
    const planChange = qa.sliceChange(increment, "plan");
    const secondChange = qa.sliceChange(second, "plan");

    const { hits: [open] } = await reviewOf(library, storytree, planChange, THIN);
    await reviewOf(library, storytree, planChange);
    await reviewOf(library, storytree, planChange);
    await assert.rejects(reviews.brief(library, planChange, ""), /\bplan slice\b/);

    const text = (await verbs.get("panel")!.act({ increment, slice: "plan" } as never, context, words)).text;
    assert.ok(text.includes(`hit ${open!.id}`) && /plan slice/.test(text), text);
    assert.equal((await tools.quality_panel!(inputs.quality_panel!.parse({ increment, slice: "plan" }), call)).text, text);
    const members = JSON.stringify(GRANTING);
    const verdict = await verbs.get("panel")!.act({ increment, slice: "plan", members } as never, context, words);
    assert.match(verdict.text, /grant/);
    assert.deepEqual((await reviews.panels(library.name, planChange)).map(({ verdict: one, after, findings }) => ({ verdict: one, after, findings })), [{ verdict: "grant", after: REVIEW_LIMIT, findings: [`hit ${open!.id}`] }]);
    const granted = await reviews.brief(library, planChange, "");
    assert.equal(granted.iteration, REVIEW_LIMIT + 1);
    assert.deepEqual(granted.grant, { panel: (await reviews.panels(library.name, planChange))[0], after: REVIEW_LIMIT });

    await reviewOf(library, storytree, secondChange, THIN);
    await reviewOf(library, storytree, secondChange);
    await reviewOf(library, storytree, secondChange);
    await assert.rejects(reviews.brief(library, secondChange, ""), /\bplan slice\b/);
    const question = await workRecords(library).raiseQuestion({ arc, title: "One more plan review?", stakes: "s", statement: "s", context: "c", options: "A. B.", links: [second] });
    await workRecords(library).settleQuestion(question.id, { answer: "Yes, one more for the plan" });
    const grant = await tools.quality_grant!(inputs.quality_grant!.parse({ increment: second, question: question.id, slice: "plan" }), call);
    assert.match(grant.text, /plan slice/);
    assert.equal((await reviews.brief(library, secondChange, "")).iteration, REVIEW_LIMIT + 1);
  });
});

function doors(library: Library, storytree: Parameters<typeof openReviews>[0], folder = process.cwd(), claim?: { increment: string; branch: string }) {
  const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
  const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
  const claimed = claim === undefined ? {} : { claims: async () => [claim] };
  const context = { folder, library, project: library.name, session: "person:test", server: storytree, ...claimed } as unknown as SessionVerbContext;
  const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
  const inputs: Record<string, { parse(args: object): object }> = {};
  qualityTools().registerTools!((name, _description, input, act) => { tools[name] = act as never; inputs[name] = input as never; });
  return {
    verb: async (name: string, args: object) => (await verbs.get(name)!.act(args as never, context, words)).text,
    tool: async (name: string, args: object) => tools[name]!(inputs[name]!.parse(args), { library, storytree, project: library.name, folder }),
  };
}

interface Left { check: string; title: string; why: string; slice?: string }

async function standingAt(library: Library, storytree: Parameters<typeof openReviews>[0], folder: string, increment: string, branch?: string) {
  const { verb, tool } = doors(library, storytree, folder, branch === undefined ? undefined : { increment, branch });
  const text = await verb("standing", { increment });
  const answer = await tool("quality_standing", { increment });
  assert.ok(answer.data !== undefined, answer.text);
  assert.equal(answer.text, text);
  return { text, unreviewed: answer.data["unreviewed"] ?? [] };
}

function assertUnreviewed(read: { text: string; unreviewed: unknown }, expected: readonly string[], standing?: number) {
  if (standing !== undefined) assert.ok(read.text.includes(`  hit ${standing} `), read.text);
  if (expected.length === 0 && standing === undefined) assert.equal(read.text, "No finding stands: the change is ready for the gate.");
  else assert.doesNotMatch(read.text, /ready for the gate/);
  assert.deepEqual(read.text.split("\n").filter((line) => /^  (?:code|test) slice has no review of the current change\.$/.test(line)), expected.map((slice) => `  ${slice} slice has no review of the current change.`), read.text);
  assert.deepEqual(read.unreviewed, expected, read.text);
}

const leftBySlice = (left: unknown) => (left as Left[]).map(({ check, title, why, slice }) => ({ check, title, why, slice })).sort((a, b) => a.slice!.localeCompare(b.slice!));

test("17.1 · a change with no finding standing and a check left unverified does not read ready for the gate, in the take or in standing, until a later review answers it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const { verb } = doors(library, storytree);
    const why = "no browser on this box";
    await reviews.brief(library, increment, DIFF);
    const taken = await reviews.take(library.name, increment, unverifying(clean(checks, contracts), { [checks[1]!]: why }));

    assert.deepEqual(taken.standing, []);
    assert.doesNotMatch(takenText(taken), /ready for the gate/);
    const standing = await verb("standing", { increment });
    assert.doesNotMatch(standing, /ready for the gate/);
    lineNaming(standing, checks[1]!, why);

    await reviews.brief(library, increment, DIFF);
    const answered = await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
    assert.match(takenText(answered), /ready for the gate/);
    assert.match(await verb("standing", { increment }), /ready for the gate/);
  });
});

test("16.12 · `quality standing <increment>` does not read the change ready while one slice has a check left unverified, though no finding stands in any slice; the tool says the same", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const { verb, tool } = doors(library, storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const why = "the desktop app would not build";
    await reviews.take(library.name, codeChange, unverifying(sliceReturn(await reviews.brief(library, codeChange, DIFF)), { [code]: why }));
    await reviews.take(library.name, testChange, sliceReturn(await reviews.brief(library, testChange, DIFF)));

    const standing = await verb("standing", { increment });
    assert.doesNotMatch(standing, /ready for the gate/);
    assert.match(lineNaming(standing, code, why), /\bcode slice\b/);
    assert.equal((await tool("quality_standing", { increment })).text, standing);

    await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, DIFF.replace("a = 1", "a = 2"))));
    assert.match(await verb("standing", { increment }), /ready for the gate/);
  });
});

test("17.24 · `quality take` and `quality standing` name each check the latest review of a slice left unverified, with its slice and reason, in place of ready for the gate, the command line and the tools saying the same; a later review answering it tripped or not clears it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const { verb, tool } = doors(library, storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const planChange = qa.sliceChange(increment, "plan");
    const whys = { code: "the desktop app would not build", test: "the Windows runner was offline", plan: "the cited decision would not open", later: "the runner is still offline" };
    const changed = (version: number) => DIFF.replace("a = 1", `a = ${version}`).replace("2 * BASE", `${version + 1} * BASE`);

    const codeBrief = await reviews.brief(library, codeChange, DIFF);
    const codeTake = await verb("take", { increment, slice: "code", diff: DIFF, return: JSON.stringify(unverifying(sliceReturn(codeBrief), { [code]: whys.code })) });
    assert.match(lineNaming(codeTake, code, whys.code), /\bcode slice\b/);
    assert.doesNotMatch(codeTake, /ready for the gate/);

    const testBrief = await reviews.brief(library, testChange, DIFF);
    const checked = testBrief.checks[0]!;
    const testTake = await tool("quality_take", { increment, slice: "test", return: unverifying(sliceReturn(testBrief), { [checked.id]: whys.test }) });
    assert.match(lineNaming(testTake.text, checked.id, whys.test), /\btest slice\b/);
    assert.doesNotMatch(testTake.text, /ready for the gate/);
    assert.deepEqual(leftBySlice((testTake.data!["taken"] as { unverified: unknown }).unverified), [{ check: checked.id, title: checked.title, why: whys.test, slice: "test" }]);

    const planBrief = await reviews.brief(library, planChange, "");
    const planTake = await verb("take", { increment, slice: "plan", return: JSON.stringify(unverifying(planReturn(planBrief), { "plan-done": whys.plan })) });
    assert.match(lineNaming(planTake, "plan-done", whys.plan), /\bplan slice\b/);
    assert.doesNotMatch(planTake, /ready for the gate/);

    const standing = await verb("standing", { increment });
    assert.match(lineNaming(standing, code, whys.code), /\bcode slice\b/);
    assert.match(lineNaming(standing, checked.id, whys.test), /\btest slice\b/);
    assert.match(lineNaming(standing, "plan-done", whys.plan), /\bplan slice\b/);
    assert.doesNotMatch(standing, /ready for the gate/);
    const answered = await tool("quality_standing", { increment });
    assert.equal(answered.text, standing);
    assert.deepEqual(answered.data!["standing"], []);
    assert.deepEqual(leftBySlice(answered.data!["unverified"]), [
      { check: code, title: "Surface rebuilt by news", why: whys.code, slice: "code" },
      { check: "plan-done", title: "Done is checkable", why: whys.plan, slice: "plan" },
      { check: checked.id, title: checked.title, why: whys.test, slice: "test" },
    ]);

    await reviews.take(library.name, testChange, unverifying(sliceReturn(await reviews.brief(library, testChange, changed(2))), { [checked.id]: whys.later }));
    const again = await verb("standing", { increment });
    lineNaming(again, checked.id, whys.later);
    assert.ok(!again.includes(whys.test), again);

    const { hits: [hit] } = await reviews.take(library.name, codeChange, sliceReturn(await reviews.brief(library, codeChange, changed(2)), { [code]: [{ file: "packages/library/src/a.ts", line: 1, found: "rebuilt on news" }] }));
    await reviews.take(library.name, testChange, sliceReturn(await reviews.brief(library, testChange, changed(3))));
    await reviews.take(library.name, planChange, planReturn(await reviews.brief(library, planChange, "")));
    const cleared = await tool("quality_standing", { increment });
    assert.deepEqual(cleared.data!["unverified"], []);
    for (const why of Object.values(whys)) assert.ok(!cleared.text.includes(why), cleared.text);

    await (await openLedger(storytree)).answer(library.name, hit!.id, { answer: "fixed" });
    assert.match(await verb("standing", { increment }), /ready for the gate/);
  });
});

test("17.24 · a check left unverified is never a standing finding: beside a standing hit it is named and not counted, and three reviews leaving it unverified with nothing standing do not refuse the fourth brief", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const { verb } = doors(library, storytree);
    const why = "the map would not draw headless";
    await reviews.brief(library, increment, DIFF);
    const taken = await reviews.take(library.name, increment, unverifying(clean(checks, contracts, { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "a tautology" }] }), { [checks[1]!]: why }));

    assert.deepEqual(taken.hits.map(({ check }) => check), [checks[0]]);
    assert.deepEqual(taken.standing.map(({ check }) => check), [checks[0]]);
    for (const text of [takenText(taken), await verb("standing", { increment })]) {
      assert.match(text, /^1 finding stands/m);
      assert.match(text, new RegExp(`hit ${taken.hits[0]!.id}  ${checks[0]}`));
      lineNaming(text, checks[1]!, why);
    }

    await (await openLedger(storytree)).answer(library.name, taken.hits[0]!.id, { answer: "fixed" });
    for (const iteration of [2, 3]) {
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, unverifying(clean(checks, contracts, {}, iteration), { [checks[1]!]: why }));
    }
    assert.equal((await reviews.brief(library, increment, DIFF)).iteration, REVIEW_LIMIT + 1);
    lineNaming(await verb("standing", { increment }), checks[1]!, why);
  });
});

test("17.24, 15.76 · two checks one review leaves unverified are each named with its own reason, in the take, in standing and in the slice's next brief", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const { verb } = doors(library, storytree);
    const testChange = qa.sliceChange(increment, "test");
    const first = await reviews.brief(library, testChange, DIFF);
    const [one, two] = first.checks.map(({ id }) => id);
    assert.ok(one !== undefined && two !== undefined && one !== two, briefText(first));
    const left = [{ check: one, why: "the Windows runner was offline" }, { check: two, why: "the cited decision would not open" }];
    const named = (list: readonly { check: string; why: string }[] = []) => list.map(({ check, why }) => ({ check, why }));

    const taken = await reviews.take(library.name, testChange, unverifying(sliceReturn(first), Object.fromEntries(left.map(({ check, why }) => [check, why]))));
    const standing = await verb("standing", { increment });
    const read = await qa.standingOf(reviews, library, increment);
    const second = await reviews.brief(library, testChange, DIFF);

    assert.deepEqual(named(taken.unverified), left);
    assert.deepEqual(named(read.unverified), left);
    assert.deepEqual(named(second.unverified), left);
    for (const text of [takenText(taken), standing, briefText(second)]) for (const { check, why } of left) lineNaming(text, check, why);
  });
});

test("17.29, 17.24 · a check left to two drives stays named by both doors while either is unanswered, failed, inconclusive or could not run, or passed only on an earlier review; once both pass on its review it is named no longer and its unchanged slice has nothing new to review", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    const code = await codeCheck(library);
    const [panel, menu] = await drivenStory(library, capability, ["Drive the real app", "Drive the menu"]) as [string, string];
    const reviews = await openReviews(storytree);
    const dir = drivenCheckout();
    const { verb, tool } = doors(library, storytree, dir);
    const codeChange = qa.sliceChange(increment, "code");
    const why = "the app had not been driven yet";
    const left = { [code]: { why, drives: [panel, menu] } };
    const drove = (review: number, ...drives: object[]) => reviews.drove(library.name, increment, { review, drives } as never);
    const stillNamed = async (when: string) => {
      const standing = await verb("standing", { increment });
      lineNaming(standing, code, why);
      assert.doesNotMatch(standing, /ready for the gate/, when);
      assert.equal((await tool("quality_standing", { increment })).text, standing, when);
    };
    try {
      await reviewSlice(library, reviews, qa.sliceChange(increment, "test"), dir);
      const first = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(first.guardrails?.map(({ id }) => id), [panel, menu]);
      await reviews.take(library.name, codeChange, leftToDrives(sliceReturn(first), left));
      await stillNamed("neither drive answered");

      await drove(1, judged(panel, "passed", "panel.png"), judged(menu, "failed", "menu.png"));
      await stillNamed("one drive failed");

      const second = await reviews.brief(library, codeChange, worktreeChange(dir));
      await tool("quality_take", { increment, slice: "code", worktree: dir, return: leftToDrives(sliceReturn(second), left) });
      await stillNamed("the panel passed on review 1 only");

      await drove(2, judged(panel, "passed", "panel-2.png"), judged(menu, "inconclusive", "menu-2.png"));
      await stillNamed("one drive inconclusive");

      await drove(2, { guardrail: menu, fault: "the build broke" });
      await stillNamed("one drive could not run");

      await drove(2, judged(menu, "passed", "menu-3.png"));
      const standing = await verb("standing", { increment });
      assert.ok(!standing.includes(why), standing);
      assert.match(standing, /ready for the gate/);
      const answered = await tool("quality_standing", { increment });
      assert.equal(answered.text, standing);
      assert.deepEqual(answered.data!["unverified"], []);
      await assert.rejects(reviews.brief(library, codeChange, worktreeChange(dir)), (error: Error) => /code slice[^]*nothing new to review/.test(error.message));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.76, 15.89 · a code slice's brief on the commit a drive passed on names it with its review and pictures and leaves out the check it cleared, still naming one left with no drives; on a later commit it names both checks and no passed drive; the test slice's names none", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    const code = await codeCheck(library);
    const [panel, menu] = await drivenStory(library, capability, ["Drive the real app", "Drive the menu"]) as [string, string];
    const reviews = await openReviews(storytree);
    const { verb } = doors(library, storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const whys = { driven: "the app had not been driven yet", other: "the cited decision would not open" };
    const named = (list: readonly { check: string; why: string }[] = []) => list.map(({ check, why }) => ({ check, why })).sort((a, b) => a.why.localeCompare(b.why));
    const dir = drivenCheckout();
    try {
      const first = await reviews.brief(library, codeChange, worktreeChange(dir));
      const other = first.checks.find(({ id }) => id !== code)!.id;
      const otherLeft = { check: other, why: whys.other };
      await reviews.take(library.name, codeChange, leftToDrives(unverifying(sliceReturn(first), { [other]: whys.other }), { [code]: { why: whys.driven, drives: [panel] } }));
      await reviews.drove(library.name, increment, { review: 1, drives: [judged(panel, "passed", "panel-open.png", "panel-after.png"), judged(menu, "failed", "menu.png")] } as never);

      const standing = await verb("standing", { increment });
      lineNaming(standing, other, whys.other);
      assert.ok(!standing.includes(whys.driven), standing);

      const second = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(named(second.unverified), [otherLeft]);
      assert.deepEqual(second.passed, [{ guardrail: panel, review: 1, pictures: ["panel-open.png", "panel-after.png"] }]);
      const text = briefText(second);
      assert.ok(!text.includes(whys.driven), text);
      assert.ok(!text.includes("menu.png"), text);
      const paragraph = text.split("\n\n").find((part) => part.includes("panel-open.png")) ?? "";
      assert.ok(paragraph.includes(panel) && paragraph.includes("panel-after.png"), text);
      assert.match(paragraph, /review 1\b/i);

      const tests = await reviews.brief(library, qa.sliceChange(increment, "test"), worktreeChange(dir));
      assert.deepEqual(tests.passed ?? [], []);
      assert.ok(!briefText(tests).includes("panel-open.png"), briefText(tests));

      commitLane(dir, "c");
      const third = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(named(third.unverified), [{ check: code, why: whys.driven }, otherLeft]);
      assert.deepEqual(third.passed ?? [], []);
      assert.ok(!briefText(third).includes("panel-open.png"), briefText(third));
      lineNaming(briefText(third), code, whys.driven);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("17.16 · a slice whose diff has not changed since its last review taken but whose last review left a check unverified is briefed, not refused; once a review answers it, it is refused again", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const nothingNew = (slice: string) => (error: Error) => error.message.includes(`${slice} slice`) && error.message.includes("nothing new to review");

    await reviews.take(library.name, codeChange, unverifying(sliceReturn(await reviews.brief(library, codeChange, DIFF)), { [code]: "the desktop app would not build" }));
    await reviews.take(library.name, testChange, sliceReturn(await reviews.brief(library, testChange, DIFF)));
    await assert.rejects(reviews.brief(library, testChange, DIFF), nothingNew("test"));

    const second = await reviews.brief(library, codeChange, DIFF);
    assert.equal(second.iteration, 2);
    assert.ok(second.checks.some(({ id }) => id === code));
    await reviews.take(library.name, codeChange, sliceReturn(second));
    await assert.rejects(reviews.brief(library, codeChange, DIFF), nothingNew("code"));
  });
});

test("15.76 · a slice's next brief names each check its last review taken left unverified, with the reason, to be judged on the whole change; once a review answers it, the next brief names the reason no longer", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const planChange = qa.sliceChange(increment, "plan");
    const why = "the desktop app would not build";
    const planWhy = "the cited decision would not open";
    const dir = branchCheckout();
    try {
      const commit = (name: string) => {
        writeFileSync(join(dir, "packages/library/src/a.ts"), `export const a = 1;\nexport const b = 2;\nexport const ${name} = 3;\n`);
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", name], { cwd: dir });
      };
      const first = await reviews.brief(library, codeChange, worktreeChange(dir));
      await reviews.take(library.name, codeChange, unverifying(sliceReturn(first), { [code]: why }));

      commit("c");
      const second = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.equal(second.since?.review, 1);
      const text = briefText(second);
      const line = lineNaming(text, code, why);
      assert.match(text.split("\n\n").find((part) => part.includes(line))!, /whole change/i);
      await reviews.take(library.name, codeChange, sliceReturn(second));

      commit("d");
      const third = briefText(await reviews.brief(library, codeChange, worktreeChange(dir)));
      assert.ok(!third.includes(why), third);
    } finally {
      await removeTemp(dir);
    }

    await reviews.take(library.name, planChange, unverifying(planReturn(await reviews.brief(library, planChange, "")), { "plan-done": planWhy }));
    const replanned = await reviews.brief(library, planChange, "");
    lineNaming(briefText(replanned), "plan-done", planWhy);
    await reviews.take(library.name, planChange, planReturn(replanned));
    const after = briefText(await reviews.brief(library, planChange, ""));
    assert.ok(!after.includes(planWhy), after);
  });
});
