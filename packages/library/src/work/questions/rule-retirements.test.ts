import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Knowledge, type NewDecision } from "../../knowledge/index.js";
import type { SchemaRecords } from "../../records/index.js";
import { ARC, ASK, BACKENDS, laterThan, WORK } from "../in-flight/testing/work-in-flight.js";
import { withLibrary } from "../in-flight/testing/with-library.js";

const WHY = "The standing rule already names the mailer, so nothing is left to choose";
const AT = "2026-12-01T09:00:00.000Z";

type Basis = "owner-directed" | "owner-ratified" | "agent-derived" | "agent-flipped";

const said = (basis: Basis) => ({ basis, scribedBy: "owner", at: AT, ...(basis.startsWith("owner-") ? { ownerSaid: "Send it through Mailgun" } : {}) });
const across = (basis: Basis) => ({ basis: "brought-across" as const, scribedBy: "owner", at: AT, broughtFrom: { record: "ADR-0404", basis } });

function decisions(records: SchemaRecords): (title: string, extra?: Partial<NewDecision>) => Promise<string> {
  const knowledge = new Knowledge(records);
  return async (title, extra = {}) => (await knowledge.recordDecision({ status: "accepted", title, text: `${title}.`, ...extra })).id;
}

const superseding = (...olds: string[]): Partial<NewDecision> => ({
  supersedes: olds,
  justifications: Object.fromEntries(olds.map((old) => [old, "It restates what that one decided"])),
});

const partly = (old: string): Partial<NewDecision> => ({
  supersedesClauses: [{ decision: old, clauses: ["D1"] }],
  justifications: { [old]: "It changes one clause of that one" },
});

const markOf = async (records: SchemaRecords, id: string): Promise<{ rule: string; why: string; at: string }> =>
  ((await records.history({ id })).at(-1)!.record.fields as { retiredByPrep: { rule: string; why: string; at: string } }).retiredByPrep;

const heldOn = async (records: SchemaRecords, id: string): Promise<unknown> => ((await records.get(id))?.fields as { heldOn?: unknown } | undefined)?.heldOn;

for (const backend of BACKENDS) describe(backend.label, () => {
  test("12.39 a retirement by the prep takes the question out of the live library, keeps in its history that the prep did it, when, the decision cited and why, and releases and names the increments held on it", () => withLibrary(backend, async ({ flight, records }) => {
    const arc = await flight.createArc(ARC);
    const question = await flight.raiseQuestion({ arc: arc.id, ...ASK });
    const other = await flight.raiseQuestion({ arc: arc.id, ...ASK, title: "Which sender?" });
    const rule = await decisions(records)("Send through Mailgun", { authority: said("owner-directed") });
    const onlyThis = await flight.addIncrement({ arc: arc.id, ...WORK, heldOn: [question.id] });
    const both = await flight.addIncrement({ arc: arc.id, ...WORK, title: "Receipt email", heldOn: [question.id, other.id] });
    const elsewhere = await flight.addIncrement({ arc: arc.id, ...WORK, title: "Sender name", heldOn: [other.id] });

    const before = new Date().toISOString();
    const released = await flight.retireQuestionByRule(question.id, { rule, why: WHY }, { actor: "session:prep" });
    const after = new Date().toISOString();

    assert.deepEqual(released.toSorted(), [onlyThis.id, both.id].sort(), "the increments held on it are named");
    assert.equal(await records.get(question.id), null, "it left the live library");
    assert.deepEqual((await flight.questions(arc.id)).map(({ id }) => id), [other.id]);
    assert.equal(await heldOn(records, onlyThis.id), undefined);
    assert.deepEqual(await heldOn(records, both.id), [other.id], "its other holds stay");
    assert.deepEqual(await heldOn(records, elsewhere.id), [other.id]);
    const last = (await records.history({ id: question.id })).at(-1)!;
    assert.deepEqual([last.action, last.actor, last.reason], ["retired", "session:prep", WHY]);
    const mark = await markOf(records, question.id);
    assert.deepEqual(mark, { rule, why: WHY, at: mark.at });
    assert.ok(mark.at >= before && mark.at <= after, `${mark.at} is when it was retired, between ${before} and ${after}`);
  }));

  test("12.40 a retirement by the prep with no rule, a rule not live, superseded, not accepted or not the owner's, or a question that is not open, is refused saying which, with nothing written and no increment released", () => withLibrary(backend, async ({ flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const decide = decisions(records);
    const good = await decide("Send through Mailgun", { authority: said("owner-directed") });
    const retired = await decide("Send through Postmark", { authority: said("owner-directed") });
    await flight.retire(retired, "withdrawn");
    const superseded = await decide("Send through SES", { authority: said("owner-directed") });
    await decide("Send through Mailgun after all", { authority: said("owner-directed"), ...superseding(superseded) });
    const proposed = await decide("Send through our own server", { status: "proposed", authority: said("owner-directed") });
    const agents = await decide("Retry a failed send twice", { authority: said("agent-derived") });

    const open = await flight.raiseQuestion({ arc: arc.id, ...ASK });
    const held = await flight.addIncrement({ arc: arc.id, ...WORK, heldOn: [open.id] });
    const settled = await flight.raiseQuestion({ arc: arc.id, ...ASK, title: "Which sender?" });
    await flight.settleQuestion(settled.id, { answer: "Mailgun" });
    const gone = await flight.raiseQuestion({ arc: arc.id, ...ASK, title: "Which region?" });
    await flight.retireQuestion(gone.id, "asked in error");
    const byPrep = await flight.raiseQuestion({ arc: arc.id, ...ASK, title: "Which footer?" });
    await flight.retireQuestionByRule(byPrep.id, { rule: good, why: WHY });

    const messages = new Map<string, string>();
    const refused = async (kind: string, question: string, rule: string, says: RegExp, naming?: string): Promise<void> => {
      const history = await transactions.history();
      await assert.rejects(
        async () => flight.retireQuestionByRule(question, { rule, why: WHY }),
        (error: unknown) => {
          assert.ok(error instanceof RangeError, `${kind}: a RangeError, not ${String(error)}`);
          assert.match(error.message, says, kind);
          if (naming !== undefined) assert.ok(error.message.includes(naming), `${kind}: the refusal names ${naming}: ${error.message}`);
          messages.set(kind, error.message.replace(/\b[a-z]+_[0-9a-f]{12}\b/g, "<id>"));
          return true;
        },
        kind,
      );
      assert.deepEqual(await transactions.history(), history, `${kind}: nothing was written`);
      assert.deepEqual(await flight.heldOnQuestion(held.id), [open.id], `${kind}: no increment was released`);
    };

    await refused("no rule", open.id, "", /no rule|cite/i);
    await refused("unknown rule", open.id, "decision_000000000000", /live|no decision/i, "decision_000000000000");
    await refused("a rule that is no decision", open.id, arc.id, /live|not a decision/i, arc.id);
    await refused("retired rule", open.id, retired, /live|no decision|retired/i, retired);
    await refused("superseded rule", open.id, superseded, /superseded/i, superseded);
    await refused("proposed rule", open.id, proposed, /proposed|accepted/i, proposed);
    await refused("an agent's rule", open.id, agents, /\bhis\b|owner/i, agents);
    await refused("settled question", settled.id, good, /settled|not open/i, settled.id);
    await refused("retired question", gone.id, good, /open|retired|no question/i, gone.id);
    await refused("question the prep already retired", byPrep.id, good, /open|retired|no question/i, byPrep.id);
    await refused("unknown question", "question_000000000000", good, /open|no question/i, "question_000000000000");
    await refused("an increment named as the question", held.id, good, /question/i, held.id);

    const which = ["no rule", "unknown rule", "superseded rule", "proposed rule", "an agent's rule", "settled question"];
    assert.equal(new Set(which.map((kind) => messages.get(kind))).size, which.length, `each refusal says which it was: ${JSON.stringify([...messages])}`);
    assert.doesNotMatch(messages.get("proposed rule")!, /superseded/i);
    assert.doesNotMatch(messages.get("superseded rule")!, /proposed/i);
  }));

  test("12.41 the prep may cite a decision the owner directed or ratified, one brought across from either, or one with no authority whose whole supersessions, at least one, are all his; an agent's, or one with no authority that supersedes nothing of his, is refused", () => withLibrary(backend, async ({ flight, records }) => {
    const arc = await flight.createArc(ARC);
    const decide = decisions(records);
    const his = () => decide("His rule", { authority: said("owner-directed") });
    const ratified = () => decide("His ratified rule", { authority: said("owner-ratified") });
    const agents = () => decide("An agent's note", { authority: said("agent-derived") });
    const unattributed = () => decide("A structural note");
    const ask = async () => flight.raiseQuestion({ arc: arc.id, ...ASK });

    const taken = async (kind: string, rule: string): Promise<void> => {
      const question = await ask();
      assert.deepEqual(await flight.retireQuestionByRule(question.id, { rule, why: WHY }), [], kind);
      assert.equal(await records.get(question.id), null, `${kind} counts as his`);
    };
    const notHis = async (kind: string, rule: string): Promise<void> => {
      const question = await ask();
      await assert.rejects(
        async () => flight.retireQuestionByRule(question.id, { rule, why: WHY }),
        (error: unknown) => {
          assert.ok(error instanceof RangeError, `${kind}: a RangeError, not ${String(error)}`);
          assert.match(error.message, /\bhis\b|owner/i, kind);
          return true;
        },
        `${kind} does not count as his`,
      );
      assert.notEqual(await records.get(question.id), null, `${kind}: the question stays open`);
    };

    await taken("owner-directed", await his());
    await taken("owner-ratified", await ratified());
    await taken("brought across from owner-directed", await decide("Brought", { authority: across("owner-directed") }));
    await taken("brought across from owner-ratified", await decide("Brought", { authority: across("owner-ratified") }));
    const narrowed = await his();
    await decide("A later change to one clause", { authority: said("agent-derived"), ...partly(narrowed) });
    await taken("his rule, superseded in part", narrowed);

    await notHis("agent-derived", await agents());
    await notHis("agent-flipped", await decide("Flipped", { authority: said("agent-flipped") }));
    await notHis("brought across from agent-derived", await decide("Brought", { authority: across("agent-derived") }));
    await notHis("brought across from agent-flipped", await decide("Brought", { authority: across("agent-flipped") }));
    await notHis("no authority, superseding nothing", await unattributed());
    await notHis("an agent's consolidation of his", await decide("Consolidated", { authority: said("agent-derived"), ...superseding(await his()) }));
    await notHis("an agent's consolidation brought across", await decide("Consolidated", { authority: across("agent-derived"), ...superseding(await his()) }));
    await notHis("no authority, superseding one clause of his", await decide("A note", partly(await his())));

    const consolidation = await decide("His decisions, restated", superseding(await his(), await ratified()));
    await taken("a consolidation of his decisions", consolidation);
    await taken("a consolidation of a consolidation", await decide("Restated again", superseding(consolidation)));
    const restating = superseding(await his());
    const changing = partly(await agents());
    await taken("a consolidation of his that also changes one clause of an agent's", await decide("Restated", { ...restating, ...changing, justifications: { ...restating.justifications, ...changing.justifications } }));

    await notHis("a consolidation of his and an agent's", await decide("Mixed", superseding(await his(), await agents())));
    await notHis("a consolidation of an agent's and his", await decide("Mixed", superseding(await agents(), await his())));
    await notHis("a consolidation of his and an unattributed one", await decide("Mixed", superseding(await his(), await unattributed())));
    await notHis("a consolidation of an agent's alone", await decide("Restated", superseding(await agents())));
    await notHis("a consolidation of a mixed consolidation", await decide("Restated", superseding(await decide("Mixed", superseding(await his(), await agents())))));
    const lost = await his();
    const holed = await decide("Restated", superseding(await his(), lost));
    await flight.retire(lost, "withdrawn");
    await notHis("a consolidation of one that is no longer live", holed);
  }));

  test("12.42 the questions the prep retired are listed newest first, each with its id, title, arc, when, the rule cited and why", () => withLibrary(backend, async ({ flight, records }) => {
    assert.deepEqual(await flight.questionsRetiredByRule(), [], "none yet");
    const launch = await flight.createArc(ARC);
    const mail = await flight.createArc({ ...ARC, title: "Mail" });
    const decide = decisions(records);
    const raise = (arc: string, title: string) => flight.raiseQuestion({ arc, ...ASK, title });
    const first = await raise(launch.id, "Which mailer?");
    const second = await raise(mail.id, "Which sender?");
    const third = await raise(launch.id, "Which region?");

    const retired = async (question: { id: string; fields: { title: string; arc: string } }, why: string) => {
      const rule = await decide(`The rule for ${question.fields.title}`, { authority: said("owner-directed") });
      await flight.retireQuestionByRule(question.id, { rule, why });
      const { at } = await markOf(records, question.id);
      await laterThan({ createdAt: at });
      return { id: question.id, title: question.fields.title, arc: question.fields.arc, at, rule, why };
    };
    const oldest = await retired(second, "His rule names the sender");
    const middle = await retired(third, "His rule names the region");
    const newest = await retired(first, "His rule names the mailer");

    assert.deepEqual(await flight.questionsRetiredByRule(), [newest, middle, oldest]);
  }));

  test("12.42 a question retired plainly is not listed, nor one restored since, even when it is later retired plainly; one restored and retired by the prep again is listed once, with the new rule and why", () => withLibrary(backend, async ({ flight, records }) => {
    const arc = await flight.createArc(ARC);
    const decide = decisions(records);
    const rule = await decide("Send through Mailgun", { authority: said("owner-directed") });
    const newRule = await decide("Send from the shop's address", { authority: said("owner-directed") });
    const raise = (title: string) => flight.raiseQuestion({ arc: arc.id, ...ASK, title });
    const prepRetired = async (title: string): Promise<string> => {
      const { id } = await raise(title);
      await flight.retireQuestionByRule(id, { rule, why: WHY });
      return id;
    };
    const restore = async (id: string, marked: boolean): Promise<void> => {
      const entries = await records.history({ id });
      const to = entries.find((entry) => entry.action !== "retired" && ("retiredByPrep" in entry.record.fields) === marked)!;
      await records.revert(id, to.seq, entries.at(-1)!.seq, { actor: "person:mick" });
    };

    const plain = await raise("Retired plainly");
    await flight.retireQuestion(plain.id, WHY);
    const kept = await prepRetired("Kept");
    const keptAt = (await markOf(records, kept)).at;

    const restored = await prepRetired("Restored with its mark");
    await restore(restored, true);
    const restoredBare = await prepRetired("Restored from before its mark");
    await restore(restoredBare, false);

    const thenPlain = await prepRetired("Restored with its mark, then retired plainly");
    await restore(thenPlain, true);
    await flight.retireQuestion(thenPlain, WHY);
    const editedThenPlain = await prepRetired("Restored with its mark, edited, then retired plainly");
    await restore(editedThenPlain, true);
    await flight.editQuestion(editedThenPlain, { context: "Three are in reach now" });
    await flight.retireQuestion(editedThenPlain, WHY);
    const bareThenPlain = await prepRetired("Restored from before its mark, then retired plainly");
    await restore(bareThenPlain, false);
    await flight.retireQuestion(bareThenPlain, WHY);
    const twiceThenPlain = await prepRetired("Restored twice, then retired plainly");
    await restore(twiceThenPlain, false);
    await restore(twiceThenPlain, true);
    await flight.retireQuestion(twiceThenPlain, WHY);

    const again = await prepRetired("Retired by the prep twice");
    await restore(again, true);
    await laterThan({ createdAt: keptAt });
    await laterThan({ createdAt: (await records.get(again))!.updatedAt });
    await flight.retireQuestionByRule(again, { rule: newRule, why: "The sender is settled now too" });

    const listed = await flight.questionsRetiredByRule();
    assert.deepEqual(
      listed.map((one) => [one.title, one.rule, one.why]),
      [
        ["Retired by the prep twice", newRule, "The sender is settled now too"],
        ["Kept", rule, WHY],
      ],
    );
    assert.deepEqual(listed.map(({ id }) => id), [again, kept]);
  }));
});
