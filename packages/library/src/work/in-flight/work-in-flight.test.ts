import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { SCHEMA_VERSIONS } from "../../project/index.js";
import { MissingReferenceError, SchemaError, type SchemaRecord } from "../../records/index.js";
import { LifecycleError, WorkInFlight, type NewIncrement } from "../index.js";
import { ARC, ASK, BACKENDS, BARE_WORK, laterThan, TODAY, WORK } from "./testing/work-in-flight.js";
import { withLibrary } from "./testing/with-library.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("10.1 an increment belongs to one live arc, created as a proposal with its parked date, or born closed", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
    ] as Array<[NewIncrement, string]>) {
      await assert.rejects(flight.addIncrement(fields), (error: unknown) => error instanceof MissingReferenceError && error.field === field);
    }
    assert.deepEqual(await transactions.history(), history, "nothing was written");
    assert.deepEqual((await flight.arcView(arc.id))?.increments.map(({ id }) => id), [proposal.id, landed.id]);
  }));

  test("10.2 an increment moves only forward, and closing records date, pull request, note and outcome; a close with no pull request needs a note", () => withLibrary(backend, async ({ work, flight, transactions }) => {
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
  }));

  test("10.2 a closed outcome can be corrected with a reason kept in history, without reopening it or losing its closure date", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("10.7 an increment stored as ready, a step ADR-0909 D4 retired, reads as a proposal keeping its parked date, and an edit stores it so", () => withLibrary(backend, async ({ flight, records, transactions, work }) => {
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
  }));

  test("10.11 an increment carries a capabilities list naming live capabilities only, empty by default and editable after parking, and cites anything else through links; one stored with touches reads them split, and an edit stores it so", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
    assert.equal(upgraded?.version, SCHEMA_VERSIONS.increment);
    assert.deepEqual([upgraded?.fields.capabilities, upgraded?.fields.links, (upgraded?.fields as Record<string, unknown>)["touches"]], [[capability.id], [story.id], undefined]);
    await flight.editIncrement("increment-touches", { title: "Renamed" });
    const stored = await transactions.get("increment-touches");
    assert.equal(stored?.version, SCHEMA_VERSIONS.increment, "an edit stores it upgraded, in place");
    assert.deepEqual([stored?.fields["capabilities"], stored?.fields["links"], stored?.fields["touches"]], [[capability.id], [story.id], undefined]);
  }));

  test("10.9 an active increment returns to proposal keeping its parked date; a proposal or closed one is refused with nothing written", () => withLibrary(backend, async ({ work, flight, transactions }) => {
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
  }));

  test("10.19 an increment may name the one machine that can take it: parked with it, edited to another, and cleared by an edit that removes the field; an empty name is refused with nothing written", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("10.23 an increment names the escape it fixes: the pull request or increment that caused it and the story it hit, a pull request also by its merge commit, so a number either repository history could hold names one change; set by parking or editing and cleared by an edit; a cause, commit or story that is not one, or a pull request without its commit, is refused with nothing written", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("10.41 an escape keeps the story it hit after that story is retired: an edit naming the story the escape already records is accepted, so its commit can still be added, while naming any other story that is not live is refused with nothing written", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("10.42 an increment from the owner's answer, landed with a note and no pull request, records an FYI of what it found, answering the first voice note its body or links name, so it is offered to him until heard; one with a pull request, not landed, not from his answer, or whose findings were raised as new questions since it was opened, named in its note or its body, records none", () => withLibrary(backend, async ({ flight, records, transactions }) => {
    const fyis = async () => (await transactions.list("fyi")).map(({ fields }) => fields);
    const arc = await flight.createArc(ARC);
    const findings = "Findings: all junk, no real change.";
    const check = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Check main", body: "From a voice note (note voice.note_c8ff1fd5c25c)." });
    await flight.closeIncrement(check.id, { note: findings, disposition: "landed" }, { actor: "session:lane" });
    const [fyi, ...more] = await fyis();
    assert.deepEqual(more, []);
    assert.deepEqual({ ...fyi, at: undefined }, { title: "What your answer found: Check main", what: findings, about: check.id, by: "session:lane", at: undefined, answers: "voice.note_c8ff1fd5c25c" }, "it carries the findings, about the increment, answering the voice note, unheard");

    const settled = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Settled check", body: "Settled on question_0dd10e796878 (option A)." });
    await flight.closeIncrement(settled.id, { note: "Nothing found", disposition: "landed" });
    const born = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Born closed", body: "From voice.note_aee6429a7a68.", outcome: { note: "Done by hand", disposition: "landed" } });
    assert.deepEqual((await fyis()).map(({ about }) => about).sort(), [check.id, settled.id, born.id].sort(), "a question he settled, or work recorded already closed, counts too");
    const answersOf = async (id: string) => (await fyis()).find(({ about }) => about === id)?.answers;
    assert.equal(await answersOf(settled.id), undefined, "a body naming only a question answers no note");
    assert.equal(await answersOf(born.id), "voice.note_aee6429a7a68", "work recorded already closed answers the note too");
    const several = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Several", body: "Settled on question_0dd10e796878, from voice.note_111111111111 and voice.note_222222222222." });
    await flight.closeIncrement(several.id, { note: "Nothing found", disposition: "landed" });
    assert.equal(await answersOf(several.id), "voice.note_111111111111", "the first voice note the body names");

    const built = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Built", body: "From voice.note_c8ff1fd5c25c." });
    await flight.closeIncrement(built.id, { pr: "#9", note: "Built it", disposition: "landed" });
    const dropped = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Dropped", body: "From voice.note_c8ff1fd5c25c." });
    await flight.closeIncrement(dropped.id, { note: "Overtaken", disposition: "withdrawn" });
    const plain = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.closeIncrement(plain.id, { note: "Checked", disposition: "landed" });
    assert.equal((await fyis()).length, 4, "a pull request shows it, a close that did not land found nothing, and other work is not his answer");
    const asked = await flight.addIncrement({ arc: arc.id, ...BARE_WORK, title: "Asked", body: "Settled on question_0dd10e796878." });
    await flight.closeIncrement(asked.id, { note: "Raised question_423692e9d7da: the rest is his call.", disposition: "landed" });
    assert.equal((await fyis()).length, 4, "a result that is a new question reaches him as that question, not again as an FYI");

    const aboutIt = async (id: string) => (await fyis()).filter(({ about }) => about === id).length;
    const later = () => laterThan({ createdAt: new Date().toISOString() });
    const research = await records.create("research", { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" });
    const voiced = { ...BARE_WORK, body: "From voice.note_c8ff1fd5c25c." };
    const claimed = await flight.addIncrement({ arc: arc.id, ...voiced, title: "Claimed then asked", links: [research.id] });
    await flight.advanceIncrement(claimed.id, "active");
    await later();
    const raised = await flight.raiseQuestion({ arc: arc.id, ...ASK, context: `Found while doing ${claimed.id}` });
    await flight.editIncrement(claimed.id, { appendBody: `Raised ${raised.id}.` });
    await flight.closeIncrement(claimed.id, { note: `Raised ${raised.id}: the rest is his call.`, disposition: "landed" });
    assert.equal(await aboutIt(claimed.id), 0, "a question naming the increment, raised since it was claimed and written into its body before the close, is the findings reaching him");

    const studied = await flight.addIncrement({ arc: arc.id, ...voiced, title: "Studied then asked", links: [research.id] });
    await flight.advanceIncrement(studied.id, "active");
    await later();
    const cited = await flight.raiseQuestion({ arc: arc.id, ...ASK, links: [research.id] });
    await flight.editIncrement(studied.id, { appendBody: `Raised ${cited.id}.` });
    await flight.closeIncrement(studied.id, { note: `Raised ${cited.id}: the rest is his call.`, disposition: "landed" });
    assert.equal(await aboutIt(studied.id), 0, "a question linking research the increment links counts the same");

    const unrelated = await flight.addIncrement({ arc: arc.id, ...voiced, title: "Unrelated question" });
    await flight.advanceIncrement(unrelated.id, "active");
    await later();
    const elsewhere = await flight.raiseQuestion({ arc: arc.id, ...ASK });
    await flight.editIncrement(unrelated.id, { appendBody: `Settled on ${elsewhere.id}.` });
    await flight.closeIncrement(unrelated.id, { note: `Mentions ${elsewhere.id} only.`, disposition: "landed" });
    assert.equal(await aboutIt(unrelated.id), 1, "a question raised since it was claimed that neither names the increment nor links its research is not its findings");

    const older = await flight.addIncrement({ arc: arc.id, ...voiced, title: "Asked before opening" });
    const before = await flight.raiseQuestion({ arc: arc.id, ...ASK, context: `Raised for ${older.id}` });
    await flight.editIncrement(older.id, { appendBody: `Settled on ${before.id}.` });
    await later();
    await flight.advanceIncrement(older.id, "active");
    await flight.closeIncrement(older.id, { note: `Settled on ${before.id}: nothing more found.`, disposition: "landed" });
    assert.equal(await aboutIt(older.id), 1, "a question raised before the increment was opened is not its findings, so the FYI is still written");
  }));

  test("10.30 a landed increment says whether it fixed an escape: one naming none is recorded as fixing none when it lands, closed or parked closed, while one naming its escape keeps it and a close that does not land says nothing", () => withLibrary(backend, async ({ work, flight, records }) => {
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
  }));

  test("10.73 an increment made read-only work by its own rules, its arc's rules or its needs clause is refused a capabilities list, naming what makes it read-only and pointing to links, naming --leaves-out and the arc only when the arc's rules make it read-only, and nothing is written", () => withLibrary(backend, async ({ work, flight, transactions }) => {
    const arc = await flight.createArc(ARC);
    const readOnlyArc = await flight.createArc({ ...ARC, rules: "- Code carries no comments\n- Read-only: this arc studies, it never writes." });
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const history = await transactions.history();
    const refused = async (fields: NewIncrement, makes: string, leavesOut?: string): Promise<void> => {
      await assert.rejects(
        flight.addIncrement({ ...fields, capabilities: [capability.id] }),
        (error: unknown) => error instanceof Error && error.message.includes(makes) && error.message.includes("links") && (leavesOut === undefined ? !error.message.includes("--leaves-out") : error.message.includes(`--leaves-out ${leavesOut}`)),
        leavesOut === undefined ? `refused, naming ${makes} and links, never --leaves-out` : `refused, naming ${makes}, links and --leaves-out ${leavesOut}`,
      );
    };
    await refused({ arc: arc.id, ...WORK, rules: "Read-only: study the form, claim nothing." }, "Read-only: study the form, claim nothing.");
    await refused({ arc: arc.id, ...WORK, rules: "- Code carries no comments\n- library-only: reads the library." }, "library-only: reads the library.");
    await refused({ arc: readOnlyArc.id, ...WORK }, "Read-only: this arc studies, it never writes.", readOnlyArc.id);
    await refused({ arc: arc.id, ...WORK, body: "needs: read-only. Then read the form." }, "needs: read-only");
    assert.deepEqual(await transactions.history(), history, "nothing was written");

    const studied = await flight.addIncrement({ arc: readOnlyArc.id, ...WORK, links: [capability.id] });
    assert.deepEqual([studied.fields.capabilities, studied.fields.links], [undefined, [capability.id]], "a read-only increment is parked with an empty list and names what it studies on its links");
  }));

  test("10.73 an edit that would leave an increment read-only work with a capabilities list is refused, naming --leaves-out and the arc when the arc's rules make it read-only, and writes nothing, while an edit emptying the list is never refused", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const readOnlyArc = await flight.createArc({ ...ARC, rules: "- Read-only: this arc studies, it never writes." });
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const listing = await flight.addIncrement({ arc: arc.id, ...WORK, capabilities: [capability.id] });
    const bare = await flight.addIncrement({ arc: readOnlyArc.id, ...WORK });
    const history = await transactions.history();
    await assert.rejects(
      flight.editIncrement(listing.id, { rules: "Read-only: study the form." }),
      (error: unknown) => error instanceof Error && error.message.includes("Read-only: study the form.") && error.message.includes("links"),
      "a rules edit that makes a listing increment read-only is refused",
    );
    await assert.rejects(
      flight.editIncrement(listing.id, { body: "needs: read-only." }),
      (error: unknown) => error instanceof Error && error.message.includes("needs: read-only"),
      "so is a body edit whose needs clause says read-only",
    );
    await assert.rejects(
      flight.editIncrement(bare.id, { capabilities: [capability.id] }),
      (error: unknown) => error instanceof Error && error.message.includes("Read-only: this arc studies, it never writes.") && error.message.includes("links") && error.message.includes(`--leaves-out ${readOnlyArc.id}`),
      "listing a capability on a read-only increment is refused, naming --leaves-out and its arc",
    );
    assert.deepEqual(await transactions.history(), history, "the refused edits wrote nothing");

    await records.edit(listing.id, { rules: "Read-only: study the form." });
    const emptied = await flight.editIncrement(listing.id, { capabilities: [] });
    assert.equal(emptied?.fields.rules, "Read-only: study the form.");
    assert.deepEqual(emptied?.fields.capabilities ?? [], [], "emptying the list is allowed");
    const again = await flight.editIncrement(bare.id, { links: [capability.id] });
    assert.deepEqual(again?.fields.links, [capability.id], "an edit naming what it studies on links is allowed");
  }));

  test("10.73 an increment naming its own read-only arc in leavesOut is parked with a capabilities list, and an edit setting the list and that leavesOut is accepted", () => withLibrary(backend, async ({ work, flight }) => {
    const readOnlyArc = await flight.createArc({ ...ARC, rules: "- Code carries no comments\n- Read-only: this arc studies, it never writes." });
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });

    const parked = await flight.addIncrement({ arc: readOnlyArc.id, ...WORK, capabilities: [capability.id], leavesOut: [readOnlyArc.id] });
    assert.deepEqual([parked.fields.capabilities, parked.fields.leavesOut], [[capability.id], [readOnlyArc.id]], "parked with its list and the arc it leaves out");

    const bare = await flight.addIncrement({ arc: readOnlyArc.id, ...WORK });
    const edited = await flight.editIncrement(bare.id, { capabilities: [capability.id], leavesOut: [readOnlyArc.id] });
    assert.deepEqual([edited?.fields.capabilities, edited?.fields.leavesOut], [[capability.id], [readOnlyArc.id]], "an edit setting both is accepted");
  }));

  test("10.73 leaving out its arc carves out only the arc's rule: an increment's own read-only rules or needs clause still refuse its capabilities list, naming what makes it read-only and pointing to links, and nothing is written", () => withLibrary(backend, async ({ work, flight, transactions }) => {
    const readOnlyArc = await flight.createArc({ ...ARC, rules: "- Read-only: this arc studies, it never writes." });
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const history = await transactions.history();
    const refused = async (fields: Partial<NewIncrement>, makes: string): Promise<void> => {
      await assert.rejects(
        flight.addIncrement({ arc: readOnlyArc.id, ...WORK, ...fields, capabilities: [capability.id], leavesOut: [readOnlyArc.id] }),
        (error: unknown) => error instanceof Error && error.message.includes(makes) && error.message.includes("links"),
        `refused, naming ${makes} and links`,
      );
    };
    await refused({ rules: "Read-only: study the form, claim nothing." }, "Read-only: study the form, claim nothing.");
    await refused({ body: "needs: read-only. Then read the form." }, "needs: read-only");
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("10.73 an increment leaving out a different arc than its own is still refused a capabilities list on a read-only arc, naming leavesOut and that arc, and nothing is written", () => withLibrary(backend, async ({ work, flight, transactions }) => {
    const readOnlyArc = await flight.createArc({ ...ARC, rules: "- Read-only: this arc studies, it never writes." });
    const otherArc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const history = await transactions.history();
    await assert.rejects(
      flight.addIncrement({ arc: readOnlyArc.id, ...WORK, capabilities: [capability.id], leavesOut: [otherArc.id] }),
      (error: unknown) => error instanceof Error && error.message.includes("leavesOut") && error.message.includes(otherArc.id),
    );
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("10.73 an increment whose rules, arc rules or needs clause only mention read-only elsewhere is ordinary work and keeps its capabilities list", () => withLibrary(backend, async ({ work, flight }) => {
    const arc = await flight.createArc({ ...ARC, rules: "- Never break a read-only rule\n- Not Read-only: this arc writes." });
    const story = await work.addStory({ title: "Visitor can sign up" });
    const fieldsFor = [
      { rules: "Code carries no comments" },
      { rules: "Never break a read-only rule" },
      { body: "needs: the form capability. This part is read-only." },
      { body: "Study it. Read-only reading comes later; needs: nothing." },
      {},
    ];
    for (const [n, fields] of fieldsFor.entries()) {
      const listed = await work.addCapability({ title: `Capability ${n}`, story: story.id });
      const ordinary = await flight.addIncrement({ arc: arc.id, ...WORK, ...fields, capabilities: [listed.id] });
      assert.deepEqual(ordinary.fields.capabilities, [listed.id], JSON.stringify(fields));
    }
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const plain = await flight.addIncrement({ arc: arc.id, ...WORK });
    const edited = await flight.editIncrement(plain.id, { capabilities: [capability.id], rules: "Slow growth" });
    assert.deepEqual(edited?.fields.capabilities, [capability.id], "an edit listing a capability on ordinary work is allowed");
  }));

  test("10.73 an arc edit whose rules would make an open increment listing capabilities read-only is refused, naming the rule and every such increment, and writes nothing", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc({ ...ARC, rules: "- Code carries no comments" });
    const closedOnly = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const first = await work.addCapability({ title: "Email form", story: story.id });
    const second = await work.addCapability({ title: "Password form", story: story.id });
    const listingOne = await flight.addIncrement({ arc: arc.id, ...WORK, capabilities: [first.id] });
    const listingTwo = await flight.addIncrement({ arc: arc.id, ...WORK, capabilities: [second.id] });
    const bare = await flight.addIncrement({ arc: arc.id, ...WORK });
    const closedListing = await flight.addIncrement({ arc: arc.id, ...WORK, capabilities: [first.id], outcome: { pr: "#12", disposition: "landed" } });
    const onlyClosed = await flight.addIncrement({ arc: closedOnly.id, ...WORK, capabilities: [first.id], outcome: { pr: "#13", disposition: "landed" } });
    const history = await transactions.history();

    await assert.rejects(
      flight.editArc(arc.id, { rules: "- Code carries no comments\n- Read-only: this arc studies, it never writes." }),
      (error: unknown) => {
        assert.ok(error instanceof Error, "refused with an error");
        for (const named of ["Read-only: this arc studies, it never writes.", listingOne.id, listingTwo.id, "links"]) assert.ok(error.message.includes(named), `names ${named}: ${error.message}`);
        for (const left of [bare.id, closedListing.id]) assert.ok(!error.message.includes(left), `does not name ${left}: ${error.message}`);
        return true;
      },
      "a rules edit that makes open listing increments read-only is refused, naming the rule and each of them",
    );
    await assert.rejects(
      flight.editArc(arc.id, { rules: "library-only: reads the library." }),
      (error: unknown) => error instanceof Error && error.message.includes("library-only: reads the library.") && error.message.includes(listingOne.id),
      "a library-only rule is refused the same way",
    );
    assert.deepEqual(await transactions.history(), history, "the refused edits wrote nothing");
    assert.equal(((await records.get(arc.id))?.fields as { rules?: unknown }).rules, "- Code carries no comments", "the arc keeps its rules");

    const closedEdit = await flight.editArc(closedOnly.id, { rules: "Read-only: this arc studies." });
    assert.equal(closedEdit?.fields.rules, "Read-only: this arc studies.", "a closed increment's list is never judged");
    assert.deepEqual(((await records.get(onlyClosed.id))?.fields as { capabilities?: unknown }).capabilities, [first.id]);

    const ordinary = await flight.editArc(arc.id, { rules: "- Slow growth\n- Never break a read-only rule" });
    assert.equal(ordinary?.fields.rules, "- Slow growth\n- Never break a read-only rule", "ordinary rules mentioning read-only elsewhere are allowed");
    const retitled = await flight.editArc(arc.id, { title: "Launch v2" });
    assert.equal(retitled?.fields.title, "Launch v2", "an edit leaving the rules out is allowed");
  }));

  test("10.73 an arc edit leaving its rules unchanged is never refused, even where an open listing increment already sits under a read-only rule", () => withLibrary(backend, async ({ work, flight, records }) => {
    const arc = await flight.createArc({ ...ARC, rules: "- Read-only: this arc studies, it never writes." });
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const listing = await flight.addIncrement({ arc: arc.id, ...WORK });
    await records.edit(listing.id, { capabilities: [capability.id] });
    const retitled = await flight.editArc(arc.id, { title: "Launch v2" });
    assert.equal(retitled?.fields.title, "Launch v2", "an edit not touching the rules is allowed");
    const same = await flight.editArc(arc.id, { rules: "- Read-only: this arc studies, it never writes.", intent: "Study sign-up" });
    assert.equal(same?.fields.intent, "Study sign-up", "an edit restating the same rules is allowed");
  }));

  test("10.73 a move onto an arc whose rules would make an open increment listing capabilities read-only is refused, naming the rule and the increment, and writes nothing", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const readOnlyArc = await flight.createArc({ ...ARC, rules: "- Read-only: this arc studies, it never writes." });
    const ordinaryArc = await flight.createArc({ ...ARC, rules: "- Code carries no comments" });
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const listing = await flight.addIncrement({ arc: arc.id, ...WORK, capabilities: [capability.id] });
    const bare = await flight.addIncrement({ arc: arc.id, ...WORK });
    const closedListing = await flight.addIncrement({ arc: arc.id, ...WORK, capabilities: [capability.id], outcome: { pr: "#12", disposition: "landed" } });
    const history = await transactions.history();

    await assert.rejects(
      flight.moveIncrement(listing.id, readOnlyArc.id, "study it"),
      (error: unknown) => error instanceof Error && error.message.includes("Read-only: this arc studies, it never writes.") && error.message.includes(listing.id) && error.message.includes("links"),
      "a move that makes a listing open increment read-only is refused, naming the rule and the increment",
    );
    assert.deepEqual(await transactions.history(), history, "the refused move wrote nothing");
    assert.equal(((await records.get(listing.id))?.fields as { arc?: unknown }).arc, arc.id, "the increment stays on its arc");

    assert.equal((await flight.moveIncrement(bare.id, readOnlyArc.id, "study it"))?.fields.arc, readOnlyArc.id, "an increment listing nothing moves onto a read-only arc");
    assert.equal((await flight.moveIncrement(closedListing.id, readOnlyArc.id, "split the arc"))?.fields.arc, readOnlyArc.id, "a closed increment's list is never judged");
    assert.equal((await flight.moveIncrement(listing.id, ordinaryArc.id, "ordinary home"))?.fields.arc, ordinaryArc.id, "a listing increment moves onto an ordinary arc");
  }));

  test("10.74 storytree's own open parking refuses an omitted or empty prediction without a none-needed reason, naming capabilities, none_needed and --none-needed; a list or explicit none is accepted, and born-closed or fresh-user parking stays optional", () => withLibrary(backend, async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const own = new WorkInFlight(records, work, "storytree");
    for (const capabilities of [undefined, []]) {
      const fields = { arc: arc.id, ...WORK, ...(capabilities === undefined ? {} : { capabilities }) };
      await assert.rejects(own.addIncrement(fields), (error: unknown) => {
        assert.ok(error instanceof Error, "refused with an error");
        for (const named of ["capabilities", "none_needed", "--none-needed"]) assert.ok(error.message.includes(named), `names ${named}: ${error.message}`);
        assert.ok(error.message.startsWith("queuing open work in storytree's own project needs a queue-time capability prediction"), `says it is queuing: ${error.message}`);
        return true;
      });
    }

    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const listed = await own.addIncrement({ arc: arc.id, ...WORK, title: "Listed", capabilities: [capability.id] });
    assert.deepEqual(listed.fields.capabilities, [capability.id]);
    const explicit = await own.addIncrement({ arc: arc.id, ...WORK, title: "Explicit none", noneNeeded: "Library research only" });
    assert.equal((explicit.fields as { noneNeeded?: string }).noneNeeded, "Library research only");
    const bornClosed = await own.addIncrement({ arc: arc.id, ...WORK, title: "Born closed", outcome: { note: "Recorded after the fact", disposition: "landed" } });
    assert.equal(bornClosed.fields.status, "closed");
    const freshUser = await flight.addIncrement({ arc: arc.id, ...WORK, title: "Fresh user" });
    assert.equal(freshUser.fields.status, "proposal");
    assert.deepEqual(freshUser.fields.capabilities ?? [], []);
  }));

  test("10.75 a nonblank none-needed reason is stored apart from capabilities, survives reads and unrelated edits, can be replaced or explicitly cleared, and is refused blank or together with a nonempty prediction; omitting both stores no reason", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const otherCapability = await work.addCapability({ title: "Password form", story: story.id });
    const reason = "Library research only";
    const parked = await flight.addIncrement({ arc: arc.id, ...WORK, noneNeeded: reason });
    const reasonOf = (fields: unknown): unknown => (fields as { noneNeeded?: string }).noneNeeded;
    assert.equal(reasonOf(parked.fields), reason);
    assert.deepEqual(parked.fields.capabilities ?? [], []);
    assert.equal(reasonOf((await records.get(parked.id))?.fields), reason);
    const edited = await flight.editIncrement(parked.id, { title: "Renamed study" });
    assert.equal(reasonOf(edited?.fields), reason, "an unrelated edit keeps the reason");
    const replaced = await flight.editIncrement(parked.id, { noneNeeded: "Only a decision record changes" });
    assert.equal(reasonOf(replaced?.fields), "Only a decision record changes");
    const omitted = await flight.addIncrement({ arc: arc.id, ...WORK, title: "Omitted" });
    assert.equal("noneNeeded" in omitted.fields, false);
    const predicted = await flight.addIncrement({ arc: arc.id, ...WORK, title: "Predicted", capabilities: [otherCapability.id] });

    const history = await transactions.history();
    for (const blank of ["", "  \n\t  "]) {
      await assert.rejects(
        flight.addIncrement({ arc: arc.id, ...WORK, title: "Blank", noneNeeded: blank }),
        (error: unknown) => error instanceof SchemaError && error.fields.includes("noneNeeded"),
      );
    }
    for (const refuse of [
      () => flight.addIncrement({ arc: arc.id, ...WORK, title: "Both", capabilities: [capability.id], noneNeeded: reason }),
      () => flight.editIncrement(parked.id, { capabilities: [capability.id] }),
      () => flight.editIncrement(predicted.id, { noneNeeded: reason }),
    ]) {
      await assert.rejects(refuse, (error: unknown) => {
        assert.ok(error instanceof Error, "refused with an error");
        assert.ok(error.message.includes("noneNeeded") && error.message.includes("capabilities"), error.message);
        return true;
      });
    }
    assert.deepEqual(await transactions.history(), history, "every refused write leaves history unchanged");

    const cleared = await flight.editIncrement(parked.id, { noneNeeded: undefined });
    assert.equal("noneNeeded" in (cleared?.fields ?? {}), false);
    assert.equal(reasonOf((await records.get(parked.id))?.fields), undefined);
  }));

  test("10.80 editIncrement with appendBody adds the text after the stored body, keeping it word for word; empty appended text, or appendBody beside body, is refused with nothing written", () => withLibrary(backend, async ({ flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const body = "Red first.\n\n- one\n- two\n\nThen green, `kept` as typed.";
    const added = "Residue:\n\n1. the first  point\n2. the second";
    const parked = await flight.addIncrement({ arc: arc.id, ...WORK, body });
    const edited = await flight.editIncrement(parked.id, { appendBody: added, title: "Renamed" });
    assert.equal(edited?.fields.body, `${body}\n\n${added}`);
    assert.equal(edited?.fields.title, "Renamed", "a field beside appendBody is edited as usual");
    assert.equal(((await records.get(parked.id))?.fields as { body?: string }).body, `${body}\n\n${added}`);

    const history = await transactions.history();
    for (const refuse of [
      () => flight.editIncrement(parked.id, { appendBody: "" }),
      () => flight.editIncrement(parked.id, { appendBody: " \n\t " }),
      () => flight.editIncrement(parked.id, { appendBody: "More", body: "Replaced" }),
    ]) await assert.rejects(refuse);
    assert.deepEqual(await transactions.history(), history, "every refused edit leaves history unchanged");
    assert.equal(((await records.get(parked.id))?.fields as { body?: string }).body, `${body}\n\n${added}`);
  }));
});
