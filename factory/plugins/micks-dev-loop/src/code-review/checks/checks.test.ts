import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { withLibrary } from "../testing/pg.js";
import { planDecision } from "../testing/review-fixtures.js";
import { checks, checksText, qualityTools } from "../index.js";

test("14.1 · the checks reading gives every live check with its question and the id, kind and title of each note it enforces; a retired check is not in it", async () => {
  await withLibrary(async (library) => {
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const guardrail = await library.writeKnowledge("guardrail", { title: "No proxy assertions", description: "Assert the behaviour, not a stand-in.", statement: "Never assert a proxy.", rule: "Assert the observable behaviour.", enforcedBy: "review", failureMode: "A test passes while the behaviour is broken." });
    const tautology = await library.writeKnowledge("check", {
      title: "Tautological expected value",
      description: "A test whose expected value is computed the way the code computes it.",
      question: "Is any expected value computed the way the code computes it?",
      enforces: [principle.id, guardrail.id],
    });
    const skips = await library.writeKnowledge("check", {
      title: "Visible skips",
      description: "A skipped test says so.",
      question: "Does any test skip without saying why?",
      enforces: [principle.id],
    });
    await library.retire(skips.id, "folded into another check");

    assert.deepEqual(await checks(library), [{
      id: tautology.id,
      title: "Tautological expected value",
      question: "Is any expected value computed the way the code computes it?",
      enforces: [
        { id: principle.id, kind: "principle", title: "Test creation principles" },
        { id: guardrail.id, kind: "guardrail", title: "No proxy assertions" },
      ],
      slice: "test",
    }]);
    assert.equal(checksText([]), "No quality control checks are in this library.");
  });
});

test("14.2 · the tool this package registers answers the checks reading as data and as the text the command line prints", async () => {
  await withLibrary(async (library) => {
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const gone = await library.writeKnowledge("principle", { title: "Old rule", description: "Retired.", statement: "Old.", why: "Old.", howToApply: "Old." });
    const check = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id, gone.id] });
    await library.retire(gone.id, "overtaken");

    const tools: Record<string, (args: object, call: { library: typeof library }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    assert.deepEqual(Object.keys(tools), ["quality_checks", "quality_ledger", "quality_load", "quality_brief", "quality_take", "quality_drives", "quality_on_main", "quality_false_alarm", "quality_answer", "quality_standing", "quality_grant", "quality_panel", "graduate_check"]);
    const answer = await tools.quality_checks!({}, { library });

    assert.equal(answer.text, [
      "1 quality control check:",
      `  ${check.id}  Tautological expected value  (test slice)`,
      "    Is any expected value computed the way the code computes it?",
      `    enforces ${principle.id}  [principle]  Test creation principles`,
      `    enforces ${gone.id}  (no longer live)`,
    ].join("\n"));
    assert.deepEqual(answer.data, { checks: [{
      id: check.id,
      title: "Tautological expected value",
      question: "Is any expected value computed the way the code computes it?",
      enforces: [{ id: principle.id, kind: "principle", title: "Test creation principles" }, { id: gone.id }],
      slice: "test",
    }] });
  });
});

test("14.2 · the checks tool is served by what the package's manifest names under `tools`: those parts register quality_checks, which answers the checks reading", async () => {
  await withLibrary(async (library) => {
    const manifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { name: string; storytree: { tools?: { from: string; export: string }[] } };
    const tools: Record<string, (args: object, call: { library: typeof library }) => Promise<{ text: string }>> = {};
    for (const { from, export: named } of manifest.storytree.tools ?? []) {
      const parts = ((await import(`${manifest.name}${from.slice(1)}`)) as Record<string, (() => ReturnType<typeof qualityTools>)[]>)[named] ?? [];
      for (const part of parts) part().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    }

    assert.equal((await tools.quality_checks?.({}, { library }))?.text, "No quality control checks are in this library.");
  });
});

test("14.5 · each live check carries its slice: one enforcing \"Test creation principles\" is the test slice's, every other the code slice's, and the checks reading shows each check's slice", async () => {
  await withLibrary(async (library) => {
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const guardrail = await library.writeKnowledge("guardrail", { title: "No surface rebuilt by news", description: "A surface shows what it was asked for.", statement: "Never rebuild a surface on news it does not show.", rule: "Rebuild only on news the surface shows.", enforcedBy: "review", failureMode: "The panel flickers on every write." });
    const tautology = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] });
    const news = await library.writeKnowledge("check", { title: "Surface rebuilt by news", description: "A surface rebuilt on news it does not show.", question: "Does any surface rebuild itself on news it does not show?", enforces: [guardrail.id] });

    const reading = await checks(library);
    assert.deepEqual(reading.map(({ id, slice }) => ({ id, slice })), [{ id: tautology.id, slice: "test" }, { id: news.id, slice: "code" }].sort((a, b) => a.id.localeCompare(b.id)));
    const text = checksText(reading);
    assert.match(text, new RegExp(`^  ${tautology.id}  Tautological expected value  \\(test slice\\)$`, "m"));
    assert.match(text, new RegExp(`^  ${news.id}  Surface rebuilt by news  \\(code slice\\)$`, "m"));
  });
});

test("14.7 · a check whose own links name the plan decision is the plan slice's in the checks reading and its text, whatever the notes it enforces are titled, and stays so after an enforced note is retitled", async () => {
  await withLibrary(async (library) => {
    const decision = await planDecision(library);
    const other = await library.recordDecision({ status: "accepted", title: "Sign-up mail goes through the outbox", text: "D1. Mail is sent from the outbox only." });
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const guardrail = await library.writeKnowledge("guardrail", { title: "No surface rebuilt by news", description: "A surface shows what it was asked for.", statement: "Never rebuild a surface on news it does not show.", rule: "Rebuild only on news the surface shows.", enforcedBy: "review", failureMode: "The panel flickers on every write." });
    const surface = await library.writeKnowledge("principle", { title: "A plan slice is reviewed when a lane claims an increment, by its own reviewer", description: "A plan is reviewed before its lane builds.", statement: "A claimed increment's plan is reviewed before its lane builds.", why: "A plan too thin to judge sends a lane the wrong way.", howToApply: "Review the plan at the claim." });
    const planned = await library.writeKnowledge("check", { title: "Plan names its surface", description: "A plan whose change can be seen says where.", question: "Does the plan leave a visible change with no surface named?", enforces: [surface.id], links: [other.id, decision] });
    const proofs = await library.writeKnowledge("check", { title: "Plan names its proof", description: "A plan says what a test reads.", question: "Does the plan leave a promise with no test to read it?", enforces: [principle.id], links: [decision] });
    const tested = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] });
    const coded = await library.writeKnowledge("check", { title: "Surface rebuilt by news", description: "A surface rebuilt on news it does not show.", question: "Does any surface rebuild itself on news it does not show?", enforces: [guardrail.id] });

    const slices = [{ id: planned.id, slice: "plan" }, { id: proofs.id, slice: "plan" }, { id: tested.id, slice: "test" }, { id: coded.id, slice: "code" }].sort((a, b) => a.id.localeCompare(b.id));
    const read = async () => {
      const reading = await checks(library);
      assert.deepEqual(reading.map(({ id, slice }) => ({ id, slice })).sort((a, b) => a.id.localeCompare(b.id)), slices);
      const text = checksText(reading);
      assert.match(text, new RegExp(`^  ${planned.id}  Plan names its surface  \\(plan slice\\)$`, "m"));
      assert.match(text, new RegExp(`^  ${proofs.id}  Plan names its proof  \\(plan slice\\)$`, "m"));
      assert.match(text, new RegExp(`^  ${tested.id}  Tautological expected value  \\(test slice\\)$`, "m"));
      assert.match(text, new RegExp(`^  ${coded.id}  Surface rebuilt by news  \\(code slice\\)$`, "m"));
      return reading;
    };

    await read();
    await library.editNote(surface.id, { title: "Plans are read at the claim" });
    const retitled = await read();
    assert.deepEqual(retitled.find(({ id }) => id === planned.id)?.enforces, [{ id: surface.id, kind: "principle", title: "Plans are read at the claim" }]);
  });
});

test("14.7 · a check whose own links do not name the plan decision is not the plan slice's, though a note it enforces is titled as the plan slice's note or links the decision itself", async () => {
  await withLibrary(async (library) => {
    const decision = await planDecision(library);
    const other = await library.recordDecision({ status: "accepted", title: "Sign-up mail goes through the outbox", text: "D1. Mail is sent from the outbox only." });
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const titled = await library.writeKnowledge("principle", { title: "A plan slice is reviewed when a lane claims an increment, by its own reviewer", description: "A plan is reviewed before its lane builds.", statement: "A claimed increment's plan is reviewed before its lane builds.", why: "A plan too thin to judge sends a lane the wrong way.", howToApply: "Review the plan at the claim." });
    const linking = await library.writeKnowledge("principle", { title: "A visible change names its surface", description: "A plan says where a change is seen.", statement: "A plan names the surface its change is seen on.", why: "A change seen nowhere cannot be checked.", howToApply: "Name the surface in the plan.", links: [decision] });
    const byTitle = await library.writeKnowledge("check", { title: "Plan names its surface", description: "A plan whose change can be seen says where.", question: "Does the plan leave a visible change with no surface named?", enforces: [titled.id] });
    const byNote = await library.writeKnowledge("check", { title: "Surface rebuilt by news", description: "A surface rebuilt on news it does not show.", question: "Does any surface rebuild itself on news it does not show?", enforces: [linking.id], links: [other.id] });
    const tested = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [titled.id, principle.id], links: [other.id] });

    const reading = await checks(library);
    assert.deepEqual(reading.map(({ id, slice }) => ({ id, slice })).sort((a, b) => a.id.localeCompare(b.id)), [{ id: byTitle.id, slice: "code" }, { id: byNote.id, slice: "code" }, { id: tested.id, slice: "test" }].sort((a, b) => a.id.localeCompare(b.id)));
    const text = checksText(reading);
    assert.match(text, new RegExp(`^  ${byTitle.id}  Plan names its surface  \\(code slice\\)$`, "m"));
    assert.match(text, new RegExp(`^  ${byNote.id}  Surface rebuilt by news  \\(code slice\\)$`, "m"));
    assert.match(text, new RegExp(`^  ${tested.id}  Tautological expected value  \\(test slice\\)$`, "m"));
  });
});
