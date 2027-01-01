import assert from "node:assert/strict";
import { test } from "node:test";

import { untyped, withStorytree } from "../../testing/library-api.js";
import { uniqueProjectName } from "../../testing/pg.js";
import { keepVoiceNotesIn } from "../../testing/voice-notes.js";

test("12.43 · offeredFyis gives only the unheard FYIs that reach the owner: one answering a voice note of his of kind question, one about a research record, and one whose writer named stuck, broken, costing or asked; every other, one answering a note of another kind, a feedback note or a note no library holds, or only titled \"What your answer found: …\", stays unheard on its arc", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arc = await lib.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    const research = await lib.writeKnowledge("research", { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" });
    const experiment = await lib.writeKnowledge("experiment", {
      title: "Twin build",
      description: "Does the Map help agents?",
      arms: [{ name: "on", description: "Map reads on" }, { name: "off", description: "Map reads off" }],
      hypotheses: ["Lanes with Map reads spend fewer tokens"],
      measures: ["Tokens per landed increment"],
      criteria: { helps: "Fewer tokens", noHelp: "Within 5%", inconclusive: "An arm stops early" },
      budget: "The owner's subscription",
      stopRules: ["Stop at 14 days"],
      frozen: "2026-11-05T03:00:00.000Z",
    });
    const automatic = async (about: string) => {
      const [made, ...rest] = (await lib.unheardFyis()).filter(({ fields }) => fields.about === about);
      assert.ok(made !== undefined && rest.length === 0, `one automatic FYI about ${about}`);
      return made;
    };
    const report = await automatic(research.id);
    const frozenPlan = await automatic(experiment.id);
    await keepVoiceNotesIn(name, {
      "voice.note_aaaaaaaaaaaa": "question",
      "voice.note_c00000000001": "change",
      "voice.note_c00000000002": "instruction",
      "voice.note_c00000000003": "answer",
      "voice.note_c00000000004": "decision",
      "voice.note_c00000000005": "idea",
    });
    const fyi = (title: string, about: string, extra: Record<string, unknown> = {}) => lib.recordFyi(untyped({ title, what: "It happened", about, by: "watcher", at: "2026-12-01T09:00:00.000Z", ...extra }));
    const plain = await fyi("A build started", "PR #1", { arc: arc.id });
    const nearly = await fyi("Noted: What your answer found: nothing", "PR #2", { arc: arc.id });
    const reply = await fyi("The mailer is set up", "PR #3", { answers: "voice.note_aaaaaaaaaaaa" });
    const found = await fyi("What your answer found: the mailer works", "PR #4", { arc: arc.id });
    const unasked: string[] = [];
    for (const answers of ["voice.note_c00000000001", "voice.note_c00000000002", "voice.note_c00000000003", "voice.note_c00000000004", "voice.note_c00000000005", "feedback_ba9876543210", "voice.note_000000000000"]) {
      unasked.push((await fyi(`It answers ${answers}`, `PR answering ${answers}`, { answers, arc: arc.id })).id);
    }
    unasked.push((await fyi("What your answer found: the form works", "PR #10", { answers: "voice.note_c00000000001", arc: arc.id })).id);
    const offered = async () => (await lib.offeredFyis()).map(({ id }) => id).sort();

    assert.deepEqual(await offered(), [report.id, reply.id].sort(), "with no reason: the report and the reply to what he asked");

    const reasoned: string[] = [];
    for (const [at, reason] of ["stuck", "broken", "costing", "asked"].entries()) reasoned.push((await fyi(`A ${reason} one`, `PR #${at + 5}`, { reason })).id);
    reasoned.push((await fyi("A status he asked for in a change note", "PR #9", { reason: "asked", answers: "voice.note_c00000000001" })).id);
    assert.deepEqual(await offered(), [report.id, reply.id, ...reasoned].sort(), "each of the four reasons reaches him, whatever kind of note it answers");

    const unheard = await lib.unheardFyis();
    const messages = (await lib.arcMessages(arc.id)).map(({ record }) => record.id);
    for (const held of [plain.id, nearly.id, found.id, ...unasked, frozenPlan.id]) {
      const kept = unheard.find(({ id }) => id === held);
      assert.ok(kept, `${held} stays unheard`);
      assert.equal(kept.fields.heardAt, undefined);
    }
    for (const held of [plain.id, nearly.id, found.id, ...unasked]) assert.ok(messages.includes(held), `${held} is on its arc's messages`);
  });
});

test("12.43 in a product's library the note is read from its factory's: offeredFyis gives an FYI answering the factory's question note, or a question note of the product's own, and not one answering the factory's note of another kind or a note neither holds, which heldBackFyis lists, with the system switches or without", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([factory, product], async (storytree) => {
    await (await storytree.openProject(factory)).markFactory();
    const before = await storytree.openProject(product);
    await before.recordFactory(factory);
    await before.close();
    await keepVoiceNotesIn(factory, { "voice.note_a00000000001": "question", "voice.note_c00000000001": "change" });
    await keepVoiceNotesIn(product, { "voice.note_a00000000002": "question" });

    const lib = await storytree.openProject(product);
    const written: string[] = [];
    for (const [at, answers] of ["voice.note_a00000000001", "voice.note_a00000000002", "voice.note_c00000000001", "voice.note_000000000000"].entries()) {
      written.push((await lib.recordFyi(untyped({ title: `It answers ${answers}`, what: "It happened", about: `PR #${at}`, by: "watcher", at: `2026-12-01T0${at}:00:00.000Z`, answers }))).id);
    }
    await lib.close();
    for (const [how, options] of [["plain", {}], ["switched", { system: { off: [], on: [] } }]] as const) {
      const opened = await storytree.openProject(product, options);
      assert.deepEqual((await opened.offeredFyis()).map(({ id }) => id), written.slice(0, 2), `offered, ${how}`);
      assert.deepEqual((await opened.heldBackFyis()).map(({ id }) => id), written.slice(2), `held back, ${how}`);
      await opened.close();
    }
  });
});

test("12.30 · an FYI answering a note that asked nothing does not reach the owner: marking a reply heard folds no such FYI about the same record, and marking one heard folds none answering the same note", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    await keepVoiceNotesIn(name, { "voice.note_aaaaaaaaaaaa": "question", "voice.note_c00000000001": "change" });
    const fyi = (about: string, at: string, answers: string) => lib.recordFyi(untyped({ title: `About ${about} at ${at}`, what: "It happened", about, by: "watcher", at: `2026-12-01T${at}:00.000Z`, answers }));
    const unaskedBelow = await fyi("PR #1", "08:00", "voice.note_c00000000001");
    const reply = await fyi("PR #1", "09:00", "voice.note_aaaaaaaaaaaa");
    const [unaskedOlder, unaskedNewer] = [await fyi("PR #2", "08:00", "voice.note_c00000000001"), await fyi("PR #3", "09:00", "voice.note_c00000000001")];
    const heardAt = async (id: string) => ((await lib.get(id))!.fields as { heardAt?: string }).heardAt;

    assert.deepEqual(await lib.markFyisHeard([reply.id]), [reply.id], "the reply folds no FYI he was never told");
    assert.equal(await heardAt(unaskedBelow.id), undefined);
    assert.deepEqual(await lib.markFyisHeard([unaskedNewer.id]), [unaskedNewer.id], "a held-back FYI folds none");
    assert.equal(await heardAt(unaskedOlder.id), undefined);
  });
});

test("12.31 · markFyisUnheard names the reason asked on an FYI answering a note that asked nothing, so offeredFyis gives it, and leaves a reply to a question note with none", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    await keepVoiceNotesIn(name, { "voice.note_aaaaaaaaaaaa": "question", "voice.note_c00000000001": "change" });
    const fyi = (about: string, answers: string) => lib.recordFyi(untyped({ title: `About ${about}`, what: "It happened", about, by: "watcher", at: "2026-12-01T09:00:00.000Z", answers }));
    const reply = await fyi("PR #1", "voice.note_aaaaaaaaaaaa");
    const unasked = await fyi("PR #2", "voice.note_c00000000001");
    await lib.markFyisHeard([reply.id, unasked.id]);
    await lib.markFyisUnheard([reply.id, unasked.id]);
    const reasonOf = async (id: string) => ((await lib.get(id))!.fields as { reason?: string }).reason;

    assert.equal(await reasonOf(unasked.id), "asked");
    assert.equal(await reasonOf(reply.id), undefined, "a reply reaches him already");
    assert.deepEqual((await lib.offeredFyis()).map(({ id }) => id).sort(), [reply.id, unasked.id].sort());
  });
});

test("12.47 · an FYI answering a note that asked nothing does not reach the owner: with no reason it is refused when it would replace one that does, and one like it is replaced with no reason needed", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    await keepVoiceNotesIn(name, { "voice.note_c00000000001": "change" });
    const fyi = (title: string, about: string, extra: Record<string, unknown> = {}) => lib.recordFyi(untyped({ title, what: "It happened", about, by: "watcher", at: "2026-12-01T09:00:00.000Z", ...extra }));
    const broken = await fyi("Cloud builds are blocked", "PR #1", { reason: "broken" });
    const history = await lib.history();
    await assert.rejects(
      fyi("The change is in", "PR #2", { answers: "voice.note_c00000000001", replaces: [broken.id] }),
      (error: unknown) => error instanceof Error && error.message.includes(broken.id),
      "it would hide the blocked builds",
    );
    assert.deepEqual(await lib.history(), history, "a refusal writes nothing");

    const unasked = await fyi("The change is in", "PR #3", { answers: "voice.note_c00000000001" });
    const over = await fyi("It moved on", "PR #3", { replaces: [unasked.id] });
    assert.deepEqual(((await lib.get(over.id))!.fields as { replaces?: string[] }).replaces, [unasked.id]);
  });
});
