import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import type { Library } from "@storytree/library";
import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";
import { PLUGIN_INTERFACE } from "@storytree/plugin-loader/factory";
import { forgetProjectActivity, openActivityLog, readClaims } from "@storytree/session-management";

import "../testing/no-host-factory.js";
import { testServerUrl, withLibrary } from "../testing/pg.js";
import { branchCheckout, clean, codeCheck, COVERING, DIFF, plan, planCheck, planReturn, savedBrief, sliceReturn, unverifying, commitLane, drivenCheckout, drivenStory, judged, leftToDrives, lineNaming } from "../testing/review-fixtures.js";
import { QUALITY_FAMILIES } from "../verbs.js";
import * as qa from "../index.js";
import { RED_RUN, redsOf } from "./review.js";
import { LEDGER_DATABASE, branchDiff, briefText, changeFolder, COVERING_TEST, drillChange, factoryPlugins, heldRef, openLedger, openReviews, qualityTools, REVIEW_LIMIT, standingOf, standingText, takenText, worktreeChange, type Brief, type ReviewReturn } from "../index.js";

test("15.1 · the first brief holds the branch's diff, every contract of the capabilities the increment names and every live check with its question, and not the increment's body", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const brief = await (await openReviews(storytree)).brief(library, increment, DIFF);

    assert.equal(brief.iteration, 1);
    assert.equal(brief.diff, DIFF);
    assert.deepEqual(brief.packages, ["forest-world", "library"]);
    assert.deepEqual(brief.contracts.map(({ id, title }) => ({ id, title })), [
      { id: contracts[0], title: "1.1 · A bad email is refused" },
      { id: contracts[1], title: "1.2 · A good email is kept" },
    ]);
    assert.deepEqual(brief.checks.map(({ id }) => id), checks);
    assert.ok(brief.checks.some(({ question }) => question === "Is any expected value computed the way the code computes it?"));
    assert.deepEqual(brief.earlier, []);
    assert.doesNotMatch(JSON.stringify(brief), /SECRET BREAKDOWN|Build the email form|reset link/);
  });
});

test("15.17 · a check naming the projects it applies to is briefed only in those projects; one naming none is briefed in every project", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, checks } = await plan(library);
    const principle = (await library.list("principle"))[0]!.id;
    const ours = await library.writeKnowledge("check", { title: "Here only", description: "Ours.", question: "Ours?", enforces: [principle], projects: [library.name] });
    await library.writeKnowledge("check", { title: "Elsewhere only", description: "Theirs.", question: "Theirs?", enforces: [principle], projects: [`not-${library.name}`] });
    const brief = await (await openReviews(storytree)).brief(library, increment, DIFF);

    assert.deepEqual(brief.checks.map(({ id }) => id), [...checks, ours.id].sort());
  });
});

test("15.1 · the branch's diff is read against the default branch origin names, as in a user's project whose origin calls it master", async () => {
  const dir = branchCheckout("master");
  try {
    const changed = branchDiff(dir).split("\n").filter((line) => /^[+-](?![+-])/.test(line));
    assert.deepEqual(changed, ["+export const b = 2;"]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.4 · a contract the increment rewords pending its merge is briefed once, in its pending text, and one it retires pending its merge is listed once, as retired and not answered", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    await library.advanceIncrement(increment, "active");
    await library.pendChange(increment, { record: contracts[0]!, fields: { title: "1.1 · A bad email is refused, saying why", description: null } });
    await library.pendChange(increment, { record: contracts[1]!, retire: "overtaken by 1.1" });
    const reviews = await openReviews(storytree);
    const brief = await reviews.brief(library, increment, DIFF);

    assert.deepEqual(brief.contracts.map(({ capability: _, ...contract }) => contract), [{ id: contracts[0], title: "1.1 · A bad email is refused, saying why", pending: true }]);
    assert.deepEqual(brief.retired, [{ id: contracts[1], title: "1.2 · A good email is kept", reason: "overtaken by 1.1", capability }]);
    const text = briefText(brief);
    assert.match(text, /1\.1 · A bad email is refused, saying why/);
    assert.doesNotMatch(text, /No @, no account\./);
    assert.match(text, new RegExp(`${contracts[1]}  1\\.2 · A good email is kept\\n    retired by this change, pending its merge: overtaken by 1\\.1`));
    assert.equal(text.split(contracts[0]!).length - 1, 1, "a reworded contract appears once, by its pending wording");
    assert.equal(text.split(contracts[1]!).length - 1, 1, "a retired contract appears once, as retired");
    assert.doesNotMatch(text, /1\.1 · A bad email is refused\n/);

    await assert.rejects(reviews.take(library.name, increment, clean(checks, contracts)), new RegExp(`contract ${contracts[1]} is not in the brief`));
    await reviews.take(library.name, increment, clean(checks, [contracts[0]!]));
  });
});

test("15.28 · a contract a split increment it is linked with now names in its links is that one's to judge: left out of this brief, listed as handed, and a finding on it stops standing here; once that increment closes it is judged here again", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, { ...clean(checks, [contracts[0]!]), contracts: [{ contract: contracts[0]!, met: true, touched: false }, { contract: contracts[1]!, met: false, why: "a good email is lost" }] });
    assert.deepEqual(await reviews.unmet(library, increment), [{ contract: contracts[1], why: "a good email is lost" }]);

    const split = await library.addIncrement({ arc, title: "Good email kept", objective: "Keep a good email", body: "Split from the email form.", capabilities: [capability], links: [increment, contracts[1]!], waits: [{ on: increment, reason: "split from it" }] });
    await library.addIncrement({ arc, title: "Unrelated", objective: "Something else", body: "Cites 1.1.", capabilities: [], links: [contracts[0]!] });
    assert.deepEqual(await reviews.unmet(library, increment), []);
    const brief = await reviews.brief(library, increment, DIFF);
    assert.deepEqual(brief.contracts.map(({ id }) => id), [contracts[0]], "a contract an unrelated increment cites is still judged here");
    assert.deepEqual(brief.handed, [{ id: contracts[1], title: "1.2 · A good email is kept", to: split.id }]);
    assert.match(briefText(brief), new RegExp(`${contracts[1]}  1\\.2 · A good email is kept\\n    handed to ${split.id}, which judges it`));
    await assert.rejects(reviews.take(library.name, increment, clean(checks, contracts, {}, 2)), new RegExp(`contract ${contracts[1]} is not in the brief`));
    await reviews.take(library.name, increment, clean(checks, [contracts[0]!], {}, 2));

    await library.closeIncrement(split.id, { disposition: "withdrawn", note: "folded back" });
    assert.deepEqual((await reviews.brief(library, increment, DIFF)).contracts.map(({ id }) => id), contracts);

    const named = await library.addIncrement({ arc, title: "Both emails", objective: "Keep both", body: "Split from the email form.", capabilities: [capability], links: [contracts[0]!, contracts[1]!], waits: [{ on: increment, reason: "split from it" }] });
    await library.editIncrement(increment, { links: [named.id, contracts[0]!] });
    const again = await reviews.brief(library, increment, DIFF);
    assert.deepEqual(again.contracts.map(({ id }) => id), [contracts[0]]);
    assert.deepEqual(again.handed, [{ id: contracts[1], title: "1.2 · A good email is kept", to: named.id }]);
  });
});

test("15.28 · a covering-test hit on a contract a linked split increment now names stops standing here, and a fourth brief is not refused for it", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, DIFF);
    const taken = await reviews.take(library.name, increment, { ...clean(checks, [contracts[0]!]), contracts: [{ contract: contracts[0]!, met: true, touched: true, test: `${COVERING} › 1.1 · a bad email is refused` }, { contract: contracts[1]!, met: true, touched: true, at: { file: "packages/library/src/a.ts", line: 1 } }] });
    assert.deepEqual(taken.standing.map(({ check, found }) => ({ check, found })), [{ check: COVERING_TEST, found: `contract ${contracts[1]} (1.2 · A good email is kept): the change touches it and no test covers the changed behaviour; add one` }]);

    await library.addIncrement({ arc, title: "Good email kept", objective: "Keep a good email", body: "Split from the email form.", capabilities: [capability], links: [increment, contracts[1]!], waits: [{ on: increment, reason: "split from it" }] });
    assert.deepEqual((await standingOf(reviews, library, increment)).standing, []);
    for (let iteration = 2; iteration <= REVIEW_LIMIT; iteration += 1) {
      assert.equal((await reviews.brief(library, increment, DIFF)).iteration, iteration);
      await reviews.take(library.name, increment, clean(checks, [contracts[0]!], {}, iteration));
    }
    assert.equal((await reviews.brief(library, increment, DIFF)).iteration, REVIEW_LIMIT + 1);
  });
});

test("15.10 · a plan-only change, whose diff touches no file, gets a brief listing its pending plan changes, and its return is taken; one with neither a diff nor a pending change is refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await assert.rejects(reviews.brief(library, increment, ""), /The diff touches no file/);

    await library.advanceIncrement(increment, "active");
    await library.pendChange(increment, { record: capability, fields: { description: "Refuses a bad email, saying why." } });
    await library.pendChange(increment, { record: contracts[0]!, fields: { title: "1.1 · A bad email is refused, saying why" } });
    await library.pendChange(increment, { record: contracts[1]!, retire: "overtaken by 1.1" });
    const brief = await reviews.brief(library, increment, "");

    assert.deepEqual(brief.packages, ["plan"]);
    assert.deepEqual(brief.plan, [
      { record: capability, type: "capability", title: "1 · Email form", after: { description: "Refuses a bad email, saying why." } },
      { record: contracts[0], type: "contract", title: "1.1 · A bad email is refused", after: { title: "1.1 · A bad email is refused, saying why" } },
      { record: contracts[1], type: "contract", title: "1.2 · A good email is kept", retire: "overtaken by 1.1" },
    ]);
    const text = briefText(brief);
    assert.match(text, new RegExp(`Pending plan changes \\(1\\)[^]*${capability}  capability  1 · Email form\\n    becomes: \\{"description":"Refuses a bad email, saying why\\."\\}`));
    assert.match(text, new RegExp(`${contracts[0]}  1\\.1 · A bad email is refused, saying why  \\(as this change rewords it, pending its merge\\)`));
    assert.match(text, new RegExp(`${contracts[1]}  1\\.2 · A good email is kept\\n    retired by this change, pending its merge: overtaken by 1\\.1`));
    assert.match(text, /The diff touches no file: the change under review is its pending plan changes\./);

    const taken = await reviews.take(library.name, increment, clean(checks, [contracts[0]!], { [checks[0]!]: [{ file: contracts[1]!, line: 1, found: "retired while its test still runs" }] }));
    assert.deepEqual(taken.hits.map(({ check, file }) => ({ check, file })), [{ check: checks[0], file: contracts[1] }]);
  });
});

test("15.22 · a change whose substance is a library record its sessions wrote since claiming it is briefed on that record, in the package `library`, whose diff touches no file, and a hit naming the record is taken; one written before the claim, or by another writer, is not listed", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const steps = { statement: "Tidy the notes.", trigger: "A note is written.", steps: "Merge duplicates.", surfaces: "The library.", failureModes: "A note lost." };
    const earlier = await library.writeKnowledge("process", { title: "Before the claim", description: "Written earlier.", ...steps }, { actor: "session:S" });
    const from = new Date().toISOString();
    await assert.rejects(reviews.brief(library, increment, "", undefined, undefined, [], [{ actor: "session:S", from }]), /The diff touches no file/, "nothing written since the claim: refused as before");

    const process = await library.writeKnowledge("process", { title: "Manager: sweep stale claims", description: "The two-hourly sweep.", ...steps }, { actor: "session:S" });
    await library.editNote(earlier.id, { statement: "Tidy the notes, then link them." }, { actor: "session:S" });
    await library.writeKnowledge("process", { title: "Someone else's", description: "Another writer's.", ...steps }, { actor: "session:T" });
    await library.advanceIncrement(increment, "active", { actor: "session:S" });
    const brief = await reviews.brief(library, increment, "", undefined, undefined, [], [{ actor: "session:S", from }]);

    assert.deepEqual(brief.packages, ["library"]);
    assert.deepEqual(brief.records?.map(({ record, type, title, action }) => ({ record, type, title, action })), [
      { record: earlier.id, type: "process", title: "Before the claim", action: "updated" },
      { record: process.id, type: "process", title: "Manager: sweep stale claims", action: "created" },
    ].sort((a, b) => a.record.localeCompare(b.record)));
    const text = briefText(brief);
    assert.match(text, new RegExp(`Library records \\(2\\)[^]*${process.id}  process  Manager: sweep stale claims  created\\n    [^\\n]*"statement":"Tidy the notes\\."`));
    assert.match(text, /Tidy the notes, then link them\./);
    assert.doesNotMatch(text, /Someone else's/);
    assert.match(text, /The diff touches no file: the change under review is the library records above\./);

    const taken = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: process.id, line: 1, found: "a step no one can follow" }] }));
    assert.deepEqual(taken.hits.map(({ check, file, package: where }) => ({ check, file, where })), [{ check: checks[0], file: process.id, where: "library" }]);
  });
});

test("15.32 · an increment whose links name a contract marked for agentic user acceptance testing gets a brief with nothing changed, in the package `reading`, driving that contract, and a hit naming it is taken; one whose linked contract a test criterion proves is refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await library.editContract(contracts[1]!, { proof: { by: "test-criterion", reason: "a value" } });
    await library.editIncrement(increment, { links: [contracts[1]!] });
    await assert.rejects(reviews.brief(library, increment, ""), /The diff touches no file/, "a linked contract no agent drives is no reading");

    await library.editContract(contracts[0]!, { proof: { by: "agentic-user-acceptance-testing", reason: "a user reads it on screen" } });
    await library.editIncrement(increment, { links: [contracts[0]!] });
    const brief = await reviews.brief(library, increment, "");

    assert.deepEqual(brief.packages, ["reading"]);
    assert.deepEqual(brief.guardrails, [{ id: contracts[0], on: { id: capability, title: "1 · Email form" }, check: "1.1 · A bad email is refused", needs: ["one where a reader can tell: a bad email is refused"] }]);
    assert.match(briefText(brief), new RegExp(`The diff touches no file: the change under review is the reading of ${contracts[0]}, driven as its guardrail above\\.`));

    const taken = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: contracts[0]!, line: 1, found: "the seed shows no bad email" }] }));
    assert.deepEqual(taken.hits.map(({ file, package: where }) => ({ file, where })), [{ file: contracts[0], where: "reading" }]);
  });
});

test("15.22 · a library record the increment's sessions retired since claiming it is listed as retired, with its retirement reason", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const process = await library.writeKnowledge("process", { title: "Manager: sweep stale claims", description: "The two-hourly sweep.", statement: "Release a quiet claim.", trigger: "Every two hours.", steps: "Release.", surfaces: "Sessions.", failureModes: "A live claim released." });
    const from = new Date().toISOString();
    await library.retire(process.id, "the watcher sweeps them now", { actor: "session:S" });

    const brief = await (await openReviews(storytree)).brief(library, increment, DIFF, undefined, undefined, [], [{ actor: "session:S", from }]);

    assert.deepEqual(brief.records, [{ record: process.id, type: "process", title: "Manager: sweep stale claims", action: "retired", reason: "the watcher sweeps them now" }]);
  });
});

test("15.22 · the brief's tool reads who claimed the increment from the server's activity log and lists the library records they wrote since", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const from = new Date().toISOString();
    const process = await library.writeKnowledge("process", { title: "Manager: sweep stale claims", description: "The two-hourly sweep.", statement: "Release a quiet claim.", trigger: "Every two hours.", steps: "Release.", surfaces: "Sessions.", failureModes: "A live claim released." }, { actor: "session:S" });
    const log = { lines: async (_project: string, filter: { kinds: readonly string[]; where: Record<string, string> }) => (filter.kinds.includes("claimed") && filter.where["increment"] === increment ? [{ session: "S", at: from }] : []) };

    const { text } = await registeredTools().quality_brief!({ increment, diff: DIFF }, { library, storytree, project: library.name, log });
    assert.match(text, new RegExp(`Library records \\(1\\)[^]*${process.id}  process  Manager: sweep stale claims  created`));
  });
});

test("15.5 · the brief lists each contract under its story and capability, so two stories' contracts sharing a number both appear, each with its story, and a named capability with no contracts still shows", async () => {
  await withLibrary(async (library, storytree) => {
    const forest = await library.addStory({ title: "The world" });
    const website = await library.addStory({ title: "The website" });
    const drawing = await library.addCapability({ title: "3 · Drawing", story: forest.id });
    const pages = await library.addCapability({ title: "3 · Pages", story: website.id });
    const empty = await library.addCapability({ title: "4 · Search", story: website.id });
    const tree = await library.addContract({ capability: drawing.id, title: "3.4 · A tree is drawn" });
    const page = await library.addContract({ capability: pages.id, title: "3.4 · A page is served" });
    const arc = await library.createArc({ title: "Both", intent: "Both", endState: "Both", stories: [forest.id, website.id] });
    const increment = await library.addIncrement({ arc: arc.id, title: "Both", objective: "Both", body: "Both", capabilities: [pages.id, drawing.id, empty.id] });
    const brief = await (await openReviews(storytree)).brief(library, increment.id, DIFF);

    assert.deepEqual(brief.contracts.map(({ id, capability }) => ({ id, capability })), [
      { id: page.id, capability: pages.id },
      { id: tree.id, capability: drawing.id },
    ]);
    const text = briefText(brief);
    const section = text.slice(text.indexOf("Contracts ("), text.indexOf("The diff against"));
    assert.match(section, new RegExp(`The world › 3 · Drawing  \\(${drawing.id}\\)\\n    ${tree.id}  3\\.4 · A tree is drawn`));
    assert.match(section, new RegExp(`The website › 3 · Pages  \\(${pages.id}\\)\\n    ${page.id}  3\\.4 · A page is served`));
    assert.match(section, new RegExp(`The website › 4 · Search  \\(${empty.id}\\)\\n    no contracts`));
  });
});

test("15.2 · a return answering every check and contract is taken and its hits recorded; one that leaves one out, answers one the brief did not hold, or places a hit or covering-test line outside its diff is refused naming it and nothing is recorded", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);

    const missing = clean(checks, contracts);
    await assert.rejects(reviews.take(library.name, increment, { ...missing, checks: missing.checks.slice(1) }), new RegExp(checks[0]!));
    await assert.rejects(reviews.take(library.name, increment, { ...missing, contracts: missing.contracts.slice(1) }), new RegExp(contracts[0]!));
    await assert.rejects(reviews.take(library.name, increment, { ...missing, contracts: [...missing.contracts, { contract: "contract_000000000000", met: true }] }), /contract_000000000000/);
    await assert.rejects(reviews.take(library.name, increment, { ...missing, contracts: [{ contract: contracts[0]!, met: false }, ...missing.contracts.slice(1)] }), new RegExp(`${contracts[0]}.*why`));
    await assert.rejects(reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 0, found: "x" }] })), /line/);
    const outside = "packages/forest-world/src/zz-scratch.ts";
    const outsideDiff = (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /zz-scratch\.ts/);
      assert.match(error.message, /diff/i);
      return true;
    };
    await assert.rejects(reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: outside, line: 1, found: "an untracked scratch file" }] })), outsideDiff);
    const covering = clean(checks, contracts);
    await assert.rejects(reviews.take(library.name, increment, { ...covering, contracts: [{ contract: contracts[0]!, met: true, touched: true, at: { file: outside, line: 1 } }, ...covering.contracts.slice(1)] }), outsideDiff);
    assert.deepEqual(await ledger.rows(library.name), { runs: [], hits: [] });

    const taken = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "2 * BASE is the code's own formula" }] }));
    assert.equal(taken.review, `${increment}#1`);
    assert.deepEqual(taken.hits.map(({ check, package: pkg, file, line, found }) => ({ check, package: pkg, file, line, found })), [
      { check: checks[0], package: "forest-world", file: "packages/forest-world/src/camera.test.ts", line: 2, found: "2 * BASE is the code's own formula" },
    ]);
    const rows = await ledger.rows(library.name);
    assert.equal(rows.runs.length, 6, "two checks and the covering-test check, in each of the two packages");
    assert.equal(rows.hits.length, 1);
    await assert.rejects(reviews.take(library.name, increment, clean(checks, contracts)), /no brief/);
  });
});

test("15.2 · a check answered unverified with why it could not be run is taken; one with a blank reason, unverified beside tripped or a hit, or neither tripped nor unverified is refused naming the check, by the API and the quality_take tool, in a plan return too, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const brief = await reviews.brief(library, increment, DIFF);
    const whole = clean(checks, contracts);
    const answering = (answer: object): ReviewReturn => ({ ...whole, checks: [{ check: checks[0]!, ...answer } as never, ...whole.checks.slice(1)] });
    const refusedNaming = (check: string) => (error: unknown) => error instanceof Error && /refused/.test(error.message) && error.message.includes(check);
    const why = "the seeded Postgres would not start";
    const hit = { file: COVERING, line: 2, found: "a tautology" };
    const bad = [
      { unverified: "" },
      { unverified: "   " },
      { tripped: false, unverified: why },
      { tripped: true, hits: [hit], unverified: why },
      { hits: [hit], unverified: why },
      {},
    ];
    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<unknown>> = {};
    const inputs: Record<string, { parse(args: object): object }> = {};
    qualityTools().registerTools!((name, _description, input, act) => { tools[name] = act as never; inputs[name] = input as never; });
    const throughTool = async (review: ReviewReturn) => tools.quality_take!(inputs.quality_take!.parse({ increment, return: review }), { library, storytree, project: library.name });

    for (const answer of [...bad, { unverified: true }]) await assert.rejects(reviews.take(library.name, increment, answering(answer)), refusedNaming(checks[0]!), JSON.stringify(answer));
    for (const answer of bad) await assert.rejects(throughTool(answering(answer)), refusedNaming(checks[0]!), `the tool: ${JSON.stringify(answer)}`);
    assert.deepEqual(await ledger.rows(library.name), { runs: [], hits: [] });

    const taken = await reviews.take(library.name, increment, unverifying(whole, { [checks[0]!]: why }));
    assert.deepEqual(taken.unverified.map(({ check, title, why }) => ({ check, title, why })), [{ check: checks[0], title: brief.checks.find(({ id }) => id === checks[0])!.title, why }]);
    assert.deepEqual(taken.hits, []);

    const change = qa.sliceChange(increment, "plan");
    const planned = planReturn(await reviews.brief(library, change, ""));
    const planAnswering = (answer: object): ReviewReturn => ({ ...planned, checks: planned.checks.map((one) => (one.check === "plan-done" ? ({ check: "plan-done", ...answer } as never) : one)) });
    for (const answer of [{ unverified: " " }, { tripped: false, unverified: why }, {}]) await assert.rejects(reviews.take(library.name, change, planAnswering(answer)), refusedNaming("plan-done"), `the plan: ${JSON.stringify(answer)}`);
    assert.deepEqual((await reviews.take(library.name, change, planAnswering({ unverified: why }))).unverified.map(({ check, why }) => ({ check, why })), [{ check: "plan-done", why }]);
  });
});

test("15.23 · a check's answer may name places without tripping it; the take prints them under their check and records no hit, and refuses a named place with no file, line or words", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);

    const naming = (named: { file: string; line: number; found: string }[]): ReviewReturn => {
      const review = clean(checks, contracts);
      return { ...review, checks: review.checks.map((answer) => (answer.check === checks[0] ? { ...answer, named } : answer)) };
    };
    await assert.rejects(reviews.take(library.name, increment, naming([{ file: "packages/library/src/a.ts", line: 0, found: "x" }])), new RegExp(`${checks[0]}.*line`));
    await assert.rejects(reviews.take(library.name, increment, naming([{ file: "packages/library/src/a.ts", line: 1, found: " " }])), new RegExp(`${checks[0]}.*does not say`));
    assert.deepEqual(await ledger.rows(library.name), { runs: [], hits: [] });

    const taken = await reviews.take(library.name, increment, naming([{ file: "packages/library/src/a.ts", line: 1, found: "a constant passed straight through, run by 1.2 · A good email is kept" }]));
    assert.deepEqual(taken.hits, []);
    const text = takenText(taken);
    assert.match(text, new RegExp(`named by ${checks[0]}, not a finding:\\n  packages/library/src/a\\.ts:1  a constant passed straight through, run by 1\\.2 · A good email is kept`));
    assert.match(text, /ready for the gate/);
  });
});

test("15.9 · a return names the review it answers, and take refuses one naming another review, such as a return left from an earlier review, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const file = "packages/forest-world/src/camera.test.ts";
    assert.match(briefText(await reviews.brief(library, increment, DIFF)), /"review": 1/);
    const first = { ...clean(checks, contracts, {}, 1), contracts: [{ contract: contracts[0]!, met: false, why: "a bad email is kept" }, { contract: contracts[1]!, met: true, touched: false }] };
    await reviews.take(library.name, increment, first);

    const second = await reviews.brief(library, increment, DIFF);
    assert.match(briefText(second), /"review": 2/);
    const before = await ledger.rows(library.name);
    await assert.rejects(reviews.take(library.name, increment, first), /review 1.*review 2/);
    const { review: _unnamed, ...unnamed } = clean(checks, contracts, {}, 2);
    await assert.rejects(reviews.take(library.name, increment, unnamed as ReviewReturn), /names no review.*review 2/);
    assert.deepEqual(await ledger.rows(library.name), before);
    assert.deepEqual(await reviews.unmet(library, increment), [{ contract: contracts[0], why: "a bad email is kept" }]);

    const taken = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "a" }] }, 2));
    assert.equal(taken.review, `${increment}#2`);
    assert.deepEqual(await reviews.unmet(library, increment), []);
  });
});

test("15.30 · a return repeating word for word one taken for an earlier review, its review number aside, with a hit of that review answered fixed since, is refused as left from that review, recording nothing; a repeat with no fixed hit in it is taken", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const moved = `${DIFF}\n+export const b = 2;`;
    await reviews.brief(library, increment, DIFF);
    const first = clean(checks, contracts, { [checks[0]!]: [{ file: "packages/forest-world/src/camera.test.ts", line: 2, found: "2 * BASE is the code's own formula" }] }, 1);
    const [hit] = (await reviews.take(library.name, increment, first)).hits;

    await reviews.brief(library, increment, moved);
    await reviews.take(library.name, increment, { ...first, review: 2 });

    await ledger.answer(library.name, hit!.id, { answer: "fixed" });
    await reviews.brief(library, increment, `${moved}\n+export const c = 3;`);
    const before = await ledger.rows(library.name);
    await assert.rejects(reviews.take(library.name, increment, { ...first, review: 3 }), /review 1's return word for word, hits already answered fixed/);
    assert.deepEqual(await ledger.rows(library.name), before);
  });
});

test("15.30 · two clean returns in a row, word for word the same, are both taken", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts, {}, 1));
    await reviews.brief(library, increment, `${DIFF}\n+export const b = 2;`);
    assert.equal((await reviews.take(library.name, increment, clean(checks, contracts, {}, 2))).review, `${increment}#2`);
  });
});

function registeredTools() {
  type Call = { library: Library; storytree: unknown; project: string; log?: unknown; folder?: string };
  const tools: Record<string, (args: object, call: Call) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
  qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
  return tools;
}

function pinFactory(t: TestContext, folder?: string): void {
  const empty = folder === undefined ? mkdtempSync(join(tmpdir(), "qa-no-factory-")) : undefined;
  const ambient = process.env.STORYTREE_FACTORY;
  process.env.STORYTREE_FACTORY = folder ?? empty;
  t.after(async () => {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
    if (empty !== undefined) await removeTemp(empty);
  });
}

test("15.6 · the diff read from a worktree holds its uncommitted edits and tracked new files, but not untracked or ignored files; a folder with no default branch is read against its commit", async () => {
  for (const origin of [true, false]) {
    const dir = mkdtempSync(join(tmpdir(), "qa-uncommitted-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
      git("init", "-q");
      mkdirSync(join(dir, "src/pages"), { recursive: true });
      writeFileSync(join(dir, "src/app.ts"), "export const app = 1;\n");
      writeFileSync(join(dir, ".gitignore"), "*.log\n");
      git("add", ".");
      git("commit", "-qm", "imported");
      if (origin) git("update-ref", "refs/remotes/origin/main", "HEAD");
      writeFileSync(join(dir, "src/app.ts"), "export const app = 2;\n");
      writeFileSync(join(dir, "src/pages/new.ts"), "export const page = 1;\n");
      git("add", "--", "src/pages/new.ts");
      writeFileSync(join(dir, "src/zz-scratch.ts"), "export const scratch = 1;\n");
      writeFileSync(join(dir, "debug.log"), "noise\n");

      const diff = branchDiff(dir);
      const changed = diff.split("\n").filter((line) => /^[+-](?![+-])/.test(line)).sort();
      assert.deepEqual(changed, ["+export const app = 2;", "+export const page = 1;", "-export const app = 1;"], origin ? "against origin/main" : "against the folder's commit");
      assert.match(diff, /^diff --git a\/src\/pages\/new\.ts b\/src\/pages\/new\.ts$/m, "a tracked new file is named as the brief's packages read it");
      assert.doesNotMatch(diff, /zz-scratch|debug\.log/);
      const worktree = worktreeChange(dir);
      assert.ok(worktree.mark);
      assert.equal(worktree.since(worktree.mark), diff, "the next brief's incremental diff has the same tracked work and no untracked scratch");
    } finally {
      await removeTemp(dir);
    }
  }
});

function localCheckout(trunk: string, configured: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-local-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  git("init", "-q", "-b", trunk);
  if (configured) git("config", "init.defaultBranch", trunk);
  mkdirSync(join(dir, "packages/library/src"), { recursive: true });
  writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "feature");
  writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\nexport const b = 2;\n");
  git("commit", "-qam", "change");
  return dir;
}

test("15.7 · in a repository with no origin/main the brief's diff is read against the local default branch (init.defaultBranch, else main, else master), and the brief says so", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const tools = registeredTools();
    const call = { library, storytree, project: library.name };
    for (const [trunk, configured] of [["trunk", true], ["master", false]] as const) {
      const dir = localCheckout(trunk, configured);
      try {
        const changed = branchDiff(dir).split("\n").filter((line) => /^[+-](?![+-])/.test(line));
        assert.deepEqual(changed, ["+export const b = 2;"], `the branch's commit is in the diff against ${trunk}`);
        const read = await tools.quality_brief!({ increment, worktree: dir }, call);
        assert.deepEqual((read.data!.brief as { base?: unknown }).base, { ref: trunk, local: true });
        assert.match(read.text, new RegExp(`^The diff against ${trunk}, this repository's own default branch: it has no origin/main\\.$`, "m"));
      } finally {
        await removeTemp(dir);
      }
    }
  });
});

test("15.8 · the change is read from the worktree on the increment's claimed branch wherever the brief runs, and a brief is refused naming the branch when no worktree is on it", async () => {
  const dir = branchCheckout();
  const worktree = join(mkdtempSync(join(tmpdir(), "qa-claimed-")), "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    git(dir, "worktree", "add", "-q", "-b", "feature", worktree, "origin/main");
    writeFileSync(join(worktree, "packages/library/src/a.ts"), "export const a = 1;\nexport const c = 3;\n");
    git(worktree, "commit", "-qam", "the increment's change");
    mkdirSync(join(dir, "tmp"));
    writeFileSync(join(dir, "tmp/stray.txt"), "not the change\n");

    const folder = changeFolder(dir, "feature");
    assert.equal(realpathSync.native(folder), realpathSync.native(worktree));
    const changed = branchDiff(folder).split("\n").filter((line) => /^[+-](?![+-])/.test(line));
    assert.deepEqual(changed, ["+export const c = 3;"]);
    assert.equal(realpathSync.native(changeFolder(worktree, "feature")), realpathSync.native(worktree));
    assert.equal(changeFolder(dir, undefined), dir, "with no claimed branch the folder it runs in is read");
    assert.throws(() => changeFolder(dir, "gone"), /branch gone/);
  } finally {
    await removeTemp(dir);
    await removeTemp(join(worktree, ".."));
  }
});

test("15.8 · a brief run from a worktree whose generic claimed branch was renamed to name the increment reads that worktree", async () => {
  const dir = branchCheckout();
  const worktree = join(mkdtempSync(join(tmpdir(), "qa-renamed-")), "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    git(dir, "worktree", "add", "-q", "-b", "work", worktree, "origin/main");
    git(worktree, "branch", "-m", "claude/increment-0123456789ab-x");
    assert.equal(realpathSync.native(changeFolder(worktree, "work", "increment_0123456789ab")), realpathSync.native(worktree));
    assert.throws(() => changeFolder(worktree, "work", "increment_ba9876543210"), /branch work/, "another increment's renamed branch is still refused");
  } finally {
    await removeTemp(dir);
    await removeTemp(join(worktree, ".."));
  }
});

test("15.8 · a brief run from a worktree on another of the increment's branches reads that worktree, and one on another increment's branch is still refused", async () => {
  const dir = branchCheckout();
  const worktree = join(mkdtempSync(join(tmpdir(), "qa-second-")), "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    git(dir, "worktree", "add", "-q", "-b", "claude/increment-6fe6450f6609-arcs", worktree, "origin/main");

    assert.equal(realpathSync.native(changeFolder(worktree, "claude/increment-6fe6450f6609-23254a")), realpathSync.native(worktree));
    assert.throws(() => changeFolder(worktree, "claude/increment-0123456789ab-23254a"), /branch claude\/increment-0123456789ab-23254a/);
  } finally {
    await removeTemp(dir);
    await removeTemp(join(worktree, ".."));
  }
});

test("15.8 · with no claimed branch known, a brief run from the main checkout reads the worktree on the branch carrying the increment's id, its diff that worktree's change, and with no worktree carrying the id the folder it runs in", async () => {
  const dir = branchCheckout();
  const other = join(mkdtempSync(join(tmpdir(), "qa-unclaimed-other-")), "wt");
  const mine = join(mkdtempSync(join(tmpdir(), "qa-unclaimed-mine-")), "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    git(dir, "worktree", "add", "-q", "-b", "claude/increment-ba9876543210-x", other, "origin/main");
    writeFileSync(join(other, "packages/library/src/a.ts"), "export const a = 1;\nexport const d = 4;\n");
    git(other, "commit", "-qam", "another increment's change");
    git(dir, "worktree", "add", "-q", "-b", "claude/increment-0123456789ab-x", mine, "origin/main");
    writeFileSync(join(mine, "packages/library/src/a.ts"), "export const a = 1;\nexport const c = 3;\n");
    git(mine, "commit", "-qam", "the increment's change");
    mkdirSync(join(dir, "tmp"));
    writeFileSync(join(dir, "tmp/stray.txt"), "not the change\n");

    const folder = changeFolder(dir, undefined, "increment_0123456789ab");
    assert.equal(realpathSync.native(folder), realpathSync.native(mine));
    const changed = branchDiff(folder).split("\n").filter((line) => /^[+-](?![+-])/.test(line));
    assert.deepEqual(changed, ["+export const c = 3;"]);
    assert.equal(changeFolder(dir, undefined, "increment_ffffffffffff"), dir, "with no worktree carrying the id the folder it runs in is read");
  } finally {
    await removeTemp(dir);
    await removeTemp(join(other, ".."));
    await removeTemp(join(mine, ".."));
  }
});

test("15.8 · with no claimed branch known and several worktrees on branches carrying the increment's id, the brief is refused naming each of their folders", async () => {
  const dir = branchCheckout();
  const first = mkdtempSync(join(tmpdir(), "qa-several-first-"));
  const second = mkdtempSync(join(tmpdir(), "qa-several-second-"));
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    git(dir, "worktree", "add", "-q", "-b", "claude/increment-0123456789ab-x", join(first, "wt"), "origin/main");
    git(dir, "worktree", "add", "-q", "-b", "claude/increment-0123456789ab-y", join(second, "wt"), "origin/main");

    assert.throws(() => changeFolder(dir, undefined, "increment_0123456789ab"), (error: Error) => {
      assert.ok(error.message.includes(basename(first)), `the refusal names ${first}: ${error.message}`);
      assert.ok(error.message.includes(basename(second)), `the refusal names ${second}: ${error.message}`);
      return true;
    });
  } finally {
    await removeTemp(dir);
    await removeTemp(first);
    await removeTemp(second);
  }
});

test("15.3 · the brief's tool issues the brief given the diff, or reads it from the worktree given, and refuses neither; the take tool takes the same return the loop takes", async (t) => {
  pinFactory(t);
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const tools = registeredTools();
    const call = { library, storytree, project: library.name };

    await assert.rejects(tools.quality_brief!({ increment }, call), /diff.*worktree/);
    const given = await tools.quality_brief!({ increment, diff: DIFF }, call);
    const brief = given.data!.brief as { iteration: number; diff: string; packages: string[]; contracts: { id: string }[] };
    assert.equal(brief.iteration, 1);
    assert.equal(brief.diff, DIFF);
    assert.deepEqual(brief.contracts.map(({ id }) => id), contracts);
    assert.match(given.text, /^Review 1 of change /);
    assert.match(given.text, /1\.1 · A bad email is refused/);

    const dir = branchCheckout();
    try {
      const read = await tools.quality_brief!({ increment, worktree: dir }, call);
      const fromWorktree = read.data!.brief as { diff: string; packages: string[] };
      assert.match(fromWorktree.diff, /^\+export const b = 2;$/m);
      assert.doesNotMatch(fromWorktree.diff, /forest-world/);
      assert.deepEqual(fromWorktree.packages, ["library"]);
    } finally {
      await removeTemp(dir);
    }

    const taken = await tools.quality_take!({ increment, return: clean(checks, contracts, { [checks[0]!]: [{ file: "packages/library/src/a.ts", line: 2, found: "b is new" }] }) }, call);
    assert.match(taken.text, /^Recorded review .*#1: 1 hit\./);
    assert.deepEqual((await (await openLedger(storytree)).rows(library.name)).hits.map(({ check, file, line }) => ({ check, file, line })), [
      { check: checks[0], file: "packages/library/src/a.ts", line: 2 },
    ]);
  });
});

test("15.11 · every change gets the full brief and carries no risk line: a low-tier change read from its worktree, and a diff given by hand", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const low = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual({ hasRisk: "risk" in low, pass: low.pass }, { hasRisk: false, pass: "full" });
      assert.match(briefText(low), /^Full review: read the lines around a hunk/m);
      assert.doesNotMatch(briefText(low), /Light pass|risk line|reads low/, "the rating is switched off (question_0de2b8280384)");
    } finally {
      await removeTemp(dir);
    }

    const written = await reviews.brief(library, increment, DIFF);
    assert.deepEqual({ hasRisk: "risk" in written, pass: written.pass }, { hasRisk: false, pass: "full" });
    assert.match(briefText(written), /^Full review: read the lines around a hunk/m);
    assert.doesNotMatch(briefText(written), /Light pass|reads low/);
  });
});

test("15.12 · the brief lists each change-triggered guardrail of the capabilities the increment names and of their story, the story's once, and not a release-triggered one or another story's", async () => {
  await withLibrary(async (library, storytree) => {
    const story = await library.addStory({ title: "Desktop app", guardrails: [{ check: "Drive the real app from seeded fixtures", trigger: "change" }, { check: "Fresh-install sweep", trigger: "release" }] });
    const screen = await library.addCapability({ title: "1 · Story panel", story: story.id, guardrails: [{ check: "Open the panel on a seeded story", trigger: "change" }] });
    const menu = await library.addCapability({ title: "2 · Menu", story: story.id });
    const other = await library.addStory({ title: "Website", guardrails: [{ check: "Drive the built website", trigger: "change" }] });
    const arc = await library.createArc({ title: "Panel", intent: "Show the panel", endState: "It shows", stories: [story.id, other.id] });
    const increment = await library.addIncrement({ arc: arc.id, title: "Panel", objective: "Build it", body: "Build it", capabilities: [screen.id, menu.id] });

    const brief = await (await openReviews(storytree)).brief(library, increment.id, DIFF);

    assert.deepEqual(brief.guardrails, [
      { id: `${story.id}#1`, on: { id: story.id, title: "Desktop app" }, check: "Drive the real app from seeded fixtures", needs: ["one where a reader can tell: drive the real app from seeded fixtures"] },
      { id: `${screen.id}#1`, on: { id: screen.id, title: "1 · Story panel" }, check: "Open the panel on a seeded story", needs: ["one where a reader can tell: open the panel on a seeded story"] },
    ]);
    assert.match(briefText(brief), new RegExp(`Guardrails \\(2\\)[^]*${story.id}#1  Desktop app\\n    Drive the real app from seeded fixtures`));
  });
});

test("15.12 · a change-triggered guardrail that only the increment's pending plan changes give a capability it names is briefed as a drive", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    await library.advanceIncrement(increment, "active");
    await library.pendChange(increment, { record: capability, fields: { guardrails: [{ check: "Open the form on a seeded visitor", trigger: "change" }] } });

    const brief = await (await openReviews(storytree)).brief(library, increment, DIFF);

    assert.deepEqual(brief.guardrails, [{ id: `${capability}#1`, on: { id: capability, title: "1 · Email form" }, check: "Open the form on a seeded visitor", needs: ["one where a reader can tell: open the form on a seeded visitor"] }]);
  });
});

test("15.12 · a contract the increment names that is marked for agentic user acceptance testing is briefed as a drive, under its capability; one proved by a test criterion is not", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts } = await plan(library);
    await library.editContract(contracts[0]!, { proof: { by: "agentic-user-acceptance-testing", reason: "a user reads it on screen" } });
    await library.editContract(contracts[1]!, { proof: { by: "test-criterion", reason: "a value" } });

    const brief = await (await openReviews(storytree)).brief(library, increment, DIFF);

    assert.deepEqual(brief.guardrails, [{ id: contracts[0], on: { id: capability, title: "1 · Email form" }, check: "1.1 · A bad email is refused", needs: ["one where a reader can tell: a bad email is refused"] }]);
  });
});

async function driveStory(library: Library) {
  const story = await library.addStory({ title: "Reviewing", guardrails: [{ check: "Drive the whole reviewing app", trigger: "change" }] });
  const panel = await library.addCapability({ title: "1 · Panel", story: story.id, guardrails: [{ check: "Open the panel on a seeded change", trigger: "change" }] });
  const menu = await library.addCapability({ title: "2 · Menu", story: story.id });
  const marked = await library.addContract({ capability: menu.id, title: "2.1 · The menu lists each action" });
  await library.editContract(marked.id, { proof: { by: "agentic-user-acceptance-testing", reason: "a user reads it on screen" } });
  const arc = await library.createArc({ title: "Reviewing", intent: "Show it", endState: "It shows", stories: [story.id] });
  const increment = await library.addIncrement({ arc: arc.id, title: "Panel and menu", objective: "Build both", body: "Build both", capabilities: [panel.id, menu.id] });
  return { story, panel, menu, marked, increment: increment.id };
}

function driveCheckout(changed: Record<string, string>, based: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-drives-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  const put = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
  };
  git("init", "-q");
  put({
    "packages/reviewing/src/panel/capability.json": JSON.stringify({ capability: "1 · Panel" }),
    "packages/reviewing/src/panel/open.ts": "export const open = 1;\n",
    "packages/reviewing/src/menu/capability.json": JSON.stringify({ capability: "2 · Menu" }),
    "packages/reviewing/src/menu/list.ts": "export const list = 1;\n",
    ...based,
  });
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  put(changed);
  git("add", ".");
  git("commit", "-qm", "change");
  return dir;
}

test("15.46 · a branch that changes only a test file of a capability briefs none of that capability's drives, nor its story's, and one that also changes a source file of it briefs its drives and its story's, not another named capability's", async () => {
  await withLibrary(async (library, storytree) => {
    const { story, panel, marked, increment } = await driveStory(library);
    const reviews = await openReviews(storytree);
    const tested = driveCheckout({ "packages/reviewing/src/panel/open.test.ts": "import \"./open.js\";\n" });
    const sourced = driveCheckout({ "packages/reviewing/src/panel/open.test.ts": "import \"./open.js\";\n", "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" });
    try {
      assert.equal((await reviews.brief(library, increment, worktreeChange(tested))).guardrails, undefined);
      const brief = await reviews.brief(library, increment, worktreeChange(sourced));
      assert.deepEqual((brief.guardrails ?? []).map(({ id }) => id), [`${story.id}#1`, `${panel.id}#1`]);
      assert.ok(!(brief.guardrails ?? []).some(({ id }) => id === marked.id));
    } finally {
      await removeTemp(tested);
      await removeTemp(sourced);
    }
  });
});

test("15.46 · a branch that changes a source file of the capability with a drive marked for agentic user acceptance testing briefs that drive, and a diff given by hand that changes only a test file briefs no drive", async () => {
  await withLibrary(async (library, storytree) => {
    const { marked, increment } = await driveStory(library);
    const reviews = await openReviews(storytree);
    const sourced = driveCheckout({ "packages/reviewing/src/menu/list.ts": "export const list = 2;\n" });
    try {
      const brief = await reviews.brief(library, increment, worktreeChange(sourced));
      assert.ok((brief.guardrails ?? []).some(({ id }) => id === marked.id));
    } finally {
      await removeTemp(sourced);
    }
    const given = ["diff --git a/packages/reviewing/src/menu/list.test.ts b/packages/reviewing/src/menu/list.test.ts", "+assert.equal(list, 1);"].join("\n");
    assert.equal((await reviews.brief(library, increment, given)).guardrails, undefined);
  });
});

const BILLED = "Drive a live Claude Code session. Subscription-billed: run once, as the final proof.";
const OTHER_PLATFORM = process.platform === "win32" ? "linux" : "win32";

const GATED_BASE = [
  "export function open(): number {",
  `  if (process.platform === "${OTHER_PLATFORM}") restrict([1]);`,
  "  return 1;",
  "}",
  "function restrict(entries: number[]): void {",
  "  entries.push(1);",
  "}",
  "",
].join("\n");

const GATED_EDIT = GATED_BASE.replace("  entries.push(1);", "  entries.push(1, 2, 3);");

const FAILING_BASE = [
  "export function run(): number {",
  "  const ran = { status: 0 };",
  "  if (ran.status !== 0) throw new Error(\"run failed\");",
  "  return ran.status;",
  "}",
  "",
].join("\n");

const FAILING_EDIT = [
  "export function run(): number {",
  "  const started = Date.now();",
  "  const ran = { status: 0 };",
  "  if (ran.status !== 0) {",
  "    const how = `exited with status ${ran.status}`;",
  "    throw new Error(`run failed: ${how} after ${Date.now() - started} ms`);",
  "  }",
  "  return ran.status;",
  "}",
  "",
].join("\n");

function shapedCheckout(base: string, changed: string): string {
  const file = "packages/reviewing/src/panel/shaped.ts";
  return driveCheckout({ [file]: changed }, { [file]: base });
}

async function billedStory(library: Library) {
  const drive = await driveStory(library);
  await library.editCapability(drive.panel.id, { guardrails: [{ check: "Open the panel on a seeded change", trigger: "change" }, { check: BILLED, trigger: "change" }] });
  return drive;
}

test("15.51 · a change that edits only the body of a function called only under another platform's process.platform check lists none of the capability's drives, nor its story's", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await billedStory(library);
    const dir = shapedCheckout(GATED_BASE, GATED_EDIT);
    try {
      const brief = await (await openReviews(storytree)).brief(library, increment, worktreeChange(dir));
      assert.deepEqual((brief.guardrails ?? []).map(({ id }) => id), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.51 · a change whose every changed line sits on a failure path lists the capability's drives and its story's except the one whose check says Subscription-billed", async () => {
  await withLibrary(async (library, storytree) => {
    const { story, panel, increment } = await billedStory(library);
    const dir = shapedCheckout(FAILING_BASE, FAILING_EDIT);
    try {
      const brief = await (await openReviews(storytree)).brief(library, increment, worktreeChange(dir));
      assert.deepEqual((brief.guardrails ?? []).map(({ id }) => id), [`${story.id}#1`, `${panel.id}#1`]);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.51 · a changed line on an ordinary path lists every drive, the subscription-billed one too, alone or beside lines on a platform branch and a failure path", async () => {
  await withLibrary(async (library, storytree) => {
    const { story, panel, increment } = await billedStory(library);
    const every = [`${story.id}#1`, `${panel.id}#1`, `${panel.id}#2`];
    const ordinary = shapedCheckout(FAILING_BASE, FAILING_BASE.replace("return ran.status;", "return ran.status + 1;"));
    const mixed = shapedCheckout(`${GATED_BASE}${FAILING_BASE}`, `${GATED_EDIT}${FAILING_EDIT}`.replace("  return ran.status;", "  return ran.status + 1;"));
    try {
      const reviews = await openReviews(storytree);
      assert.deepEqual(((await reviews.brief(library, increment, worktreeChange(ordinary))).guardrails ?? []).map(({ id }) => id), every);
      assert.deepEqual(((await reviews.brief(library, increment, worktreeChange(mixed))).guardrails ?? []).map(({ id }) => id), every);
    } finally {
      await removeTemp(ordinary);
      await removeTemp(mixed);
    }
  });
});

const CATCHING_BASE = [
  "export function run(): number {",
  "  try {",
  "    return 1;",
  "  } catch (error) {",
  "    return 0;",
  "  }",
  "}",
  "",
].join("\n");

const EXPORTED_BASE = GATED_BASE.replace("function restrict", "export function restrict");
const EXPORTED_CONST_BASE = GATED_BASE.replace("function restrict(entries: number[]): void {\n  entries.push(1);\n}", "export const restrict = (entries: number[]): void => {\n  entries.push(1);\n};");

async function drivesOf(library: Library, storytree: Parameters<typeof openReviews>[0], increment: string, dir: string): Promise<string[]> {
  const brief = await (await openReviews(storytree)).brief(library, increment, worktreeChange(dir));
  return (brief.guardrails ?? []).map(({ id }) => id);
}

test("15.51 · a change that edits only a catch block's body lists the capability's drives and its story's except the subscription-billed one", async () => {
  await withLibrary(async (library, storytree) => {
    const { story, panel, increment } = await billedStory(library);
    const dir = shapedCheckout(CATCHING_BASE, CATCHING_BASE.replace("return 0;", "return -1;"));
    try {
      assert.deepEqual(await drivesOf(library, storytree, increment, dir), [`${story.id}#1`, `${panel.id}#1`]);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.51 · an exported function or constant only called under another platform's check is not taken for that branch's: editing its body lists every drive", async () => {
  await withLibrary(async (library, storytree) => {
    const { story, panel, increment } = await billedStory(library);
    const every = [`${story.id}#1`, `${panel.id}#1`, `${panel.id}#2`];
    const exportedFunction = shapedCheckout(EXPORTED_BASE, EXPORTED_BASE.replace("entries.push(1);", "entries.push(1, 2, 3);"));
    const exportedConst = shapedCheckout(EXPORTED_CONST_BASE, EXPORTED_CONST_BASE.replace("entries.push(1);", "entries.push(1, 2, 3);"));
    try {
      assert.deepEqual(await drivesOf(library, storytree, increment, exportedFunction), every);
      assert.deepEqual(await drivesOf(library, storytree, increment, exportedConst), every);
    } finally {
      await removeTemp(exportedFunction);
      await removeTemp(exportedConst);
    }
  });
});

test("15.51 · a file the brief cannot read and parse on both sides of its diff lists every drive: a new file, a renamed one, a base side that does not parse and a changed side that does not", async () => {
  await withLibrary(async (library, storytree) => {
    const { story, panel, increment } = await billedStory(library);
    const every = [`${story.id}#1`, `${panel.id}#1`, `${panel.id}#2`];
    const gatedOnly = `if (process.platform === "${OTHER_PLATFORM}") {\n  console.log(1);\n}\n`;
    const added = driveCheckout({ "packages/reviewing/src/panel/gated.ts": gatedOnly });
    const renamed = shapedCheckout(GATED_BASE, GATED_EDIT);
    execFileSync("git", ["mv", "packages/reviewing/src/panel/shaped.ts", "packages/reviewing/src/panel/moved.ts"], { cwd: renamed });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "--amend", "--no-edit"], { cwd: renamed });
    const brokenBefore = shapedCheckout(GATED_BASE.replace("entries.push(1);", "entries.push(1;"), GATED_EDIT);
    const brokenAfter = shapedCheckout(GATED_BASE, GATED_EDIT.replace("entries.push(1, 2, 3);", "entries.push(1, 2, 3;"));
    try {
      assert.deepEqual(await drivesOf(library, storytree, increment, added), every);
      assert.deepEqual(await drivesOf(library, storytree, increment, renamed), every);
      assert.deepEqual(await drivesOf(library, storytree, increment, brokenBefore), every);
      assert.deepEqual(await drivesOf(library, storytree, increment, brokenAfter), every);
    } finally {
      await removeTemp(added);
      await removeTemp(renamed);
      await removeTemp(brokenBefore);
      await removeTemp(brokenAfter);
    }
  });
});

const NEGATED_BASE = [
  "export function open(): number {",
  `  if (process.platform !== "${OTHER_PLATFORM}") {`,
  "    return 1;",
  "  } else {",
  "    return 2;",
  "  }",
  "}",
  "",
].join("\n");

const CHAINED_BASE = [
  "export function open(): number {",
  `  if (process.platform === "${OTHER_PLATFORM}") outer();`,
  "  return 1;",
  "}",
  "function inner(): number {",
  "  return 1;",
  "}",
  "function outer(): void {",
  "  inner();",
  "}",
  "",
].join("\n");

test("15.51 · under a check that process.platform is not another platform, the else branch is the unreachable one: editing only it lists none of the drives, and editing only the if branch lists every one", async () => {
  await withLibrary(async (library, storytree) => {
    const { story, panel, increment } = await billedStory(library);
    const every = [`${story.id}#1`, `${panel.id}#1`, `${panel.id}#2`];
    const elseEdit = shapedCheckout(NEGATED_BASE, NEGATED_BASE.replace("return 2;", "return 3;"));
    const ifEdit = shapedCheckout(NEGATED_BASE, NEGATED_BASE.replace("return 1;", "return 4;"));
    try {
      assert.deepEqual(await drivesOf(library, storytree, increment, elseEdit), []);
      assert.deepEqual(await drivesOf(library, storytree, increment, ifEdit), every);
    } finally {
      await removeTemp(elseEdit);
      await removeTemp(ifEdit);
    }
  });
});

test("15.51 · a helper called only by a function that is itself called only under another platform's check, declared above it, is taken for that branch's: editing only the helper lists none of the drives", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await billedStory(library);
    const dir = shapedCheckout(CHAINED_BASE, CHAINED_BASE.replace("  return 1;\n}\nfunction outer", "  return 2;\n}\nfunction outer"));
    try {
      assert.deepEqual(await drivesOf(library, storytree, increment, dir), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.12 · each drive names the pictures its check needs: one for each thing the check's first sentence says, and both ends of a zoom or turn it holds across", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts } = await plan(library);
    await library.editContract(contracts[0]!, {
      title: "1.1 · Each near-side story node shows its name (the default), readable as the globe turns and zooms; a name the window's edge would cut fades. The fading is judged by numbered tests only",
      proof: { by: "agentic-user-acceptance-testing", reason: "a user reads it on screen" },
    });

    const brief = await (await openReviews(storytree)).brief(library, increment, DIFF);
    const [drive] = brief.guardrails!;

    assert.deepEqual(drive!.needs, [
      "one where a reader can tell: each near-side story node shows its name, readable as the globe turns and zooms",
      "one where a reader can tell: a name the window's edge would cut fades",
      "zoomed out, the whole view in the window, and zoomed in close: the check holds as it zooms",
      "turned to a second angle: the check holds as it turns",
    ]);
    assert.match(briefText(brief), /pictures it needs:\n      - one where a reader can tell: each near-side[^]*\n      - zoomed out, the whole view/);
  });
});

test("15.12 · the reviewer drives none of the drives its brief lists: a return answering one is refused naming it, recording nothing, and one leaving them out is taken with each drive shown awaiting its drive agent", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);

    await reviews.brief(library, increment, DIFF);
    const before = await ledger.rows(library.name);
    for (const answer of [{ guardrail, pictures: ["a.png"], trace: "opened the panel" }, { guardrail, fault: "the build broke" }, { guardrail, passed: true, pictures: ["a.png"], trace: "opened the panel" }]) {
      await assert.rejects(reviews.take(library.name, increment, { ...clean(checks, contracts), guardrails: [answer] as never }), new RegExp(`drive ${guardrail} is answered by the reviewer: the reviewer drives none`));
    }
    assert.deepEqual(await ledger.rows(library.name), before);

    const taken = await reviews.take(library.name, increment, clean(checks, contracts));
    assert.deepEqual(taken.failed, []);
    assert.deepEqual(taken.inconclusive, [{ guardrail, why: "awaits its drive agent" }]);
    assert.deepEqual(await reviews.inconclusive(library.name, increment), [{ guardrail, why: "awaits its drive agent" }]);
    assert.match(takenText(taken), new RegExp(`drive-agent[^]*quality drives ${increment}[^]*quality take ${increment} --drives`));
  });
});

test("15.29 · the drive agent's answers are recorded with the review's commit and its own pictures and trace; a fail blocks and counts toward the bound until a later review's drive is judged passed, and an answer with no picture, no trace or a failed one with no why is refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    const answer = (drives: readonly object[], review = 1) => reviews.drove(library.name, increment, { review, drives } as never);

    await assert.rejects(reviews.drives(library.name, increment), /No review of .* has been taken/);
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts));

    const brief = await reviews.drives(library.name, increment);
    assert.equal(brief.review, 1);
    assert.deepEqual(brief.drives, [{ id: guardrail, on: { id: story.story, title: "Visitor can sign up" }, check: "Drive the real app", needs: ["one where a reader can tell: drive the real app"] }]);

    const ok = { guardrail, verdict: "passed", pictures: ["/tmp/qa/a.png"], trace: "/tmp/qa/trace.txt" };
    for (const [drives, review, refusal] of [
      [[ok], 2, /review 2, and the latest review taken is review 1/],
      [[], 1, new RegExp(`drive ${guardrail}[^]*does not answer it`)],
      [[ok, ok], 1, new RegExp(`drive ${guardrail}[^]*2 times`)],
      [[ok, { ...ok, guardrail: "story_other#9" }], 1, /drive story_other#9[^]*not in/],
      [[{ ...ok, verdict: "fine" }], 1, /passed, failed or inconclusive/],
      [[{ ...ok, verdict: "failed" }], 1, new RegExp(`drive ${guardrail}[^]*failed[^]*does not say why`)],
      [[{ ...ok, verdict: "inconclusive", why: " " }], 1, new RegExp(`drive ${guardrail}[^]*inconclusive[^]*does not say why`)],
      [[{ ...ok, pictures: [] }], 1, new RegExp(`drive ${guardrail}[^]*no picture`)],
      [[{ ...ok, pictures: [" "] }], 1, new RegExp(`drive ${guardrail}[^]*no picture`)],
      [[{ ...ok, trace: " " }], 1, new RegExp(`drive ${guardrail}[^]*no (action )?trace`)],
      [[{ guardrail, fault: " " }], 1, new RegExp(`drive ${guardrail}[^]*could not run[^]*why`)],
      [[{ ...ok, fault: "the build broke" }], 1, new RegExp(`drive ${guardrail}[^]*fault`)],
    ] as const) await assert.rejects(answer(drives, review), refusal);

    const done = await answer([{ ...ok, verdict: "failed", why: "the panel is blank" }]);
    assert.equal(done.review, `${increment}#1`);
    assert.deepEqual(done.verdicts, [{ guardrail, verdict: "failed", why: "the panel is blank", evidence: { pictures: ["/tmp/qa/a.png"], trace: "/tmp/qa/trace.txt" } }]);
    await assert.rejects(answer([ok]), /review 1 is already/);
    assert.deepEqual(await reviews.failed(library.name, increment), [{ guardrail, why: "the panel is blank" }]);
    assert.doesNotMatch(standingText([], [], await reviews.failed(library.name, increment)), /ready for the gate/);

    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
    await answer([{ ...ok, verdict: "inconclusive", why: "the picture is cut off" }], 2);
    assert.deepEqual(await reviews.failed(library.name, increment), [{ guardrail, why: "the panel is blank" }]);

    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts, {}, 3));
    await answer([{ ...ok, verdict: "failed", why: "still blank" }], 3);
    await assert.rejects(reviews.brief(library, increment, DIFF), new RegExp(`guardrail ${guardrail} failed: still blank`));
  });
});

test("15.29 · a drive judged passed by a later review clears the fail; a drive judged inconclusive, not yet driven or that could not run is shown on the change and never stands", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }, { check: "Drive the menu", trigger: "change" }] });
    const [panel, menu] = [`${story.story}#1`, `${story.story}#2`];
    const reviews = await openReviews(storytree);
    const ran = (guardrail: string, verdict: string, picture: string, why?: string) => ({ guardrail, verdict, ...(why === undefined ? {} : { why }), pictures: [picture], trace: "t" });
    const drove = (review: number, drives: readonly object[]) => reviews.drove(library.name, increment, { review, drives } as never);
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts));
    await drove(1, [ran(panel, "failed", "a.png", "blank"), ran(menu, "passed", "m.png")]);

    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
    const done = await drove(2, [ran(panel, "passed", "b.png"), { guardrail: menu, fault: "the build broke before the app opened" }]);
    assert.deepEqual(done.verdicts.map(({ guardrail, verdict }) => ({ guardrail, verdict })), [{ guardrail: panel, verdict: "passed" }]);
    assert.deepEqual(done.faults, [{ guardrail: menu, fault: "the build broke before the app opened" }]);
    assert.deepEqual(await reviews.failed(library.name, increment), []);
    const shown = await reviews.inconclusive(library.name, increment);
    assert.deepEqual(shown, [{ guardrail: menu, why: "the build broke before the app opened", fault: true }]);
    const text = standingText([], [], [], shown);
    assert.match(text, /ready for the gate/);
    assert.match(text, new RegExp(`drive ${menu} inconclusive, a harness fault: the build broke before the app opened`));

    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts, {}, 3));
    await drove(3, [ran(panel, "inconclusive", "c.png", "the picture is cut off"), ran(menu, "passed", "n.png")]);
    assert.deepEqual(await reviews.failed(library.name, increment), []);
    assert.deepEqual(await reviews.inconclusive(library.name, increment), [{ guardrail: panel, why: "the picture is cut off" }]);
    await reviews.brief(library, increment, DIFF);
  });
});

test("15.89 · a whole change's brief names each drive its last review taken had judged passed on the commit under review in every checkout, with that review and its pictures, and none judged otherwise, not yet answered or passed on another or an unknown commit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const [panel, menu, search, form] = await drivenStory(library, capability, ["Drive the real app", "Drive the menu", "Drive the search", "Drive the form"]) as [string, string, string, string];
    const reviews = await openReviews(storytree);
    const drove = (review: number, drives: readonly object[]) => reviews.drove(library.name, increment, { review, drives } as never);
    const dir = drivenCheckout();
    const other = branchCheckout();
    try {
      commitLane(other, "otherHalf");
      const briefed = () => reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(other)]);
      const passed = async () => [...((await briefed()).passed ?? [])].sort((a, b) => a.guardrail.localeCompare(b.guardrail));
      assert.deepEqual((await briefed()).guardrails?.map(({ id }) => id), [panel, menu, search, form]);
      await reviews.take(library.name, increment, clean(checks, contracts));
      assert.deepEqual(await passed(), []);

      await drove(1, [judged(panel, "passed", "panel.png"), judged(menu, "failed", "menu.png"), judged(search, "inconclusive", "search.png"), { guardrail: form, fault: "the build broke" }]);
      const second = await briefed();
      assert.deepEqual(second.passed, [{ guardrail: panel, review: 1, pictures: ["panel.png"] }]);
      const text = briefText(second);
      lineNaming(text, panel, "panel.png");
      for (const picture of ["menu.png", "search.png"]) assert.ok(!text.includes(picture), text);

      commitLane(other, "moved");
      assert.deepEqual(await passed(), []);
      assert.ok(!briefText(await briefed()).includes("panel.png"));

      await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
      assert.deepEqual(await passed(), []);

      await drove(2, [judged(panel, "passed", "panel-2.png"), judged(menu, "passed", "menu-2.png"), judged(search, "passed", "search-2.png"), judged(form, "passed", "form-2.png")]);
      assert.deepEqual(await passed(), [panel, menu, search, form].map((guardrail, index) => ({ guardrail, review: 2, pictures: [["panel-2.png", "menu-2.png", "search-2.png", "form-2.png"][index]!] })));

      commitLane(dir, "c");
      assert.deepEqual(await passed(), []);

      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 3));
      await drove(3, [judged(panel, "passed", "panel-3.png"), judged(menu, "passed", "menu-3.png"), judged(search, "passed", "search-3.png"), judged(form, "passed", "form-3.png")]);
      assert.deepEqual((await reviews.brief(library, increment, DIFF)).passed ?? [], []);
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

test("15.90 · a return leaving a check to drives is refused, recording nothing, when drives is empty, names a drive the brief does not list or stands beside a check not answered unverified; one naming a listed drive is taken", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const [panel] = await drivenStory(library, capability, ["Drive the real app"]) as [string];
    const unlisted = `${panel.split("#")[0]}#9`;
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const check = checks[0]!;
    const why = "the app had not been driven yet";
    await reviews.brief(library, increment, DIFF);
    const before = await ledger.rows(library.name);
    const answering = (answer: object) => ({ ...clean(checks, contracts), checks: clean(checks, contracts).checks.map((one) => (one.check === check ? { check, ...answer } : one)) });

    for (const [answer, refusal] of [
      [{ unverified: why, drives: [] }, new RegExp(`check ${check}[^\n]*drives`)],
      [{ unverified: why, drives: [panel, unlisted] }, new RegExp(`check ${check}[^\n]*${unlisted}`)],
      [{ tripped: false, drives: [panel] }, new RegExp(`check ${check}[^\n]*(drives[^\n]*unverified|unverified[^\n]*drives)`)],
    ] as const) await assert.rejects(reviews.take(library.name, increment, answering(answer) as never), refusal);
    assert.deepEqual(await ledger.rows(library.name), before);
    assert.deepEqual(await reviews.unverified(library.name, increment), []);

    const taken = await reviews.take(library.name, increment, answering({ unverified: why, drives: [panel] }) as never);
    assert.deepEqual(taken.unverified.map((one) => [one.check, one.why]), [[check, why]]);
  });
});

test("15.90 · a brief listing drives tells the reviewer a check left unverified may name them under \"drives\"", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    await drivenStory(library, capability, ["Drive the real app"]);
    const reviews = await openReviews(storytree);
    const text = briefText(await reviews.brief(library, increment, DIFF));
    const told = text.split("\n").find((line) => line.includes('"drives"'));
    assert.match(told ?? "", /unverified/, text);
  });
});

test("15.29 · while the latest review's drive awaits its drive agent, standing and the take show it awaiting its drive agent, not an earlier review's fail, which the bound still counts", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts));
    await reviews.drove(library.name, increment, { review: 1, drives: [{ guardrail, verdict: "failed", why: "the panel names merged PR 9", pictures: ["a.png"], trace: "t" }] });

    await reviews.brief(library, increment, DIFF);
    const taken = await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
    assert.deepEqual(taken.failed, []);
    assert.deepEqual(await reviews.failed(library.name, increment), []);
    assert.deepEqual(await reviews.inconclusive(library.name, increment), [{ guardrail, why: "awaits its drive agent" }]);
    const text = standingText([], [], await reviews.failed(library.name, increment), await reviews.inconclusive(library.name, increment));
    assert.doesNotMatch(text, /merged PR 9/);
    assert.match(text, new RegExp(`drive ${guardrail}.*awaits its drive agent`));
    await assert.rejects(reviews.answerOnMain(library.name, increment, { guardrail, pictures: ["m.png"], trace: "t" }), /does not stand failed/);

    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts, {}, 3));
    await assert.rejects(reviews.brief(library, increment, DIFF), new RegExp(`guardrail ${guardrail} failed: the panel names merged PR 9`));
  });
});

test("15.29 · the drive tools give the drive agent a worktree review's drives with its commit and the increment's title and objective, and `quality_take` records its answers with that commit and each drive's evidence", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const dir = branchCheckout();
    try {
      mkdirSync(join(dir, "packages/visitor-can-sign-up/src"), { recursive: true });
      writeFileSync(join(dir, "packages/visitor-can-sign-up/src/form.ts"), "export const form = 1;\n");
      execFileSync("git", ["add", "--", "packages/visitor-can-sign-up/src/form.ts"], { cwd: dir });
      const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
      const reviews = await openReviews(storytree);
      await reviews.brief(library, increment, worktreeChange(dir));
      await reviews.take(library.name, increment, clean(checks, contracts));
      const tools = registeredTools();
      const call = { library, storytree, project: library.name };

      const drives = await tools.quality_drives!({ increment }, call);
      assert.equal((drives.data!["drives"] as { commit: string }).commit, head);
      assert.match(drives.text, new RegExp(`commit ${head.slice(0, 12)}[^]*Email form[^]*Build the email form[^]*${guardrail}[^]*Drive the real app`));
      const answers = { review: 1, drives: [{ guardrail, verdict: "failed", why: "blank", pictures: ["/tmp/qa/a.png"], trace: "/tmp/qa/t.txt" }] };
      const read = await tools.quality_take!({ increment, drives: answers }, call);
      const recorded = read.data!["read"] as { review: string; commit: string; verdicts: unknown };
      assert.deepEqual([recorded.review, recorded.commit], [`${increment}#1`, head]);
      assert.deepEqual(recorded.verdicts, [{ guardrail, verdict: "failed", why: "blank", evidence: { pictures: ["/tmp/qa/a.png"], trace: "/tmp/qa/t.txt" } }]);
      assert.match(read.text, new RegExp(`at commit ${head.slice(0, 12)}:\\n  drive ${guardrail} failed: blank[^]*1 drive[^]*failed[^]*stands`));
    } finally {
      await removeTemp(dir);
    }
  });
});

type Redriven = qa.Read & { readonly earlier?: readonly object[] };
type Answered = Redriven["verdicts"][number] & { readonly at?: string };

async function threeDrives(library: Parameters<typeof plan>[0], storytree: Parameters<typeof openLedger>[0]) {
  const { increment, capability, contracts, checks } = await plan(library);
  const story = (await library.get(capability))!.fields as { story: string };
  await library.editStory(story.story, { guardrails: ["Drive the real app", "Drive the menu", "Drive the search"].map((check) => ({ check, trigger: "change" as const })) });
  const [panel, menu, search] = [`${story.story}#1`, `${story.story}#2`, `${story.story}#3`];
  const reviews = await openReviews(storytree);
  await reviews.brief(library, increment, DIFF);
  await reviews.take(library.name, increment, clean(checks, contracts));
  const ran = (guardrail: string, verdict: string, picture: string, why?: string) => ({ guardrail, verdict, ...(why === undefined ? {} : { why }), pictures: [picture], trace: `trace of ${picture}` });
  const drove = async (drives: readonly object[]) => (await reviews.drove(library.name, increment, { review: 1, drives } as never)) as Redriven;
  const stored = async () => (await (await storytree.ownDatabase(LEDGER_DATABASE)).query<{ iteration: number; reading: Redriven; read_at: Date }>(
    "SELECT iteration, reading, read_at FROM quality_briefs WHERE project = $1 ORDER BY change, iteration", [library.name],
  )).rows;
  const tools = registeredTools();
  const drivesTool = () => tools.quality_drives!({ increment }, { library, storytree, project: library.name });
  return { increment, reviews, panel, menu, search, ran, drove, stored, drivesTool };
}

const kept = (verdict: string, guardrail: string, picture: string, why?: string) => ({ guardrail, verdict, ...(why === undefined ? {} : { why }), evidence: { pictures: [picture], trace: `trace of ${picture}` } });
const sortKey = (entry: object) => {
  const { guardrail, why, fault, evidence } = entry as { guardrail: string; why?: string; fault?: string; evidence?: { pictures: readonly string[] } };
  return [guardrail, why ?? fault ?? "", evidence?.pictures[0] ?? ""].join("\n");
};
const byDrive = <T extends object>(entries: readonly T[]) => [...entries].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
const timeless = (entries: readonly object[]) => byDrive(entries.map((entry) => { const { at: _, ...rest } = entry as { at?: string }; return rest; }));

test("15.67 · once a review's drives are answered, the drives brief lists only the one read inconclusive and the one that could not run, saying nothing of the earlier answers", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, reviews, panel, menu, search, ran, drove, drivesTool } = await threeDrives(library, storytree);
    const first = await reviews.drives(library.name, increment);
    await drove([ran(panel, "passed", "panel.png"), ran(menu, "inconclusive", "menu.png", "the label is cut off"), { guardrail: search, fault: "the build broke" }]);

    const again = await reviews.drives(library.name, increment);
    assert.equal(again.review, 1);
    assert.deepEqual(again.drives, first.drives.filter(({ id }) => id !== panel));
    const tool = await drivesTool();
    assert.match(tool.text, new RegExp(`Drives \\(2\\):[^]*${menu}[^]*${search}`), tool.text);
    assert.doesNotMatch(tool.text, new RegExp(`${panel}|cut off|the build broke|menu\\.png`));
    assert.doesNotMatch(JSON.stringify(tool.data), /cut off|the build broke|menu\.png|panel\.png/);
  });
});

test("15.67 · a re-drive's answer is recorded on the same review, which no longer shows a drive judged passed as inconclusive, keeps the earlier entry under `earlier`, and leaves a drive it does not answer with its answer and date", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, reviews, panel, menu, search, ran, drove, stored } = await threeDrives(library, storytree);
    await drove([ran(panel, "passed", "panel.png"), ran(menu, "inconclusive", "menu.png", "the label is cut off"), { guardrail: search, fault: "the build broke" }]);
    const [before] = await stored();

    const asked = Date.now();
    const done = await drove([ran(menu, "passed", "menu-2.png")]);
    assert.equal(done.review, `${increment}#1`);
    assert.deepEqual(timeless(done.verdicts), byDrive([kept("passed", panel, "panel.png"), kept("passed", menu, "menu-2.png")]));
    assert.deepEqual(done.faults, [{ guardrail: search, fault: "the build broke" }]);
    assert.deepEqual(done.earlier, [kept("inconclusive", menu, "menu.png", "the label is cut off")]);
    const at = (done.verdicts.find(({ guardrail }) => guardrail === menu) as Answered).at;
    assert.equal(at, new Date(at ?? 0).toISOString(), "a re-drive's answer carries the time it was recorded");
    assert.ok(Date.parse(at!) >= asked, at);
    assert.equal((done.verdicts.find(({ guardrail }) => guardrail === panel) as Answered).at, undefined);
    assert.deepEqual(await stored(), [{ iteration: 1, reading: done, read_at: before!.read_at }]);
    assert.deepEqual(await reviews.inconclusive(library.name, increment), [{ guardrail: search, why: "the build broke", fault: true }]);
    assert.deepEqual(await reviews.failed(library.name, increment), []);
    assert.deepEqual((await reviews.drives(library.name, increment)).drives.map(({ id }) => id), [search]);

    const ran2 = await drove([ran(search, "passed", "search.png")]);
    assert.deepEqual(ran2.faults ?? [], []);
    assert.deepEqual(ran2.earlier, [kept("inconclusive", menu, "menu.png", "the label is cut off"), { guardrail: search, fault: "the build broke" }]);
    assert.deepEqual(await reviews.inconclusive(library.name, increment), []);
  });
});

test("15.67 · a re-drive judged failed stands, and one inconclusive again or that could not run is shown and may be driven once more, each replaced entry kept as it was", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, reviews, panel, menu, search, ran, drove } = await threeDrives(library, storytree);
    await drove([ran(panel, "inconclusive", "a.png", "too dark"), ran(menu, "inconclusive", "b.png", "cut off"), ran(search, "inconclusive", "c.png", "too small")]);

    const second = await drove([ran(panel, "failed", "d.png", "the panel is blank"), ran(menu, "inconclusive", "e.png", "still cut off"), { guardrail: search, fault: "the app crashed" }]);
    assert.deepEqual(await reviews.failed(library.name, increment), [{ guardrail: panel, why: "the panel is blank" }]);
    assert.deepEqual(await reviews.inconclusive(library.name, increment), [{ guardrail: menu, why: "still cut off" }, { guardrail: search, why: "the app crashed", fault: true }]);
    assert.deepEqual((await reviews.drives(library.name, increment)).drives.map(({ id }) => id), [menu, search]);
    const replaced = second.verdicts.find(({ guardrail }) => guardrail === menu)!;

    const third = await drove([ran(menu, "passed", "f.png")]);
    assert.deepEqual(byDrive(third.earlier ?? []), byDrive([kept("inconclusive", panel, "a.png", "too dark"), kept("inconclusive", menu, "b.png", "cut off"), kept("inconclusive", search, "c.png", "too small"), replaced]));
    assert.deepEqual(await reviews.inconclusive(library.name, increment), [{ guardrail: search, why: "the app crashed", fault: true }]);
    assert.deepEqual(await reviews.failed(library.name, increment), [{ guardrail: panel, why: "the panel is blank" }]);
  });
});

test("15.67 · a re-drive answering a drive the review judged passed or failed, or answering no drive, is refused, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { panel, menu, search, ran, drove, stored } = await threeDrives(library, storytree);
    await drove([ran(panel, "passed", "panel.png"), ran(menu, "inconclusive", "menu.png", "cut off"), ran(search, "failed", "search.png", "no results")]);
    const before = await stored();

    for (const [drives, refusal] of [
      [[ran(panel, "failed", "p2.png", "changed my mind")], new RegExp(`drive ${panel}`)],
      [[ran(search, "passed", "s2.png")], new RegExp(`drive ${search}`)],
      [[ran(menu, "passed", "m2.png"), ran(panel, "passed", "p2.png")], new RegExp(`drive ${panel}`)],
      [[], /refused and nothing is recorded/],
    ] as const) await assert.rejects(drove(drives), refusal);

    assert.deepEqual(await stored(), before);
  });
});

test("15.67 · the drives brief of an answered review with no drive left open says so, asking for no empty answers", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, reviews, panel, menu, search, ran, drove, drivesTool } = await threeDrives(library, storytree);
    await drove([ran(panel, "passed", "a.png"), ran(menu, "passed", "b.png"), ran(search, "failed", "c.png", "no results")]);

    assert.deepEqual((await reviews.drives(library.name, increment)).drives, []);
    const { text } = await drivesTool();
    assert.match(text, /already (answered|judged)|(is|are|been) (answered|judged)|nothing (is )?left to drive|no drive (is )?(left|open)/i);
    assert.doesNotMatch(text, /empty answers|--drives|lists no drive/);
  });
});

test("15.31 · a drive judged failed may be answered on main with a replay's pictures and trace; the next review's drive agent is shown main's replay, the first never, and a failure it accepts as on main is shown, not standing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }, { check: "Drive the menu", trigger: "change" }] });
    const [panel, menu] = [`${story.story}#1`, `${story.story}#2`];
    const reviews = await openReviews(storytree);
    const ran = (guardrail: string, verdict: string, picture: string, extra: object = {}) => ({ guardrail, verdict, ...(verdict === "failed" ? { why: "the tour covers the consent" } : {}), pictures: [picture], trace: "t", ...extra });
    const drove = (review: number, drives: readonly object[]) => reviews.drove(library.name, increment, { review, drives } as never);
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts));
    await drove(1, [ran(panel, "failed", "a.png"), ran(menu, "passed", "m.png")]);

    await assert.rejects(reviews.answerOnMain(library.name, increment, { guardrail: menu, pictures: ["main-m.png"], trace: "main-t" }), new RegExp(`drive ${menu} does not stand failed`));
    await assert.rejects(reviews.answerOnMain(library.name, increment, { guardrail: panel, pictures: [], trace: "main-t" }), /names no picture/);
    await assert.rejects(reviews.answerOnMain(library.name, increment, { guardrail: panel, pictures: ["main-a.png"], trace: " " }), /gives no action trace/);
    await reviews.answerOnMain(library.name, increment, { guardrail: panel, pictures: ["main-a.png"], trace: "main-t" });
    assert.deepEqual(await reviews.failed(library.name, increment), [{ guardrail: panel, why: "the tour covers the consent" }]);
    assert.doesNotMatch(JSON.stringify(await reviews.drives(library.name, increment)), /main-a\.png/);

    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
    const brief = await reviews.drives(library.name, increment);
    assert.deepEqual(brief.drives.find(({ id }) => id === panel)!.main, { pictures: ["main-a.png"], trace: "main-t" });
    assert.doesNotMatch(JSON.stringify(brief), /the tour covers the consent/);
    assert.equal(brief.drives.find(({ id }) => id === menu)!.main, undefined);
    await assert.rejects(drove(2, [ran(panel, "failed", "b.png"), ran(menu, "passed", "n.png")]), new RegExp(`drive ${panel}[^]*onMain`));
    await assert.rejects(drove(2, [ran(panel, "failed", "b.png", { onMain: "yes" }), ran(menu, "passed", "n.png")]), /true or false/);
    await assert.rejects(drove(2, [ran(panel, "failed", "b.png", { onMain: true }), ran(menu, "passed", "n.png", { onMain: true })]), new RegExp(`drive ${menu}[^]*no replay on main`));

    await drove(2, [ran(panel, "failed", "b.png", { onMain: true }), ran(menu, "passed", "n.png")]);
    assert.deepEqual(await reviews.failed(library.name, increment), []);
    const onMain = await reviews.onMain(library.name, increment);
    assert.deepEqual(onMain, [{ guardrail: panel, why: "the tour covers the consent" }]);
    const text = standingText([], [], [], [], onMain);
    assert.match(text, /ready for the gate/);
    assert.match(text, new RegExp(`drive ${panel} failed on main too: the tour covers the consent`));
    assert.match(text, /park[^]*pull request/);
  });
});

const DRIVE_BRIEF = { project: "storytree", change: "increment_x", review: 1, increment: { id: "increment_x", title: "Globe turns", objective: "The islands stay upright" } };
const globeDrive = (id: string, check: string) => ({ id, on: { id: "story_globe", title: "Globe turns" }, check, needs: ["one where a reader can tell: the islands are upright"] });

test("15.29 · the drive agent's brief names the increment, each drive's check and the pictures it needs, the skill and capture kit to drive with, a frame sequence for a turn, tilt or zoom, the screen-review criteria, and could not run for a drive it cannot bring to its state", () => {
  const turn = globeDrive("story_globe#1", "Turning the globe keeps the islands upright");
  const still = globeDrive("story_globe#2", "A bad email is refused");

  const text = qa.drivesText({ ...DRIVE_BRIEF, drives: [turn, still] });
  assert.match(text, /Globe turns[^]*The islands stay upright/);
  assert.match(text, /story_globe#1[^]*Turning the globe keeps the islands upright[^]*one where a reader can tell: the islands are upright[^]*story_globe#2[^]*A bad email is refused/);
  assert.match(text, /\.claude\/skills\/drive-and-capture-the-map\/SKILL\.md/);
  assert.match(text, /apps\/desktop\/src\/capture/);
  assert.match(text, /captureSequence/);
  assert.match(text, /can you tell it, and where do you look/);
  assert.match(text, /taste[^]*fails nothing/);
  assert.match(text, /could not run[^]*never swapped for an easier drive|never swap[^]*easier drive/);
  assert.doesNotMatch(qa.drivesText({ ...DRIVE_BRIEF, drives: [still] }), /captureSequence/);
  assert.match(qa.drivesText({ ...DRIVE_BRIEF, drives: [] }), /nothing to drive/);
});

test("15.29 · the drive agent's brief tells it to record against the bare increment, not a slice's change, and to say \"onMain\" in each answer only when a drive has a replay on main", () => {
  const drive = globeDrive("story_globe#1", "Turning the globe keeps the islands upright");
  const recording = (text: string) => text.split("\n").filter((line) => /quality take/.test(line));

  for (const change of ["increment_bcc448ca085a/code", "increment_bcc448ca085a/test"]) {
    const lines = recording(qa.drivesText({ ...DRIVE_BRIEF, change, review: 2, increment: { ...DRIVE_BRIEF.increment, id: "increment_bcc448ca085a" }, drives: [drive] }));
    assert.ok(lines.length > 0 && lines.every((line) => /quality take increment_bcc448ca085a --drives @<file>/.test(line) && !/increment_bcc448ca085a\//.test(line)), lines.join("\n"));
  }
  const shape = (text: string) => recording(text).join("\n");
  assert.match(shape(qa.drivesText({ ...DRIVE_BRIEF, drives: [drive] })), /"review":1[^]*"drives":\[[^]*"verdict":"passed\|failed\|inconclusive"[^]*"pictures"[^]*"trace"[^]*"fault"/);
  assert.doesNotMatch(qa.drivesText({ ...DRIVE_BRIEF, drives: [drive] }), /"onMain"/);
  const replay = qa.drivesText({ ...DRIVE_BRIEF, drives: [{ ...drive, main: { pictures: ["/tmp/qa/main-a.png"], trace: "/tmp/qa/main-a.txt" } }] });
  assert.match(replay, /main-a\.png[^]*"onMain"/);
  assert.match(shape(replay), /"onMain":true\|false/);
});

test("15.44 · the drive agent's brief says the generic smoke launch (check-app-linux) is never a drive", () => {
  const text = qa.drivesText({ ...DRIVE_BRIEF, drives: [globeDrive("story_globe#1", "Turning the globe keeps the islands upright")] });
  assert.match(text, /check-app-linux[^]*never a drive|never a drive[^]*check-app-linux/);
});

test("15.44 · an answer with a verdict whose trace, given inline or in the file it names, only runs check-app-linux is refused naming the drive and recording nothing; one whose trace also clicks is recorded, and a could-not-run answer is never refused for it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    const answer = (review: number, drive: object) => reviews.drove(library.name, increment, { review, drives: [{ guardrail, ...drive }] } as never);
    const ran = (verdict: string, trace: string) => ({ verdict, ...(verdict === "passed" ? {} : { why: "blank" }), pictures: ["/tmp/qa/a.png"], trace });
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts));

    const dir = mkdtempSync(join(tmpdir(), "drive-trace-"));
    try {
      const smokeFile = join(dir, "smoke.txt");
      writeFileSync(smokeFile, "node apps/desktop/check-app-linux.mjs\nexit 0\n");
      const clickFile = join(dir, "click.txt");
      writeFileSync(clickFile, "node apps/desktop/check-app-linux.mjs\nthen page.click('#menu')\n");
      const refusal = new RegExp(`drive ${guardrail}[^]*check-app-linux[^]*could not run`);
      for (const verdict of ["passed", "failed", "inconclusive"]) {
        await assert.rejects(answer(1, ran(verdict, "ran node apps/desktop/check-app-linux.mjs, it exited 0")), refusal);
        await assert.rejects(answer(1, ran(verdict, smokeFile)), refusal);
      }
      assert.deepEqual(await reviews.failed(library.name, increment), []);

      const clicked = await answer(1, ran("passed", clickFile));
      assert.equal(clicked.review, `${increment}#1`);
      assert.deepEqual(clicked.verdicts.map(({ guardrail: id, verdict }) => [id, verdict]), [[guardrail, "passed"]]);

      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
      const inline = await answer(2, ran("passed", "ran check-app-linux, then clicked the menu button"));
      assert.equal(inline.review, `${increment}#2`);

      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 3));
      const fault = await answer(3, { fault: "check-app-linux ran, but the build broke before the state" });
      assert.equal(fault.review, `${increment}#3`);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.31 · an on-main answer the next drive agent turns down keeps the drive standing failed", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    for (const [review, onMain] of [[1, undefined], [2, false]] as const) {
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, review));
      await reviews.drove(library.name, increment, { review, drives: [{ guardrail, verdict: "failed", why: `blank ${review}`, pictures: ["a.png"], trace: "t", ...(onMain === undefined ? {} : { onMain }) }] });
      assert.deepEqual(await reviews.failed(library.name, increment), [{ guardrail, why: `blank ${review}` }]);
      assert.deepEqual(await reviews.onMain(library.name, increment), []);
      await reviews.answerOnMain(library.name, increment, { guardrail, pictures: ["main.png"], trace: "main-t" });
    }
  });
});

test("15.31 · the on-main tool records the answer, and the standing and take tools show a failure accepted as on main apart from what stands", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const story = (await library.get(capability))!.fields as { story: string };
    await library.editStory(story.story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story.story}#1`;
    const reviews = await openReviews(storytree);
    const tools = registeredTools();
    const call = { library, storytree, project: library.name };
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts));
    await reviews.drove(library.name, increment, { review: 1, drives: [{ guardrail, verdict: "failed", why: "blank", pictures: ["a.png"], trace: "t" }] });

    const answered = await tools.quality_on_main!({ increment, guardrail, pictures: ["main.png"], trace: "main-t" }, call);
    assert.match(answered.text, new RegExp(`drive ${guardrail}[^]*the next review's drive agent`));
    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, clean(checks, contracts, {}, 2));
    const read = await tools.quality_take!({ increment, drives: { review: 2, drives: [{ guardrail, verdict: "failed", why: "blank", pictures: ["b.png"], trace: "t", onMain: true }] } }, call);
    assert.deepEqual(read.data!["onMain"], [{ guardrail, why: "blank" }]);
    assert.match(read.text, /1 drive failed on main too, shown, not standing/);
    const standing = await tools.quality_standing!({ increment }, call);
    assert.deepEqual(standing.data!["onMain"], [{ guardrail, why: "blank" }]);
    assert.match(standing.text, /ready for the gate[^]*failed on main too: blank/);
  });
});

test("15.13 · a return says of each contract whether the change touches it; a touched one answered met names its covering test, or is taken as a hit at the changed line asking for one, and one the change rewords cannot be answered untouched", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    await library.advanceIncrement(increment, "active");
    await library.pendChange(increment, { record: contracts[0]!, fields: { title: "1.1 · A bad email is refused, saying why" } });
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);
    const base = clean(checks, []);
    const answer = (...given: ReviewReturn["contracts"]) => ({ ...base, contracts: given });

    const before = await ledger.rows(library.name);
    await assert.rejects(reviews.take(library.name, increment, answer({ contract: contracts[0]!, met: true, touched: true, test: "a › b" }, { contract: contracts[1]!, met: true })), new RegExp(`contract ${contracts[1]} is met and does not say whether the change touches it`));
    await assert.rejects(reviews.take(library.name, increment, answer({ contract: contracts[0]!, met: true, touched: true, test: "a › b" }, { contract: contracts[1]!, met: true, touched: true })), new RegExp(`contract ${contracts[1]} is touched by the change and met, and names no covering test`));
    await assert.rejects(reviews.take(library.name, increment, answer({ contract: contracts[0]!, met: true, touched: false }, { contract: contracts[1]!, met: true, touched: false })), new RegExp(`contract ${contracts[0]} is reworded by this change, so the change touches it`));
    await assert.rejects(reviews.take(library.name, increment, answer({ contract: contracts[0]!, met: true, touched: true, test: "a › b" }, { contract: contracts[1]!, met: true, touched: true, at: { file: "packages/website/src/x.ts", line: 3 } })), /package website, which the diff does not touch/);
    assert.deepEqual(await ledger.rows(library.name), before);

    const taken = await reviews.take(library.name, increment, answer(
      { contract: contracts[0]!, met: true, touched: true, test: `${COVERING} › 1.1 · a bad email is refused` },
      { contract: contracts[1]!, met: true, touched: true, at: { file: "packages/library/src/a.ts", line: 1 } },
    ));
    assert.deepEqual(taken.hits.map(({ check, package: pkg, file, line, found }) => ({ check, package: pkg, file, line, found })), [
      { check: COVERING_TEST, package: "library", file: "packages/library/src/a.ts", line: 1, found: `contract ${contracts[1]} (1.2 · A good email is kept): the change touches it and no test covers the changed behaviour; add one` },
    ]);
    assert.deepEqual(taken.standing.map(({ check }) => check), [COVERING_TEST]);
  });
});

test("15.15 · a red run saved in another worktree of the clone counts in a worktree whose history holds the commit it was saved at, and one saved at a commit outside that history does not", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    const resumed = `${dir}-resumed`;
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
    try {
      writeFileSync(join(dir, "packages/library/src/a.test.ts"), [
        'import { test } from "node:test";',
        'test("1.1 · red on the branch", () => {});',
        'test("1.2 · red off its history", () => {});',
        "",
      ].join("\n"));
      git(dir, "add", ".");
      git(dir, "commit", "-qm", "tests");
      const head = git(dir, "rev-parse", "HEAD");
      const elsewhere = git(dir, "commit-tree", "HEAD^{tree}", "-m", "another branch");
      mkdirSync(join(dir, ".git/storytree"), { recursive: true });
      writeFileSync(join(dir, ".git/storytree/red-runs.jsonl"), [
        { at: "2026-10-26T10:00:00.000Z", head, file: "packages/library/src/a.test.ts", test: "1.1 · red on the branch" },
        { at: "2026-10-26T10:00:00.000Z", head: elsewhere, file: "packages/library/src/a.test.ts", test: "1.2 · red off its history" },
      ].map((row) => JSON.stringify(row)).join("\n") + "\n");
      const branch = git(dir, "rev-parse", "--abbrev-ref", "HEAD");
      git(dir, "worktree", "add", "-q", "-b", "resume", resumed, "origin/main");
      git(resumed, "merge", "-q", "--no-edit", branch);

      const brief = await reviews.brief(library, increment, worktreeChange(resumed));
      assert.deepEqual(brief.reds, [
        { file: "packages/library/src/a.test.ts", line: 2, test: "1.1 · red on the branch", red: true },
        { file: "packages/library/src/a.test.ts", line: 3, test: "1.2 · red off its history", red: false },
      ]);
    } finally {
      await removeTemp(resumed);
      await removeTemp(dir);
    }
  });
});

test("15.14 · a test the change adds that no saved red run names failing is taken as a hit at its line asking for the red; one whose run failed, by name or its file failing to load, is not, nor is a test written inside a fixture's text", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      writeFileSync(join(dir, ".gitignore"), ".pgtest/\n");
      writeFileSync(join(dir, "packages/library/src/a.test.ts"), [
        'import { describe, test } from "node:test";',
        'describe("a", () => {',
        '  test("1.1 · seen red", () => {});',
        '  test("1.2 · never red", () => {});',
        '  test.todo("1.3 · not yet");',
        "});",
        "const fixture = `test(\"1.5 · inside a fixture's text\", () => {});`;",
        "",
      ].join("\n"));
      writeFileSync(join(dir, "packages/library/src/b.test.ts"), 'import { test } from "node:test";\ntest("1.4 · its file failed to load", () => {});\n');
      execFileSync("git", ["add", "--", "packages/library/src/a.test.ts", "packages/library/src/b.test.ts"], { cwd: dir });
      mkdirSync(join(dir, ".pgtest"));
      writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), [
        { at: "2026-10-24T10:00:00.000Z", head: "abc", file: "packages/library/src/a.test.ts", test: "a › 1.1 · seen red" },
        { at: "2026-10-24T10:00:00.000Z", head: "abc", file: "packages/library/src/a.test.ts", test: "a › 1.9 · another test" },
        { at: "2026-10-24T10:00:00.000Z", head: "abc", file: "packages/library/src/b.test.ts", test: null },
      ].map((row) => JSON.stringify(row)).join("\n") + "\n");

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.reds, [
        { file: "packages/library/src/a.test.ts", line: 3, test: "1.1 · seen red", red: true },
        { file: "packages/library/src/a.test.ts", line: 4, test: "1.2 · never red", red: false },
        { file: "packages/library/src/b.test.ts", line: 2, test: "1.4 · its file failed to load", red: true },
      ]);
      assert.match(briefText(brief), /^ {2}packages\/library\/src\/a\.test\.ts:4 {2}1\.2 · never red {2}no saved red run$/m);

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      assert.deepEqual(taken.hits.map(({ check, package: pkg, file, line, found }) => ({ check, package: pkg, file, line, found })), [
        { check: RED_RUN, package: "library", file: "packages/library/src/a.test.ts", line: 4, found: "new test 1.2 · never red: no saved red run names it failing; run it red against the code without the change, or say why it could not fail first" },
      ]);
    } finally {
      await removeTemp(dir);
    }
  });
});

async function savedKill(storytree: Parameters<typeof openLedger>[0], project: string, change: string, hit: number, run: { test: string; red: boolean; failing: string[] }, broke: { file?: string; line?: number; what?: string } = {}): Promise<void> {
  const { file = "packages/library/src/a.ts", line = 2, what = "flip" } = broke;
  await (await storytree.ownDatabase(LEDGER_DATABASE)).query(
    "INSERT INTO quality_kills (project, hit, change, test, red, failing, file, line, what) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    [project, hit, change, run.test, run.red, JSON.stringify(run.failing), file, line, what],
  );
}

test("15.48 · a new test with no saved red run is listed red, and no red-run hit is taken for it, when a saved red kill run of the change ran its test file and names it failing, by its title or its full name ending in it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      writeFileSync(join(dir, "packages/library/src/a.test.ts"), [
        'import { describe, test } from "node:test";',
        'describe("a", () => {',
        '  test("1.1 · killed in a suite", () => {});',
        '  test("1.2 · killed bare", () => {});',
        "});",
        "",
      ].join("\n"));
      const file = "packages/library/src/a.test.ts";
      execFileSync("git", ["add", "--", file], { cwd: dir });
      await savedKill(storytree, library.name, increment, 1, { test: file, red: true, failing: [`${file}:3:3 a › 1.1 · killed in a suite`, `${file}:4:3 1.2 · killed bare`] });

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.reds, [
        { file, line: 3, test: "1.1 · killed in a suite", red: true },
        { file, line: 4, test: "1.2 · killed bare", red: true },
      ]);

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.48 · a new test with no saved red run stays listed with no saved red run and is taken as a red-run hit when the only kill run of its file is not red, names other tests, ran another file, or names a longer title", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const at = (name: string) => `packages/library/src/${name}.test.ts`;
      for (const [name, title] of [["b", "2.1 · kill not red"], ["c", "2.2 · kill names another"], ["d", "2.3 · kill ran another file"], ["e", "2.4 · short title"]] as const) {
        writeFileSync(join(dir, at(name)), `import { test } from "node:test";\ntest("${title}", () => {});\n`);
      }
      execFileSync("git", ["add", "--", ...["b", "c", "d", "e"].map(at)], { cwd: dir });
      await savedKill(storytree, library.name, increment, 1, { test: at("b"), red: false, failing: [`${at("b")}:2:1 2.1 · kill not red`] });
      await savedKill(storytree, library.name, increment, 2, { test: at("c"), red: true, failing: [`${at("c")}:9:1 2.9 · another test`] });
      await savedKill(storytree, library.name, increment, 3, { test: at("c"), red: true, failing: [`${at("d")}:2:1 2.3 · kill ran another file`] });
      await savedKill(storytree, library.name, increment, 4, { test: at("e"), red: true, failing: [`${at("e")}:2:1 2.4 · short title and more`] });

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.reds, [
        { file: at("b"), line: 2, test: "2.1 · kill not red", red: false },
        { file: at("c"), line: 2, test: "2.2 · kill names another", red: false },
        { file: at("d"), line: 2, test: "2.3 · kill ran another file", red: false },
        { file: at("e"), line: 2, test: "2.4 · short title", red: false },
      ]);
      assert.match(briefText(brief), /^ {2}packages\/library\/src\/b\.test\.ts:2 {2}2\.1 · kill not red {2}no saved red run$/m);

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      assert.deepEqual(taken.hits.map(({ check, file, line }) => ({ check, file, line })), [
        { check: RED_RUN, file: at("b"), line: 2 },
        { check: RED_RUN, file: at("c"), line: 2 },
        { check: RED_RUN, file: at("d"), line: 2 },
        { check: RED_RUN, file: at("e"), line: 2 },
      ]);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.69 · red kill runs of one hit under breaks differing in the text put in or the file broken each count for the new test it names: the brief reads every one red and the take raises no red-run hit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const file = "packages/library/src/a.test.ts";
      writeFileSync(join(dir, file), [
        'import { test } from "node:test";',
        'test("1.1 · killed by the first break", () => {});',
        'test("1.2 · killed by the second break", () => {});',
        'test("1.3 · killed by the first break\'s text in another file", () => {});',
        "",
      ].join("\n"));
      execFileSync("git", ["add", "--", file], { cwd: dir });
      await savedKill(storytree, library.name, increment, 1, { test: file, red: true, failing: [`${file}:2:1 1.1 · killed by the first break`] }, { what: "`>` to `<=`" });
      await savedKill(storytree, library.name, increment, 1, { test: file, red: true, failing: [`${file}:3:1 1.2 · killed by the second break`] }, { what: "`===` to `!==`" });
      await savedKill(storytree, library.name, increment, 1, { test: file, red: true, failing: [`${file}:4:1 1.3 · killed by the first break's text in another file`] }, { what: "`>` to `<=`", file: "packages/library/src/c.ts" });

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.reds, [
        { file, line: 2, test: "1.1 · killed by the first break", red: true },
        { file, line: 3, test: "1.2 · killed by the second break", red: true },
        { file, line: 4, test: "1.3 · killed by the first break's text in another file", red: true },
      ]);

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.69 · one hit's red kill runs of one break against two test files both count: the brief reads the new test of each red and the take raises no red-run hit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const at = (name: string) => `packages/library/src/${name}.test.ts`;
      writeFileSync(join(dir, at("b")), 'import { test } from "node:test";\ntest("2.1 · killed in the first file", () => {});\n');
      writeFileSync(join(dir, at("c")), 'import { test } from "node:test";\ntest("2.2 · killed in the second file", () => {});\n');
      execFileSync("git", ["add", "--", at("b"), at("c")], { cwd: dir });
      await savedKill(storytree, library.name, increment, 1, { test: at("b"), red: true, failing: [`${at("b")}:2:1 2.1 · killed in the first file`] });
      await savedKill(storytree, library.name, increment, 1, { test: at("c"), red: true, failing: [`${at("c")}:2:1 2.2 · killed in the second file`] });

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.reds, [
        { file: at("b"), line: 2, test: "2.1 · killed in the first file", red: true },
        { file: at("c"), line: 2, test: "2.2 · killed in the second file", red: true },
      ]);

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.69 · a later not-red kill run of the same hit, test file and break, its line moved, replaces the earlier red one and leaves that test a red-run hit, while the red run of the hit's other break still counts", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const file = "packages/library/src/a.test.ts";
      writeFileSync(join(dir, file), 'import { test } from "node:test";\ntest("1.1 · no longer killed", () => {});\ntest("1.2 · still killed", () => {});\n');
      execFileSync("git", ["add", "--", file], { cwd: dir });
      await savedKill(storytree, library.name, increment, 1, { test: file, red: true, failing: [`${file}:2:1 1.1 · no longer killed`] }, { what: "`>` to `<=`" });
      await savedKill(storytree, library.name, increment, 1, { test: file, red: true, failing: [`${file}:3:1 1.2 · still killed`] }, { what: "`===` to `!==`" });
      await savedKill(storytree, library.name, increment, 1, { test: file, red: false, failing: [] }, { what: "`>` to `<=`", line: 3 });

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.reds, [
        { file, line: 2, test: "1.1 · no longer killed", red: false },
        { file, line: 3, test: "1.2 · still killed", red: true },
      ]);

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN).map(({ file: hitFile, line }) => ({ file: hitFile, line })), [{ file, line: 2 }]);
    } finally {
      await removeTemp(dir);
    }
  });
});

const CUT = "packages/demo/src/cut.mjs";
const CUT_TEST = "packages/demo/src/cut.test.mjs";
const CUT_TITLE = "3.1 · cuts 101 huge";

function cutCheckout(): string {
  const dir = branchCheckout();
  mkdirSync(join(dir, "packages/demo/src"), { recursive: true });
  writeFileSync(join(dir, "packages/demo/package.json"), JSON.stringify({ name: "@t/demo", type: "module" }));
  writeFileSync(join(dir, CUT), 'export const cut = (n) => (n > 100 ? "huge" : "small");\n');
  writeFileSync(join(dir, CUT_TEST), [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'import { cut } from "./cut.mjs";',
    `test("${CUT_TITLE}", () => { assert.equal(cut(101), "huge"); });`,
    "",
  ].join("\n"));
  execFileSync("git", ["add", "--", "packages/demo/package.json", CUT, CUT_TEST], { cwd: dir });
  return dir;
}

async function ownHit(storytree: Parameters<typeof openLedger>[0], project: string, increment: string): Promise<number> {
  const { hits: [hit] } = await (await openLedger(storytree)).record({
    project, review: `${increment}#1`, change: increment, packages: ["demo"],
    ran: [{ check: "check_reviewer", hits: [{ package: "demo", file: CUT, line: 1, found: "no test fails when the cut-off moves" }] }],
  });
  return hit!.id;
}

test("15.53 · a kill run of a reviewer's own hit with a break the new test catches is red naming it, and the next test brief lists the test red and its take raises no red-run hit for it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = cutCheckout();
    try {
      const hit = await ownHit(storytree, library.name, increment);
      const before = await reviews.brief(library, qa.sliceChange(increment, "test"), worktreeChange(dir));
      assert.deepEqual(before.reds, [{ file: CUT_TEST, line: 4, test: CUT_TITLE, red: false }]);

      const killed = await qa.killRun(storytree, library.name, hit, CUT_TEST, dir, { break: { file: CUT, from: "n > 100", to: "n > 1000" } });
      assert.deepEqual({ red: killed.red, file: killed.file, line: killed.line, failing: killed.failing }, { red: true, file: CUT, line: 1, failing: [`${CUT_TEST}:4:1 ${CUT_TITLE}`] });

      const brief = await reviews.brief(library, qa.sliceChange(increment, "test"), worktreeChange(dir));
      assert.deepEqual(brief.reds, [{ file: CUT_TEST, line: 4, test: CUT_TITLE, red: true }]);
      const taken = await reviews.take(library.name, qa.sliceChange(increment, "test"), sliceReturn(brief));
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN), []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.53 · a kill run of a reviewer's own hit with a break the new test misses is not red, so the next test brief still lists the test with no saved red run and its take raises the red-run hit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = cutCheckout();
    try {
      const hit = await ownHit(storytree, library.name, increment);
      const killed = await qa.killRun(storytree, library.name, hit, CUT_TEST, dir, { break: { file: CUT, from: '"small"', to: '"tiny"' } });
      assert.deepEqual({ red: killed.red, failing: killed.failing }, { red: false, failing: [] });

      const brief = await reviews.brief(library, qa.sliceChange(increment, "test"), worktreeChange(dir));
      assert.deepEqual(brief.reds, [{ file: CUT_TEST, line: 4, test: CUT_TITLE, red: false }]);
      const taken = await reviews.take(library.name, qa.sliceChange(increment, "test"), sliceReturn(brief));
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN).map(({ file, line }) => ({ file, line })), [{ file: CUT_TEST, line: 4 }]);
    } finally {
      await removeTemp(dir);
    }
  });
});

const LIST_MOVED = fileURLToPath(new URL("../../../../../../packages/base-dev-loop/src/repeat-new-tests.mjs", import.meta.url));

function noting(cases: readonly (readonly [title: string, body: string, options?: string])[]): string {
  return [
    'import { test } from "node:test";',
    ...cases.map(([title, body, options]) => `test("${title}", ${options === undefined ? "" : `${options}, `}() => { note("${body}"); });`),
    "",
  ].join("\n");
}

test("15.84 · a test slice's new tests leave out each test the change lists in moved-tests.json as moved from another repository, once for each entry, keeping an altered one and one never listed, and leave none out when the change does not edit the list", async (t) => {
  pinFactory(t);
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const there = driveCheckout({ "tools/a.test.mjs": noting([["9.1 · over there", "carried"], ["9.2 · over there", "untimed"], ["9.3 · over there", "before"], ["9.4 · over there", "twin"]]) });
    const moved = "packages/library/src/moved.test.ts";
    const own = driveCheckout({ [moved]: noting([
      ["1.1 · carried", "carried"],
      ["1.2 · gained a timeout", "untimed", "{ timeout: 300_000 }"],
      ["1.3 · altered", "after"],
      ["1.4 · never listed", "fresh"],
      ["1.5 · first twin", "twin"],
      ["1.6 · second twin", "twin"],
    ]) }, { "packages/base-dev-loop/package.json": "{}\n" });
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: own });
    const commit = () => {
      git("add", "-A");
      git("commit", "-qm", "more");
    };
    const listed = async () => (await briefedByTool({ library, storytree, project: library.name }, { increment, worktree: own, slice: "test" })).reds;
    try {
      execFileSync(process.execPath, [LIST_MOVED, "--moved-from", there], { cwd: own });
      commit();

      const reds = await listed();
      const twin = (one: { test: string }) => one.test.endsWith("twin");
      assert.deepEqual(reds?.filter((one) => !twin(one)), [
        { file: moved, line: 4, test: "1.3 · altered", red: false },
        { file: moved, line: 5, test: "1.4 · never listed", red: false },
      ]);
      assert.equal(reds?.filter(twin).length, 1, `one entry excuses one of the two tests with that body: ${reds?.map((one) => one.test).join("; ")}`);

      git("update-ref", "refs/remotes/origin/main", "HEAD");
      const later = "packages/library/src/later.test.ts";
      writeFileSync(join(own, later), noting([["2.1 · carried once more", "carried"], ["2.2 · untimed once more", "untimed"]]));
      commit();
      assert.deepEqual(await listed(), [
        { file: later, line: 2, test: "2.1 · carried once more", red: false },
        { file: later, line: 3, test: "2.2 · untimed once more", red: false },
      ], "a list the change does not edit excuses nothing");
    } finally {
      await removeTemp(own);
      await removeTemp(there);
    }
  });
});

test("15.14 · a test the change adds below a regex literal holding a quote or a backtick is still listed, and one written inside a regex is not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-regex-"));
  try {
    const file = "packages/library/src/a.test.ts";
    const lines = [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'test("1.1 · above", () => assert.match(text, /a lone "quote, a lone `tick and \\/ a slash/));',
      "const odd = /[/'`]/g, half = 4 / 2 / 1;",
      'test("1.2 · below", () => {});',
      'const inside = /test\\("1.3 · inside a regex"/;',
      "",
    ];
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    writeFileSync(join(dir, file), lines.join("\n"));
    const diff = [`diff --git a/${file} b/${file}`, "--- /dev/null", `+++ b/${file}`, `@@ -0,0 +1,${lines.length - 1} @@`, ...lines.slice(0, -1).map((line) => `+${line}`)].join("\n");
    assert.deepEqual(redsOf(diff, dir).map(({ line, test }) => ({ line, test })), [
      { line: 3, test: "1.1 · above" },
      { line: 5, test: "1.2 · below" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.14 · a test the change adds below a returned regex literal holding a quote, or below one that opens its line, is still listed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-placed-regex-"));
  try {
    const file = "packages/library/src/a.test.ts";
    const lines = [
      "const pick = () => {",
      '  return /say "/;',
      "};",
      'test("1.4 · below a returned regex", () => {});',
      "const opening =",
      "  /a '/;",
      "test('1.5 · below a regex that opens its line', () => {});",
      "",
    ];
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    writeFileSync(join(dir, file), lines.join("\n"));
    const diff = [`diff --git a/${file} b/${file}`, "--- /dev/null", `+++ b/${file}`, `@@ -0,0 +1,${lines.length - 1} @@`, ...lines.slice(0, -1).map((line) => `+${line}`)].join("\n");
    assert.deepEqual(redsOf(diff, dir).map(({ line, test }) => ({ line, test })), [
      { line: 4, test: "1.4 · below a returned regex" },
      { line: 7, test: "1.5 · below a regex that opens its line" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.14 · a test the change adds below a regex given straight after an arrow and holding a quote is still listed, and matched by its saved red run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-arrow-regex-"));
  try {
    const file = "packages/library/src/a.test.ts";
    const lines = [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'test("1.1 · above", () => {',
      "  const at = told.findIndex((line) => /^His voice session's reading$/.test(line));",
      "  assert.equal(at, 0);",
      "});",
      'test("1.2 · below, at the line\'s end", () => {});',
      'test("1.3 · never red", () => {});',
      "",
    ];
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    writeFileSync(join(dir, file), lines.join("\n"));
    mkdirSync(join(dir, ".pgtest"));
    writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), [
      { head: "abc", file, test: "1.1 · above" },
      { head: "abc", file, test: "1.2 · below, at the line's end" },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n");
    const diff = [`diff --git a/${file} b/${file}`, "--- /dev/null", `+++ b/${file}`, `@@ -0,0 +1,${lines.length - 1} @@`, ...lines.slice(0, -1).map((line) => `+${line}`)].join("\n");
    assert.deepEqual(redsOf(diff, dir).map(({ line, test, red }) => ({ line, test, red })), [
      { line: 3, test: "1.1 · above", red: true },
      { line: 7, test: "1.2 · below, at the line's end", red: true },
      { line: 8, test: "1.3 · never red", red: false },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.14 · a test whose title holds an escape is listed by the title the runner prints, so its saved red run matches it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-escaped-"));
  try {
    const file = "packages/library/src/a.test.ts";
    const lines = [
      'import { test } from "node:test";',
      'test("1.1 · edit --capabilities \\"\\" clears it", () => {});',
      "test('1.2 · it\\'s a \\\\ slash and \\u00b7 a dot', () => {});",
      "test(`1.3 · a \\`tick\\``, () => {});",
      'test("1.4 · \\x41, \\u{b7}, a \\t tab and a \\n line", () => {});',
      "",
    ];
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    writeFileSync(join(dir, file), lines.join("\n"));
    mkdirSync(join(dir, ".pgtest"));
    writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), [
      { head: "abc", file, test: '1.1 · edit --capabilities "" clears it' },
      { head: "abc", file, test: "1.2 · it's a \\ slash and · a dot" },
      { head: "abc", file, test: "1.3 · a `tick`" },
      { head: "abc", file, test: "1.4 · A, ·, a \t tab and a \n line" },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n");
    const diff = [`diff --git a/${file} b/${file}`, "--- /dev/null", `+++ b/${file}`, `@@ -0,0 +1,${lines.length - 1} @@`, ...lines.slice(0, -1).map((line) => `+${line}`)].join("\n");
    assert.deepEqual(redsOf(diff, dir).map(({ line, test, red }) => ({ line, test, red })), [
      { line: 2, test: '1.1 · edit --capabilities "" clears it', red: true },
      { line: 3, test: "1.2 · it's a \\ slash and · a dot", red: true },
      { line: 4, test: "1.3 · a `tick`", red: true },
      { line: 5, test: "1.4 · A, ·, a \t tab and a \n line", red: true },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.21 · a test moved to another file and renumbered with its body unchanged is not listed; one whose assertion changed, a copy whose original stays, or a second copy of a moved one, is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-moved-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    const before = "packages/dev-loop/src/a.test.ts";
    const after = "packages/base-dev-loop/src/a.test.ts";
    const kept = "packages/dev-loop/src/c.test.ts";
    const edited = "packages/dev-loop/src/d.test.ts";
    mkdirSync(join(dir, "packages/dev-loop/src"), { recursive: true });
    writeFileSync(join(dir, before), [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'test("3.1 · moves as it is", () => {',
      '  assert.equal(add(1, "2)"), 3);',
      "});",
      'test("3.2 · moves and changes", () => {',
      "  assert.equal(add(2, 2), 4);",
      "});",
      "",
    ].join("\n"));
    writeFileSync(join(dir, kept), 'import { test } from "node:test";\ntest("4.1 · copied", () => { check(1); });\n');
    writeFileSync(join(dir, edited), 'import { test } from "node:test";\ntest("5.1 · edited in place", () => { edit(1); });\n');
    git("add", "-A");
    git("commit", "-q", "-m", "before");

    rmSync(join(dir, before));
    mkdirSync(join(dir, "packages/base-dev-loop/src"), { recursive: true });
    writeFileSync(join(dir, after), [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'test("7.1 · moves as it is", () => {',
      '  assert.equal(add(1, "2)"),   3);',
      "});",
      'test("7.2 · moves and changes", () => {',
      "  assert.equal(add(2, 3), 5);",
      "});",
      'test("7.3 · copied", () => { check(1); });',
      'test("7.4 · moved twice", () => {',
      '  assert.equal(add(1, "2)"), 3);',
      "});",
      "",
    ].join("\n"));
    writeFileSync(join(dir, edited), 'import { test } from "node:test";\ntest("5.1 · edited in place", () => { edit(2); });\n');
    git("add", "-A");
    assert.deepEqual(redsOf(branchDiff(dir, "main"), dir).map(({ file, line, test }) => ({ file, line, test })), [
      { file: after, line: 6, test: "7.2 · moves and changes" },
      { file: after, line: 9, test: "7.3 · copied" },
      { file: after, line: 10, test: "7.4 · moved twice" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.47 · a test moved to another file and renumbered with its setup reworked but its assertions unchanged is not listed; one whose assertion changed, whose assertions were reordered, whose title changed, whose matcher changed, under `.not` or `.resolves` or not, or gained or lost a `.not`, or that holds none, is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-moved-setup-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    const before = "packages/dev-loop/src/a.test.ts";
    const after = "packages/base-dev-loop/src/a.test.ts";
    mkdirSync(join(dir, "packages/dev-loop/src"), { recursive: true });
    writeFileSync(join(dir, before), [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'test("3.1 · setup reworked", () => {',
      "  const helper = (n: number) => n + 1;",
      "  const result = helper(1);",
      '  assert.equal(result, "2)");',
      "  assert.ok(result);",
      "});",
      'test("3.2 · assertion changed", () => {',
      "  const result = build(1);",
      "  assert.equal(result, 2);",
      "});",
      'test("3.3 · assertions reordered", () => {',
      "  const result = build(1);",
      "  assert.equal(result, 2);",
      "  assert.ok(result);",
      "});",
      'test("3.4 · title before", () => {',
      "  const result = build(1);",
      "  assert.equal(result, 2);",
      "});",
      'test("3.5 · no assertion", () => {',
      "  setup(1);",
      "});",
      'test("3.6 · chain unchanged", () => {',
      "  const result = build(1);",
      "  expect(result).toBe(1);",
      "});",
      'test("3.7 · matcher changed", () => {',
      "  const result = build(1);",
      "  expect(result).toBe(1);",
      "});",
      'test("3.8 · not dropped", () => {',
      "  const result = build(1);",
      "  expect(result).not.toBe(1);",
      "});",
      'test("3.9 · not added", () => {',
      "  const result = build(1);",
      "  expect(result).toBe(1);",
      "});",
      'test("3.10 · not unchanged", () => {',
      "  const result = build(1);",
      "  expect(result).not.toBe(1);",
      "});",
      'test("3.11 · resolves matcher changed", () => {',
      "  const result = build(1);",
      "  expect(result).resolves.toBe(1);",
      "});",
      'test("3.12 · not matcher changed", () => {',
      "  const result = build(1);",
      "  expect(result).not.toBe(1);",
      "});",
      "",
    ].join("\n"));
    git("add", "-A");
    git("commit", "-q", "-m", "before");

    rmSync(join(dir, before));
    mkdirSync(join(dir, "packages/base-dev-loop/src"), { recursive: true });
    writeFileSync(join(dir, after), [
      'import assert from "node:assert/strict";',
      'import { test } from "node:test";',
      'test("7.1 · setup reworked", () => {',
      "  const result = increment(1);",
      '  assert.equal(  result,   "2)");',
      "  assert.ok(result);",
      "});",
      'test("7.2 · assertion changed", () => {',
      "  const result = create(1);",
      "  assert.equal(result, 3);",
      "});",
      'test("7.3 · assertions reordered", () => {',
      "  const result = create(1);",
      "  assert.ok(result);",
      "  assert.equal(result, 2);",
      "});",
      'test("7.4 · title after", () => {',
      "  const result = create(1);",
      "  assert.equal(result, 2);",
      "});",
      'test("7.5 · no assertion", () => {',
      "  setup(2);",
      "});",
      'test("7.6 · chain unchanged", () => {',
      "  const result = create(1);",
      "  expect(result).toBe(1);",
      "});",
      'test("7.7 · matcher changed", () => {',
      "  const result = create(1);",
      "  expect(result).toBe(2);",
      "});",
      'test("7.8 · not dropped", () => {',
      "  const result = create(1);",
      "  expect(result).toBe(1);",
      "});",
      'test("7.9 · not added", () => {',
      "  const result = create(1);",
      "  expect(result).not.toBe(1);",
      "});",
      'test("7.10 · not unchanged", () => {',
      "  const result = create(1);",
      "  expect(result).not.toBe(1);",
      "});",
      'test("7.11 · resolves matcher changed", () => {',
      "  const result = create(1);",
      "  expect(result).resolves.toBe(2);",
      "});",
      'test("7.12 · not matcher changed", () => {',
      "  const result = create(1);",
      "  expect(result).not.toBe(2);",
      "});",
      "",
    ].join("\n"));
    git("add", "-A");
    assert.deepEqual(redsOf(branchDiff(dir, "main"), dir).map(({ file, line, test }) => ({ file, line, test })), [
      { file: after, line: 8, test: "7.2 · assertion changed" },
      { file: after, line: 12, test: "7.3 · assertions reordered" },
      { file: after, line: 17, test: "7.4 · title after" },
      { file: after, line: 21, test: "7.5 · no assertion" },
      { file: after, line: 28, test: "7.7 · matcher changed" },
      { file: after, line: 32, test: "7.8 · not dropped" },
      { file: after, line: 36, test: "7.9 · not added" },
      { file: after, line: 44, test: "7.11 · resolves matcher changed" },
      { file: after, line: 48, test: "7.12 · not matcher changed" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.33 · a test retitled on its branch after its red run was saved keeps that red run though its body changed, each saved title for one test, the one with its body; one whose number changed, whose saved title the file still holds, or whose run was saved off HEAD's history, does not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-retitled-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    const file = "packages/library/src/a.test.ts";
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    writeFileSync(join(dir, ".gitignore"), ".pgtest/\n");
    writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "work");
    const beforeTests = git("rev-parse", "HEAD");
    const tests = (titles: string[], bodies: string[]) => ['import { test } from "node:test";', ...titles.map((title, at) => `test("${title}", () => {\n  ${bodies[at]}\n});`), ""].join("\n");
    const bodies = ["check(1, 1);", "check(2, 2);", "check(3, 3);", "check(4, 4);", "check(5, 5);", "check(6, 6);", "check(7, 7);"];
    writeFileSync(join(dir, file), tests(["22.4 · first title", "22.5 · body before", "22.6 · number before", "22.7 · off history before", "22.8 · saved where it was", "22.10 · kept", "22.11 · split before"], bodies));
    git("add", "-A");
    git("commit", "-q", "-m", "tests");
    const withTests = git("rev-parse", "HEAD");
    const offHistory = git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "another branch");
    mkdirSync(join(dir, ".pgtest"));
    writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), [
      { at: "2026-11-17T10:00:00.000Z", head: beforeTests, file, test: "22.4 · first title" },
      { at: "2026-11-17T10:00:00.000Z", head: beforeTests, file, test: "22.5 · body before" },
      { at: "2026-11-17T10:00:00.000Z", head: beforeTests, file, test: "22.6 · number before" },
      { at: "2026-11-17T10:00:00.000Z", head: offHistory, file, test: "22.7 · off history before" },
      { at: "2026-11-17T10:00:00.000Z", head: withTests, file, test: "a › 22.8 · saved where it was" },
      { at: "2026-11-17T10:00:00.000Z", head: beforeTests, file, test: "22.10 · kept" },
      { at: "2026-11-17T10:00:00.000Z", head: beforeTests, file, test: "22.11 · split before" },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n");

    writeFileSync(join(dir, file), tests(
      ["22.4 · second title", "22.5 · body after", "22.9 · number after", "22.7 · off history after", "22.8 · retitled where it was", "22.10 · kept", "22.10 · beside it", "22.11 · split first", "22.11 · split second"],
      ["check(1, 1);", "check(2, 3);", "check(3, 3);", "check(4, 4);", "check(5, 5);", "check(6, 6);", "check(6, 6);", "check(7, 8);", "check(7, 7);"],
    ));
    git("add", "-A");
    git("commit", "-q", "-m", "retitle");

    assert.deepEqual(redsOf(branchDiff(dir, "main"), dir).map(({ test, red }) => ({ test, red })), [
      { test: "22.4 · second title", red: true },
      { test: "22.5 · body after", red: true },
      { test: "22.9 · number after", red: false },
      { test: "22.7 · off history after", red: false },
      { test: "22.8 · retitled where it was", red: true },
      { test: "22.10 · kept", red: true },
      { test: "22.10 · beside it", red: false },
      { test: "22.11 · split first", red: false },
      { test: "22.11 · split second", red: true },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.57 · a test seen red and then moved to another file or renumbered in place keeps that red run; a new test with no saved run, a copy beside its still-present original, a saved title already spent on a same-number retitle, and a run saved off HEAD's history do not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-moved-red-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    const from = "packages/website/src/a.test.ts";
    const to = "packages/teaching-cards/src/b.test.ts";
    const renumbered = "packages/library/src/c.test.ts";
    const offHistoryFile = "packages/library/src/f.test.ts";
    const spent = "packages/library/src/g.test.ts";
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    mkdirSync(join(dir, "packages/website/src"), { recursive: true });
    mkdirSync(join(dir, "packages/teaching-cards/src"), { recursive: true });
    writeFileSync(join(dir, ".gitignore"), ".pgtest/\n");
    writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "work");
    const tests = (titles: string[], bodies: string[]) => ['import { test } from "node:test";', ...titles.map((title, at) => `test("${title}", () => {\n  ${bodies[at]}\n});`), ""].join("\n");
    writeFileSync(join(dir, from), tests(["website 3.4 · moves with its file"], ["check(1, 1);"]));
    writeFileSync(join(dir, renumbered), tests(["2.23 · renumbered here", "2.30 · kept original"], ["check(2, 2);", "check(3, 3);"]));
    writeFileSync(join(dir, offHistoryFile), tests(["2.50 · off history"], ["check(4, 4);"]));
    writeFileSync(join(dir, spent), tests(["2.60 · first words"], ["check(6, 6);"]));
    git("add", "-A");
    git("commit", "-q", "-m", "tests");
    const seen = git("rev-parse", "HEAD");
    const offHistory = git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "another branch");
    mkdirSync(join(dir, ".pgtest"));
    writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), [
      { at: "2026-11-17T10:00:00.000Z", head: seen, file: from, test: "website 3.4 · moves with its file" },
      { at: "2026-11-17T10:00:00.000Z", head: seen, file: renumbered, test: "2.23 · renumbered here" },
      { at: "2026-11-17T10:00:00.000Z", head: seen, file: renumbered, test: "2.30 · kept original" },
      { at: "2026-11-17T10:00:00.000Z", head: offHistory, file: offHistoryFile, test: "2.50 · off history" },
      { at: "2026-11-17T10:00:00.000Z", head: seen, file: spent, test: "2.60 · first words" },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n");

    git("mv", from, to);
    writeFileSync(join(dir, to), tests(["teaching-cards 1.2 · moves with its file"], ["check(1, 1);"]));
    writeFileSync(join(dir, renumbered), tests(
      ["2.24 · renumbered here", "2.30 · kept original", "2.31 · kept original", "2.40 · genuinely new"],
      ["check(2, 2);", "check(3, 3);", "check(3, 3);", "check(5, 5);"],
    ));
    writeFileSync(join(dir, offHistoryFile), tests(["2.51 · off history"], ["check(4, 4);"]));
    writeFileSync(join(dir, spent), tests(["2.60 · second words", "2.61 · first words"], ["check(6, 6);", "check(7, 7);"]));
    git("add", "-A");
    git("commit", "-q", "-m", "move and renumber");

    assert.deepEqual(redsOf(branchDiff(dir, "main"), dir).map(({ file, test, red }) => ({ file, test, red })).sort((a, b) => a.test.localeCompare(b.test)), [
      { file: renumbered, test: "2.24 · renumbered here", red: true },
      { file: renumbered, test: "2.30 · kept original", red: true },
      { file: renumbered, test: "2.31 · kept original", red: false },
      { file: renumbered, test: "2.40 · genuinely new", red: false },
      { file: offHistoryFile, test: "2.51 · off history", red: false },
      { file: spent, test: "2.60 · second words", red: true },
      { file: spent, test: "2.61 · first words", red: false },
      { file: to, test: "teaching-cards 1.2 · moves with its file", red: true },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.85 · a test renumbered with a package name added whose assertions differ only in contract numbers cited in their messages is not listed; one whose expected value, expected string's number, message words or non-Node helper's third argument changed, is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-cited-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    const file = "packages/session-management/src/claims.test.ts";
    const cases: [words: string, before: string, after: string][] = [
      ["equal, third", 'assert.equal(claim.state, "released", "released, not closed (11.11)");', 'assert.equal(claim.state, "released", "released, not closed (5.111)");'],
      ["nested arguments", 'assert.deepEqual(\n    claimsOf(1, [2, 3]),\n    [],\n    "as 11.12, and 11.13 say",\n  );', 'assert.deepEqual(\n    claimsOf(1, [2, 3]),\n    [],\n    "as session-management 5.112, and 5.113 say",\n  );'],
      ["ok, second", 'assert.ok(claim.at, "11.14 stamps it");', 'assert.ok(claim.at, "5.114 stamps it");'],
      ["bare assert, second", "assert(claim.at, 'stamped (11.15)');", "assert(claim.at, 'stamped (5.115)');"],
      ["expect, second", 'expect(claim.by, "the holder, 11.16").toBe("a");', 'expect(claim.by, "the holder, 5.116").toBe("a");'],
      ["throws, third", 'assert.throws(() => release(claim), /held/, "11.17 refuses");', 'assert.throws(() => release(claim), /held/, "5.117 refuses");'],
      ["expected value", 'assert.equal(claim.count, 2, "counts (11.21)");', 'assert.equal(claim.count, 3, "counts (5.121)");'],
      ["expected string", 'assert.equal(claim.version, "1.5");', 'assert.equal(claim.version, "1.6");'],
      ["expected string beside a message", 'assert.equal(claim.version, "1.5", "the version (11.23)");', 'assert.equal(claim.version, "1.6", "the version (5.123)");'],
      ["expected string under a matcher", 'expect(claim.version).toBe("1.5");', 'expect(claim.version).toBe("1.6");'],
      ["message words", 'assert.equal(claim.state, "released", "kept 11.24");', 'assert.equal(claim.state, "released", "dropped 5.124");'],
      ["helper on assert", 'assert.row(claim, 1, "1.5");', 'assert.row(claim, 1, "1.6");'],
      ["helper of its own", 'assertRow(claim, 1, "1.5");', 'assertRow(claim, 1, "1.6");'],
      ["substituted template", 'assert.equal(claim.state, "released", `${claim.by} kept (11.25)`);', 'assert.equal(claim.state, "released", `${claim.by} kept (5.125)`);'],
      ["value given to fail", 'assert.fail("v 1.2", claim.version);', 'assert.fail("v 9.9", claim.version);'],
      ["expected string after an angle cast", 'assert.equal(<string>claim.version, "v 1.2");', 'assert.equal(<string>claim.version, "v 9.9");'],
    ];
    const tests = (title: (at: number) => string, side: 1 | 2) => ['import assert from "node:assert/strict";', 'import { test } from "node:test";', ...cases.map((one, at) => `test("${title(at)} · ${one[0]}", () => {\n  ${one[side]}\n});`), ""].join("\n");
    mkdirSync(join(dir, "packages/session-management/src"), { recursive: true });
    writeFileSync(join(dir, file), tests((at) => `11.${at + 1}`, 1));
    git("add", "-A");
    git("commit", "-q", "-m", "before");

    writeFileSync(join(dir, file), tests((at) => `session-management 5.${at + 101}`, 2));
    git("add", "-A");
    assert.deepEqual(redsOf(branchDiff(dir, "main"), dir).map(({ test }) => test), [
      "session-management 5.107 · expected value",
      "session-management 5.108 · expected string",
      "session-management 5.109 · expected string beside a message",
      "session-management 5.110 · expected string under a matcher",
      "session-management 5.111 · message words",
      "session-management 5.112 · helper on assert",
      "session-management 5.113 · helper of its own",
      "session-management 5.114 · substituted template",
      "session-management 5.115 · value given to fail",
      "session-management 5.116 · expected string after an angle cast",
    ]);
  } finally {
    await removeTemp(dir);
  }
});

async function listedOnceRenumbered(cases: [words: string, before: string, after: string][]): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "qa-cited-in-place-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    const file = "packages/session-management/src/claims.test.ts";
    const tests = (first: number, side: 1 | 2) => ['import assert from "node:assert/strict";', 'import { test } from "node:test";', ...cases.map((one, at) => `test("${first}.${at + 1} · ${one[0]}", () => {\n  ${one[side]}\n});`), ""].join("\n");
    mkdirSync(join(dir, "packages/session-management/src"), { recursive: true });
    writeFileSync(join(dir, file), tests(11, 1));
    git("add", "-A");
    git("commit", "-q", "-m", "before");

    writeFileSync(join(dir, file), tests(5, 2));
    git("add", "-A");
    return redsOf(branchDiff(dir, "main"), dir).map(({ test }) => test);
  } finally {
    await removeTemp(dir);
  }
}

test("15.85 · a test renumbered in place whose expected string's number changed is listed though an earlier argument holds a comma between TypeScript type arguments", async () => {
  assert.deepEqual(await listedOnceRenumbered([
    ["a call's type arguments", 'assert.equal(read<Record<string, string>>(), "v 1.2");', 'assert.equal(read<Record<string, string>>(), "v 9.9");'],
    ["a constructor's type arguments", 'assert.equal(new Map<string, number>().label, "v 1.2");', 'assert.equal(new Map<string, number>().label, "v 9.9");'],
    ["a cast's type arguments", 'assert.equal(claim as Record<string, string>, "v 1.2");', 'assert.equal(claim as Record<string, string>, "v 9.9");'],
  ]), [
    "5.1 · a call's type arguments",
    "5.2 · a constructor's type arguments",
    "5.3 · a cast's type arguments",
  ]);
});

test("15.85 · a test renumbered in place whose only change is the number cited in the string message of assert.fail, or of throws, rejects, doesNotThrow or doesNotReject with or without an error matcher before it, is not listed", async () => {
  assert.deepEqual(await listedOnceRenumbered([
    ["fail", 'assert.fail("late (11.11)");', 'assert.fail("late (5.111)");'],
    ["throws, second", 'assert.throws(release, "late (11.11)");', 'assert.throws(release, "late (5.111)");'],
    ["rejects, second", 'await assert.rejects(release, "late (11.11)");', 'await assert.rejects(release, "late (5.111)");'],
    ["doesNotThrow, second", 'assert.doesNotThrow(release, "late (11.11)");', 'assert.doesNotThrow(release, "late (5.111)");'],
    ["doesNotReject, second", 'await assert.doesNotReject(release, "late (11.11)");', 'await assert.doesNotReject(release, "late (5.111)");'],
    ["doesNotThrow, third", 'assert.doesNotThrow(release, TypeError, "late (11.11)");', 'assert.doesNotThrow(release, TypeError, "late (5.111)");'],
    ["doesNotReject, third", 'await assert.doesNotReject(release, TypeError, "late (11.11)");', 'await assert.doesNotReject(release, TypeError, "late (5.111)");'],
    ["throws, a template with no substitution", 'assert.throws(release, `late (11.11)`);', 'assert.throws(release, `late (5.111)`);'],
  ]), []);
});

test("15.85 · a test renumbered in place whose only change is the number cited in a message after arguments holding commas between TypeScript type arguments, or < and > comparisons, is not listed", async () => {
  assert.deepEqual(await listedOnceRenumbered([
    ["third, after type arguments", 'assert.equal(read<Record<string, string>>(), 1, "late (11.11)");', 'assert.equal(read<Record<string, string>>(), 1, "late (5.111)");'],
    ["second, after type arguments", 'assert.ok(read<Map<string, number>>(), "late (11.11)");', 'assert.ok(read<Map<string, number>>(), "late (5.111)");'],
    ["third, after comparisons", 'assert.equal(low < high, high > low, "ordered (11.11)");', 'assert.equal(low < high, high > low, "ordered (5.111)");'],
  ]), []);
});

async function listedTemplates(lines: readonly string[], saved: readonly (string | null)[], unchanged: readonly number[] = []): Promise<{ line: number; test: string; red: boolean }[]> {
  const dir = mkdtempSync(join(tmpdir(), "qa-template-"));
  try {
    const file = "packages/library/src/a.test.ts";
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    writeFileSync(join(dir, file), ['import { test } from "node:test";', ...lines, ""].join("\n"));
    mkdirSync(join(dir, ".pgtest"));
    writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), saved.map((name) => JSON.stringify({ head: "abc", file, test: name })).join("\n") + "\n");
    const all = ['import { test } from "node:test";', ...lines];
    const diff = [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -1,${unchanged.length} +1,${all.length} @@`, ...all.map((line, at) => `${unchanged.includes(at + 1) ? " " : "+"}${line}`)].join("\n");
    return redsOf(diff, dir).map(({ line, test, red }) => ({ line, test, red }));
  } finally {
    await removeTemp(dir);
  }
}

test("15.86 · a test declared in a loop with a template title is listed by its source title, red when a saved run's name, bare or under a suite, fits its fixed parts in order or its file failed to load, and not red when the name misses a part, holds them out of order or overlapping, or has text outside them", async () => {
  assert.deepEqual(await listedTemplates([
    'for (const how of ["a comma", "a quote"]) {',
    '  test(`1.1 · with ${how} it reads`, () => {});',
    '  test(`1.2 · under ${how.toUpperCase()} it reads`, () => {});',
    '  test(`1.3 · ${how === "a comma" ? "one" : "two"} then ${how} ends`, () => {});',
    '  test(`1.4 · reads the file${how.slice(99)}`, () => {});',
    '  test(`1.5 · misses ${how} at its end`, () => {});',
    '  test(`1.6 · runs on ${how} to the end`, () => {});',
    '  test(`1.7 · starts ${how} here`, () => {});',
    '  test(`1.8 · ${how} alpha ${how} beta ${how} gamma`, () => {});',
    '  test(`1.9 · from ${how} to end`, () => {});',
    "}",
  ], [
    "1.1 · with a comma it reads",
    "outer › inner › 1.2 · under A QUOTE it reads",
    "1.3 · two then a quote ends",
    "1.4 · reads the file",
    "1.5 · misses a comma at its",
    "1.6 · runs on a comma to the end and more",
    "again 1.7 · starts a comma here",
    "1.8 · x beta y alpha z gamma",
    "1.9 · from to end",
  ]), [
    { line: 3, test: "1.1 · with ${how} it reads", red: true },
    { line: 4, test: "1.2 · under ${how.toUpperCase()} it reads", red: true },
    { line: 5, test: '1.3 · ${how === "a comma" ? "one" : "two"} then ${how} ends', red: true },
    { line: 6, test: "1.4 · reads the file${how.slice(99)}", red: true },
    { line: 7, test: "1.5 · misses ${how} at its end", red: false },
    { line: 8, test: "1.6 · runs on ${how} to the end", red: false },
    { line: 9, test: "1.7 · starts ${how} here", red: false },
    { line: 10, test: "1.8 · ${how} alpha ${how} beta ${how} gamma", red: false },
    { line: 11, test: "1.9 · from ${how} to end", red: false },
  ]);
  assert.deepEqual(await listedTemplates(['test(`1.10 · never loaded ${how}`, () => {});'], [null]), [{ line: 2, test: "1.10 · never loaded ${how}", red: true }]);
});

test("15.86 · a template title's fixed parts are matched as text with their escapes read, not as a pattern", async () => {
  assert.deepEqual(await listedTemplates([
    'test(`2.1 · matches (.*) for ${how}`, () => {});',
    'test(`2.2 · reads a.ts for ${how}`, () => {});',
    'test(`2.3 · is [x]+ ${how}? (yes)`, () => {});',
    'test(`2.4 · says \\"${how}\\" \\u00b7 \\x41 \\`tick\\``, () => {});',
    'test(`2.5 · prints \\${HOME} for ${how}`, () => {});',
    'test(`2.6 · prints \\${HOME}`, () => {});',
  ], [
    "2.1 · matches anything for a comma",
    "2.2 · reads axts for a comma",
    "2.3 · is [x]+ a comma? (yes)",
    '2.4 · says "a comma" · A `tick`',
    "2.5 · prints ${HOME} for a comma",
    "2.6 · prints ${HOME}",
  ]), [
    { line: 2, test: "2.1 · matches (.*) for ${how}", red: false },
    { line: 3, test: "2.2 · reads a.ts for ${how}", red: false },
    { line: 4, test: "2.3 · is [x]+ ${how}? (yes)", red: true },
    { line: 5, test: '2.4 · says \\"${how}\\" \\u00b7 \\x41 \\`tick\\`', red: true },
    { line: 6, test: "2.5 · prints \\${HOME} for ${how}", red: true },
    { line: 7, test: "2.6 · prints ${HOME}", red: true },
  ]);
});

test("15.86 · a template title is not red on a saved name that is another test's own literal title in its file, nor on any name when it has no letter or digit outside its expressions", async () => {
  assert.deepEqual(await listedTemplates([
    'test("3.1 · with a literal twin", () => {});',
    'test(`3.1 · with ${how}`, () => {});',
    'test("3.2 · with a new literal", () => {});',
    'test(`3.2 · with ${how}`, () => {});',
    'test("3.3 · with the literal sibling", () => {});',
    'test(`3.3 · with ${how}`, () => {});',
    "test(`${how}`, () => {});",
    "test(`${how} → (${what})!`, () => {});",
    "test(`${how} is kept`, () => {});",
    "test(`${how} 4`, () => {});",
  ], [
    "3.1 · with a literal twin",
    "outer › 3.2 · with a new literal",
    "3.3 · with the literal sibling",
    "3.3 · with a loop",
    "left → (right)!",
    "suite › row is kept",
    "row 4",
  ], [2, 6]), [
    { line: 3, test: "3.1 · with ${how}", red: false },
    { line: 4, test: "3.2 · with a new literal", red: true },
    { line: 5, test: "3.2 · with ${how}", red: false },
    { line: 7, test: "3.3 · with ${how}", red: true },
    { line: 8, test: "${how}", red: false },
    { line: 9, test: "${how} → (${what})!", red: false },
    { line: 10, test: "${how} is kept", red: true },
    { line: 11, test: "${how} 4", red: true },
  ]);
});

test("15.86 · a template title whose expression holds a nested template string, braces or quotes is listed by its source title at its line, red when a saved name fits its fixed parts and not when none does, and tests declared after it keep their lines", async () => {
  assert.deepEqual(await listedTemplates([
    'test(`9.1 · adds ${n > 1 ? `${n} items` : "one"} to it`, () => {});',
    'test(`9.2 · drops ${n > 1 ? `${n} items` : "one"} from it`, () => {});',
    'test(`9.3 · says ${ok ? `it\'s {${n}` : "}"} aloud`, () => {});',
    'test(`9.4 · quotes ${how === "}" ? `"${ok ? `{` : ""}` : \'`\'} back`, () => {});',
    'test("9.5 · comes after them", () => {',
    "  check(1);",
    "});",
    'test(`9.6 · ends ${how} too`, () => {});',
  ], [
    "9.1 · adds 2 items to it",
    "9.2 · drops 2 items from them",
    "suite › 9.3 · says it's {2 aloud",
    '9.4 · quotes "{ back',
    "9.5 · comes after them",
    "9.6 · ends this too",
  ]), [
    { line: 2, test: '9.1 · adds ${n > 1 ? `${n} items` : "one"} to it', red: true },
    { line: 3, test: '9.2 · drops ${n > 1 ? `${n} items` : "one"} from it', red: false },
    { line: 4, test: '9.3 · says ${ok ? `it\'s {${n}` : "}"} aloud', red: true },
    { line: 5, test: '9.4 · quotes ${how === "}" ? `"${ok ? `{` : ""}` : \'`\'} back', red: true },
    { line: 6, test: "9.5 · comes after them", red: true },
    { line: 9, test: "9.6 · ends ${how} too", red: true },
  ]);
});

test("15.86 · a suite's name never supplies part of a template title, whose expressions cross no suite separator, while its test's own name under a suite counts, as does a title whose own fixed text holds that separator", async () => {
  assert.deepEqual(await listedTemplates([
    'test(`reads ${what} twice`, () => {});',
    'test(`${what} loads ${how} fast`, () => {});',
    'test(`sorts ${up ? "a › z" : "z › a"} rows`, () => {});',
    'test(`go ${where} › then ${how} rests`, () => {});',
    'test(`menu › ${item} opens`, () => {});',
    'test(`opens ${what} › shuts ${how}`, () => {});',
  ], [
    "reads a file › writes nothing twice",
    "a page loads › saves fast",
    "sorts › by name rows",
    "go home › away › then it rests",
    "menu › File opens",
    "outer › inner › opens a door › shuts it",
  ]), [
    { line: 2, test: "reads ${what} twice", red: false },
    { line: 3, test: "${what} loads ${how} fast", red: false },
    { line: 4, test: 'sorts ${up ? "a › z" : "z › a"} rows', red: false },
    { line: 5, test: "go ${where} › then ${how} rests", red: false },
    { line: 6, test: "menu › ${item} opens", red: true },
    { line: 7, test: "opens ${what} › shuts ${how}", red: true },
  ]);
  assert.deepEqual(await listedTemplates(['test(`reads ${what} twice`, () => {});'], ["suite › reads a file twice"]), [{ line: 2, test: "reads ${what} twice", red: true }]);
});

test("15.86 · a template title renumbered, reworded or moved after its red run keeps that run, while a copy or a new test beside a template still holding its number or words does not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-template-moved-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    const from = "packages/website/src/a.test.ts";
    const to = "packages/teaching-cards/src/b.test.ts";
    const renumbered = "packages/library/src/c.test.ts";
    const reworded = "packages/library/src/g.test.ts";
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    mkdirSync(join(dir, "packages/website/src"), { recursive: true });
    mkdirSync(join(dir, "packages/teaching-cards/src"), { recursive: true });
    writeFileSync(join(dir, ".gitignore"), ".pgtest/\n");
    writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "work");
    const tests = (titles: string[], bodies: string[]) => ['import { test } from "node:test";', ...titles.map((title, at) => `test(\`${title}\`, () => {\n  ${bodies[at]}\n});`), ""].join("\n");
    writeFileSync(join(dir, from), tests(["website 3.4 · moves ${what} with its file"], ["check(1, 1);"]));
    writeFileSync(join(dir, renumbered), tests(["2.23 · renumbered ${what}", "2.30 · kept ${what}"], ["check(2, 2);", "check(3, 3);"]));
    writeFileSync(join(dir, reworded), tests(["2.60 · reads ${what}"], ["check(6, 6);"]));
    git("add", "-A");
    git("commit", "-q", "-m", "tests");
    const seen = git("rev-parse", "HEAD");
    mkdirSync(join(dir, ".pgtest"));
    writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), [
      { file: from, test: "website 3.4 · moves a row with its file" },
      { file: renumbered, test: "suite › 2.23 · renumbered a row" },
      { file: renumbered, test: "2.30 · kept a row" },
      { file: reworded, test: "2.60 · reads a row" },
    ].map((row) => JSON.stringify({ head: seen, ...row })).join("\n") + "\n");

    git("mv", from, to);
    writeFileSync(join(dir, to), tests(["teaching-cards 1.2 · moves ${what} with its file"], ["check(1, 1);"]));
    writeFileSync(join(dir, renumbered), tests(
      ["2.24 · renumbered ${what}", "2.30 · kept ${what}", "2.30 · a new sibling", "2.31 · kept ${what}"],
      ["check(2, 2);", "check(3, 3);", "check(4, 4);", "check(5, 5);"],
    ));
    writeFileSync(join(dir, reworded), tests(["2.60 · now reads ${what} again"], ["check(6, 6);"]));
    git("add", "-A");
    git("commit", "-q", "-m", "move and renumber");

    assert.deepEqual(redsOf(branchDiff(dir, "main"), dir).map(({ file, test, red }) => ({ file, test, red })).sort((a, b) => a.test.localeCompare(b.test)), [
      { file: renumbered, test: "2.24 · renumbered ${what}", red: true },
      { file: renumbered, test: "2.30 · a new sibling", red: false },
      { file: renumbered, test: "2.30 · kept ${what}", red: true },
      { file: renumbered, test: "2.31 · kept ${what}", red: false },
      { file: reworded, test: "2.60 · now reads ${what} again", red: true },
      { file: to, test: "teaching-cards 1.2 · moves ${what} with its file", red: true },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.86 · a template title whose fixed text holds \" › \", renumbered in place or moved to another file after its red run, keeps a run saved bare or under a suite, while a moved one does not take another test's run whose earlier segment differs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-template-separator-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    const from = "packages/website/src/a.test.ts";
    const to = "packages/teaching-cards/src/b.test.ts";
    const renumbered = "packages/library/src/c.test.ts";
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    mkdirSync(join(dir, "packages/website/src"), { recursive: true });
    mkdirSync(join(dir, "packages/teaching-cards/src"), { recursive: true });
    writeFileSync(join(dir, ".gitignore"), ".pgtest/\n");
    writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "work");
    const tests = (...cases: [title: string, body: string][]) => ['import { test } from "node:test";', ...cases.map(([title, body]) => `test(\`${title}\`, () => {\n  ${body}\n});`), ""].join("\n");
    writeFileSync(join(dir, renumbered), tests(
      ["2.1 · opens ${what} › shuts ${how}", "check(1, 1);"],
      ["2.3 · lifts ${what} › drops ${how}", "check(2, 2);"],
      ["2.5 · tray › ${item} folds", "check(7, 7);"],
    ));
    writeFileSync(join(dir, from), tests(
      ["3.1 · fills ${what} › drains ${how}", "check(3, 3);"],
      ["website 3.2 · packs ${what} › ships ${how}", "check(4, 4);"],
      ["3.3 · winds ${what} › rests ${how}", "check(5, 5);"],
      ["3.4 · unwinds ${what} › rests ${how}", "check(6, 6);"],
      ["3.5 · tabs › ${item} closes", "check(8, 8);"],
      ["3.6 · menu › ${item} opens", "check(9, 9);"],
      ["3.7 · page › ${item} opens", "check(10, 10);"],
    ));
    git("add", "-A");
    git("commit", "-q", "-m", "tests");
    const seen = git("rev-parse", "HEAD");
    mkdirSync(join(dir, ".pgtest"));
    writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), [
      { file: renumbered, test: "2.1 · opens a door › shuts it" },
      { file: renumbered, test: "suite › 2.3 · lifts a lid › drops it" },
      { file: from, test: "3.1 · fills a cup › drains it" },
      { file: from, test: "outer › inner › website 3.2 · packs a box › ships it" },
      { file: from, test: "3.4 · unwinds a spring › rests it" },
      { file: renumbered, test: "2.5 · tray › File folds" },
      { file: from, test: "outer › 3.5 · tabs › File closes" },
      { file: from, test: "3.7 · page › File opens" },
    ].map((row) => JSON.stringify({ head: seen, ...row })).join("\n") + "\n");

    git("mv", from, to);
    writeFileSync(join(dir, renumbered), tests(
      ["2.2 · opens ${what} › shuts ${how}", "check(1, 1);"],
      ["2.4 · lifts ${what} › drops ${how}", "check(2, 2);"],
      ["2.6 · tray › ${item} folds", "check(7, 7);"],
    ));
    writeFileSync(join(dir, to), tests(
      ["3.1 · fills ${what} › drains ${how}", "check(3, 3);"],
      ["teaching-cards 1.2 · packs ${what} › ships ${how}", "check(4, 4);"],
      ["3.3 · winds ${what} › rests ${how}", "check(5, 5);"],
      ["teaching-cards 1.3 · tabs › ${item} closes", "check(8, 8);"],
      ["3.6 · menu › ${item} opens", "check(9, 9);"],
    ));
    git("add", "-A");
    git("commit", "-q", "-m", "move and renumber");

    assert.deepEqual(redsOf(branchDiff(dir, "main"), dir).map(({ file, test, red }) => ({ file, test, red })).sort((a, b) => a.test.localeCompare(b.test)), [
      { file: renumbered, test: "2.2 · opens ${what} › shuts ${how}", red: true },
      { file: renumbered, test: "2.4 · lifts ${what} › drops ${how}", red: true },
      { file: renumbered, test: "2.6 · tray › ${item} folds", red: true },
      { file: to, test: "3.1 · fills ${what} › drains ${how}", red: true },
      { file: to, test: "3.3 · winds ${what} › rests ${how}", red: false },
      { file: to, test: "3.6 · menu › ${item} opens", red: false },
      { file: to, test: "teaching-cards 1.2 · packs ${what} › ships ${how}", red: true },
      { file: to, test: "teaching-cards 1.3 · tabs › ${item} closes", red: true },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.86 · a saved red kill run of the change naming a test that fits a template title makes it red in the change's own checkout and an outside one; one that is not red or names another test's literal title leaves it listed with no saved red run and taken as a red-run hit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    const other = branchCheckout();
    try {
      const file = "packages/library/src/a.test.ts";
      writeFileSync(join(dir, file), [
        'import { describe, test } from "node:test";',
        'describe("a", () => {',
        '  for (const what of ["a row", "a card"]) {',
        '    test(`1.1 · killed for ${what}`, () => {});',
        '    test(`1.2 · never red for ${what}`, () => {});',
        '    test(`1.3 · keeps ${what}`, () => {});',
        "  }",
        '  test("1.3 · keeps its literal", () => {});',
        "});",
        "",
      ].join("\n"));
      execFileSync("git", ["add", "--", file], { cwd: dir });
      const there = "plugins/voice/src/door.test.ts";
      mkdirSync(join(other, "plugins/voice/src"), { recursive: true });
      writeFileSync(join(other, there), 'import { test } from "node:test";\nfor (const what of ["a row"]) test(`2.1 · killed there for ${what}`, () => {});\n');
      execFileSync("git", ["add", "--", there], { cwd: other });
      await savedKill(storytree, library.name, increment, 1, { test: file, red: true, failing: [`${file}:4:5 a › 1.1 · killed for a card`] });
      await savedKill(storytree, library.name, increment, 2, { test: file, red: false, failing: [`${file}:5:5 a › 1.2 · never red for a row`] });
      await savedKill(storytree, library.name, increment, 3, { test: file, red: true, failing: [`${file}:8:3 a › 1.3 · keeps its literal`] });
      await savedKill(storytree, library.name, increment, 4, { test: there, red: true, failing: [`${there}:2:32 2.1 · killed there for a row`] });

      const brief = await reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(other)]);
      assert.deepEqual(brief.reds, [
        { file, line: 4, test: "1.1 · killed for ${what}", red: true },
        { file, line: 5, test: "1.2 · never red for ${what}", red: false },
        { file, line: 6, test: "1.3 · keeps ${what}", red: false },
        { file, line: 8, test: "1.3 · keeps its literal", red: true },
        { folder: other, file: there, line: 2, test: "2.1 · killed there for ${what}", red: true },
      ]);
      assert.ok(briefText(brief).split("\n").includes(`  ${file}:5  1.2 · never red for \${what}  no saved red run`), briefText(brief));

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      const asked = (name: string) => `new test ${name}: no saved red run names it failing; run it red against the code without the change, or say why it could not fail first`;
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN).map(({ file: hitFile, line, found }) => ({ file: hitFile, line, found })), [
        { file, line: 5, found: asked("1.2 · never red for ${what}") },
        { file, line: 6, found: asked("1.3 · keeps ${what}") },
      ]);
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

const HELPERS = [
  'import { test } from "node:test";',
  "export function contractOn(backend: { label: string }) {",
  "  return (number: string, title: string, body: () => void) => {",
  "    test(`${number} [${backend.label}] ${title}`, body);",
  "  };",
  "}",
  "export const pinned = (number: string, title: string, body: () => void) => {",
  "  test(`${number} · pinned ${title}`, body);",
  "};",
  "",
].join("\n");

function sameFileHelper(calls: readonly string[]): string {
  return [
    'import { test } from "node:test";',
    "function madeOn(backend: { label: string }) {",
    "  return (number: string, title: string, body: () => void) => {",
    "    test(`${number} <${backend.label}> ${title}`, body);",
    "  };",
    "}",
    'for (const backend of [{ label: "memory" }]) {',
    "  const contract = (number: string, title: string, body: () => void) => {",
    "    test(`${number} [${backend.label}] ${title}`, body);",
    "  };",
    "  const made = madeOn(backend);",
    ...calls,
    "}",
    "",
  ].join("\n");
}

function importingHelper(calls: readonly string[], from = "./testing/work-in-flight.js"): string {
  return ['import assert from "node:assert/strict";', `import { contractOn } from "${from}";`, 'const contract = contractOn({ label: "memory" });', ...calls, ""].join("\n");
}

function committing(dir: string): { git: (...args: string[]) => string; put: (files: Record<string, string>) => void } {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const put = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    git("add", "--", ...Object.keys(files));
  };
  return { git, put };
}

test("15.91 · a new call of a helper declared in the test's file or imported by it, under an alias too, or returned by such a function, is listed by the title the call gives, red when a saved red run or kill run names it and otherwise taken as a red-run hit, while a call of an import that cannot be read lists nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      const { git, put } = committing(dir);
      const same = "packages/library/src/same.test.ts";
      const imported = "packages/library/src/imported.test.ts";
      put({ "packages/library/src/testing/work-in-flight.ts": HELPERS, [same]: sameFileHelper([]) });
      git("commit", "-qm", "helpers");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      put({
        [same]: sameFileHelper([
          '  contract("10.1", "reads a row", () => {});',
          '  contract("10.2", "never seen red", () => {});',
          '  made("10.3", "returned here", () => {});',
        ]),
        [imported]: [
          'import { contractOn, pinned as held } from "./testing/work-in-flight.js";',
          'import { gone } from "./testing/missing.js";',
          'const contract = contractOn({ label: "memory" });',
          'contract("10.4", "reads from the import", () => {});',
          'contract("10.5", "no run from the import", () => {});',
          'held("10.6", "aliased", () => {});',
          'contract("10.7", "killed", () => {});',
          'gone("10.8", "through a helper that cannot be read", () => {});',
          "",
        ].join("\n"),
      });
      const head = git("rev-parse", "HEAD");
      mkdirSync(join(dir, ".pgtest"));
      writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), [
        { file: same, test: "10.1 [memory] reads a row" },
        { file: same, test: "10.2 [memory] seen red under other words" },
        { file: same, test: "suite › 10.3 <memory> returned here" },
        { file: imported, test: "10.4 [memory] reads from the import" },
        { file: imported, test: "10.6 · pinned aliased" },
      ].map((row) => JSON.stringify({ head, ...row })).join("\n") + "\n");
      await savedKill(storytree, library.name, increment, 1, { test: imported, red: true, failing: [`${imported}:7:1 10.7 [memory] killed`] });

      const brief = await reviews.brief(library, increment, worktreeChange(dir));
      assert.deepEqual(brief.reds, [
        { file: imported, line: 4, test: "10.4 [${backend.label}] reads from the import", red: true },
        { file: imported, line: 5, test: "10.5 [${backend.label}] no run from the import", red: false },
        { file: imported, line: 6, test: "10.6 · pinned aliased", red: true },
        { file: imported, line: 7, test: "10.7 [${backend.label}] killed", red: true },
        { file: same, line: 12, test: "10.1 [${backend.label}] reads a row", red: true },
        { file: same, line: 13, test: "10.2 [${backend.label}] never seen red", red: false },
        { file: same, line: 14, test: "10.3 <${backend.label}> returned here", red: true },
      ]);
      assert.ok(briefText(brief).split("\n").includes(`  ${imported}:5  10.5 [\${backend.label}] no run from the import  no saved red run`), briefText(brief));

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      const asked = (name: string) => `new test ${name}: no saved red run names it failing; run it red against the code without the change, or say why it could not fail first`;
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN).map(({ file, line, found }) => ({ file, line, found })), [
        { file: imported, line: 5, found: asked("10.5 [${backend.label}] no run from the import") },
        { file: same, line: 13, found: asked("10.2 [${backend.label}] never seen red") },
      ]);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.91 · a helper call edited in place under the same title is not new, nor is one moved to another file with its body unchanged or its assertions unchanged, while one given new words or a changed assertion is listed", async () => {
  const dir = branchCheckout();
  try {
    const { git, put } = committing(dir);
    const edited = "packages/library/src/edited.test.ts";
    const from = "packages/library/src/from.test.ts";
    const to = "packages/library/src/moved.test.ts";
    put({
      "packages/library/src/testing/work-in-flight.ts": HELPERS,
      [edited]: sameFileHelper([
        '  contract("10.10", "edited in place", () => { check(1, 1); });',
        '  contract("10.11", "old words", () => { check(2, 2); });',
      ]),
      [from]: importingHelper([
        'contract("10.12", "edited through the import", () => { check(3, 3); });',
        'contract("5.1", "carried over", () => { check(9, 9); });',
        'contract("5.2", "reworked", () => { const one = 1; assert.equal(total(), one); });',
        'contract("5.3", "assertion changed", () => { assert.equal(total(), 3); });',
      ]),
    });
    git("commit", "-qm", "tests");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    put({
      [edited]: sameFileHelper([
        '  contract("10.10", "edited in place", () => { check(1, 2); });',
        '  contract("10.11", "new words", () => { check(4, 4); });',
      ]),
      [from]: importingHelper(['contract("10.12", "edited through the import", () => { check(3, 4); });']),
      [to]: importingHelper([
        'contract("6.1", "carried over", () => { check(9, 9); });',
        'contract("6.2", "reworked", () => { const one = 2 - 1; assert.equal(total(), one); });',
        'contract("6.3", "assertion changed", () => { assert.equal(total(), 4); });',
      ]),
    });
    git("commit", "-qm", "edit and move");

    assert.deepEqual(redsOf(branchDiff(dir, "origin/main"), dir), [
      { file: edited, line: 13, test: "10.11 [${backend.label}] new words", red: false },
      { file: to, line: 6, test: "6.3 [${backend.label}] assertion changed", red: false },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.91 · a helper call renumbered in place or moved to another file after its red run keeps that run, its imported helper read as it stood at the earlier commit, while a new call beside it does not", async () => {
  const dir = branchCheckout();
  try {
    const { git, put } = committing(dir);
    const renumbered = "packages/library/src/c.test.ts";
    const from = "packages/website/src/d.test.ts";
    const to = "packages/teaching-cards/src/e.test.ts";
    put({
      ".gitignore": ".pgtest/\n",
      "packages/library/src/testing/work-in-flight.ts": HELPERS,
      "packages/website/src/testing/flight.ts": HELPERS,
      [renumbered]: importingHelper([
        'contract("2.23", "renumbered in place", () => { check(1, 1); });',
      ]),
      [from]: importingHelper(['contract("3.4", "moves with its file", () => { check(2, 2); });'], "./testing/flight.js"),
    });
    git("commit", "-qm", "tests");
    const head = git("rev-parse", "HEAD");
    mkdirSync(join(dir, ".pgtest"));
    writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), [
      { file: renumbered, test: "2.23 [memory] renumbered in place" },
      { file: from, test: "suite › 3.4 [memory] moves with its file" },
    ].map((row) => JSON.stringify({ head, ...row })).join("\n") + "\n");

    mkdirSync(join(dir, "packages/teaching-cards/src/testing"), { recursive: true });
    git("mv", from, to);
    git("mv", "packages/website/src/testing/flight.ts", "packages/teaching-cards/src/testing/shared.ts");
    git("mv", "packages/library/src/testing/work-in-flight.ts", "packages/library/src/testing/contracts.ts");
    put({
      [renumbered]: importingHelper([
        'contract("2.24", "renumbered in place", () => { check(1, 1); });',
        'contract("2.31", "a new sibling", () => { check(3, 3); });',
      ], "./testing/contracts.js"),
      [to]: importingHelper(['contract("1.2", "moves with its file", () => { check(2, 2); });'], "./testing/shared.js"),
    });
    git("commit", "-qm", "move and renumber");

    assert.deepEqual(redsOf(branchDiff(dir, "origin/main"), dir).map(({ file, test, red }) => ({ file, test, red })).sort((a, b) => a.test.localeCompare(b.test)), [
      { file: to, test: "1.2 [${backend.label}] moves with its file", red: true },
      { file: renumbered, test: "2.24 [${backend.label}] renumbered in place", red: true },
      { file: renumbered, test: "2.31 [${backend.label}] a new sibling", red: false },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.91 · a same-file helper added with its calls lists the calls and not its own test call, when that title holds no letter or digit outside its expressions, while a helper title with words or a number of its own, a template outside any helper, and a template newly added to a helper whose calls are not added are still listed", async () => {
  const dir = branchCheckout();
  try {
    const { git, put } = committing(dir);
    const file = "packages/library/src/own.test.ts";
    const source = (added: { inside: readonly string[]; after: readonly string[] }) => [
      'import { test } from "node:test";',
      'const backend = { label: "memory" };',
      "const quiet = (number: string, title: string, body: () => void) => {",
      "  test(`${number} [${backend.label}] ${title}`, body);",
      ...added.inside,
      "};",
      'quiet("10.80", "an old call", () => {});',
      ...added.after,
      "",
    ].join("\n");
    put({ [file]: source({ inside: [], after: [] }) });
    git("commit", "-qm", "an old helper");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    const now = source({
      inside: ["  test(`${number} <${backend.label}> ${title}`, body);"],
      after: [
        "const contract = (number: string, title: string, body: () => void) => {",
        "  test(`${number} {${backend.label}} ${title}`, body);",
        "};",
        "function madeOn(on: { label: string }) {",
        "  return (number: string, title: string, body: () => void) => {",
        "    test(`${number} (${on.label}) ${title}`, body);",
        "  };",
        "}",
        "const made = madeOn(backend);",
        "const numbered = (title: string, body: () => void) => {",
        "  test(`10.90 [${backend.label}] ${title}`, body);",
        "};",
        "const stored = (number: string, title: string, body: () => void) => {",
        "  test(`${number} stored in ${backend.label}: ${title}`, body);",
        "};",
        'for (const how of ["a row"]) test(`${how}`, () => {});',
        'contract("10.81", "reads a row", () => {});',
        'made("10.82", "returned here", () => {});',
        'numbered("numbered by itself", () => {});',
        'stored("10.91", "kept rows", () => {});',
      ],
    });
    put({ [file]: now });
    git("commit", "-qm", "helpers with their calls");

    const at = (text: string) => now.split("\n").findIndex((line) => line.includes(text)) + 1;
    assert.deepEqual(redsOf(branchDiff(dir, "origin/main"), dir), [
      { file, line: at("<${backend.label}>"), test: "${number} <${backend.label}> ${title}", red: false },
      { file, line: at("`10.90 ["), test: "10.90 [${backend.label}] ${title}", red: false },
      { file, line: at("stored in ${backend.label}"), test: "${number} stored in ${backend.label}: ${title}", red: false },
      { file, line: at("test(`${how}`"), test: "${how}", red: false },
      { file, line: at('contract("10.81"'), test: "10.81 {${backend.label}} reads a row", red: false },
      { file, line: at('made("10.82"'), test: "10.82 (${on.label}) returned here", red: false },
      { file, line: at('numbered("numbered'), test: "10.90 [${backend.label}] numbered by itself", red: false },
      { file, line: at('stored("10.91"'), test: "10.91 stored in ${backend.label}: kept rows", red: false },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.47 · helper calls whose test file moves to another folder with the helper it imports, renumbered, their setup reworked or the file around them rewritten, are not new, while one whose assertion changed is", async () => {
  const dir = branchCheckout();
  try {
    const { git, put } = committing(dir);
    const from = "packages/website/src";
    const to = "packages/teaching-cards/src";
    const setup = (word: string) => Array.from({ length: 12 }, (_, at) => `const ${word}${at} = "${word} number ${at}";`);
    put({
      [`${from}/testing/work-in-flight.ts`]: HELPERS,
      [`${from}/a.test.ts`]: importingHelper([
        ...setup("kept"),
        'contract("5.1", "carried over", () => { check(9, 9); });',
        'contract("5.2", "reworked", () => { const one = 1; assert.equal(total(), one); });',
        'contract("5.3", "assertion changed", () => { assert.equal(total(), 3); });',
      ]),
      [`${from}/b.test.ts`]: importingHelper([...setup("before"), 'contract("5.4", "same words", () => { check(8, 8); });']),
    });
    git("commit", "-qm", "tests");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    mkdirSync(join(dir, to, "testing"), { recursive: true });
    for (const file of ["testing/work-in-flight.ts", "a.test.ts", "b.test.ts"]) git("mv", `${from}/${file}`, `${to}/${file}`);
    const moved = importingHelper([
      ...setup("kept"),
      'contract("6.1", "carried over", () => { check(9, 9); });',
      'contract("6.2", "reworked", () => { const one = 2 - 1; assert.equal(total(), one); });',
      'contract("6.3", "assertion changed", () => { assert.equal(total(), 4); });',
    ]);
    put({
      [`${to}/a.test.ts`]: moved,
      [`${to}/b.test.ts`]: importingHelper([...setup("rewritten").map((line) => line.toUpperCase().replace("CONST", "let")), 'contract("5.4", "same words", () => { check(8, 8); });']),
    });
    git("commit", "-qm", "move");

    assert.deepEqual(redsOf(branchDiff(dir, "origin/main"), dir), [
      { file: `${to}/a.test.ts`, line: moved.split("\n").findIndex((line) => line.includes('"6.3"')) + 1, test: "6.3 [${backend.label}] assertion changed", red: false },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

function redsOfNewFiles(files: Record<string, string>, seen: readonly (readonly [file: string, test: string])[] = []): Promise<{ file: string; line: number; test: string; red: boolean }[]> {
  const dir = branchCheckout();
  const { git, put } = committing(dir);
  put(files);
  git("commit", "-qm", "tests");
  mkdirSync(join(dir, ".pgtest"));
  const head = git("rev-parse", "HEAD");
  writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), seen.map(([file, test]) => JSON.stringify({ head, file, test })).join("\n") + "\n");
  return Promise.resolve(redsOf(branchDiff(dir, "origin/main"), dir).filter(({ file }) => file in files)).finally(() => removeTemp(dir));
}

test("15.91 · a call of a helper that passes its title on to another helper is listed by the title it gives, red by a run naming it, and the passing line is not listed beside it, while a direct call of the other helper is", async () => {
  const file = "packages/library/src/waits.test.ts";
  const source = [
    'import { test } from "node:test";',
    'for (const backend of [{ label: "memory" }]) {',
    "  const numbered = (number: string, title: string, body: () => void): void => {",
    "    test(`${number} [${backend.label}] ${title}`, body);",
    "  };",
    '  const contract = (title: string, body: () => void): void => numbered("10.89", title, body);',
    '  const clearing = (title: string, body: () => void): void => numbered("10.99", title, body);',
    "  const unholding = (title: string, body: () => void): void => {",
    '    numbered("10.100", title, body);',
    "  };",
    '  contract("waits added together are kept", () => {});',
    '  clearing("a wait added beside it is kept", () => {});',
    '  unholding("settling takes its hold off", () => {});',
    '  numbered("10.90", "called directly", () => {});',
    "}",
    "",
  ].join("\n");
  assert.deepEqual(await redsOfNewFiles({ [file]: source }, [[file, "10.89 [memory] waits added together are kept"]]), [
    { file, line: 11, test: "10.89 [${backend.label}] waits added together are kept", red: true },
    { file, line: 12, test: "10.99 [${backend.label}] a wait added beside it is kept", red: false },
    { file, line: 13, test: "10.100 [${backend.label}] settling takes its hold off", red: false },
    { file, line: 14, test: "10.90 [${backend.label}] called directly", red: false },
  ]);
});

test("15.91 · a call of an arrow helper whose body is an expression, or of one a concise arrow returns, declared in the file or imported, is listed by its title and not beside the helper's own test call", async () => {
  const file = "packages/library/src/arrows.test.ts";
  const helpers = [
    'import { test } from "node:test";',
    "export const short = (number: string, title: string, body: () => void) => test(`${number} · short ${title}`, body);",
    "export const contractOn = (backend: { label: string }) => (number: string, title: string, body: () => void) => {",
    "  test(`${number} [${backend.label}] ${title}`, body);",
    "};",
    "",
  ].join("\n");
  const source = [
    'import { test } from "node:test";',
    'import { contractOn, short } from "./testing/arrows.js";',
    "const shout = (number: string, title: string) => String(number + title);",
    "const local = (number: string, title: string, body: () => void) => test(`${number} ${title}`, body);",
    "const madeOn = (backend: { label: string }) => (number: string, title: string, body: () => void) => {",
    "  test(`${number} <${backend.label}> ${title}`, body);",
    "};",
    'const made = madeOn({ label: "here" });',
    'const contract = contractOn({ label: "there" });',
    'shout("10.0", "declares no test");',
    'local("10.1", "in the file", () => {});',
    'short("10.2", "imported", () => {});',
    'made("10.3", "made in the file", () => {});',
    'contract("10.4", "made by an import", () => {});',
    'for (const how of ["a row"]) test(`${how}`, () => {});',
    "",
  ].join("\n");
  assert.deepEqual(await redsOfNewFiles({ [file]: source, "packages/library/src/testing/arrows.ts": helpers }, [[file, "10.1 in the file"], [file, "10.3 <here> made in the file"]]), [
    { file, line: 11, test: "10.1 in the file", red: true },
    { file, line: 12, test: "10.2 · short imported", red: false },
    { file, line: 13, test: "10.3 <${backend.label}> made in the file", red: true },
    { file, line: 14, test: "10.4 [${backend.label}] made by an import", red: false },
    { file, line: 15, test: "${how}", red: false },
  ]);
});

const STORED = [
  "export function storedOn(backend: { label: string }) {",
  "  return (number: string, title: string, body: () => void) => {",
  "    test(`${number} <${backend.label}> ${title}`, body);",
  "  };",
  "}",
  "",
].join("\n");

test("15.47 · helper calls whose helper the change moves out of a module it keeps, renumbered with their assertions unchanged, are not new while the move is staged or committed, and one whose assertion changed is", async () => {
  const dir = branchCheckout();
  try {
    const { git, put } = committing(dir);
    const kept = "packages/library/src/testing/work-in-flight.ts";
    const file = "packages/library/src/a.test.ts";
    put({
      [kept]: `${HELPERS}export const ARC = "arc";\n`,
      [file]: importingHelper([
        'contract("5.1", "carried over", () => { check(9, 9); });',
        'contract("5.2", "reworked", () => { const one = 1; assert.equal(total(), one); });',
        'contract("5.3", "assertion changed", () => { assert.equal(total(), 3); });',
      ]),
    });
    git("commit", "-qm", "tests");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    const moved = importingHelper([
      'contract("6.1", "carried over", () => { check(9, 9); });',
      'contract("6.2", "reworked", () => { const one = 2 - 1; assert.equal(total(), one); });',
      'contract("6.3", "assertion changed", () => { assert.equal(total(), 4); });',
    ], "./testing/contracts.js");
    put({ [kept]: 'export const ARC = "arc";\n', "packages/library/src/testing/contracts.ts": HELPERS, [file]: moved });
    const found = () => redsOf(branchDiff(dir, "origin/main"), dir);
    const staged = found();
    git("commit", "-qm", "move the helper");
    const committed = found();

    const listed = [{ file, line: moved.split("\n").findIndex((line) => line.includes('"6.3"')) + 1, test: "6.3 [${backend.label}] assertion changed", red: false }];
    assert.deepEqual({ staged, committed }, { staged: listed, committed: listed });
  } finally {
    await removeTemp(dir);
  }
});

test("15.47 · after a branch merges an origin/main that added a helper to a module and calls of it to a test file, those calls moved with their helper out of the module, assertions unchanged, are not new", async () => {
  const dir = branchCheckout();
  try {
    const { git, put } = committing(dir);
    const kept = "packages/library/src/testing/work-in-flight.ts";
    const file = "packages/library/src/a.test.ts";
    const calling = (imports: readonly string[], calls: readonly string[]) => [
      'import assert from "node:assert/strict";',
      ...imports,
      'const contract = contractOn({ label: "memory" });',
      'const kept = storedOn({ label: "memory" });',
      'contract("5.0", "stays", () => { check(0, 0); });',
      ...calls,
      "",
    ].join("\n");
    put({ [kept]: HELPERS, [file]: importingHelper(['contract("5.0", "stays", () => { check(0, 0); });']) });
    git("commit", "-qm", "tests");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", "-b", "mine");
    put({ "packages/library/src/own.ts": "export const own = 1;\n" });
    git("commit", "-qm", "the branch's first work");
    git("checkout", "-q", "-b", "theirs", "origin/main");
    put({
      [kept]: `${HELPERS}${STORED}`,
      [file]: calling(['import { contractOn, storedOn } from "./testing/work-in-flight.js";'], [
        'kept("5.1", "carried over", () => { check(9, 9); });',
        'kept("5.3", "assertion changed", () => { assert.equal(total(), 3); });',
      ]),
    });
    git("commit", "-qm", "main adds a helper and calls");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", "mine");
    git("merge", "-q", "--no-edit", "theirs");
    const moved = calling(['import { contractOn } from "./testing/work-in-flight.js";', 'import { storedOn } from "./testing/contracts.js";'], [
      'kept("6.1", "carried over", () => { check(9, 9); });',
      'kept("6.3", "assertion changed", () => { assert.equal(total(), 4); });',
    ]);
    put({ [kept]: HELPERS, "packages/library/src/testing/contracts.ts": `import { test } from "node:test";\n${STORED}`, [file]: moved });
    git("commit", "-qm", "move the helper");

    assert.deepEqual(redsOf(branchDiff(dir, "origin/main"), dir), [
      { file, line: moved.split("\n").findIndex((line) => line.includes('"6.3"')) + 1, test: "6.3 <${backend.label}> assertion changed", red: false },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

const checksModule = (use: string) => [
  'import { test } from "node:test";',
  `export const check = (number: string, title: string, data?: unknown) => test(\`\${number} \${title}\`, () => { ${use}(data); });`,
  "export const named = (name: string) => test(`1.1 ${name}`, () => { use(name); });",
  "export const held = (number: string, title: string, body: () => void) => test(`${number} ${title}`, body);",
  "",
].join("\n");

const checking = (names: string, calls: readonly string[], from = "checks") => [`import { ${names} } from "./testing/${from}.js";`, "const rows = [];", "const columns = [];", "const shared = () => {};", ...calls, ""].join("\n");

test("15.91 · a helper call holding no function of its own is not new only when its title after the number, its other arguments and the helper's test body match one the change takes away, so a different one is listed unred, while a call holding its own function is matched by that function", async () => {
  const dir = branchCheckout();
  try {
    const { git, put } = committing(dir);
    const at = "packages/library/src";
    put({
      [`${at}/testing/checks.ts`]: checksModule("use"),
      [`${at}/testing/loose.ts`]: checksModule("skip"),
      [`${at}/old/testing/checks.ts`]: checksModule("use"),
      [`${at}/old/b.test.ts`]: checking("check", ['check("5.4", "kept when moved with its helper");', 'check("5.41", "kept with nothing when moved", null);']),
      [`${at}/a.test.ts`]: checking("check, named, held", [
        'check("5.1", "reads a row");',
        'named("opens the door");',
        'named("kept in another file");',
        'check("5.3", "kept when renumbered");',
        'check("5.5", "holds nothing", null);',
        'check("5.7", "holds a shared function", shared);',
        'check("5.9", "kept with nothing", null);',
        'check("5.10", "swaps its names", rows);',
        'check("5.21", "turns a => b");',
        'held("5.30", "old words", () => { kept(1); });',
        'held("5.31", "older words", function () { kept(2); });',
      ]),
      [`${at}/c.test.ts`]: checking("check", ['check("5.11", "checked by another body");']),
    });
    git("commit", "-qm", "tests");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    mkdirSync(join(dir, at, "new"));
    git("mv", `${at}/old/testing`, `${at}/new/testing`);
    git("mv", `${at}/old/b.test.ts`, `${at}/new/b.test.ts`);
    put({
      [`${at}/new/b.test.ts`]: checking("check", ['check("6.4", "kept when moved with its helper");', 'check("6.41", "kept with nothing when moved", null);']),
      [`${at}/a.test.ts`]: checking("check, named, held", [
        'check("5.2", "writes a row");',
        'named("shuts the door");',
        'check("6.3", "kept when renumbered");',
        'check("5.6", "holds nothing either", null);',
        'check("5.8", "holds that function too", shared);',
        'check("6.9", "kept with nothing", null);',
        'check("6.10", "swaps its names", columns);',
        'check("5.22", "turns a function into c");',
        'held("5.32", "new words", () => { kept(1); });',
        'held("5.33", "newer words", function () { kept(2); });',
      ]),
      [`${at}/c.test.ts`]: checking("check", ['check("6.11", "checked by another body");'], "loose"),
      [`${at}/e.test.ts`]: checking("named", ['named("kept in another file");']),
    });
    git("commit", "-qm", "swap and move");

    const listed = redsOf(branchDiff(dir, "origin/main"), dir).map(({ file, test, red }) => ({ file, test, red })).sort((a, b) => `${a.file} ${a.test}`.localeCompare(`${b.file} ${b.test}`, "en"));
    assert.deepEqual(listed, [
      { file: `${at}/a.test.ts`, test: "1.1 shuts the door", red: false },
      { file: `${at}/a.test.ts`, test: "5.2 writes a row", red: false },
      { file: `${at}/a.test.ts`, test: "5.22 turns a function into c", red: false },
      { file: `${at}/a.test.ts`, test: "5.6 holds nothing either", red: false },
      { file: `${at}/a.test.ts`, test: "5.8 holds that function too", red: false },
      { file: `${at}/a.test.ts`, test: "6.10 swaps its names", red: false },
      { file: `${at}/c.test.ts`, test: "6.11 checked by another body", red: false },
    ]);
  } finally {
    await removeTemp(dir);
  }
});

test("15.20 · a test an outside checkout's diff adds is listed under its checkout, with whether that checkout's saved red runs name it failing, and one none names is taken as a hit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    const other = branchCheckout();
    try {
      writeFileSync(join(other, ".gitignore"), ".pgtest/\n");
      mkdirSync(join(other, "plugins/voice/src"), { recursive: true });
      writeFileSync(join(other, "plugins/voice/src/door.test.ts"), 'import { test } from "node:test";\ntest("1.1 · seen red there", () => {});\ntest("1.2 · never red there", () => {});\n');
      execFileSync("git", ["add", "--", "plugins/voice/src/door.test.ts"], { cwd: other });
      mkdirSync(join(other, ".pgtest"));
      writeFileSync(join(other, ".pgtest/red-runs.jsonl"), JSON.stringify({ at: "2026-10-31T10:00:00.000Z", head: "abc", file: "plugins/voice/src/door.test.ts", test: "1.1 · seen red there" }) + "\n");

      const brief = await reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(other)]);
      assert.deepEqual(brief.reds, [
        { folder: other, file: "plugins/voice/src/door.test.ts", line: 2, test: "1.1 · seen red there", red: true },
        { folder: other, file: "plugins/voice/src/door.test.ts", line: 3, test: "1.2 · never red there", red: false },
      ]);
      assert.ok(briefText(brief).includes(`  ${other}: plugins/voice/src/door.test.ts:3  1.2 · never red there  no saved red run`));

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      assert.deepEqual(taken.hits.map(({ check, package: pkg, file, line }) => ({ check, package: pkg, file, line })), [
        { check: RED_RUN, package: "voice", file: "plugins/voice/src/door.test.ts", line: 3 },
      ]);
      assert.ok(taken.hits[0]!.found!.includes(other), taken.hits[0]!.found);
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

test("15.50 · a test an outside checkout's diff adds is listed red, and no red-run hit is taken for it, when a saved red kill run of the change names it failing in that checkout's test file; a second one no saved run or kill names stays red:false and is taken as one red-run hit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    const other = branchCheckout();
    try {
      const file = "plugins/voice/src/door.test.ts";
      mkdirSync(join(other, "plugins/voice/src"), { recursive: true });
      writeFileSync(join(other, file), 'import { test } from "node:test";\ntest("1.1 · killed there", () => {});\ntest("1.2 · never red there", () => {});\n');
      execFileSync("git", ["add", "--", file], { cwd: other });
      await savedKill(storytree, library.name, increment, 1, { test: file, red: true, failing: [`${file}:2:1 1.1 · killed there`] });

      const brief = await reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(other)]);
      assert.deepEqual(brief.reds, [
        { folder: other, file, line: 2, test: "1.1 · killed there", red: true },
        { folder: other, file, line: 3, test: "1.2 · never red there", red: false },
      ]);

      const taken = await reviews.take(library.name, increment, clean(checks, contracts));
      assert.deepEqual(taken.hits.filter(({ check }) => check === RED_RUN).map(({ package: pkg, file: hitFile, line }) => ({ package: pkg, file: hitFile, line })), [
        { package: "voice", file, line: 3 },
      ]);
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

test("15.25 · a brief whose change spans more than one repository opens with one line per repository, naming its checkout, its changed files' count and the brief line its diff starts at, also when a second review's index line is itself over 1,900 characters and broken (15.77); a one-repository brief has none", () => {
  const factoryDiff = "diff --git a/plugins/voice/src/door.ts b/plugins/voice/src/door.ts\n+export const timeout = 30;";
  const otherDiff = "diff --git a/README.md b/README.md\n+more\ndiff --git a/a.txt b/a.txt\n+a\ndiff --git a/b.txt b/b.txt\n+b";
  const own = { project: "storytree", change: "increment_x", iteration: 1, diff: DIFF, packages: ["forest-world", "library", "voice"], contracts: [], checks: [], earlier: [], judge: [] };
  const brief = { ...own, factory: { plugins: ["voice"], folder: "/f/wt", diff: factoryDiff }, also: [{ folder: "/o/half", diff: otherDiff }] };
  const lines = briefText(brief).split("\n");
  const index = lines.findIndex((line) => line.startsWith("Diffs ("));
  assert.ok(index !== -1 && index < lines.findIndex((line) => line.startsWith("Checks (")), "the index comes before the checks, at the brief's top");
  const listed = lines.slice(index + 1, index + 4).map((line) => /^ {2}(.+): (\d+) files?, from line (\d+)$/.exec(line)!);
  assert.deepEqual(listed.map((match) => [match[1], Number(match[2])]), [["the factory worktree /f/wt", 1], ["the checkout /o/half", 3], ["the change's own checkout (project storytree)", 2]]);
  assert.deepEqual(listed.map((match) => lines[Number(match[3]) - 1]), [factoryDiff.split("\n")[0], otherDiff.split("\n")[0], DIFF.split("\n")[0]]);
  assert.ok(!briefText(own).includes("Diffs ("), "a one-repository brief has no index");

  const files = Array.from({ length: 80 }, (_, i) => `packages/library/src/module-number-${i}.ts`);
  const again = briefText({ ...brief, iteration: 2, since: { review: 1, head: "0123456789abcdef", files } }).split("\n");
  const own2 = again.findIndex((line) => line.startsWith("  the change's own checkout (project storytree): 80 files"));
  assert.ok(again[own2 + 1]?.startsWith("⤷ "), "the second review's index line is over 1,900 characters and broken");
  const starts = again.flatMap((line) => /^ {2}the .+, from line (\d+)(?::|$)/.exec(line)?.[1] ?? []).map(Number);
  assert.deepEqual(starts.map((start) => again[start - 1]), [factoryDiff.split("\n")[0], otherDiff.split("\n")[0], DIFF.split("\n")[0]]);
});

test("15.25 · from the second review on, a checkout of a two-repository change that has not moved since the last review is indexed by its branch's changed files, named, never as no files changed", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    const half = branchCheckout();
    try {
      await reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(half)]);
      await reviews.take(library.name, increment, clean(checks, contracts, {}, 1));
      writeFileSync(join(half, "packages/library/src/a.ts"), "export const a = 1;\nexport const b = 2;\nexport const fix = 3;\n");
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", "answer the review in the other half"], { cwd: half });
      const second = briefText(await reviews.brief(library, increment, worktreeChange(dir), undefined, undefined, [worktreeChange(half)]));
      const own = second.split("\n").find((line) => line.startsWith("  the change's own checkout (project "));
      assert.equal(own, `  the change's own checkout (project ${library.name}): 1 file on its branch, none changed since review 1: packages/library/src/a.ts`);
    } finally {
      await removeTemp(dir);
      await removeTemp(half);
    }
  });
});

test("15.26 · a brief whose contracts would run past one read lists each untouched contract, one with no number among them, in one short line under its capability, with the command that reads it whole, never saying it fits one read, and keeps every check and every contract the change touches whole; a brief within one read lists every contract whole", () => {
  const words = (n: number, seed: string) => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(" ");
  const capabilities = [1, 2, 3, 4].map((n) => ({ id: `capability_${n}`, title: `${n} · Part ${n}`, story: { id: "story_1", title: "Busy story" } }));
  const contracts: { id: string; title: string; description?: string; capability: string; pending?: true; plugin?: string }[] = capabilities.flatMap((capability, c) => Array.from({ length: 40 }, (_, i) => ({
    id: `contract_${c + 1}_${i + 1}`, title: `${c + 1}.${i + 1} · ${words(45, `t${c + 1}x${i + 1}w`)}`, description: words(30, `d${c + 1}x${i + 1}w`), capability: capability.id,
    ...(c === 2 && i === 6 ? { pending: true as const } : {}),
  })));
  const planOnly = { id: "voice:4.41", title: `4.41 · ${words(45, "p")}`, capability: "capability_4", plugin: "voice" };
  const unnumbered = { id: "contract_4_0", title: `Unnumbered · ${words(45, "u")}`, description: words(30, "ud"), capability: "capability_4" };
  contracts.push(planOnly, unnumbered);
  const check = { id: "check_1", title: "Silent skip", question: `Does any test skip silently? ${words(80, "q")}` };
  const diff = "diff --git a/packages/busy-story/src/a.ts b/packages/busy-story/src/a.ts\n+// contract 3.12 keeps this, not 13.1 or 1.130\n+export const a = 1;";
  const factoryDiff = "diff --git a/packages/busy-story/src/door.ts b/packages/busy-story/src/door.ts\n+test(\"4.2 · a door\", () => {});";
  const brief = { project: "storytree", change: "increment_x", iteration: 1, diff, packages: ["busy-story"], capabilities, contracts, checks: [check], earlier: [], judge: [], touched: ["contract_3_7", "contract_3_12", "contract_4_2"], factory: { plugins: ["voice"], folder: "/f/wt", diff: factoryDiff } };
  const whole = (contract: (typeof contracts)[number]) => `${contract.title}${contract.pending ? "  (as this change rewords it, pending its merge)" : ""}\n      ${contract.description}`;
  assert.ok(contracts.map(whole).join("\n").length > 80_000, "the contracts whole would run past one read");
  const text = briefText(brief);
  assert.ok(text.length < 30_000, `the brief is ${text.length} characters`);
  for (const contract of contracts) assert.ok(text.includes(`${contract.id}  `), `${contract.id} is still named`);
  for (const id of ["contract_3_7", "contract_3_12", "contract_4_2"]) assert.ok(text.includes(whole(contracts.find((contract) => contract.id === id)!)), `${id} is whole`);
  for (const id of ["contract_1_1", "contract_1_13", "contract_1_30", "contract_4_40"]) {
    const contract = contracts.find((each) => each.id === id)!;
    const line = text.split("\n").find((each) => each.includes(`${id}  `))!;
    assert.ok(!text.includes(contract.description!) && !text.includes(contract.title), `${id} is not whole`);
    assert.ok(line.includes(contract.title.slice(0, 60)) && line.length <= 140, `${id} is one short line: ${line}`);
  }
  assert.ok(text.indexOf("contract_2_1  ") > text.indexOf("Busy story › 2 · Part 2") && text.indexOf("contract_2_1  ") < text.indexOf("Busy story › 3 · Part 3"), "an untouched contract stays under its capability");
  assert.match(text, /storytree library read <id>/);
  assert.doesNotMatch(text, FITS_ONE_READ);
  assert.ok(text.split("\n").find((each) => each.includes("voice:4.41  "))!.endsWith("…  (only in voice's plan)"), "a contract only a plugin's plan holds says so in its short line");
  assert.ok(!text.split("\n").find((each) => each.includes("contract_4_1  "))!.includes("only in"), "a library contract's short line does not");
  const bare = text.split("\n").find((each) => each.includes(`${unnumbered.id}  `))!;
  assert.ok(!text.includes(unnumbered.description) && bare.length <= 140, `an untouched contract with no number is one short line: ${bare}`);
  assert.ok(text.includes(check.question), "a check stays whole");
  const small = { ...brief, capabilities: capabilities.slice(0, 1), contracts: contracts.slice(0, 5) };
  for (const contract of small.contracts) assert.ok(briefText(small).includes(whole(contract)), `${contract.id} is whole in a brief within one read`);
});

test("15.18 · a change to a factory plugin's story is briefed with the factory worktree on the increment's branch, its diff and the plugin plan's contracts there; with a branch carrying the id and no worktree on it the brief says so and a return answering those contracts met is refused; with neither, the plugin's capabilities are crossed only, and a return answering their contracts touched is refused, advising a factory worktree on a branch carrying the increment's id, while one answering them met and untouched is taken", async () => {
  const factory = mkdtempSync(join(tmpdir(), "qa-factory-"));
  const worktree = join(mkdtempSync(join(tmpdir(), "qa-factory-wt-")), "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    const plan = (folder: string, contracts: { title: string }[]) => writeFileSync(join(folder, "plugins/voice/plan.json"), JSON.stringify({ story: { title: "Talk by voice" }, capabilities: [{ title: "1 · Connector", proposed: false, contracts }] }));
    mkdirSync(join(factory, "plugins/voice"), { recursive: true });
    writeFileSync(join(factory, "plugins/voice/package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
    plan(factory, [{ title: "1.1 · A wrong secret is answered 404" }, { title: "1.2 · A flood is cut off" }]);
    git(factory, "init", "-q", "-b", "main");
    git(factory, "add", ".");
    git(factory, "commit", "-qm", "first");
    git(factory, "update-ref", "refs/remotes/origin/main", "HEAD");
    await withLibrary(async (library, storytree) => {
      const imported = await library.importPluginPlan("voice", JSON.parse(readFileSync(join(factory, "plugins/voice/plan.json"), "utf8")));
      const capability = (await library.list("capability")).find(({ fields }) => fields.story === imported.story)!;
      const [kept, dropped] = (await library.list("contract")).filter(({ fields }) => fields.capability === capability.id).sort((a, b) => a.fields.title.localeCompare(b.fields.title)).map(({ id }) => id);
      const arc = await library.createArc({ title: "Voice grows", intent: "Voice does more", endState: "Voice does more", stories: [imported.story] });
      const increment = await library.addIncrement({ arc: arc.id, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [capability.id] });
      const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
      await library.writeKnowledge("check", { title: "Silent skip", description: "Tests that skip without saying so.", question: "Does any test skip silently?", enforces: [principle.id] });
      const reviews = await openReviews(storytree);

      const crossed = await reviews.brief(library, increment.id, DIFF, undefined, factoryPlugins(factory, increment.id));
      assert.equal(crossed.factory?.unread, undefined, "with no worktree or branch carrying the id, the change edits none of voice's code");
      assert.match(crossed.factory?.crossed ?? "", /no worktree or branch/);
      assert.deepEqual(crossed.contracts.map(({ id }) => id), [kept, dropped]);
      assert.match(briefText(crossed), /voice is crossed only/);
      const crossedReturn = clean(crossed.checks.map(({ id }) => id), [kept!, dropped!], {}, crossed.iteration);
      await assert.rejects(reviews.take(library.name, increment.id, crossedReturn), /is answered touched, and voice is crossed only: .*; answer it untouched, or put the plugin's change on a factory worktree on a branch carrying the increment's id and review again/);
      await reviews.take(library.name, increment.id, { ...crossedReturn, contracts: crossedReturn.contracts.map(({ contract }) => ({ contract, met: true, touched: false })) });
      assert.deepEqual(await reviews.unmet(library, increment.id), [], "a crossed-only capability's contracts answered untouched leave nothing standing");

      const branch = `claude/increment-${increment.id.slice("increment_".length)}-a1b2c3`;
      git(factory, "branch", branch, "main");
      const unread = await reviews.brief(library, increment.id, DIFF, undefined, factoryPlugins(factory, increment.id));
      assert.match(unread.factory?.unread ?? "", /no worktree/);
      assert.match(briefText(unread), /voice's change was not read/);
      await assert.rejects(reviews.take(library.name, increment.id, clean(unread.checks.map(({ id }) => id), [kept!, dropped!], {}, unread.iteration)), /voice's change was not read/);

      git(factory, "worktree", "add", "-q", worktree, branch);
      plan(worktree, [{ title: "1.1 · A wrong secret is answered 404" }, { title: "1.3 · A slow caller is timed out" }]);
      mkdirSync(join(worktree, "plugins/voice/src"));
      writeFileSync(join(worktree, "plugins/voice/src/door.ts"), "export const timeout = 30;\n");
      git(worktree, "add", "--", "plugins/voice/src/door.ts");
      const read = await reviews.brief(library, increment.id, DIFF, undefined, factoryPlugins(factory, increment.id));
      assert.equal(realpathSync.native(read.factory!.folder!), realpathSync.native(worktree));
      assert.match(read.factory!.diff!, /\+export const timeout = 30;/);
      assert.match(briefText(read), /\+export const timeout = 30;/);
      assert.ok(read.packages.includes("voice"), read.packages.join(", "));
      assert.deepEqual(read.contracts.map(({ id, title }) => ({ id, title })), [
        { id: kept, title: "1.1 · A wrong secret is answered 404" },
        { id: "voice:1.3", title: "1.3 · A slow caller is timed out" },
      ]);
      assert.deepEqual(read.retired?.map(({ id }) => id), [dropped]);
      const answered = clean(read.checks.map(({ id }) => id), [kept!], {}, read.iteration);
      await reviews.take(library.name, increment.id, { ...answered, contracts: [...answered.contracts, { contract: "voice:1.3", met: false, why: "no timeout is set" }] });
      assert.deepEqual(await reviews.unmet(library, increment.id), [{ contract: "voice:1.3", why: "no timeout is set" }], "a contract only the plan holds stands when found not met");

      const own = await reviews.brief(library, increment.id, worktreeChange(worktree), undefined, factoryPlugins(factory, increment.id));
      assert.match(own.diff, /\+export const timeout = 30;/);
      assert.equal(own.factory?.diff, undefined, "the factory worktree read as the change itself is not briefed twice");
    });
  } finally {
    await removeTemp(factory);
    await removeTemp(join(worktree, ".."));
  }
});

test("15.18 · a library contract of the plugin's capability that another branch imported, whose number is in no version of the reviewed branch's plan, is not listed as retired and stays among the brief's contracts by its library id, while a contract the branch's plan once held and dropped is still retired", async () => {
  const factory = mkdtempSync(join(tmpdir(), "qa-factory-"));
  const worktree = join(mkdtempSync(join(tmpdir(), "qa-factory-wt-")), "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    const plan = (folder: string, contracts: { title: string }[]) => writeFileSync(join(folder, "plugins/voice/plan.json"), JSON.stringify({ story: { title: "Talk by voice" }, capabilities: [{ title: "1 · Connector", proposed: false, contracts }] }));
    mkdirSync(join(factory, "plugins/voice"), { recursive: true });
    writeFileSync(join(factory, "plugins/voice/package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
    plan(factory, [{ title: "1.1 · A wrong secret is answered 404" }, { title: "1.2 · A flood is cut off" }]);
    git(factory, "init", "-q", "-b", "main");
    git(factory, "add", ".");
    git(factory, "commit", "-qm", "first");
    git(factory, "update-ref", "refs/remotes/origin/main", "HEAD");
    await withLibrary(async (library, storytree) => {
      const otherBranchPlan = { story: { title: "Talk by voice" }, capabilities: [{ title: "1 · Connector", proposed: false, contracts: [{ title: "1.1 · A wrong secret is answered 404" }, { title: "1.2 · A flood is cut off" }, { title: "1.9 · A call from another branch is answered", description: "A call another branch added is answered with its own text." }] }] };
      const imported = await library.importPluginPlan("voice", otherBranchPlan);
      const capability = (await library.list("capability")).find(({ fields }) => fields.story === imported.story)!;
      const [kept, dropped, foreign] = (await library.list("contract")).filter(({ fields }) => fields.capability === capability.id).sort((a, b) => a.fields.title.localeCompare(b.fields.title)).map(({ id }) => id);
      const arc = await library.createArc({ title: "Voice grows", intent: "Voice does more", endState: "Voice does more", stories: [imported.story] });
      const increment = await library.addIncrement({ arc: arc.id, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [capability.id] });
      const branch = `claude/increment-${increment.id.slice("increment_".length)}-a1b2c3`;
      git(factory, "branch", branch, "main");
      git(factory, "worktree", "add", "-q", worktree, branch);
      plan(worktree, [{ title: "1.1 · A wrong secret is answered 404" }, { title: "1.3 · A slow caller is timed out" }]);

      const reviews = await openReviews(storytree);
      const read = await reviews.brief(library, increment.id, DIFF, undefined, factoryPlugins(factory, increment.id));
      assert.equal(read.factory?.unread, undefined, read.factory?.unread);
      assert.ok(read.factory?.crossed === undefined, read.factory?.crossed);
      assert.deepEqual(read.retired?.map(({ id }) => id), [dropped], "only the contract this branch's plan dropped is retired");
      assert.deepEqual(read.contracts.map(({ id }) => id), [kept, "voice:1.3", foreign], "the contract another branch imported is still briefed for judgement by its library id");
      assert.equal(read.contracts.find(({ id }) => id === foreign)?.description, "A call another branch added is answered with its own text.", "the contract another branch imported is briefed with its library description");
    });
  } finally {
    await removeTemp(factory);
    await removeTemp(join(worktree, ".."));
  }
});

test("15.27 · a checkout whose fetched origin/main is behind work already merged on origin is read against origin as it stands, so the brief's diff holds only the branch's own change", async () => {
  const root = mkdtempSync(join(tmpdir(), "qa-stale-base-"));
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
    const origin = join(root, "origin.git");
    const lander = join(root, "lander");
    const checkout = join(root, "checkout");
    git(root, "init", "-q", "--bare", "-b", "main", origin);
    git(root, "clone", "-q", "--", origin, lander);
    mkdirSync(join(lander, "packages/library/src"), { recursive: true });
    writeFileSync(join(lander, "packages/library/src/a.ts"), "export const a = 1;\n");
    git(lander, "add", ".");
    git(lander, "commit", "-qm", "base");
    git(lander, "push", "-q", "origin", "HEAD:main");
    const base = git(lander, "rev-parse", "HEAD").trim();
    git(root, "clone", "-q", "--", origin, checkout);
    mkdirSync(join(lander, "packages/app-setup/src"), { recursive: true });
    writeFileSync(join(lander, "packages/app-setup/src/setup.ts"), "export const merged = 1;\n");
    git(lander, "add", ".");
    git(lander, "commit", "-qm", "merged elsewhere");
    git(lander, "push", "-q", "origin", "HEAD:main");
    git(checkout, "fetch", "-q", "origin");
    git(checkout, "checkout", "-qb", "feature", "origin/main");
    git(checkout, "update-ref", "refs/remotes/origin/main", base);
    writeFileSync(join(checkout, "packages/library/src/a.ts"), "export const a = 1;\nexport const b = 2;\n");
    git(checkout, "commit", "-qam", "the change");

    const change = worktreeChange(checkout);
    assert.deepEqual(change.diff.split("\n").filter((line) => line.startsWith("diff --git")), ["diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts"], "the merged pull request's file is not the change's");
    assert.equal(change.mark!.from, git(checkout, "rev-parse", "HEAD~1").trim(), "the change is marked from where it left origin as it stands");
    assert.deepEqual(branchDiff(checkout).split("\n").filter((line) => line.startsWith("diff --git")), ["diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts"]);
  } finally {
    await removeTemp(root);
  }
});

const FITS_ONE_READ = /\bfits (?:in |within )?one read\b/i;

function contractedBrief(count: number, description: number) {
  const capabilities = [{ id: "capability_1", title: "1 · Part 1", story: { id: "story_1", title: "Busy story" } }];
  const contracts = Array.from({ length: count }, (_, i) => ({ id: `contract_${i + 1}`, title: `1.${i + 1} · Guarantee ${i + 1}`, description: `${i + 1} is kept whole. ${"d ".repeat(description / 2)}end of ${i + 1}`, capability: "capability_1" }));
  const check = { id: "check_1", title: "Silent skip", question: "Does any test skip silently?" };
  const diff = "diff --git a/packages/busy-story/src/a.ts b/packages/busy-story/src/a.ts\n+export const a = 1;";
  return { project: "storytree", change: "increment_x", iteration: 1, diff, packages: ["busy-story"], capabilities, contracts, checks: [check], earlier: [], judge: [], touched: ["contract_2"] };
}

const wholeContract = (contract: { id: string; title: string; description: string }) => `    ${contract.id}  ${contract.title}\n      ${contract.description}`;

const padding = (length: number) => `${`\n+${"p".repeat(98)}`.repeat(Math.floor(length / 100))}${length % 100 === 0 ? "" : `\n${"p".repeat(length % 100 - 1)}`}`;

test("15.26 · a brief whose contracts are short but whose diff, or whose library records, take it past 25,000 characters lists each untouched contract in one short line with the command that reads it whole, keeps every check, the diff and each touched contract whole, and does not say it fits one read", () => {
  const brief = contractedBrief(6, 600);
  const long = (mark: string) => Array.from({ length: 600 }, (_, i) => `${mark}export const value${i} = "a line of the change, number ${i}";`).join("\n");
  const records = [{ record: "process_1", type: "process", title: "Sweep", action: "created" as const, fields: { statement: "Release a claim only after its holder is quiet. ".repeat(600) } }];
  for (const [by, longer] of [["its diff", { ...brief, diff: `${brief.diff}\n${long("+")}` }], ["its library records", { ...brief, records }]] as const) {
    const text = briefText(longer);
    assert.ok(text.length > 25_000, `the brief is long by ${by}`);
    for (const contract of brief.contracts.filter(({ id }) => id !== "contract_2")) {
      assert.ok(!text.includes(contract.description), `long by ${by}, ${contract.id} is not whole`);
      assert.ok(text.split("\n").includes(`    ${contract.id}  ${contract.title}`), `long by ${by}, ${contract.id} is one short line`);
    }
    assert.ok(text.includes(wholeContract(brief.contracts[1]!)), `long by ${by}, the touched contract is whole`);
    assert.ok(text.includes(brief.checks[0]!.question), `long by ${by}, the check is whole`);
    assert.ok(text.includes(longer.diff), `long by ${by}, the diff is whole`);
    assert.match(text, /storytree library read <id>/, `long by ${by}`);
    assert.doesNotMatch(text, FITS_ONE_READ, `long by ${by}`);
  }
});

test("15.26 · a brief of exactly 25,000 characters keeps every contract whole, though its contracts alone are over 20,000, and one character more lists the untouched ones short", () => {
  const brief = contractedBrief(14, 1_500);
  assert.ok(brief.contracts.map(wholeContract).join("\n").length > 20_000, "the contracts alone are over 20,000 characters");
  const within = briefText(brief);
  assert.ok(within.length < 25_000, `the unpadded brief is ${within.length} characters`);
  for (const contract of brief.contracts) assert.ok(within.includes(wholeContract(contract)), `${contract.id} is whole in a brief of ${within.length} characters`);

  const exact = briefText({ ...brief, diff: `${brief.diff}${padding(25_000 - within.length)}` });
  assert.equal(exact.length, 25_000);
  for (const contract of brief.contracts) assert.ok(exact.includes(wholeContract(contract)), `${contract.id} is whole in a brief of exactly one read`);

  const past = briefText({ ...brief, diff: `${brief.diff}${padding(25_001 - within.length)}` });
  assert.deepEqual(brief.contracts.filter(({ description }) => past.includes(description)).map(({ id }) => id), ["contract_2"], "one character past one read, only the touched contract stays whole");
});

function heldOrigin(prefix: string, held = "claude/increment-51b5a7285aa4-549d15") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  const origin = join(root, "origin.git");
  const lander = join(root, "lander");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", "--", origin, lander);
  mkdirSync(join(lander, "packages/library/src"), { recursive: true });
  writeFileSync(join(lander, "packages/library/src/a.ts"), "export const a = 1;\n");
  git(lander, "add", ".");
  git(lander, "commit", "-qm", "base");
  git(lander, "push", "-q", "origin", "HEAD:main");
  git(lander, "checkout", "-qb", held);
  mkdirSync(join(lander, "packages/held/src"), { recursive: true });
  writeFileSync(join(lander, "packages/held/src/held.ts"), "export const held = 1;\n");
  git(lander, "add", ".");
  git(lander, "commit", "-qm", "an earlier lane's held work");
  git(lander, "push", "-q", "origin", `HEAD:${held}`);
  const pushed = (branch: string, from: string, file: string) => {
    git(lander, "checkout", "-qB", branch, from);
    mkdirSync(join(lander, file, ".."), { recursive: true });
    writeFileSync(join(lander, file), `export const ${basename(file, ".ts").replace(/\W/g, "_")} = 1;\n`);
    git(lander, "add", ".");
    git(lander, "commit", "-qm", `work on ${branch}`);
    git(lander, "push", "-q", "origin", `HEAD:${branch}`);
  };
  const lane = (name: string, from: string, branch = "claude/increment-6cd572da54b9-a1b2c3", resetTo?: string, how = ["reset", "-q", "--hard"]) => {
    const checkout = join(root, name);
    git(root, "clone", "-q", "--", origin, checkout);
    git(checkout, "checkout", "-qb", branch, from);
    if (resetTo !== undefined) git(checkout, ...how, resetTo);
    const parted = git(checkout, "rev-parse", "HEAD").trim();
    writeFileSync(join(checkout, "packages/library/src/a.ts"), "export const a = 1;\nexport const own = 2;\n");
    git(checkout, "commit", "-qam", "the lane's own change");
    return { checkout, parted };
  };
  return { root, git, origin, lander, held, pushed, lane };
}

const changedFiles = (diff: string) => diff.split("\n").filter((line) => line.startsWith("diff --git"));
const OWN_FILE = "diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts";
const SECOND_FILE = "diff --git a/packages/library/src/b.ts b/packages/library/src/b.ts";
const MADE_FILE = "diff --git a/packages/library/src/d.ts b/packages/library/src/d.ts";
type LaneGit = ReturnType<typeof heldOrigin>["git"];

function commitFile(git: LaneGit, checkout: string, name: string, message: string) {
  writeFileSync(join(checkout, `packages/library/src/${name}.ts`), `export const ${name} = 1;\n`);
  git(checkout, "add", ".");
  git(checkout, "commit", "-qm", message);
}

function cutSideBranchThenMoveOn(git: LaneGit, checkout: string, branch: string, at = "HEAD") {
  git(checkout, "checkout", "-qb", "claude/lag-852-comparison-limit", at);
  commitFile(git, checkout, "c", "the side branch's own work");
  git(checkout, "push", "-q", "origin", "HEAD:claude/lag-852-comparison-limit");
  git(checkout, "checkout", "-q", branch);
  commitFile(git, checkout, "b", "the lane's second change");
}

function rewordOwnCommit(checkout: string) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "rebase", "-q", "-i", "origin/main"], {
    cwd: checkout,
    env: { ...process.env, GIT_SEQUENCE_EDITOR: "sed -i.bak -e '2s/^pick/reword/'", GIT_EDITOR: "sed -i.bak -e '1s/$/, reworded/'" },
  });
}

for (const { name, route, how, entry, reword } of [
  { name: "claude/rebuild-polish", route: "" },
  { name: "claude/increment-51b5a7285aa4-549d15", route: "" },
  { name: "claude/rebuild-polish", route: ", reached from origin/main by a fast-forward merge", how: ["merge", "-q", "--ff-only"], entry: /^merge origin\/claude\/rebuild-polish: Fast-forward$/m },
  { name: "claude/rebuild-polish", route: ", reached from origin/main by a fast-forward cherry-pick", how: ["cherry-pick", "--ff"], entry: /^cherry-pick: fast-forward$/m },
  { name: "claude/rebuild-polish", route: ", reached from origin/main by a rebase onto it", how: ["rebase", "-q"], entry: /^rebase \(finish\): refs\/heads\/\S+ onto /m },
  { name: "claude/rebuild-polish", route: ", its own last commit then rewritten by an interactive rebase onto origin/main that leaves the held commits unchanged", entry: /^rebase \(finish\): refs\/heads\/\S+ onto /m, reword: true },
]) {
  test(`15.42 · a checkout built on the origin branch ${name}${route}, which main lacks and no increment links, is read against where it parted from that branch, even after later work is pushed to it, so its diff holds only the lane's own file and its mark starts at the parting`, async () => {
    const { root, git, lander, held, lane } = heldOrigin("qa-held-base-", name);
    try {
      const branch = "claude/increment-6cd572da54b9-a1b2c3";
      const { checkout, parted } = how === undefined ? lane("checkout", `origin/${held}`, branch) : lane("checkout", "origin/main", branch, `origin/${held}`, how);
      if (reword) {
        const unreworded = git(checkout, "rev-parse", "HEAD");
        rewordOwnCommit(checkout);
        assert.notEqual(git(checkout, "rev-parse", "HEAD"), unreworded, "the lane's own commit is rewritten");
        assert.equal(git(checkout, "rev-parse", "HEAD~1").trim(), parted, "the held commits are unchanged");
      }
      if (entry !== undefined) assert.match(git(checkout, "reflog", "show", "--format=%gs", branch), entry);
      writeFileSync(join(lander, "packages/held/src/later.ts"), "export const later = 1;\n");
      git(lander, "add", ".");
      git(lander, "commit", "-qm", "later held work");
      git(lander, "push", "-q", "origin", `HEAD:${held}`);
      git(checkout, "fetch", "-q", "origin");

      const change = worktreeChange(checkout);
      assert.equal(change.base?.ref, `origin/${held}`);
      assert.deepEqual(changedFiles(change.diff), [OWN_FILE], "neither the held branch's files nor its later work are the lane's");
      assert.match(change.diff, /^\+export const own = 2;$/m);
      assert.equal(change.mark?.from, parted, "the change is marked from where it parted from the held branch");
    } finally {
      await removeTemp(root);
    }
  });
}

test("15.42 · a checkout built on a held branch that was itself built on another held branch is read against the nearer one, the latest parting, whichever of the two names sorts first", async () => {
  const { root, git, held, pushed, lane } = heldOrigin("qa-held-nearest-", "claude/rebuild-polish");
  try {
    pushed("claude/rebuild-polish-pass-2", `origin/${held}`, "packages/held/src/pass-2.ts");
    pushed("feature/z-outer", "origin/main", "packages/held/src/z-outer.ts");
    pushed("feature/a-inner", "origin/feature/z-outer", "packages/held/src/a-inner.ts");

    for (const [inner, outer] of [["claude/rebuild-polish-pass-2", held], ["feature/a-inner", "feature/z-outer"]] as const) {
      const { checkout, parted } = lane(`on-${basename(inner)}`, `origin/${inner}`);
      const change = worktreeChange(checkout);
      assert.equal(change.base?.ref, `origin/${inner}`, `built on ${inner}, itself built on ${outer}`);
      assert.deepEqual(changedFiles(change.diff), [OWN_FILE], `${inner}'s own work is not the lane's`);
      assert.equal(change.mark?.from, parted);
      assert.equal(heldRef(checkout), `origin/${inner}`);
    }
  } finally {
    await removeTemp(root);
  }
});

test("15.42 · the checkout's own branch pushed to origin, and another origin branch carrying its increment's id, are never its held branch: one off main is read against origin/main and one built on a held branch against that branch, each diff holding all the lane's own files", async () => {
  const { root, git, held, lane } = heldOrigin("qa-held-own-", "claude/rebuild-polish");
  try {
    const own = lane("own", "origin/main", "lane/own-work");
    git(own.checkout, "push", "-q", "origin", "HEAD:lane/own-work");
    writeFileSync(join(own.checkout, "packages/library/src/b.ts"), "export const b = 1;\n");
    git(own.checkout, "add", ".");
    git(own.checkout, "commit", "-qm", "the lane's second change");
    const offMain = worktreeChange(own.checkout);
    assert.equal(offMain.base?.ref, "origin/main", "its own pushed branch is not the base");
    assert.deepEqual(changedFiles(offMain.diff), [OWN_FILE, SECOND_FILE]);
    assert.equal(offMain.mark?.from, own.parted);

    const branch = "claude/increment-6cd572da54b9-a1b2c3";
    const built = lane("built", `origin/${held}`, branch);
    git(built.checkout, "push", "-q", "origin", `HEAD:${branch}`);
    git(built.checkout, "checkout", "-qb", "second-pull-request");
    writeFileSync(join(built.checkout, "packages/library/src/c.ts"), "export const c = 1;\n");
    git(built.checkout, "add", ".");
    git(built.checkout, "commit", "-qm", "a second pull request's work");
    git(built.checkout, "push", "-q", "origin", "HEAD:claude/increment-6cd572da54b9-zzzzzz");
    git(built.checkout, "checkout", "-q", branch);
    git(built.checkout, "branch", "-qD", "second-pull-request");
    writeFileSync(join(built.checkout, "packages/library/src/b.ts"), "export const b = 1;\n");
    git(built.checkout, "add", ".");
    git(built.checkout, "commit", "-qm", "the lane's second change");
    const onHeld = worktreeChange(built.checkout);
    assert.equal(onHeld.base?.ref, `origin/${held}`, "neither its own pushed branch nor the second pull request's is the base");
    assert.deepEqual(changedFiles(onHeld.diff), [OWN_FILE, SECOND_FILE]);
    assert.equal(onHeld.mark?.from, built.parted);
    assert.equal(heldRef(built.checkout), `origin/${held}`);
    assert.equal(heldRef(own.checkout), undefined);
  } finally {
    await removeTemp(root);
  }
});

test("15.42 · a lane's work pushed to a harness-named branch that names no increment, with or without that push as its upstream and after a further local commit, is never its held branch: off main it is read against origin/main, built on a held branch against that branch, each diff holding all the lane's own files", async () => {
  const harness = "claude/compassionate-babbage-gruk6f";
  const held = "claude/rebuild-polish";
  for (const { name, from, base } of [
    { name: "off-main", from: "origin/main", base: "origin/main" },
    { name: "on-held", from: `origin/${held}`, base: `origin/${held}` },
  ]) {
    const expectedHeld = base === "origin/main" ? undefined : base;
    const plainOrigin = heldOrigin("qa-held-harness-", held);
    try {
      const plain = plainOrigin.lane("plain", from);
      plainOrigin.git(plain.checkout, "push", "-q", "origin", `HEAD:${harness}`);
      const pushedOnly = worktreeChange(plain.checkout);
      assert.equal(pushedOnly.base?.ref, base, `${name}: the harness-named push is not the base`);
      assert.deepEqual(changedFiles(pushedOnly.diff), [OWN_FILE], `${name}: the lane's own file after the push`);
      assert.equal(pushedOnly.mark?.from, plain.parted, `${name}: marked from where it parted`);
      assert.equal(heldRef(plain.checkout), expectedHeld, `${name}: held ref after the push`);
    } finally {
      await removeTemp(plainOrigin.root);
    }

    const trackedOrigin = heldOrigin("qa-held-harness-up-", held);
    try {
      const tracked = trackedOrigin.lane("tracked", from);
      trackedOrigin.git(tracked.checkout, "push", "-q", "-u", "origin", `HEAD:${harness}`);
      writeFileSync(join(tracked.checkout, "packages/library/src/b.ts"), "export const b = 1;\n");
      trackedOrigin.git(tracked.checkout, "add", ".");
      trackedOrigin.git(tracked.checkout, "commit", "-qm", "the lane's second change");
      const withUpstream = worktreeChange(tracked.checkout);
      assert.equal(withUpstream.base?.ref, base, `${name}: its upstream is not the base`);
      assert.deepEqual(changedFiles(withUpstream.diff), [OWN_FILE, SECOND_FILE], `${name}: both of the lane's files`);
      assert.equal(withUpstream.mark?.from, tracked.parted, `${name}: marked from where it parted`);
      assert.equal(heldRef(tracked.checkout), expectedHeld, `${name}: held ref with an upstream`);
    } finally {
      await removeTemp(trackedOrigin.root);
    }
  }
});

test("15.42 · a checkout off origin/main while origin holds a held branch, or built on a held branch since merged wholly into the default branch, is read against origin/main as before", async () => {
  const { root, git, lander, held, lane } = heldOrigin("qa-held-none-", "claude/rebuild-polish");
  try {
    const { checkout: offMain, parted } = lane("off-main", "origin/main");
    const none = worktreeChange(offMain);
    assert.equal(none.base?.ref, "origin/main");
    assert.deepEqual(changedFiles(none.diff), [OWN_FILE]);
    assert.equal(none.mark?.from, parted);
    assert.equal(heldRef(offMain), undefined);

    git(lander, "push", "-q", "--", "origin", `${held}:main`);
    const { checkout: landed } = lane("landed", `origin/${held}`, "claude/increment-6cd572da54b9-d4e5f6");
    const merged = worktreeChange(landed);
    assert.equal(merged.base?.ref, "origin/main", "a held branch already wholly on main is no longer the base");
    assert.deepEqual(changedFiles(merged.diff), [OWN_FILE]);
    assert.equal(heldRef(landed), undefined);
  } finally {
    await removeTemp(root);
  }
});

test("15.42 · a checkout built on an earlier lane's pushed branch, nameless of any increment, that parted before main moved on and then merged origin/main, is read against origin/main, so its diff holds that branch's file and the lane's own and none of main's later file, and it has no held ref", async () => {
  const { root, git, lander, held, lane } = heldOrigin("qa-held-merged-", "claude/compassionate-babbage-5jebhv");
  try {
    const { checkout } = lane("checkout", `origin/${held}`);
    git(lander, "checkout", "-q", "main");
    writeFileSync(join(lander, "packages/library/src/main-later.ts"), "export const mainLater = 1;\n");
    git(lander, "add", ".");
    git(lander, "commit", "-qm", "main moves on");
    git(lander, "push", "-q", "origin", "HEAD:main");
    git(checkout, "fetch", "-q", "origin");
    git(checkout, "merge", "-q", "--no-edit", "origin/main");

    const change = worktreeChange(checkout);
    assert.equal(change.base?.ref, "origin/main");
    assert.deepEqual(changedFiles(change.diff), [
      "diff --git a/packages/held/src/held.ts b/packages/held/src/held.ts",
      OWN_FILE,
    ], "the earlier lane's file and the lane's own, never main's later file");
    assert.deepEqual(changedFiles(change.diff), changedFiles(git(checkout, "diff", "origin/main...HEAD")));
    assert.equal(heldRef(checkout), undefined);
  } finally {
    await removeTemp(root);
  }
});

for (const { name, built, resetTo, base, expectedHeld } of [
  { name: "a lane off origin/main", built: "off-main", resetTo: undefined, base: "origin/main", expectedHeld: undefined },
  { name: "a lane created at origin/main and then reset to a held branch", built: "reset-to-held", resetTo: "origin/claude/rebuild-polish", base: "origin/claude/rebuild-polish", expectedHeld: "origin/claude/rebuild-polish" },
]) {
  test(`15.74 · ${name} that pushes a second branch under a name carrying no increment id, cut from its own commit and given a commit of its own, then commits again, is read against ${base}, so its diff holds both the lane's files, its mark starts at the parting from ${base} and its held ref is ${expectedHeld ?? "none"}`, async () => {
    const { root, git, lane } = heldOrigin("qa-held-side-", "claude/rebuild-polish");
    try {
      const branch = "claude/increment-6cd572da54b9-a1b2c3";
      const { checkout, parted } = lane(built, "origin/main", branch, resetTo);
      cutSideBranchThenMoveOn(git, checkout, branch);

      const change = worktreeChange(checkout);
      assert.equal(change.base?.ref, base, "the side branch cut from the lane's own commit is not the base");
      assert.deepEqual(changedFiles(change.diff), [OWN_FILE, SECOND_FILE], "the diff holds all the lane's own files");
      assert.match(change.diff, /^\+export const own = 2;$/m);
      assert.equal(change.mark?.from, parted, "the change is marked from where it parted from its base");
      assert.equal(heldRef(checkout), expectedHeld);
    } finally {
      await removeTemp(root);
    }
  });
}

const fromElsewhere = (git: LaneGit, checkout: string) => {
  git(checkout, "checkout", "-qb", "scratch", "origin/main");
  commitFile(git, checkout, "d", "work from elsewhere");
  git(checkout, "checkout", "-q", "-");
};

function moveMainOn(git: LaneGit, lander: string) {
  git(lander, "checkout", "-q", "main");
  commitFile(git, lander, "main-later", "main moves on");
  git(lander, "push", "-q", "origin", "HEAD:main");
  return git(lander, "rev-parse", "HEAD").trim();
}

const rebaseOntoMain = (git: LaneGit, checkout: string) => {
  git(checkout, "fetch", "-q", "origin");
  git(checkout, "rebase", "-q", "origin/main");
};

const REBASED = /^rebase \(finish\): refs\/heads\/\S+ onto /;

for (const { how, entry, extra, make, moved, cut } of [
  { how: "an amend", entry: /^commit \(amend\): /, extra: [], make: (git: LaneGit, checkout: string) => git(checkout, "commit", "-q", "--amend", "-m", "the lane's own change, reworded") },
  { how: "a true merge of a local branch", entry: /^merge scratch: Merge made by /, extra: [MADE_FILE], make: (git: LaneGit, checkout: string) => { fromElsewhere(git, checkout); git(checkout, "merge", "-q", "--no-edit", "scratch"); } },
  { how: "a cherry-pick", entry: /^cherry-pick: /, extra: [MADE_FILE], make: (git: LaneGit, checkout: string) => { fromElsewhere(git, checkout); git(checkout, "cherry-pick", "scratch"); } },
  { how: "a revert", entry: /^revert: /, extra: [], make: (git: LaneGit, checkout: string) => { commitFile(git, checkout, "d", "work to take back"); git(checkout, "revert", "--no-edit", "HEAD"); } },
  { how: "a git am of a patch", entry: /^am: /, extra: [MADE_FILE], make: (git: LaneGit, checkout: string) => { fromElsewhere(git, checkout); git(checkout, "am", "-q", git(checkout, "format-patch", "-1", "-o", join(checkout, ".."), "scratch").trim()); } },
  { how: "a git rebase onto a main that moved on, as its tip", entry: REBASED, extra: [], moved: true, make: rebaseOntoMain },
  { how: "a git rebase onto a main that moved on, partway through it", entry: REBASED, extra: [MADE_FILE], moved: true, cut: "HEAD~1", make: (git: LaneGit, checkout: string) => { commitFile(git, checkout, "d", "the lane's next change"); rebaseOntoMain(git, checkout); } },
  { how: "a git pull --rebase of a main that moved on", entry: /^pull --rebase\b.*\(finish\): /, extra: [], moved: true, make: (git: LaneGit, checkout: string) => git(checkout, "pull", "--rebase", "-q", "origin", "main") },
  { how: "a git pull that merges a main that moved on", entry: /^pull .*: Merge made by /, extra: [], moved: true, make: (git: LaneGit, checkout: string) => git(checkout, "pull", "-q", "--no-rebase", "--no-edit", "origin", "main") },
]) {
  test(`15.74 · a second branch cut from a commit the lane made by ${how} is never the base though the lane commits again: it is read against origin/main, with all its own files, marked from where it left main, with no held ref`, async () => {
    const { root, git, lander, lane } = heldOrigin("qa-held-side-made-", "claude/rebuild-polish");
    try {
      const branch = "claude/increment-6cd572da54b9-a1b2c3";
      const { checkout, parted } = lane("checkout", "origin/main", branch);
      const left = moved ? moveMainOn(git, lander) : parted;
      make(git, checkout);
      assert.match(git(checkout, "reflog", "show", "-1", "--format=%gs", branch), entry);
      cutSideBranchThenMoveOn(git, checkout, branch, cut);

      const change = worktreeChange(checkout);
      assert.equal(change.base?.ref, "origin/main", "the side branch cut from the lane's own commit is not the base");
      assert.deepEqual(changedFiles(change.diff), [OWN_FILE, SECOND_FILE, ...extra], "the diff holds all the lane's own files");
      assert.match(change.diff, /^\+export const own = 2;$/m);
      assert.equal(change.mark?.from, left, "the change is marked from where it parted from main");
      assert.equal(heldRef(checkout), undefined);
    } finally {
      await removeTemp(root);
    }
  });
}

test("15.22 · a drill's brief lists the library records the increment's sessions wrote since claiming it, as the increment's own brief does, and never the increment's own record", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const steps = { statement: "Tidy the notes.", trigger: "A note is written.", steps: "Merge duplicates.", surfaces: "The library.", failureModes: "A note lost." };
    const from = new Date().toISOString();
    const process = await library.writeKnowledge("process", { title: "Manager: sweep stale claims", description: "The two-hourly sweep.", ...steps }, { actor: "session:S" });
    await library.advanceIncrement(increment, "active", { actor: "session:S" });
    const brief = await reviews.brief(library, drillChange(increment), "", undefined, undefined, [], [{ actor: "session:S", from }]);
    assert.deepEqual(brief.records?.map(({ record }) => record), [process.id]);
  });
});

test("15.28 · a drill's brief leaves out a contract a split increment linked with its increment now names, listed as handed, as the increment's own brief does", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts } = await plan(library);
    const reviews = await openReviews(storytree);
    const split = await library.addIncrement({ arc, title: "Good email kept", objective: "Keep a good email", body: "Split from the email form.", capabilities: [capability], links: [increment, contracts[1]!], waits: [{ on: increment, reason: "split from it" }] });
    const brief = await reviews.brief(library, drillChange(increment), DIFF);
    assert.deepEqual(brief.contracts.map(({ id }) => id), [contracts[0]]);
    assert.deepEqual(brief.handed, [{ id: contracts[1], title: "1.2 · A good email is kept", to: split.id }]);
  });
});

test("17.10 · a drill's drive judged failed on pictures naming the increment it plants in is the drill's own failure, never one outside its change", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const drill = drillChange(increment);
    await library.editContract(contracts[0]!, { proof: { by: "agentic-user-acceptance-testing", reason: "a user reads it on screen" } });
    await library.editIncrement(increment, { links: [contracts[0]!] });
    await reviews.brief(library, drill, "");
    const picture = `shots/${increment}/form.png`;
    await reviews.take(library.name, drill, clean(checks, contracts));
    await reviews.drove(library.name, drill, { review: 1, drives: [{ guardrail: contracts[0]!, verdict: "failed", why: "the bad email is kept", pictures: [picture], trace: "typed a bad email" }] });
    assert.deepEqual(await reviews.failed(library.name, drill), [{ guardrail: contracts[0], why: "the bad email is kept" }]);
  });
});

function filesOf(diff: string): string[] {
  return [...diff.matchAll(/^diff --git a\/\S+ b\/(\S+)$/gm)].map((match) => match[1]!).sort();
}

test("14.6 · each slice's brief holds the out-of-kind check, which no whole brief holds; a hit on it names the agent it goes to, the builder or the test writer, and one naming no such agent is refused, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const outOfKind = (brief: { checks: readonly { id: string }[] }) => brief.checks.some(({ id }) => id === qa.OUT_OF_KIND);

    assert.equal(outOfKind(await reviews.brief(library, increment, DIFF)), false, "a whole brief holds no out-of-kind check");
    assert.equal(outOfKind(await reviews.brief(library, qa.sliceChange(increment, "test"), DIFF)), true);
    const code = qa.sliceChange(increment, "code");
    const brief = await reviews.brief(library, code, DIFF);
    assert.equal(outOfKind(brief), true);

    const place = { file: "packages/library/src/a.ts", line: 1, found: "a fake only the tests use, kept among the sources" };
    const before = await ledger.rows(library.name);
    await assert.rejects(reviews.take(library.name, code, sliceReturn(brief, { [qa.OUT_OF_KIND]: [place] })), new RegExp(`${qa.OUT_OF_KIND}[^\\n]*a\\.ts:1[^\\n]*builder`));
    await assert.rejects(reviews.take(library.name, code, sliceReturn(brief, { [qa.OUT_OF_KIND]: [{ ...place, to: "session" }] })), new RegExp(`${qa.OUT_OF_KIND}[^\\n]*a\\.ts:1[^\\n]*builder`));
    assert.deepEqual(await ledger.rows(library.name), before);

    const taken = await reviews.take(library.name, code, sliceReturn(brief, { [qa.OUT_OF_KIND]: [{ ...place, to: "test-writer" }] }));
    assert.deepEqual(taken.hits.map(({ check, file, line }) => ({ check, file, line })), [{ check: qa.OUT_OF_KIND, file: place.file, line: 1 }]);
  });
});

test("15.34 · a test slice's brief holds only the diff of test-code paths, the test slice's checks, every contract and the saved red runs; a code slice's every other path's diff, the code slice's checks, every contract and the drives; a brief with no slice holds them all", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const code = await codeCheck(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    await library.editStory(story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    try {
      writeFileSync(join(dir, ".git/info/exclude"), ".pgtest/\n");
      mkdirSync(join(dir, "packages/visitor-can-sign-up/src"), { recursive: true });
      writeFileSync(join(dir, "packages/visitor-can-sign-up/src/form.ts"), "export const form = 1;\n");
      mkdirSync(join(dir, "packages/library/src/testing"));
      writeFileSync(join(dir, "packages/library/src/testing/seed.ts"), "export const seed = 1;\n");
      writeFileSync(join(dir, "packages/library/src/a.test.ts"), 'import { test } from "node:test";\ntest("1.1 · a bad email is refused", () => {});\n');
      execFileSync("git", ["add", "--", "packages/visitor-can-sign-up/src/form.ts", "packages/library/src/testing/seed.ts", "packages/library/src/a.test.ts"], { cwd: dir });
      mkdirSync(join(dir, ".pgtest"));
      writeFileSync(join(dir, ".pgtest/red-runs.jsonl"), JSON.stringify({ at: "2026-11-17T10:00:00.000Z", head: "abc", file: "packages/library/src/a.test.ts", test: "1.1 · a bad email is refused" }) + "\n");
      const red = [{ file: "packages/library/src/a.test.ts", line: 2, test: "1.1 · a bad email is refused", red: true }];

      const whole = await reviews.brief(library, increment, worktreeChange(dir));
      const tested = await reviews.brief(library, qa.sliceChange(increment, "test"), worktreeChange(dir));
      const coded = await reviews.brief(library, qa.sliceChange(increment, "code"), worktreeChange(dir));

      assert.deepEqual(filesOf(whole.diff), ["packages/library/src/a.test.ts", "packages/library/src/a.ts", "packages/library/src/testing/seed.ts", "packages/visitor-can-sign-up/src/form.ts"]);
      assert.deepEqual([tested.slice, filesOf(tested.diff)], ["test", ["packages/library/src/a.test.ts", "packages/library/src/testing/seed.ts"]]);
      assert.deepEqual([coded.slice, filesOf(coded.diff)], ["code", ["packages/library/src/a.ts", "packages/visitor-can-sign-up/src/form.ts"]]);

      assert.deepEqual(whole.checks.map(({ id }) => id), [...checks, code].sort());
      assert.deepEqual(tested.checks.map(({ id }) => id).sort(), [...checks, qa.OUT_OF_KIND].sort());
      assert.deepEqual(coded.checks.map(({ id }) => id).sort(), [code, qa.OUT_OF_KIND].sort());

      for (const brief of [whole, tested, coded]) assert.deepEqual(brief.contracts.map(({ id }) => id), contracts);

      assert.deepEqual([whole.reds, tested.reds, coded.reds], [red, red, undefined]);
      assert.deepEqual([whole.guardrails?.map(({ id }) => id), tested.guardrails, coded.guardrails?.map(({ id }) => id)], [[`${story}#1`], undefined, [`${story}#1`]]);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.34 · the `quality brief` verb's --slice and the quality_brief tool's slice give the same slice's brief", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };

    const tool = await tools.quality_brief!({ increment, diff: DIFF, slice: "test" }, call);
    const brief = tool.data!["brief"] as qa.Brief;
    assert.deepEqual([brief.slice, filesOf(brief.diff)], ["test", ["packages/forest-world/src/camera.test.ts"]]);
    assert.equal(savedBrief((await verbs.get("brief")!.act({ increment, diff: DIFF, slice: "test" } as never, context, words)).text), tool.text);

    const code = savedBrief((await verbs.get("brief")!.act({ increment, diff: DIFF, slice: "code" } as never, context, words)).text);
    assert.match(code, /packages\/library\/src\/a\.ts/);
    assert.doesNotMatch(code, /camera\.test\.ts/);
    await assert.rejects(verbs.get("brief")!.act({ increment, diff: DIFF, slice: "both" } as never, context, words), (error: unknown) => error instanceof VerbRefusal && error.misuse && /--slice is code or test, not both/.test(error.message));
  });
});

test("15.1 · the code and the test slice's briefs of an increment whose arc sets a rule and which adds its own carry both rules, printed right after the head lines, and still not its body; a brief whose arc and increment set none carries no rules", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment } = await plan(library);
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };

    const bare = await tools.quality_brief!({ increment, diff: DIFF }, call);
    assert.equal("rules" in (bare.data!["brief"] as object), false);
    assert.doesNotMatch(bare.text, /Rules \(ADR-1414|Arc's rules|Increment's rules/);

    const arcRule = "Cold rebuild: read nothing of 0.2's code.";
    const incrementRule = "Mail goes through the outbox only.";
    await library.editArc(arc, { rules: arcRule } as never);
    await library.editIncrement(increment, { rules: incrementRule } as never);
    const block = [
      "Full review: read the lines around a hunk in the files the diff touches wherever the hunk alone is not enough.",
      "",
      "Rules (ADR-1414 D1): what this change's arc and increment set for every agent on its work, which bind your review as the checks do:",
      `  Arc's rules: ${arcRule}`,
      `  Increment's rules: ${incrementRule}`,
      "",
      "Checks (",
    ].join("\n");

    for (const slice of ["code", "test"] as const) {
      const brief = (await tools.quality_brief!({ increment, diff: DIFF, slice }, call)).data!["brief"] as qa.Brief & { rules?: unknown };
      assert.deepEqual([brief.slice, brief.rules], [slice, { arc: arcRule, increment: incrementRule }]);
      assert.doesNotMatch(JSON.stringify(brief), /SECRET BREAKDOWN|Build the email form/, `the ${slice} slice's brief holds the rules and nothing else of the increment`);
      const text = savedBrief((await verbs.get("brief")!.act({ increment, diff: DIFF, slice } as never, context, words)).text);
      assert.ok(text.includes(block), `the ${slice} slice's brief:\n${text}`);
      assert.doesNotMatch(text, /SECRET BREAKDOWN|Build the email form/);
    }
  });
});

test("15.43 · the review brief of an increment leaving default rules out lists, under its Rules heading, its slice's reviewer role's rules in their order without them (none when it leaves out every one; no role line with no slice or no such role) and every rule it leaves out, in its order, by title, id and the roles whose rules name it, sorted, naming a left-out rule nowhere else; an increment leaving none out gets the brief it had", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as never;
    const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };
    const rulesOf = async (slice?: "code" | "test") => ((await tools.quality_brief!({ increment, diff: DIFF, ...(slice === undefined ? {} : { slice }) }, call)).data!["brief"] as { rules?: unknown }).rules;
    const textOf = async (slice: "code" | "test") => savedBrief((await verbs.get("brief")!.act({ increment, diff: DIFF, slice } as never, context, words)).text);

    const principle = async (title: string) => (await library.writeKnowledge("principle", { title, description: `${title}, in one line.`, statement: "S.", why: "W.", howToApply: "H." })).id;
    const slow = await principle("Slow growth");
    const red = await principle("Minimum test to red");
    const ref = await principle("Reference, don't restate");
    const plain = await principle("Plain language first");
    const deps = await principle("No new dependencies");
    const agent = (title: string, rules: string[]) =>
      library.writeKnowledge("agent", { title, description: `The ${title}.`, oneLine: `The ${title}.`, role: "R.", outcome: "O.", context: [plain], tools: "T.", workflow: "W.", rules });
    await agent("code-reviewer", [slow, ref, red]);
    await agent("builder", [ref, deps]);
    const testReviewer = await agent("test-reviewer", [plain, red]);
    const incrementRule = "Mail goes through the outbox only.";
    await library.editIncrement(increment, { rules: incrementRule } as never);
    const heading = "Rules (ADR-1414 D1): what this change's arc and increment set for every agent on its work, which bind your review as the checks do:";
    const leftOutHeading = "  Left out by this increment (ADR-1414 D2, D3), binding no agent on its work, so raise no hit for not keeping them:";
    const roleLine = (agentTitle: string, said: string) => `  Your role's rules on this work (${agentTitle}), in place of your role file's list: ${said}`;
    const refLine = `    "Reference, don't restate" (${ref}), from the rules of builder, code-reviewer`;

    for (const slice of ["code", "test"] as const) {
      assert.deepEqual(await rulesOf(slice), { increment: incrementRule }, `the ${slice} slice of an increment leaving none out`);
      assert.doesNotMatch(await textOf(slice), /Your role's rules|Left out by this increment/);
    }

    await library.editIncrement(increment, { leavesOut: [deps, ref] } as never);
    const leftOut = [{ id: deps, title: "No new dependencies", from: ["builder"] }, { id: ref, title: "Reference, don't restate", from: ["builder", "code-reviewer"] }];
    const roles = {
      code: { agent: "code-reviewer", rules: [{ id: slow, title: "Slow growth" }, { id: red, title: "Minimum test to red" }] },
      test: { agent: "test-reviewer", rules: [{ id: plain, title: "Plain language first" }, { id: red, title: "Minimum test to red" }] },
    };
    const roleLines = { code: roleLine("code-reviewer", "Slow growth · Minimum test to red"), test: roleLine("test-reviewer", "Plain language first · Minimum test to red") };
    for (const slice of ["code", "test"] as const) {
      assert.deepEqual(await rulesOf(slice), { increment: incrementRule, role: roles[slice], leftOut });
      const text = await textOf(slice);
      assert.ok(text.includes([heading, `  Increment's rules: ${incrementRule}`, roleLines[slice], leftOutHeading, `    "No new dependencies" (${deps}), from the rules of builder`, refLine, "", "Checks ("].join("\n")), `the ${slice} slice's brief:\n${text}`);
      for (const title of ["No new dependencies", "Reference, don't restate"]) assert.equal(text.split(title).length, 2, `${title} is named once, as left out, in the ${slice} slice's brief:\n${text}`);
    }
    assert.deepEqual(await rulesOf(), { increment: incrementRule, leftOut }, "a brief of no slice has no role's rules");

    await library.editIncrement(increment, { leavesOut: [red, plain] } as never);
    assert.deepEqual(((await rulesOf("test")) as { role?: unknown }).role, { agent: "test-reviewer", rules: [] });
    assert.ok((await textOf("test")).includes([roleLine("test-reviewer", "none"), leftOutHeading].join("\n")));

    await library.editIncrement(increment, { leavesOut: [ref], rules: undefined } as never);
    await library.retire(testReviewer.id, "no test reviewer in this project");
    assert.deepEqual(await rulesOf("test"), { leftOut: [leftOut[1]] }, "with no test-reviewer role the test slice has no role's rules");
    const roleless = await textOf("test");
    assert.ok(roleless.includes([heading, leftOutHeading, refLine, "", "Checks ("].join("\n")), roleless);
    assert.doesNotMatch(roleless, /Your role's rules/);
    const codeOnly = await textOf("code");
    assert.ok(codeOnly.includes([heading, roleLine("code-reviewer", "Slow growth · Minimum test to red"), leftOutHeading, refLine, "", "Checks ("].join("\n")), codeOnly);
  });
});

const RULED_SLICES = ["whole", "code", "test", "plan"] as const;

const ruledChange = (increment: string, slice: (typeof RULED_SLICES)[number]): string => (slice === "whole" ? increment : qa.sliceChange(increment, slice));

test("15.80 · a brief of each slice, and of none, asks one rules check when its arc or its increment sets rules of its own, the arc's alone, the increment's alone or both, asking about the plan in the plan slice; it asks none when neither does, leave-outs alone included", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const briefs = () => Promise.all(RULED_SLICES.map(async (slice) => ({ slice, brief: await reviews.brief(library, ruledChange(increment, slice), slice === "plan" ? "" : DIFF) })));
    const asked = async () => Object.fromEntries((await briefs()).map(({ slice, brief }) => [slice, brief.checks.filter(({ id }) => id === "rules").length]));
    const none = { whole: 0, code: 0, test: 0, plan: 0 };
    const one = { whole: 1, code: 1, test: 1, plan: 1 };

    assert.deepEqual(await asked(), none, "neither the arc nor the increment sets a rule");

    const rule = (await library.writeKnowledge("principle", { title: "Slow growth", description: "Build the least.", statement: "S.", why: "W.", howToApply: "H." })).id;
    await library.writeKnowledge("agent", { title: "code-reviewer", description: "The code-reviewer.", oneLine: "The code-reviewer.", role: "R.", outcome: "O.", context: [rule], tools: "T.", workflow: "W.", rules: [rule] });
    await library.editIncrement(increment, { leavesOut: [rule] } as never);
    assert.deepEqual((await reviews.brief(library, qa.sliceChange(increment, "code"), DIFF)).rules?.leftOut?.map(({ id }) => id), [rule]);
    assert.deepEqual(await asked(), none, "the increment only leaves a default rule out");

    await library.editIncrement(increment, { rules: "Mail goes through the outbox only." } as never);
    assert.deepEqual(await asked(), one, "the increment's rules alone");

    await library.editArc(arc, { rules: "Cold rebuild: read nothing of 0.2's code." } as never);
    assert.deepEqual(await asked(), one, "the arc's rules and the increment's");

    await library.editIncrement(increment, { rules: undefined, leavesOut: [] } as never);
    assert.deepEqual((await reviews.brief(library, increment, DIFF)).rules, { arc: "Cold rebuild: read nothing of 0.2's code." });
    assert.deepEqual(await asked(), one, "the arc's rules alone");

    for (const { slice, brief } of await briefs()) {
      const { question } = brief.checks.find(({ id }) => id === "rules")!;
      assert.match(question, /\brules?\b/i, `the ${slice} brief`);
      assert.match(question, slice === "plan" ? /\bplan\b/ : /\bchange\b/, `the ${slice} brief`);
      assert.ok(briefText(brief).includes(question), `the ${slice} brief's text asks it:\n${briefText(brief)}`);
    }
  });
});

test("15.80 · a return of each slice, or of none, leaving the rules check unanswered is refused naming it, recording nothing; one tripping it records the hit, which stands until it is answered", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await library.editArc(arc, { rules: "Cold rebuild: read nothing of 0.2's code." } as never);
    await library.editIncrement(increment, { rules: "Mail goes through the outbox only." } as never);

    const found = "breaks \"Mail goes through the outbox only.\": it sends the mail directly";
    const source = { file: "packages/library/src/a.ts", line: 1 };
    const tested = { file: COVERING, line: 1 };
    const returns = {
      whole: (brief: Brief) => clean(brief.checks.map(({ id }) => id), contracts, { rules: [{ ...source, found }] }, brief.iteration),
      code: (brief: Brief) => sliceReturn(brief, { rules: [{ ...source, found }] }),
      test: (brief: Brief) => sliceReturn(brief, { rules: [{ ...tested, found }] }),
      plan: (brief: Brief) => planReturn(brief, { rules: [{ part: "body", found }] }),
    };
    const hits = {
      whole: { check: "rules", ...source, agent: undefined, found },
      code: { check: "rules", ...source, agent: "builder", found },
      test: { check: "rules", ...tested, agent: "test-writer", found },
      plan: { check: "rules", file: "body", line: 1, agent: "planner", found },
    };
    const said = (rows: readonly { check: string; file: string; line: number; agent?: string; found?: string }[]) => rows.map(({ check, file, line, agent, found: words }) => ({ check, file, line, agent: agent ?? undefined, found: words }));

    for (const slice of RULED_SLICES) {
      const change = ruledChange(increment, slice);
      const brief = await reviews.brief(library, change, slice === "plan" ? "" : DIFF);
      assert.ok(brief.checks.some(({ id }) => id === "rules"), `the ${slice} brief asks the rules check`);
      const whole = returns[slice](brief);
      const before = await ledger.rows(library.name);

      await assert.rejects(reviews.take(library.name, change, { ...whole, checks: whole.checks.filter(({ check }) => check !== "rules") }), (error: Error) => /refused/.test(error.message) && error.message.includes("check rules "), `the ${slice} return leaving the rules check out`);
      assert.deepEqual(await ledger.rows(library.name), before);

      const taken = await reviews.take(library.name, change, whole);
      assert.deepEqual(said(taken.hits), [hits[slice]], `the ${slice} review's hit`);
      assert.deepEqual(said((await standingOf(reviews, library, increment)).standing), [hits[slice]], `the ${slice} breach stands`);

      await ledger.answer(library.name, taken.hits[0]!.id, { answer: "fixed" });
      assert.deepEqual((await standingOf(reviews, library, increment)).standing, [], `the ${slice} breach is answered`);
    }
  });
});

test("15.35 · a slice's return answering what only the other slice's brief holds is refused, naming it, and nothing is recorded: the test slice's answering a contract met or a drive, the code slice's saying a contract is touched or naming its test or changed line, either's answering the other slice's check", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability, contracts, checks } = await plan(library);
    const code = await codeCheck(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    await library.editStory(story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story}#1`;
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const testChange = qa.sliceChange(increment, "test");
    const codeChange = qa.sliceChange(increment, "code");
    const testBrief = await reviews.brief(library, testChange, DIFF);
    const codeBrief = await reviews.brief(library, codeChange, DIFF);
    const testOk = sliceReturn(testBrief);
    const drive = { guardrail, pictures: ["a.png"], trace: "opened the panel" };
    const codeOk = sliceReturn(codeBrief);
    const first = (answer: Partial<ReviewReturn["contracts"][number]>) => (one: ReviewReturn["contracts"][number], index: number) => (index === 0 ? { ...one, ...answer } : one);
    const before = await ledger.rows(library.name);

    await assert.rejects(reviews.take(library.name, testChange, { ...testOk, contracts: testOk.contracts.map(first({ met: true })) }), new RegExp(`contract ${contracts[0]}[^\\n]*\\bmet\\b`));
    await assert.rejects(reviews.take(library.name, testChange, { ...testOk, guardrails: [drive] }), new RegExp(`drive ${guardrail} is answered by the reviewer`));
    await assert.rejects(reviews.take(library.name, testChange, { ...testOk, checks: [...testOk.checks, { check: code, tripped: false }] }), new RegExp(`check ${code}`));
    await assert.rejects(reviews.take(library.name, codeChange, { ...codeOk, contracts: codeOk.contracts.map(first({ touched: false })) }), new RegExp(`contract ${contracts[0]}[^\\n]*\\btouched\\b`));
    await assert.rejects(reviews.take(library.name, codeChange, { ...codeOk, contracts: codeOk.contracts.map(first({ test: `${COVERING} › 1.1 · a bad email is refused` })) }), new RegExp(`contract ${contracts[0]}[^\\n]*\\btest\\b`));
    await assert.rejects(reviews.take(library.name, codeChange, { ...codeOk, contracts: codeOk.contracts.map(first({ at: { file: "packages/library/src/a.ts", line: 1 } })) }), new RegExp(`contract ${contracts[0]}[^\\n]*\\bat\\b`));
    await assert.rejects(reviews.take(library.name, codeChange, { ...codeOk, checks: [...codeOk.checks, { check: checks[0]!, tripped: false }] }), new RegExp(`check ${checks[0]}`));
    assert.deepEqual(await ledger.rows(library.name), before);

    await reviews.take(library.name, testChange, testOk);
    await reviews.take(library.name, codeChange, codeOk);
  });
});

test("15.49 · a slice whose change has no path of its own is briefed marked empty, its text saying its contracts need no answer, and its return answering every check and no contract is taken under that slice's change", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const testChange = qa.sliceChange(increment, "test");
    const testOnly = branchCheckout();
    const sourceOnly = branchCheckout();
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: testOnly });
      git("reset", "-q", "--hard", "HEAD~1");
      writeFileSync(join(testOnly, "packages/library/src/a.test.ts"), 'import { test } from "node:test";\ntest("1.1 · a bad email is refused", () => {});\n');
      git("add", ".");
      git("commit", "-qm", "a test only");

      const empty = await reviews.brief(library, codeChange, worktreeChange(testOnly));
      assert.deepEqual(filesOf(empty.diff), []);
      assert.equal(empty.empty, true, "the code slice of a test-only change is marked empty");
      assert.match(briefText(empty), /contracts need no answer/);
      assert.equal((await reviews.brief(library, testChange, worktreeChange(testOnly))).empty, undefined, "the test slice of a test-only change changed a path");

      const before = await ledger.rows(library.name);
      const taken = await reviews.take(library.name, codeChange, { ...sliceReturn(empty), contracts: [] });
      assert.equal(taken.review, `${codeChange}#1`);
      assert.deepEqual(taken.unmet, []);
      const rows = await ledger.rows(library.name);
      assert.ok(rows.runs.length > before.runs.length, "the take recorded its runs");
      assert.deepEqual([...new Set(rows.runs.map(({ review }) => review))], [`${codeChange}#1`]);

      const unchanged = await reviews.brief(library, testChange, worktreeChange(sourceOnly));
      assert.deepEqual(filesOf(unchanged.diff), []);
      assert.equal(unchanged.empty, true, "the test slice of a change with no test path is marked empty");
      const testTaken = await reviews.take(library.name, testChange, { ...sliceReturn(unchanged), contracts: [] });
      assert.equal(testTaken.review, `${testChange}#1`);
    } finally {
      await removeTemp(testOnly);
      await removeTemp(sourceOnly);
    }
  });
});

test("15.49 · a slice that changed a path is not marked empty, and a return of it leaving a contract its brief requires unanswered is refused, naming the contract, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = branchCheckout();
    try {
      const read = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(filesOf(read.diff), ["packages/library/src/a.ts"]);
      assert.equal(read.empty, undefined, "the code slice of a change to a source file is not empty");
      const brief = await reviews.brief(library, codeChange, ["diff --git a/packages/visitor-can-sign-up/src/a.ts b/packages/visitor-can-sign-up/src/a.ts", '+export const a = "1.1";'].join("\n"));
      assert.equal(brief.empty, undefined);
      assert.deepEqual(brief.answer, [contracts[0]]);
      assert.doesNotMatch(briefText(brief), /holds no path of its own/);
      const before = await ledger.rows(library.name);
      const left = { ...sliceReturn(brief), contracts: sliceReturn(brief).contracts.filter(({ contract }) => contract !== contracts[0]) };
      await assert.rejects(reviews.take(library.name, codeChange, left), new RegExp(`contract ${contracts[0]} is in the brief and the return does not answer it`));
      assert.deepEqual(await ledger.rows(library.name), before);
    } finally {
      await removeTemp(dir);
    }
  });
  await withLibrary(async (library, storytree) => {
    const { increment, opens } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": 'export const open = "1.1";\n' });
    try {
      const brief = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(filesOf(brief.diff), ["packages/reviewing/src/panel/open.ts"]);
      assert.equal(brief.empty, undefined);
      const before = await ledger.rows(library.name);
      await assert.rejects(reviews.take(library.name, codeChange, { ...sliceReturn(brief), contracts: [] }), new RegExp(`contract ${opens} is in the brief and the return does not answer it`));
      assert.deepEqual(await ledger.rows(library.name), before);
    } finally {
      await removeTemp(dir);
    }
  });
});

async function withVoiceChange(storytreeContract: boolean, run: (given: { library: Library; storytree: Parameters<typeof openReviews>[0]; increment: string; kept: string; dropped: string; other: string[]; untouched: string[]; change: (slice: "code" | "test", given?: string | ReturnType<typeof worktreeChange>) => Promise<Brief>; reviews: Awaited<ReturnType<typeof openReviews>> }) => Promise<void>, crossed: boolean | "unread" = false): Promise<void> {
  const factory = mkdtempSync(join(tmpdir(), "qa-factory-"));
  const worktree = join(mkdtempSync(join(tmpdir(), "qa-factory-wt-")), "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    mkdirSync(join(factory, "plugins/voice"), { recursive: true });
    writeFileSync(join(factory, "plugins/voice/package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
    writeFileSync(join(factory, "plugins/voice/plan.json"), JSON.stringify({ story: { title: "Talk by voice" }, capabilities: [{ title: "1 · Connector", proposed: false, contracts: [{ title: "1.1 · A wrong secret is answered 404" }, { title: "1.2 · A flood is cut off" }] }] }));
    git(factory, "init", "-q", "-b", "main");
    git(factory, "add", ".");
    git(factory, "commit", "-qm", "first");
    git(factory, "update-ref", "refs/remotes/origin/main", "HEAD");
    await withLibrary(async (library, storytree) => {
      const imported = await library.importPluginPlan("voice", JSON.parse(readFileSync(join(factory, "plugins/voice/plan.json"), "utf8")));
      const capability = (await library.list("capability")).find(({ fields }) => fields.story === imported.story)!;
      const [kept, dropped] = (await library.list("contract")).filter(({ fields }) => fields.capability === capability.id).sort((a, b) => a.fields.title.localeCompare(b.fields.title)).map(({ id }) => id) as [string, string];
      const capabilities = [capability.id];
      const stories = [imported.story];
      const other: string[] = [];
      const untouched: string[] = [];
      if (storytreeContract) {
        const story = await library.addStory({ title: "Visitor can sign up" });
        const named = await library.addCapability({ title: "1 · Email form", story: story.id });
        other.push((await library.addContract({ capability: named.id, title: "1.1 · A bad email is refused" })).id);
        untouched.push((await library.addContract({ capability: named.id, title: "2.7 · An address with spaces is trimmed" })).id);
        capabilities.push(named.id);
        stories.push(story.id);
      }
      const arc = await library.createArc({ title: "Voice grows", intent: "Voice does more", endState: "Voice does more", stories });
      const increment = await library.addIncrement({ arc: arc.id, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities });
      const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
      await library.writeKnowledge("check", { title: "Silent skip", description: "Tests that skip without saying so.", question: "Does any test skip silently?", enforces: [principle.id] });
      if (!crossed) {
        git(factory, "branch", `claude/increment-${increment.id.slice("increment_".length)}-a1b2c3`, "main");
        git(factory, "worktree", "add", "-q", worktree, `claude/increment-${increment.id.slice("increment_".length)}-a1b2c3`);
        mkdirSync(join(worktree, "plugins/voice/src"));
        writeFileSync(join(worktree, "plugins/voice/src/door.ts"), "export const timeout = 30;\n");
        writeFileSync(join(worktree, "plugins/voice/src/door.test.ts"), 'import { test } from "node:test";\ntest("1.1 · A wrong secret is answered 404", () => {});\n');
        git(worktree, "add", "--", "plugins/voice/src");
      }
      if (crossed === "unread") git(factory, "branch", `claude/increment-${increment.id.slice("increment_".length)}-a1b2c3`, "main");
      const reviews = await openReviews(storytree);
      await run({ library, storytree, increment: increment.id, kept, dropped, other, untouched, reviews, change: (slice, given = DIFF) => reviews.brief(library, qa.sliceChange(increment.id, slice), given, undefined, factoryPlugins(factory, increment.id)) });
    });
  } finally {
    await removeTemp(factory);
    await removeTemp(join(worktree, ".."));
  }
}

test("15.54 · a test slice's brief of a factory change whose test names plugin contract 1.1 by number requires an answer of that contract alone, saying the plugin's other contracts need none, and its return answering every check and only that contract is taken", async () => {
  await withVoiceChange(false, async ({ library, storytree, increment, kept, dropped, change, reviews }) => {
    const ledger = await openLedger(storytree);
    const brief = await change("test");
    assert.match(brief.factory?.diff ?? "", /\+test\("1\.1 · A wrong secret is answered 404"/, "the factory worktree's test was read");
    assert.deepEqual(brief.contracts.map(({ id }) => id), [kept, dropped], "both plugin contracts are still listed");
    assert.deepEqual(brief.answer, [kept]);
    assert.match(briefText(brief), /other contracts need no answer/);
    assert.match(briefText(brief), /15\.54/);

    const before = await ledger.rows(library.name);
    const returned = { ...sliceReturn(brief), contracts: sliceReturn(brief).contracts.filter(({ contract }) => contract === kept) };
    const taken = await reviews.take(library.name, qa.sliceChange(increment, "test"), returned);
    assert.equal(taken.review, `${qa.sliceChange(increment, "test")}#1`);
    const rows = await ledger.rows(library.name);
    assert.ok(rows.runs.length > before.runs.length, "the take recorded its runs");
  });
});

test("15.54 · a return of that test slice leaving the required contract unanswered is refused naming it and not the plugin's other contract, recording nothing", async () => {
  await withVoiceChange(false, async ({ library, storytree, increment, kept, dropped, change, reviews }) => {
    const ledger = await openLedger(storytree);
    const brief = await change("test");
    const before = await ledger.rows(library.name);
    await assert.rejects(
      reviews.take(library.name, qa.sliceChange(increment, "test"), { ...sliceReturn(brief), contracts: [] }),
      (error: Error) => error.message.includes(`contract ${kept} is in the brief and the return does not answer it`) && !error.message.includes(dropped),
    );
    assert.deepEqual(await ledger.rows(library.name), before);
  });
});

test("15.54 · 15.56 · on a factory change that also lists storytree contracts, the test slice requires the storytree contract a diff names by number and not the one no diff names, and the code slice requires it too, with the plugin contract only the factory worktree's test names, though neither diff it shows holds a test file", async () => {
  await withVoiceChange(true, async ({ library, storytree, increment, kept, dropped, other, untouched, change, reviews }) => {
    const ledger = await openLedger(storytree);
    const testChange = qa.sliceChange(increment, "test");
    const brief = await change("test", NAMING_DIFF);
    assert.deepEqual([...brief.contracts.map(({ id }) => id)].sort(), [kept, dropped, ...other, ...untouched].sort(), "every contract is still listed");
    assert.deepEqual([...(brief.answer ?? [])].sort(), [kept, ...other].sort());
    const before = await ledger.rows(library.name);
    const onlyPlugin = { ...sliceReturn(brief), contracts: sliceReturn(brief).contracts.filter(({ contract }) => contract === kept) };
    await assert.rejects(reviews.take(library.name, testChange, onlyPlugin), new RegExp(`contract ${other[0]} is in the brief and the return does not answer it`));
    assert.deepEqual(await ledger.rows(library.name), before);
    const answered = { ...sliceReturn(brief), contracts: sliceReturn(brief).contracts.filter(({ contract }) => contract === kept || other.includes(contract)) };
    assert.equal((await reviews.take(library.name, testChange, answered)).review, `${testChange}#1`);

    const codeChange = qa.sliceChange(increment, "code");
    const code = await change("code", NAMING_DIFF);
    assert.deepEqual(filesOf(code.diff), ["packages/visitor-can-sign-up/src/a.ts"]);
    assert.deepEqual(filesOf(code.factory?.diff ?? ""), ["plugins/voice/src/door.ts"]);
    assert.deepEqual([...(code.answer ?? [])].sort(), [kept, ...other].sort());
    assert.deepEqual([...code.contracts.map(({ id }) => id)].sort(), [kept, dropped, ...other, ...untouched].sort(), "every contract is still listed");
    const unread = await ledger.rows(library.name);
    const onlyStorytree = { ...sliceReturn(code), contracts: sliceReturn(code).contracts.filter(({ contract }) => other.includes(contract)) };
    await assert.rejects(reviews.take(library.name, codeChange, onlyStorytree), new RegExp(`contract ${kept} is in the brief and the return does not answer it`));
    assert.deepEqual(await ledger.rows(library.name), unread);
    const both = { ...sliceReturn(code), contracts: sliceReturn(code).contracts.filter(({ contract }) => contract === kept || other.includes(contract)) };
    assert.equal((await reviews.take(library.name, codeChange, both)).review, `${codeChange}#1`);
  });
});

test("15.54 · a return of the test slice that also answers a contract no diff names is taken, judged as before", async () => {
  await withVoiceChange(true, async ({ library, increment, change, reviews }) => {
    const testChange = qa.sliceChange(increment, "test");
    const brief = await change("test");
    const taken = await reviews.take(library.name, testChange, sliceReturn(brief));
    assert.equal(taken.review, `${testChange}#1`);
  });
});

const NAMING_DIFF = [
  "diff --git a/packages/visitor-can-sign-up/src/a.test.ts b/packages/visitor-can-sign-up/src/a.test.ts",
  '+test("1.1 · a bad email is refused", () => {});',
  "diff --git a/packages/visitor-can-sign-up/src/a.ts b/packages/visitor-can-sign-up/src/a.ts",
  "+export const a = 1;",
].join("\n");

test("15.54 · 15.56 · a nonempty test slice of a storytree-only change whose test names contract 1.1 by number lists in its answer that contract alone, saying the other contracts need none, and the code slice, given the same diff with no checkout, requires it too, though the diff it shows leaves the test file out", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts } = await plan(library);
    const reviews = await openReviews(storytree);
    const brief = await reviews.brief(library, qa.sliceChange(increment, "test"), NAMING_DIFF);
    assert.equal(brief.empty, undefined);
    assert.deepEqual([...brief.contracts.map(({ id }) => id)].sort(), [...contracts].sort(), "both contracts are still listed");
    assert.deepEqual(brief.answer, [contracts[0]]);
    assert.match(briefText(brief), /other contracts need no answer/);
    assert.match(briefText(brief), /15\.54/);

    const code = await reviews.brief(library, qa.sliceChange(increment, "code"), NAMING_DIFF);
    assert.deepEqual(filesOf(code.diff), ["packages/visitor-can-sign-up/src/a.ts"]);
    assert.deepEqual(code.answer, [contracts[0]]);
    assert.deepEqual([...code.contracts.map(({ id }) => id)].sort(), [...contracts].sort(), "every contract is still listed");
  });
});

test("15.54 · a return of that storytree-only test slice leaving the required contract unanswered is refused naming it and not the untouched contract, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const testChange = qa.sliceChange(increment, "test");
    const brief = await reviews.brief(library, testChange, NAMING_DIFF);
    const before = await ledger.rows(library.name);
    await assert.rejects(
      reviews.take(library.name, testChange, { ...sliceReturn(brief), contracts: [] }),
      (error: Error) => error.message.includes(`contract ${contracts[0]} is in the brief and the return does not answer it`) && !error.message.includes(contracts[1]!),
    );
    assert.deepEqual(await ledger.rows(library.name), before);
  });
});

test("15.54 · a return of the storytree-only test slice answering only the required contract is taken, and one that also answers the untouched contract is taken, judged as before", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts } = await plan(library);
    const reviews = await openReviews(storytree);
    const testChange = qa.sliceChange(increment, "test");
    const brief = await reviews.brief(library, testChange, NAMING_DIFF);
    const only = { ...sliceReturn(brief), contracts: sliceReturn(brief).contracts.filter(({ contract }) => contract === contracts[0]) };
    assert.equal((await reviews.take(library.name, testChange, only)).review, `${testChange}#1`);
  });
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const testChange = qa.sliceChange(increment, "test");
    const brief = await reviews.brief(library, testChange, NAMING_DIFF);
    assert.equal((await reviews.take(library.name, testChange, sliceReturn(brief))).review, `${testChange}#1`);
  });
});

const contractsHeading = (brief: Brief) => briefText(brief).split("\n").find((line) => line.startsWith("Contracts (")) ?? "";

const ASKS_EACH = /\bfor (?:each|every)(?:,| listed\b| contract\b| say\b)/i;

const sliceLine = (brief: Brief, slice: "code" | "test") => briefText(brief).split("\n").find((line) => line.startsWith(`You review the ${slice} slice:`)) ?? "";

const ASKS_EACH_CONTRACT = /\b(?:each|every)(?: of (?:its|the))?(?: listed)? contracts?\b/i;

const addingTo = (file: string, ...lines: string[]) => [`diff --git a/${file} b/${file}`, ...lines.map((line) => `+${line}`)].join("\n");

test("15.54 · a test slice's brief with an answer list heads its contracts asking only for those the brief requires and any other the reviewer finds the change touches, not for each listed, and its slice line says, without asking for each contract, that one is answered touched or not, never met; one with no answer list still asks for each", async () => {
  await withVoiceChange(false, async ({ change }) => {
    const brief = await change("test", addingTo("plugins/voice/src/a.test.ts", 'test("1.1 · a case", () => {});'));
    assert.match(brief.factory?.crossed ?? "", /no worktree or branch/);
    assert.equal(brief.answer, undefined);
    assert.match(contractsHeading(brief), /^Contracts \(2\): for each, say whether the change touches it/i);
  }, true);
  await withLibrary(async (library, storytree) => {
    const { increment, contracts } = await plan(library);
    const reviews = await openReviews(storytree);
    const lists = [
      { numbers: ["no number"], answer: [] },
      { numbers: ["1.1"], answer: [contracts[0]!] },
      { numbers: ["1.1", "1.2"], answer: [...contracts] },
    ];
    for (const { numbers, answer } of lists) {
      const diff = addingTo("packages/visitor-can-sign-up/src/a.test.ts", ...numbers.map((number) => `test("${number} · a case", () => {});`));
      const brief = await reviews.brief(library, qa.sliceChange(increment, "test"), diff);
      assert.deepEqual([...(brief.answer ?? ["no list"])].sort(), [...answer].sort());
      const heading = contractsHeading(brief);
      assert.doesNotMatch(heading, ASKS_EACH);
      assert.match(heading, /\bonly\b|\bleave\b[^.]*\bout\b/i);
      assert.match(heading, /\brequire[sd]?\b/i);
      assert.match(heading, /\b(?:any other|another)\b[^.]*\btouch(?:es|ed)?\b/i);
      assert.match(heading, /"touched"/);
      const line = sliceLine(brief, "test");
      assert.match(line, /\btouched or not\b/i);
      assert.match(line, /\bnever\b[^.]*\bmet\b/i);
      assert.doesNotMatch(line, ASKS_EACH_CONTRACT);
    }
  });
});

async function codeScopedStory(library: Library) {
  const { panel, menu, marked, increment } = await driveStory(library);
  const opens = await library.addContract({ capability: panel.id, title: "1.1 · The panel opens on a story" });
  const closes = await library.addContract({ capability: panel.id, title: "1.2 · The panel closes on escape" });
  return { increment, opens: opens.id, closes: closes.id, menus: marked.id, required: [opens.id, closes.id].sort() };
}

test("15.56 · a code slice of a change read from a worktree that places a file on a listed capability and names no contract requires none, listing every contract and saying any other needs an answer only when the reviewer finds the change bears on it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, required, menus } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" });
    try {
      const brief = await reviews.brief(library, qa.sliceChange(increment, "code"), worktreeChange(dir));
      assert.deepEqual(filesOf(brief.diff), ["packages/reviewing/src/panel/open.ts"]);
      assert.deepEqual([...brief.contracts.map(({ id }) => id)].sort(), [...required, menus].sort(), "every contract of both capabilities is still listed");
      assert.deepEqual(brief.answer, []);
      assert.match(briefText(brief), /other contracts need no answer/);
      assert.match(briefText(brief), /only when you find the change bears on it/);
      assert.match(briefText(brief), /15\.56/);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.56 · a code slice whose diff names one contract by number requires that contract alone, whichever capability the change places a file on", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, opens, menus } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const here = driveCheckout({ "packages/reviewing/src/panel/open.ts": 'export const open = "1.1";\n' });
    const other = driveCheckout({ "packages/reviewing/src/panel/open.ts": 'export const open = "2.1";\n' });
    try {
      assert.deepEqual((await reviews.brief(library, codeChange, worktreeChange(here))).answer, [opens]);
      assert.deepEqual((await reviews.brief(library, codeChange, worktreeChange(other))).answer, [menus]);
    } finally {
      await removeTemp(here);
      await removeTemp(other);
    }
  });
});

test("15.56 · quality take records a code slice's return answering just the contract the diff names, and one that also answers the contracts it does not name", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, opens } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": 'export const open = "1.1";\n' });
    try {
      const brief = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(brief.answer, [opens]);
      const only = { ...sliceReturn(brief), contracts: sliceReturn(brief).contracts.filter(({ contract }) => contract === opens) };
      assert.equal((await reviews.take(library.name, codeChange, only)).review, `${codeChange}#1`);
    } finally {
      await removeTemp(dir);
    }
  });
  await withLibrary(async (library, storytree) => {
    const { increment } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": 'export const open = "1.1";\n' });
    try {
      const brief = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.equal(sliceReturn(brief).contracts.length, brief.contracts.length);
      assert.equal((await reviews.take(library.name, codeChange, sliceReturn(brief))).review, `${codeChange}#1`);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.56 · a return of a code slice leaving the contract its diff names unanswered is refused naming it and not the other contracts listed, recording nothing; a return leaving only unnamed ones out is taken", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, opens, closes, menus } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": 'export const open = "2.1";\n' });
    try {
      const brief = await reviews.brief(library, codeChange, worktreeChange(dir));
      assert.deepEqual(brief.answer, [menus]);
      const before = await ledger.rows(library.name);
      await assert.rejects(
        reviews.take(library.name, codeChange, { ...sliceReturn(brief), contracts: [] }),
        (error: Error) => error.message.includes(`contract ${menus} is in the brief and the return does not answer it`) && !error.message.includes(opens) && !error.message.includes(closes),
      );
      assert.deepEqual(await ledger.rows(library.name), before);
      const left = { ...sliceReturn(brief), contracts: sliceReturn(brief).contracts.filter(({ contract }) => contract === menus) };
      assert.equal((await reviews.take(library.name, codeChange, left)).review, `${codeChange}#1`);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.56 · a changed file the map places on the story alone, or on no capability, requires no contract when the diff names none", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const storyOnly = driveCheckout({ "packages/reviewing/src/shared.ts": "export const shared = 2;\n" });
    const neither = driveCheckout({ "packages/elsewhere/src/x.ts": "export const x = 2;\n" });
    try {
      assert.deepEqual((await reviews.brief(library, codeChange, worktreeChange(storyOnly))).answer, []);
      assert.deepEqual((await reviews.brief(library, codeChange, worktreeChange(neither))).answer, []);
    } finally {
      await removeTemp(storyOnly);
      await removeTemp(neither);
    }
  });
});

test("15.56 · a code slice given the change as a plain diff, with no checkout, requires only the contracts its diff names, and saying any other needs an answer only when the reviewer finds the change bears on it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, opens, closes, menus } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const plain = ["diff --git a/packages/reviewing/src/panel/open.ts b/packages/reviewing/src/panel/open.ts", "+export const open = 2;"].join("\n");
    const naming = ["diff --git a/packages/reviewing/src/panel/open.ts b/packages/reviewing/src/panel/open.ts", '+export const open = "1.2";'].join("\n");
    const none = await reviews.brief(library, codeChange, plain);
    assert.deepEqual(none.answer, []);
    assert.deepEqual([...none.contracts.map(({ id }) => id)].sort(), [opens, closes, menus].sort());
    assert.match(briefText(none), /only when you find the change bears on it/);
    const named = await reviews.brief(library, codeChange, naming);
    assert.deepEqual(named.answer, [closes]);
  });
});

test("15.56 · a code slice whose factory change is crossed requires only the contracts its given diff names, and a return leaving a named one out is refused", async () => {
  await withVoiceChange(false, async ({ library, increment, kept, dropped, change, reviews }) => {
    const codeChange = qa.sliceChange(increment, "code");
    const naming = ["diff --git a/plugins/voice/src/a.ts b/plugins/voice/src/a.ts", '+export const a = "1.1";'].join("\n");
    const named = await change("code", naming);
    assert.match(named.factory?.crossed ?? "", /no worktree or branch/);
    assert.deepEqual([...named.contracts.map(({ id }) => id)].sort(), [kept, dropped].sort());
    assert.deepEqual(named.answer, [kept]);
    await assert.rejects(
      reviews.take(library.name, codeChange, { ...sliceReturn(named), contracts: [] }),
      (error: Error) => error.message.includes(`contract ${kept} is in the brief and the return does not answer it`) && !error.message.includes(dropped),
    );
    assert.deepEqual((await change("code")).answer, []);
  }, true);
});

test("15.56 · a code slice requires a contract whose number stands only on a test line the change adds or removes, and none whose number stands only on an unchanged line of that test file, though the diff it shows leaves the test file out; a return leaving a required one out is refused, recording nothing, and one answering just those is taken", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, opens, closes, menus, required } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const unchanged = 'test("2.1 · The menu lists each action", () => {});\n';
    const dir = driveCheckout(
      { "packages/reviewing/src/panel/open.ts": "export const open = 2;\n", [PANEL_FILE]: `${unchanged}test("1.2 · The panel closes on escape", () => {});\n` },
      { [PANEL_FILE]: `${unchanged}test("1.1 · The panel opens on a story", () => {});\n` },
    );
    try {
      const change = worktreeChange(dir);
      assert.match(change.diff, /^-test\("1\.1 · /m);
      assert.match(change.diff, /^\+test\("1\.2 · /m);
      assert.match(change.diff, /^ test\("2\.1 · /m);
      const brief = await reviews.brief(library, codeChange, change);
      assert.deepEqual(filesOf(brief.diff), ["packages/reviewing/src/panel/open.ts"]);
      assert.deepEqual([...(brief.answer ?? [])].sort(), required);
      const text = briefText(brief);
      assert.deepEqual([opens, closes, menus].filter((id) => lineOf(text, id).endsWith(MARK)), [opens, closes]);
      const without = (left: string) => ({ ...sliceReturn(brief), contracts: sliceReturn(brief).contracts.filter(({ contract }) => contract !== left) });
      const before = await ledger.rows(library.name);
      for (const left of required) {
        await assert.rejects(reviews.take(library.name, codeChange, without(left)), new RegExp(`contract ${left} is in the brief and the return does not answer it`));
      }
      assert.deepEqual(await ledger.rows(library.name), before);
      assert.equal((await reviews.take(library.name, codeChange, without(menus))).review, `${codeChange}#1`);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.56 · a code slice requires a contract whose number stands only on a changed test line of an outside checkout given as also, though the diff it shows of that checkout leaves the test file out", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, opens } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" });
    const other = driveCheckout({ "packages/reviewing/src/menu/list.ts": "export const list = 2;\n", [PANEL_FILE]: 'test("1.1 · The panel opens on a story", () => {});\n' });
    try {
      const brief = await reviews.brief(library, qa.sliceChange(increment, "code"), worktreeChange(dir), undefined, undefined, [worktreeChange(other)]);
      assert.deepEqual(brief.also?.map((half) => filesOf(half.diff)), [["packages/reviewing/src/menu/list.ts"]]);
      assert.deepEqual(brief.answer, [opens]);
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

test("15.56 · a code slice's brief with an answer list heads its contracts asking only for those the brief requires and any other the reviewer finds the change bears on, not for each listed, and its slice line says, without asking for each contract, that one is answered met or not, never touched; one with no answer list still asks for each", async () => {
  await withVoiceChange(false, async ({ change }) => {
    const brief = await change("code", addingTo("plugins/voice/src/a.ts", 'export const a = "1.1";'));
    assert.match(brief.factory?.unread ?? "", /no worktree/);
    assert.equal(brief.answer, undefined);
    assert.match(contractsHeading(brief), /^Contracts \(2\): for each, say whether the change does what it says/i);
  }, "unread");
  await withLibrary(async (library, storytree) => {
    const { increment, opens, closes, menus } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const lists = [
      { named: "no number", answer: [] },
      { named: "2.1", answer: [menus] },
      { named: "1.1 1.2 2.1", answer: [opens, closes, menus] },
    ];
    for (const { named, answer } of lists) {
      const diff = addingTo("packages/reviewing/src/panel/open.ts", `export const open = "${named}";`);
      const brief = await reviews.brief(library, qa.sliceChange(increment, "code"), diff);
      assert.deepEqual([...(brief.answer ?? ["no list"])].sort(), [...answer].sort());
      const heading = contractsHeading(brief);
      assert.doesNotMatch(heading, ASKS_EACH);
      assert.match(heading, /\bonly\b|\bleave\b[^.]*\bout\b/i);
      assert.match(heading, /\brequire[sd]?\b/i);
      assert.match(heading, /\b(?:any other|another)\b[^.]*\bbears? on\b/i);
      assert.match(heading, /"met"/);
      const line = sliceLine(brief, "code");
      assert.match(line, /\bmet or not\b/i);
      assert.match(line, /\bnever\b[^.]*\btouched\b/i);
      assert.doesNotMatch(line, ASKS_EACH_CONTRACT);
    }
  });
});

const ASKS_EACH_OF = /\b(?:each|every)(?: of (?:its|the|their|these))?(?: listed)? contracts?\b|\b(?:each|every) of them\b/i;

const ONLY_ANSWERED = /\byou answer\b|\banswered\b|\brequire[sd]?\b/i;

test("15.54 · a test slice's brief with an answer list, of a factory change whose own checkout changed no test-code path, says so asking for the covering test of only the contracts answered, not of each contract", async () => {
  await withVoiceChange(false, async ({ library, kept, change }) => {
    const said = async (answer: string[]) => {
      const brief = await change("test", addingTo("plugins/voice/src/a.ts", "export const a = 1;"));
      assert.deepEqual(brief.answer, answer);
      const line = briefText(brief).split("\n").find((each) => each.startsWith("No test-code path changed in ")) ?? "";
      assert.match(line, /^No test-code path changed in the change's own checkout \(project /);
      assert.ok(line.includes(`(project ${library.name})`), line);
      assert.doesNotMatch(line, ASKS_EACH_OF);
      assert.match(line, ONLY_ANSWERED);
      assert.match(line, /\bcover(?:s|ing)?\b/i);
      return brief;
    };
    const brief = await said([kept]);
    writeFileSync(join(brief.factory!.folder!, "plugins/voice/src/door.test.ts"), 'import { test } from "node:test";\ntest("the door times out", () => {});\n');
    await said([]);
  });
});

const emptySliceLines = (text: string) => text.split("\n").filter((line) => /^No (?:test-code path|path outside the test code) changed /.test(line));

const noTestPathIn = (project: string) => `No test-code path changed in the change's own checkout (project ${project}): judge the contracts you answer for the test covering each on the branch as it stands.`;

const noOtherPathIn = (project: string) => `No path outside the test code changed in the change's own checkout (project ${project}).`;

test("15.87 · with no other checkout's diff above, a test slice's and a code slice's brief whose change's own checkout holds no path of that slice each name that checkout by its project, not as this checkout", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const said = async (slice: "test" | "code", diff: string) => emptySliceLines(briefText(await reviews.brief(library, qa.sliceChange(increment, slice), diff)));
    assert.deepEqual(
      [await said("test", addingTo("packages/library/src/a.ts", "export const a = 1;")), await said("code", addingTo("packages/library/src/a.test.ts", "assert.ok(a);"))],
      [[noTestPathIn(library.name)], [noOtherPathIn(library.name)]],
    );
  });
});

test("15.87 · under a factory worktree's diff, a test slice's and a code slice's brief of a change whose own checkout changed nothing each name the change's own checkout by its project, not as this checkout", async () => {
  await withVoiceChange(false, async ({ library, change }) => {
    const said = async (slice: "test" | "code", above: string) => {
      const text = briefText(await change(slice, ""));
      const lines = text.split("\n");
      const diffAt = lines.indexOf(`diff --git a/${above} b/${above}`);
      assert.ok(diffAt !== -1 && diffAt < lines.findIndex((line) => line.startsWith("No ")), text);
      return emptySliceLines(text);
    };
    assert.deepEqual(
      [await said("test", "plugins/voice/src/door.test.ts"), await said("code", "plugins/voice/src/door.ts")],
      [[noTestPathIn(library.name)], [noOtherPathIn(library.name)]],
    );
  });
});

test("15.56 · a code slice's brief with an answer list, of a factory plugin crossed only, asks whether the diff keeps only the contracts answered, not each of them; a crossed test slice's brief, with no answer list, still asks for each of their contracts", async () => {
  await withVoiceChange(false, async ({ kept, change }) => {
    const crossedLine = (brief: Brief) => briefText(brief).split("\n").find((line) => line.startsWith("Factory plugins (voice): voice is crossed only")) ?? "";
    for (const { named, answer } of [{ named: "no number", answer: [] }, { named: "1.1", answer: [kept] }]) {
      const brief = await change("code", addingTo("plugins/voice/src/a.ts", `export const a = "${named}";`));
      assert.deepEqual(brief.answer, answer);
      const line = crossedLine(brief);
      assert.match(line, /voice is crossed only/);
      assert.doesNotMatch(line, ASKS_EACH_OF);
      assert.match(line, ONLY_ANSWERED);
      assert.match(line, /\bkeeps?\b/i);
    }
    const tests = await change("test", addingTo("plugins/voice/src/a.test.ts", 'test("1.1 · a case", () => {});'));
    assert.equal(tests.answer, undefined);
    assert.match(crossedLine(tests), /\beach of their contracts\b/i);
  }, true);
});

async function voiceSlices(change: (slice: "code" | "test", diff: string) => Promise<Brief>, empty?: true): Promise<Brief[]> {
  const inTest = addingTo("plugins/voice/src/a.test.ts", 'test("a case", () => {});');
  const inSource = addingTo("plugins/voice/src/a.ts", "export const a = 1;");
  const briefs = [await change("code", empty ? inTest : inSource), await change("test", empty ? inSource : inTest)];
  assert.deepEqual(briefs.map((brief) => [brief.slice, brief.empty]), [["code", empty], ["test", empty]]);
  return briefs;
}

test("15.49 · an empty code slice's and an empty test slice's brief of a factory plugin crossed only ask in the factory paragraph for no verdict on each of its contracts, only on those the reviewer answers", async () => {
  await withVoiceChange(false, async ({ change }) => {
    const lines = (await voiceSlices(change, true)).map((brief) => briefText(brief).split("\n").find((line) => line.startsWith("Factory plugins (voice): voice is crossed only")) ?? "");
    assert.deepEqual(lines.filter((line) => ASKS_EACH_OF.test(line) || /\banswer them\b/i.test(line)), []);
    for (const line of lines) assert.match(line, ONLY_ANSWERED);
  }, true);
});

test("15.49 · an empty code slice's and an empty test slice's brief of a factory plugin crossed only head their contracts asking for no verdict for each, only on one the reviewer answers, and say once that the contracts need no answer", async () => {
  await withVoiceChange(false, async ({ change }) => {
    const briefs = await voiceSlices(change, true);
    const headings = briefs.map(contractsHeading);
    assert.deepEqual(headings.filter((heading) => ASKS_EACH.test(heading)), []);
    for (const heading of headings) assert.match(heading, ONLY_ANSWERED);
    assert.match(headings[0]!, /^Contracts \(2\): .*"met"/);
    assert.match(headings[1]!, /^Contracts \(2\): .*"touched"/);
    assert.deepEqual(briefs.map((brief) => briefText(brief).match(/contracts need no answer/g)?.length), [1, 1]);
  }, true);
});

test("15.49 · an empty code slice's and an empty test slice's brief of a factory plugin whose change was not read asks in the factory paragraph for no answer on each of its contracts, only on those the reviewer answers, still saying one answered met is refused, while a nonempty slice's still asks for each", async () => {
  await withVoiceChange(false, async ({ change }) => {
    const paragraph = (brief: Brief) => briefText(brief).split("\n").find((line) => line.startsWith("Factory plugins (voice): voice's change was not read: ")) ?? "";
    for (const brief of await voiceSlices(change)) {
      assert.equal(paragraph(brief), `Factory plugins (voice): voice's change was not read: ${brief.factory?.unread}. Answer each of their contracts not met, saying so: a return answering one met is refused.`);
    }
    const empties = await voiceSlices(change, true);
    for (const brief of empties) {
      assert.match(brief.factory?.unread ?? "", /no worktree/);
      assert.ok(paragraph(brief).includes(brief.factory!.unread!), paragraph(brief));
    }
    const lines = empties.map(paragraph);
    assert.deepEqual(lines.filter((line) => ASKS_EACH_OF.test(line) || /\banswer them\b/i.test(line)), []);
    for (const line of lines) {
      assert.match(line, ONLY_ANSWERED);
      assert.match(line, /\bmet is refused\b/i);
    }
  }, "unread");
});

async function numberedStories(library: Library, planned: Record<string, string[]>, imported: Record<string, string[]> = {}) {
  const names = new Map<string, string>();
  const stories: string[] = [];
  const capabilities: string[] = [];
  const mapped = (await library.mapStories("web-app", Object.entries(imported).map(([title, folders]) => ({ package: title.toLowerCase(), title, folders })))).added;
  for (const [title, contracts] of Object.entries(planned)) {
    const story = mapped.find(({ fields }) => fields.title === title) ?? await library.addStory({ title });
    const capability = await library.addCapability({ title: "3 · Part", story: story.id, ...(Object.hasOwn(imported, title) ? { covers: imported[title]! } : {}) });
    await library.editCapability(capability.id, { title: "Part" });
    for (const contract of contracts) names.set((await library.addContract({ capability: capability.id, title: contract })).id, `${title} ${contract}`);
    stories.push(story.id);
    capabilities.push(capability.id);
  }
  const arc = await library.createArc({ title: "Numbers", intent: "Count them", endState: "Counted", stories });
  const increment = await library.addIncrement({ arc: arc.id, title: "Numbers", objective: "Count them", body: "Red then green", capabilities });
  const idOf = (name: string) => [...names].find(([, each]) => each === name)![0];
  const required = (brief: Brief) => (brief.answer ?? []).map((id) => names.get(id)!).sort();
  return { increment: increment.id, idOf, required };
}

function fileDiff(file: string, ...lines: string[]): string {
  return [`diff --git a/${file} b/${file}`, ...lines].join("\n");
}

test("15.54 · a test slice requires a contract whose number stands on an added or removed line in its story's package, none whose number stands only on a hunk header, a file header or an unchanged line or inside a longer number, and its return answering just those is taken", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, idOf, required } = await numberedStories(library, { Library: [
      "3.1 · A read returns the record", "3.2 · A search ranks by title", "3.3 · A write keeps history", "3.4 · A retire hides the record", "3.5 · A link joins two records", "3.6 · A list is sorted", "3.7 · A count is exact",
    ] });
    const reviews = await openReviews(storytree);
    const testChange = qa.sliceChange(increment, "test");
    const file = "packages/library/src/step-3.6.test.ts";
    const brief = await reviews.brief(library, testChange, fileDiff(file,
      "index 1111111..2222222 100644",
      `--- a/${file}`,
      `+++ b/${file}`,
      '@@ -3,4 +3,4 @@ test("3.4 · A retire hides the record", () => {',
      ' test("3.5 · A link joins two records", () => {});',
      '-test("3.3 · A write keeps history", () => {});',
      '+test("3.2 · A search ranks by title", () => {});',
      "+const limit = [13.7, 3.70];",
    ));
    assert.deepEqual(required(brief), ["Library 3.2 · A search ranks by title", "Library 3.3 · A write keeps history"]);
    const touched = [idOf("Library 3.2 · A search ranks by title"), idOf("Library 3.3 · A write keeps history")];
    const returned = { ...sliceReturn(brief), contracts: sliceReturn(brief).contracts.filter(({ contract }) => touched.includes(contract)) };
    assert.equal((await reviews.take(library.name, testChange, returned)).review, `${testChange}#1`);
  });
});

test("15.54 · of stories sharing a number, only the one whose package holds the changed line is required: packages/ for a story, apps/desktop/ for the app story, the story's mapped folders for an imported one", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, required } = await numberedStories(library, {
      Library: ["3.1 · A read returns the record", "3.8 · A list is paged", "3.9 · A window opens"],
      Reviewing: ["3.1 · A panel opens", "3.9 · A panel closes"],
      "The app": ["3.9 · The app starts"],
      Web: ["3.4 · A form is sent", "3.5 · An image shows", "3.6 · A link is followed", "3.7 · A tab is chosen", "3.8 · The page loads", "A cookie is kept"],
      Shop: ["3.4 · A price is shown", "3.5 · A basket is emptied", "3.6 · A coupon is taken", "3.7 · An order is placed", "3.8 · The basket fills", "A sale is announced"],
    }, { Web: ["web", "assets"], Shop: ["shop"] });
    const reviews = await openReviews(storytree);
    const brief = await reviews.brief(library, qa.sliceChange(increment, "test"), [
      fileDiff("packages/library/src/a.test.ts", '+test("3.1 · A read returns the record", () => {});'),
      fileDiff("apps/desktop/src/main.test.ts", '+test("3.9 · The app starts", () => {});'),
      fileDiff("web/src/page.test.ts", '+test("3.8 · The page loads", () => {});', '+test("A cookie is kept", () => {});', '+test("A sale is announced", () => {});'),
      fileDiff("assets/logo.test.ts", '+test("3.5 · An image shows", () => {});'),
      fileDiff("web-admin/src/a.test.ts", '+test("3.6 · A link is followed", () => {});'),
      fileDiff("packages/reviewing/src/a.test.ts", '+test("3.7 · A tab is chosen", () => {});', '+test("web 3.4 · the panel sends the form", () => {});'),
    ].join("\n"));
    assert.deepEqual(required(brief), [
      "Library 3.1 · A read returns the record",
      "The app 3.9 · The app starts",
      "Web 3.4 · A form is sent",
      "Web 3.5 · An image shows",
      "Web 3.8 · The page loads",
      "Web A cookie is kept",
    ]);
  });
});

test("15.54 · where imported stories' mapped folders nest, a changed line requires the number of the story holding its file in the deepest folder alone, not the root story's same number", async () => {
  await withLibrary(async (library, storytree) => {
    const numbered = (story: string) => [1, 2, 3, 4].map((n) => `3.${n} · ${story} keeps guarantee ${n}`);
    const { increment, required } = await numberedStories(library, {
      Shop: [...numbered("Shop"), "3.5 · Shop alone holds this"],
      Basket: numbered("Basket"),
      Cart: numbered("Cart"),
    }, { Shop: ["."], Basket: ["packages/cart/basket"], Cart: ["packages/cart"] });
    const reviews = await openReviews(storytree);
    const brief = await reviews.brief(library, qa.sliceChange(increment, "test"), [
      fileDiff("packages/cart/basket/src/a.test.ts", '+test("3.1 · a basket", () => {});'),
      fileDiff("packages/cart/src/a.test.ts", '+test("3.2 · a cart", () => {});', '+test("3.5 · a cart", () => {});'),
      fileDiff("src/a.test.ts", '+test("3.3 · the shop", () => {});'),
      fileDiff("packages/cart-admin/src/a.test.ts", '+test("3.4 · the shop", () => {});'),
    ].join("\n"));
    assert.deepEqual(required(brief), [
      "Basket 3.1 · Basket keeps guarantee 1",
      "Cart 3.2 · Cart keeps guarantee 2",
      "Shop 3.3 · Shop keeps guarantee 3",
      "Shop 3.4 · Shop keeps guarantee 4",
    ]);
  });
});

test("15.54 · a factory plugin's story and a storytree story sharing a number: a line in plugins/<plugin>/ requires the plugin's contract alone, one in the story's package the storytree contract alone", async () => {
  await withVoiceChange(true, async ({ kept, other, change }) => {
    const inPlugin = await change("code", fileDiff("plugins/voice/src/a.ts", '+export const a = "1.1";'));
    assert.deepEqual(inPlugin.answer, [kept], `the plugin's line requires ${kept}, not the storytree contract ${other[0]}`);
    const inPackage = await change("code", fileDiff("packages/visitor-can-sign-up/src/a.ts", '+export const a = "1.1";'));
    assert.deepEqual(inPackage.answer, other, `the storytree line requires ${other[0]}, not the plugin contract ${kept}`);
  }, true);
});

test("15.54 · a `<package> N.M · …` title on a changed line requires that package's story's contract for each number after the name, in another package's file, and not that file's own story's same number", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, required } = await numberedStories(library, {
      Library: ["4.3 · A search finds the record", "5.15 · A record is read whole"],
      Reviewing: ["4.3 · A panel finds a story", "5.15 · A panel is closed"],
    });
    const reviews = await openReviews(storytree);
    const brief = await reviews.brief(library, qa.sliceChange(increment, "test"), fileDiff("packages/reviewing/src/a.test.ts", '+test("library 4.3 · 5.15 · the panel lists what a search returns", () => {});'));
    assert.deepEqual(required(brief), ["Library 4.3 · A search finds the record", "Library 5.15 · A record is read whole"]);
  });
});

test("15.54 · a contract with no number is required when the change rewords it, or a changed line in its story's package holds its id or whole title, and not by part of the title, an unchanged line, another package's line or an unrelated change", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, idOf, required } = await numberedStories(library, {
      Library: ["Records survive a restart", "Writes are serialised", "A search answers within a second", "Retired records stay out of lists", "A read is repeatable", "A backup restores whole"],
      Reviewing: ["The panel keeps its place"],
    });
    await library.advanceIncrement(increment, "active");
    await library.pendChange(increment, { record: idOf("Library A search answers within a second"), fields: { title: "A search answers within two seconds" } });
    const reviews = await openReviews(storytree);
    const brief = await reviews.brief(library, qa.sliceChange(increment, "test"), [
      fileDiff("packages/library/src/a.test.ts",
        ` const restored = "${idOf("Library A backup restores whole")}";`,
        `+const survives = "${idOf("Library Records survive a restart")}";`,
        '-test("Writes are serialised", () => {});',
        "+const partial = \"A read is\";",
      ),
      fileDiff("packages/reviewing/src/a.test.ts", '+test("Retired records stay out of lists", () => {});'),
    ].join("\n"));
    assert.deepEqual(required(brief), ["Library A search answers within a second", "Library Records survive a restart", "Library Writes are serialised"]);
  });
});

test("15.54 · 15.56 · a plugin contract whose description alone the factory's plan.json rewords is required by the test and the code slice, and neither requires a neighbour whose title stands only on an unchanged line of it", async () => {
  const flood = (description: string): VoiceCapability => ({ title: "1 · Connector", proposed: false, contracts: [{ title: "1.1 · A wrong secret is answered 404" }, { title: "1.2 · A flood is cut off", description }, { title: "1.3 · A slow caller is timed out" }] });
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [given.capability] });
      const half = given.onBranch(increment.id, {
        "plugins/voice/plan.json": JSON.stringify(voicePlan(flood("The eleventh call in a second is refused.")), null, 2),
        "plugins/voice/src/door/door.test.ts": 'test("the door opens", () => {});\n',
      });
      const change = worktreeChange(half);
      assert.match(change.diff, /^ .*"title": "1\.3 · A slow caller is timed out"/m, "a neighbour's title stands on an unchanged line of plan.json");
      const reviews = await openReviews(storytree);
      const answers: Record<string, readonly string[] | undefined> = {};
      for (const slice of BOTH_SLICES) {
        answers[slice] = (await reviews.brief(library, qa.sliceChange(increment.id, slice), change, undefined, factoryPlugins(given.factory, increment.id, [half]))).answer;
      }
      assert.deepEqual(answers, { code: [given.contracts[1]], test: [given.contracts[1]] });
    }, [flood("The tenth call in a second is refused.")], 2);
  });
});

test("15.54 · a plugin contract whose description alone is reworded in a factory worktree the plugin reader alone finds, neither the change read nor another half, is required by the test and the code slice", async () => {
  const flood = (description: string): VoiceCapability => ({ title: "1 · Connector", proposed: false, contracts: [{ title: "1.1 · A wrong secret is answered 404" }, { title: "1.2 · A flood is cut off", description }] });
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [given.capability] });
      const half = given.onBranch(increment.id, {
        "plugins/voice/plan.json": JSON.stringify(voicePlan(flood("The eleventh call in a second is refused.")), null, 2),
        "plugins/voice/src/door/door.test.ts": 'test("the door opens", () => {});\n',
      });
      const reviews = await openReviews(storytree);
      for (const slice of BOTH_SLICES) {
        const brief = await reviews.brief(library, qa.sliceChange(increment.id, slice), DIFF, undefined, factoryPlugins(given.factory, increment.id, [half]));
        assert.equal(brief.factory?.unread, undefined, brief.factory?.unread);
        assert.equal(brief.also, undefined, "the factory worktree is no other half");
        assert.ok(brief.factory?.diff, `the ${slice} slice reads the factory worktree's diff through the plugin reader`);
        assert.deepEqual(brief.answer, [given.contracts[1]], `the ${slice} slice requires the reworded contract alone`);
      }
    }, [flood("The tenth call in a second is refused.")], 2);
  });
});

function lineOf(text: string, id: string): string {
  return text.split("\n").find((line) => line.trimStart().startsWith(`${id}  `))!;
}

const MARK = "  (answer required)";

test("15.26 · 15.70 · in a brief past one read, a contract named only on a hunk header or unchanged line, or sharing another story's number, is one short line and unmarked, while the touched one stays whole and, in a slice's brief, marked", async () => {
  await withLibrary(async (library, storytree) => {
    const long = (seed: string) => Array.from({ length: 1400 }, (_, i) => `${seed}${i}`).join(" ");
    const { increment, idOf } = await numberedStories(library, {
      Library: ["3.1 · A read returns the record", "3.2 · A search ranks by title", "3.3 · A write keeps history"],
      Reviewing: ["3.1 · A panel opens"],
    });
    const described = async (story: string, title: string, seed: string) => {
      const id = idOf(`${story} ${title}`);
      await library.editContract(id, { description: long(seed) });
      return { id, title, description: long(seed) };
    };
    const touched = await described("Library", "3.1 · A read returns the record", "a");
    const others = [
      await described("Library", "3.2 · A search ranks by title", "b"),
      await described("Library", "3.3 · A write keeps history", "c"),
      await described("Reviewing", "3.1 · A panel opens", "d"),
    ];
    const reviews = await openReviews(storytree);
    const diff = fileDiff("packages/library/src/a.test.ts",
      '@@ -3,3 +3,3 @@ test("3.3 · A write keeps history", () => {',
      ' test("3.2 · A search ranks by title", () => {});',
      '+test("3.1 · A read returns the record", () => {});',
    );
    for (const [change, mark] of [[qa.sliceChange(increment, "test"), MARK], [increment, ""]] as const) {
      const text = briefText(await reviews.brief(library, change, diff)).replaceAll("\n⤷ ", "");
      assert.doesNotMatch(text, FITS_ONE_READ, `the brief of ${change} does not say it fits one read`);
      for (const other of others) {
        assert.ok(!text.includes(other.description), `${other.title} is not whole in ${change}`);
        assert.ok(lineOf(text, other.id).length <= 140 && !lineOf(text, other.id).includes("(answer required)"), `${other.title} is one unmarked short line in ${change}: ${lineOf(text, other.id).slice(0, 200)}`);
      }
      assert.ok(text.includes(touched.description), `the touched contract's description is whole in ${change}`);
      assert.equal(lineOf(text, touched.id), `    ${touched.id}  ${touched.title}${mark}`, `the touched contract of ${change} is whole`);
    }
  });
});

test("15.70 · a slice's brief requiring only some contracts ends each required contract's line with (answer required), marking exactly those quality take refuses a return without and none else, and its line saying only some need an answer names the mark; a whole brief, an empty slice and a brief requiring none mark none, and a brief requiring every contract marks none and says each listed one needs an answer, not that only some do", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, idOf } = await numberedStories(library, { Library: ["3.1 · A read returns the record", "3.2 · A search ranks by title", "3.3 · A write keeps history", "3.4 · A retire hides the record"] });
    const [read, search, write, retire] = ["3.1 · A read returns the record", "3.2 · A search ranks by title", "3.3 · A write keeps history", "3.4 · A retire hides the record"].map((title) => idOf(`Library ${title}`)) as [string, string, string, string];
    await library.editContract(read, { description: "A record is returned as it was written." });
    const reviews = await openReviews(storytree);
    const testChange = qa.sliceChange(increment, "test");
    const codeChange = qa.sliceChange(increment, "code");
    const diff = [
      fileDiff("packages/library/src/a.test.ts", '+test("3.1 · A read returns the record", () => {});'),
      fileDiff("packages/library/src/a.ts", '+export const ranked = "3.2";'),
    ].join("\n");
    const marksOn = (text: string) => [read, search, write, retire].filter((id) => lineOf(text, id).endsWith(MARK));
    const marked = (text: string) => text.split("\n").filter((line) => line.endsWith(MARK)).length;
    const some = (text: string) => text.split("\n").find((line) => line.includes("other contracts need no answer"))!;

    await library.advanceIncrement(increment, "active");
    await library.pendChange(increment, { record: write, fields: { title: "3.3 · A write keeps its history, dated" } });
    for (const [change, required] of [[testChange, [read, write]], [codeChange, [read, search, write]]] as const) {
      const brief = await reviews.brief(library, change, diff);
      const text = briefText(brief);
      assert.deepEqual(marksOn(text), required, `the lines marked in ${change}`);
      assert.equal(marked(text), required.length, `${change} marks no other line`);
      assert.ok(some(text).includes("(answer required)"), `${change}'s line saying only some need an answer names the mark: ${some(text)}`);
      await assert.rejects(reviews.take(library.name, change, { ...sliceReturn(brief), contracts: [] }), (error: Error) => {
        assert.deepEqual([read, search, write, retire].filter((id) => error.message.includes(`contract ${id} is in the brief and the return does not answer it`)), required, error.message);
        return true;
      });
    }
    assert.match(lineOf(briefText(await reviews.brief(library, testChange, diff)), write), /\(as this change rewords it, pending its merge\)  \(answer required\)$/);

    const whole = briefText(await reviews.brief(library, increment, diff));
    assert.equal(marked(whole), 0, "a whole brief marks none");
    const empty = await reviews.brief(library, testChange, fileDiff("packages/library/src/a.ts", '+export const ranked = "3.2";'));
    assert.equal(empty.empty, true);
    assert.equal(marked(briefText(empty)), 0, "an empty slice marks none");

    const again = await numberedStories(library, { Reviewing: ["3.1 · A panel opens"] });
    const none = briefText(await reviews.brief(library, qa.sliceChange(again.increment, "code"), fileDiff("packages/reviewing/src/b.ts", "+export const b = 1;")));
    assert.equal(marked(none), 0, "a brief requiring none marks none");
    assert.match(some(none), /\bnone\b/i);

    const touchingAll = [
      fileDiff("packages/library/src/a.test.ts", '+const covered = ["3.1", "3.2", "3.3", "3.4"];'),
      fileDiff("packages/library/src/a.ts", '+export const built = ["3.1", "3.2", "3.3", "3.4"];'),
    ].join("\n");
    for (const change of [testChange, codeChange]) {
      const brief = await reviews.brief(library, change, touchingAll);
      const text = briefText(brief);
      assert.deepEqual([...(brief.answer ?? [])].sort(), [read, search, write, retire].sort(), `${change} requires every contract`);
      assert.equal(marked(text), 0, `${change} requiring every contract marks none`);
      assert.doesNotMatch(text, /\bonly (some|those)\b/i, `${change} requiring every contract does not say only some need an answer`);
      assert.doesNotMatch(text, /contracts need no answer/i, `${change} requiring every contract does not say others need none`);
      assert.match(text, /\b(every|each|all)\b[^.:\n]*\bcontracts?\b[^.:\n]*\bneeds? an answer\b/i, `${change} says every contract listed needs an answer`);
    }
  });
});

const PANEL_TESTS = 'import { test } from "node:test";\ntest("1.1 · The panel opens on a story", () => {});\ntest("1.2 · The panel closes on escape", () => {});\ntest("1.2 · The panel closes on a click outside", () => {});\n';
const MENU_TESTS = 'import { test } from "node:test";\ntest("2.1 · The menu lists each action", () => {});\n';
const KEPT_TESTS = { "packages/reviewing/src/panel/open.test.ts": PANEL_TESTS, "packages/reviewing/src/menu/list.test.ts": MENU_TESTS };
const PANEL_FILE = "packages/reviewing/src/panel/open.test.ts";

function headOf(dir: string, revision = "HEAD"): string {
  return execFileSync("git", ["rev-parse", revision], { cwd: dir, encoding: "utf8" }).trim();
}

function keepRun(dir: string, at: string, rows: readonly { file: string; name: string; status: "passed" | "failed" | "skipped" }[]): void {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: dir, encoding: "utf8" }).trim();
  mkdirSync(join(common, "storytree", "test-runs"), { recursive: true });
  writeFileSync(join(common, "storytree", "test-runs", `${at}.jsonl`), rows.map((row) => `${JSON.stringify({ ...row, suites: [] })}\n`).join(""));
}

const byContract = <T extends { contract: string }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => a.contract.localeCompare(b.contract));

test("15.58 · the take of a code slice read from a checkout records, as test evidence and not as an answer, passing for a contract whose run tests passed, failing for one with a failing test beside a passing one, and nothing for a contract whose tests did not run", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, opens, closes } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" }, KEPT_TESTS);
    try {
      const head = headOf(dir);
      keepRun(dir, head, [
        { file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" },
        { file: PANEL_FILE, name: "1.2 · The panel closes on escape", status: "passed" },
        { file: PANEL_FILE, name: "1.2 · The panel closes on a click outside", status: "failed" },
      ]);
      const brief = await reviews.brief(library, codeChange, worktreeChange(dir));
      const { testEvidence } = await import("./review-evidence.js");
      const evidence = await testEvidence(library, brief, dir);
      assert.deepEqual(byContract(evidence), byContract([
        { contract: opens, state: "passing", passed: 1, failed: 0, skipped: 0, commit: head, folder: dir },
        { contract: closes, state: "failing", passed: 1, failed: 1, skipped: 0, commit: head, folder: dir },
      ]));

      const returned = sliceReturn(brief);
      await reviews.take(library.name, codeChange, returned, undefined, evidence);
      const pool = await storytree.ownDatabase(LEDGER_DATABASE);
      const { rows } = await pool.query<{ taken: ReviewReturn & { evidence?: unknown } }>("SELECT taken FROM quality_briefs WHERE project = $1 AND change = $2 AND iteration = $3", [library.name, codeChange, brief.iteration]);
      assert.deepEqual(rows[0]?.taken.evidence, evidence);
      assert.deepEqual(rows[0]?.taken.contracts.map(({ contract, met }) => ({ contract, met })), returned.contracts.map(({ contract, met }) => ({ contract, met })));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.58 · a code slice read from a checkout whose change has no test run kept at its reviewed commit is refused naming the folder, the commit and pnpm test, and so is one whose only kept run is of an earlier commit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" }, KEPT_TESTS);
    try {
      const head = headOf(dir);
      const brief = await reviews.brief(library, qa.sliceChange(increment, "code"), worktreeChange(dir));
      const { testEvidence } = await import("./review-evidence.js");
      const refused = (error: Error) => error.message.includes(dir) && error.message.includes(head.slice(0, 12)) && error.message.includes("pnpm test");
      await assert.rejects(testEvidence(library, brief, dir), refused);
      keepRun(dir, headOf(dir, "HEAD~1"), [{ file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" }]);
      await assert.rejects(testEvidence(library, brief, dir), refused);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.58 · a code slice whose diff was given without a checkout records no test evidence and is not refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const brief = await reviews.brief(library, qa.sliceChange(increment, "code"), DIFF);
    const { testEvidence } = await import("./review-evidence.js");
    assert.deepEqual(await testEvidence(library, brief, undefined), []);
  });
});

test("15.58 · the factory half of a code slice's change is refused with no test run kept at its reviewed commit, and a failing test of its plugin makes the plugin's contract failing there, the other contract getting no record", async () => {
  await withVoiceChange(false, async ({ library, kept, change }) => {
    const brief = await change("code");
    const folder = brief.factory?.folder ?? "";
    const head = brief.factory?.mark?.head ?? "";
    assert.ok(folder !== "" && head !== "", "the factory worktree was read at a commit");
    const { testEvidence } = await import("./review-evidence.js");
    await assert.rejects(testEvidence(library, brief, undefined), (error: Error) => error.message.includes(folder) && error.message.includes(head.slice(0, 12)) && error.message.includes("pnpm test"));
    keepRun(folder, head, [{ file: "plugins/voice/src/door.test.ts", name: "1.1 · A wrong secret is answered 404", status: "failed" }]);
    assert.deepEqual(await testEvidence(library, brief, undefined), [{ contract: kept, state: "failing", passed: 0, failed: 1, skipped: 0, commit: head, folder }]);
  });
});

test("15.65 · the take of a code slice whose own checkout's run kept at its reviewed commit is an empty one is taken, not refused, recording no test evidence for that checkout and another half's run tests as evidence", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, menus } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" }, KEPT_TESTS);
    const other = driveCheckout({ "packages/reviewing/src/menu/list.ts": "export const list = 2;\n" }, KEPT_TESTS);
    try {
      keepRun(dir, headOf(dir), []);
      keepRun(other, headOf(other), [{ file: "packages/reviewing/src/menu/list.test.ts", name: "2.1 · The menu lists each action", status: "passed" }]);
      const brief = await reviews.brief(library, codeChange, worktreeChange(dir), undefined, undefined, [worktreeChange(other)]);
      const { testEvidence } = await import("./review-evidence.js");
      const evidence = await testEvidence(library, brief, dir);
      assert.deepEqual(evidence, [{ contract: menus, state: "passing", passed: 1, failed: 0, skipped: 0, commit: headOf(other), folder: other }]);
      assert.equal((await reviews.take(library.name, codeChange, sliceReturn(brief), undefined, evidence)).review, `${codeChange}#1`);
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

async function takenRecords(storytree: Parameters<typeof openReviews>[0], project: string, change: string) {
  const pool = await storytree.ownDatabase(LEDGER_DATABASE);
  const { rows } = await pool.query<{ iteration: number; taken: (ReviewReturn & { evidence?: { contract: string }[] }) | null }>("SELECT iteration, taken FROM quality_briefs WHERE project = $1 AND change = $2 ORDER BY iteration", [project, change]);
  return rows;
}

function namesUnkeptRun(folder: string, head: string): (error: Error) => true {
  return (error) => {
    assert.ok(error.message.includes(folder), `the refusal names the folder ${folder}: ${error.message}`);
    assert.ok(error.message.includes(head.slice(0, 12)), `the refusal names the commit ${head.slice(0, 12)}: ${error.message}`);
    assert.ok(error.message.includes("pnpm test"), `the refusal names the command: ${error.message}`);
    return true;
  };
}

test("15.72 · quality_take refuses a code return read from a checkout with no test run kept at its reviewed commit, naming the folder, the commit and pnpm test and recording nothing, and takes the same return once a run is kept there", async (t) => {
  pinFactory(t);
  await withLibrary(async (library, storytree) => {
    const { increment } = await codeScopedStory(library);
    const check = await codeCheck(library);
    const tools = registeredTools();
    const call = { library, storytree, project: library.name };
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" }, KEPT_TESTS);
    try {
      const head = headOf(dir);
      const brief = (await tools.quality_brief!({ increment, worktree: dir, slice: "code" }, call)).data!.brief as Brief;
      const returned = sliceReturn(brief, { [check]: [{ file: "packages/reviewing/src/panel/open.ts", line: 1, found: "open is two" }] });
      const take = () => tools.quality_take!({ increment, worktree: dir, slice: "code", return: returned }, call);

      await assert.rejects(take(), namesUnkeptRun(dir, head));
      assert.deepEqual((await (await openLedger(storytree)).rows(library.name)).hits, []);
      assert.deepEqual(await takenRecords(storytree, library.name, codeChange), [{ iteration: 1, taken: null }]);

      keepRun(dir, head, [{ file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" }]);
      assert.match((await take()).text, new RegExp(`^Recorded review ${codeChange}#1: 1 hit\\.`));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.72 · quality_take records the change's kept run as test evidence in the taken code review, passing and failing by contract, and says how many contracts it found of each", async (t) => {
  pinFactory(t);
  await withLibrary(async (library, storytree) => {
    const { increment, opens, closes } = await codeScopedStory(library);
    const tools = registeredTools();
    const call = { library, storytree, project: library.name };
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" }, KEPT_TESTS);
    try {
      const head = headOf(dir);
      keepRun(dir, head, [
        { file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" },
        { file: PANEL_FILE, name: "1.2 · The panel closes on escape", status: "passed" },
        { file: PANEL_FILE, name: "1.2 · The panel closes on a click outside", status: "failed" },
      ]);
      const brief = (await tools.quality_brief!({ increment, worktree: dir, slice: "code" }, call)).data!.brief as Brief;
      const taken = await tools.quality_take!({ increment, worktree: dir, slice: "code", return: sliceReturn(brief) }, call);

      const [record] = await takenRecords(storytree, library.name, codeChange);
      assert.deepEqual(byContract(record?.taken?.evidence ?? []), byContract([
        { contract: opens, state: "passing", passed: 1, failed: 0, skipped: 0, commit: head, folder: dir },
        { contract: closes, state: "failing", passed: 1, failed: 1, skipped: 0, commit: head, folder: dir },
      ]), taken.text);
      assert.ok(taken.text.endsWith(`\nTest evidence from the change's own run: 1 contract passing, 1 failing (${closes}).`), taken.text);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.72 · quality_take refuses a code return given no `worktree` when the brief was read from one, asking for it and recording nothing", async (t) => {
  pinFactory(t);
  await withLibrary(async (library, storytree) => {
    const { increment } = await codeScopedStory(library);
    const tools = registeredTools();
    const call = { library, storytree, project: library.name };
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" }, KEPT_TESTS);
    try {
      keepRun(dir, headOf(dir), [{ file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" }]);
      const brief = (await tools.quality_brief!({ increment, worktree: dir, slice: "code" }, call)).data!.brief as Brief;
      const returned = sliceReturn(brief);

      await assert.rejects(tools.quality_take!({ increment, slice: "code", return: returned }, call), /\bworktree\b/);
      assert.deepEqual(await takenRecords(storytree, library.name, codeChange), [{ iteration: 1, taken: null }]);
      assert.match((await tools.quality_take!({ increment, worktree: dir, slice: "code", return: returned }, call)).text, new RegExp(`^Recorded review ${codeChange}#1: no hits\\.`));
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.72 · quality_take takes a code return on a diff given by hand with no `worktree` and records an empty list of test evidence, and still refuses it while a half read from a checkout beside that diff has no test run kept, then records that half's", async (t) => {
  pinFactory(t);
  await withLibrary(async (library, storytree) => {
    const { increment, menus } = await codeScopedStory(library);
    const tools = registeredTools();
    const call = { library, storytree, project: library.name };

    const given = (await tools.quality_brief!({ increment, diff: DIFF, slice: "code" }, call)).data!.brief as Brief;
    const alone = await tools.quality_take!({ increment, slice: "code", return: sliceReturn(given) }, call);
    assert.match(alone.text, new RegExp(`^Recorded review ${qa.sliceChange(increment, "code")}#1: no hits\\.`));
    assert.doesNotMatch(alone.text, /Test evidence/);
    assert.deepEqual((await takenRecords(storytree, library.name, qa.sliceChange(increment, "code")))[0]?.taken?.evidence, []);

    const { arc } = (await library.get(increment))!.fields as { arc: string };
    const beside = (await library.addIncrement({ arc, title: "Menu in two halves", objective: "Build the other half", body: "b", capabilities: [] })).id;
    const codeChange = qa.sliceChange(beside, "code");
    const half = driveCheckout({ "packages/reviewing/src/menu/list.ts": "export const list = 2;\n" }, KEPT_TESTS);
    try {
      const head = headOf(half);
      const brief = (await tools.quality_brief!({ increment: beside, diff: DIFF, also: [half], slice: "code" }, call)).data!.brief as Brief;
      const take = () => tools.quality_take!({ increment: beside, slice: "code", return: sliceReturn(brief) }, call);

      await assert.rejects(take(), namesUnkeptRun(half, head));
      assert.deepEqual(await takenRecords(storytree, library.name, codeChange), [{ iteration: 1, taken: null }]);

      keepRun(half, head, [{ file: "packages/reviewing/src/menu/list.test.ts", name: "2.1 · The menu lists each action", status: "passed" }]);
      const taken = await take();
      assert.deepEqual((await takenRecords(storytree, library.name, codeChange))[0]?.taken?.evidence, [{ contract: menus, state: "passing", passed: 1, failed: 0, skipped: 0, commit: head, folder: half }]);
      assert.ok(taken.text.endsWith("\nTest evidence from the change's own run: 1 contract passing, 0 failing."), taken.text);
    } finally {
      await removeTemp(half);
    }
  });
});

function openingOf(brief: Brief): string {
  const text = briefText(brief);
  const heading = text.indexOf(`Review ${brief.iteration} of `);
  assert.ok(heading >= 0, text);
  return text.slice(0, heading);
}

function namesUnkept(opening: string, folder: string, head: string): void {
  const said = `the brief opens with ${JSON.stringify(opening)}`;
  assert.ok(opening.includes(folder), `${said}, not naming ${folder}`);
  assert.ok(opening.includes(head.slice(0, 12)) && !opening.includes(head.slice(0, 13)), `${said}, not naming commit ${head.slice(0, 12)}`);
  assert.match(opening, /pnpm test/, said);
  assert.match(opening, /\btake\b[^\n]*\brefused\b/i, said);
  assert.match(opening, /\bhand\w*\b[^\n]*\bback\b/i, said);
}

test("15.64 · a code slice's brief read from a checkout opens, before its heading, by naming its own and another half's checkout with no test run kept at the reviewed commit, with the folder, the commit, pnpm test and that the take will be refused, still names one whose only run is of an earlier commit, says nothing once both have a run, and the test slice's brief and that of a hand-given diff alone say nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n", [PANEL_FILE]: PANEL_TESTS });
    const other = driveCheckout({ "packages/reviewing/src/menu/list.ts": "export const list = 2;\n" });
    try {
      const head = headOf(dir);
      const coded = () => reviews.brief(library, codeChange, worktreeChange(dir), undefined, undefined, [worktreeChange(other)]);
      const neither = openingOf(await coded());
      namesUnkept(neither, dir, head);
      namesUnkept(neither, other, headOf(other));
      assert.equal(openingOf(await reviews.brief(library, qa.sliceChange(increment, "test"), worktreeChange(dir))), "");
      assert.equal(openingOf(await reviews.brief(library, codeChange, DIFF)), "");

      keepRun(dir, headOf(dir, "HEAD~1"), [{ file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" }]);
      keepRun(other, headOf(other), [{ file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" }]);
      const earlier = openingOf(await coded());
      namesUnkept(earlier, dir, head);
      assert.ok(!earlier.includes(other), `the half with a run kept is not named: ${JSON.stringify(earlier)}`);

      keepRun(dir, head, [{ file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" }]);
      assert.equal(openingOf(await coded()), "");
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

test("15.64 · the factory half of a code slice's change with no test run kept at its reviewed commit is named at the brief's opening, beside a diff given by hand, beside its own checkout when that lacks one too and alone when its own checkout changes nothing, and nothing is said once each changed checkout has a run", async () => {
  await withVoiceChange(false, async ({ change }) => {
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" });
    const unchanged = driveCheckout({ "packages/reviewing/src/menu/list.ts": "export const list = 2;\n" });
    try {
      execFileSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: unchanged });
      const brief = await change("code", worktreeChange(dir));
      const folder = brief.factory?.folder ?? "";
      const head = brief.factory?.mark?.head ?? "";
      assert.ok(folder !== "" && head !== "", "the factory worktree was read at a commit");
      namesUnkept(openingOf(await change("code")), folder, head);
      const both = openingOf(brief);
      namesUnkept(both, folder, head);
      namesUnkept(both, dir, headOf(dir));

      const alone = openingOf(await change("code", worktreeChange(unchanged)));
      namesUnkept(alone, folder, head);
      assert.ok(!alone.includes(unchanged), `a checkout whose diff holds no file is not named: ${JSON.stringify(alone)}`);

      keepRun(folder, head, [{ file: "plugins/voice/src/door.test.ts", name: "1.1 · A wrong secret is answered 404", status: "passed" }]);
      const own = openingOf(await change("code", worktreeChange(dir)));
      namesUnkept(own, dir, headOf(dir));
      assert.ok(!own.includes(folder), `the factory half with a run kept is not named: ${JSON.stringify(own)}`);

      keepRun(dir, headOf(dir), [{ file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" }]);
      assert.equal(openingOf(await change("code", worktreeChange(dir))), "");
    } finally {
      await removeTemp(dir);
      await removeTemp(unchanged);
    }
  });
});

test("15.64 · a code slice's brief names no checkout whose run kept at its reviewed commit is an empty one, and still names one beside it with no run kept", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await codeScopedStory(library);
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" });
    const other = driveCheckout({ "packages/reviewing/src/menu/list.ts": "export const list = 2;\n" });
    try {
      const coded = () => reviews.brief(library, codeChange, worktreeChange(dir), undefined, undefined, [worktreeChange(other)]);
      keepRun(dir, headOf(dir), []);
      const one = openingOf(await coded());
      assert.ok(!one.includes(dir), `the checkout with an empty run kept is not named: ${JSON.stringify(one)}`);
      namesUnkept(one, other, headOf(other));

      keepRun(other, headOf(other), []);
      assert.equal(openingOf(await coded()), "");
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

test("15.36 · when a change is reviewed in slices, the increment's drives, take --drives and answer on main work on the code slice's latest review taken, which holds the drives", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    await codeCheck(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    await library.editStory(story, { guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const guardrail = `${story}#1`;
    const reviews = await openReviews(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const drive = async () => {
      const brief = await reviews.brief(library, codeChange, DIFF);
      await reviews.take(library.name, codeChange, sliceReturn(brief));
    };
    await drive();
    const tested = await reviews.brief(library, qa.sliceChange(increment, "test"), DIFF);
    await reviews.take(library.name, qa.sliceChange(increment, "test"), sliceReturn(tested));

    const briefed = await reviews.drives(library.name, increment);
    assert.deepEqual([briefed.review, briefed.drives.map(({ id }) => id)], [1, [guardrail]]);
    await reviews.drove(library.name, increment, { review: 1, drives: [{ guardrail, verdict: "failed", why: "the panel is blank", pictures: ["shot-1.png"], trace: "opened the panel" }] });
    assert.deepEqual(await reviews.failed(library.name, codeChange), [{ guardrail, why: "the panel is blank" }]);

    await reviews.answerOnMain(library.name, increment, { guardrail, pictures: ["main-1.png"], trace: "opened the panel on main" });
    await drive();
    assert.deepEqual((await reviews.drives(library.name, increment)).drives.map(({ id, main }) => ({ id, main })), [{ id: guardrail, main: { pictures: ["main-1.png"], trace: "opened the panel on main" } }]);
  });
});

test("15.29 · a review taken before ADR-1431 is still read as it was: a drive its reader read failed stands, and one its driver answered with pictures and trace that no reader read awaits its drive agent", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const guardrail = "story_legacy#1";
    const reviews = await openReviews(storytree);
    const drive = { id: guardrail, on: { id: "story_legacy", title: "Legacy" }, check: "Drive the real app", needs: [] };
    const legacy = async (iteration: number, reading: object | null) => (await storytree.ownDatabase(LEDGER_DATABASE)).query(
      "INSERT INTO quality_briefs (project, change, iteration, brief, taken, taken_at, reading) VALUES ($1, $2, $3, $4, $5, now(), $6)",
      [library.name, increment, iteration, JSON.stringify({ project: library.name, change: increment, iteration, guardrails: [drive] }), JSON.stringify({ review: iteration, checks: [], contracts: [], guardrails: [{ guardrail, pictures: ["a.png"], trace: "t" }] }), reading === null ? null : JSON.stringify(reading)],
    );
    await legacy(1, { review: `${increment}#1`, verdicts: [{ guardrail, verdict: "failed", why: "the panel is blank", opened: ["a.png"], evidence: { pictures: ["a.png"], trace: "t" } }] });
    assert.deepEqual(await reviews.failed(library.name, increment), [{ guardrail, why: "the panel is blank" }]);

    await legacy(2, null);
    assert.deepEqual(await reviews.failed(library.name, increment), []);
    assert.deepEqual(await reviews.inconclusive(library.name, increment), [{ guardrail, why: "awaits its drive agent" }]);
  });
});

function propertyRuns(dir: string, rows: readonly Record<string, unknown>[]): void {
  mkdirSync(join(dir, ".pgtest"), { recursive: true });
  writeFileSync(join(dir, ".pgtest/property-runs.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

test("15.37 · a brief read from a worktree, whole or the test slice, lists each property check in a test file the diff touches with its latest quick-tier run at a commit HEAD carries (file, test, contract, why, result, and a failure's seed and path) under `Property checks (n):`; a full-tier run, a run off HEAD's history and an untouched file's run are left out, and the code slice's brief holds none; a change touching no checked file lists none and has no such section", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
    try {
      writeFileSync(join(dir, ".git/info/exclude"), ".pgtest/\n");
      const run = { tier: "quick", seeds: 1, runs: 100, ms: 412 };
      propertyRuns(dir, [{ at: "2026-11-18T09:00:00.000Z", head: git("rev-parse", "HEAD"), file: "packages/library/src/other.test.ts", test: "2.1 · links round-trip", contract: "2.1", why: "any link", ...run, result: "fail", seed: 5, path: "1" }]);
      for (const change of [increment, qa.sliceChange(increment, "test")]) {
        const none = await reviews.brief(library, change, worktreeChange(dir));
        assert.equal((none as { properties?: unknown }).properties, undefined, "a change touching no checked file lists none");
        assert.doesNotMatch(briefText(none), /Property checks/);
      }

      const file = "packages/library/src/a.test.ts";
      writeFileSync(join(dir, file), 'import { test } from "node:test";\ntest("1.1 · any typed address round-trips", () => {});\n');
      git("add", ".");
      git("commit", "-qm", "a property check");
      const earlier = git("rev-parse", "HEAD");
      writeFileSync(join(dir, file), 'import { test } from "node:test";\ntest("1.1 · any typed address round-trips", () => {});\ntest("1.2 · a kept address reads back", () => {});\n');
      git("commit", "-qam", "a second property check");
      const head = git("rev-parse", "HEAD");
      const elsewhere = git("commit-tree", "HEAD^{tree}", "-m", "another branch");
      const roundTrip = { file, test: "1.1 · any typed address round-trips", contract: "1.1", why: "any address a visitor can type" };
      const kept = { file, test: "1.2 · a kept address reads back", contract: "1.2", why: "addresses of every length the form accepts" };
      propertyRuns(dir, [
        { at: "2026-11-18T10:00:00.000Z", head: earlier, ...roundTrip, ...run, result: "pass" },
        { at: "2026-11-18T11:00:00.000Z", head, ...roundTrip, ...run, result: "fail", seed: 1907429615, path: "3:1:0" },
        { at: "2026-11-18T12:00:00.000Z", head: elsewhere, ...roundTrip, ...run, result: "pass" },
        { at: "2026-11-18T13:00:00.000Z", head, ...roundTrip, ...run, tier: "full", runs: 10000, result: "pass" },
        { at: "2026-11-18T11:30:00.000Z", head, ...kept, ...run, ms: 9100, result: "over-budget" },
        { at: "2026-11-18T11:00:00.000Z", head, file, test: "1.3 · only fuzzed in the full tier", contract: "1.1", why: "long inputs", ...run, tier: "full", result: "pass" },
        { at: "2026-11-18T11:00:00.000Z", head: elsewhere, file, test: "1.4 · only run off this history", contract: "1.2", why: "unicode", ...run, result: "fail", seed: 7, path: "0" },
        { at: "2026-11-18T11:00:00.000Z", head, file: "packages/library/src/other.test.ts", test: "2.1 · an untouched file's check", contract: "2.1", why: "links", ...run, result: "pass" },
      ]);
      const expected = [
        { ...roundTrip, result: "fail", seed: 1907429615, path: "3:1:0" },
        { ...kept, result: "over-budget" },
      ];
      const listed = (brief: qa.Brief) => JSON.parse(JSON.stringify((brief as { properties?: unknown[] }).properties ?? null)) as Record<string, unknown>[] | null;
      const byTest = (rows: Record<string, unknown>[] | null) => rows === null ? null : [...rows].sort((a, b) => String(a["test"]).localeCompare(String(b["test"])));

      const whole = await reviews.brief(library, increment, worktreeChange(dir));
      const tested = await reviews.brief(library, qa.sliceChange(increment, "test"), worktreeChange(dir));
      const coded = await reviews.brief(library, qa.sliceChange(increment, "code"), worktreeChange(dir));
      assert.deepEqual(byTest(listed(whole)), expected);
      assert.deepEqual(byTest(listed(tested)), expected);
      assert.equal((coded as { properties?: unknown }).properties, undefined, "the code slice's brief holds no property checks");

      for (const text of [briefText(whole), briefText(tested)]) {
        assert.match(text, /^Property checks \(2\):/m);
        const line = (title: string) => text.split("\n").filter((one) => one.includes(title));
        const [failing] = line("1.1 · any typed address round-trips").filter((one) => one.includes("any address a visitor can type"));
        assert.ok(failing !== undefined, "the failing check's line names its test and why");
        for (const words of [file, "1.1", "fail", "1907429615", "3:1:0"]) assert.ok(failing.includes(words), `the failing check's line holds ${words}: ${failing}`);
        const [over] = line("1.2 · a kept address reads back").filter((one) => one.includes("addresses of every length the form accepts"));
        assert.ok(over !== undefined, "the over-budget check's line names its test and why");
        for (const words of [file, "1.2", "over-budget"]) assert.ok(over.includes(words), `the over-budget check's line holds ${words}: ${over}`);
        for (const left of ["1.3 · only fuzzed in the full tier", "1.4 · only run off this history", "2.1 · an untouched file's check"]) assert.ok(!text.includes(left), `the brief leaves out ${left}`);
      }
      assert.doesNotMatch(briefText(coded), /Property checks/);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.37 · a property check in a test file an outside checkout's diff touches is listed under that checkout's folder, from its own saved runs, in the whole brief and the test slice's, and not in the code slice's", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const dir = branchCheckout();
    const other = branchCheckout();
    try {
      writeFileSync(join(other, ".git/info/exclude"), ".pgtest/\n");
      mkdirSync(join(other, "plugins/voice/src"), { recursive: true });
      writeFileSync(join(other, "plugins/voice/src/door.test.ts"), 'import { test } from "node:test";\ntest("3.1 · any spoken door name opens it", () => {});\n');
      execFileSync("git", ["add", "--", "plugins/voice/src/door.test.ts"], { cwd: other });
      const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: other, encoding: "utf8" }).trim();
      const check = { file: "plugins/voice/src/door.test.ts", test: "3.1 · any spoken door name opens it", contract: "3.1", why: "every door name a user can say" };
      propertyRuns(other, [{ at: "2026-11-18T11:00:00.000Z", head, ...check, tier: "quick", seeds: 1, runs: 100, ms: 250, result: "pass" }]);
      const also = [worktreeChange(other)];

      for (const change of [increment, qa.sliceChange(increment, "test")]) {
        const brief = await reviews.brief(library, change, worktreeChange(dir), undefined, undefined, also);
        assert.deepEqual(JSON.parse(JSON.stringify(brief.properties ?? null)), [{ folder: other, ...check, result: "pass" }]);
        assert.match(briefText(brief), /^Property checks \(1\):/m);
        assert.ok(briefText(brief).split("\n").some((line) => line.includes(`${other}: plugins/voice/src/door.test.ts`) && line.includes(check.test)), "the check is listed under its checkout's folder");
      }
      const coded = await reviews.brief(library, qa.sliceChange(increment, "code"), worktreeChange(dir), undefined, undefined, also);
      assert.equal(coded.properties, undefined, "the code slice's brief holds no outside checkout's property checks");
      assert.doesNotMatch(briefText(coded), /Property checks/);
    } finally {
      await removeTemp(dir);
      await removeTemp(other);
    }
  });
});

const contractsSection = (text: string): string => {
  const start = text.indexOf("\nContracts (");
  assert.notEqual(start, -1, "the brief has a contracts section");
  const end = text.indexOf("\n\n", start + 1);
  return end === -1 ? text.slice(start) : text.slice(start, end);
};

test("15.39 · a brief of an increment whose capabilities list is empty says, under its contracts, that the list is empty and it holds no contract to answer, naming `storytree arc increment edit <increment> --capabilities`; the take of its return says it answered no contract and names the same command", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, checks } = await plan(library);
    const empty = (await library.addIncrement({ arc, title: "Unplaced", objective: "Do something", body: "Names no capability.", capabilities: [] })).id;
    const reviews = await openReviews(storytree);
    const brief = await reviews.brief(library, empty, DIFF);
    const command = `storytree arc increment edit ${empty} --capabilities`;

    assert.deepEqual(brief.contracts, []);
    const section = contractsSection(briefText(brief));
    assert.match(section, /^\nContracts \(0\)/);
    assert.ok(section.includes(command), `the contracts section names \`${command}\`:\n${section}`);
    assert.match(section, /empty/i);
    assert.match(section, /no contract/i);

    const text = takenText(await reviews.take(library.name, empty, clean(checks, [])));
    assert.ok(text.includes(command), `the take names \`${command}\`:\n${text}`);
    assert.match(text, /no contract/i);
  });
});

function placementCheckout(file: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-no-capability-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  git("init", "-q");
  mkdirSync(join(dir, "packages/visitor-can-sign-up/src"), { recursive: true });
  mkdirSync(join(dir, ".claude/agents"), { recursive: true });
  writeFileSync(join(dir, "packages/visitor-can-sign-up/src/capability.json"), JSON.stringify({ capability: "1 · Email form" }));
  writeFileSync(join(dir, "packages/visitor-can-sign-up/src/form.ts"), "export const form = 1;\n");
  writeFileSync(join(dir, ".claude/agents/code-reviewer.md"), "# Code reviewer\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(dir, file), contents);
  git("add", ".");
  git("commit", "-qm", "change");
  return dir;
}

test("15.39 · a no-hit return on a worktree diff placed wholly in no capability is clean and says its diff crosses no capability, as its brief says under its contracts, expecting the empty list; neither names the capabilities edit command", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, checks } = await plan(library);
    const empty = (await library.addIncrement({ arc, title: "Reviewer guidance", objective: "Review the guidance", body: "Changes no capability.", capabilities: [] })).id;
    const dir = placementCheckout(".claude/agents/code-reviewer.md", "# Code reviewer\n\nReview the change.\n");
    try {
      const reviews = await openReviews(storytree);
      const brief = briefText(await reviews.brief(library, empty, worktreeChange(dir)));
      const section = contractsSection(brief);
      assert.match(section, /no contract/i);
      assert.match(section, /diff crosses no capability/i);
      assert.match(section, /expected/i);
      assert.doesNotMatch(brief, /arc increment edit/);
      const taken = await reviews.take(library.name, empty, clean(checks, []));
      const text = takenText(taken);

      assert.deepEqual(taken.hits, []);
      assert.equal(taken.namesNoCapability, undefined);
      assert.match(text, /ready for the gate/);
      assert.match(text, /diff crosses no capability/i);
      assert.doesNotMatch(text, new RegExp(`arc increment edit ${empty} --capabilities`));
      assert.doesNotMatch(text, /not a clean review/i);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.39 · a no-hit return on a worktree diff into a declared capability keeps the empty-capabilities warning and its edit command, which its brief names too, not calling the empty list expected", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, checks } = await plan(library);
    const empty = (await library.addIncrement({ arc, title: "Email form", objective: "Change the form", body: "Names no capability.", capabilities: [] })).id;
    const dir = placementCheckout("packages/visitor-can-sign-up/src/form.ts", "export const form = 2;\n");
    try {
      const reviews = await openReviews(storytree);
      const section = contractsSection(briefText(await reviews.brief(library, empty, worktreeChange(dir))));
      const taken = await reviews.take(library.name, empty, clean(checks, []));
      const text = takenText(taken);
      const command = `storytree arc increment edit ${empty} --capabilities`;

      assert.ok(section.includes(`\`${command} <capability>,…\``), `the brief names the edit command:\n${section}`);
      assert.doesNotMatch(section, /expected/i);
      assert.deepEqual(taken.hits, []);
      assert.equal(taken.namesNoCapability, empty);
      assert.ok(text.includes(`The review answered no contract: ${empty} names no capability, so this is not a clean review. Fill its list with \`${command} <capability>,…\``), `the take keeps the existing warning:\n${text}`);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.39 · a no-hit return on a none-needed increment's worktree diff into a declared capability is clean, and its brief says under its contracts that there is none to answer, expected for the increment's none-needed reason; neither names the empty-capabilities warning or the capabilities edit command", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, checks } = await plan(library);
    const none = (await library.addIncrement({ arc, title: "Email form", objective: "Change the form", body: "Needs no capability.", capabilities: [], noneNeeded: "prose only, no capability is touched" })).id;
    const dir = placementCheckout("packages/visitor-can-sign-up/src/form.ts", "export const form = 2;\n");
    try {
      const reviews = await openReviews(storytree);
      const brief = briefText(await reviews.brief(library, none, worktreeChange(dir)));
      const section = contractsSection(brief);
      assert.match(section, /no contract/i);
      assert.match(section, /expected/i);
      assert.ok(section.includes("prose only, no capability is touched"), `the contracts section gives the none-needed reason:\n${section}`);
      assert.doesNotMatch(brief, /arc increment edit/);
      const taken = await reviews.take(library.name, none, clean(checks, []));
      const text = takenText(taken);

      assert.deepEqual(taken.hits, []);
      assert.equal(taken.namesNoCapability, undefined);
      assert.match(text, /ready for the gate/);
      assert.doesNotMatch(text, /not a clean review/i);
      assert.doesNotMatch(text, /arc increment edit \S+ --capabilities/);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.39 · a no-hit return on a rooted but empty worktree diff keeps the empty-capabilities warning and its edit command", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, capability, checks } = await plan(library);
    const empty = (await library.addIncrement({ arc, title: "Plan only", objective: "Change the plan", body: "Names no capability.", capabilities: [] })).id;
    await library.advanceIncrement(empty, "active");
    await library.pendChange(empty, { record: capability, fields: { description: "Refuses a bad email, saying why." } });
    const dir = placementCheckout(".claude/agents/code-reviewer.md", "# Code reviewer\n\nReview the change.\n");
    try {
      execFileSync("git", ["reset", "--hard", "origin/main"], { cwd: dir });
      const change = worktreeChange(dir);
      assert.equal(change.diff, "");
      const reviews = await openReviews(storytree);
      await reviews.brief(library, empty, change);
      const taken = await reviews.take(library.name, empty, clean(checks, []));
      const text = takenText(taken);
      const command = `storytree arc increment edit ${empty} --capabilities`;

      assert.deepEqual(taken.hits, []);
      assert.equal(taken.namesNoCapability, empty);
      assert.equal(taken.crossesNoCapability, undefined);
      assert.match(text, /not a clean review/);
      assert.ok(text.includes(command), `the take names \`${command}\`:\n${text}`);
      assert.doesNotMatch(text, /diff crosses no capability/i);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.39 · a brief of an increment naming a capability, and the take of its return, neither say its capabilities list is empty nor name `storytree arc increment edit … --capabilities`", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const brief = await reviews.brief(library, increment, DIFF);

    const text = briefText(brief);
    assert.doesNotMatch(text, /arc increment edit/);
    assert.doesNotMatch(contractsSection(text), /empty|no contract/i);

    const taken = takenText(await reviews.take(library.name, increment, clean(checks, contracts)));
    assert.doesNotMatch(taken, /arc increment edit/);
    assert.doesNotMatch(taken, /no contract/i);
  });
});

test("15.41 · a brief of an increment naming no capability whose links name capability 2 lists capability 2 with contract 2.1 under it, says nothing of an empty capabilities list, records no claim and leaves the increment naming no capability; a return answering 2.1 met is taken with no note that the review is not clean", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, checks } = await plan(library);
    const linked = (await library.list("capability")).find(({ fields }) => (fields as { title?: string }).title === "2 · Password reset")!.id;
    const reset = (await library.list("contract")).find(({ fields }) => (fields as { title?: string }).title === "2.1 · A reset link expires")!.id;
    const increment = (await library.addIncrement({ arc, title: "Rebuild the reset", objective: "Rebuild the password reset", body: "Links the capability it rebuilds.", capabilities: [], links: [linked] })).id;
    const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const log = await openActivityLog(testServerUrl());
    try {
      const { text, data } = await tools["quality_brief"]!({ increment, diff: DIFF }, { library, storytree, project: library.name, log });
      const brief = data!["brief"] as qa.Brief;

      assert.deepEqual(brief.capabilities?.map(({ id, title, story }) => ({ id, title, story: story.title })), [{ id: linked, title: "2 · Password reset", story: "Visitor can sign up" }]);
      assert.deepEqual(brief.contracts.map(({ id, title, capability }) => ({ id, title, capability })), [{ id: reset, title: "2.1 · A reset link expires", capability: linked }]);
      const section = contractsSection(text);
      assert.match(section, /^\nContracts \(1\): /);
      assert.ok(section.includes(`\n  Visitor can sign up › 2 · Password reset  (${linked})\n    ${reset}`), `the contracts section lists capability 2 with contract 2.1 under it:\n${section}`);
      assert.doesNotMatch(section, /capabilities list is empty|arc increment edit/);

      assert.deepEqual((await readClaims(log, library.name)).map((one) => one.capability ?? one.increment), [], "briefing claims nothing");
      assert.deepEqual(((await library.get(increment))!.fields as { capabilities?: string[] }).capabilities, [], "the increment still names no capability");

      const taken = await (await openReviews(storytree)).take(library.name, increment, clean(checks, [reset]));
      assert.equal(taken.namesNoCapability, undefined);
      assert.deepEqual(taken.unmet, []);
      const words = takenText(taken);
      assert.doesNotMatch(words, /names no capability|not a clean review|answered no contract|arc increment edit/);
    } finally {
      await log.close();
      await forgetProjectActivity(storytree, library.name);
    }
  });
});

const PLAN_CHECK_IDS = ["plan-architecture", "plan-capabilities", "plan-contracts", "plan-decisions", "plan-done", "plan-rules-waits", "plan-surface"];

test("14.7 · a library check naming the plan slice is held by the plan brief, which holds the seven fixed plan checks and no code, test or out-of-kind check, and by no whole, code or test brief", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, checks } = await plan(library);
    const code = await codeCheck(library);
    const planned = await planCheck(library);
    const reviews = await openReviews(storytree);

    const briefed = await reviews.brief(library, qa.sliceChange(increment, "plan"), "");
    assert.equal(briefed.slice, "plan");
    assert.deepEqual(briefed.checks.map(({ id }) => id).sort(), [...PLAN_CHECK_IDS, planned].sort());
    for (const other of [...checks, code, qa.OUT_OF_KIND]) assert.ok(!briefed.checks.some(({ id }) => id === other), `the plan brief holds no ${other}`);
    const text = briefText(briefed);
    for (const id of [...PLAN_CHECK_IDS, planned]) assert.ok(text.includes(id), `the plan brief's text lists ${id}`);

    for (const change of [increment, qa.sliceChange(increment, "code"), qa.sliceChange(increment, "test")]) {
      const brief = await reviews.brief(library, change, DIFF);
      const ids = brief.checks.map(({ id }) => id);
      assert.ok(!ids.includes(planned), `${change}'s brief holds the plan slice's check`);
      assert.ok(!ids.some((id) => PLAN_CHECK_IDS.includes(id)), `${change}'s brief holds a fixed plan check`);
    }
  });
});

test("15.59 · the plan brief is built from the increment's record: its title, objective, body, rules and left-out rules, the contracts it names or links with their text, its capabilities, its waits, its arc's end state and rules, and the accepted decisions its body or links cite, and no other", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, capability, contracts } = await plan(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    const extra = await library.addCapability({ title: "3 · Account kept", story });
    await library.addContract({ capability: extra.id, title: "3.1 · An account is kept", description: "Kept for a year." });
    const cited = await library.recordDecision({ status: "accepted", title: "Sign-up mail goes through the outbox", text: "D1. Mail is sent from the outbox only." });
    const linkedDecision = await library.recordDecision({ status: "accepted", title: "Emails are lower-cased", text: "D1. Lower-case every email." });
    await library.recordDecision({ status: "accepted", title: "Nobody cites this decision", text: "D1. Unrelated." });
    const number = ((await library.get(cited.id))!.fields as { number: number }).number;
    const rule = await library.writeKnowledge("principle", { title: "Slow growth: the minimum to green", description: "Build the least.", statement: "Build the least.", why: "Less to review.", howToApply: "Cut what no test needs." });
    await library.writeKnowledge("agent", { title: "builder", description: "The builder.", oneLine: "The builder.", role: "R.", outcome: "O.", context: [rule.id], tools: "T.", workflow: "W.", rules: [rule.id] });
    const reset = await library.addIncrement({ arc, title: "Password reset", objective: "Reset a password", body: "Send a reset link.", capabilities: [] });
    const arcRule = "Cold rebuild: read nothing of 0.2's code.";
    const incrementRule = "Mail goes through the outbox only.";
    await library.editArc(arc, { rules: arcRule } as never);
    const { id: increment } = await library.addIncrement({ arc, title: "Account kept", objective: "Keep an account", body: "x", capabilities: [extra.id], links: [capability, linkedDecision.id], waits: [{ on: reset.id, reason: "needs the reset mail first" }] });
    await library.editIncrement(increment, { body: `SECRET BREAKDOWN of how to build it, per ADR-${number} D1`, rules: incrementRule, leavesOut: [rule.id] } as never);

    const brief = await (await openReviews(storytree)).brief(library, qa.sliceChange(increment, "plan"), "");
    const text = briefText(brief);

    assert.deepEqual([brief.slice, brief.iteration, brief.change], ["plan", 1, qa.sliceChange(increment, "plan")]);
    for (const held of ["Account kept", "Keep an account", "SECRET BREAKDOWN of how to build it", "Launch sign-up", "Visitors sign up", arcRule, incrementRule, "Slow growth: the minimum to green", "1.1 · A bad email is refused", "No @, no account.", "1.2 · A good email is kept", "3.1 · An account is kept", "Kept for a year.", "needs the reset mail first", "Sign-up mail goes through the outbox", "Emails are lower-cased"]) {
      assert.ok(text.includes(held), `the plan brief holds "${held}":\n${text}`);
    }
    assert.ok(text.includes(extra.id) || text.includes("3 · Account kept"), "the plan brief names the capability the increment lists");
    assert.ok(text.includes(reset.id), "the plan brief names what the increment waits on");
    for (const left of ["2.1 · A reset link expires", "Nobody cites this decision"]) assert.ok(!text.includes(left), `the plan brief holds "${left}", which the plan names nowhere`);
    assert.deepEqual(brief.contracts.map(({ title, description }) => [title, description]).sort(), [
      ["1.1 · A bad email is refused", "No @, no account."], ["1.2 · A good email is kept", undefined], ["3.1 · An account is kept", "Kept for a year."],
    ]);
    assert.ok(contracts.every((id) => brief.contracts.some((one) => one.id === id)));
    assert.deepEqual([brief.rules?.arc, brief.rules?.increment, brief.rules?.leftOut?.map(({ id }) => id)], [arcRule, incrementRule, [rule.id]]);
  });
});

test("15.59 · the plan brief of an increment naming no capability says why, with its none-needed reason, and holds no contract to answer", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc } = await plan(library);
    const research = await library.addIncrement({ arc, title: "Study sign-up drop-off", objective: "Measure where visitors leave", body: "Read the funnel logs.", noneNeeded: "research only, no code is written" });

    const brief = await (await openReviews(storytree)).brief(library, qa.sliceChange(research.id, "plan"), "");

    assert.deepEqual(brief.contracts, []);
    assert.match(briefText(brief), /research only, no code is written/);
    assert.match(briefText(brief), /Read the funnel logs\./);
  });
});

test("15.59 · the plan brief reads no checkout and no diff, is given before any commit, and is refused for a closed increment, writing nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const done = await library.addIncrement({ arc, title: "Shipped", objective: "Ship it", body: "Shipped already.", noneNeeded: "nothing left to change" });
    await library.closeIncrement(done.id, { disposition: "landed", pr: "#9" });
    const before = await ledger.rows(library.name);

    await assert.rejects(reviews.brief(library, qa.sliceChange(done.id, "plan"), ""), /closed/);
    assert.equal(await reviews.awaiting(library.name, qa.sliceChange(done.id, "plan")), undefined);
    assert.deepEqual(await ledger.rows(library.name), before);

    const brief = await reviews.brief(library, qa.sliceChange(increment, "plan"), "");
    assert.equal(brief.iteration, 1);
    assert.equal((await reviews.awaiting(library.name, qa.sliceChange(increment, "plan")))?.iteration, 1);
  });
});

test("15.68 · the plan brief lists, beside the wait the increment holds, each increment it once waited on that has since landed, by id and title, and lists as landed no held wait, no wait dropped while its increment is open and no withdrawn increment", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment } = await plan(library);
    const waitedOn = async (title: string) => {
      const { id } = await library.addIncrement({ arc, title, objective: title, body: "A step before the form." });
      await library.addWait(increment, id, `needs ${title} first`);
      return { id, title };
    };
    const first = await waitedOn("Password reset");
    const second = await waitedOn("Mail outbox");
    const held = await waitedOn("Session cookie");
    const dropped = await waitedOn("Audit trail");
    const withdrawn = await waitedOn("Magic links");
    await library.closeIncrement(first.id, { disposition: "landed", pr: "#11" });
    await library.closeIncrement(second.id, { disposition: "landed", pr: "#12" });
    await library.removeWait(increment, dropped.id);
    await library.closeIncrement(withdrawn.id, { disposition: "withdrawn", note: "Not wanted." });
    await library.removeWait(increment, withdrawn.id);
    const late = await library.addIncrement({ arc, title: "Rate limit", objective: "Rate limit", body: "A step before the form." });
    await library.closeIncrement(late.id, { disposition: "landed", pr: "#13" });
    await library.addWait(increment, late.id, "needs Rate limit first");

    const brief = await (await openReviews(storytree)).brief(library, qa.sliceChange(increment, "plan"), "");
    const text = briefText(brief);

    const { waits, ...besideWaits } = brief.planned!.increment;
    assert.deepEqual(waits.map(({ on }) => on), [held.id, late.id]);
    const carried = JSON.stringify(besideWaits);
    const section = text.slice(text.indexOf("\nWaits"), text.indexOf("\nCapabilities ("));
    for (const { id, title } of [first, second]) {
      assert.ok(carried.includes(id) && carried.includes(title), `the brief carries ${id} ${title} apart from the waits held: ${carried}`);
      assert.ok(section.split("\n").some((line) => line.includes(id) && line.includes(title)), `the text lists ${id} ${title} beside the waits:\n${section}`);
    }
    assert.match(section, /\blanded\b/i);
    for (const { id } of [held, late, dropped, withdrawn]) assert.ok(!carried.includes(id), `the brief carries ${id} apart from the waits held: ${carried}`);
    for (const { id } of [dropped, withdrawn]) assert.ok(!text.includes(id), `the text lists ${id}, which did not land:\n${text}`);
    for (const line of text.split("\n").filter((one) => one.includes(held.id) || one.includes(late.id))) assert.doesNotMatch(line, /\blanded\b/i);
  });
});

test("15.68 · the plan brief's waits check says that a step that has landed needs no wait", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);

    const brief = await (await openReviews(storytree)).brief(library, qa.sliceChange(increment, "plan"), "");

    const { question } = brief.checks.find(({ id }) => id === "plan-rules-waits")!;
    assert.ok(question.split(/(?<=[.?])\s+/).some((sentence) => /\bno wait\b/i.test(sentence) && /\blanded\b/i.test(sentence)), question);
    assert.ok(briefText(brief).includes(question), briefText(brief));
  });
});

test("15.60 · a plan return leaving any plan check, the seven fixed ones or a library's, unanswered is refused naming it and recording nothing; one answering every check, with no contract answered, is taken", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const planned = await planCheck(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = qa.sliceChange(increment, "plan");
    const brief = await reviews.brief(library, change, "");
    const whole = planReturn(brief);
    const before = await ledger.rows(library.name);

    assert.deepEqual(brief.checks.map(({ id }) => id).sort(), [...PLAN_CHECK_IDS, planned].sort());
    for (const left of brief.checks.map(({ id }) => id)) {
      await assert.rejects(reviews.take(library.name, change, { ...whole, checks: whole.checks.filter(({ check }) => check !== left) }), (error: Error) => /refused/.test(error.message) && error.message.includes(`check ${left} `), `the return leaving ${left} out`);
    }
    assert.deepEqual(await ledger.rows(library.name), before);

    const taken = await reviews.take(library.name, change, whole);
    assert.equal(taken.review, `${change}#1`);
    assert.deepEqual(taken.hits, []);
  });
});

test("15.60 · the plan brief asks the architecture check: the function or job each plan adds or changes and where, its story node, package and capability, a plan too thin to judge that being itself a hit", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const brief = await (await openReviews(storytree)).brief(library, qa.sliceChange(increment, "plan"), "");

    const { question } = brief.checks.find(({ id }) => id === "plan-architecture")!;
    for (const part of [/function or job/, /story node/, /package/, /capability/, /too thin/]) assert.match(question, part);
    for (const id of PLAN_CHECK_IDS) assert.notEqual(brief.checks.find((check) => check.id === id)?.question.trim() ?? "", "", `${id} asks its question`);
  });
});

const TWIN_SOURCES = (first: string, second: string): Record<string, string> => ({
  "src/c.ts": `export function ${first}(p) {\n  run(alpha.beta.gamma.delta(zeta, eta.theta), iota);\n}\n`,
  "src/d.ts": `export function ${second}(p) {\n  run(alpha.beta.gamma.delta(zeta, eta.theta), kappa);\n}\n`,
  "src/fills.ts": Array.from({ length: 12 }, (_, index) => `export function fill${index}(p) {\n  sink${index}(p.one${index}, p.two${index}, "x${index}");\n}\n`).join("\n"),
});

const QUIET_SOURCES: Record<string, string> = { "src/only.ts": "export function lonely(p) {\n  return p.value + 1;\n}\n" };

function twinCheckout(nodes: Record<string, { story?: string; under?: string; files: Record<string, string> }>): string {
  const folder = mkdtempSync(join(tmpdir(), "plan-twins-"));
  for (const [node, { story, under = "packages", files }] of Object.entries(nodes)) {
    mkdirSync(join(folder, under, node, "src"), { recursive: true });
    writeFileSync(join(folder, under, node, "package.json"), JSON.stringify({ name: `@storytree/${node}`, ...(story === undefined ? {} : { story }) }));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, under, node, name), text);
  }
  return folder;
}

interface PlacedTwin { a: { file: string; name: string }; b: { file: string; name: string }; pass: string; step?: { shared: readonly string[]; stepA: { code: string } } }

const twinsOf = (brief: Brief): { node: string; pairs: PlacedTwin[] }[] => (brief.planned as unknown as { twins?: { node: string; pairs: PlacedTwin[] }[] }).twins ?? [];

const placedTwin = (fn: { file: string; name: string }): string => `${fn.file.replaceAll("\\", "/")} ${fn.name}`;

test("15.62 · the plan brief lists the twin pairs of each node the plan touches, through a listed capability's story and through a packages/<node>/ path the body names, each with its pass and shared step", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    const folder = twinCheckout({
      shop: { story, files: TWIN_SOURCES("twinA", "twinB") },
      alley: { story: "story_000000000000", files: TWIN_SOURCES("twinC", "twinD") },
      untouched: { story: "story_111111111111", files: TWIN_SOURCES("twinE", "twinF") },
    });
    try {
      await library.editIncrement(increment, { body: "Reuse what packages/alley/src/c.ts already does." } as never);
      const brief = await (await openReviews(storytree)).brief(library, qa.sliceChange(increment, "plan"), folder);

      const twins = twinsOf(brief);
      assert.deepEqual(twins.map(({ node }) => node).sort(), ["alley", "shop"]);
      const summary = Object.fromEntries(twins.map(({ node, pairs }) => [node, pairs.map(({ a, b, pass }) => [placedTwin(a), placedTwin(b), pass])]));
      assert.deepEqual(summary, {
        shop: [["src/c.ts twinA", "src/d.ts twinB", "steps"]],
        alley: [["src/c.ts twinC", "src/d.ts twinD", "steps"]],
      });
      for (const { pairs } of twins) {
        const step = pairs[0]!.step;
        assert.ok(step !== undefined && step.shared.includes("alpha"), "a steps pair carries its shared step");
        assert.ok(step.stepA.code.includes("alpha.beta.gamma.delta"));
      }
    } finally {
      await removeTemp(folder);
    }
  });
});

test("15.62 · the plan brief's twin lists describe nothing: no description is recorded, no text is embedded and no describer is run", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    const folder = twinCheckout({ shop: { story, files: TWIN_SOURCES("twinA", "twinB") } });
    const calls: string[] = [];
    const watched = new Proxy(library, {
      get(target, name) {
        const value = Reflect.get(target, name, target) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          calls.push(String(name));
          return (value as (...rest: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const previous = process.env.STORYTREE_DESCRIBER_COMMAND;
    process.env.STORYTREE_DESCRIBER_COMMAND = join(folder, "no-such-describer");
    try {
      const brief = await (await openReviews(storytree)).brief(watched, qa.sliceChange(increment, "plan"), folder);

      assert.equal(twinsOf(brief).length, 1, "the node's twins are listed");
      assert.ok(calls.includes("functionDescriptions"), "the shared table is read");
      for (const written of ["recordFunctionDescriptions", "embedTexts"]) assert.ok(!calls.includes(written), `${written} was called`);
    } finally {
      if (previous === undefined) delete process.env.STORYTREE_DESCRIBER_COMMAND;
      else process.env.STORYTREE_DESCRIBER_COMMAND = previous;
      await removeTemp(folder);
    }
  });
});

test("15.62 · a node the plan touches that has no twin pairs is still listed, with no pairs, and the plan brief's text says it has none", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    const folder = twinCheckout({ quiet: { story, files: QUIET_SOURCES } });
    try {
      const brief = await (await openReviews(storytree)).brief(library, qa.sliceChange(increment, "plan"), folder);

      assert.deepEqual(twinsOf(brief).map(({ node, pairs }) => ({ node, pairs })), [{ node: "quiet", pairs: [] }]);
      const line = briefText(brief).split("\n").find((one) => one.includes("quiet"));
      assert.ok(line !== undefined && /\bnone\b/i.test(line), briefText(brief));
    } finally {
      await removeTemp(folder);
    }
  });
});

test("15.62 · the plan brief's text prints each pair of a touched node: the pass that found it, both places and the shared step, under the node's name", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    const folder = twinCheckout({ shop: { story, files: TWIN_SOURCES("twinA", "twinB") } });
    try {
      const text = briefText(await (await openReviews(storytree)).brief(library, qa.sliceChange(increment, "plan"), folder));

      const lines = text.split("\n");
      const at = lines.findIndex((line) => line.includes("shop") && /twin/i.test(line));
      assert.ok(at >= 0, `a line names the node and its twins:\n${text}`);
      const printed = lines.slice(at, at + 12).join("\n");
      for (const part of ["steps", "src/c.ts", "twinA", "src/d.ts", "twinB", "alpha"]) assert.ok(printed.includes(part), `the node's twins print "${part}":\n${printed}`);
    } finally {
      await removeTemp(folder);
    }
  });
});

test("15.62 · the plan brief's architecture check also asks whether the plan rebuilds a job a listed pair or the node already does", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const brief = await (await openReviews(storytree)).brief(library, qa.sliceChange(increment, "plan"), "");

    const { question } = brief.checks.find(({ id }) => id === "plan-architecture")!;
    assert.match(question, /rebuild/i);
    assert.match(question, /listed pair/);
    assert.match(question, /node already/);
  });
});

test("15.61 · a taken plan hit names the part of the plan, not a file and line, and goes to the planner: recorded in the plan slice and the plan package, standing with its slice and agent until answered", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = qa.sliceChange(increment, "plan");
    const brief = await reviews.brief(library, change, "");

    const taken = await reviews.take(library.name, change, planReturn(brief, {
      "plan-done": [{ part: "done", found: "Done names no check an agent can run" }],
      "plan-rules-waits": [{ part: "waits", found: "it waits on nothing though it needs the reset mail", to: "planner" }],
    }));

    assert.deepEqual(taken.hits.map(({ check, package: pkg, file, line, slice, agent, found }) => ({ check, package: pkg, file, line, slice, agent, found })).sort((a, b) => a.check.localeCompare(b.check)), [
      { check: "plan-done", package: "plan", file: "done", line: 1, slice: "plan", agent: "planner", found: "Done names no check an agent can run" },
      { check: "plan-rules-waits", package: "plan", file: "waits", line: 1, slice: "plan", agent: "planner", found: "it waits on nothing though it needs the reset mail" },
    ]);
    const { standing, unmet, failed, inconclusive, onMain } = await standingOf(reviews, library, increment);
    const text = standingText(standing, unmet, failed, inconclusive, onMain);
    for (const { id } of taken.hits) {
      const line = text.split("\n").find((one) => one.includes(`hit ${id} `));
      assert.ok(line !== undefined && /\bplan slice\b/.test(line) && /\bplanner\b/.test(line), text);
    }

    for (const { id } of taken.hits) await ledger.answer(library.name, id, { answer: "fixed" });
    const after = await standingOf(reviews, library, increment);
    assert.match(standingText(after.standing, after.unmet, after.failed, after.inconclusive, after.onMain), /ready for the gate/);
  });
});

test("15.61 · a plan hit naming a file or a line, the builder or the test writer, no part or a part outside the plan's is refused, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = qa.sliceChange(increment, "plan");
    const brief = await reviews.brief(library, change, "");
    const before = await ledger.rows(library.name);
    const found = "Done names no check an agent can run";
    const refused: Record<string, Record<string, unknown>> = {
      "a file and a line": { part: "done", found, file: "packages/library/src/a.ts", line: 3 },
      "a file alone": { part: "done", found, file: "packages/library/src/a.ts" },
      "a line alone": { part: "done", found, line: 3 },
      "the builder": { part: "done", found, to: "builder" },
      "the test writer": { part: "done", found, to: "test-writer" },
      "no part": { found },
      "a part the plan has no such": { part: "diff", found },
    };

    for (const [what, hit] of Object.entries(refused)) {
      await assert.rejects(reviews.take(library.name, change, planReturn(brief, { "plan-done": [hit as never] })), /refused and nothing is recorded/, what);
    }
    assert.deepEqual(await ledger.rows(library.name), before);

    for (const part of ["body", "contracts", "capabilities", "rules", "waits", "done"]) {
      const fresh = await reviews.brief(library, change, "");
      const accepted = await reviews.take(library.name, change, planReturn(fresh, { "plan-done": [{ part, found: `the ${part} is thin` }] }));
      assert.deepEqual(accepted.hits.map(({ file }) => file), [part]);
      await ledger.answer(library.name, accepted.hits[0]!.id, { answer: "fixed" });
    }
  });
});

test("15.61 · from the second plan review on, the brief holds the plan as it now reads and the planner's answers to the earlier plan hits", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = qa.sliceChange(increment, "plan");
    const first = await reviews.brief(library, change, "");
    const { hits } = await reviews.take(library.name, change, planReturn(first, {
      "plan-done": [{ part: "done", found: "Done names no check an agent can run" }],
      "plan-contracts": [{ part: "contracts", found: "no contract is named" }],
    }));
    const [fixed, rejected] = [hits.find(({ check }) => check === "plan-done")!, hits.find(({ check }) => check === "plan-contracts")!];
    await ledger.answer(library.name, fixed.id, { answer: "fixed" });
    await ledger.answer(library.name, rejected.id, { answer: "rejected", reason: "the contracts are named in the links" });
    await library.editIncrement(increment, { body: "REWRITTEN BREAKDOWN naming 1.1 and 1.2, Done: the 1.1 test passes" } as never);

    const second = await reviews.brief(library, change, "");

    assert.equal(second.iteration, 2);
    assert.deepEqual(second.earlier.map(({ id, answer, reason }) => ({ id, answer, reason })).sort((a, b) => a.id - b.id), [
      { id: fixed.id, answer: "fixed", reason: undefined }, { id: rejected.id, answer: "rejected", reason: "the contracts are named in the links" },
    ].sort((a, b) => a.id - b.id));
    const text = briefText(second);
    assert.ok(text.includes("REWRITTEN BREAKDOWN naming 1.1 and 1.2"), text);
    assert.ok(!text.includes("SECRET BREAKDOWN"), text);
    assert.ok(text.includes("Done names no check an agent can run") && text.includes("no contract is named"), text);
    assert.ok(text.includes("the contracts are named in the links"), text);
  });
});

test("15.60 · a plan return answering any contract is refused, naming each and saying a plan return answers none, recording nothing; one with no contracts at all is taken", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = qa.sliceChange(increment, "plan");
    const brief = await reviews.brief(library, change, "");
    const whole = planReturn(brief);
    const before = await ledger.rows(library.name);

    await assert.rejects(reviews.take(library.name, change, { ...whole, contracts: contracts.map((contract) => ({ contract, met: true })) }), (error: Error) =>
      /a plan return answers no contract/.test(error.message) && contracts.every((id) => error.message.includes(id)));
    await assert.rejects(reviews.take(library.name, change, { ...whole, contracts: [{ contract: contracts[0]!, met: true }] }), /a plan return answers no contract/);
    assert.deepEqual(await ledger.rows(library.name), before);

    const { contracts: _left, ...bare } = whole;
    assert.equal((await reviews.take(library.name, change, bare as never)).review, `${change}#1`);
  });
});

test("15.61 · a second plan brief tells its reviewer to judge each rejection against the plan and the contracts, never a diff, and shows the planner's answers", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = qa.sliceChange(increment, "plan");
    const first = await reviews.brief(library, change, "");
    const { hits } = await reviews.take(library.name, change, planReturn(first, { "plan-done": [{ part: "done", found: "Done names no check an agent can run" }] }));
    await ledger.answer(library.name, hits[0]!.id, { answer: "rejected", reason: "Done names the 1.1 test" });

    const text = briefText(await reviews.brief(library, change, ""));
    const earlier = text.slice(text.indexOf("Earlier hits"));

    assert.match(earlier, /^Earlier hits \(1\), with the planner's answer:/);
    assert.ok(earlier.includes(`Judge each of these rejections, accepting its reason or not: hit ${hits[0]!.id}.`), earlier);
    assert.match(earlier, /a reason is a claim to check against the plan and the contracts/);
    assert.match(earlier, /what in the plan or the contracts makes the reason hold/);
    assert.doesNotMatch(earlier.slice(earlier.indexOf("Judge each of these rejections")), /\bdiff\b/);
  });
});

interface VoiceFactory {
  factory: string;
  story: string;
  capability: string;
  contracts: string[];
  arc: string;
  onBranch(increment: string, files?: Record<string, string>): string;
  moveMain(files: Record<string, string>): void;
}

interface VoiceCapability {
  title: string;
  proposed: boolean;
  description?: string;
  contracts: { title: string; description?: string }[];
}

const CONNECTOR: VoiceCapability = { title: "1 · Connector", proposed: false, contracts: [{ title: "1.1 · A wrong secret is answered 404" }, { title: "1.2 · A flood is cut off" }] };

function voicePlan(...capabilities: VoiceCapability[]) {
  return { story: { title: "Talk by voice" }, capabilities };
}

async function voiceFactory(library: Library, run: (given: VoiceFactory) => Promise<void>, capabilities: VoiceCapability[] = [CONNECTOR], indent?: number): Promise<void> {
  const factory = mkdtempSync(join(tmpdir(), "qa-factory-"));
  const worktrees = mkdtempSync(join(tmpdir(), "qa-factory-wt-"));
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    const plan = voicePlan(...capabilities);
    const put = (folder: string, files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(join(folder, file, ".."), { recursive: true });
        writeFileSync(join(folder, file), text);
      }
    };
    mkdirSync(join(factory, "plugins/voice/src/door"), { recursive: true });
    writeFileSync(join(factory, "plugins/voice/package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
    writeFileSync(join(factory, "plugins/voice/plan.json"), JSON.stringify(plan, null, indent));
    writeFileSync(join(factory, "plugins/voice/src/door/capability.json"), JSON.stringify({ capability: "1 · Connector" }));
    writeFileSync(join(factory, "plugins/voice/src/door/door.ts"), "export const timeout = 10;\n");
    git(factory, "init", "-q", "-b", "main");
    git(factory, "add", ".");
    git(factory, "commit", "-qm", "first");
    git(factory, "update-ref", "refs/remotes/origin/main", "HEAD");
    const imported = await library.importPluginPlan("voice", plan);
    const capability = (await library.list("capability")).find(({ fields }) => fields.story === imported.story && fields.title === capabilities[0]!.title)!;
    const contracts = (await library.list("contract")).filter(({ fields }) => fields.capability === capability.id).sort((a, b) => a.fields.title.localeCompare(b.fields.title)).map(({ id }) => id);
    const arc = await library.createArc({ title: "Voice grows", intent: "Voice does more", endState: "Voice does more", stories: [imported.story] });
    await run({
      factory, story: imported.story, capability: capability.id, contracts, arc: arc.id,
      onBranch: (increment, files = {}) => {
        const worktree = join(worktrees, "wt");
        git(factory, "worktree", "add", "-q", "-b", `claude/increment-${increment.slice("increment_".length)}-a1b2c3`, worktree, "main");
        put(worktree, { "plugins/voice/src/door/door.ts": "export const timeout = 30;\n", ...files });
        git(worktree, "add", ".");
        git(worktree, "commit", "-qm", "the change");
        return worktree;
      },
      moveMain: (files) => {
        put(factory, files);
        git(factory, "add", ".");
        git(factory, "commit", "-qm", "main moves on");
        git(factory, "update-ref", "refs/remotes/origin/main", "HEAD");
      },
    });
  } finally {
    await removeTemp(factory);
    await removeTemp(worktrees);
  }
}

async function noneNeededBrief(library: Library, reviews: Awaited<ReturnType<typeof openReviews>>, given: VoiceFactory, increment: string, own: string | ReturnType<typeof worktreeChange> = DIFF) {
  const half = given.onBranch(increment);
  return { half, brief: await reviews.brief(library, increment, own, undefined, factoryPlugins(given.factory, increment, [half]), [worktreeChange(half)]) };
}

test("15.63 · a none-needed increment whose factory worktree edits a file of a plugin story's capability is briefed with that capability listed, its contracts, and the factory worktree read", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", noneNeeded: "factory-only prose change" });
      assert.deepEqual((increment.fields as { capabilities?: string[] }).capabilities ?? [], []);
      const { brief } = await noneNeededBrief(library, await openReviews(storytree), given, increment.id);

      assert.deepEqual(brief.capabilities, [{ id: given.capability, title: "1 · Connector", story: { id: given.story, title: "Talk by voice" } }]);
      assert.deepEqual(brief.contracts.map(({ id, title }) => ({ id, title })), [
        { id: given.contracts[0], title: "1.1 · A wrong secret is answered 404" },
        { id: given.contracts[1], title: "1.2 · A flood is cut off" },
      ]);
      assert.equal(brief.factory?.unread, undefined, brief.factory?.unread);
      assert.equal(brief.factory?.crossed, undefined, brief.factory?.crossed);
      assert.match(briefText(brief), /\+export const timeout = 30;/);
      assert.ok(brief.packages.includes("voice"), brief.packages.join(", "));
    });
  });
});

test("15.63 · a none-needed increment whose change is read from the factory worktree itself, with no other half, is briefed with the plugin capability it crosses and its contracts", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", noneNeeded: "factory-only prose change" });
      const half = given.onBranch(increment.id);
      const brief = await (await openReviews(storytree)).brief(library, increment.id, worktreeChange(half), undefined, factoryPlugins(given.factory, increment.id, [half]));

      assert.deepEqual(brief.capabilities, [{ id: given.capability, title: "1 · Connector", story: { id: given.story, title: "Talk by voice" } }]);
      assert.deepEqual(brief.contracts.map(({ id, title }) => ({ id, title })), [
        { id: given.contracts[0], title: "1.1 · A wrong secret is answered 404" },
        { id: given.contracts[1], title: "1.2 · A flood is cut off" },
      ]);
      assert.match(briefText(brief), /\+export const timeout = 30;/);
    });
  });
});

test("15.63 · a none-needed increment whose change crosses only a capability of a story with no plugin is briefed with no capability and no contract added", async () => {
  await withLibrary(async (library, storytree) => {
    const { story, panel } = await driveStory(library);
    await library.addContract({ capability: panel.id, title: "1.1 · The panel opens on a story" });
    const plain = await library.createArc({ title: "Reviewing grows", intent: "Show more", endState: "It shows more", stories: [story.id] });
    const increment = (await library.addIncrement({ arc: plain.id, title: "Panel", objective: "Build the panel", body: "Build it", noneNeeded: "prose only" })).id;
    const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" });
    try {
      const brief = await (await openReviews(storytree)).brief(library, increment, worktreeChange(dir));
      assert.deepEqual(filesOf(brief.diff), ["packages/reviewing/src/panel/open.ts"]);
      assert.deepEqual(brief.capabilities ?? [], []);
      assert.deepEqual(brief.contracts, []);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("15.63 · an increment that names a capability is briefed from it alone: the plugin capability its factory worktree edits is not added", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const reviewing = await library.addStory({ title: "Reviewing" });
      const panel = await library.addCapability({ title: "1 · Panel", story: reviewing.id });
      const opens = await library.addContract({ capability: panel.id, title: "1.1 · The panel opens on a story" });
      const named = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel.id] });
      const { brief } = await noneNeededBrief(library, await openReviews(storytree), given, named.id);

      assert.deepEqual(brief.capabilities?.map(({ id }) => id), [panel.id]);
      assert.ok(!brief.contracts.some(({ id }) => given.contracts.includes(id)), "no contract of the plugin's capability is listed");
      assert.deepEqual(brief.contracts.map(({ id }) => id), [opens.id], "only the named capability's contracts are listed");
      assert.ok(brief.packages.includes("voice"), "the factory worktree is still read as the change's other half");
    });
  });
});

test("15.63 · a none-needed increment whose change crosses a plugin capability and a capability of a story with no plugin is briefed with the plugin's capability alone", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel } = await driveStory(library);
      await library.addContract({ capability: panel.id, title: "1.1 · The panel opens on a story" });
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", noneNeeded: "factory-only prose change" });
      const dir = driveCheckout({ "packages/reviewing/src/panel/open.ts": "export const open = 2;\n" });
      try {
        const { brief } = await noneNeededBrief(library, await openReviews(storytree), given, increment.id, worktreeChange(dir));
        assert.deepEqual(filesOf(brief.diff), ["packages/reviewing/src/panel/open.ts"]);
        assert.deepEqual(brief.capabilities?.map(({ id }) => id), [given.capability]);
        assert.deepEqual(brief.contracts.map(({ id }) => id), given.contracts);
      } finally {
        await removeTemp(dir);
      }
    });
  });
});

test("15.63 · a not-met answer on a crossed plugin contract of a none-needed increment is recorded and still stands in unmet after the review that found it", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", noneNeeded: "factory-only prose change" });
      const reviews = await openReviews(storytree);
      const { brief } = await noneNeededBrief(library, reviews, given, increment.id);
      const answered = clean(brief.checks.map(({ id }) => id), given.contracts, {}, brief.iteration);
      await reviews.take(library.name, increment.id, { ...answered, contracts: answered.contracts.map((one) => (one.contract === given.contracts[1] ? { contract: one.contract, met: false, why: "a flood is not cut off" } : one)) });

      assert.deepEqual(await reviews.unmet(library, increment.id), [{ contract: given.contracts[1], why: "a flood is not cut off" }]);
    });
  });
});

const BOTH_SLICES = ["code", "test"] as const;

function branchFiles(plan: ReturnType<typeof voicePlan>, named: string): Record<string, string> {
  return { "plugins/voice/plan.json": JSON.stringify(plan), "plugins/voice/src/door/door.test.ts": `test("${named}", () => {});\n` };
}

async function reviewingPanel(library: Library) {
  const story = await library.addStory({ title: "Reviewing" });
  const panel = await library.addCapability({ title: "1 · Panel", story: story.id });
  const opens = await library.addContract({ capability: panel.id, title: "1.1 · The panel opens on a story" });
  return { panel: panel.id, opens: opens.id };
}

async function contractTitled(library: Library, title: string): Promise<string> {
  return (await library.list("contract")).find(({ fields }) => fields.title === title)!.id;
}

const ADDED = "1.3 · A slow caller is timed out";

test("15.66 · an increment naming a storytree capability, whose factory worktree's plan adds an imported contract to a plugin capability, has that capability and the contract by its library id in the code and test briefs, both require it of the return, and `quality take` records a return answering it", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel, opens } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
      const branch = voicePlan({ ...CONNECTOR, contracts: [...CONNECTOR.contracts, { title: ADDED }] });
      const half = given.onBranch(increment.id, branchFiles(branch, ADDED));
      await library.importPluginPlan("voice", branch);
      const added = await contractTitled(library, ADDED);
      const reviews = await openReviews(storytree);

      for (const slice of BOTH_SLICES) {
        const change = qa.sliceChange(increment.id, slice);
        const brief = await reviews.brief(library, change, DIFF, undefined, factoryPlugins(given.factory, increment.id, [half]), [worktreeChange(half)]);

        assert.deepEqual(brief.capabilities?.map(({ id }) => id), [panel, given.capability], `the ${slice} slice lists the plugin capability`);
        assert.deepEqual(brief.contracts.map(({ id }) => id), [opens, ...given.contracts, added], `the ${slice} slice lists the added contract by its library id`);
        assert.deepEqual(brief.factory?.plugins, ["voice"]);
        assert.equal(brief.factory?.unread, undefined, brief.factory?.unread);
        assert.ok(brief.answer?.includes(added), `the ${slice} slice's answer holds the added contract: ${brief.answer?.join(", ")}`);

        const whole = sliceReturn(brief);
        await assert.rejects(reviews.take(library.name, change, { ...whole, contracts: whole.contracts!.filter(({ contract }) => contract !== added) }), new RegExp(`contract ${added} is in the brief and the return does not answer it`), `the ${slice} slice requires the added contract`);
        assert.equal((await reviews.take(library.name, change, whole)).review, `${change}#1`);
      }
    });
  });
});

test("15.3 · the brief's tool reads the factory as the command line does: for an increment naming a storytree capability, whose factory worktree given as `also` adds an imported plugin contract, the code slice's brief has the plugin read and requires the added contract, not a storytree contract the change does not name", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const reviewing = await library.addStory({ title: "Reviewing" });
      const panel = await library.addCapability({ title: "7 · Panel", story: reviewing.id });
      const opens = await library.addContract({ capability: panel.id, title: "7.1 · The panel opens on a story" });
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel.id] });
      const branch = voicePlan({ ...CONNECTOR, contracts: [...CONNECTOR.contracts, { title: ADDED }] });
      const half = given.onBranch(increment.id, branchFiles(branch, ADDED));
      await library.importPluginPlan("voice", branch);
      const added = await contractTitled(library, ADDED);
      const ambient = process.env.STORYTREE_FACTORY;
      process.env.STORYTREE_FACTORY = given.factory;
      try {
        const answered = await registeredTools().quality_brief!({ increment: increment.id, diff: DIFF, also: [half], slice: "code" }, { library, storytree, project: library.name });
        const brief = answered.data?.brief as Brief | undefined;
        assert.ok(brief, answered.text);

        assert.equal(brief.factory?.unread, undefined, brief.factory?.unread);
        assert.deepEqual(brief.factory?.plugins, ["voice"]);
        assert.deepEqual(brief.contracts.map(({ id }) => id), [opens.id, ...given.contracts, added]);
        assert.ok(brief.answer?.includes(added), `the answer holds the added contract: ${brief.answer?.join(", ")}`);
        assert.ok(brief.answer?.includes(opens.id) === false, `the answer leaves out the untouched contract: ${brief.answer?.join(", ")}`);
      } finally {
        if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
        else process.env.STORYTREE_FACTORY = ambient;
      }
    });
  });
});

test("15.3 · the brief's tool, given only the change's worktree, reads the factory's worktree on the increment's branch as the change's other half, listing and requiring the plugin contract it adds, and reads it once when it is also given in `also`", async (t) => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel, opens } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
      const branch = voicePlan({ ...CONNECTOR, contracts: [...CONNECTOR.contracts, { title: ADDED }] });
      const half = given.onBranch(increment.id, branchFiles(branch, ADDED));
      await library.importPluginPlan("voice", branch);
      const added = await contractTitled(library, ADDED);
      const own = branchCheckout();
      try {
        pinFactory(t, given.factory);
        for (const also of [undefined, [half]]) {
          const how = also === undefined ? "with no `also`" : "with the factory worktree in `also`";
          const answered = await registeredTools().quality_brief!({ increment: increment.id, worktree: own, slice: "code", ...(also === undefined ? {} : { also }) }, { library, storytree, project: library.name });
          const brief = answered.data?.brief as Brief | undefined;
          assert.ok(brief, answered.text);

          assert.deepEqual((brief.also ?? []).map(({ folder }) => realpathSync.native(folder)), [realpathSync.native(half)], `${how}, the factory worktree is the one other half`);
          assert.deepEqual(filesOf(brief.also![0]!.diff), ["plugins/voice/plan.json", "plugins/voice/src/door/door.ts"], how);
          assert.match(brief.also![0]!.diff, /^\+export const timeout = 30;$/m, how);
          assert.deepEqual(brief.factory?.plugins, ["voice"], how);
          assert.equal(brief.factory?.unread, undefined, brief.factory?.unread);
          assert.deepEqual(brief.contracts.map(({ id }) => id), [opens, ...given.contracts, added], how);
          assert.ok(brief.answer?.includes(added), `${how}, the answer holds the added contract: ${brief.answer?.join(", ")}`);
        }
      } finally {
        await removeTemp(own);
      }
    });
  });
});

test("15.3 · the take tool, given only the change's worktree, runs the graduated checks on the factory's worktree on the increment's branch too", async (t) => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { checks } = await plan(library);
      const { panel } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
      const half = given.onBranch(increment.id, { "plugins/voice/src/door/door.test.ts": "import assert from \"node:assert/strict\";\nassert.equal(door(1), door(1));\n" });
      const own = branchCheckout();
      try {
        pinFactory(t, given.factory);
        const tools = registeredTools();
        const call = { library, storytree, project: library.name };
        await tools.graduate_check!({ check: checks[0]!, part: "the same call on both sides of an equality", enforced_by: "self-equal-assertion" }, call);
        const answered = await tools.quality_brief!({ increment: increment.id, worktree: own, also: [half] }, call);
        const brief = answered.data?.brief as Brief | undefined;
        assert.ok(brief, answered.text);

        const answers = clean(brief.checks.map(({ id }) => id), brief.contracts.map(({ id }) => id), {}, brief.iteration);
        const taken = await tools.quality_take!({ increment: increment.id, return: answers, worktree: own }, call);
        assert.ok(taken.data?.taken, taken.text);

        const standing = await (await openReviews(storytree)).standing(library.name, increment.id);
        assert.deepEqual(standing.map(({ check, file, line, package: unit }) => ({ check, file, line, unit })), [{ check: checks[0], file: "plugins/voice/src/door/door.test.ts", line: 2, unit: "voice" }], taken.text);
      } finally {
        await removeTemp(own);
      }
    });
  });
});

test("15.73 · a drill's brief through quality_brief reads no factory worktree on the increment's branch, so its code slice's quality_take asks no run of it, reads none either for a diff given by hand, reads one named in `also`, and reads the plugin's plan from the drill's own worktree when that is a factory checkout", async (t) => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel, given.capability] });
      const half = given.onBranch(increment.id);
      const own = branchCheckout();
      const named = branchCheckout();
      const plants = mkdtempSync(join(tmpdir(), "qa-drill-plant-"));
      try {
        pinFactory(t, given.factory);
        const tools = registeredTools();
        const call = { library, storytree, project: library.name };
        const inHalf = /\+export const timeout = 30;/;

        const brief = (await tools.quality_brief!({ increment: increment.id, worktree: own, slice: "code", drill: true }, call)).data!.brief as Brief;
        assert.deepEqual((brief.also ?? []).map(({ folder }) => folder), [], "no other half");
        assert.equal(brief.factory?.folder, undefined, "no factory worktree is read for the plugin's plan either");
        assert.doesNotMatch(JSON.stringify([brief.diff, brief.factory?.diff, brief.also]), inHalf);

        keepRun(own, headOf(own), []);
        const taken = await tools.quality_take!({ increment: increment.id, worktree: own, slice: "code", drill: true, return: sliceReturn(brief) }, call);
        assert.match(taken.text, /^Recorded review drill:\S+\/code#1: no hits\./);

        const both = (await tools.quality_brief!({ increment: increment.id, worktree: named, also: [half], slice: "code", drill: true }, call)).data!.brief as Brief;
        assert.deepEqual((both.also ?? []).map(({ folder }) => folder), [half]);
        assert.match(both.also![0]!.diff, inHalf);

        const byHand = (await tools.quality_brief!({ increment: increment.id, diff: DIFF, slice: "code", drill: true }, call)).data!.brief as Brief;
        assert.deepEqual((byHand.also ?? []).map(({ folder }) => folder), [], "a diff given by hand has no other half");
        assert.deepEqual(byHand.factory?.plugins, ["voice"]);
        assert.equal(byHand.factory?.folder, undefined, "a diff given by hand reads no factory worktree for the plugin's plan");
        assert.doesNotMatch(JSON.stringify([byHand.diff, byHand.factory?.diff, byHand.also]), inHalf);

        const planted = "1.3 · A planted caller is let in";
        const drilled = join(plants, "plant");
        const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
        git(given.factory, "worktree", "add", "-q", "-b", "drill/plant", drilled, "main");
        writeFileSync(join(drilled, "plugins/voice/plan.json"), JSON.stringify(voicePlan({ ...CONNECTOR, contracts: [...CONNECTOR.contracts, { title: planted }] })));
        git(drilled, "commit", "-qam", "the plant");
        const inPlace = (await tools.quality_brief!({ increment: increment.id, worktree: drilled, slice: "code", drill: true }, call)).data!.brief as Brief;
        assert.equal(inPlace.factory?.folder, drilled, inPlace.factory?.crossed ?? inPlace.factory?.unread ?? "the drill's own worktree is the factory folder read");
        assert.deepEqual(inPlace.contracts.map(({ title }) => title), ["1.1 · The panel opens on a story", ...CONNECTOR.contracts.map(({ title }) => title), planted]);
      } finally {
        await removeTemp(own);
        await removeTemp(named);
        await removeTemp(plants);
      }
    });
  });
});

test("15.73 · a drill's quality_take through the tools runs no graduated check on the factory worktree on the increment's branch, and runs them on one named in `also`", async (t) => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { checks } = await plan(library);
      const { panel } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
      const half = given.onBranch(increment.id, { "plugins/voice/src/door/door.test.ts": "import assert from \"node:assert/strict\";\nassert.equal(door(1), door(1));\n" });
      const changed = { "packages/library/src/a.ts": "export const a = 2;\n", "plugins/voice/src/plant.ts": "export const planted = 1;\n" };
      const own = driveCheckout(changed);
      const named = driveCheckout(changed);
      try {
        pinFactory(t, given.factory);
        const tools = registeredTools();
        const call = { library, storytree, project: library.name };
        await tools.graduate_check!({ check: checks[0]!, part: "the same call on both sides of an equality", enforced_by: "self-equal-assertion" }, call);
        const drilled = async (worktree: string, also?: string[]) => {
          const input = { increment: increment.id, worktree, drill: true, ...(also === undefined ? {} : { also }) };
          const brief = (await tools.quality_brief!(input, call)).data!.brief as Brief;
          const answers = clean(brief.checks.map(({ id }) => id), brief.contracts.map(({ id }) => id), {}, brief.iteration);
          const taken = await tools.quality_take!({ ...input, return: answers }, call);
          assert.ok(taken.data?.taken, taken.text);
          const standing = await (await openReviews(storytree)).standing(library.name, drillChange(increment.id, worktree));
          return standing.map(({ check, file, line }) => ({ check, file, line }));
        };

        assert.deepEqual(await drilled(own), [], "the drill's take records nothing of the factory worktree");
        assert.deepEqual(await drilled(named, [half]), [{ check: checks[0], file: "plugins/voice/src/door/door.test.ts", line: 2 }]);
      } finally {
        await removeTemp(own);
        await removeTemp(named);
      }
    });
  });
});

test("15.78 · a drill's return answering touched a contract of a plugin crossed only is refused, offering to answer it untouched or to name the drill's own checkout and review again, and advising no factory worktree on a branch carrying the increment's id", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [given.capability] });
      const reviews = await openReviews(storytree);
      const change = drillChange(increment.id);
      const brief = await reviews.brief(library, change, DIFF, undefined, factoryPlugins(given.factory, increment.id, [], true));
      const touched = clean(brief.checks.map(({ id }) => id), brief.contracts.map(({ id }) => id), {}, brief.iteration);

      await assert.rejects(reviews.take(library.name, change, touched), (error: Error) => {
        assert.match(error.message, /is answered touched, and voice is crossed only/);
        assert.match(error.message, /answer it untouched/);
        assert.match(error.message, /own checkout.* review again/);
        assert.doesNotMatch(error.message, /factory worktree|branch carrying/);
        return true;
      });
    });
  });
});

test("15.66 · a plan that only rewords a contract's description, in the factory worktree the change is read from, brings its plugin capability into both slices' briefs of an increment that names a storytree capability, with the new description", async () => {
  await withLibrary(async (library, storytree) => {
    const flood = (description: string): VoiceCapability => ({ ...CONNECTOR, contracts: [CONNECTOR.contracts[0]!, { title: "1.2 · A flood is cut off", description }] });
    await voiceFactory(library, async (given) => {
      const { panel, opens } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
      const half = given.onBranch(increment.id, branchFiles(voicePlan(flood("The eleventh call in a second is refused.")), "1.2 · A flood is cut off"));
      const reviews = await openReviews(storytree);

      for (const slice of BOTH_SLICES) {
        const brief = await reviews.brief(library, qa.sliceChange(increment.id, slice), worktreeChange(half), undefined, factoryPlugins(given.factory, increment.id, [half]));

        assert.deepEqual(brief.capabilities?.map(({ id }) => id), [panel, given.capability], `the ${slice} slice lists the plugin capability`);
        assert.deepEqual(brief.contracts.map(({ id }) => id), [opens, ...given.contracts], `the ${slice} slice lists its contracts`);
        assert.equal(brief.contracts.find(({ id }) => id === given.contracts[1])?.description, "The eleventh call in a second is refused.");
      }
    }, [flood("A flood of calls is refused.")]);
  });
});

test("15.66 · a plan that only drops a contract brings its plugin capability into both slices' briefs of an increment that links a storytree capability, the dropped contract listed as retired", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel, opens } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", noneNeeded: "factory-only change", links: [panel] });
      const branch = voicePlan({ ...CONNECTOR, contracts: [CONNECTOR.contracts[0]!] });
      const half = given.onBranch(increment.id, branchFiles(branch, "1.1 · A wrong secret is answered 404"));
      const reviews = await openReviews(storytree);

      for (const slice of BOTH_SLICES) {
        const brief = await reviews.brief(library, qa.sliceChange(increment.id, slice), DIFF, undefined, factoryPlugins(given.factory, increment.id, [half]), [worktreeChange(half)]);

        assert.deepEqual(brief.capabilities?.map(({ id }) => id), [panel, given.capability], `the ${slice} slice lists the plugin capability`);
        assert.deepEqual(brief.contracts.map(({ id }) => id), [opens, given.contracts[0]], `the ${slice} slice lists what the plan still holds`);
        assert.deepEqual(brief.retired?.map(({ id }) => id), [given.contracts[1]], `the ${slice} slice lists the dropped contract as retired`);
      }
    });
  });
});

test("15.66 · a not-met answer from the code slice on a contract the plan added still stands in unmet after that review, for an increment that names a storytree capability, until the contract is retired", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
      const branch = voicePlan({ ...CONNECTOR, contracts: [...CONNECTOR.contracts, { title: ADDED }] });
      const half = given.onBranch(increment.id, branchFiles(branch, ADDED));
      await library.importPluginPlan("voice", branch);
      const added = await contractTitled(library, ADDED);
      const reviews = await openReviews(storytree);
      const change = qa.sliceChange(increment.id, "code");
      const brief = await reviews.brief(library, change, DIFF, undefined, factoryPlugins(given.factory, increment.id, [half]), [worktreeChange(half)]);
      const whole = sliceReturn(brief);

      await reviews.take(library.name, change, { ...whole, contracts: [...whole.contracts!.filter(({ contract }) => contract !== added), { contract: added, met: false, why: "a slow caller is never timed out" }] });

      assert.deepEqual(await reviews.unmet(library, change), [{ contract: added, why: "a slow caller is never timed out", slice: "code" }]);
      await library.retire(added, "the timeout is the proxy's");
      assert.deepEqual(await reviews.unmet(library, change), []);
    });
  });
});

test("15.66 · of two plugin capabilities, the one whose contracts the plan leaves alone since the branch parted is not added to either slice's brief, though the change edits its file and its description and main has since given it a contract", async () => {
  await withLibrary(async (library, storytree) => {
    const speaker: VoiceCapability = { title: "2 · Speaker", proposed: false, contracts: [{ title: "2.1 · A reply is spoken" }] };
    const cut = "2.2 · A long reply is cut short";
    await voiceFactory(library, async (given) => {
      const { panel, opens } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
      const branch = voicePlan({ ...CONNECTOR, description: "The door a call comes in by." }, { ...speaker, contracts: [...speaker.contracts, { title: cut }] });
      const half = given.onBranch(increment.id, branchFiles(branch, cut));
      await library.importPluginPlan("voice", branch);
      given.moveMain({ "plugins/voice/plan.json": JSON.stringify(voicePlan({ ...CONNECTOR, contracts: [...CONNECTOR.contracts, { title: ADDED }] }, speaker)) });
      const [speaks, cuts] = [await contractTitled(library, "2.1 · A reply is spoken"), await contractTitled(library, cut)];
      const speaking = (await library.list("capability")).find(({ fields }) => fields.title === "2 · Speaker")!.id;
      const reviews = await openReviews(storytree);

      for (const slice of BOTH_SLICES) {
        const brief = await reviews.brief(library, qa.sliceChange(increment.id, slice), DIFF, undefined, factoryPlugins(given.factory, increment.id, [half]), [worktreeChange(half)]);

        assert.deepEqual(brief.capabilities?.map(({ id }) => id), [panel, speaking], `the ${slice} slice adds only the capability whose contracts the plan changes`);
        assert.deepEqual(brief.contracts.map(({ id }) => id), [opens, speaks, cuts]);
      }
    }, [CONNECTOR, speaker]);
  });
});

test("15.66 · a plugin whose plan file is new on the branch has each of its capabilities, and every contract in them, in both slices' briefs of an increment that names a storytree capability", async () => {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel, opens } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
      const ear = { story: { title: "Talk by ear" }, capabilities: [
        { title: "1 · Microphone", proposed: false, contracts: [{ title: "1.1 · A whisper is heard" }] },
        { title: "2 · Filter", proposed: false, contracts: [{ title: "2.1 · A hum is cut out" }] },
      ] };
      const half = given.onBranch(increment.id, {
        "plugins/ear/package.json": JSON.stringify({ name: "ear", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }),
        "plugins/ear/plan.json": JSON.stringify(ear),
        "plugins/ear/src/hear.test.ts": `test("1.1 · A whisper is heard", () => {});\n`,
      });
      await library.importPluginPlan("ear", ear);
      const capabilities = await library.list("capability");
      const [microphone, filter] = ["1 · Microphone", "2 · Filter"].map((title) => capabilities.find(({ fields }) => fields.title === title)!.id);
      const [whisper, hum] = [await contractTitled(library, "1.1 · A whisper is heard"), await contractTitled(library, "2.1 · A hum is cut out")];
      const reviews = await openReviews(storytree);

      for (const slice of BOTH_SLICES) {
        const brief = await reviews.brief(library, qa.sliceChange(increment.id, slice), DIFF, undefined, factoryPlugins(given.factory, increment.id, [half]), [worktreeChange(half)]);

        assert.deepEqual(brief.capabilities?.map(({ id }) => id), [panel, microphone, filter], `the ${slice} slice lists the new plugin's capabilities`);
        assert.deepEqual(brief.contracts.map(({ id }) => id), [opens, whisper, hum], `the ${slice} slice lists every contract of the new plan`);
      }
    });
  });
});

test("15.66 · a plugin plan that cannot be read, in the checkout or where the branch parted, adds no capability, and both slices' briefs are still issued", async () => {
  const branch = voicePlan({ ...CONNECTOR, contracts: [...CONNECTOR.contracts, { title: ADDED }] });
  for (const unreadable of ["in the checkout", "where the branch parted"] as const) {
    await withLibrary(async (library, storytree) => {
      await voiceFactory(library, async (given) => {
        const { panel, opens } = await reviewingPanel(library);
        const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
        if (unreadable === "where the branch parted") given.moveMain({ "plugins/voice/plan.json": "{" });
        const files = branchFiles(branch, ADDED);
        if (unreadable === "in the checkout") files["plugins/voice/plan.json"] = JSON.stringify(branch).slice(0, -1);
        const half = given.onBranch(increment.id, files);
        await library.importPluginPlan("voice", branch);
        const reviews = await openReviews(storytree);

        for (const slice of BOTH_SLICES) {
          const brief = await reviews.brief(library, qa.sliceChange(increment.id, slice), DIFF, undefined, factoryPlugins(given.factory, increment.id, [half]), [worktreeChange(half)]);

          assert.deepEqual(brief.capabilities?.map(({ id }) => id), [panel], `the ${slice} slice adds no capability for a plan unreadable ${unreadable}`);
          assert.deepEqual(brief.contracts.map(({ id }) => id), [opens], `the ${slice} slice, plan unreadable ${unreadable}`);
        }
      });
    });
  }
});

const SOURCE = "packages/library/src/a.ts";
const TESTED = "packages/forest-world/src/camera.test.ts";

test("16.17 · a code-slice take and a test-slice take of one increment that hit one check at one file and line keep one hit, and the second take names the hit it was folded into", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    await codeCheck(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const [code, tested] = [qa.sliceChange(increment, "code"), qa.sliceChange(increment, "test")];

    const first = await reviews.take(library.name, code, sliceReturn(await reviews.brief(library, code, DIFF), { [qa.OUT_OF_KIND]: [{ file: SOURCE, line: 1, to: "test-writer", found: "a fake only the tests use, kept among the sources" }] }));
    const second = await reviews.take(library.name, tested, sliceReturn(await reviews.brief(library, tested, DIFF), { [qa.OUT_OF_KIND]: [{ file: SOURCE, line: 1, to: "test-writer", found: "a fake only the tests use, written as a source file" }] }));

    assert.deepEqual(first.hits.map(({ check, file, line }) => ({ check, file, line })), [{ check: qa.OUT_OF_KIND, file: SOURCE, line: 1 }]);
    assert.deepEqual(second.hits, []);
    assert.deepEqual(second.folded, [{ check: qa.OUT_OF_KIND, file: SOURCE, line: 1, into: first.hits[0]!.id }]);
    assert.deepEqual((await ledger.rows(library.name)).hits.map(({ id }) => id), [first.hits[0]!.id]);
  });
});

test("16.17 · a later take re-raising a covering-test contract whose earlier hit's rejection was accepted, at another file and line, keeps no new hit for it, and names the hit it was folded into, while another contract's gap at that place is kept", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const answer = (review: number, ...gaps: { contract: string; at: { file: string; line: number } }[]): ReviewReturn => ({
      ...clean(checks, [], {}, review),
      contracts: contracts.map((contract) => {
        const gap = gaps.find((one) => one.contract === contract);
        return gap === undefined ? { contract, met: true, touched: true, test: `${COVERING} › the contract's test` } : { contract, met: true, touched: true, at: gap.at };
      }),
    });

    await reviews.brief(library, increment, DIFF);
    const first = await reviews.take(library.name, increment, answer(1, { contract: contracts[1]!, at: { file: SOURCE, line: 1 } }));
    assert.deepEqual(first.hits.map(({ check, file, line }) => ({ check, file, line })), [{ check: COVERING_TEST, file: SOURCE, line: 1 }]);
    const [raised] = first.hits;
    await ledger.answer(library.name, raised!.id, { answer: "rejected", reason: "the 1.2 test is in the other package" });

    const brief = await reviews.brief(library, increment, DIFF);
    assert.deepEqual(brief.judge, [raised!.id]);
    const second = await reviews.take(library.name, increment, {
      ...answer(2, { contract: contracts[1]!, at: { file: TESTED, line: 2 } }, { contract: contracts[0]!, at: { file: TESTED, line: 2 } }),
      rejections: [{ hit: raised!.id, accepted: true, why: "the 1.2 test is in the other package" }],
    });

    assert.deepEqual(second.hits.map(({ check, file, line, found }) => ({ check, file, line, found: found?.slice(0, `contract ${contracts[0]}`.length) })), [{ check: COVERING_TEST, file: TESTED, line: 2, found: `contract ${contracts[0]}` }]);
    assert.deepEqual(second.folded, [{ check: COVERING_TEST, file: TESTED, line: 2, into: raised!.id }]);
    assert.deepEqual((await ledger.rows(library.name)).hits.map(({ id }) => id), [raised!.id, second.hits[0]!.id]);
  });
});

test("16.17 · one take with two hits on one check, file and line keeps the first and names the second with the first's id, and a hit of that check on another line of the file is kept beside it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);

    const taken = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [
      { file: TESTED, line: 2, found: "2 * BASE is the code's own formula" },
      { file: TESTED, line: 2, found: "zoom(2) on both sides" },
      { file: TESTED, line: 3, found: "BASE is asserted against itself" },
    ] }));

    assert.deepEqual(taken.hits.map(({ check, file, line, found }) => ({ check, file, line, found })), [
      { check: checks[0], file: TESTED, line: 2, found: "2 * BASE is the code's own formula" },
      { check: checks[0], file: TESTED, line: 3, found: "BASE is asserted against itself" },
    ]);
    assert.deepEqual(taken.folded, [{ check: checks[0], file: TESTED, line: 2, into: taken.hits[0]!.id }]);
    assert.deepEqual((await ledger.rows(library.name)).hits.map(({ id }) => id), taken.hits.map(({ id }) => id));
  });
});

const theirs = (check: string, ...at: (readonly [string, number])[]) => ({ check, hits: at.map(([file, line]) => ({ file, line, found: "Architecture checks' self-equal-assertion: the same call on both sides of an equality", part: "the same call on both sides of an equality" })) });

const placed = (hits: readonly { check: string; file: string; line: number; foundBy: string }[]) => hits.map(({ check, file, line, foundBy }) => ({ check, file, line, foundBy }));

test("16.17 · one take with a graduated check's hit on the check, file and line of a reviewer's hit keeps the reviewer's alone and names the graduated one with the reviewer's id, while a graduated hit on another line, another file or another check is kept beside it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);

    const taken = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: TESTED, line: 2, found: "2 * BASE is the code's own formula" }] }), {
      ran: true, checks: [theirs(checks[0]!, [TESTED, 2], [TESTED, 3], [SOURCE, 2]), theirs(checks[1]!, [TESTED, 2])],
    });

    const rows = (await ledger.rows(library.name)).hits;
    assert.deepEqual(placed(rows), [
      { check: checks[0], file: TESTED, line: 2, foundBy: "reviewer" },
      { check: checks[0], file: TESTED, line: 3, foundBy: "graduated" },
      { check: checks[0], file: SOURCE, line: 2, foundBy: "graduated" },
      { check: checks[1], file: TESTED, line: 2, foundBy: "graduated" },
    ]);
    assert.deepEqual(taken.hits.map(({ id }) => id), rows.map(({ id }) => id));
    assert.deepEqual(taken.folded, [{ check: checks[0], file: TESTED, line: 2, into: rows[0]!.id }]);
  });
});

test("16.17 · a later take's graduated hit on the line of a reviewer's kept hit, standing or rejected, is folded into it and named, one on a hit answered fixed is recorded anew, and a reviewer's hit on the line of a graduated hit kept earlier is recorded beside it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const cited = (line: number) => ({ file: TESTED, line, found: `line ${line} computes its expected value as the code does` });
    await reviews.brief(library, increment, DIFF);
    const first = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [cited(2), cited(4), cited(6)] }), { ran: true, checks: [theirs(checks[0]!, [TESTED, 10])] });
    const [standing, rejected, fixed] = first.hits.filter(({ foundBy }) => foundBy === "reviewer");
    await ledger.answer(library.name, rejected!.id, { answer: "rejected", reason: "the formula is the contract's own" });
    await ledger.answer(library.name, fixed!.id, { answer: "fixed" });

    await reviews.brief(library, increment, DIFF);
    const second = await reviews.take(library.name, increment, {
      ...clean(checks, contracts, { [checks[0]!]: [cited(10)] }, 2),
      rejections: [{ hit: rejected!.id, accepted: true, why: "the reason holds on the diff" }],
    }, { ran: true, checks: [theirs(checks[0]!, [TESTED, 2], [TESTED, 4], [TESTED, 6], [TESTED, 10])] });

    assert.deepEqual(placed((await ledger.rows(library.name)).hits), ([[2, "reviewer"], [4, "reviewer"], [6, "reviewer"], [10, "graduated"], [10, "reviewer"], [6, "graduated"]] as const)
      .map(([line, foundBy]) => ({ check: checks[0], file: TESTED, line, foundBy })));
    assert.deepEqual(second.folded.filter(({ line }) => line !== 10), [
      { check: checks[0], file: TESTED, line: 2, into: standing!.id },
      { check: checks[0], file: TESTED, line: 4, into: rejected!.id },
    ]);
  });
});

test("16.17 · one plan take with different words on one check and part records each, and the same words again on that part are not recorded and are named, in the take's answer and its text, with the id each was recorded under, while those words on another part are recorded", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = qa.sliceChange(increment, "plan");
    const first = { part: "done", found: "Done names no check an agent can run" };
    const other = { part: "done", found: "Done leaves the failure message unsaid" };

    const taken = await reviews.take(library.name, change, planReturn(await reviews.brief(library, change, ""), {
      "plan-done": [first, other, other, first, { part: "waits", found: first.found }],
    }));

    assert.deepEqual(taken.hits.map(({ check, file, line, found }) => ({ check, file, line, found })), [
      { check: "plan-done", file: "done", line: 1, found: first.found },
      { check: "plan-done", file: "done", line: 1, found: other.found },
      { check: "plan-done", file: "waits", line: 1, found: first.found },
    ]);
    const [kept, beside] = taken.hits.map(({ id }) => id);
    assert.deepEqual(taken.folded, [
      { check: "plan-done", file: "done", line: 1, into: beside },
      { check: "plan-done", file: "done", line: 1, into: kept },
    ]);
    assert.deepEqual(takenText(taken).split("\n").filter((line) => line.includes("folded into")), [
      `  folded into hit ${beside}  plan-done  done:1`,
      `  folded into hit ${kept}  plan-done  done:1`,
    ]);
    assert.deepEqual((await ledger.rows(library.name)).hits.map(({ id }) => id), taken.hits.map(({ id }) => id));
  });
});

test("16.17 · a later plan take records the check and part of an accepted rejection, or of a standing one it does not accept, in other words as its own hit, and records neither's same words again, naming each with the hit they repeat", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const change = qa.sliceChange(increment, "plan");
    const rejected = { part: "done", found: "Done names no check an agent can run" };
    const standing = { part: "waits", found: "it waits on nothing though it needs the reset mail" };
    const first = await reviews.take(library.name, change, planReturn(await reviews.brief(library, change, ""), { "plan-done": [rejected], "plan-rules-waits": [standing] }));
    const [refused, stands] = first.hits.map(({ id }) => id);
    await ledger.answer(library.name, refused!, { answer: "rejected", reason: "Done names the factory's suite" });
    await ledger.answer(library.name, stands!, { answer: "rejected", reason: "the reset mail has landed" });

    const otherThanRejected = { part: "done", found: "Done leaves the failure message unsaid" };
    const otherThanStanding = { part: "waits", found: "it waits on the arc's last increment, which is closed" };
    const second = await reviews.take(library.name, change, {
      ...planReturn(await reviews.brief(library, change, ""), { "plan-done": [otherThanRejected, rejected], "plan-rules-waits": [otherThanStanding, standing] }),
      rejections: [{ hit: refused!, accepted: true, why: "the suite is the check" }, { hit: stands!, accepted: false, why: "the mail has not landed" }],
    });

    assert.deepEqual(second.hits.map(({ check, file, found }) => ({ check, file, found })).sort((a, b) => a.check.localeCompare(b.check)), [
      { check: "plan-done", file: "done", found: otherThanRejected.found },
      { check: "plan-rules-waits", file: "waits", found: otherThanStanding.found },
    ]);
    assert.deepEqual([...second.folded].sort((a, b) => a.into - b.into), [
      { check: "plan-done", file: "done", line: 1, into: refused },
      { check: "plan-rules-waits", file: "waits", line: 1, into: stands },
    ]);
    assert.deepEqual((await ledger.rows(library.name)).hits.map(({ id }) => id), [refused, stands, ...second.hits.map(({ id }) => id)]);
  });
});

test("16.17 · a hit repeating one answered fixed is recorded as a new hit, as the fold takes in only hits that stand or were rejected and accepted", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    await reviews.brief(library, increment, DIFF);
    const first = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: TESTED, line: 2, found: "2 * BASE is the code's own formula" }] }, 1));
    await ledger.answer(library.name, first.hits[0]!.id, { answer: "fixed" });

    await reviews.brief(library, increment, DIFF);
    const second = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file: TESTED, line: 2, found: "2 * BASE is still the code's own formula" }] }, 2));

    assert.deepEqual(second.hits.map(({ check, file, line }) => ({ check, file, line })), [{ check: checks[0], file: TESTED, line: 2 }]);
    assert.notEqual(second.hits[0]!.id, first.hits[0]!.id);
    assert.equal((await ledger.rows(library.name)).hits.length, 2);
  });
});

async function resetContract(library: Library): Promise<{ reset: string; resets: string }> {
  const held = (await library.list("contract")).find(({ fields }) => fields.title === "2.1 · A reset link expires")!;
  return { reset: held.id, resets: (held.fields as { capability: string }).capability };
}

test("15.79 · a contract the increment links, named by no diff, is listed and required by the code and the test slice, though another open increment links it too, and a return leaving it out is refused, recording nothing", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, contracts } = await plan(library);
    const [unlinked, linked] = contracts as [string, string];
    await library.editIncrement(increment, { links: [linked] });
    await library.addIncrement({ arc, title: "Also cites it", objective: "Something else", body: "Cites it.", capabilities: [], links: [linked] });
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);

    for (const slice of BOTH_SLICES) {
      const change = qa.sliceChange(increment, slice);
      const brief = await reviews.brief(library, change, DIFF);
      assert.deepEqual(brief.contracts.map(({ id }) => id), contracts, `the ${slice} slice lists both`);
      assert.deepEqual(brief.answer, [linked], `the ${slice} slice requires the linked contract alone`);

      const before = await ledger.rows(library.name);
      const whole = sliceReturn(brief);
      await assert.rejects(
        reviews.take(library.name, change, { ...whole, contracts: whole.contracts!.filter(({ contract }) => contract !== linked) }),
        (error: Error) => error.message.includes(`contract ${linked} is in the brief and the return does not answer it`) && !error.message.includes(unlinked),
      );
      assert.deepEqual(await ledger.rows(library.name), before);
      assert.equal((await reviews.take(library.name, change, { ...whole, contracts: whole.contracts!.filter(({ contract }) => contract === linked) })).review, `${change}#1`);
    }
  });
});

test("15.79 · a contract a claiming session created since its claim, and edited after, that the body names by number or id is required by the code and the test slice, and not one the body leaves unnamed, one only edited, one created before the claim or by another session, or one another open increment alone links", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, increment, capability, contracts } = await plan(library);
    const add = async (title: string, actor: string) => (await library.addContract({ capability, title }, { actor })).id;
    const edit = (id: string) => library.editContract(id, { description: "Reworded while building." }, { actor: "session:S" });
    const linking = async (id: string) => (await library.addIncrement({ arc, title: `Links ${id}`, objective: "Something else", body: "Another lane's.", capabilities: [], links: [id] })).id;
    await add("1.3 · A name is trimmed", "session:S");
    await library.addIncrement({ arc, title: "Unrelated", objective: "Something else", body: "Another lane's.", capabilities: [] });
    const from = new Date().toISOString();
    const byNumber = await add("1.4 · An empty form is refused", "session:S");
    await edit(byNumber);
    const byId = await add("1.5 · A long address is kept", "session:S");
    await edit(byId);
    const bySecond = await add("1.6 · A pasted address is kept", "session:T");
    await add("1.7 · A follow-up's promise", "session:S");
    await edit(contracts[1]!);
    const elsewhere = await add("1.8 · Another lane's promise", "session:S");
    const finished = await add("1.9 · A landed lane's promise", "session:S");
    await add("1.11 · A stranger's promise", "session:U");
    await linking(elsewhere);
    await library.closeIncrement(await linking(finished), { disposition: "withdrawn", note: "Not wanted." });
    await library.editIncrement(increment, { body: `Keeps 1.2 and 1.3, adds ${byId}, 1.6, 1.8, 1.9 and 1.11, follows step 11.7 of release 1.70, and adds 1.4.` });
    const writers = [{ actor: "session:S", from }, { actor: "session:T", from }];
    const reviews = await openReviews(storytree);

    for (const slice of BOTH_SLICES) {
      const brief = await reviews.brief(library, qa.sliceChange(increment, slice), DIFF, undefined, undefined, [], writers);
      const titles = brief.contracts.filter(({ id }) => brief.answer?.includes(id)).map(({ title }) => title).sort();
      assert.deepEqual(titles, ["1.4 · An empty form is refused", "1.5 · A long address is kept", "1.6 · A pasted address is kept", "1.9 · A landed lane's promise"], `the ${slice} slice's required contracts`);
      assert.deepEqual([...brief.answer!].sort(), [byNumber, byId, bySecond, finished].sort());
    }
  });
});

test("15.79 · a planned contract on a capability the increment does not name, linked or created and named by the body, brings that capability into the code and test briefs of an increment that links a capability, its other contracts listed and not required, and a not-met answer on each stands", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc, capability, contracts } = await plan(library);
    const { reset, resets } = await resetContract(library);
    const { story } = (await library.get(capability))!.fields as { story: string };
    const profile = (await library.addCapability({ title: "3 · Profile", story })).id;
    const shown = (await library.addContract({ capability: profile, title: "3.1 · A profile is shown" })).id;
    const signOut = (await library.addCapability({ title: "4 · Sign out", story })).id;
    await library.addContract({ capability: signOut, title: "4.1 · Signing out ends the session" });
    const from = new Date().toISOString();
    const renamed = (await library.addContract({ capability: profile, title: "3.2 · A new name is saved" }, { actor: "session:S" })).id;
    const increment = (await library.addIncrement({ arc, title: "Reset and rename", objective: "Reset and rename", body: "Adds 3.2.", capabilities: [], links: [capability, reset] })).id;
    const reviews = await openReviews(storytree);

    for (const slice of BOTH_SLICES) {
      const brief = await reviews.brief(library, qa.sliceChange(increment, slice), DIFF, undefined, undefined, [], [{ actor: "session:S", from }]);
      assert.deepEqual(brief.capabilities?.map(({ id }) => id), [capability, resets, profile], `the ${slice} slice's capabilities`);
      assert.deepEqual(brief.contracts.map(({ id }) => id).sort(), [...contracts, reset, shown, renamed].sort(), `the ${slice} slice's contracts`);
      assert.deepEqual([...(brief.answer ?? [])].sort(), [reset, renamed].sort(), `the ${slice} slice requires the planned contracts alone`);
    }

    const change = qa.sliceChange(increment, "code");
    const brief = (await reviews.awaiting(library.name, change))!;
    const notMet = [{ contract: reset, met: false, why: "an old link still works" }, { contract: renamed, met: false, why: "the new name is lost" }];
    await reviews.take(library.name, change, { ...sliceReturn(brief), contracts: notMet });
    assert.deepEqual(await reviews.unmet(library, change), [{ contract: reset, why: "an old link still works", slice: "code" }, { contract: renamed, why: "the new name is lost", slice: "code" }]);
  });
});

test("15.79 · an increment that names and links no capability has none added for a contract it links or one its claiming session created and its body names", async () => {
  await withLibrary(async (library, storytree) => {
    const { arc } = await plan(library);
    const { reset, resets } = await resetContract(library);
    const from = new Date().toISOString();
    await library.addContract({ capability: resets, title: "2.2 · A used reset link is refused" }, { actor: "session:S" });
    const increment = (await library.addIncrement({ arc, title: "Reset notes", objective: "Note the reset", body: "Adds 2.2.", capabilities: [], links: [reset] })).id;
    const reviews = await openReviews(storytree);

    for (const slice of BOTH_SLICES) {
      const brief = await reviews.brief(library, qa.sliceChange(increment, slice), DIFF, undefined, undefined, [], [{ actor: "session:S", from }]);
      assert.deepEqual(brief.capabilities ?? [], [], `the ${slice} slice's capabilities`);
      assert.deepEqual(brief.contracts, [], `the ${slice} slice's contracts`);
      assert.deepEqual(brief.answer, [], `the ${slice} slice requires none`);
    }
  });
});

test("15.81 · the plan brief lists the twin pairs of a plugin of the checkout, one of a listed capability's story and one the body names as factory/plugins/<name>/, beside a package's, and of no other plugin", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, capability } = await plan(library);
    const story = ((await library.get(capability))!.fields as { story: string }).story;
    const shop = await library.importPluginPlan("shop", { story: { title: "Shop floor" }, capabilities: [{ title: "1 · Till", proposed: false, contracts: [{ title: "1.1 · A sale is rung" }] }] });
    const till = (await library.list("capability")).find(({ fields }) => fields.story === shop.story)!.id;
    await library.editIncrement(increment, { body: "Reuse what factory/plugins/alley/src/c.ts does, not factory/plugins/ghost/src/c.ts.", capabilities: [capability, till] } as never);
    const folder = twinCheckout({
      yard: { story, files: TWIN_SOURCES("twinY", "twinZ") },
      shop: { story: shop.story, under: "factory/plugins", files: TWIN_SOURCES("twinA", "twinB") },
      alley: { story: "story_000000000000", under: "factory/plugins", files: TWIN_SOURCES("twinC", "twinD") },
      untouched: { story: "story_111111111111", under: "factory/plugins", files: TWIN_SOURCES("twinE", "twinF") },
    });
    try {
      const brief = await (await openReviews(storytree)).brief(library, qa.sliceChange(increment, "plan"), folder);

      const summary = Object.fromEntries(twinsOf(brief).map(({ node, pairs }) => [node, pairs.map(({ a, b, pass }) => [placedTwin(a), placedTwin(b), pass])]));
      assert.deepEqual(summary, {
        yard: [["src/c.ts twinY", "src/d.ts twinZ", "steps"]],
        shop: [["src/c.ts twinA", "src/d.ts twinB", "steps"]],
        alley: [["src/c.ts twinC", "src/d.ts twinD", "steps"]],
      });
    } finally {
      await removeTemp(folder);
    }
  });
});

const IN_CHECKOUT = "factory/plugins/voice";
const IN_CHECKOUT_TEST = `${IN_CHECKOUT}/src/door/door.test.ts`;
const IN_CHECKOUT_BASE: Record<string, string> = {
  [`${IN_CHECKOUT}/package.json`]: JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }),
  [`${IN_CHECKOUT}/plan.json`]: JSON.stringify(voicePlan(CONNECTOR), null, 2),
  [`${IN_CHECKOUT}/src/door/capability.json`]: JSON.stringify({ capability: "1 · Connector" }),
  [`${IN_CHECKOUT}/src/door/door.ts`]: "export const timeout = 10;\n",
};
const IN_CHECKOUT_EDIT: Record<string, string> = { [`${IN_CHECKOUT}/src/door/door.ts`]: "export const timeout = 30;\n" };
const IN_CHECKOUT_NUMBERED_EDIT: Record<string, string> = { [`${IN_CHECKOUT}/src/door/door.ts`]: `export const timeout = 30;\nexport const refusal = "1.1 · A wrong secret is answered 404";\n` };

function grownCheckout(edit: Record<string, string>, ...titles: string[]): string {
  return driveCheckout({
    ...edit,
    [`${IN_CHECKOUT}/plan.json`]: JSON.stringify(voicePlan({ ...CONNECTOR, contracts: titles.map((title) => ({ title })) }), null, 2),
    [IN_CHECKOUT_TEST]: `import { test } from "node:test";\ntest("1.1 · A wrong secret is answered 404", () => {});\n`,
  }, IN_CHECKOUT_BASE);
}

async function onFactory(folder: string, run: () => Promise<void>): Promise<void> {
  const ambient = process.env.STORYTREE_FACTORY;
  process.env.STORYTREE_FACTORY = folder;
  try {
    await run();
  } finally {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
  }
}

async function briefedByTool(call: { library: Library; storytree: unknown; project: string; folder?: string }, given: object): Promise<Brief> {
  const answered = await registeredTools().quality_brief!(given, call);
  const brief = answered.data?.brief as Brief | undefined;
  assert.ok(brief, answered.text);
  return brief;
}

for (const clone of [false, true]) {
  const host = clone ? "a computer whose factory clone has no branch of the increment" : "a computer with no factory clone";
  test(`15.82 · on ${host}, a change to a plugin standing in the checkout is briefed from that change, its diff, its plan's added and dropped contracts and its own numbered lines, as that plugin's package, and both slices' returns are taken answered met and touched`, async () => {
    await withLibrary(async (library, storytree) => {
      await voiceFactory(library, async (given) => {
        const { panel, opens } = await reviewingPanel(library);
        const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [given.capability, panel] });
        const own = grownCheckout(IN_CHECKOUT_NUMBERED_EDIT, "1.1 · A wrong secret is answered 404", ADDED);
        const empty = mkdtempSync(join(tmpdir(), "qa-no-clone-"));
        const call = { library, storytree, project: library.name };
        try {
          await onFactory(clone ? given.factory : empty, async () => {
            const [kept, dropped] = given.contracts as [string, string];
            for (const slice of BOTH_SLICES) {
              const change = qa.sliceChange(increment.id, slice);
              const brief = await briefedByTool(call, { increment: increment.id, worktree: own, slice });

              assert.equal(brief.factory?.unread, undefined, `the ${slice} slice: ${brief.factory?.unread}`);
              assert.equal(brief.factory?.crossed, undefined, `the ${slice} slice: ${brief.factory?.crossed}`);
              assert.deepEqual(brief.packages, ["voice"], `the ${slice} slice`);
              assert.deepEqual(brief.contracts.map(({ id, title }) => ({ id, title })), [
                { id: opens, title: "1.1 · The panel opens on a story" },
                { id: kept, title: "1.1 · A wrong secret is answered 404" },
                { id: "voice:1.3", title: ADDED },
              ], `the ${slice} slice`);
              assert.deepEqual(brief.retired?.map(({ id, title }) => ({ id, title })), [{ id: dropped, title: "1.2 · A flood is cut off" }], `the ${slice} slice`);
              assert.deepEqual([...(brief.answer ?? [])].sort(), [kept, "voice:1.3"].sort(), `the ${slice} slice requires the plugin's touched contracts and not the storytree contract of the same number`);
              const changed = slice === "code" ? "+export const timeout = 30;" : '+test("1.1 · A wrong secret is answered 404", () => {});';
              assert.equal(briefText(brief).split("\n").filter((line) => line === changed).length, 1, `the ${slice} slice holds the plugin's diff once`);

              if (slice === "code") keepRun(own, headOf(own), []);
              const returned = sliceReturn(brief);
              const answered = await registeredTools().quality_take!({ increment: increment.id, worktree: own, slice, return: returned }, call);
              assert.ok(answered.data?.taken, answered.text);
              const recorded = (await takenRecords(storytree, library.name, change))[0]!.taken!.contracts;
              assert.deepEqual(recorded.map(({ contract, met, touched }) => ({ contract, met, touched })), returned.contracts.map(({ contract, met, touched }) => ({ contract, met, touched })), `the ${slice} slice`);
            }
          });
        } finally {
          await removeTemp(own);
          await removeTemp(empty);
        }
      });
    });
  });
}

type Slice = (typeof BOTH_SLICES)[number];
type ByDiff = {
  own: string;
  elsewhere: string;
  there(slice: Slice): Promise<Brief>;
  command(folder: string, slice: Slice): Promise<string>;
  tool(folder: string, slice: Slice, worktree?: string): Promise<string>;
};

async function byDiffOfGrownCheckout(run: (given: ByDiff) => Promise<void>): Promise<void> {
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [given.capability, panel] });
      const own = grownCheckout(IN_CHECKOUT_NUMBERED_EDIT, "1.1 · A wrong secret is answered 404", ADDED);
      const elsewhere = localCheckout("main", true);
      const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const call = { library, storytree, project: library.name };
      try {
        await onFactory(given.factory, async () => {
          const diff = execFileSync("git", ["diff", "origin/main"], { cwd: own, encoding: "utf8" });
          await run({
            own,
            elsewhere,
            there: (slice) => briefedByTool(call, { increment: increment.id, worktree: own, slice }),
            command: async (folder, slice) => {
              const context = { folder, library, project: library.name, session: "person:test", server: storytree } as never;
              return savedBrief((await verbs.get("brief")!.act({ increment: increment.id, diff, slice } as never, context, words)).text);
            },
            tool: async (folder, slice, worktree) => briefText(await briefedByTool({ ...call, folder }, { increment: increment.id, diff, slice, ...(worktree === undefined ? {} : { worktree }) })),
          });
        });
      } finally {
        await removeTemp(own);
        await removeTemp(elsewhere);
      }
    });
  });
}

function assertStandsAs(byDiff: string, there: Brief, what: string): void {
  assert.doesNotMatch(byDiff, /is crossed only/, what);
  const judged = (text: string) => text.split("\n").filter((line) => /packages it touches: |^Contracts \(|^Retired contracts \(/.test(line)).map((line) => line.replace(/^Review \d+ of /, ""));
  assert.deepEqual(judged(byDiff), judged(briefText(there)), what);
  for (const { id } of [...there.contracts, ...there.retired!]) assert.ok(byDiff.includes(id), `${what} lists ${id}`);
}

test("15.82 · `quality brief --diff` run from a checkout holding the plugin in factory/plugins briefs it as standing there, with the packages, contracts and retired contracts of the worktree's own brief, on a computer whose factory clone has no branch of the increment", async () => {
  await byDiffOfGrownCheckout(async ({ own, there, command }) => {
    for (const slice of BOTH_SLICES) {
      const worktrees = await there(slice);
      assertStandsAs(await command(own, slice), worktrees, `the ${slice} slice`);
    }
  });
});

test("15.82 · the quality_brief tool given `diff` from a session whose folder is a checkout holding the plugin briefs it as standing there, and given `diff` and `worktree` reads the worktree's standing, not the session folder's", async () => {
  await byDiffOfGrownCheckout(async ({ own, elsewhere, there, tool }) => {
    for (const slice of BOTH_SLICES) {
      const worktrees = await there(slice);
      assertStandsAs(await tool(own, slice), worktrees, `the ${slice} slice from the session's folder`);
      assertStandsAs(await tool(elsewhere, slice, own), worktrees, `the ${slice} slice from the worktree, the session's folder holding no plugin`);
      assert.match(await tool(own, slice, elsewhere), /voice is crossed only/, `the ${slice} slice of a worktree holding no plugin, the session's folder holding one`);
    }
  });
});

for (const door of ["command", "tool"] as const) {
  const asked = door === "command" ? "`quality brief --diff` run" : "the quality_brief tool given `diff`";
  test(`15.82 · ${asked} from a subfolder of a checkout holding the plugin briefs it as standing there, as from the checkout's top folder`, async () => {
    await byDiffOfGrownCheckout(async (given) => {
      const below = join(given.own, "packages", "reviewing", "src");
      mkdirSync(below, { recursive: true });
      for (const slice of BOTH_SLICES) {
        const worktrees = await given.there(slice);
        assertStandsAs(await given[door](below, slice), worktrees, `the ${slice} slice`);
      }
    });
  });
}

test("15.82 · an increment naming only a storytree capability, whose change adds a contract to the plan of a plugin standing in the checkout, is briefed with that plugin capability and its contracts read from the change's plan file", async (t) => {
  pinFactory(t);
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel, opens } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [panel] });
      const own = grownCheckout(IN_CHECKOUT_EDIT, "1.1 · A wrong secret is answered 404", "1.2 · A flood is cut off", ADDED);
      try {
        const brief = await briefedByTool({ library, storytree, project: library.name }, { increment: increment.id, worktree: own, slice: "code" });

        assert.deepEqual(brief.capabilities?.map(({ id }) => id), [panel, given.capability]);
        assert.deepEqual(brief.contracts.map(({ id }) => id), [opens, ...given.contracts, "voice:1.3"]);
        assert.equal(brief.factory?.unread, undefined, brief.factory?.unread);
        assert.equal(brief.factory?.crossed, undefined, brief.factory?.crossed);
        assert.deepEqual([...(brief.answer ?? [])].sort(), [given.contracts[0]!, "voice:1.3"].sort());
      } finally {
        await removeTemp(own);
      }
    });
  });
});

test("15.82 · a none-needed increment whose change edits a file of a capability of a plugin standing in the checkout is briefed with that capability and its contracts, its files counted as the plugin's", async (t) => {
  pinFactory(t);
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", noneNeeded: "a plugin-only change" });
      const own = driveCheckout(IN_CHECKOUT_EDIT, IN_CHECKOUT_BASE);
      try {
        const brief = await briefedByTool({ library, storytree, project: library.name }, { increment: increment.id, worktree: own, slice: "code" });

        assert.deepEqual(brief.capabilities, [{ id: given.capability, title: "1 · Connector", story: { id: given.story, title: "Talk by voice" } }]);
        assert.deepEqual(brief.contracts.map(({ id }) => id), given.contracts);
        assert.deepEqual(brief.packages, ["voice"]);
        assert.equal(brief.factory?.unread, undefined, brief.factory?.unread);
        assert.equal(brief.factory?.crossed, undefined, brief.factory?.crossed);
        assert.equal(brief.crossesNoCapability, undefined);
      } finally {
        await removeTemp(own);
      }
    });
  });
});

test("15.83 · quality take records the test evidence of a plugin standing in the checkout from the run kept there, each contract of its story passing or failing by its own numbered tests and a storytree contract of the same number by its own", async (t) => {
  pinFactory(t);
  await withLibrary(async (library, storytree) => {
    await voiceFactory(library, async (given) => {
      const { panel, opens } = await reviewingPanel(library);
      const increment = await library.addIncrement({ arc: given.arc, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [given.capability, panel] });
      const own = driveCheckout({
        ...IN_CHECKOUT_EDIT,
        [IN_CHECKOUT_TEST]: `import { test } from "node:test";\ntest("1.1 · A wrong secret is answered 404", () => {});\ntest("1.2 · A flood is cut off", () => {});\n`,
      }, { ...IN_CHECKOUT_BASE, [PANEL_FILE]: PANEL_TESTS });
      const call = { library, storytree, project: library.name };
      const change = qa.sliceChange(increment.id, "code");
      try {
        const head = headOf(own);
        keepRun(own, head, [
          { file: IN_CHECKOUT_TEST, name: "1.1 · A wrong secret is answered 404", status: "passed" },
          { file: IN_CHECKOUT_TEST, name: "1.2 · A flood is cut off", status: "failed" },
          { file: PANEL_FILE, name: "1.1 · The panel opens on a story", status: "passed" },
        ]);
        const brief = await briefedByTool(call, { increment: increment.id, worktree: own, slice: "code" });
        const answered = await registeredTools().quality_take!({ increment: increment.id, worktree: own, slice: "code", return: sliceReturn(brief) }, call);
        assert.ok(answered.data?.taken, answered.text);

        const [kept, dropped] = given.contracts as [string, string];
        assert.deepEqual(byContract((await takenRecords(storytree, library.name, change))[0]!.taken!.evidence!), byContract([
          { contract: kept, state: "passing", passed: 1, failed: 0, skipped: 0, commit: head, folder: own },
          { contract: dropped, state: "failing", passed: 0, failed: 1, skipped: 0, commit: head, folder: own },
          { contract: opens, state: "passing", passed: 1, failed: 0, skipped: 0, commit: head, folder: own },
        ]));
      } finally {
        await removeTemp(own);
      }
    });
  });
});
