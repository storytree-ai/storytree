import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { byCreation, MemoryTransactions, NumberTakenError, SchemaError, SchemaRecords, type Transactions } from "../../records/index.js";
import { connect, LIBRARY_SCHEMA } from "../../project/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { withLibrary } from "../../testing/with-library.js";
import { Knowledge, SupersessionLoopError } from "../index.js";

interface Library {
  readonly knowledge: Knowledge;
  readonly other: Knowledge;
  readonly records: SchemaRecords;
  readonly transactions: Transactions;
  cleanup(): Promise<void>;
}

interface Backend {
  readonly label: string;
  open(): Promise<Library>;
}

const memory: Backend = {
  label: "memory",
  async open() {
    const transactions = new MemoryTransactions();
    const records = new SchemaRecords(transactions, LIBRARY_SCHEMA);
    return {
      knowledge: new Knowledge(records),
      other: new Knowledge(new SchemaRecords(transactions, LIBRARY_SCHEMA)),
      records,
      transactions,
      cleanup: async () => {},
    };
  },
};

const postgres: Backend = {
  label: "postgres",
  async open() {
    const name = uniqueProjectName();
    const first = await connect({ url: testServerUrl() });
    const second = await connect({ url: testServerUrl() });
    const cleanup = async (): Promise<void> => {
      try {
        await Promise.all([first.close(), second.close()]);
      } finally {
        await dropTestDatabases([`storytree_${name}`]);
      }
    };
    try {
      const project = await first.openProject(name);
      const again = await second.openProject(name);
      return { knowledge: project.knowledge, other: again.knowledge, records: project.records, transactions: project.transactions, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};

const DECIDE = { title: "Send through Mailgun", text: "Its API is the simplest.", status: "accepted" } as const;

for (const backend of [memory, postgres]) describe(backend.label, () => {
  test("31.2 decisions recorded at once from separate connections get distinct numbers, each higher than any before, never reused", () => withLibrary(backend, async ({ knowledge, other, records, transactions }) => {
    const first = await knowledge.recordDecision(DECIDE);
    assert.equal(first.fields.number, 1, "a project's first decision is number 1");

    const raced = await Promise.all(
      Array.from({ length: 6 }, (_, n) => (n % 2 === 0 ? knowledge : other).recordDecision({ ...DECIDE, title: `Raced ${n}` })),
    );
    const numbers = raced.map((decision) => decision.fields.number ?? 0);
    assert.equal(new Set(numbers).size, 6, `distinct: ${numbers.join(", ")}`);
    assert.ok(numbers.every((number) => number > 1), "each higher than any before");
    assert.deepEqual([...numbers].sort((a, b) => a - b), [2, 3, 4, 5, 6, 7]);

    const last = raced.find((decision) => decision.fields.number === 7)!;
    await records.retire(last.id, "recorded by mistake");
    assert.equal((await knowledge.recordDecision(DECIDE)).fields.number, 8);

    assert.equal((await knowledge.recordDecision({ ...DECIDE, number: 640 })).fields.number, 640);
    assert.equal((await other.recordDecision(DECIDE)).fields.number, 641);
    const history = await transactions.history();
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, number: 7 }), NumberTakenError, "7 was used, though retired");
    assert.deepEqual(await transactions.history(), history, "nothing was written");
    for (const number of [900, undefined]) {
      await assert.rejects(knowledge.editNote(first.id, { number }), RangeError, "a number cannot change or be removed");
    }
    assert.deepEqual(await records.get(first.id), first);
    assert.deepEqual(await transactions.history(), history, "refused number edits write nothing");
  }));

  test("31.7 storytree switches once to a stored floor; concurrent decisions exceed it and every held number", () => withLibrary(backend, async ({ records, transactions, knowledge }) => {
    const own = new Knowledge(records, "storytree");
    const other = new Knowledge(new SchemaRecords(transactions, LIBRARY_SCHEMA), "storytree");
    const before = await transactions.history();
    await assert.rejects(own.recordDecision(DECIDE), /floor.*unset/i);
    await assert.rejects(knowledge.setDecisionNumberFloor(662, { apply: true }), /storytree project/);
    for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(own.setDecisionNumberFloor(invalid, { apply: true }), /positive safe integer/);
    }
    assert.equal(await own.setDecisionNumberFloor(662), 662);
    assert.deepEqual(await transactions.history(), before, "preview and refusals write nothing");
    assert.equal((await knowledge.recordDecision(DECIDE)).fields.number, 1, "other projects still start at 1");
    assert.equal((await own.recordDecision({ ...DECIDE, number: 660 })).fields.number, 660);

    const switched = await Promise.allSettled([
      own.setDecisionNumberFloor(662, { apply: true, actor: "supervisor" }),
      other.setDecisionNumberFloor(662, { apply: true }),
    ]);
    assert.equal(switched.filter((result) => result.status === "fulfilled").length, 1, "only one connection can switch on numbering");
    assert.equal((await other.recordDecision(DECIDE)).fields.number, 663, "fresh layer reads the stored floor");
    const after = await transactions.history();
    for (const floor of [661, 662, 700]) await assert.rejects(own.setDecisionNumberFloor(floor, { apply: true }), /already.*floor|floor.*already/i);
    assert.deepEqual(await transactions.history(), after, "floor is immutable");

    await transactions.save({ id: "foreign", type: "legacy", fields: { number: 710 } });
    await transactions.retire({ id: "foreign", reason: "number remains reserved" });
    await transactions.save({ id: "health-number", type: "health", fields: { number: 5000 } });
    const raced = await Promise.all([own.recordDecision(DECIDE), other.recordDecision(DECIDE)]);
    assert.deepEqual(raced.map((record) => record.fields.number).sort(), [711, 712]);
    await assert.rejects(own.recordDecision({ ...DECIDE, number: 710 }), NumberTakenError);
    assert.equal((await own.recordDecision({ ...DECIDE, number: 659 })).fields.number, 659, "explicit free numbers still work");
    assert.equal((await own.recordDecision({ ...DECIDE, number: 5000 })).fields.number, 5000, "health never reserves a decision number");
  }));

  test("31.3 a decision is superseded exactly when an accepted decision names it in supersedes; it stays readable, and a supersession loop is refused", () => withLibrary(backend, async ({ knowledge, records, transactions }) => {
    const story = await records.create("story", { title: "Visitor can sign up" });
    const old = await knowledge.recordDecision({ ...DECIDE, frontCoverOf: story.id });
    assert.equal((await knowledge.decision(old.id))?.status, "accepted");

    const proposal = await knowledge.recordDecision({ ...DECIDE, title: "Send through SES", status: "proposed", supersedes: [old.id], justifications: { [old.id]: "SES replaces Mailgun." } });
    assert.equal((await knowledge.decision(old.id))?.status, "accepted", "a proposal supersedes nothing yet");
    assert.deepEqual((await knowledge.frontCovers(story.id)).map(({ id }) => id), [old.id]);

    await knowledge.editNote(proposal.id, { status: "accepted", frontCoverOf: story.id });
    const read = await knowledge.decision(old.id);
    assert.equal(read?.status, "superseded");
    assert.deepEqual(read?.supersededBy, [proposal.id]);
    assert.equal(read?.record.fields.text, DECIDE.text, "its wording stays readable");
    assert.deepEqual((await knowledge.frontCovers(story.id)).map(({ id }) => id), [proposal.id], "it leaves its shelf, and its successor takes the place (13-b)");
    assert.deepEqual(await knowledge.relatedNotes(old.id), [], "supersedes is never a link (13-c)");

    const history = await transactions.history();
    await assert.rejects(
      knowledge.editNote(old.id, { supersedes: [proposal.id], justifications: { [proposal.id]: "A loop, refused." } }),
      (error: unknown) => error instanceof SupersessionLoopError && error.message.includes(`${old.id} → ${proposal.id} → ${old.id}`),
    );
    await assert.rejects(knowledge.editNote(old.id, { supersedes: [old.id], justifications: { [old.id]: "A loop, refused." } }), SupersessionLoopError);
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("31.10 decisions() gives every live decision's view in one reading, oldest first, as decision(id) does", () => withLibrary(backend, async ({ knowledge }) => {
    const old = await knowledge.recordDecision(DECIDE);
    const next = await knowledge.recordDecision({ ...DECIDE, title: "Send through SES", supersedes: [old.id], justifications: { [old.id]: "SES replaces Mailgun." } });
    const open = await knowledge.recordDecision({ ...DECIDE, title: "Queue the mail", status: "proposed" });
    await knowledge.composeStatement(open.id, "Mail waits in a queue.");
    const views = await knowledge.decisions();
    const records = [old, next, open].sort(byCreation);
    assert.deepEqual(views, await Promise.all(records.map(({ id }) => knowledge.decision(id))), "oldest first, each as decision(id) reads it");
    const status = Object.fromEntries(views.map((view) => [view.record.id, view.status]));
    assert.deepEqual(status, { [old.id]: "superseded", [next.id]: "accepted", [open.id]: "proposed" });
  }));

  test("31.4 status and the load-bearing mark are stored and read back, and a decision written before status was is upgraded to carry one", () => withLibrary(backend, async ({ knowledge, records, transactions }) => {
    const history = await transactions.history();
    await assert.rejects(
      knowledge.recordDecision({ title: "No status", text: "?" } as never),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("status"),
    );
    assert.deepEqual(await transactions.history(), history, "nothing was written");

    const marked = await knowledge.recordDecision({
      ...DECIDE,
      status: "proposed",
      loadBearing: true,
      authority: { basis: "owner-directed", scribedBy: "cli@main", at: "2026-09-27", ownerSaid: "yes, Mailgun" },
    });
    const read = await records.get(marked.id);
    assert.equal(read?.type === "decision" && read.fields.status, "proposed");
    assert.equal(read?.type === "decision" && read.fields.loadBearing, true);
    assert.equal(read?.type === "decision" && read.fields.authority?.ownerSaid, "yes, Mailgun", "who decided, in their own words");
    await assert.rejects(
      knowledge.recordDecision({ ...DECIDE, authority: { basis: "owner-ratified", scribedBy: "cli@main", at: "2026-09-27" } }),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("authority"),
      "a stamp claiming the owner quotes him",
    );

    await transactions.save({ id: "decision-old", type: "decision", version: 1, fields: { title: "Old", text: "Decided before status" } });
    const upgraded = await records.get("decision-old");
    assert.equal(upgraded?.version, 3);
    assert.equal(upgraded?.type === "decision" && upgraded.fields.status, "accepted", "what was recorded as decided reads accepted");
  }));

  test("31.34 a decision's front cover is a list: one id or several is stored as a list, a version 2 decision with one id reads back as a one-id list, and frontCovers returns a two-shelf decision on each shelf", () => withLibrary(backend, async ({ knowledge, records, transactions }) => {
    const story = await records.create("story", { title: "Visitor can sign up" });
    const form = await records.create("capability", { title: "Email form", story: story.id, proposed: true });
    const login = await records.create("capability", { title: "Login", story: story.id, proposed: true });

    const single = await knowledge.recordDecision({ ...DECIDE, frontCoverOf: form.id });
    assert.deepEqual(single.fields.frontCoverOf, [form.id], "one id is stored as a one-id list");
    const both = await knowledge.recordDecision({ ...DECIDE, title: "Send through SES", frontCoverOf: [login.id, form.id] });
    assert.deepEqual(both.fields.frontCoverOf, [login.id, form.id], "several ids are stored as a list, in the order given");
    assert.deepEqual((await transactions.get(both.id))?.fields.frontCoverOf, [login.id, form.id], "as stored");
    assert.equal((await transactions.get(both.id))?.version, 3);

    await transactions.save({ id: "decision-v2", type: "decision", version: 2, fields: { title: "Stored at two", text: "One id, as version 2 kept it.", status: "accepted", frontCoverOf: story.id } });
    const upgraded = await records.get("decision-v2");
    assert.equal(upgraded?.version, 3);
    assert.deepEqual(upgraded?.type === "decision" && upgraded.fields.frontCoverOf, [story.id], "a stored single id reads as a one-id list");

    assert.deepEqual((await knowledge.frontCovers(form.id)).map(({ id }) => id), [single, both].sort(byCreation).map(({ id }) => id), "the two-shelf decision is a cover of the capability it names second");
    assert.deepEqual((await knowledge.frontCovers(login.id)).map(({ id }) => id), [both.id], "and of the one it names first");
    assert.deepEqual((await knowledge.frontCovers(story.id)).map(({ id }) => id), ["decision-v2"], "a version 2 decision is a cover of its one shelf");

    const moved = await knowledge.editNote(single.id, { frontCoverOf: [login.id, story.id] }, { read: { frontCoverOf: [form.id] } });
    assert.deepEqual((moved?.fields as { frontCoverOf?: unknown } | undefined)?.frontCoverOf, [login.id, story.id]);
    assert.deepEqual((await knowledge.frontCovers(form.id)).map(({ id }) => id), [both.id]);
    assert.deepEqual((await knowledge.frontCovers(login.id)).map(({ id }) => id), [single, both].sort(byCreation).map(({ id }) => id));
  }));

  test("31.35 a decision may carry the whole-project mark, and one carrying both a front cover and the mark is refused, nothing written", () => withLibrary(backend, async ({ knowledge, records, transactions }) => {
    const story = await records.create("story", { title: "Visitor can sign up" });
    const marked = await knowledge.recordDecision({ ...DECIDE, title: "Everything is tested", wholeProject: true });
    assert.equal(marked.fields.wholeProject, true);
    assert.equal(marked.fields.frontCoverOf, undefined, "a whole-project decision is on no shelf");
    assert.deepEqual((await transactions.get(marked.id))?.fields.wholeProject, true, "stored");
    assert.deepEqual((await knowledge.frontCovers(story.id)), [], "it is on no story's shelf");

    const shelved = await knowledge.recordDecision({ ...DECIDE, title: "Signup is one page", frontCoverOf: story.id });
    const before = await transactions.history();
    const refused = (error: unknown): true => {
      assert.ok(error instanceof SchemaError, `expected a SchemaError, got: ${String(error)}`);
      assert.ok(error.fields.some((field) => field === "frontCoverOf" || field === "wholeProject"), `names a field at fault: ${error.message}`);
      return true;
    };
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, title: "Both", frontCoverOf: story.id, wholeProject: true }), refused);
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, title: "Both listed", frontCoverOf: [story.id], wholeProject: true }), refused);
    await assert.rejects(knowledge.editNote(shelved.id, { wholeProject: true }), refused, "marking a shelved decision");
    await assert.rejects(knowledge.editNote(marked.id, { frontCoverOf: story.id }), refused, "shelving a marked decision");
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");
    assert.deepEqual(await transactions.get(shelved.id), shelved, "the shelved decision is unchanged");
    assert.deepEqual(await transactions.get(marked.id), marked, "the marked decision is unchanged");

    const moved = await knowledge.editNote(shelved.id, { wholeProject: true, frontCoverOf: undefined }, { read: { frontCoverOf: [story.id] } });
    const movedFields = moved?.fields as { frontCoverOf?: unknown; wholeProject?: unknown } | undefined;
    assert.equal(movedFields?.wholeProject, true);
    assert.equal(movedFields?.frontCoverOf, undefined, "taking the mark leaves the shelf");
    assert.deepEqual(await knowledge.frontCovers(story.id), []);
  }));

  test("31.5 a decision may carry one composed statement, read as stale once the decision's text changed after it, and the full text is always readable", () => withLibrary(backend, async ({ knowledge }) => {
    const decision = await knowledge.recordDecision(DECIDE);
    assert.equal((await knowledge.decision(decision.id))?.composed, undefined, "none until one is composed");

    await knowledge.composeStatement(decision.id, "Mail goes through Mailgun.");
    const fresh = await knowledge.decision(decision.id);
    assert.equal(fresh?.composed?.statement, "Mail goes through Mailgun.");
    assert.equal(fresh?.composed?.stale, false);

    await knowledge.composeStatement(decision.id, "All mail goes through Mailgun.");
    assert.equal((await knowledge.decision(decision.id))?.composed?.statement, "All mail goes through Mailgun.", "one statement, replaced");

    await knowledge.editNote(decision.id, { title: "Mail through Mailgun" });
    assert.equal((await knowledge.decision(decision.id))?.composed?.stale, false, "only a change of text makes it stale");
    await knowledge.editNote(decision.id, { text: "Its API is the simplest, and it is cheap." });
    const stale = await knowledge.decision(decision.id);
    assert.equal(stale?.composed?.stale, true);
    assert.equal(stale?.composed?.statement, "All mail goes through Mailgun.", "kept, marked stale");
    assert.equal(stale?.record.fields.text, "Its API is the simplest, and it is cheap.", "and the full text reads as it is");
    assert.equal(await knowledge.composeStatement("decision_000000000000", "?"), null);
  }));

  test("31.12 a decision carried over from 0.2 is stamped brought-across, pointing at its 0.2 record and the basis 0.2 gave, in place of the owner's words", () => withLibrary(backend, async ({ knowledge, records, transactions }) => {
    const stamp = { scribedBy: "cli@main", at: "2026-11-05" };
    const carried = await knowledge.recordDecision({
      ...DECIDE,
      authority: { basis: "brought-across", ...stamp, broughtFrom: { record: "ADR-0138", basis: "owner-directed" } },
    });
    const read = await records.get(carried.id);
    assert.deepEqual(read?.type === "decision" && read.fields.authority?.broughtFrom, { record: "ADR-0138", basis: "owner-directed" });

    const history = await transactions.history();
    await assert.rejects(
      knowledge.recordDecision({ ...DECIDE, authority: { basis: "brought-across", ...stamp } }),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("authority") && /brought-across[\s\S]*broughtFrom/.test(error.message),
      "brought-across points at its 0.2 record",
    );
    await assert.rejects(
      knowledge.recordDecision({ ...DECIDE, authority: { basis: "carried", ...stamp } } as never),
      (error: unknown) => error instanceof SchemaError && /brought-across/.test(error.message),
      "the refusal of an unknown basis names brought-across among the five",
    );
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("31.16 a supersedesClauses entry names a live decision and clauses D<n>, or nothing is written; one naming no clause is partial and leaves the decision current", () => withLibrary(backend, async ({ knowledge, transactions }) => {
    const scoped = await knowledge.recordDecision(DECIDE);
    const partly = await knowledge.recordDecision({ ...DECIDE, title: "Mail from a queue" });
    const term = await knowledge.defineTerm({ term: "Mail", meaning: "Email." });
    const by = await knowledge.recordDecision({ ...DECIDE, title: "Receipts through SES", supersedesClauses: [{ decision: scoped.id, clauses: ["D2", "D3"] }, { decision: partly.id }], justifications: { [scoped.id]: "Receipts replace its D2 and D3.", [partly.id]: "Receipts replace part of it." } });
    assert.deepEqual((await knowledge.decision(by.id))?.record.fields.supersedesClauses, [{ decision: scoped.id, clauses: ["D2", "D3"] }, { decision: partly.id }]);

    const partial = await knowledge.decision(partly.id);
    assert.equal(partial?.status, "accepted", "an entry naming no clause never reads as superseding the whole decision");
    assert.deepEqual(partial?.supersededBy, []);
    assert.ok((await knowledge.rankAll("queue", { limit: 20 })).hits.some(({ note }) => note.id === partly.id), "current state still finds it");

    const history = await transactions.history();
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, supersedesClauses: [{ decision: term.id }], justifications: { [term.id]: "Not a decision." } }), /supersedesClauses/, "a term is not a decision");
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, supersedesClauses: [{ decision: "decision_000000000000", clauses: ["D1"] }], justifications: { decision_000000000000: "A missing decision." } }), /supersedesClauses/, "a missing decision");
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, supersedesClauses: [{ decision: scoped.id, clauses: ["2"] as never }], justifications: { [scoped.id]: "A clause misnamed." } }), /supersedesClauses/, "a clause is named D<n>");
    await assert.rejects(knowledge.editNote(by.id, { supersedesClauses: [{ decision: "decision_000000000000" }], justifications: { decision_000000000000: "A missing decision." } }), /supersedesClauses/, "an edit names a live decision too");
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("31.19 a decision given a new narrows, recorded or edited, is refused naming supersedesClauses, and nothing is written", () => withLibrary(backend, async ({ knowledge, transactions }) => {
    const narrowed = await knowledge.recordDecision(DECIDE);
    const other = await knowledge.recordDecision({ ...DECIDE, title: "Send through SES" });
    const history = await transactions.history();
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, title: "Receipts only", narrows: [narrowed.id], justifications: { [narrowed.id]: "Receipts narrow it." } }), /supersedesClauses/);
    await assert.rejects(knowledge.editNote(other.id, { narrows: [narrowed.id], justifications: { [narrowed.id]: "SES narrows it." } }), /supersedesClauses/);
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("31.31 a decision recorded with a link, supersedes or supersedesClauses entry to a decision and no justification for that target is refused, naming justification, the target and the justifications to pass, with nothing written; recorded with one it is stored, and a link to a definition needs none", () => withLibrary(backend, async ({ knowledge, records, transactions }) => {
    const target = await knowledge.recordDecision(DECIDE);
    const other = await knowledge.recordDecision({ ...DECIDE, title: "Send through SES" });
    const term = await knowledge.defineTerm({ term: "Mail", meaning: "Email." });
    const naming = (id: string) => (error: unknown) => error instanceof Error && error.message.includes("justification") && error.message.includes(id) && error.message.includes("justifications");

    const history = await transactions.history();
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, title: "Retry", links: [target.id] }), naming(target.id), "a link");
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, title: "Retry", status: "proposed", supersedes: [target.id] }), naming(target.id), "a supersedes");
    await assert.rejects(knowledge.recordDecision({ ...DECIDE, title: "Retry", supersedesClauses: [{ decision: target.id, clauses: ["D1"] }] }), naming(target.id), "a supersedesClauses entry");
    await assert.rejects(
      knowledge.recordDecision({ ...DECIDE, title: "Retry", links: [other.id, target.id], justifications: { [other.id]: "Follow it for the other sender." } } as never),
      naming(target.id),
      "a justification of another target does not justify this one",
    );
    assert.deepEqual(await transactions.history(), history, "nothing was written");

    const why = "Follow it for the queue's retry rule.\nLinked because this decision sends through it.";
    const justified = await knowledge.recordDecision({ ...DECIDE, title: "Retry", links: [target.id, term.id], justifications: { [target.id]: why } } as never);
    const stored = (await records.get(justified.id))?.fields as { links?: string[]; justifications?: Record<string, string> } | undefined;
    assert.deepEqual([stored?.links, stored?.justifications], [[target.id, term.id], { [target.id]: why }], "stored with its justification, keyed by its target");
    const plain = await knowledge.recordDecision({ ...DECIDE, title: "Log mail", links: [term.id] });
    assert.deepEqual(plain.fields.links, [term.id], "a link to a definition needs no justification");
  }));
});
