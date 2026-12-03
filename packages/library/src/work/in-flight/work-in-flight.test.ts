// Capability 10 · Arcs and increments
import assert from "node:assert/strict";

import { SCHEMA_VERSIONS } from "../../project/index.js";
import { MissingReferenceError, SchemaError, type SchemaRecord, type SchemaRecords } from "../../records/index.js";
import { Knowledge } from "../../knowledge/index.js";
import { LifecycleError, type NewIncrement } from "../index.js";
import { ARC, BACKENDS, BARE_WORK, contractOn, TODAY, WORK } from "./testing/work-in-flight.js";

for (const backend of BACKENDS) {
  const contract = contractOn(backend);

  contract("10.1", "an increment belongs to one live arc, created as a proposal with its parked date, or born closed", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const before = Date.now();
    const proposal = await flight.addIncrement({ arc: arc.id, ...WORK });
    assert.equal(proposal.type, "increment");
    assert.equal(proposal.fields.status, "proposal");
    assert.equal(proposal.fields.arc, arc.id);
    assert.ok(Date.parse(proposal.fields.parked ?? "") >= before - 1000, "stamped with when it was parked");
    assert.equal(proposal.fields.outcome, undefined);
    assert.deepEqual(await records.get(proposal.id), proposal);

    const landed = await flight.addIncrement({ arc: arc.id, ...WORK, outcome: { pr: "#12", disposition: "landed" } });
    assert.equal(landed.fields.status, "closed");
    assert.equal(landed.fields.parked, undefined, "born closed, never parked");
    assert.match(landed.fields.outcome?.date ?? "", TODAY);
    assert.deepEqual({ ...landed.fields.outcome, date: undefined }, { date: undefined, pr: "#12", disposition: "landed" });

    const story = await work.addStory({ title: "Visitor can sign up" });
    const retired = await flight.createArc(ARC);
    await records.retire(retired.id, "withdrawn");
    const history = await transactions.history();
    for (const [fields, field] of [
      [{ arc: "arc_000000000000", ...WORK }, "arc"],
      [{ arc: story.id, ...WORK }, "arc"],
      [{ arc: retired.id, ...WORK }, "arc"],
      [{ arc: arc.id, ...WORK, remedies: [story.id] }, "remedies"],
    ] as Array<[NewIncrement, string]>) {
      await assert.rejects(flight.addIncrement(fields), (error: unknown) => error instanceof MissingReferenceError && error.field === field);
    }
    assert.deepEqual(await transactions.history(), history, "nothing was written");
    assert.deepEqual((await flight.arcView(arc.id))?.increments.map(({ id }) => id), [proposal.id, landed.id]);
  });

  contract("10.2", "an increment moves only forward, and closing records date, pull request, note and outcome; a close with no pull request needs a note", async ({ work, flight, transactions }) => {
    const arc = await flight.createArc(ARC);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await assert.rejects(flight.advanceIncrement(increment.id, "ready" as never), LifecycleError, "there is no ready step (ADR-0909 D4)");
    assert.equal((await flight.advanceIncrement(increment.id, "active"))?.fields.status, "active");

    const history = await transactions.history();
    await assert.rejects(flight.advanceIncrement(increment.id, "proposal" as never), LifecycleError, "never backward");
    await assert.rejects(flight.advanceIncrement(increment.id, "active"), LifecycleError, "never in place");
    await assert.rejects(
      flight.closeIncrement(increment.id, { disposition: "withdrawn" }),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("outcome") && error.message.includes('"note"'),
      "a close with no pull request and no note is refused, naming the note it needs",
    );
    await assert.rejects(
      flight.closeIncrement(increment.id, { pr: "#3" } as never),
      (error: unknown) => error instanceof SchemaError && error.message.includes("disposition"),
      "a close says whether it landed, failed or was withdrawn",
    );
    assert.deepEqual(await transactions.history(), history, "nothing was written");

    const closed = await flight.closeIncrement(increment.id, { note: "Superseded by the magic link", disposition: "withdrawn" });
    assert.equal(closed?.fields.status, "closed");
    assert.match(closed?.fields.outcome?.date ?? "", TODAY);
    assert.equal(closed?.fields.outcome?.note, "Superseded by the magic link");
    assert.equal(closed?.fields.outcome?.disposition, "withdrawn");
    await assert.rejects(flight.closeIncrement(increment.id, { pr: "#4", disposition: "landed" }), LifecycleError, "closed is final");
    await assert.rejects(flight.advanceIncrement(increment.id, "active"), LifecycleError);

    const other = await flight.addIncrement({ arc: arc.id, ...WORK });
    const merged = await flight.closeIncrement(other.id, { pr: "#5", disposition: "landed" });
    assert.deepEqual({ ...merged?.fields.outcome, date: undefined }, { date: undefined, pr: "#5", disposition: "landed" });
    assert.equal(await flight.closeIncrement("increment_000000000000", { pr: "#6", disposition: "landed" }), null);
  });

  contract("10.2", "a closed outcome can be corrected with a reason kept in history, without reopening it or losing its closure date", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    const landed = { disposition: "landed" as const, pr: "#857" };
    const reason = "Its own pull request merged; withdrawn was recorded by mistake";
    for (const status of ["proposal", "active"] as const) {
      if (status === "active") await flight.advanceIncrement(increment.id, status);
      const before = await transactions.history();
      await assert.rejects(flight.correctIncrementClosure(increment.id, landed, reason), /must be closed/);
      assert.deepEqual(await transactions.history(), before, "correcting open work writes nothing");
    }
    const original = { date: "2026-10-01", disposition: "withdrawn" as const, note: "Mistaken for superseded work" };
    const closed = await flight.closeIncrement(increment.id, original);
    const before = await transactions.history();
    for (const why of [undefined, "", "  \n  "]) {
      await assert.rejects(flight.correctIncrementClosure(increment.id, landed, why as string), /reason/);
    }
    await assert.rejects(flight.correctIncrementClosure(increment.id, { disposition: "failed" }, reason), SchemaError);
    await assert.rejects(flight.correctIncrementClosure(increment.id, { ...landed, disposition: "other" as never }, reason), SchemaError);
    assert.equal(await flight.correctIncrementClosure("increment_000000000000", landed, reason), null);
    assert.equal(await flight.correctIncrementClosure(arc.id, landed, reason), null);
    assert.deepEqual(await transactions.history(), before, "every refused correction leaves history unchanged");

    const corrected = await flight.correctIncrementClosure(increment.id, landed, reason, { actor: "session:correction" });
    assert.deepEqual(corrected?.fields, { ...closed?.fields, outcome: { ...landed, date: original.date }, escape: "none" });
    assert.deepEqual(await records.get(increment.id), corrected);
    assert.equal((await flight.arcView(arc.id))?.state, "closed");
    const history = await transactions.history();
    assert.deepEqual(history.slice(0, -1), before, "the original history remains intact");
    assert.equal(history.length, before.length + 1, "one correction is one write");
    assert.equal(history.at(-1)?.reason, reason);
    assert.equal(history.at(-1)?.actor, "session:correction");
    assert.deepEqual(history.at(-1)?.record.fields["outcome"], corrected?.fields.outcome);

    const replacement = { disposition: "failed" as const, date: "2026-10-02", note: "The linked pull request belonged to other work" };
    const revised = await flight.correctIncrementClosure(increment.id, replacement, "Correct the date and remove the unrelated pull request");
    assert.deepEqual(revised?.fields.outcome, replacement, "an explicit date replaces the old one and an omitted PR is removed");
    assert.equal(revised?.fields.status, "closed");
    await assert.rejects(flight.closeIncrement(increment.id, landed), LifecycleError, "correction does not permit a second close");
    await assert.rejects(flight.advanceIncrement(increment.id, "active"), LifecycleError, "correction does not reopen work");
  });

  contract("10.7", "an increment stored as ready, a step ADR-0909 D4 retired, reads as a proposal keeping its parked date, and an edit stores it so", async ({ flight, records, transactions, work }) => {
    const arc = await flight.createArc(ARC);
    const parked = "2026-10-01T06:26:04.938Z";
    await transactions.save({ id: "increment-ready", type: "increment", version: 1, fields: { arc: arc.id, ...WORK, status: "ready", parked } });
    const upgraded = await records.get("increment-ready");
    assert.equal(upgraded?.version, SCHEMA_VERSIONS.increment);
    assert.deepEqual(upgraded?.fields, { arc: arc.id, ...WORK, status: "proposal", parked });
    assert.deepEqual((await flight.arcView(arc.id))?.increments.map(({ fields }) => fields.status), ["proposal"]);
    await flight.editIncrement("increment-ready", { title: "Renamed" });
    const stored = await transactions.get("increment-ready");
    assert.equal(stored?.version, SCHEMA_VERSIONS.increment, "an edit stores it upgraded, in place");
    assert.equal(stored?.fields["status"], "proposal");
    assert.equal((await flight.advanceIncrement("increment-ready", "active"))?.fields.status, "active", "claiming it starts it");
  });

  contract("10.11", "an increment carries a capabilities list naming live capabilities only, empty by default and editable after parking, and cites anything else through links; one stored with touches reads them split, and an edit stores it so", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const parked = await flight.addIncrement({ arc: arc.id, ...WORK });
    assert.equal(parked.fields.capabilities, undefined, "parked with the list empty");

    const history = await transactions.history();
    for (const [fields, field] of [
      [{ capabilities: [story.id] }, "capabilities"],
      [{ capabilities: ["capability_000000000000"] }, "capabilities"],
      [{ links: ["decision_000000000000"] }, "links"],
    ] as Array<[{ capabilities?: string[]; links?: string[] }, string]>) {
      await assert.rejects(flight.addIncrement({ arc: arc.id, ...WORK, ...fields }), (error: unknown) => error instanceof MissingReferenceError && error.field === field);
      await assert.rejects(flight.editIncrement(parked.id, fields), (error: unknown) => error instanceof MissingReferenceError && error.field === field);
    }
    await assert.rejects(flight.addIncrement({ arc: arc.id, ...WORK, touches: [capability.id] } as NewIncrement), SchemaError, "touches is retired");
    assert.deepEqual(await transactions.history(), history, "nothing was written");

    await flight.advanceIncrement(parked.id, "active");
    const filled = await flight.editIncrement(parked.id, { capabilities: [capability.id], links: [story.id] });
    assert.deepEqual([filled?.fields.capabilities, filled?.fields.links], [[capability.id], [story.id]], "the claiming session fills it");

    await transactions.save({ id: "increment-touches", type: "increment", version: 2, fields: { arc: arc.id, ...WORK, status: "proposal", parked: "2026-10-01T06:26:04.938Z", touches: [story.id, capability.id] } });
    const upgraded = (await records.get("increment-touches")) as SchemaRecord<"increment"> | null;
    assert.equal(upgraded?.version, 3);
    assert.deepEqual([upgraded?.fields.capabilities, upgraded?.fields.links, (upgraded?.fields as Record<string, unknown>)["touches"]], [[capability.id], [story.id], undefined]);
    await flight.editIncrement("increment-touches", { title: "Renamed" });
    const stored = await transactions.get("increment-touches");
    assert.equal(stored?.version, 3, "an edit stores it upgraded, in place");
    assert.deepEqual([stored?.fields["capabilities"], stored?.fields["links"], stored?.fields["touches"]], [[capability.id], [story.id], undefined]);
  });

  contract("10.9", "an active increment returns to proposal keeping its parked date; a proposal or closed one is refused with nothing written", async ({ work, flight, transactions }) => {
    const arc = await flight.createArc(ARC);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    const history = await transactions.history();
    await assert.rejects(flight.returnIncrement(increment.id), LifecycleError, "a proposal is already one");
    assert.deepEqual(await transactions.history(), history, "nothing was written");

    await flight.advanceIncrement(increment.id, "active");
    const returned = await flight.returnIncrement(increment.id);
    assert.equal(returned?.fields.status, "proposal");
    assert.equal(returned?.fields.parked, increment.fields.parked, "keeps the day it was parked");
    assert.equal((await flight.advanceIncrement(increment.id, "active"))?.fields.status, "active", "claiming it starts it again");

    await flight.closeIncrement(increment.id, { pr: "#7", disposition: "landed" });
    const closed = await transactions.history();
    await assert.rejects(flight.returnIncrement(increment.id), LifecycleError, "closed is final");
    assert.deepEqual(await transactions.history(), closed, "nothing was written");
    assert.equal(await flight.returnIncrement("increment_000000000000"), null);
  });

  const report = async (records: SchemaRecords, judgement: Record<string, string> = {}): Promise<string> => {
    const knowledge = new Knowledge(records);
    const filed = await knowledge.writeKnowledge("friction", { title: "The seed refused", description: "One line", statement: "It refused", evidence: "`pnpm seed` exit code 1", impact: "The seed waits" });
    if (Object.keys(judgement).length > 0) await knowledge.editNote(filed.id, judgement);
    return filed.id;
  };
  const frictionOf = async (records: SchemaRecords, id: string): Promise<Record<string, unknown>> => ((await records.get(id))?.fields ?? {}) as Record<string, unknown>;

  contract("10.46", "closing an increment as landed resolves each friction in its remedies, stamped with its pull request or else the increment, and a closure corrected to landed does the same", async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const routed = await report(records, { route: "tool", routeReason: "Build the verb" });
    const unjudged = await report(records);
    const dismissed = await report(records, { route: "nothing", routeReason: "A one-off" });
    const untouched = await report(records, { route: "tool", routeReason: "Another fix" });
    const fix = await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [routed, unjudged, dismissed] });
    await flight.closeIncrement(fix.id, { pr: "1290", disposition: "landed" });
    for (const id of [routed, unjudged, dismissed]) {
      const fields = await frictionOf(records, id);
      assert.deepEqual([fields["state"], fields["dischargedBy"]], ["resolved", "#1290"], `${id} is resolved, stamped with the pull request`);
    }
    assert.equal((await frictionOf(records, untouched))["state"], "routed", "a report it does not remedy is left");

    const noted = await report(records, { route: "process", routeReason: "Write it down" });
    const quiet = await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [noted] });
    await flight.closeIncrement(quiet.id, { note: "Landed with the docs", disposition: "landed" });
    assert.deepEqual([(await frictionOf(records, noted))["state"], (await frictionOf(records, noted))["dischargedBy"]], ["resolved", quiet.id], "with no pull request the increment is the stamp");

    const late = await report(records, { route: "adr", routeReason: "Decide it" });
    const misread = await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [late] });
    await flight.closeIncrement(misread.id, { note: "Thought it failed", disposition: "failed" });
    await flight.correctIncrementClosure(misread.id, { pr: "#77", disposition: "landed" }, "It landed after all");
    assert.deepEqual([(await frictionOf(records, late))["state"], (await frictionOf(records, late))["dischargedBy"]], ["resolved", "#77"], "a closure corrected to landed resolves it");
  });

  contract("10.47", "closing an increment failed or withdrawn reopens each friction it left routed unless another open increment remedies it, and a closure corrected from landed reopens those it resolved", async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    for (const disposition of ["failed", "withdrawn"] as const) {
      const owed = await report(records, { route: "tool", routeReason: "Build the verb" });
      const shared = await report(records, { route: "tool", routeReason: "Build the other verb" });
      const settled = await report(records, { route: "process", routeReason: "Fixed already", dischargedBy: "#3" });
      await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [shared] });
      const attempt = await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [owed, shared, settled] });
      await flight.closeIncrement(attempt.id, { note: "It did not work", disposition });
      const reopened = await frictionOf(records, owed);
      assert.deepEqual([reopened["state"], reopened["route"], reopened["routeReason"]], ["open", undefined, undefined], `closed ${disposition}, its remedy owed is back in the drain`);
      assert.deepEqual([(await frictionOf(records, shared))["state"], (await frictionOf(records, shared))["route"]], ["routed", "tool"], "another open increment still remedies it");
      assert.deepEqual([(await frictionOf(records, settled))["state"], (await frictionOf(records, settled))["dischargedBy"]], ["resolved", "#3"], "a report already resolved stays so");
    }

    const resolved = await report(records, { route: "tool", routeReason: "Build it" });
    const elsewhere = await report(records, { route: "tool", routeReason: "Built elsewhere", dischargedBy: "#5" });
    const wrong = await flight.addIncrement({ arc: arc.id, ...WORK, remedies: [resolved, elsewhere] });
    await flight.closeIncrement(wrong.id, { pr: "#40", disposition: "landed" });
    await flight.correctIncrementClosure(wrong.id, { note: "Reverted", disposition: "failed" }, "It was reverted");
    const back = await frictionOf(records, resolved);
    assert.deepEqual([back["state"], back["dischargedBy"], back["route"]], ["open", undefined, undefined], "a closure corrected from landed reopens what it resolved");
    assert.deepEqual([(await frictionOf(records, elsewhere))["state"], (await frictionOf(records, elsewhere))["dischargedBy"]], ["resolved", "#5"], "one another landing stamped stays resolved");
  });

  contract("10.19", "an increment may name the one machine that can take it: parked with it, edited to another, and cleared by an edit that removes the field; an empty name is refused with nothing written", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK, machine: "laptop" });
    assert.equal(increment.fields.machine, "laptop");
    assert.equal((await flight.addIncrement({ arc: arc.id, ...WORK })).fields.machine, undefined, "none named, any machine");
    assert.equal((await flight.editIncrement(increment.id, { machine: "mint" }))?.fields.machine, "mint");
    const history = await transactions.history();
    await assert.rejects(flight.editIncrement(increment.id, { machine: "" }), SchemaError);
    assert.deepEqual(await transactions.history(), history, "nothing was written");
    const cleared = await flight.editIncrement(increment.id, { machine: undefined });
    assert.equal("machine" in (cleared?.fields ?? {}), false, "cleared, it names no machine");
    assert.deepEqual((await records.get(increment.id))?.fields, cleared?.fields);
  });

  contract("10.23", "an increment names the escape it fixes: the pull request or increment that caused it and the story it hit, a pull request also by its merge commit, so a number either repository history could hold names one change; set by parking or editing and cleared by an edit; a cause, commit or story that is not one, or a pull request without its commit, is refused with nothing written", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const culprit = await flight.addIncrement({ arc: arc.id, ...WORK });
    const fix = await flight.addIncrement({ arc: arc.id, ...WORK, escape: { causedBy: "#1234", commit: "9807a1e", story: story.id } });
    assert.deepEqual(fix.fields.escape, { causedBy: "#1234", commit: "9807a1e", story: story.id });
    assert.deepEqual((await flight.editIncrement(fix.id, { escape: { causedBy: culprit.id, story: story.id } }))?.fields.escape, { causedBy: culprit.id, story: story.id });
    const history = await transactions.history();
    for (const escape of [{ causedBy: "last week", story: story.id }, { causedBy: "#", story: story.id }, { causedBy: story.id, story: story.id }, { causedBy: "#9", story: story.id }, { causedBy: "9", story: story.id }, { causedBy: "#9", commit: "not-hex", story: story.id }, { causedBy: "#9", commit: "abc12", story: story.id }]) {
      await assert.rejects(flight.editIncrement(fix.id, { escape }), SchemaError);
    }
    for (const [escape, field] of [[{ causedBy: "increment_000000000000", story: story.id }, "escape.causedBy"], [{ causedBy: "#9", commit: "415afe5", story: culprit.id }, "escape.story"]] as const) {
      await assert.rejects(flight.editIncrement(fix.id, { escape }), (error: unknown) => error instanceof MissingReferenceError && error.field === field);
    }
    assert.deepEqual(await transactions.history(), history, "nothing was written");
    await records.edit(fix.id, { escape: { causedBy: "#2", story: story.id } });
    assert.deepEqual((await flight.editIncrement(fix.id, { title: "Mend sign-up" }))?.fields.escape, { causedBy: "#2", story: story.id }, "one recorded before commits were asked for stays readable and editable");
    const cleared = await flight.editIncrement(fix.id, { escape: undefined });
    assert.equal("escape" in (cleared?.fields ?? {}), false, "cleared, it names no escape");
    assert.deepEqual((await records.get(fix.id))?.fields, cleared?.fields);
  });

  contract("10.41", "an escape keeps the story it hit after that story is retired: an edit naming the story the escape already records is accepted, so its commit can still be added, while naming any other story that is not live is refused with nothing written", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const moved = await work.addStory({ title: "Code review" });
    const other = await work.addStory({ title: "Website" });
    const fix = await flight.addIncrement({ arc: arc.id, ...WORK });
    await records.edit(fix.id, { escape: { causedBy: "#1803", story: moved.id } });
    await records.retire(moved.id, "moved into a plugin");
    await records.retire(other.id, "moved to another project");
    const history = await transactions.history();
    await assert.rejects(flight.editIncrement(fix.id, { escape: { causedBy: "#1803", commit: "125330d", story: other.id } }), (error: unknown) => error instanceof MissingReferenceError && error.field === "escape.story");
    assert.deepEqual(await transactions.history(), history, "nothing was written");
    const corrected = await flight.editIncrement(fix.id, { escape: { causedBy: "#1803", commit: "125330d", story: moved.id } });
    assert.deepEqual(corrected?.fields.escape, { causedBy: "#1803", commit: "125330d", story: moved.id });
    assert.deepEqual(((await records.get(fix.id))?.fields as { escape?: unknown }).escape, corrected?.fields.escape);
  });

  contract("10.42", "an increment from the owner's answer, landed with a note and no pull request, records an FYI of what it found, so it is offered to him until heard; one with a pull request, not landed, not from his answer, or whose note raises a new question to him records none", async ({ flight, transactions }) => {
    const fyis = async () => (await transactions.list("fyi")).map(({ fields }) => fields);
    const arc = await flight.createArc(ARC);
    const findings = "Findings: all junk, no real change.";
    const check = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Check main", body: "From a voice note (note voice.note_c8ff1fd5c25c)." });
    await flight.closeIncrement(check.id, { note: findings, disposition: "landed" }, { actor: "session:lane" });
    const [fyi, ...more] = await fyis();
    assert.deepEqual(more, []);
    assert.deepEqual({ ...fyi, at: undefined }, { title: "What your answer found: Check main", what: findings, about: check.id, by: "session:lane", at: undefined }, "it carries the findings, about the increment, unheard");

    const settled = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Settled check", body: "Settled on question_0dd10e796878 (option A)." });
    await flight.closeIncrement(settled.id, { note: "Nothing found", disposition: "landed" });
    const born = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Born closed", body: "From voice.note_aee6429a7a68.", outcome: { note: "Done by hand", disposition: "landed" } });
    assert.deepEqual((await fyis()).map(({ about }) => about).sort(), [check.id, settled.id, born.id].sort(), "a question he settled, or work recorded already closed, counts too");

    const built = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Built", body: "From voice.note_c8ff1fd5c25c." });
    await flight.closeIncrement(built.id, { pr: "#9", note: "Built it", disposition: "landed" });
    const dropped = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Dropped", body: "From voice.note_c8ff1fd5c25c." });
    await flight.closeIncrement(dropped.id, { note: "Overtaken", disposition: "withdrawn" });
    const plain = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.closeIncrement(plain.id, { note: "Checked", disposition: "landed" });
    assert.equal((await fyis()).length, 3, "a pull request shows it, a close that did not land found nothing, and other work is not his answer");
    const asked = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Asked", body: "Settled on question_0dd10e796878." });
    await flight.closeIncrement(asked.id, { note: "Raised question_423692e9d7da: the rest is his call.", disposition: "landed" });
    assert.equal((await fyis()).length, 3, "a result that is a new question reaches him as that question, not again as an FYI");
  });

  contract("10.30", "a landed increment says whether it fixed an escape: one naming none is recorded as fixing none when it lands, closed or parked closed, while one naming its escape keeps it and a close that does not land says nothing", async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const plain = await flight.addIncrement({ arc: arc.id, ...WORK });
    assert.equal((await flight.closeIncrement(plain.id, { pr: "#5", disposition: "landed" }))?.fields.escape, "none");
    assert.equal(((await records.get(plain.id))?.fields as { escape?: unknown }).escape, "none");
    const fix = await flight.addIncrement({ arc: arc.id, ...WORK, escape: { causedBy: "#4", commit: "415afe5", story: story.id } });
    assert.deepEqual((await flight.closeIncrement(fix.id, { pr: "#6", disposition: "landed" }))?.fields.escape, { causedBy: "#4", commit: "415afe5", story: story.id });
    const born = await flight.addIncrement({ arc: arc.id, ...WORK, outcome: { pr: "#7", disposition: "landed" } });
    assert.equal(born.fields.escape, "none");
    const dropped = await flight.addIncrement({ arc: arc.id, ...WORK });
    const withdrawn = await flight.closeIncrement(dropped.id, { note: "Overtaken", disposition: "withdrawn" });
    assert.equal("escape" in (withdrawn?.fields ?? {}), false, "work that did not land answers nothing");
    const relanded = await flight.correctIncrementClosure(dropped.id, { pr: "#8", disposition: "landed" }, "It landed after all");
    assert.equal(relanded?.fields.escape, "none", "a closure corrected to landed answers as a landing does");
    assert.equal(((await records.get(dropped.id))?.fields as { escape?: unknown }).escape, "none");
    const unlanded = await flight.correctIncrementClosure(dropped.id, { note: "Reverted", disposition: "failed" }, "It was reverted");
    assert.equal("escape" in (unlanded?.fields ?? {}), false, "corrected away from landed, it answers nothing again");
    const refixed = await flight.correctIncrementClosure(fix.id, { note: "Reverted", disposition: "failed" }, "It was reverted");
    assert.deepEqual(refixed?.fields.escape, { causedBy: "#4", commit: "415afe5", story: story.id }, "a named escape is kept");
  });

  contract("10.24", "an increment carries a risk line: its tier, rating, depth, radius, depth flags, the stories it touches and the day read, set and cleared by an edit; a tier, number or day out of range, or a story that is not one, is refused with nothing written", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    const risk = { tier: "high" as const, rating: 8, depth: 3, radius: 2, flags: ["destructive schema"], stories: [story.id], read: "2026-10-23" };
    assert.deepEqual((await flight.editIncrement(increment.id, { risk }))?.fields.risk, risk);
    const history = await transactions.history();
    for (const bad of [{ ...risk, tier: "severe" }, { ...risk, rating: 11 }, { ...risk, depth: 0 }, { ...risk, radius: 5 }, { ...risk, read: "today" }, { ...risk, flags: [""] }]) {
      await assert.rejects(flight.editIncrement(increment.id, { risk: bad as never }), SchemaError, JSON.stringify(bad));
    }
    await assert.rejects(flight.editIncrement(increment.id, { risk: { ...risk, stories: [increment.id] } }), (error: unknown) => error instanceof MissingReferenceError && error.field === "risk.stories");
    assert.deepEqual(await transactions.history(), history, "nothing was written");
    const cleared = await flight.editIncrement(increment.id, { risk: undefined });
    assert.equal("risk" in (cleared?.fields ?? {}), false, "cleared, it carries no risk line");
    assert.deepEqual((await records.get(increment.id))?.fields, cleared?.fields);
  });
}
