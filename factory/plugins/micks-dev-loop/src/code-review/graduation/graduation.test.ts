import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { connect, type Library } from "@storytree/library";
import type { DoorWords } from "@storytree/library/verbs";
import { claim, forgetProjectActivity, openActivityLog } from "@storytree/session-management";
import { workRecords } from "@storytree/work-records";

import "../testing/no-host-factory.js";
import { testServerUrl, withLibrary } from "../testing/pg.js";
import { savedBrief, sliceReturn } from "../testing/review-fixtures.js";
import { QUALITY_FAMILIES } from "../verbs.js";
import { briefText, checks, checksText, countTrial, graduate, graduatedFindings, openLedger, openReviews, qualityTools, relocateMiscited, restartOnLeaks, sliceChange, strike, takenText, trials, trialsText, undoLeaks, worktreeChange, type GraduatedFindings, type HitRow, type RunRow } from "../index.js";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

test("18.1 · graduating a check in part writes the part, the check in Architecture checks that enforces it and its trial from today, and the checks reading shows them; an unknown check in Architecture checks or check is refused, writing nothing", async () => {
  await withLibrary(async (library) => {
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const check = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] });

    await assert.rejects(graduate(library, check.id, { part: "a constant asserted equal to itself", enforcedBy: "no-such-check" }), /no-such-check/);
    await assert.rejects(graduate(library, principle.id, { part: "a constant asserted equal to itself", enforcedBy: "self-equal-assertion" }), /is not a live quality control check/);
    assert.equal((await checks(library))[0]!.graduated, undefined);

    await graduate(library, check.id, { part: "a constant asserted equal to itself, or the same call on both sides", enforcedBy: "self-equal-assertion" }, new Date("2026-03-04T23:30:00Z"));

    const [read] = await checks(library);
    assert.deepEqual(read!.graduated, [{ part: "a constant asserted equal to itself, or the same call on both sides", enforcedBy: "self-equal-assertion", trial: "2026-03-04" }]);
    assert.match(checksText([read!]), /graduated to Architecture checks' self-equal-assertion: a constant asserted equal to itself, or the same call on both sides {2}\(on trial since 2026-03-04\)/);
  });
});

test("18.1 · the tool this package registers graduates a check whole on trial, writing the part, the check that enforces it and the arc a leak parks on, strikes it on the owner's word, and answers with the checks reading of it; a part not on trial is not struck", async () => {
  await withLibrary(async (library) => {
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const check = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] });
    const tools: Record<string, (args: object, call: { library: typeof library }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });

    const answer = await tools.graduate_check!({ check: check.id, part: "a constant asserted equal to itself", enforced_by: "self-equal-assertion", whole: true, arc: "arc_graduation" }, { library });

    const [read] = await checks(library);
    assert.deepEqual(read!.graduated, [{ part: "a constant asserted equal to itself", enforcedBy: "self-equal-assertion", whole: true, trial: today(), arc: "arc_graduation" }]);
    assert.equal(answer.text, `Graduated all of ${check.id}, on trial beside the reviewer.\n${checksText([read!])}`);
    assert.match(answer.text, new RegExp(`graduated whole to Architecture checks' self-equal-assertion: a constant asserted equal to itself  \\(on trial since ${today()}\\)$`));
    assert.deepEqual(answer.data, { check: read });

    const struck = await tools.graduate_check!({ check: check.id, part: "a constant asserted equal to itself", strike: true }, { library });
    const [after] = await checks(library);
    assert.equal(after!.graduated![0]!.struck, today());
    assert.equal(struck.text, `Struck "a constant asserted equal to itself" of ${check.id} off the review brief.\n${checksText([after!])}`);
    await assert.rejects(tools.graduate_check!({ check: check.id, part: "a constant asserted equal to itself", strike: true }, { library }), { message: `${check.id} has no part "a constant asserted equal to itself" on trial.` });
    await assert.rejects(tools.graduate_check!({ check: check.id, part: "the same call on both sides" }, { library }), /Name the graduated check in Architecture checks that enforces the part, as enforced_by/);
    await tools.graduate_check!({ check: check.id, part: "the same call on both sides", enforced_by: "self-equal-assertion" }, { library });
    await assert.rejects(strike(library, check.id, "no such part"), { message: `${check.id} has no part "no such part" on trial; on trial: "the same call on both sides".` });
  });
});

async function graduatedPlan(library: Library, at = new Date()) {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ title: "1 · Email form", story: story.id });
  const contract = await library.addContract({ capability: capability.id, title: "1.1 · A bad email is refused" });
  const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
  const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Email form", objective: "Build the email form", body: "The breakdown.", capabilities: [capability.id] });
  const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
  const tautology = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] });
  const skips = await library.writeKnowledge("check", { title: "Silent skip", description: "Tests that skip without saying so.", question: "Does any test skip silently?", enforces: [principle.id] });
  await graduate(library, tautology.id, { part: "the same call on both sides of an equality", enforcedBy: "self-equal-assertion", arc: arc.id }, at);
  const contracts = new Map<string, string>([[increment.id, contract.id]]);
  const another = async (title: string) => {
    const own = await library.addCapability({ title: `${contracts.size + 1} · ${title}`, story: story.id });
    const promise = await library.addContract({ capability: own.id, title: `${contracts.size + 1}.1 · ${title} works` });
    const id = (await workRecords(library).addIncrement({ arc: arc.id, title, objective: title, body: "The breakdown.", capabilities: [own.id] })).id;
    contracts.set(id, promise.id);
    return id;
  };
  const queued = async () => (await workRecords(library).listIncrements()).filter(({ id }) => !contracts.has(id)).map(({ fields }) => fields.title).sort();
  return { arc: arc.id, another, queued, contractOf: (change: string) => contracts.get(change)!, increment: increment.id, contract: contract.id, principle: principle.id, tautology: tautology.id, skips: skips.id };
}

async function withCheckout(files: Record<string, string>, body: (checkout: string, diff: string) => Promise<void>): Promise<void> {
  const checkout = mkdtempSync(path.join(tmpdir(), "graduated-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: checkout, encoding: "utf8" });
    git("init", "-q");
    writeFileSync(path.join(checkout, "README.md"), "base\n");
    git("add", "."), git("commit", "-qm", "base"), git("update-ref", "refs/remotes/origin/main", "HEAD");
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
      writeFileSync(path.join(checkout, file), text);
    }
    git("add", "."), git("commit", "-qm", "change");
    await body(checkout, git("diff", "origin/main...HEAD"));
  } finally {
    await removeTemp(checkout);
  }
}

test("18.2 · a check graduated in part stays in the review brief with its part on trial named for the reviewer to judge and tag, and once struck the part is named as Architecture checks', so the reviewer judges only the rest", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, another, increment, tautology, skips } = await graduatedPlan(library);
    const reviews = await openReviews(storytree);
    const diff = "diff --git a/packages/forms/src/a.ts b/packages/forms/src/a.ts\n+export const a = 1;\n";
    const brief = await reviews.brief(library, increment, diff);

    assert.deepEqual(brief.checks.map(({ id, graduated }) => ({ id, graduated })).sort((a, b) => a.id.localeCompare(b.id)), [
      { id: tautology, graduated: [{ part: "the same call on both sides of an equality", enforcedBy: "self-equal-assertion", trial: today(), arc }] },
      { id: skips, graduated: undefined },
    ].sort((a, b) => a.id.localeCompare(b.id)));
    assert.match(briefText(brief), new RegExp(`${tautology}  Tautological expected value\\n.*\\n    On trial beside Architecture checks' self-equal-assertion: the same call on both sides of an equality\\. Judge it with the rest of the check, and give each hit that falls under it "part": "the same call on both sides of an equality"\\.`));
    assert.doesNotMatch(briefText(brief), /Not yours to judge/);

    await strike(library, tautology, "the same call on both sides of an equality");
    const again = await reviews.brief(library, await another("Another"), diff);
    assert.deepEqual(again.checks.map(({ id }) => id).sort(), [tautology, skips].sort());
    assert.match(briefText(again), new RegExp(`${tautology}  Tautological expected value\\n.*\\n    Not yours to judge: Architecture checks' self-equal-assertion checks the same call on both sides of an equality\\.`));
    assert.doesNotMatch(briefText(again), /On trial/);
    assert.doesNotMatch(briefText(again), new RegExp(`${skips}  Silent skip\\n.*\\n    Not yours`));
  });
});

test("18.2 · a return may tag a hit with its check's part on trial, which the ledger keeps on the hit, and one naming a part not on trial is refused, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contract, tautology, skips } = await graduatedPlan(library);
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, "diff --git a/packages/forms/src/a.test.ts b/packages/forms/src/a.test.ts\n+assert.equal(f(x), f(x));\n");
    const answer = (part: string) => ({
      review: 1,
      checks: [{ check: tautology, tripped: true, hits: [{ file: "packages/forms/src/a.test.ts", line: 1, found: "f(x) on both sides", part }] }, { check: skips, tripped: false }],
      contracts: [{ contract, met: true, touched: false }],
    });

    await assert.rejects(reviews.take(library.name, increment, answer("a constant asserted equal to itself")), /names the part "a constant asserted equal to itself", which is no part of it on trial/);
    assert.deepEqual((await (await openLedger(storytree)).rows(library.name)).hits, []);

    await reviews.take(library.name, increment, answer("the same call on both sides of an equality"));
    assert.deepEqual((await (await openLedger(storytree)).rows(library.name)).hits.map(({ check, line, part, foundBy }) => ({ check, line, part, foundBy })), [
      { check: tautology, line: 1, part: "the same call on both sides of an equality", foundBy: "reviewer" },
    ]);
  });
});

test("18.2 · a check graduated whole stays in the review brief while on trial, and once struck is no longer in it, so the return need not answer it and no reviewer run of it is recorded, while what its check in Architecture checks finds is still recorded under it", async () => {
  await withLibrary(async (library, storytree) => {
    const { another, increment, contract, principle, tautology, skips } = await graduatedPlan(library);
    const whole = await library.writeKnowledge("check", { title: "Self-equal assertion", description: "An assertion that compares a value with itself.", question: "Does any assertion compare a value with itself?", enforces: [principle] });
    await graduate(library, whole.id, { part: "an assertion comparing a value with itself", enforcedBy: "self-equal-assertion", whole: true });
    assert.deepEqual((await checks(library)).find(({ id }) => id === whole.id)!.graduated, [{ part: "an assertion comparing a value with itself", enforcedBy: "self-equal-assertion", whole: true, trial: today() }]);
    assert.match(checksText(await checks(library)), /graduated whole to Architecture checks' self-equal-assertion: an assertion comparing a value with itself/);

    const reviews = await openReviews(storytree);
    await withCheckout({ "packages/forms/src/email.test.ts": "assert.equal(valid(x), valid(x));\n" }, async (checkout, diff) => {
      const onTrial = await reviews.brief(library, await another("Another"), diff);
      assert.deepEqual(onTrial.checks.map(({ id }) => id).sort(), [tautology, skips, whole.id].sort());
      await strike(library, whole.id, "an assertion comparing a value with itself");
      const brief = await reviews.brief(library, increment, diff);
      assert.deepEqual(brief.checks.map(({ id }) => id).sort(), [tautology, skips].sort());
      assert.doesNotMatch(briefText(brief), new RegExp(whole.id));

      const taken = await reviews.take(library.name, increment, {
        review: 1,
        checks: [{ check: tautology, tripped: false }, { check: skips, tripped: false }],
        contracts: [{ contract, met: true, touched: false }],
      }, await graduatedFindings(library, checkout));
      const { runs } = await (await openLedger(storytree)).rows(library.name);
      assert.deepEqual(runs.filter(({ check }) => check === whole.id).map(({ foundBy }) => foundBy), ["graduated"]);
      assert.deepEqual(taken.hits.filter(({ check }) => check === whole.id).map(({ line, foundBy }) => ({ line, foundBy })), [{ line: 1, foundBy: "graduated" }]);
    });
  });
});

test("18.3 · taking a review records what Architecture checks' graduated checks find on the change, under the check each graduated from and marked as theirs, and the reading counts them there; not run, nothing of theirs is recorded and the taking says so", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contract, tautology, skips } = await graduatedPlan(library);
    const reviews = await openReviews(storytree);
    const file = "packages/forms/src/email.test.ts";
    await withCheckout({ [file]: "import assert from \"node:assert/strict\";\n\nassert.equal(valid(x), valid(x));\n" }, async (checkout, diff) => {
      await reviews.brief(library, increment, diff);
      const taken = await reviews.take(library.name, increment, {
        review: 1,
        checks: [{ check: tautology, tripped: false }, { check: skips, tripped: false }],
        contracts: [{ contract, met: true, touched: false }],
      }, await graduatedFindings(library, checkout));

      const { runs, hits } = await (await openLedger(storytree)).rows(library.name);
      assert.deepEqual(runs.map(({ check, package: pkg, foundBy }) => ({ check, package: pkg, foundBy })).sort((a, b) => `${a.check}${a.foundBy}`.localeCompare(`${b.check}${b.foundBy}`)), [
        { check: tautology, package: "forms", foundBy: "graduated" },
        { check: tautology, package: "forms", foundBy: "reviewer" },
        { check: skips, package: "forms", foundBy: "reviewer" },
      ].sort((a, b) => `${a.check}${a.foundBy}`.localeCompare(`${b.check}${b.foundBy}`)));
      assert.deepEqual(hits.map(({ check, package: pkg, file: where, line, foundBy, found }) => ({ check, package: pkg, file: where, line, foundBy, found })), [
        { check: tautology, package: "forms", file, line: 3, foundBy: "graduated", found: "Architecture checks' self-equal-assertion: the same call on both sides of an equality" },
      ]);
      assert.deepEqual(taken.hits.map(({ id }) => id), [hits[0]!.id]);
      assert.deepEqual(taken.standing.map(({ id }) => id), [hits[0]!.id]);
      assert.deepEqual((await (await openLedger(storytree)).reading(library.name)).find(({ check }) => check === tautology),
        { check: tautology, package: "forms", reviews: 1, hits: 1, fixed: 0, rejected: 0, unanswered: 1, graduated: 1 });
    });

    const notACheckout = mkdtempSync(path.join(tmpdir(), "not-a-checkout-"));
    try {
      await reviews.brief(library, increment, "diff --git a/packages/forms/src/b.ts b/packages/forms/src/b.ts\n+export const b = 2;\n");
      const taken = await reviews.take(library.name, increment, {
        review: 2,
        checks: [{ check: tautology, tripped: false }, { check: skips, tripped: false }],
        contracts: [{ contract, met: true, touched: false }],
        rejections: [],
      }, await graduatedFindings(library, notACheckout));
      assert.equal(taken.hits.length, 0);
      assert.match(takenText(taken), /Architecture checks' graduated checks did not run, so nothing of theirs is recorded: origin\/main is not in this checkout/);
      const runs = (await (await openLedger(storytree)).rows(library.name)).runs.filter(({ review }) => review === taken.review);
      assert.deepEqual(runs.map(({ foundBy }) => foundBy), ["reviewer", "reviewer"]);
    } finally {
      await removeTemp(notACheckout);
    }
  });
});

test("18.3 · a hand-written wait the graduated check finds is recorded naming the @storytree/test-waits helper to use instead", async () => {
  await withLibrary(async (library) => {
    const { principle, arc } = await graduatedPlan(library);
    const waits = await library.writeKnowledge("check", { title: "Hand-written wait in a test", description: "A wait a test writes for itself.", question: "Does any test wait on its own?", enforces: [principle] });
    await graduate(library, waits.id, { part: "a bare sleep, poll loop or temp-folder removal", enforcedBy: "hand-written-wait", arc });
    const file = "packages/forms/src/email.test.ts";
    await withCheckout({ [file]: "await delay(50);\nfor (;;) await sleep(5);\nrmSync(dir, { recursive: true });\nconst dir = mkdtempSync(\"forms-\");\n" }, async (checkout) => {
      const found = await graduatedFindings(library, checkout);
      assert.deepEqual((found.ran ? found.checks : []).find(({ check }) => check === waits.id)?.hits.map(({ line, found: said }) => ({ line, said })), [
        { line: 1, said: "Architecture checks' hand-written-wait: a bare sleep, poll loop or temp-folder removal; use @storytree/test-waits' waitUntil or quietFor" },
        { line: 2, said: "Architecture checks' hand-written-wait: a bare sleep, poll loop or temp-folder removal; use @storytree/test-waits' waitUntil" },
        { line: 3, said: "Architecture checks' hand-written-wait: a bare sleep, poll loop or temp-folder removal; use @storytree/test-waits' removeTemp" },
      ]);
    });
  });
});

test("18.1 · the `quality graduate` verb graduates a check in part, or with --whole all of it, on trial, writing the part and the check that enforces it, and with --strike strikes the part named, answering with the checks reading of it", async () => {
  await withLibrary(async (library) => {
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const check = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] });
    const graduateVerb = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "graduate")!;
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test" } as never;

    const part = await graduateVerb.act({ check: check.id, part: "the same call on both sides of an equality", "enforced-by": "self-equal-assertion", whole: false, strike: false } as never, context, words);
    let [read] = await checks(library);
    assert.deepEqual(read!.graduated, [{ part: "the same call on both sides of an equality", enforcedBy: "self-equal-assertion", trial: today() }]);
    assert.equal(part.text, `Graduated part of ${check.id}, on trial beside the reviewer.\n${checksText([read!])}`);

    const whole = await graduateVerb.act({ check: check.id, part: "a constant asserted equal to itself", "enforced-by": "self-equal-assertion", whole: true, strike: false } as never, context, words);
    [read] = await checks(library);
    assert.deepEqual(read!.graduated!.at(-1), { part: "a constant asserted equal to itself", enforcedBy: "self-equal-assertion", whole: true, trial: today() });
    assert.equal(whole.text, `Graduated all of ${check.id}, on trial beside the reviewer.\n${checksText([read!])}`);

    await assert.rejects(graduateVerb.act({ check: check.id, part: "a constant asserted equal to itself", "enforced-by": "self-equal-assertion", whole: false, strike: true } as never, context, words), /a strike names only the check and its part on trial/);
    await assert.rejects(graduateVerb.act({ check: check.id, part: "a constant asserted equal to itself", whole: false, strike: false } as never, context, words), /name the graduated check in Architecture checks that enforces the part, with --enforced-by/);
    const struck = await graduateVerb.act({ check: check.id, part: "a constant asserted equal to itself", whole: false, strike: true } as never, context, words);
    [read] = await checks(library);
    assert.deepEqual(read!.graduated!.map(({ struck: day }) => day), [undefined, today()], "only the part named is struck");
    assert.equal(struck.text, `Struck "a constant asserted equal to itself" of ${check.id} off the review brief.\n${checksText([read!])}`);
    assert.match(struck.text, new RegExp(`a constant asserted equal to itself  \\(struck ${today()}\\)`));
  });
});

const PART = "the same call on both sides of an equality";
const FILE = "packages/forms/src/email.test.ts";
const DIFF = `diff --git a/${FILE} b/${FILE}\n+assert.equal(valid(x), valid(x));\n`;
const DAYS = 86_400_000;
const TRIP = "import assert from \"node:assert/strict\";\n\nassert.equal(valid(x), valid(x));\n";
const LEAKED = `${TRIP}${"\n".repeat(26)}const later = valid(y);\n`;

const ran = (check: string, lines: readonly number[]): GraduatedFindings => ({ ran: true, checks: [{ check, hits: lines.map((line) => ({ file: FILE, line, found: `Architecture checks' self-equal-assertion: ${PART}`, part: PART })) }] });

function tagged(review: number, plan: { contractOf: (change: string) => string; tautology: string; skips: string }, change: string, lines: readonly number[], rejections?: readonly { hit: number; accepted: boolean; why?: string }[]) {
  return {
    review,
    checks: [
      { check: plan.tautology, tripped: lines.length > 0, hits: lines.map((line) => ({ file: FILE, line, found: "valid(x) on both sides", part: PART })) },
      { check: plan.skips, tripped: false },
    ],
    contracts: [{ contract: plan.contractOf(change), met: true, touched: false }],
    ...(rejections === undefined ? {} : { rejections }),
  };
}

test("18.3 · the reading counts a part's trial by distinct place: agreed catches within two lines across changes, false alarms accepted, a review where the deterministic check did not run counting nothing, and proposes the owner's strike once the bar is met", async () => {
  const now = new Date();
  await withLibrary(async (library, storytree) => {
    const plan = await graduatedPlan(library, new Date(now.getTime() - 20 * DAYS));
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const changes = [plan.increment, await plan.another("Second"), await plan.another("Third")];
    for (const change of changes) {
      await reviews.brief(library, change, DIFF);
      const taken = await reviews.take(library.name, change, tagged(1, plan, change, [3]), ran(plan.tautology, change === plan.increment ? [5, 40] : [5]));
      if (change === plan.increment) {
        const alarm = taken.hits.find(({ line, foundBy }) => line === 40 && foundBy === "graduated")!;
        await ledger.answer(library.name, alarm.id, { answer: "rejected", reason: "not an assertion" });
        await reviews.brief(library, change, DIFF);
        await reviews.take(library.name, change, tagged(2, plan, change, [3], [{ hit: alarm.id, accepted: true, why: "the reason holds on the diff" }]), ran(plan.tautology, []));
      }
    }
    const fourth = await plan.another("Fourth");
    await reviews.brief(library, fourth, DIFF);
    await reviews.take(library.name, fourth, tagged(1, plan, fourth, [90]), { ran: false, reason: "no origin/main" });

    const [trial] = await trials(library, ledger, now);
    assert.deepEqual({ ...trial, started: undefined }, {
      check: plan.tautology, part: PART, enforcedBy: "self-equal-assertion", trial: new Date(now.getTime() - 20 * DAYS).toISOString().slice(0, 10),
      started: undefined, days: 20, agreed: 3, changes: 3, falseAlarms: 1, leaks: [], proposed: true, triage: false,
    });
    const text = trialsText([trial!]).join("\n");
    assert.match(text, /each place \(change, file, line\) counts once, by its last answer/);
    assert.match(text, /20 days since the trial last started: 3 agreed catches in 3 changes, 1 false alarm, 0 leaks/);
    assert.match(text, new RegExp(`Bar met: propose the owner's strike, \`storytree quality graduate ${plan.tautology} --strike --part "${PART}"\``));

    const [young] = await trials(library, ledger, new Date(now.getTime() - 10 * DAYS));
    assert.equal(young!.proposed, false);
    assert.match(trialsText([young!]).join("\n"), /Not yet at the bar: 4 more days\./);

    const ledgerVerb = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "ledger")!;
    const read = await ledgerVerb.act({} as never, { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never, { door: "command", say: (step) => `storytree ${step.command}` } as DoorWords);
    assert.match(read.text, /Graduated parts on trial beside the reviewer/);
    assert.match(read.text, /Bar met/);
    const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const tool = await tools.quality_ledger!({}, { library, storytree, project: library.name });
    assert.match(tool.text, /3 agreed catches in 3 changes, 1 false alarm, 0 leaks/);
    assert.deepEqual((tool.data!.trials as { agreed: number; proposed: boolean }[]).map(({ agreed, proposed }) => ({ agreed, proposed })), [{ agreed: 3, proposed: true }]);
  });
});

test("18.3 · a leak, a place the reviewer tags as the part on trial that the deterministic check run on that review missed, restarts the trial's counts at its take, and the same place in the change's next review is the same leak", async () => {
  await withLibrary(async (library, storytree) => {
    const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };

    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      await reviews.brief(library, plan.increment, diff);
      await tools.quality_take!({ increment: plan.increment, return: tagged(1, plan, plan.increment, [3]), worktree: checkout }, call);
      assert.equal((await trials(library, ledger))[0]!.agreed, 1);

      const second = await plan.another("Second");
      await reviews.brief(library, second, diff);
      await tools.quality_take!({ increment: second, return: tagged(1, plan, second, [3, 30]), worktree: checkout }, call);
      const [trial] = await trials(library, ledger);
      assert.deepEqual([trial!.agreed, trial!.changes, trial!.days, trial!.leaks.map(({ change, line }) => ({ change, line }))], [0, 0, 0, [{ change: second, line: 30 }]], "the counts restart at the leak");

      await reviews.brief(library, second, diff);
      await tools.quality_take!({ increment: second, return: tagged(2, plan, second, [30]), worktree: checkout }, call);
      assert.deepEqual((await trials(library, ledger))[0]!.leaks.map(({ change, line }) => ({ change, line })), [{ change: second, line: 30 }]);
    });
  });
});

const MISCITED = [
  "import assert from \"node:assert/strict\";",
  "",
  "assert.equal(valid(x), valid(x));",
  "const a = valid(y);",
  "const b = valid(z);",
  "const c = valid(w);",
  "",
  "test(\"checks\", () => {",
  "  assert.ok(a && b && c);",
  "});",
  "const d = valid(v);",
  "const e = valid(u);",
  "const f = valid(t);",
  "const g = valid(s);",
  "// the second assertion, below",
  "const h = valid(r);",
  "const i = valid(q);",
  "assert.equal(valid(p), valid(p));",
].join("\n");

const movedLine = (text: string) => text.split("\n").find((line) => /\bmoved?\b/i.test(line));

test("18.4 · taking a review through quality_take moves a reviewer's trial hit cited on a blank line, a closing `});` or a comment line, with no graduated hit within two lines, to the nearest graduated hit's line in the file, says it moved it from which line to which, and counts it an agreed catch: no leak, nothing queued", async () => {
  await withLibrary(async (library, storytree) => {
    const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };

    await withCheckout({ [FILE]: `${MISCITED}\n` }, async (checkout, diff) => {
      const cases = [{ title: "Brace", cited: 10, to: 3 }, { title: "Blank", cited: 7, to: 3 }, { title: "Comment", cited: 15, to: 18 }];
      for (const { title, cited, to } of cases) {
        const change = await plan.another(title);
        await reviews.brief(library, change, diff);
        const taken = await tools.quality_take!({ increment: change, return: tagged(1, plan, change, [cited]), worktree: checkout }, call);
        const { hits } = await ledger.rows(library.name);
        assert.deepEqual(hits.filter((hit) => hit.change === change && hit.foundBy === "reviewer").map(({ file, line, part }) => ({ file, line, part })), [{ file: FILE, line: to, part: PART }], `the hit cited at ${cited} is recorded at ${to}`);
        const moved = movedLine(taken.text);
        assert.ok(moved !== undefined, `the take says it moved the hit cited at ${cited}: ${taken.text}`);
        assert.match(moved, new RegExp(`\\b${cited}\\b.*\\b${to}\\b`), "it names the line it moved from, then the line it moved to");
        assert.doesNotMatch(taken.text, /Leak/);
      }

      const [trial] = await trials(library, ledger);
      assert.deepEqual([trial!.agreed, trial!.changes, trial!.leaks], [3, 3, []], "each moved place is an agreed catch, and none is a leak");
      assert.deepEqual(await plan.queued(), [], "nothing is queued");
    });
  });
});

test("18.4 · taking a review through quality_take keeps where cited a trial hit on a line holding code, on a blank line within two lines of a graduated hit, or in a file the graduated check did not hit, and says nothing moved; the code line and the other file's line are leaks", async () => {
  await withLibrary(async (library, storytree) => {
    const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };
    const OTHER = "packages/forms/src/other.test.ts";

    await withCheckout({ [FILE]: `${MISCITED}\n`, [OTHER]: "const z = 1;\n\nexport { z };\n" }, async (checkout, diff) => {
      await reviews.brief(library, plan.increment, diff);
      const hit = (file: string, line: number) => ({ file, line, found: "valid(x) on both sides", part: PART });
      const taken = await tools.quality_take!({ increment: plan.increment, return: {
        review: 1,
        checks: [{ check: plan.tautology, tripped: true, hits: [hit(FILE, 12), hit(FILE, 2), hit(OTHER, 2)] }, { check: plan.skips, tripped: false }],
        contracts: [{ contract: plan.contract, met: true, touched: false }],
      }, worktree: checkout }, call);

      const { hits } = await ledger.rows(library.name);
      assert.deepEqual(hits.filter(({ foundBy }) => foundBy === "reviewer").map(({ file, line }) => `${file}:${line}`).sort(), [`${FILE}:12`, `${FILE}:2`, `${OTHER}:2`].sort(), "each is recorded where cited");
      assert.equal(movedLine(taken.text), undefined, `the take says nothing moved: ${taken.text}`);
      const [trial] = await trials(library, ledger);
      assert.deepEqual(trial!.leaks.map(({ file, line }) => `${file}:${line}`).sort(), [`${FILE}:12`, `${OTHER}:2`].sort(), "the code line and the other file's line leak; the blank beside the graduated hit agrees");
    });
  });
});

test("18.4 · a trial hit cited on an indented line comment, a block comment's opening or middle line, a `#` note or an indented closing line is moved to the graduated hit's line, and one cited on code opening with `#` stays", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "graduated-comments-"));
  try {
    const lines = ["assert.equal(valid(x), valid(x));", "const a = 1;", "const b = 2;", "    // indented", "  /* a block opens", "   * and goes on", "# a note", "\t]);", "  #count = 0;"];
    writeFileSync(path.join(dir, "a.test.ts"), lines.join("\n"));
    const hit = (line: number) => ({ file: "a.test.ts", line, part: PART, found: "valid(x) on both sides" });
    const graduated = { ran: true, checks: [{ check: "check_a", hits: [{ file: "a.test.ts", line: 1, part: PART }] }] } as unknown as Parameters<typeof relocateMiscited>[1];

    const { review } = relocateMiscited({ checks: [{ check: "check_a", hits: [4, 5, 6, 7, 8, 9].map(hit) }] }, graduated, [dir]);

    assert.deepEqual(review.checks[0]!.hits!.map(({ line }) => line), [1, 1, 1, 1, 1, 9]);
  } finally {
    await removeTemp(dir);
  }
});

const QUOTED = "assert.equal(valid(p), valid(p));";
const TWICE = MISCITED.replace("assert.equal(valid(x), valid(x));", QUOTED);

test("18.10 · taking a review through quality_take moves a reviewer's trial hit cited on a line of code whose finding quotes in backticks code that a graduated hit's line holds, to the nearest such line when several hold it, says it moved it from which line to which, and counts it an agreed catch: no leak, nothing queued", async () => {
  await withLibrary(async (library, storytree) => {
    const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };

    await withCheckout({ [FILE]: `${TWICE}\n` }, async (checkout, diff) => {
      assert.equal(TWICE.split("\n")[2], QUOTED, "the quoted assertion is on line 3 and on line 18");
      const cases = [{ title: "Near", cited: 6, to: 3 }, { title: "Middle", cited: 12, to: 18 }, { title: "Far", cited: 14, to: 18 }];
      for (const { title, cited, to } of cases) {
        const change = await plan.another(title);
        await reviews.brief(library, change, diff);
        const answer = tagged(1, plan, change, [cited]);
        answer.checks[0]!.hits![0]!.found = `The test's own bare timer \`${QUOTED}\` waits on nothing`;
        const taken = await tools.quality_take!({ increment: change, return: answer, worktree: checkout }, call);
        const { hits } = await ledger.rows(library.name);
        assert.deepEqual(hits.filter((hit) => hit.change === change && hit.foundBy === "reviewer").map(({ file, line, part }) => ({ file, line, part })), [{ file: FILE, line: to, part: PART }], `the hit cited at ${cited} is recorded at ${to}`);
        const moved = movedLine(taken.text);
        assert.ok(moved !== undefined, `the take says it moved the hit cited at ${cited}: ${taken.text}`);
        assert.match(moved, new RegExp(`\\b${cited}\\b.*\\b${to}\\b`), "it names the line it moved from, then the line it moved to");
        assert.doesNotMatch(taken.text, /Leak/);
      }

      const [trial] = await trials(library, ledger);
      assert.deepEqual([trial!.agreed, trial!.changes, trial!.leaks], [3, 3, []], "each moved place is an agreed catch, and none is a leak");
      assert.deepEqual(await plan.queued(), [], "nothing is queued");
    });
  });
});

test("18.10 · taking a review through quality_take keeps where cited a trial hit on a line of code whose finding quotes no code, the code its own line holds, code in the file on no graduated hit's line, or code in no line of the file, says nothing moved, and each is a leak", async () => {
  await withLibrary(async (library, storytree) => {
    const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };

    await withCheckout({ [FILE]: `${MISCITED}\n` }, async (checkout, diff) => {
      await reviews.brief(library, plan.increment, diff);
      const hit = (line: number, found: string) => ({ file: FILE, line, found, part: PART });
      const taken = await tools.quality_take!({ increment: plan.increment, return: {
        review: 1,
        checks: [{ check: plan.tautology, tripped: true, hits: [
          hit(11, "valid(v) is computed twice, with no code quoted"),
          hit(12, "The line `const e = valid(u);` repeats a call"),
          hit(13, "The assertion `assert.ok(a && b && c);` is vague"),
          hit(14, "The timer `await sleep(2_800);` waits on the clock"),
        ] }, { check: plan.skips, tripped: false }],
        contracts: [{ contract: plan.contract, met: true, touched: false }],
      }, worktree: checkout }, call);

      const { hits } = await ledger.rows(library.name);
      assert.deepEqual(hits.filter(({ foundBy }) => foundBy === "reviewer").map(({ line }) => line).sort((a, b) => a - b), [11, 12, 13, 14], "each is recorded where cited");
      assert.equal(movedLine(taken.text), undefined, `the take says nothing moved: ${taken.text}`);
      const [trial] = await trials(library, ledger);
      assert.deepEqual(trial!.leaks.map(({ line }) => line).sort((a, b) => a - b), [11, 12, 13, 14], "each leaks");
    });
  });
});

const numbered = (length: number, held: Readonly<Record<number, string>> = {}) => Array.from({ length }, (_, index) => held[index + 1] ?? `const v${index + 1} = ${index + 1};`).join("\n");

const validEmailAt = (value: string) => `assert.equal(validEmail("${value}"), validEmail("${value}"));`;

const HEAD = { 1: "import assert from \"node:assert/strict\";", 2: "import { validEmail } from \"../email.js\";" };

async function takeRig(library: Library, storytree: Parameters<typeof openReviews>[0], checkout: string, diff: string) {
  const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
  const reviews = await openReviews(storytree);
  const ledger = await openLedger(storytree);
  const tools: Record<string, Tool> = {};
  qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
  const call = { library, storytree, project: library.name };
  const take = async (title: string, cited: readonly (readonly [number, string])[]) => {
    const change = await plan.another(title);
    await reviews.brief(library, change, diff);
    const answer = tagged(1, plan, change, cited.map(([line]) => line));
    cited.forEach(([, found], index) => { answer.checks[0]!.hits![index]!.found = found; });
    const taken = await tools.quality_take!({ increment: change, return: answer, worktree: checkout }, call);
    const recorded = (await ledger.rows(library.name)).hits.filter((hit) => hit.change === change && hit.foundBy === "reviewer").map(({ line }) => line).sort((a, b) => a - b);
    return { change, taken, recorded };
  };
  return { ledger, take, queued: plan.queued };
}

test("18.12 · taking a review through quality_take moves a reviewer's trial hit cited on an import line, on a line of unrelated code or past the file's end to the nearest graduated hit whose line holds the code the finding names, says it moved it from which line to which, and counts it an agreed catch: no leak, nothing queued", async () => {
  await withLibrary(async (library, storytree) => {
    const text = numbered(17, { ...HEAD, 8: validEmailAt(""), 16: validEmailAt("a") });
    await withCheckout({ [FILE]: `${text}\n` }, async (checkout, diff) => {
      const { ledger, take, queued } = await takeRig(library, storytree, checkout, diff);
      const cases = [
        { title: "Import", cited: 2, to: 8, found: "validEmail is compared with itself" },
        { title: "Unrelated", cited: 13, to: 16, found: "validEmail(\"a\") on both sides" },
        { title: "Past", cited: 128, to: 16, found: "validEmail(\"a\") on both sides" },
        { title: "Quoted past", cited: 440, to: 16, found: "`validEmail(\"a\")` is on both sides" },
      ];
      for (const { title, cited, to, found } of cases) {
        const { taken, recorded } = await take(title, [[cited, found]]);
        assert.deepEqual(recorded, [to], `the hit cited at ${cited} is recorded at ${to}`);
        const moved = movedLine(taken.text);
        assert.ok(moved !== undefined, `the take says it moved the hit cited at ${cited}: ${taken.text}`);
        assert.match(moved, new RegExp(`\\b${cited}\\b.*\\b${to}\\b`), "it names the line it moved from, then the line it moved to");
        assert.doesNotMatch(taken.text, /Leak/);
      }

      const [trial] = await trials(library, ledger);
      assert.deepEqual([trial!.agreed, trial!.changes, trial!.leaks], [4, 4, []], "each moved place is an agreed catch, and none is a leak");
      assert.deepEqual(await queued(), [], "nothing is queued");
    });
  });
});

test("18.12 · taking a review through quality_take keeps where cited, as a leak, a trial hit whose cited line holds the code its finding names, one whose graduated hit the reviewer also cited, one whose finding names no code, and the second of two miscites for one graduated hit, whose first moves to it", async () => {
  await withLibrary(async (library, storytree) => {
    const text = numbered(17, { ...HEAD, 4: validEmailAt(""), 15: "assert.ok(!validEmail(\"x\"));" });
    await withCheckout({ [FILE]: `${text}\n` }, async (checkout, diff) => {
      const { ledger, take } = await takeRig(library, storytree, checkout, diff);
      const named = "validEmail(\"x\") is compared with itself";
      const cases = [
        { title: "Second miss", cited: [[15, named]] as const, to: [15], leaks: [15], moved: false },
        { title: "Also cited", cited: [[4, named], [8, named]] as const, to: [4, 8], leaks: [8], moved: false },
        { title: "No name", cited: [[8, "a bare sleep, after the test, compares a value with itself"]] as const, to: [8], leaks: [8], moved: false },
        { title: "Two miscites", cited: [[8, named], [12, named]] as const, to: [4, 12], leaks: [12], moved: true },
      ];
      const read: { title: string; recorded: number[]; moved: boolean }[] = [];
      const leaks: string[] = [];
      for (const one of cases) {
        const { change, taken, recorded } = await take(one.title, one.cited);
        read.push({ title: one.title, recorded, moved: movedLine(taken.text) !== undefined });
        leaks.push(...one.leaks.map((line) => `${change}:${line}`));
      }

      assert.deepEqual(read, cases.map(({ title, to, moved }) => ({ title, recorded: to, moved })));
      const [trial] = await trials(library, ledger);
      assert.deepEqual(trial!.leaks.map(({ change, line }) => `${change}:${line}`).sort(), leaks.sort(), "each hit left where cited leaks");
    });
  });
});

type Cited = { readonly line: number; readonly found?: string; readonly part?: string; readonly file?: string };

type Row = { readonly why: string; readonly graduated: readonly number[]; readonly cited: readonly Cited[]; readonly to: readonly number[] };

async function assertRelocated(text: string, found: string, rows: readonly Row[]): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), "graduated-miscited-"));
  try {
    writeFileSync(path.join(dir, "a.test.ts"), text);
    const read = rows.map(({ why, graduated, cited }) => {
      const hits = graduated.map((line) => ({ file: "a.test.ts", line, part: PART }));
      const { review } = relocateMiscited(
        { checks: [{ check: "check_a", hits: cited.map((one) => ({ file: "a.test.ts", part: PART, found, ...one })) }] },
        { ran: true, checks: [{ check: "check_a", hits }] } as unknown as Parameters<typeof relocateMiscited>[1],
        [dir],
      );
      return { why, lines: review.checks[0]!.hits!.map(({ line }) => line) };
    });
    assert.deepEqual(read, rows.map(({ why, to }) => ({ why, lines: to })));
  } finally {
    await removeTemp(dir);
  }
}

test("18.12 · a finding names code only as an identifier written as a call or in camelCase, held whole by the graduated hit's line, never a plain word, and one quoting code on a line of code is not moved by this rule", async () => {
  const text = numbered(20, { 1: "await sleep(2_000);", 9: "rmSync(dir, { recursive: true });", 17: "await oversleep(1);" });
  const call = "sleep(11_000) is a bare wait";
  const plain = "a bare sleep, after the test";
  await assertRelocated(text, call, [
    { why: "a call, no backticks", graduated: [1], cited: [{ line: 5 }], to: [1] },
    { why: "camelCase, no parentheses", graduated: [9], cited: [{ line: 5, found: "the folder goes by a hand-written rmSync" }], to: [9] },
    { why: "a backticked call, past the end", graduated: [1], cited: [{ line: 400, found: "`sleep(11_000)` is a bare wait" }], to: [1] },
    { why: "a backticked camelCase name, past the end", graduated: [9], cited: [{ line: 400, found: "a hand-written `rmSync`" }], to: [9] },
    { why: "plain words, past the end", graduated: [1], cited: [{ line: 400, found: plain }], to: [400] },
    { why: "plain words, on a line of code", graduated: [1], cited: [{ line: 5, found: plain }], to: [5] },
    { why: "a word before a spaced parenthesis is no call", graduated: [1], cited: [{ line: 5, found: "the test does a bare sleep (no helper)" }], to: [5] },
    { why: "the graduated line does not hold the call named", graduated: [1], cited: [{ line: 5, found: "poll(50) loops by hand" }], to: [5] },
    { why: "the graduated line holds the name only inside a longer one", graduated: [17], cited: [{ line: 5 }], to: [5] },
    { why: "the cited line holds the name only inside a longer one", graduated: [1], cited: [{ line: 17 }], to: [1] },
    { why: "a finding quoting code, on a line of code", graduated: [1], cited: [{ line: 5, found: "`delay(9)` and sleep(11_000) wait bare" }], to: [5] },
    { why: "the nearest graduated line does not hold the name", graduated: [1, 9], cited: [{ line: 12 }], to: [1] },
  ]);
});

test("18.12 · a trial hit stays as cited when a line within two of it, past the file's end too, holds the code its finding names, an import line not counting, and moves when the nearest such line is three away", async () => {
  const text = numbered(30, { 2: "import { removeTemp } from \"@storytree/test-waits\";", 7: "await removeTemp(dir);", 17: "await removeTemp(other);", 30: "await removeTemp(last);" });
  const row = (why: string, line: number, to: number): Row => ({ why, graduated: [7], cited: [{ line }], to: [to] });
  await assertRelocated(text, "removeTemp(dir) is written by hand", [
    row("cited on an import line holding the name", 2, 7),
    row("an import line two above holds the name", 4, 7),
    row("the name two lines below", 15, 15),
    row("the name two lines above", 19, 19),
    row("the name three lines below", 14, 7),
    row("the name three lines above", 20, 7),
    row("one past the end, the last line holding the name", 31, 31),
    row("two past the end", 32, 32),
    row("three past the end", 33, 7),
  ]);
});

test("18.12 · a citation on the opening line, a name line or the closing line of a multi-line import holding the named code moves to the graduated hit, and code holding it after a bare, single-line or multi-line import still keeps the hit as cited", async () => {
  const text = numbered(50, {
    1: "import \"./setup.js\";",
    2: "rmSync(first);",
    8: "import { readFileSync } from \"node:fs\";",
    9: "rmSync(second);",
    15: "import {",
    16: "  mkdtempSync,",
    17: "  rmSync,",
    18: "  writeFileSync,",
    19: "} from \"node:fs\";",
    26: "import {",
    27: "  readdirSync,",
    28: "} from \"node:fs\";",
    29: "rmSync(third);",
    50: "rmSync(dir, { recursive: true });",
  });
  const row = (why: string, line: number, to: number): Row => ({ why, graduated: [50], cited: [{ line }], to: [to] });
  await assertRelocated(text, "rmSync(dir) is written by hand", [
    row("cited on a multi-line import's opening line", 15, 50),
    row("cited on a multi-line import's name line", 17, 50),
    row("cited on a multi-line import's closing line", 19, 50),
    row("the name in code after a bare import", 4, 4),
    row("the name in code after a single-line import", 11, 11),
    row("the name in code right after a multi-line import's end", 27, 27),
  ]);
});

test("18.12 · a graduated hit already matched to a reviewer's hit of the part and file, within two lines as cited or as moved by 18.4, 18.10 or this rule, takes no other: each miscite takes the nearest unmatched one, one hit to each", async () => {
  const text = numbered(40, { 10: "await sleep(5_000);", 12: "await sleep(6_000);", 20: "await sleep(7_000);", 25: "" });
  const nameless = "compares a value with itself";
  await assertRelocated(text, "sleep(1) is a bare wait", [
    { why: "the nearest graduated hit, below", graduated: [10, 20], cited: [{ line: 16 }], to: [20] },
    { why: "the nearest graduated hit, above", graduated: [10, 20], cited: [{ line: 7 }], to: [10] },
    { why: "the reviewer also cited it", graduated: [10], cited: [{ line: 10 }, { line: 30 }], to: [10, 30] },
    { why: "cited two lines above it, listed after", graduated: [10], cited: [{ line: 30 }, { line: 8 }], to: [30, 8] },
    { why: "cited two lines below it", graduated: [10], cited: [{ line: 12 }, { line: 30 }], to: [12, 30] },
    { why: "a hit three lines from it leaves it unmatched", graduated: [10], cited: [{ line: 13, found: nameless }, { line: 30 }], to: [13, 10] },
    { why: "matched by an 18.4 move from a blank line", graduated: [10], cited: [{ line: 30 }, { line: 25 }], to: [30, 10] },
    { why: "matched by an 18.10 move", graduated: [10], cited: [{ line: 30 }, { line: 28, found: "`await sleep(5_000);` is bare" }], to: [30, 10] },
    { why: "two miscites, one graduated hit", graduated: [10], cited: [{ line: 30 }, { line: 35 }], to: [10, 35] },
    { why: "two miscites, two graduated hits", graduated: [10, 20], cited: [{ line: 30 }, { line: 35 }], to: [20, 10] },
    { why: "the nearest is cited, so the next is taken", graduated: [10, 20], cited: [{ line: 20 }, { line: 30 }], to: [20, 10] },
    { why: "within two lines of where one moved", graduated: [10, 12], cited: [{ line: 30 }, { line: 35 }], to: [12, 35] },
    { why: "another part's hit leaves it unmatched", graduated: [10], cited: [{ line: 10, part: "a bare sleep" }, { line: 30 }], to: [10, 10] },
    { why: "another file's hit leaves it unmatched", graduated: [10], cited: [{ line: 10, file: "b.test.ts" }, { line: 30 }], to: [10, 10] },
  ]);
});

test("18.12 · in a file ending with a newline, a citation of the line after the last is past the file's end, not a blank line: it stays where the finding names no code, the graduated hit is already cited or the last line holds the name, and moves where it names the graduated line's code, while a blank last line is still 18.4's", async () => {
  const graduated = { 10: "await sleep(5_000);" };
  const nameless = "compares a value with itself";
  const named = "sleep(1) is a bare wait";
  await assertRelocated(`${numbered(20, graduated)}\n`, named, [
    { why: "naming no code", graduated: [10], cited: [{ line: 21, found: nameless }], to: [21] },
    { why: "naming the graduated line's code", graduated: [10], cited: [{ line: 21 }], to: [10] },
    { why: "the graduated hit already cited", graduated: [10], cited: [{ line: 10 }, { line: 21 }], to: [10, 21] },
  ]);
  await assertRelocated(`${numbered(20, { ...graduated, 20: "await sleep(6_000);" })}\n`, named, [
    { why: "the last line holding the name", graduated: [10], cited: [{ line: 21 }], to: [21] },
  ]);
  await assertRelocated(`${numbered(20, { ...graduated, 20: "" })}\n`, nameless, [
    { why: "a blank last line, naming no code", graduated: [10], cited: [{ line: 20 }], to: [10] },
  ]);
});

test("18.3 · a place counts by its last answer, and more false alarms than agreed catches is named as a reason to triage the check, never to narrow or widen it", () => {
  const at = "2026-03-10T12:00:00.000Z";
  const runs: RunRow[] = ["c1#1", "c2#1"].map((review) => ({ project: "p", review, check: "check_t", package: "forms", at, foundBy: "graduated" }));
  const hit = (id: number, review: string, line: number, foundBy: "reviewer" | "graduated", answer: HitRow["answer"] = "unanswered", accepted = false): HitRow => ({
    id, project: "p", review, change: review.split("#")[0]!, check: "check_t", package: "forms", file: FILE, line, at, answer, accepted, foundBy, part: PART,
  });
  const part = { part: PART, enforcedBy: "self-equal-assertion", trial: "2026-03-01" };
  const hits = [hit(6, "c2#1", 9, "graduated", "fixed"), hit(5, "c2#1", 9, "graduated", "rejected"), hit(4, "c1#1", 7, "graduated", "rejected", true), hit(3, "c1#1", 7, "graduated", "fixed"), hit(2, "c1#1", 1, "reviewer"), hit(1, "c1#1", 2, "graduated")];

  const trial = countTrial("check_t", part, { runs, hits }, new Date("2026-03-11T00:00:00Z"));
  assert.deepEqual([trial.agreed, trial.changes, trial.falseAlarms, trial.days, trial.triage, trial.proposed], [1, 1, 1, 10, false, false]);

  const alarms = countTrial("check_t", part, { runs, hits: [...hits, hit(7, "c2#1", 9, "graduated", "rejected", true)] }, new Date("2026-03-11T00:00:00Z"));
  assert.deepEqual([alarms.agreed, alarms.falseAlarms, alarms.triage], [1, 2, true]);
  const reason = "    More false alarms than agreed catches: a reason to triage the check (ADR-1677 D1).";
  assert.deepEqual(trialsText([alarms]).filter((line) => line.includes("More false alarms")), [reason]);
  assert.doesNotMatch(trialsText([alarms]).join("\n"), /narrow|widen/i);
  assert.deepEqual(trialsText([trial]).filter((line) => line.includes("More false alarms")), [], "as many agreed as false is no reason");
});

const sliced = {
  at: "2026-03-10T12:00:00.000Z",
  part: { part: PART, enforcedBy: "self-equal-assertion", trial: "2026-03-01" },
  runs: (reviews: readonly string[]): RunRow[] => reviews.map((review) => ({ project: "p", review, check: "check_t", package: "forms", at: sliced.at, foundBy: "graduated" })),
  hit: (id: number, review: string, line: number, foundBy: "reviewer" | "graduated"): HitRow => ({
    id, project: "p", review, change: review.split("#")[0]!, check: "check_t", package: "forms", file: FILE, line, at: sliced.at, answer: "unanswered", accepted: false, foundBy, part: PART,
  }),
};

test("18.9 · a reviewer's hit on one slice's review of an increment two lines from the graduated hit of the same part on the other slice's review is an agreed catch, not a leak", () => {
  const runs = sliced.runs(["increment_x/code#1", "increment_x/test#1"]);
  const hits = [sliced.hit(1, "increment_x/code#1", 10, "graduated"), sliced.hit(2, "increment_x/test#1", 12, "reviewer")];

  const trial = countTrial("check_t", sliced.part, { runs, hits }, new Date("2026-03-11T00:00:00Z"));
  assert.deepEqual([trial.agreed, trial.leaks.length], [1, 0]);

  const far = countTrial("check_t", sliced.part, { runs, hits: [hits[0]!, sliced.hit(2, "increment_x/test#1", 13, "reviewer")] }, new Date("2026-03-11T00:00:00Z"));
  assert.deepEqual([far.agreed, far.leaks.map(({ line }) => line)], [0, [13]]);

  const other = countTrial("check_t", sliced.part, { runs: sliced.runs(["increment_x/code#1", "increment_y/test#1"]), hits: [hits[0]!, sliced.hit(2, "increment_y/test#1", 12, "reviewer")] }, new Date("2026-03-11T00:00:00Z"));
  assert.deepEqual([other.agreed, other.leaks.length], [0, 1]);
});

test("18.9 · agreed catches on both slices of one increment count as one change toward the strike bar, so three agreed catches over two increments do not propose the strike", () => {
  const runs = sliced.runs(["increment_x/code#1", "increment_x/test#1", "increment_y/code#1"]);
  const hits = [
    sliced.hit(1, "increment_x/code#1", 10, "graduated"), sliced.hit(2, "increment_x/code#1", 10, "reviewer"),
    sliced.hit(3, "increment_x/test#1", 20, "graduated"), sliced.hit(4, "increment_x/test#1", 20, "reviewer"),
    sliced.hit(5, "increment_y/code#1", 30, "graduated"), sliced.hit(6, "increment_y/code#1", 30, "reviewer"),
  ];

  const trial = countTrial("check_t", sliced.part, { runs, hits }, new Date("2026-03-20T00:00:00Z"));
  assert.deepEqual([trial.agreed, trial.changes, trial.leaks.length, trial.proposed], [3, 2, 0, false]);
});

test("18.3 · a leak past a part that names no arc, once its hit is answered fixed, adds the place to the check's examples, parks nothing, and says how to name one", async () => {
  await withLibrary(async (library, storytree) => {
    const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
    const bare = await library.writeKnowledge("check", { title: "Self-equal assertion", description: "An assertion comparing a value with itself.", question: "Does any assertion compare a value with itself?", enforces: [plan.principle] });
    await graduate(library, bare.id, { part: PART, enforcedBy: "self-equal-assertion" }, new Date(Date.now() - 20 * DAYS));
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const brief = await reviews.brief(library, plan.increment, DIFF);
    const taken = await reviews.take(library.name, plan.increment, {
      review: 1,
      checks: brief.checks.map(({ id }) => (id === bare.id ? { check: id, tripped: true, hits: [{ file: FILE, line: 12, found: "valid(x) on both sides", part: PART }] } : { check: id, tripped: false })),
      contracts: [{ contract: plan.contract, met: true, touched: false }],
    }, { ran: true, checks: [{ check: bare.id, hits: [] }] });
    const before = (await workRecords(library).listIncrements()).length;
    const hit = taken.hits.find(({ foundBy, line }) => foundBy === "reviewer" && line === 12)!;
    await ledger.answer(library.name, hit.id, { answer: "fixed" });

    const lines = await restartOnLeaks(library, ledger, [hit.id]);
    assert.deepEqual(lines, [`  Leak: ${bare.id}'s part on trial "${PART}" missed ${FILE}:12; its trial restarts, the place is in the check's examples, and no arc is named on the part, so no increment is parked: name one with \`storytree quality graduate --arc\`.`]);
    assert.equal((await workRecords(library).listIncrements()).length, before);
    assert.match(((await library.get(bare.id))!.fields as { examples?: string }).examples!, new RegExp(`${plan.increment} ${FILE}:12: valid\\(x\\) on both sides`));
  });
});

type Tool = (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>;

const TRIAGE_TITLE = "The check self-equal-assertion on trial missed a place: what is the root cause, and is the check worth keeping?";

const NONE_NEEDED = /\bplan has no capability\b[^.]*"22 · Graduated checks"/i;

const partLine = (check: string, part = PART) => `Part on trial: self-equal-assertion, part of ${check}: "${part}"`;

const placesOf = (increment: { readonly fields: { readonly body: string } }) => increment.fields.body.split("\n").filter((line) => line.startsWith("- "));

const triagesOf = async (library: Library, line: string) => (await workRecords(library).listIncrements()).filter(({ fields }) => fields.body.split("\n").includes(line));

const placeLine = (change: string, line: number, found = "valid(x) on both sides", review = 1) => `- ${change} ${FILE}:${line}, review ${change}#${review}: ${found}`;

const missed = (check: string, line: number, part = PART) => `  Leak: ${check}'s part on trial "${part}" missed ${FILE}:${line}; its trial restarts, the place is in the check's examples, and`;

const queuedLine = (check: string, triage: string, arc: string, line = 30, part = PART) => `${missed(check, line, part)} ${triage}, its open triage, is queued on ${arc}.`;

const joinedLine = (check: string, triage: string, line = 30) => `${missed(check, line)} the place joins ${triage}, its open triage.`;

const refusedLine = (check: string, refusal: string) => `${missed(check, 30)} the restart's queueing was refused (${refusal}), so the answer stands, the place is in the check's examples and it is on no triage.`;

async function leakRig(library: Library, storytree: Parameters<typeof openReviews>[0], checkout: string, diff: string) {
  const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
  const reviews = await openReviews(storytree);
  const tools: Record<string, Tool> = {};
  qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
  const call = { library, storytree, project: library.name };
  const take = async (change: string, review: number, lines: readonly number[], rejections?: readonly { hit: number; accepted: boolean; why?: string }[], reworded: Readonly<Record<number, string>> = {}) => {
    await reviews.brief(library, change, diff);
    const answer = tagged(review, plan, change, lines, rejections);
    for (const hit of answer.checks[0]!.hits!) hit.found = reworded[hit.line] ?? hit.found;
    const taken = await tools.quality_take!({ increment: change, return: answer, worktree: checkout }, call);
    const hits = (taken.data!.taken as { hits: { id: number; line: number; foundBy: string }[] }).hits.filter(({ foundBy }) => foundBy === "reviewer");
    return { taken, at: (line: number) => hits.find((hit) => hit.line === line)!.id };
  };
  const examplesAt = async (change: string) => ((((await library.get(plan.tautology))!.fields as { examples?: string }).examples ?? "").split("\n"))
    .filter((line) => line === `Leaked past Architecture checks' self-equal-assertion on trial (${PART}): ${change} ${FILE}:30: valid(x) on both sides`).length;
  const triages = () => triagesOf(library, partLine(plan.tautology));
  const placed = async (change: string) => (await triages()).flatMap(placesOf).filter((line) => line.startsWith(`- ${change} ${FILE}:30, `)).length;
  return { plan, tools, call, take, examplesAt, triages, placed };
}

test("18.6 · a reviewer's hit that leaks, taken through quality_take, writes no example and queues no triage while it is unanswered; answered fixed through quality_answer, its place is written into the check's examples and put on one open triage naming no capability, queued on the part's arc, the answer saying so in a Leak line, while answering the agreed hit beside it fixed writes nothing and says no more; the same place tagged again and answered fixed writes, queues and says nothing more, the triage open or closed", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, examplesAt, triages, placed } = await leakRig(library, storytree, checkout, diff);
      const change = plan.increment;
      const recorded = async () => [await examplesAt(change), await placed(change), await plan.queued()];

      const first = await take(change, 1, [3, 30]);
      assert.deepEqual(await recorded(), [0, 0, []], "a take of the unanswered hit records neither");
      assert.doesNotMatch(first.taken.text, /Leak/);

      const agreed = await tools.quality_answer!({ hit: first.at(3), answer: "fixed" }, call);
      assert.deepEqual(await recorded(), [0, 0, []], "the agreed hit, settled, is no leak");
      assert.equal(agreed.text, `Answered hit ${first.at(3)}: fixed.`);

      const settled = await tools.quality_answer!({ hit: first.at(30), answer: "fixed" }, call);
      assert.deepEqual(await recorded(), [1, 1, [TRIAGE_TITLE]], `answered fixed, the leak is written and queued: ${settled.text}`);
      const [triage] = await triages();
      assert.deepEqual(placesOf(triage!), [placeLine(change, 30)]);
      assert.equal(triage!.fields.arc, plan.arc);
      assert.deepEqual(triage!.fields.capabilities ?? [], [], "the triage is queued naming no capability");
      assert.match(triage!.fields.noneNeeded ?? "", NONE_NEEDED, "and carries a none-needed reason saying the plan has no 22 · Graduated checks (contract 18.11)");
      assert.equal(settled.text, `Answered hit ${first.at(30)}: fixed.\n${queuedLine(plan.tautology, triage!.id, plan.arc)}`);

      const again = await take(change, 2, [30]);
      assert.notEqual(again.at(30), first.at(30));
      const repeat = await tools.quality_answer!({ hit: again.at(30), answer: "fixed" }, call);
      assert.deepEqual(await recorded(), [1, 1, [TRIAGE_TITLE]], "a place already in the check's examples is not written or put on a triage again");
      assert.equal(repeat.text, `Answered hit ${again.at(30)}: fixed.`);

      await workRecords(library).closeIncrement(triage!.id, { disposition: "withdrawn", note: "closed for the test" });
      const later = await take(change, 3, [3, 30], undefined, { 3: "valid(x) is still on both sides" });
      const afterClose = await tools.quality_answer!({ hit: later.at(30), answer: "fixed" }, call);
      assert.deepEqual(await recorded(), [1, 1, [TRIAGE_TITLE]], "nor on a new one once the triage is closed");
      assert.equal(afterClose.text, `Answered hit ${later.at(30)}: fixed.`);
    });
  });
});

test("18.6 · a reviewer's hit that leaks, rejected through quality_answer, writes and queues nothing at its rejection, nor when the next review's return taken through quality_take accepts the rejection", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, examplesAt, placed } = await leakRig(library, storytree, checkout, diff);
      const change = plan.increment;
      const recorded = async () => [await examplesAt(change), await placed(change), await plan.queued()];

      const hit = (await take(change, 1, [30])).at(30);
      await tools.quality_answer!({ hit, answer: "rejected", reason: "valid is impure, so the two calls differ" }, call);
      assert.deepEqual(await recorded(), [0, 0, []], "a rejection alone records neither");

      await take(change, 2, [], [{ hit, accepted: true, why: "the reason holds on the diff" }]);
      assert.deepEqual(await recorded(), [0, 0, []], "a rejection the review accepts records neither");
    });
  });
});

test("18.6 · a reviewer's hit that leaks, rejected through quality_answer, is written into the check's examples and put on a triage when the next review's return taken through quality_take does not accept the rejection, the take saying so in a Leak line; judged and not accepted again in a third review, then answered fixed, nothing more is written, queued or said", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, examplesAt, triages, placed } = await leakRig(library, storytree, checkout, diff);
      const change = plan.increment;
      const recorded = async () => [await examplesAt(change), await placed(change), await plan.queued()];

      const hit = (await take(change, 1, [30])).at(30);
      await tools.quality_answer!({ hit, answer: "rejected", reason: "valid is impure, so the two calls differ" }, call);
      assert.deepEqual(await recorded(), [0, 0, []]);

      const judged = await take(change, 2, [], [{ hit, accepted: false }]);
      assert.deepEqual(await recorded(), [1, 1, [TRIAGE_TITLE]], `a rejection the review does not accept settles the leak: ${judged.taken.text}`);
      const [triage] = await triages();
      assert.deepEqual(placesOf(triage!), [placeLine(change, 30)]);
      assert.ok(judged.taken.text.split("\n").includes(queuedLine(plan.tautology, triage!.id, plan.arc)), `the take says the leak is recorded: ${judged.taken.text}`);

      const again = await take(change, 3, [], [{ hit, accepted: false }]);
      assert.deepEqual(await recorded(), [1, 1, [TRIAGE_TITLE]], "judged again, the place is already in the examples");
      assert.doesNotMatch(again.taken.text, /Leak/);

      const fixed = await tools.quality_answer!({ hit, answer: "fixed" }, call);
      assert.deepEqual(await recorded(), [1, 1, [TRIAGE_TITLE]], "answered fixed after, the place is already in the examples");
      assert.equal(fixed.text, `Answered hit ${hit}: fixed.`);
    });
  });
});

test("18.6 · at the command line, `quality take` of a leaking reviewer hit writes, queues and says nothing while it is unanswered, and `quality answer <hit> fixed` writes its place and queues the triage, saying so in the Leak line quality_answer gives; answered fixed again it writes, queues and says nothing more; on another change, `quality answer <hit> rejected` writes nothing, then a `quality take` whose return does not accept the rejection writes its place and adds it to that triage, saying so", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, examplesAt, triages, placed } = await leakRig(library, storytree, checkout, diff);
      const reviews = await openReviews(storytree);
      const ledger = await openLedger(storytree);
      const verbOf = (name: string) => QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === name)!;
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: checkout, library, project: library.name, session: "person:test", server: storytree } as never;
      const takeByVerb = async (change: string, review: number, lines: readonly number[], rejections?: readonly { hit: number; accepted: boolean; why?: string }[]) => {
        await reviews.brief(library, change, diff);
        const { text } = await verbOf("take").act({ increment: change, return: JSON.stringify(tagged(review, plan, change, lines, rejections)), checkout } as never, context, words);
        return { text, id: (await ledger.rows(library.name)).hits.find((hit) => hit.change === change && hit.foundBy === "reviewer" && hit.line === 30 && hit.review === `${change}#${review}`)?.id };
      };
      const answerByVerb = async (inputs: Record<string, string>) => (await verbOf("answer").act(inputs as never, context, words)).text;
      const recorded = async (change: string) => [await examplesAt(change), await placed(change), await plan.queued()];

      const fixed = plan.increment;
      const taken = await takeByVerb(fixed, 1, [30]);
      const hit = taken.id!;
      assert.deepEqual(await recorded(fixed), [0, 0, []], "`quality take` of the unanswered hit records neither");
      assert.doesNotMatch(taken.text, /Leak/);
      const settled = await answerByVerb({ hit: String(hit), how: "fixed" });
      assert.deepEqual(await recorded(fixed), [1, 1, [TRIAGE_TITLE]], `\`quality answer <hit> fixed\` settles the leak: ${settled}`);
      const first = (await triages())[0]!.id;
      assert.equal(settled, `Answered hit ${hit}: fixed.\n${queuedLine(plan.tautology, first, plan.arc)}`);
      assert.equal(await answerByVerb({ hit: String(hit), how: "fixed" }), `Answered hit ${hit}: fixed.`);
      assert.deepEqual(await recorded(fixed), [1, 1, [TRIAGE_TITLE]], "answered fixed again, the place is already in the examples");

      const rejected = await plan.another("Rejected");
      const other = (await takeByVerb(rejected, 1, [30])).id!;
      assert.equal(await answerByVerb({ hit: String(other), how: "rejected", reason: "valid is impure, so the two calls differ" }), `Answered hit ${other}: rejected.`);
      assert.deepEqual(await recorded(rejected), [0, 0, [TRIAGE_TITLE]]);
      const judged = await takeByVerb(rejected, 2, [], [{ hit: other, accepted: false }]);
      assert.deepEqual(await recorded(rejected), [1, 1, [TRIAGE_TITLE]], `a \`quality take\` not accepting the rejection settles the leak: ${judged.text}`);
      assert.ok(judged.text.split("\n").includes(joinedLine(plan.tautology, first)), `\`quality take\` says the leak is recorded: ${judged.text}`);
      assert.deepEqual(placesOf((await triages())[0]!), [placeLine(fixed, 30), placeLine(rejected, 30)]);
    });
  });
});

const GRADUATED_CHECKS = "22 · Graduated checks";

test("18.11 · with 22 · Graduated checks in the plan, the open triage a settled leak queues names that capability and no none-needed reason and waits on each open increment already naming it, on no closed one, and a triage queued after the first closed does the same", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, triages } = await leakRig(library, storytree, checkout, diff);
      const capability = await library.addCapability({ title: GRADUATED_CHECKS, story: (await library.addStory({ title: "Architecture checks" })).id });
      const naming = async (title: string, on: readonly string[]) => (await workRecords(library).addIncrement({ arc: plan.arc, title, objective: title, body: "The breakdown.", capabilities: [capability.id], waits: on.map((id) => ({ on: id, reason: "one at a time" })) })).id;
      const closed = await naming("Closed already", []);
      await workRecords(library).closeIncrement(closed, { disposition: "withdrawn", note: "closed for the test" });
      const one = await naming("One open", []);
      const two = await naming("Two open", [one]);
      const settle = async (change: string) => {
        const hit = (await take(change, 1, [30])).at(30);
        return { hit, answered: (await tools.quality_answer!({ hit, answer: "fixed" }, call)).text };
      };
      const waitsOf = (increment: { fields: { waits?: readonly { on: string }[] | undefined } }) => (increment.fields.waits ?? []).map(({ on }) => on).sort();

      const first = await settle(plan.increment);
      const [triage, ...extra] = await triages();
      assert.ok(triage !== undefined && extra.length === 0, `answering the hit queued one triage: ${first.answered}`);
      assert.equal(first.answered, `Answered hit ${first.hit}: fixed.\n${queuedLine(plan.tautology, triage.id, plan.arc)}`);
      assert.deepEqual(triage.fields.capabilities, [capability.id], "the triage names 22 · Graduated checks");
      assert.equal(triage.fields.noneNeeded, undefined, "and no none-needed reason");
      assert.deepEqual(waitsOf(triage), [one, two].sort(), "it waits on each open increment naming the capability");

      await workRecords(library).closeIncrement(triage.id, { disposition: "withdrawn", note: "closed for the test" });
      const second = await settle(await plan.another("Second"));
      const [next, ...more] = (await triages()).filter(({ id }) => id !== triage.id);
      assert.ok(next !== undefined && more.length === 0, `the closed triage takes no place, so another is queued: ${second.answered}`);
      assert.deepEqual(next.fields.capabilities, [capability.id]);
      assert.deepEqual(waitsOf(next), [one, two].sort(), "an increment already closed is not waited on");
    });
  });
});

test("18.11 · with no 22 · Graduated checks in the plan, the open triage a settled leak queues names no capability and carries a none-needed reason saying the plan has no capability \"22 · Graduated checks\"", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, triages } = await leakRig(library, storytree, checkout, diff);
      const hit = (await take(plan.increment, 1, [30])).at(30);
      const answered = await tools.quality_answer!({ hit, answer: "fixed" }, call);
      const [triage, ...extra] = await triages();
      assert.ok(triage !== undefined && extra.length === 0, `one triage queued: ${answered.text}`);
      assert.deepEqual(triage.fields.capabilities ?? [], []);
      assert.match(triage.fields.noneNeeded ?? "", NONE_NEEDED, "its none-needed reason says the plan has no 22 · Graduated checks");
    });
  });
});

test("18.11 · where queueing the triage is refused, quality_answer fixed does not fail: the answer stays recorded, the place is in the check's examples, nothing is queued, and the Leak line says the restart's queueing was refused, quoting the refusal, that the answer stands and that the place is on no triage", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, examplesAt } = await leakRig(library, storytree, checkout, diff);
      const change = plan.increment;
      const hit = (await take(change, 1, [30])).at(30);
      await library.retire(plan.arc, "withdrawn for the test");
      const refusal = await workRecords(library).addIncrement({ arc: plan.arc, title: "t", objective: "o", body: "b", capabilities: [] } as never).then(() => "not refused", (error: Error) => error.message);
      assert.match(refusal, /retired/, "the retired arc refuses a new increment");

      const answered = await tools.quality_answer!({ hit, answer: "fixed" }, call);

      const row = (await (await openLedger(storytree)).rows(library.name)).hits.find(({ id }) => id === hit)!;
      assert.equal(row.answer, "fixed", "the answer stays recorded");
      assert.equal(await examplesAt(change), 1, "the place is written into the check's examples");
      assert.deepEqual(await plan.queued(), [], "nothing is queued");
      assert.equal(answered.text, `Answered hit ${hit}: fixed.\n${refusedLine(plan.tautology, refusal)}`);
    });
  });
});

test("18.11 · restartOnLeaks does not throw where addIncrement refuses: the place is in the check's examples, and its line says the queueing was refused, quoting the refusal, and that the place is on no triage", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, take, examplesAt } = await leakRig(library, storytree, checkout, diff);
      const ledger = await openLedger(storytree);
      const hit = (await take(plan.increment, 1, [30])).at(30);
      await ledger.answer(library.name, hit, { answer: "fixed" });
      await library.retire(plan.arc, "withdrawn for the test");
      const refusal = await workRecords(library).addIncrement({ arc: plan.arc, title: "t", objective: "o", body: "b", capabilities: [] } as never).then(() => "not refused", (error: Error) => error.message);
      assert.match(refusal, /retired/, "the retired arc refuses a new increment");

      const lines = await restartOnLeaks(library, ledger, [hit]);

      assert.equal(await examplesAt(plan.increment), 1);
      assert.deepEqual(lines, [refusedLine(plan.tautology, refusal)]);
    });
  });
});

test("18.11 · where adding a place to the part's open triage is refused, quality_answer fixed does not fail: the answer stays recorded, the place is in the check's examples, the triage is left as it was with no other queued, and the Leak line quotes the refusal and says the place is on no triage", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, triages } = await leakRig(library, storytree, checkout, diff);
      await library.addCapability({ title: GRADUATED_CHECKS, story: (await library.addStory({ title: "Architecture checks" })).id });
      const first = (await take(plan.increment, 1, [30])).at(30);
      const queued = await tools.quality_answer!({ hit: first, answer: "fixed" }, call);
      const [triage] = await triages();
      assert.ok(triage !== undefined, `the first leak queues a triage: ${queued.text}`);

      const change = await plan.another("Second");
      const found = "the helper needs: a read-only folder.";
      const answer = tagged(1, plan, change, [30]);
      answer.checks[0]!.hits![0]!.found = found;
      await (await openReviews(storytree)).brief(library, change, diff);
      const taken = await tools.quality_take!({ increment: change, return: answer, worktree: checkout }, call);
      const hit = (taken.data!.taken as { hits: { id: number; foundBy: string }[] }).hits.find(({ foundBy }) => foundBy === "reviewer")!.id;
      const refusal = await workRecords(library).editIncrement(triage.id, { appendBody: found }).then(() => "not refused", (error: Error) => error.message);
      assert.match(refusal, /read-only work lists no capabilities/, "a triage listing a capability refuses this finding");

      const answered = await tools.quality_answer!({ hit, answer: "fixed" }, call);

      assert.equal(answered.text, `Answered hit ${hit}: fixed.\n${refusedLine(plan.tautology, refusal)}`);
      const rows = await (await openLedger(storytree)).rows(library.name);
      assert.equal(rows.hits.find(({ id }) => id === hit)!.answer, "fixed", "the answer stays recorded");
      const examples = ((await library.get(plan.tautology))!.fields as { examples?: string }).examples ?? "";
      assert.ok(examples.split("\n").includes(`Leaked past Architecture checks' self-equal-assertion on trial (${PART}): ${change} ${FILE}:30: ${found}`), examples);
      assert.equal(((await library.get(triage.id))!.fields as { body: string }).body, triage.fields.body, "the triage is left as it was");
      assert.deepEqual(await plan.queued(), [TRIAGE_TITLE], "and no other is queued");
    });
  });
});

type Cite = { readonly line: number; readonly found: string; readonly check?: string; readonly part?: string };

async function leakBench(library: Library, storytree: Parameters<typeof openReviews>[0]) {
  const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
  const reviews = await openReviews(storytree);
  const ledger = await openLedger(storytree);
  const take = async (change: string, cited: readonly Cite[], rejections: readonly { hit: number; accepted: boolean; why: string }[] = []) => {
    const brief = await reviews.brief(library, change, DIFF);
    const taken = await reviews.take(library.name, change, {
      review: brief.iteration,
      checks: brief.checks.map(({ id }) => {
        const hits = cited.filter(({ check = plan.tautology }) => check === id).map(({ line, found, part = PART }) => ({ file: FILE, line, found, part }));
        return hits.length === 0 ? { check: id, tripped: false } : { check: id, tripped: true, hits };
      }),
      contracts: [{ contract: plan.contractOf(change), met: true, touched: false }],
      rejections: [...rejections],
    }, { ran: true, checks: brief.checks.filter(({ graduated }) => graduated !== undefined).map(({ id }) => ({ check: id, hits: [] })) });
    return taken.hits.filter(({ foundBy }) => foundBy === "reviewer").map(({ id }) => id);
  };
  const settle = async (change: string, cited: readonly Cite[]) => {
    const hits = await take(change, cited);
    assert.equal(hits.length, cited.length, "each cited place is recorded");
    for (const hit of hits) await ledger.answer(library.name, hit, { answer: "fixed" });
    return { hits, lines: await restartOnLeaks(library, ledger, hits) };
  };
  return { plan, ledger, take, settle };
}

const lost = (before: string, after: string) => {
  const lines = after.split("\n");
  let from = 0;
  return before.split("\n").filter((line) => {
    if (line.trim() === "") return false;
    const at = lines.indexOf(line, from);
    if (at !== -1) from = at + 1;
    return at === -1;
  });
};

const handTriage = (check: string) => [
  "**Changed 2026-12-30:** this is an open triage, not a choice.",
  "",
  "**The places, gathered from eight increments:**",
  "- packages/library/src/project/backups/backups-permissions.test.ts:81 and :104.",
  "- apps/desktop/src/week-behind.test.ts:193, a temp folder removed with a bare rmSync.",
  "",
  "The review tool finds this triage by the next line; keep it.",
  "",
  partLine(check),
].join("\n");

const HAND_PLACES = [
  "- packages/library/src/project/backups/backups-permissions.test.ts:81 and :104.",
  "- apps/desktop/src/week-behind.test.ts:193, a temp folder removed with a bare rmSync.",
];

const HAND_TITLE = "Triage the self-equal check on trial";

async function queueByHand(library: Library, check: string): Promise<{ id: string; arc: string; body: string }> {
  const story = await library.addStory({ title: "Checks are triaged" });
  const arc = await workRecords(library).createArc({ title: "Triage the checks", intent: "Triage them", endState: "Each is triaged", stories: [story.id] });
  const body = handTriage(check);
  const { id } = await workRecords(library).addIncrement({ arc: arc.id, title: HAND_TITLE, objective: "Find the root cause", body });
  return { id, arc: arc.id, body };
}

test("18.13 · a settled leak on a part with no open triage queues one on the part's arc, titled as a miss of the check on trial, whose body names the check and part, gives the place and what the reviewer found on one line, asks the root cause, whether code can remove it, whether the claim was already right and whether the check is worth keeping, names the four endings and that widening needs Mick's yes to a question, and asks nobody to widen or narrow", async () => {
  await withLibrary(async (library, storytree) => {
    const { plan, settle } = await leakBench(library, storytree);
    const found = "valid(x) is on both sides:\n- left: valid(x)\n\t- right:   valid(x)";

    const { lines } = await settle(plan.increment, [{ line: 12, found }]);

    assert.deepEqual(await plan.queued(), [TRIAGE_TITLE], lines.join("\n"));
    const [triage] = await triagesOf(library, partLine(plan.tautology));
    assert.ok(triage !== undefined, `the triage's body holds the line ${partLine(plan.tautology)}`);
    assert.equal(triage.fields.arc, plan.arc);
    assert.notEqual(triage.fields.status, "closed");
    assert.deepEqual(placesOf(triage), [placeLine(plan.increment, 12, "valid(x) is on both sides: - left: valid(x) - right: valid(x)")]);
    assert.deepEqual(lines, [queuedLine(plan.tautology, triage.id, plan.arc, 12)]);

    const body = triage.fields.body;
    const sentences = body.split(/(?<=[.?!])\s+|\n+/);
    for (const [what, pattern] of [
      ["the root cause", /root cause/i],
      ["whether code can remove it", /\bcode\b[^.?\n]*\bremov|\bremov\w*\b[^.?\n]*\bcode\b/i],
      ["a shared helper", /shared helper/i],
      ["a fixture", /fixture/i],
      ["a safer function", /safer function/i],
      ["whether the check is worth keeping", /worth keeping/i],
      ["ending in a fix in shared code", /fix[^.\n]*shared code|shared[- ]code fix/i],
      ["ending in a narrower claim", /narrower claim|\bnarrow(s|ed|ing)? (the |its )?claim/i],
      ["ending in the check removed", /check (is )?removed|remov(e|es|ed|ing|al)( of)? (the|this) check/i],
      ["ending in nothing", /\bnothing\b/i],
    ] as const) assert.match(body, pattern, `the triage says ${what}`);
    assert.ok(sentences.some((one) => /claim/i.test(one) && /\bright\b/i.test(one) && !/\bnothing\b/i.test(one)), `it asks whether the claim was already right: ${body}`);
    const pairs = sentences.map((one, index) => `${one} ${sentences[index + 1] ?? ""}`);
    assert.ok(pairs.some((one) => /widen/i.test(one) && /\bMick\b/.test(one) && /\byes\b/i.test(one) && /question/i.test(one)), `a widening needs Mick's yes to a question: ${body}`);
    assert.doesNotMatch(body, /narrow the part/i);
    assert.doesNotMatch(triage.fields.objective, /widen|narrow|catches what|no longer covers/i);
  });
});

test("18.13 · a leak whose hit says nothing of what was found gives the place alone, with its change, file, line and review", async () => {
  await withLibrary(async (library) => {
    const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
    const change = plan.increment;
    const at = new Date().toISOString();
    const hit: HitRow = { id: 1, project: library.name, review: `${change}#1`, change, check: plan.tautology, package: "forms", file: FILE, line: 12, at, answer: "fixed", accepted: false, foundBy: "reviewer", part: PART };
    const run: RunRow = { project: library.name, review: `${change}#1`, check: plan.tautology, package: "forms", at, foundBy: "graduated" };
    const ledger = { rows: async () => ({ runs: [run], hits: [hit] }) } as unknown as Parameters<typeof restartOnLeaks>[1];

    const lines = await restartOnLeaks(library, ledger, [1]);

    const [triage] = await triagesOf(library, partLine(plan.tautology));
    assert.ok(triage !== undefined, `a triage is queued: ${lines.join("\n")}`);
    assert.deepEqual(placesOf(triage), [`- ${change} ${FILE}:12, review ${change}#1`]);
  });
});

test("18.14 · leaks of one part settled together queue one triage holding each place and what was found there, the second Leak line naming the triage it joined, and a later leak joins it too, keeping what it already held", async () => {
  await withLibrary(async (library, storytree) => {
    const { plan, settle } = await leakBench(library, storytree);

    const together = await settle(plan.increment, [{ line: 12, found: "the first finding" }, { line: 20, found: "the second finding" }]);

    assert.deepEqual(await plan.queued(), [TRIAGE_TITLE], `one triage for both: ${together.lines.join("\n")}`);
    const [before] = await triagesOf(library, partLine(plan.tautology));
    const held = [placeLine(plan.increment, 12, "the first finding"), placeLine(plan.increment, 20, "the second finding")];
    assert.deepEqual(placesOf(before!), held);
    assert.deepEqual(together.lines, [queuedLine(plan.tautology, before!.id, plan.arc, 12), joinedLine(plan.tautology, before!.id, 20)]);

    const second = await plan.another("Second");
    const later = await settle(second, [{ line: 30, found: "the third finding" }]);

    assert.deepEqual(await plan.queued(), [TRIAGE_TITLE], "the later leak queues nothing");
    const [after] = await triagesOf(library, partLine(plan.tautology));
    assert.deepEqual([after!.id, after!.fields.title], [before!.id, TRIAGE_TITLE]);
    assert.deepEqual(placesOf(after!), [...held, placeLine(second, 30, "the third finding")]);
    assert.deepEqual(lost(before!.fields.body, after!.fields.body), [], "it keeps what it already held");
    assert.deepEqual(later.lines, [joinedLine(plan.tautology, before!.id, 30)]);
  });
});

test("18.14 · a leak joins an open triage written by hand on another arc, already being worked, that holds its part's line, keeping its own text and places, and queues nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { plan, settle } = await leakBench(library, storytree);
    const hand = await queueByHand(library, plan.tautology);
    await workRecords(library).advanceIncrement(hand.id, "active");

    const { lines } = await settle(plan.increment, [{ line: 12, found: "valid(x) on both sides" }]);

    assert.deepEqual(await plan.queued(), [HAND_TITLE], `nothing is queued: ${lines.join("\n")}`);
    const fields = (await library.get(hand.id))!.fields as { body: string; title: string; arc: string };
    assert.deepEqual(placesOf({ fields }), [...HAND_PLACES, placeLine(plan.increment, 12)]);
    assert.deepEqual(lost(hand.body, fields.body), [], "it keeps what it already held");
    assert.deepEqual([fields.title, fields.arc], [HAND_TITLE, hand.arc]);
    assert.deepEqual(lines, [joinedLine(plan.tautology, hand.id, 12)]);
  });
});

test("18.14 · a leak of a part that names no arc joins the open triage holding its part's line", async () => {
  await withLibrary(async (library, storytree) => {
    const { plan, settle } = await leakBench(library, storytree);
    const bare = await library.writeKnowledge("check", { title: "Self-equal assertion", description: "An assertion comparing a value with itself.", question: "Does any assertion compare a value with itself?", enforces: [plan.principle] });
    await graduate(library, bare.id, { part: PART, enforcedBy: "self-equal-assertion" }, new Date(Date.now() - 20 * DAYS));
    const hand = await queueByHand(library, bare.id);

    const { lines } = await settle(plan.increment, [{ line: 12, found: "valid(x) on both sides", check: bare.id }]);

    assert.deepEqual(lines, [joinedLine(bare.id, hand.id, 12)]);
    const fields = (await library.get(hand.id))!.fields as { body: string };
    assert.deepEqual(placesOf({ fields }), [...HAND_PLACES, placeLine(plan.increment, 12)]);
    assert.deepEqual(await plan.queued(), [HAND_TITLE]);
  });
});

test("18.14 · a leak of another part of the check, one of another check with the same part, one where an open increment only mentions the part's line in a sentence, and one settled once the triage has closed each queue a triage of their own", async () => {
  await withLibrary(async (library, storytree) => {
    const { plan, settle } = await leakBench(library, storytree);
    const SECOND = "a constant asserted equal to itself";
    await graduate(library, plan.tautology, { part: SECOND, enforcedBy: "self-equal-assertion", arc: plan.arc }, new Date(Date.now() - 20 * DAYS));
    const twin = await library.writeKnowledge("check", { title: "Self-equal assertion", description: "An assertion comparing a value with itself.", question: "Does any assertion compare a value with itself?", enforces: [plan.principle] });
    await graduate(library, twin.id, { part: PART, enforcedBy: "self-equal-assertion", arc: plan.arc }, new Date(Date.now() - 20 * DAYS));
    const mention = await workRecords(library).addIncrement({ arc: plan.arc, title: "Mentions the line", objective: "o", body: `The review tool looks for \`${partLine(plan.tautology)}\` in a body.` });
    const settled = async (title: string, line: number, cite: Partial<Cite>, check: string, part = PART) => {
      const known = new Set((await triagesOf(library, partLine(check, part))).map(({ id }) => id));
      const change = await plan.another(title);
      const { lines } = await settle(change, [{ line, found: "valid(x) on both sides", ...cite }]);
      const [triage, ...extra] = (await triagesOf(library, partLine(check, part))).filter(({ id }) => !known.has(id));
      assert.ok(triage !== undefined && extra.length === 0, `${title} queues a triage of its own: ${lines.join("\n")}`);
      assert.deepEqual(lines, [queuedLine(check, triage.id, plan.arc, line, part)]);
      assert.deepEqual(placesOf(triage), [placeLine(change, line)]);
      return triage;
    };

    const first = await settled("First", 12, {}, plan.tautology);
    await settled("Another part", 20, { part: SECOND }, plan.tautology, SECOND);
    await settled("Another check", 30, { check: twin.id }, twin.id);
    await workRecords(library).closeIncrement(first.id, { disposition: "withdrawn", note: "closed for the test" });
    await settled("After the close", 40, {}, plan.tautology);

    assert.equal(((await library.get(first.id))!.fields as { body: string }).body, first.fields.body, "the closed triage is left as it was");
    assert.equal(((await library.get(mention.id))!.fields as { body: string }).body, mention.fields.body, "the increment that only mentions the line is left as it was");
    assert.deepEqual(await plan.queued(), ["Mentions the line", TRIAGE_TITLE, TRIAGE_TITLE, TRIAGE_TITLE, TRIAGE_TITLE]);
  });
});

const EARLIER = `Leaked past Architecture checks' self-equal-assertion on trial (${PART}): increment_0a1b2c3d4e5f packages/forms/src/name.test.ts:14: name(y) on both sides`;
const LATER = `Leaked past Architecture checks' self-equal-assertion on trial (${PART}): increment_6a7b8c9d0e1f packages/forms/src/phone.test.ts:41: phone(z) on both sides`;

type Closure = { status?: string; outcome?: { date: string; pr?: string; note?: string; disposition: string } };

async function undoRig(library: Library, storytree: Parameters<typeof openReviews>[0], checkout: string, diff: string) {
  const rig = await leakRig(library, storytree, checkout, diff);
  const examples = async () => ((await library.get(rig.plan.tautology))!.fields as { examples?: string }).examples;
  const appendLater = async () => { await library.editNote(rig.plan.tautology, { examples: `${await examples()}\n${LATER}` } as never); };
  const closure = async (id: string) => (await library.get(id))!.fields as Closure;
  await library.editNote(rig.plan.tautology, { examples: EARLIER } as never);
  return { ...rig, examples, appendLater, closure };
}

const undone = (check: string, hit: number, line = 30) => `  Leak undone: ${check}'s part on trial "${PART}" at ${FILE}:${line} was not a leak (hit ${hit}'s rejection accepted); its line leaves the check's examples`;

const withdrawnLine = (check: string, hit: number, triage: string, line = 30) => `${undone(check, hit, line)} and ${triage} is withdrawn.`;

const stayingLine = (check: string, hit: number, triage: string, line = 30) => `${undone(check, hit, line)} and its place leaves ${triage}, which stays open with the places left.`;

const closedLine = (check: string, hit: number) => `${undone(check, hit)}.`;

test("18.7 · a leak recorded when a review did not accept its hit's rejection, rejected again through quality_answer, is undone when the next review's return taken through quality_take accepts the rejection: its line leaves the check's examples while the lines before and after it stay, the triage holding only its place is closed withdrawn with a note naming the hit, and the take says so in a Leak undone line", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, examplesAt, triages, examples, appendLater, closure } = await undoRig(library, storytree, checkout, diff);
      const change = plan.increment;

      const hit = (await take(change, 1, [30])).at(30);
      await tools.quality_answer!({ hit, answer: "rejected", reason: "valid is impure, so the two calls differ" }, call);
      await take(change, 2, [], [{ hit, accepted: false }]);
      const [held] = await triages();
      assert.ok(held !== undefined, "the settled leak queues a triage");
      assert.equal(await examplesAt(change), 1, "the leak is recorded first");
      await appendLater();
      await tools.quality_answer!({ hit, answer: "rejected", reason: "valid reads the clock, so the two calls differ" }, call);

      const after = await take(change, 3, [], [{ hit, accepted: true, why: "the reason holds on the diff" }]);
      assert.equal(await examples(), `${EARLIER}\n${LATER}`, "only the leak's line leaves the check's examples");
      const closed = await closure(held.id);
      assert.deepEqual([closed.status, closed.outcome?.disposition], ["closed", "withdrawn"]);
      assert.match(closed.outcome?.note ?? "", new RegExp(`\\bhit ${hit}\\b`));
      assert.ok(after.taken.text.split("\n").includes(withdrawnLine(plan.tautology, hit, held.id)), `the take says the leak is undone: ${after.taken.text}`);
    });
  });
});

test("18.7 · a leak recorded when its hit was answered fixed through quality_answer, then answered rejected, is undone when the next review's return taken through quality_take accepts the rejection: its line leaves the check's examples while the lines before and after it stay, the triage holding only its place is closed withdrawn with a note naming the hit, and the take says so in a Leak undone line", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, examplesAt, triages, examples, appendLater, closure } = await undoRig(library, storytree, checkout, diff);
      const change = plan.increment;

      const hit = (await take(change, 1, [30])).at(30);
      await tools.quality_answer!({ hit, answer: "fixed" }, call);
      const [held] = await triages();
      assert.ok(held !== undefined, "the settled leak queues a triage");
      assert.equal(await examplesAt(change), 1, "the leak is recorded first");
      await appendLater();
      await tools.quality_answer!({ hit, answer: "rejected", reason: "valid is impure, so the two calls differ" }, call);

      const after = await take(change, 2, [], [{ hit, accepted: true, why: "the reason holds on the diff" }]);
      assert.equal(await examples(), `${EARLIER}\n${LATER}`, "only the leak's line leaves the check's examples");
      const closed = await closure(held.id);
      assert.deepEqual([closed.status, closed.outcome?.disposition], ["closed", "withdrawn"]);
      assert.match(closed.outcome?.note ?? "", new RegExp(`\\bhit ${hit}\\b`));
      assert.ok(after.taken.text.split("\n").includes(withdrawnLine(plan.tautology, hit, held.id)), `the take says the leak is undone: ${after.taken.text}`);
    });
  });
});

test("18.7 · a leak whose triage already closed is undone in the check's examples when a review's return taken through quality_take accepts its hit's rejection, that triage left closed with the body and outcome it had and a later open triage left as it is, and the take's Leak undone line names the hit and speaks of no triage", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, triages, examples, closure } = await undoRig(library, storytree, checkout, diff);
      const change = plan.increment;

      const hit = (await take(change, 1, [30])).at(30);
      await tools.quality_answer!({ hit, answer: "fixed" }, call);
      const [first] = await triages();
      assert.ok(first !== undefined, "the leak queues a triage");
      await workRecords(library).closeIncrement(first.id, { disposition: "landed", pr: "#4127", note: "a shared helper now makes the call once" });
      const before = await closure(first.id);
      const second = await plan.another("Second");
      const other = (await take(second, 1, [30])).at(30);
      await tools.quality_answer!({ hit: other, answer: "fixed" }, call);
      const [next] = (await triages()).filter(({ id }) => id !== first.id);
      assert.ok(next !== undefined, "a leak after the close queues another triage");
      await tools.quality_answer!({ hit, answer: "rejected", reason: "valid is impure, so the two calls differ" }, call);

      const after = await take(change, 2, [], [{ hit, accepted: true, why: "the reason holds on the diff" }]);
      assert.equal(await examples(), `${EARLIER}\nLeaked past Architecture checks' self-equal-assertion on trial (${PART}): ${second} ${FILE}:30: valid(x) on both sides`, "the leak's line leaves the check's examples");
      const left = (await library.get(first.id))!.fields as Closure & { body: string };
      assert.deepEqual([left.status, left.outcome, left.body], ["closed", before.outcome, first.fields.body]);
      const open = (await library.get(next.id))!.fields as Closure & { body: string };
      assert.deepEqual([open.status, open.body], [next.fields.status, next.fields.body], "the later triage, which never held the place, is left as it is");
      assert.deepEqual(after.taken.text.split("\n").filter((line) => line.startsWith("  Leak undone:")), [closedLine(plan.tautology, hit)]);
    });
  });
});

test("18.7 · a leak whose place a later review's reviewer hit again, answered fixed, still leaks when a review's return taken through quality_take accepts the earlier hit's rejection: its line stays in the check's examples, its place stays on the open triage, and the take says nothing is undone", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, examplesAt, triages, closure } = await undoRig(library, storytree, checkout, diff);
      const change = plan.increment;

      const first = (await take(change, 1, [3, 30])).at(30);
      await tools.quality_answer!({ hit: first, answer: "fixed" }, call);
      const [held] = await triages();
      assert.ok(held !== undefined, "the settled leak queues a triage");
      const again = (await take(change, 2, [30])).at(30);
      await tools.quality_answer!({ hit: again, answer: "fixed" }, call);
      await tools.quality_answer!({ hit: first, answer: "rejected", reason: "valid is impure, so the two calls differ" }, call);

      const taken = await take(change, 3, [], [{ hit: first, accepted: true, why: "the reason holds on the diff" }]);
      assert.equal(await examplesAt(change), 1, "the place still leaks by its later hit");
      assert.notEqual((await closure(held.id)).status, "closed");
      assert.deepEqual(placesOf((await triages())[0]!), [placeLine(change, 30)], "its place stays on the triage");
      assert.doesNotMatch(taken.taken.text, /Leak undone/);
    });
  });
});

test("18.7 · a leak whose line is the only line in the check's examples is undone when a review's return taken through quality_take accepts its hit's rejection: the check's examples field is left empty with no write refused, the triage is closed withdrawn, and the take says so in a Leak undone line", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, examplesAt, triages } = await leakRig(library, storytree, checkout, diff);
      const change = plan.increment;

      const hit = (await take(change, 1, [30])).at(30);
      await tools.quality_answer!({ hit, answer: "fixed" }, call);
      const [held] = await triages();
      assert.ok(held !== undefined, "the settled leak queues a triage");
      assert.equal(await examplesAt(change), 1, "the leak is recorded first");
      assert.equal((((await library.get(plan.tautology))!.fields as { examples?: string }).examples ?? "").split("\n").length, 1, "its line is the only line in the check's examples");
      await tools.quality_answer!({ hit, answer: "rejected", reason: "valid is impure, so the two calls differ" }, call);

      const after = await take(change, 2, [], [{ hit, accepted: true, why: "the reason holds on the diff" }]);
      assert.equal(((await library.get(plan.tautology))!.fields as { examples?: string }).examples ?? "", "", "the check's examples are left empty");
      const closed = (await library.get(held.id))!.fields as Closure;
      assert.deepEqual([closed.status, closed.outcome?.disposition], ["closed", "withdrawn"]);
      assert.ok(after.taken.text.split("\n").includes(withdrawnLine(plan.tautology, hit, held.id)), `the take says the leak is undone: ${after.taken.text}`);
    });
  });
});

test("18.7 · a take accepting one hit's rejection undoes only that hit's leak: the check's examples line of another place the reviewer tagged under the part, which no longer leaks and whose rejection no review accepted, stays, and the take says one Leak undone line", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, tools, call, take, triages, examples } = await undoRig(library, storytree, checkout, diff);
      const change = plan.increment;
      const caught = `Leaked past Architecture checks' self-equal-assertion on trial (${PART}): ${change} ${FILE}:3: valid(x) on both sides`;
      await library.editNote(plan.tautology, { examples: `${EARLIER}\n${caught}` } as never);

      const hit = (await take(change, 1, [3, 30])).at(30);
      await tools.quality_answer!({ hit, answer: "fixed" }, call);
      const [held] = await triages();
      assert.ok(held !== undefined, "the settled leak queues a triage");
      await tools.quality_answer!({ hit, answer: "rejected", reason: "valid is impure, so the two calls differ" }, call);

      const after = await take(change, 2, [], [{ hit, accepted: true, why: "the reason holds on the diff" }]);
      assert.equal(await examples(), `${EARLIER}\n${caught}`, "only the accepted hit's line leaves the check's examples");
      assert.deepEqual(after.taken.text.split("\n").filter((line) => line.startsWith("  Leak undone:")), [withdrawnLine(plan.tautology, hit, held.id)]);
    });
  });
});

test("18.7 · at the command line, a leak recorded when its hit was answered fixed, then answered rejected, is undone by a `quality take` whose return accepts the rejection: its line leaves the check's examples, the triage holding only its place is closed withdrawn with a note naming the hit, and the take says so in the Leak undone line quality_take gives", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: LEAKED }, async (checkout, diff) => {
      const { plan, triages, examples, closure } = await undoRig(library, storytree, checkout, diff);
      const reviews = await openReviews(storytree);
      const ledger = await openLedger(storytree);
      const verbOf = (name: string) => QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === name)!;
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: checkout, library, project: library.name, session: "person:test", server: storytree } as never;
      const takeByVerb = async (change: string, review: number, lines: readonly number[], rejections?: readonly { hit: number; accepted: boolean; why?: string }[]) => {
        await reviews.brief(library, change, diff);
        return (await verbOf("take").act({ increment: change, return: JSON.stringify(tagged(review, plan, change, lines, rejections)), checkout } as never, context, words)).text;
      };
      const answerByVerb = async (inputs: Record<string, string>) => (await verbOf("answer").act(inputs as never, context, words)).text;
      const change = plan.increment;

      await takeByVerb(change, 1, [30]);
      const hit = (await ledger.rows(library.name)).hits.find((one) => one.change === change && one.foundBy === "reviewer" && one.line === 30)!.id;
      await answerByVerb({ hit: String(hit), how: "fixed" });
      const [held] = await triages();
      assert.ok(held !== undefined, "the settled leak queues a triage");
      await answerByVerb({ hit: String(hit), how: "rejected", reason: "valid is impure, so the two calls differ" });

      const text = await takeByVerb(change, 2, [], [{ hit, accepted: true, why: "the reason holds on the diff" }]);
      assert.equal(await examples(), EARLIER, "the leak's line leaves the check's examples");
      const closed = await closure(held.id);
      assert.deepEqual([closed.status, closed.outcome?.disposition], ["closed", "withdrawn"]);
      assert.match(closed.outcome?.note ?? "", new RegExp(`\\bhit ${hit}\\b`));
      assert.ok(text.split("\n").includes(withdrawnLine(plan.tautology, hit, held.id)), `\`quality take\` says the leak is undone: ${text}`);
    });
  });
});

test("18.7 · undoing one place of a triage holding several takes only that place off, not one whose line number it begins nor the same line of another change, keeps the triage open and says so, and undoing the last withdraws it with a note naming the hit", async () => {
  await withLibrary(async (library, storytree) => {
    await withCheckout({ [FILE]: `${numbered(40)}\n` }, async (checkout, diff) => {
      const { plan, tools, call, take, triages, examples, closure } = await undoRig(library, storytree, checkout, diff);
      const change = plan.increment;
      const second = await plan.another("Second");
      const first = await take(change, 1, [3, 30]);
      const [three, thirty] = [first.at(3), first.at(30)];
      await tools.quality_answer!({ hit: three, answer: "fixed" }, call);
      await tools.quality_answer!({ hit: thirty, answer: "fixed" }, call);
      const other = (await take(second, 1, [3])).at(3);
      await tools.quality_answer!({ hit: other, answer: "fixed" }, call);
      const [triage, ...extra] = await triages();
      assert.ok(triage !== undefined && extra.length === 0, "one triage holds the places");
      assert.deepEqual(placesOf(triage), [placeLine(change, 3), placeLine(change, 30), placeLine(second, 3)]);
      const example = (of: string, line: number) => `Leaked past Architecture checks' self-equal-assertion on trial (${PART}): ${of} ${FILE}:${line}: valid(x) on both sides`;
      const undo = async (of: string, review: number, hit: number) => {
        await tools.quality_answer!({ hit, answer: "rejected", reason: "valid is impure, so the two calls differ" }, call);
        const after = await take(of, review, [], [{ hit, accepted: true, why: "the reason holds on the diff" }]);
        return after.taken.text.split("\n").filter((line) => line.startsWith("  Leak undone:"));
      };
      const state = async () => {
        const [now] = await triages();
        return { places: placesOf(now!), closed: now!.fields.status === "closed", lost: lost(triage.fields.body, now!.fields.body) };
      };

      assert.deepEqual(await undo(change, 2, three), [stayingLine(plan.tautology, three, triage.id, 3)]);
      assert.deepEqual(await state(), { places: [placeLine(change, 30), placeLine(second, 3)], closed: false, lost: [placeLine(change, 3)] });
      assert.equal(await examples(), [EARLIER, example(change, 30), example(second, 3)].join("\n"));

      assert.deepEqual(await undo(change, 3, thirty), [stayingLine(plan.tautology, thirty, triage.id, 30)]);
      assert.deepEqual(await state(), { places: [placeLine(second, 3)], closed: false, lost: [placeLine(change, 3), placeLine(change, 30)] });

      assert.deepEqual(await undo(second, 2, other), [withdrawnLine(plan.tautology, other, triage.id, 3)]);
      const closed = await closure(triage.id);
      assert.deepEqual([closed.status, closed.outcome?.disposition], ["closed", "withdrawn"]);
      assert.match(closed.outcome?.note ?? "", new RegExp(`\\bhit ${other}\\b`));
      assert.equal(await examples(), EARLIER);
    });
  });
});

test("18.7 · undoing a leak that joined a triage written by hand on another arc takes its place off and leaves the triage open with its own places and text", async () => {
  await withLibrary(async (library, storytree) => {
    const { plan, ledger, take, settle } = await leakBench(library, storytree);
    const hand = await queueByHand(library, plan.tautology);
    const { hits: [hit] } = await settle(plan.increment, [{ line: 12, found: "valid(x) on both sides" }]);
    const joined = (await library.get(hand.id))!.fields as { body: string };
    assert.deepEqual(placesOf({ fields: joined }), [...HAND_PLACES, placeLine(plan.increment, 12)], "the leak joins the hand-written triage");

    await ledger.answer(library.name, hit!, { answer: "rejected", reason: "valid is impure, so the two calls differ" });
    await take(plan.increment, [], [{ hit: hit!, accepted: true, why: "the reason holds on the diff" }]);
    const lines = await undoLeaks(library, ledger, [hit!]);

    const fields = (await library.get(hand.id))!.fields as Closure & { body: string };
    assert.notEqual(fields.status, "closed");
    assert.deepEqual(placesOf({ fields }), HAND_PLACES);
    assert.deepEqual(lost(hand.body, fields.body), [], "it keeps its own text");
    assert.deepEqual(lines, [stayingLine(plan.tautology, hit!, hand.id, 12)]);
  });
});

const leakedAt = (change: string, line: number, found?: string) => `Leaked past Architecture checks' self-equal-assertion on trial (${PART}): ${change} ${FILE}:${line}${found === undefined ? "" : `: ${found}`}`;

const examplesOf = async (library: Library, check: string) => (((await library.get(check))!.fields as { examples?: string }).examples ?? "").split("\n");

test("18.6 · a place already in the check's examples, found again by a later review in other words and settled, is not written or put on a triage again, the triage open or closed, and nothing is said, while a place whose line number only begins the same, either way round, or is another change's is still written", async () => {
  await withLibrary(async (library, storytree) => {
    const { plan, settle } = await leakBench(library, storytree);
    const change = plan.increment;
    const state = async () => ({
      examples: await examplesOf(library, plan.tautology),
      places: (await triagesOf(library, partLine(plan.tautology))).flatMap(placesOf).sort(),
      queued: await plan.queued(),
    });
    await settle(change, [{ line: 3, found: "valid(x) on both sides" }]);
    const recorded = await state();
    assert.deepEqual([recorded.examples, recorded.places], [[leakedAt(change, 3, "valid(x) on both sides")], [placeLine(change, 3, "valid(x) on both sides")]]);

    const open = await settle(change, [{ line: 3, found: "the expected value is computed as the code computes it" }]);
    assert.deepEqual(open.lines, [], "nothing is said, the triage open");
    assert.deepEqual(await state(), recorded);

    const [triage] = await triagesOf(library, partLine(plan.tautology));
    await workRecords(library).closeIncrement(triage!.id, { disposition: "withdrawn", note: "closed for the test" });
    const closed = await settle(change, [{ line: 3, found: "both sides call valid(x)" }]);
    assert.deepEqual(closed.lines, [], "nothing is said, the triage closed");
    assert.deepEqual(await state(), recorded, "and no new triage is queued");

    const other = await plan.another("Other");
    for (const [of, line] of [[change, 30], [other, 30], [other, 3]] as const) {
      const { lines } = await settle(of, [{ line, found: "valid(x) on both sides" }]);
      assert.equal(lines.length, 1, `${of} ${FILE}:${line} is a new place: ${lines.join("\n")}`);
    }
    assert.deepEqual((await state()).examples, [[change, 3], [change, 30], [other, 30], [other, 3]].map(([of, line]) => leakedAt(of as string, line as number, "valid(x) on both sides")));

    const bare = await plan.another("Bare");
    await library.editNote(plan.tautology, { examples: leakedAt(bare, 12) } as never);
    const before = await state();
    const worded = await settle(bare, [{ line: 12, found: "valid(x) on both sides" }]);
    assert.deepEqual(worded.lines, [], "a place recorded with no finding is already there too");
    assert.deepEqual(await state(), before);
  });
});

test("18.6 · a finding holding line breaks is written into the check's examples squashed to one line and settles only once, and undoing it (18.7) removes all of it from the examples", async () => {
  await withLibrary(async (library, storytree) => {
    const { plan, ledger, take, settle } = await leakBench(library, storytree);
    const change = plan.increment;
    const found = "valid(x) is on both sides:\n- left: valid(x)\r\n\t- right:   valid(x)";
    const squashed = "valid(x) is on both sides: - left: valid(x) - right: valid(x)";
    await library.editNote(plan.tautology, { examples: EARLIER } as never);

    const { hits: [hit] } = await settle(change, [{ line: 12, found }]);

    assert.deepEqual(await examplesOf(library, plan.tautology), [EARLIER, leakedAt(change, 12, squashed)]);
    assert.deepEqual(await restartOnLeaks(library, ledger, [hit!]), [], "settled again, nothing is said");
    assert.deepEqual(await examplesOf(library, plan.tautology), [EARLIER, leakedAt(change, 12, squashed)], "and nothing is written again");
    const [triage] = await triagesOf(library, partLine(plan.tautology));
    assert.deepEqual(placesOf(triage!), [placeLine(change, 12, squashed)]);

    await ledger.answer(library.name, hit!, { answer: "rejected", reason: "valid is impure, so the two calls differ" });
    await take(change, [], [{ hit: hit!, accepted: true, why: "the reason holds on the diff" }]);
    const lines = await undoLeaks(library, ledger, [hit!]);

    assert.deepEqual(await examplesOf(library, plan.tautology), [EARLIER], "every part of the finding leaves the examples");
    assert.deepEqual(lines, [withdrawnLine(plan.tautology, hit!, triage!.id, 12)]);
  });
});

const HELD_FILE = "packages/forms/src/held.test.ts";

function heldCheckouts(root: string): { held: string; unheld: string } {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  const write = (dir: string, file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const origin = path.join(root, "origin.git");
  const lander = path.join(root, "lander");
  const branch = "claude/rebuild-polish";
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", "--", origin, lander);
  write(lander, "README.md", "base\n");
  git(lander, "add", ".");
  git(lander, "commit", "-qm", "base");
  git(lander, "push", "-q", "origin", "HEAD:main");
  git(lander, "checkout", "-qb", branch);
  write(lander, HELD_FILE, TRIP);
  git(lander, "add", ".");
  git(lander, "commit", "-qm", "an earlier lane's held work");
  git(lander, "push", "-q", "origin", `HEAD:${branch}`);
  const lane = (name: string, from: string, files: readonly string[]) => {
    const checkout = path.join(root, name);
    git(root, "clone", "-q", "--", origin, checkout);
    git(checkout, "checkout", "-qb", `claude/increment-6cd572da54b9-${name}`, from);
    for (const file of files) write(checkout, file, TRIP);
    git(checkout, "add", ".");
    git(checkout, "commit", "-qm", "the lane's own change");
    return checkout;
  };
  return { held: lane("a1b2c3", `origin/${branch}`, [FILE]), unheld: lane("d4e5f6", "origin/main", [HELD_FILE, FILE]) };
}

test("18.5 · taking a review through quality_take or `quality take` on a checkout built on a held branch named with no increment id, which no increment links, records the graduated trip on the lane's own file and none on the held branch's earlier file; a checkout off origin/main carrying both files is read against origin/main, recording both", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "graduated-held-"));
  try {
    await withLibrary(async (library, storytree) => {
      const plan = await graduatedPlan(library);
      const { held: checkout, unheld: offMain } = heldCheckouts(root);
      const reviews = await openReviews(storytree);
      const ledger = await openLedger(storytree);
      const tools: Record<string, (args: object, call: object) => Promise<{ text: string }>> = {};
      qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
      const takeVerb = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "take")!;
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: checkout, library, project: library.name, session: "person:test", server: storytree } as never;
      const answered = (change: string) => ({ review: 1, checks: [{ check: plan.tautology, tripped: false }, { check: plan.skips, tripped: false }], contracts: [{ contract: plan.contractOf(change), met: true, touched: false }] });
      const lane = async (title: string, folder: string) => {
        const change = await plan.another(title);
        await reviews.brief(library, change, worktreeChange(folder));
        return change;
      };
      const graduatedOn = async (change: string) => (await ledger.rows(library.name)).hits
        .filter((hit) => hit.change === change && hit.foundBy === "graduated")
        .map(({ file, line }) => `${file}:${line}`)
        .sort();

      const byTool = await lane("By tool", checkout);
      await tools.quality_take!({ increment: byTool, return: answered(byTool), worktree: checkout }, { library, storytree, project: library.name });
      assert.deepEqual(await graduatedOn(byTool), [`${FILE}:3`], "quality_take reads the checkout from where it parted from the held branch");

      const byVerb = await lane("By verb", checkout);
      await takeVerb.act({ increment: byVerb, return: JSON.stringify(answered(byVerb)), checkout } as never, context, words);
      assert.deepEqual(await graduatedOn(byVerb), [`${FILE}:3`], "`quality take` reads the checkout from where it parted from the held branch");

      const unheld = await lane("Unheld", offMain);
      await tools.quality_take!({ increment: unheld, return: answered(unheld), worktree: offMain }, { library, storytree, project: library.name });
      assert.deepEqual(await graduatedOn(unheld), [`${FILE}:3`, `${HELD_FILE}:3`].sort(), "a checkout carrying no held branch is read against origin/main as before");
    });
  } finally {
    await removeTemp(root);
  }
});

test("18.5 · `quality take` from the main checkout with no --checkout or --return takes the test slice's return from the claimed feature worktree and records that worktree's graduated self-equal hit, not main's empty diff", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "graduated-main-take-"));
  const main = path.join(root, "main");
  const checkout = path.join(root, "feature");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
    mkdirSync(path.join(main, "packages/forms"), { recursive: true });
    git(main, "init", "-q", "-b", "main");
    writeFileSync(path.join(main, "packages/forms/package.json"), JSON.stringify({ name: "@storytree/forms" }));
    writeFileSync(path.join(main, "README.md"), "base\n");
    git(main, "add", "."), git(main, "commit", "-qm", "base"), git(main, "update-ref", "refs/remotes/origin/main", "HEAD");

    await withLibrary(async (library, storytree) => {
      const plan = await graduatedPlan(library);
      const branch = `claude/increment-${plan.increment.replace(/^increment_/, "")}-take`;
      git(main, "worktree", "add", "-q", "-b", branch, checkout, "origin/main");
      mkdirSync(path.dirname(path.join(checkout, FILE)), { recursive: true });
      writeFileSync(path.join(checkout, FILE), TRIP);
      git(checkout, "add", "."), git(checkout, "commit", "-qm", "the feature's test");
      const log = await openActivityLog(testServerUrl());
      let back: string | undefined;
      try {
        assert.equal((await claim({ log, library, project: library.name, session: "person:test", branch }, plan.increment, "take the test slice", { keepBranch: true })).ok, true);
        const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
        const at = (folder: string) => ({ folder, library, project: library.name, session: "person:test", server: storytree, log }) as never;
        const verbOf = (name: string) => QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === name)!;
        const briefed = await verbOf("brief").act({ increment: plan.increment, slice: "test" } as never, at(checkout), words);
        back = /Return to (\S+)/.exec(briefed.text)?.[1];
        assert.ok(back !== undefined, `the brief names its return path: ${briefed.text}`);
        savedBrief(briefed.text);
        writeFileSync(back, JSON.stringify({
          review: 1,
          checks: [{ check: plan.tautology, tripped: false }, { check: plan.skips, tripped: false }, { check: "out-of-kind", tripped: false }, { check: "unnamed-defect", tripped: false }],
          contracts: [{ contract: plan.contract, touched: false }],
        }));

        await verbOf("take").act({ increment: plan.increment, slice: "test" } as never, at(main), words);

        const change = sliceChange(plan.increment, "test");
        const hits = (await (await openLedger(storytree)).rows(library.name)).hits
          .filter((hit) => hit.change === change && hit.foundBy === "graduated")
          .map(({ check, file, line, found }) => ({ check, file, line, found }));
        assert.deepEqual(hits, [{ check: plan.tautology, file: FILE, line: 3, found: `Architecture checks' self-equal-assertion: ${PART}` }]);
      } finally {
        if (back !== undefined) rmSync(back, { force: true });
        await log.close();
        await forgetProjectActivity(storytree, library.name);
      }
    });
  } finally {
    await removeTemp(root);
  }
});

const EARLIER_FILE = "packages/forms/src/earlier.test.ts";

test("18.8 · a brief given by hand only a branch's later commit's diff, taken through quality_take or `quality take` on that branch's checkout, records the graduated trip on the line that commit adds and none on the earlier commit's trips, in a file the diff leaves alone or on a line of its file it leaves alone", async () => {
  const checkout = mkdtempSync(path.join(tmpdir(), "graduated-diff-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: checkout, encoding: "utf8" });
    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
      writeFileSync(path.join(checkout, file), text);
    };
    git("init", "-q");
    write("README.md", "base\n");
    git("add", "."), git("commit", "-qm", "base"), git("update-ref", "refs/remotes/origin/main", "HEAD");
    write(FILE, TRIP);
    write(EARLIER_FILE, TRIP);
    git("add", "."), git("commit", "-qm", "the earlier commit");
    write(FILE, `${TRIP}assert.equal(valid(y), valid(y));\n`);
    git("add", "."), git("commit", "-qm", "the later commit");
    const diff = git("diff", "HEAD~1", "HEAD");

    await withLibrary(async (library, storytree) => {
      const plan = await graduatedPlan(library);
      const ledger = await openLedger(storytree);
      const tools: Record<string, (args: object, call: object) => Promise<{ text: string }>> = {};
      qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
      const takeVerb = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "take")!;
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const context = { folder: checkout, library, project: library.name, session: "person:test", server: storytree } as never;
      const answered = (change: string) => ({ review: 1, checks: [{ check: plan.tautology, tripped: false }, { check: plan.skips, tripped: false }], contracts: [{ contract: plan.contractOf(change), met: true, touched: false }] });
      const briefed = async (title: string) => {
        const change = await plan.another(title);
        await tools.quality_brief!({ increment: change, diff }, { library, storytree, project: library.name });
        return change;
      };
      const graduatedOn = async (change: string) => (await ledger.rows(library.name)).hits
        .filter((hit) => hit.change === change && hit.foundBy === "graduated")
        .map(({ file, line }) => `${file}:${line}`)
        .sort();

      const byTool = await briefed("By tool");
      await tools.quality_take!({ increment: byTool, return: answered(byTool), worktree: checkout }, { library, storytree, project: library.name });
      assert.deepEqual(await graduatedOn(byTool), [`${FILE}:4`], "quality_take records only the trip on the line the given diff adds");

      const byVerb = await briefed("By verb");
      await takeVerb.act({ increment: byVerb, return: JSON.stringify(answered(byVerb)), checkout } as never, context, words);
      assert.deepEqual(await graduatedOn(byVerb), [`${FILE}:4`], "`quality take` records only the trip on the line the given diff adds");
    });
  } finally {
    await removeTemp(checkout);
  }
});

test("18.8 · a brief given a diff by hand keeps a graduated hit on a line of another diff it lists, from an --also checkout, beside the one on the given diff's line", async () => {
  await withCheckout({ [FILE]: TRIP }, async (checkout, diff) => {
    await withCheckout({ [EARLIER_FILE]: TRIP }, async (other) => {
      await withLibrary(async (library, storytree) => {
        const { increment, contract, tautology, skips } = await graduatedPlan(library);
        const reviews = await openReviews(storytree);
        await reviews.brief(library, increment, diff, undefined, undefined, [worktreeChange(other)]);

        await reviews.take(library.name, increment, { review: 1, checks: [{ check: tautology, tripped: false }, { check: skips, tripped: false }], contracts: [{ contract, met: true, touched: false }] }, await graduatedFindings(library, checkout, [other]));

        const rows = (await (await openLedger(storytree)).rows(library.name)).hits.map(({ file, line, foundBy }) => `${file}:${line} ${foundBy}`);
        assert.deepEqual(rows.sort(), [`${EARLIER_FILE}:3 graduated`, `${FILE}:3 graduated`]);
      });
    });
  });
});

test("15.75 · a code slice's take records no graduated hit on test code, a testing folder's file as much as a test file, though it records that the checks ran, so a hand-written wait the test reviewer also cites is one hit in the ledger, the test slice's; a source file's graduated hit stays the code slice's, and a whole review records all three", async () => {
  await withLibrary(async (library, storytree) => {
    const { another, increment, principle, arc, tautology } = await graduatedPlan(library);
    const waits = await library.writeKnowledge("check", { title: "Hand-written wait in a test", description: "A wait a test writes for itself.", question: "Does any test wait on its own?", enforces: [principle] });
    const part = "a bare sleep, poll loop or temp-folder removal";
    await graduate(library, waits.id, { part, enforcedBy: "hand-written-wait", arc });
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const source = "packages/forms/src/email.ts";
    const rig = "packages/forms/src/testing/rig.ts";
    const selfEqual = "import assert from \"node:assert/strict\";\nassert.equal(valid(x), valid(x));\n";

    await withCheckout({ [FILE]: "await delay(50);\n", [source]: selfEqual, [rig]: selfEqual }, async (checkout) => {
      const takeSlice = async (slice: "code" | "test", cited: { file: string; line: number; found: string; part: string }[]) => {
        const change = sliceChange(increment, slice);
        const brief = await reviews.brief(library, change, worktreeChange(checkout));
        return reviews.take(library.name, change, sliceReturn(brief, cited.length === 0 ? {} : { [waits.id]: cited }), await graduatedFindings(library, checkout));
      };

      const code = await takeSlice("code", []);
      const codeRuns = (await ledger.rows(library.name)).runs.filter((run) => run.review === code.review && run.foundBy === "graduated");
      assert.deepEqual(codeRuns.map(({ check, package: unit }) => `${check} ${unit}`).sort(), [`${tautology} forms`, `${waits.id} forms`].sort(), "both graduated checks ran on the code slice's review");
      assert.deepEqual(code.hits.map(({ check, file, line, foundBy }) => ({ check, file, line, foundBy })), [{ check: tautology, file: source, line: 2, foundBy: "graduated" }]);

      await takeSlice("test", [{ file: FILE, line: 1, found: "a bare 50 ms sleep", part }]);

      const rows = (await ledger.rows(library.name)).hits.map(({ check, file, line, foundBy, slice }) => ({ check, file, line, foundBy, slice }));
      assert.deepEqual(rows.sort((a, b) => a.file.localeCompare(b.file)), [
        { check: waits.id, file: FILE, line: 1, foundBy: "reviewer", slice: "test" },
        { check: tautology, file: source, line: 2, foundBy: "graduated", slice: "code" },
        { check: tautology, file: rig, line: 2, foundBy: "graduated", slice: "test" },
      ]);

      const whole = await another("Whole");
      const brief = await reviews.brief(library, whole, worktreeChange(checkout));
      const taken = await reviews.take(library.name, whole, {
        review: brief.iteration,
        checks: brief.checks.map(({ id }) => ({ check: id, tripped: false })),
        contracts: brief.contracts.map(({ id }) => ({ contract: id, met: true, touched: false })),
      }, await graduatedFindings(library, checkout));
      assert.deepEqual(taken.hits.map(({ file, line, foundBy }) => `${file}:${line} ${foundBy}`).sort(), [`${FILE}:1 graduated`, `${source}:2 graduated`, `${rig}:2 graduated`].sort());
    });
  });
});

test("18.3 · a graduated hit folded into the reviewer's, in one take or into a kept earlier one, still counts as graduated in the ledger's reading and as the graduated check's hit in the part's trial: each tagged pair is one agreed catch and no leak, and an accepted rejection of a folded hit, tagged or not, is a false alarm", async () => {
  await withLibrary(async (library, storytree) => {
    const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);

    await withCheckout({ [FILE]: TRIP }, async (checkout, diff) => {
      const theirs = await graduatedFindings(library, checkout);
      const take = async (change: string, answer: ReturnType<typeof tagged>, found: GraduatedFindings) => {
        await reviews.brief(library, change, diff);
        return reviews.take(library.name, change, answer, found);
      };

      const together = tagged(1, plan, plan.increment, [3]);
      together.checks[1] = { check: plan.skips, tripped: true, hits: [{ file: FILE, line: 3, found: "the test skips without saying so" }] } as never;
      await take(plan.increment, together, theirs);

      const later = await plan.another("Later");
      await take(later, tagged(1, plan, later, [3]), ran(plan.tautology, []));
      await take(later, tagged(2, plan, later, []), theirs);

      const untagged = await plan.another("Untagged");
      const bare = tagged(1, plan, untagged, []);
      bare.checks[0] = { check: plan.tautology, tripped: true, hits: [{ file: FILE, line: 3, found: "valid(x) on both sides" }] } as never;
      const [raised] = (await take(untagged, bare, theirs)).hits;
      await ledger.answer(library.name, raised!.id, { answer: "rejected", reason: "valid is impure, so the two calls differ" });
      await take(untagged, tagged(2, plan, untagged, [], [{ hit: raised!.id, accepted: true, why: "the reason holds on the diff" }]), theirs);

      const counts = (await ledger.reading(library.name)).map(({ check, hits, rejected, unanswered, graduated }) => ({ check, hits, rejected, unanswered, graduated }));
      assert.deepEqual(counts.sort((a, b) => a.check.localeCompare(b.check)), [
        { check: plan.tautology, hits: 3, rejected: 1, unanswered: 2, graduated: 3 },
        { check: plan.skips, hits: 1, rejected: 0, unanswered: 1, graduated: 0 },
      ].sort((a, b) => a.check.localeCompare(b.check)));

      const [trial] = await trials(library, ledger);
      assert.deepEqual([trial!.agreed, trial!.changes, trial!.falseAlarms, trial!.leaks.map(({ change, line }) => ({ change, line }))], [2, 2, 1, []]);
    });
  });
});

test("18.3 · a tagged reviewer's hit from a review where the graduated checks did not run, which a later take's graduated hit folds into, is one agreed catch and no leak in the part's trial, while another tagged hit of that review with no graduated hit counts for nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const plan = await graduatedPlan(library, new Date(Date.now() - 20 * DAYS));
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = plan.increment;

    await reviews.brief(library, change, DIFF);
    await reviews.take(library.name, change, tagged(1, plan, change, [3, 30]), { ran: false, reason: "origin/main is not in this checkout" });
    await reviews.brief(library, change, DIFF);
    await reviews.take(library.name, change, tagged(2, plan, change, []), ran(plan.tautology, [3]));

    assert.deepEqual((await ledger.rows(library.name)).hits.map(({ line, foundBy }) => ({ line, foundBy })), [{ line: 3, foundBy: "reviewer" }, { line: 30, foundBy: "reviewer" }]);
    const [trial] = await trials(library, ledger);
    assert.deepEqual([trial!.agreed, trial!.changes, trial!.falseAlarms, trial!.leaks.map(({ line }) => line)], [1, 1, 0, []]);
  });
});

async function onceTheFirstHasRead(first: Library, second: Library, check: string, write: (library: Library) => Promise<void>, meanwhile: (library: Library) => Promise<void>): Promise<void> {
  const outsideTheFirst = AsyncLocalStorage.snapshot();
  let asked!: () => void;
  const asking = new Promise<void>((resolve) => (asked = resolve));
  let holding = 0;
  let other: Promise<void> | undefined;
  const waiting: Library = { ...second, inOneWrite: (work, options) => (asked(), second.inOneWrite(work, options)) };
  const leading: Library = {
    ...first,
    inOneWrite: (work, options) => first.inOneWrite(async () => {
      holding += 1;
      try {
        return await work();
      } finally {
        holding -= 1;
      }
    }, options),
    get: async (id) => {
      const record = await first.get(id);
      if (id === check && other === undefined) {
        other = outsideTheFirst(() => meanwhile(waiting));
        other.catch(() => undefined);
        await (holding > 0 ? Promise.race([asking, other]) : other);
      }
      return record;
    },
  };
  await write(leading);
  assert.ok(other, "the other instance's write was started once the first had read the check");
  await other;
}

test("18.17 · graduating a part of a check, or striking one, keeps a part another library instance graduates or strikes on the same check at the same moment", async () => {
  await withLibrary(async (library) => {
    const storytree = await connect({ url: testServerUrl() });
    try {
      const second = await storytree.openProject(library.name);
      const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
      const trial = today();
      const part = (name: string) => ({ part: name, enforcedBy: "self-equal-assertion" });
      const adds = (name: string) => (instance: Library) => graduate(instance, checkId, part(name));
      const strikes = (name: string) => (instance: Library) => strike(instance, checkId, name);
      let checkId = "";

      for (const [why, write, meanwhile, parts] of [
        ["two graduations", adds("first new"), adds("second new"), { "one": false, "two": false, "first new": false, "second new": false }],
        ["two strikes", strikes("one"), strikes("two"), { "one": true, "two": true }],
        ["a graduation, a strike meanwhile", adds("first new"), strikes("two"), { "one": false, "two": true, "first new": false }],
        ["a strike, a graduation meanwhile", strikes("one"), adds("second new"), { "one": true, "two": false, "second new": false }],
      ] as const) {
        checkId = (await library.writeKnowledge("check", { title: `Check for ${why}`, description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] })).id;
        await graduate(library, checkId, part("one"));
        await graduate(library, checkId, part("two"));

        await onceTheFirstHasRead(library, second, checkId, write, meanwhile);

        const stored = (await checks(library)).find(({ id }) => id === checkId)!.graduated!;
        assert.deepEqual(stored.slice(0, 2).map(({ part: name }) => name), ["one", "two"], `${why}: the parts already there keep their order`);
        assert.deepEqual(
          [...stored].sort((a, b) => a.part.localeCompare(b.part)),
          Object.entries(parts).map(([name, struck]) => ({ ...part(name), trial, ...(struck ? { struck: trial } : {}) })).sort((a, b) => a.part.localeCompare(b.part)),
          why,
        );
      }
    } finally {
      await storytree.close();
    }
  });
});
