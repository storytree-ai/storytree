import assert from "node:assert/strict";
import { test } from "node:test";

import { withCountedProject } from "../testing/pg.js";
import { WorkModel } from "../map/index.js";
import { SchemaError } from "../records/index.js";
import { WorkInFlight } from "./index.js";

test("32.1 · through the work entry, an increment listing a planned capability, held on a question on its arc, waits on the owner; settling the question releases it, holds name no hold on it, and the plan's tree still carries the capability", async () => {
  await withCountedProject(async (project) => {
    const work = new WorkModel(project.records);
    const flight = new WorkInFlight(project.records, work);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const arc = await flight.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const question = await flight.raiseQuestion({
      arc: arc.id,
      title: "Which mailer?",
      stakes: "Sign-up cannot send its confirmation until this is chosen",
      statement: "Which mail service sends the confirmation?",
      context: "Two are in reach; neither is set up",
      options: "Mailgun or SES",
    });
    const held = await flight.addIncrement({ arc: arc.id, title: "Confirmation email", objective: "Send it", body: "The steps.", capabilities: [capability.id], heldOn: [question.id] });

    assert.deepEqual(held.fields.capabilities, [capability.id]);
    assert.deepEqual(await flight.heldOnQuestion(held.id), [question.id]);
    assert.deepEqual((await flight.holds()).heldOn[held.id], [question.id]);

    const settled = await flight.settleQuestion(question.id, { answer: "Mailgun" });

    assert.deepEqual(settled?.released, [{ id: held.id, title: "Confirmation email" }]);
    assert.deepEqual(await flight.heldOnQuestion(held.id), []);
    assert.deepEqual((await flight.holds()).heldOn[held.id], []);
    const tree = await work.projectTree();
    assert.deepEqual(tree.stories.find(({ id }) => id === story.id)?.capabilities.map(({ id }) => id), [capability.id]);
  });
});

test("32.2 · an arc and an increment each carry the rules they are given; an empty rules is refused with nothing written; an edit replaces the rules, and an edit with rules undefined leaves the record with no rules field", async () => {
  await withCountedProject(async (project) => {
    const flight = new WorkInFlight(project.records, new WorkModel(project.records));
    const arcRule = "Cold rebuild: read nothing of 0.2's code.";
    const incrementRule = "Write the mailer's tests against a real SMTP fake, never a mock of the module.";
    const arc = await flight.createArc({ title: "Rebuild", intent: "Rebuild sign-up cold", endState: "Sign-up works again", rules: arcRule } as never);
    const increment = await flight.addIncrement({ arc: arc.id, title: "Mailer", objective: "Send mail", body: "The steps.", rules: incrementRule } as never);

    assert.equal((arc.fields as { rules?: string }).rules, arcRule);
    assert.equal((increment.fields as { rules?: string }).rules, incrementRule);

    const refusedEmpty = (error: unknown): boolean => error instanceof SchemaError && error.fields.includes("rules") && !/unknown field/.test(error.message);
    await assert.rejects(flight.createArc({ title: "Empty", intent: "None", endState: "None", rules: "" } as never), refusedEmpty);
    await assert.rejects(flight.addIncrement({ arc: arc.id, title: "Empty", objective: "None", body: "None", rules: "" } as never), refusedEmpty);
    assert.deepEqual((await project.records.list("arc")).map(({ id }) => id), [arc.id], "no arc was written");
    assert.deepEqual((await project.records.list("increment")).map(({ id }) => id), [increment.id], "no increment was written");

    const fieldsBefore = (await project.records.get(increment.id))?.fields;
    await assert.rejects(flight.editIncrement(increment.id, { rules: "" } as never), refusedEmpty);
    await assert.rejects(flight.editArc(arc.id, { rules: "" } as never), refusedEmpty);
    assert.deepEqual((await project.records.get(increment.id))?.fields, fieldsBefore, "an empty rules edit writes nothing");
    assert.equal(((await project.records.get(arc.id))?.fields as { rules?: string }).rules, arcRule);

    const arcEdited = await flight.editArc(arc.id, { rules: "Cold rebuild, and no new dependencies." } as never);
    const incrementEdited = await flight.editIncrement(increment.id, { rules: "Mail goes through the outbox only." } as never);
    assert.equal((arcEdited?.fields as { rules?: string }).rules, "Cold rebuild, and no new dependencies.");
    assert.equal((incrementEdited?.fields as { rules?: string }).rules, "Mail goes through the outbox only.");
    assert.equal(incrementEdited?.fields.body, "The steps.", "an edit of the rules leaves the body as it was");

    await flight.editArc(arc.id, { rules: undefined } as never);
    await flight.editIncrement(increment.id, { rules: undefined } as never);
    const arcCleared = (await project.records.get(arc.id))!.fields as Record<string, unknown>;
    const incrementCleared = (await project.records.get(increment.id))!.fields as Record<string, unknown>;
    assert.equal("rules" in arcCleared, false, JSON.stringify(arcCleared));
    assert.equal("rules" in incrementCleared, false, JSON.stringify(incrementCleared));
    assert.equal(arcCleared.endState, "Sign-up works again");
  });
});

test("32.3 · an increment carries the default rules it leaves out, in its order, each a rule some agent role's rules name; a rule no role's rules name, even one a role cites in its context, or a missing id, is refused naming that id with nothing written; an edit replaces the list, and an edit with leavesOut undefined leaves the record with no leavesOut field", async () => {
  await withCountedProject(async (project) => {
    const flight = new WorkInFlight(project.records, new WorkModel(project.records));
    const principle = async (title: string) => (await project.records.create("principle", { title, description: `${title}, in one line.`, statement: "S.", why: "W.", howToApply: "H." })).id;
    const slowGrowth = await principle("Slow growth");
    const minimumToRed = await principle("Minimum test to red");
    const referenceDontRestate = await principle("Reference, don't restate");
    const plainLanguage = await principle("Plain language first");
    const agent = (title: string, rules: string[], context: string[]) =>
      project.records.create("agent", { title, description: `The ${title}.`, oneLine: `The ${title}.`, role: "R.", outcome: "O.", context, tools: "T.", workflow: "W.", rules });
    await agent("builder", [slowGrowth], [plainLanguage]);
    await agent("test-writer", [referenceDontRestate, minimumToRed], [plainLanguage]);
    const arc = await flight.createArc({ title: "Rebuild", intent: "Rebuild sign-up", endState: "Sign-up works again" });
    const leavesOutOf = async (id: string) => ((await project.records.get(id))?.fields as { leavesOut?: string[] }).leavesOut;

    const increment = await flight.addIncrement({ arc: arc.id, title: "Mailer", objective: "Send mail", body: "The steps.", leavesOut: [minimumToRed, slowGrowth] } as never);
    assert.deepEqual((increment.fields as { leavesOut?: string[] }).leavesOut, [minimumToRed, slowGrowth]);
    assert.deepEqual(await leavesOutOf(increment.id), [minimumToRed, slowGrowth]);

    const missing = "principle_000000000000";
    for (const unnamed of [plainLanguage, missing]) {
      await assert.rejects(
        flight.addIncrement({ arc: arc.id, title: "Refused", objective: "None", body: "None", leavesOut: [slowGrowth, unnamed] } as never),
        (error: unknown) => error instanceof Error && error.message.includes(unnamed),
      );
    }
    assert.deepEqual((await project.records.list("increment")).map(({ id }) => id), [increment.id], "no increment was written");

    const fieldsBefore = (await project.records.get(increment.id))?.fields;
    await assert.rejects(flight.editIncrement(increment.id, { leavesOut: [plainLanguage] } as never), (error: unknown) => error instanceof Error && error.message.includes(plainLanguage));
    assert.deepEqual((await project.records.get(increment.id))?.fields, fieldsBefore, "a refused edit writes nothing");

    const edited = await flight.editIncrement(increment.id, { leavesOut: [referenceDontRestate] } as never, { read: { leavesOut: [minimumToRed, slowGrowth] } });
    assert.deepEqual((edited?.fields as { leavesOut?: string[] }).leavesOut, [referenceDontRestate], "an edit replaces the list");
    assert.equal(edited?.fields.body, "The steps.");

    await flight.editIncrement(increment.id, { leavesOut: undefined } as never, { read: { leavesOut: [referenceDontRestate] } });
    const cleared = (await project.records.get(increment.id))!.fields as Record<string, unknown>;
    assert.equal("leavesOut" in cleared, false, JSON.stringify(cleared));
    assert.equal(cleared.title, "Mailer");
  });
});
