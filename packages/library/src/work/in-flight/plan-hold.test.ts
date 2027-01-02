import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { Worker } from "node:worker_threads";

import { tmpdir } from "node:os";

import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { mounted, VerbRefusal, type DoorWords } from "../../door/commands/verbs.js";
import { connect } from "../../index.js";
import { SchemaError } from "../../records/index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import * as planHold from "./plan-hold.js";
import { editPlanRecord, type PlanClaim } from "./plan-hold.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("10.62 · a plan edit made from a session holding an increment on a branch waits on it as a pending change until its branch merges, the live record unchanged; one made from a session holding none, an increment claimed on no branch or the main line, or to a record the increment planned, is applied live", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const claims = [{ session: "lane", increment: increment.id, since: "2026-10-15T00:00:00.000Z", branch: "claude/address-form" }];
  const description = async (): Promise<string | undefined> => ((await library.get(form.id))?.fields as { description?: string } | undefined)?.description;

  const held = await editPlanRecord(library, claims, "lane", { type: "capability", id: form.id, fields: { description: "Where they type it" } }, { actor: "session:lane" });
  assert.deepEqual(held, { held: increment.id }, "the branch's session's edit is held on its increment");
  assert.equal(await description(), undefined, "the live record is left alone");
  const pending = ((await library.get(increment.id))?.fields as { pending?: { record: string }[] } | undefined)?.pending ?? [];
  assert.deepEqual(pending.map((change) => change.record), [form.id], "the increment carries the change");

  const live = await editPlanRecord(library, claims, "person:owner", { type: "capability", id: form.id, fields: { description: "Typed here" } }, { actor: "person:owner" });
  assert.equal(live && "edited" in live ? live.edited.id : undefined, form.id, "an edit from main, by a session holding no increment, is applied");
  assert.equal(await description(), "Typed here");

  for (const branch of [undefined, "main"]) {
    const branchless = [{ session: "library-lane", increment: increment.id, since: "2026-10-15T00:00:00.000Z", ...(branch === undefined ? {} : { branch }) }];
    const applied = await editPlanRecord(library, branchless, "library-lane", { type: "capability", id: form.id, fields: { description: `Typed ${branch ?? "detached"}` } }, { actor: "session:library-lane" });
    assert.equal(applied && "edited" in applied ? applied.edited.id : undefined, form.id, `an increment claimed on ${branch ?? "no branch"} has none to merge, so its session's edit is applied`);
    assert.equal(await description(), `Typed ${branch ?? "detached"}`);
  }

  const own = await library.addCapability({ story: story.id, title: "Confirmation link" });
  const planned = await editPlanRecord(library, claims, "lane", { type: "capability", id: own.id, fields: { description: "Sent by mail" } }, { actor: "session:lane" });
  assert.equal(planned && "edited" in planned ? (planned.edited.fields as { description?: string }).description : undefined, "Sent by mail", "one the increment planned is edited live");
});

test("10.64 · Given another live session claims a capability, directly or on its claimed increment's list, when another session (not a person) adds, edits or retires a contract on it, then the write is refused unwritten, naming the holder and the capability and to wait on its claim; the holder's own write is accepted", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const mail = await library.addCapability({ story: story.id, title: "Welcome mail" });
  const free = await library.addCapability({ story: story.id, title: "Thanks page" });
  const link = await library.addEdge({ from: form.id, to: free.id });
  const onForm = await library.addContract({ capability: form.id, title: "3.1 · Accepts a valid address" });
  const onLink = await library.addContract({ edge: link.id, title: "3.2 · The form sends its visitor to the thanks page" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Welcome mail", objective: "Send it", body: "Red then green" });
  await library.editIncrement(increment.id, { capabilities: [mail.id] });
  await library.advanceIncrement(increment.id, "active");
  const claims = [
    { session: "form-lane", capability: form.id, since: "2026-11-24T14:00:00.000Z", holder: "live" as const },
    { session: "mail-lane", increment: increment.id, since: "2026-11-24T14:00:00.000Z", holder: "live" as const },
    { session: "idle-lane", capability: free.id, since: "2026-11-24T13:00:00.000Z", holder: "idle" as const },
  ];
  const titleOf = async (id: string): Promise<string | undefined> => ((await library.get(id))?.fields as { title?: string } | undefined)?.title;

  const edited = await editPlanRecord(library, claims, "other-lane", { type: "contract", id: onForm.id, fields: { title: "3.1 · Accepts any address" } }, { actor: "session:other-lane" });
  assert.ok(edited !== null && "refused" in edited, `another session's edit of a contract on a claimed capability is refused: ${JSON.stringify(edited)}`);
  assert.ok(edited.refused.includes("form-lane") && edited.refused.includes(form.id) && /wait on/.test(edited.refused), edited.refused);
  assert.equal(await titleOf(onForm.id), "3.1 · Accepts a valid address", "the refused edit wrote nothing");

  const refused = async (session: string, target: string): Promise<string | undefined> => planHold.refuseHeldPlanWrite(library, claims, session, target);
  for (const [target, holder, capability, what] of [
    [form.id, "form-lane", form.id, "a new contract on a capability claimed directly"],
    [onForm.id, "form-lane", form.id, "an edit or retirement of a contract on a capability claimed directly"],
    [mail.id, "mail-lane", mail.id, "a new contract on a capability on the list of an increment another live session claims"],
    [link.id, "form-lane", form.id, "a new contract on an edge whose from is a claimed capability"],
    [onLink.id, "form-lane", form.id, "an edit or retirement of a contract on an edge whose from is a claimed capability"],
  ] as const) {
    const said = await refused("other-lane", target);
    assert.ok(said !== undefined && said.includes(holder) && said.includes(capability) && /wait on/.test(said) && /claim/.test(said), `${what} is refused, naming ${holder} and ${capability} and to wait on its claim: ${said}`);
  }
  assert.equal(await refused("form-lane", form.id), undefined, "the holder's own new contract is accepted");
  assert.equal(await refused("form-lane", onForm.id), undefined, "the holder's own edit or retirement is accepted");
  assert.equal(await refused("mail-lane", mail.id), undefined, "the session claiming the increment that lists it writes on it");
  assert.equal(await refused("person:owner", onForm.id), undefined, "a person's write is accepted");
  assert.equal(await refused("other-lane", free.id), undefined, "an idle session's claim does not count");

  const own = await editPlanRecord(library, claims, "form-lane", { type: "contract", id: onForm.id, fields: { title: "3.1 · Accepts a postal address" } }, { actor: "session:form-lane" });
  assert.ok(own !== null && "edited" in own, "the holder's own edit is applied");
  assert.equal(await titleOf(onForm.id), "3.1 · Accepts a postal address");
});

test("10.64 · Given another live session claims the capability a waiting link starts from, when the session holding the link adds a contract on it, then the write is refused unwritten, naming the holder and the capability and to wait on its claim", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const create = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const thanks = await library.addCapability({ story: story.id, title: "Thanks page" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Thank them", objective: "Link them", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const lane = { session: "lane", increment: increment.id, since: "2026-11-24T14:00:00.000Z", branch: "claude/thank-them", holder: "live" as const };
  let claims: PlanClaim[] = [lane];
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => claims,
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };
  const made = await create.act({ "<kind>": "edge", "<fields>": { from: form.id, to: thanks.id } }, context, WORDS);
  const edge = /edge_[0-9a-f]{12}/.exec(made.text)?.[0];
  assert.ok(edge !== undefined, made.text);
  assert.equal(await library.get(edge), null, "the link waits");
  claims = [lane, { session: "form-lane", capability: form.id, since: "2026-11-24T15:00:00.000Z", holder: "live" }];
  const before = (await library.get(increment.id))?.fields;

  await assert.rejects(
    create.act({ "<kind>": "contract", "<fields>": { edge, title: "Thanks them by name" } }, context, WORDS),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, String(error));
      for (const part of ["nothing written", edge, form.id, "form-lane", "wait on that capability's claim"]) assert.ok(error.message.includes(part), `names ${part}: ${error.message}`);
      return true;
    },
  );

  assert.deepEqual((await library.get(increment.id))?.fields, before, "no contract waits on the increment");
  assert.deepEqual((await library.projectTree()).stories[0]!.capabilities.flatMap(({ contracts }) => contracts), []);
});

test("10.65 · Given another live session claims a capability, directly or on its claimed increment's list, when another session (not a person) edits a contract to move it onto that capability (its capability, or an edge whose from is it), then the edit is refused unwritten, naming the holder and the capability and to wait on its claim; the holder's own move is accepted", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const mail = await library.addCapability({ story: story.id, title: "Welcome mail" });
  const free = await library.addCapability({ story: story.id, title: "Thanks page" });
  const link = await library.addEdge({ from: form.id, to: free.id });
  const loose = await library.addContract({ capability: free.id, title: "3.1 · Thanks the visitor by name" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Welcome mail", objective: "Send it", body: "Red then green" });
  await library.editIncrement(increment.id, { capabilities: [mail.id] });
  await library.advanceIncrement(increment.id, "active");
  const claims = [
    { session: "form-lane", capability: form.id, since: "2026-11-24T14:00:00.000Z", holder: "live" as const },
    { session: "mail-lane", increment: increment.id, since: "2026-11-24T14:00:00.000Z", holder: "live" as const },
  ];
  const placeOf = async (): Promise<{ capability: string | undefined; edge: string | undefined }> => {
    const fields = (await library.get(loose.id))?.fields as { capability?: string; edge?: string } | undefined;
    return { capability: fields?.capability, edge: fields?.edge };
  };

  for (const [fields, holder, capability, what] of [
    [{ capability: form.id }, "form-lane", form.id, "a move onto a capability claimed directly"],
    [{ edge: link.id }, "form-lane", form.id, "a move onto an edge whose from is a claimed capability"],
    [{ capability: mail.id }, "mail-lane", mail.id, "a move onto a capability on the list of an increment another live session claims"],
  ] as const) {
    const moved = await editPlanRecord(library, claims, "other-lane", { type: "contract", id: loose.id, fields }, { actor: "session:other-lane" });
    assert.ok(moved !== null && "refused" in moved, `${what} is refused: ${JSON.stringify(moved)}`);
    assert.ok(moved.refused.includes(holder) && moved.refused.includes(capability) && /wait on/.test(moved.refused), `${what} names ${holder} and ${capability} and to wait on its claim: ${moved.refused}`);
    assert.deepEqual(await placeOf(), { capability: free.id, edge: undefined }, `${what} wrote nothing`);
  }

  const own = await editPlanRecord(library, claims, "form-lane", { type: "contract", id: loose.id, fields: { capability: form.id } }, { actor: "session:form-lane" });
  assert.ok(own !== null && "edited" in own, `the holder's own move is applied: ${JSON.stringify(own)}`);
  assert.deepEqual(await placeOf(), { capability: form.id, edge: undefined });
});

test("10.87 · the session's held edit moving a contract answers with the increment and the numbered title pended, past the tests it is told of; a held edit that pends nothing about the title answers with none", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Context service" });
  const retrieval = await library.addCapability({ title: "3 · Retrieval", story: story.id });
  const api = await library.addCapability({ title: "5 · Context API", story: story.id });
  const ranks = await library.addContract({ title: "Ranks by recency", capability: api.id });
  const cites = await library.addContract({ title: "Cites its sources", capability: api.id });
  const increment = await library.addIncrement({ arc: arc.id, title: "Ranking moves", objective: "Move it", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const claims = [{ session: "lane", increment: increment.id, since: "2026-12-23T00:00:00.000Z", branch: "claude/ranking-moves" }];
  const writer = { actor: "session:lane", testedNumbers: ["3.1", "3.2"] };
  const move = (fields: Record<string, unknown>) => editPlanRecord(library, claims, "lane", { type: "contract", id: ranks.id, fields }, writer);

  assert.deepEqual(await move({ capability: retrieval.id }), { held: increment.id, title: "3.3 · Ranks by recency" });
  const pending = ((await library.get(increment.id))?.fields as { pending?: { after?: Record<string, unknown> }[] } | undefined)?.pending ?? [];
  assert.deepEqual(pending.map(({ after }) => after), [{ capability: retrieval.id, title: "3.3 · Ranks by recency" }]);
  assert.equal(((await library.get(ranks.id))?.fields as { title?: string } | undefined)?.title, "5.1 · Ranks by recency", "the live contract is left alone");

  const described = await editPlanRecord(library, claims, "lane", { type: "contract", id: cites.id, fields: { description: "Names each file it read" } }, writer);
  assert.deepEqual(described, { held: increment.id });
});

async function nestingPlan(t: { after: (hook: () => Promise<void>) => void }) {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const elsewhere = await library.addStory({ title: "Sign in" });
  const add = async (title: string, in_ = story.id) => (await library.addCapability({ story: in_, title })).id;
  const levels = { levels: ["packages/sign-up/src/form"] };
  const nest = async (id: string, parent: string) => library.editCapability(id, { parent }, levels);
  const form = await add("Form");
  const alone = await add("Receipts");
  const beside = await add("Reminders");
  const cleared = await add("Labels");
  const unlevelled = await add("Hints");
  const stranger = await add("Password", elsewhere.id);
  const gone = await add("Coupons");
  const retiring = await add("Gifts");
  const outer = await add("Address");
  const inner = await add("Postcode");
  const first = await add("Phone");
  const second = await add("Dialling code");
  const holder = await add("Consent");
  const held = await add("Terms");
  await nest(cleared, form);
  await nest(inner, outer);
  await nest(held, holder);
  await library.retire(gone, "never wanted");
  const increment = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Nest receipts", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const claims = [{ session: "lane", increment: increment.id, since: "2026-11-27T00:00:00.000Z", branch: "claude/address-form" }];
  const writer = { actor: "session:lane", ...levels };
  const read = async (id: string): Promise<{ title?: string; parent?: string } | undefined> => (await library.get(id))?.fields as { title?: string; parent?: string } | undefined;
  const pending = async () => ((await library.get(increment.id))?.fields as { pending?: { record: string; after?: Record<string, unknown> }[] } | undefined)?.pending ?? [];
  const edit = (id: string, fields: Record<string, unknown>, options: { actor: string; levels?: string[] } = writer) => editPlanRecord(library, claims, "lane", { type: "capability", id, fields }, options);
  return { library, increment, claims, writer, levels, nest, read, pending, edit, add, form, alone, beside, cleared, unlevelled, stranger, gone, retiring, outer, inner, first, second, holder, held };
}

test("10.67 · a capability edit giving or clearing its parent, alone or beside other fields, from a session holding an increment claimed on a branch, to a capability it did not plan and not given live, waits pending with the live plan unchanged; a parent with no code level, not live, pending retirement, in another story or closing a loop, each with the increment's pending changes laid over, is refused with nothing written; given live, from a session holding none, or to a capability the increment planned, it goes live", async (t) => {
  const { library, increment, claims, writer, levels, nest, read, pending, edit, add, form, alone, beside, cleared, unlevelled, stranger, gone, retiring, outer, inner, first, second, holder, held } = await nestingPlan(t);

  for (const [what, id, fields, options] of [
    ["a parent alone", alone, { parent: form }, writer],
    ["a parent beside a title", beside, { title: "Kept reminders", parent: form }, writer],
    ["a cleared parent, no levels given", cleared, { parent: undefined }, { actor: "session:lane" }],
  ] as const) {
    const before = await library.get(id);
    assert.deepEqual(await edit(id, fields, options), { held: increment.id }, `${what} waits on the increment`);
    assert.deepEqual(await library.get(id), before, `${what} leaves the live capability unchanged`);
  }
  assert.deepEqual((await pending()).map(({ record, after }) => [record, after]), [
    [alone, { parent: form }],
    [beside, { title: "Kept reminders", parent: form }],
    [cleared, { parent: null }],
  ]);

  await library.pendChange(increment.id, { record: retiring, retire: "gifts are dropped" });
  await edit(first, { parent: second });
  await edit(held, { parent: undefined });
  await nest(second, first);
  const watchdog = new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 60_000)", { eval: true });
  t.after(() => watchdog.terminate());
  const judged: [string, string][] = [];
  const expected: [string, string][] = [];
  for (const [what, id, parent, found, reason] of [
    ["a parent with no level behind it", unlevelled, form, [], /has no folder with its own entry file/],
    ["a parent in another story", unlevelled, stranger, levels.levels, /another story/],
    ["a parent that is no live capability", unlevelled, gone, levels.levels, /no live capability/],
    ["a parent pending retirement on the increment", unlevelled, retiring, levels.levels, /retir|no live capability/],
    ["a loop in the live plan", outer, inner, levels.levels, /cannot sit inside itself/],
    ["a loop only the increment's pending parent closes", second, first, levels.levels, /cannot sit inside itself/],
    ["a loop of a pending parent and a live one that does not pass through it", unlevelled, first, levels.levels, /cannot sit inside itself/],
  ] as const) {
    const state = async () => [await library.get(id), await pending()];
    const before = await state();
    const outcome = await edit(id, { parent }, { actor: "session:lane", levels: [...found] }).then(
      (result) => `taken: ${JSON.stringify(result)}`,
      (error: unknown) => (error instanceof SchemaError && reason.test(error.message) && error.message.includes(parent) ? "refused" : `refused otherwise: ${String(error)}`),
    );
    const after = await state();
    judged.push([what, isDeepStrictEqual(after, before) ? outcome : `${outcome}, and wrote`]);
    expected.push([what, "refused"]);
  }
  assert.deepEqual(judged, expected);

  assert.deepEqual(await edit(holder, { parent: held }), { held: increment.id }, "no loop once the increment's pending clear is laid over");

  const live = await editPlanRecord(library, claims, "lane", { type: "capability", id: unlevelled, fields: { title: "Kept hints", parent: form }, live: true }, writer);
  assert.ok(live !== null && "edited" in live, `the whole edit given live is applied: ${JSON.stringify(live)}`);
  assert.deepEqual([(await read(unlevelled))?.title, (await read(unlevelled))?.parent], ["Kept hints", form]);

  const tax = await add("Tax");
  const free = await editPlanRecord(library, [], "other-lane", { type: "capability", id: tax, fields: { title: "Taxes", parent: form } }, { ...writer, actor: "session:other-lane" });
  assert.ok(free !== null && "edited" in free, `from a session holding no increment it is applied live: ${JSON.stringify(free)}`);
  assert.equal((await read(tax))?.title, "Taxes");
  assert.equal((await read(tax))?.parent, form);

  const own = await add("Confirmation link");
  const planned = await edit(own, { title: "Confirmation mail", parent: form });
  assert.ok(planned !== null && "edited" in planned, `to a capability the increment planned it is applied live: ${JSON.stringify(planned)}`);
  assert.equal((await read(own))?.title, "Confirmation mail");
  assert.equal((await read(own))?.parent, form);
});

async function foldedIncrements(t: { after: (hook: () => Promise<void>) => void }) {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const mail = await library.addCapability({ story: story.id, title: "Mail" });
  const own = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Red then green" });
  const folded = await library.addIncrement({ arc: arc.id, title: "Mail copy", objective: "Reword it", body: "Red then green" });
  const other = await library.addIncrement({ arc: arc.id, title: "Thanks page", objective: "Add it", body: "Red then green" });
  for (const increment of [own, folded, other]) await library.advanceIncrement(increment.id, "active");
  const description = async (): Promise<string | undefined> => ((await library.get(form.id))?.fields as { description?: string } | undefined)?.description;
  const pendingOn = async (id: string): Promise<string[]> => (((await library.get(id))?.fields as { pending?: { record: string }[] } | undefined)?.pending ?? []).map((change) => change.record);
  const branchOf = (id: string): string => `claude/increment-${id.slice("increment_".length)}-abc`;
  return { library, form, mail, own, folded, other, description, pendingOn, branchOf };
}

test("10.71 · a plan edit naming an increment pends on it when its session holds it claimed on a branch, however later another was claimed, and is refused unwritten, saying why and what to do, when the session holds another increment on a branch but not the named one there; a session holding none on a branch applies it live", async (t) => {
  const { library, form, own, folded, other, description, pendingOn } = await foldedIncrements(t);
  const writer = { actor: "session:lane" };
  const claims = [
    { session: "lane", increment: own.id, since: "2026-12-04T10:00:00.000Z", branch: "claude/address-form" },
    { session: "lane", increment: folded.id, since: "2026-12-04T11:00:00.000Z", branch: "claude/mail-copy" },
  ];

  const named = await editPlanRecord(library, claims, "lane", { type: "capability", id: form.id, fields: { description: "Where they type it" }, increment: own.id }, writer);
  assert.deepEqual(named, { held: own.id }, "the edit waits on the increment it names, not the last one claimed");
  assert.deepEqual(await pendingOn(own.id), [form.id], "the named increment carries the change");
  assert.deepEqual(await pendingOn(folded.id), [], "the last-claimed increment carries none");
  assert.equal(await description(), undefined, "the live record is unchanged");

  for (const [what, held] of [
    ["an increment the session does not hold", [claims[0]!]],
    ["an increment the session holds on no branch", [claims[0]!, { session: "lane", increment: other.id, since: "2026-12-04T12:00:00.000Z" }]],
    ["an increment only another session holds on a branch", [claims[0]!, { session: "rival", increment: other.id, since: "2026-12-04T12:00:00.000Z", branch: "claude/thanks-page" }]],
  ] as const) {
    const refused = await editPlanRecord(library, held, "lane", { type: "capability", id: form.id, fields: { description: "Typed anyway" }, increment: other.id }, writer);
    assert.ok(refused !== null && "refused" in refused, `${what} is refused: ${JSON.stringify(refused)}`);
    assert.ok(refused.refused.includes(other.id) && refused.refused.includes(own.id), `it names the increment given and the one held: ${refused.refused}`);
    assert.match(refused.refused, /claim|--live|without --increment/i, `it says what to do: ${refused.refused}`);
    assert.equal(await description(), undefined, `${what} wrote nothing live`);
    assert.deepEqual(await pendingOn(other.id), [], `${what} wrote nothing pending on the named increment`);
    assert.deepEqual(await pendingOn(own.id), [form.id], `${what} left the held increment's pending as it was`);
  }

  for (const [what, none] of [
    ["no claim", []],
    ["a claim on the main line", [{ session: "lane", increment: own.id, since: "2026-12-04T10:00:00.000Z", branch: "main" }]],
    ["a claim on no branch", [{ session: "lane", increment: own.id, since: "2026-12-04T10:00:00.000Z" }]],
  ] as const) {
    const applied = await editPlanRecord(library, none, "lane", { type: "capability", id: form.id, fields: { description: `Typed with ${what}` }, increment: other.id }, writer);
    assert.ok(applied !== null && "edited" in applied, `with ${what}, naming an increment applies live: ${JSON.stringify(applied)}`);
    assert.equal(await description(), `Typed with ${what}`);
  }
  assert.deepEqual(await pendingOn(other.id), [], "the live edits waited on nothing");
});

test("10.72 · a plan edit naming no increment, from a session holding several claimed on branches, pends on the one whose claim's branch carries its id, before any later-claimed one, however the claims are ordered", async (t) => {
  const { library, form, mail, own, folded, description, pendingOn, branchOf } = await foldedIncrements(t);
  const writer = { actor: "session:lane" };
  const edit = (claims: readonly { session: string; increment: string; since: string; branch: string }[], id: string, text: string) =>
    editPlanRecord(library, claims, "lane", { type: "capability", id, fields: { description: text } }, writer);

  const ownFirst = await edit([
    { session: "lane", increment: own.id, since: "2026-12-04T10:00:00.000Z", branch: branchOf(own.id) },
    { session: "lane", increment: folded.id, since: "2026-12-04T11:00:00.000Z", branch: "claude/mail-copy" },
  ], form.id, "Where they type it");
  assert.deepEqual(ownFirst, { held: own.id }, "the worktree's increment, claimed first, takes the change");
  assert.deepEqual(await pendingOn(own.id), [form.id]);
  assert.deepEqual(await pendingOn(folded.id), [], "the later-claimed one carries none");

  const foldedFirst = await edit([
    { session: "lane", increment: folded.id, since: "2026-12-04T10:00:00.000Z", branch: branchOf(folded.id) },
    { session: "lane", increment: own.id, since: "2026-12-04T11:00:00.000Z", branch: "claude/address-form" },
  ], mail.id, "Where they mail it");
  assert.deepEqual(foldedFirst, { held: folded.id }, "the one whose branch carries its id takes it, whichever was claimed first");
  assert.deepEqual(await pendingOn(folded.id), [mail.id]);
  assert.deepEqual(await pendingOn(own.id), [form.id], "the earlier change stays where it was");
  assert.equal(await description(), undefined, "the live record is unchanged");
});

test("10.71 · library edit --increment, run by a session holding that increment on a branch and a later one on another, waits on the named one; naming one it does not hold on a branch is refused with nothing written; a session holding none applies it live", async (t) => {
  const { library, form, own, folded, other, description, pendingOn } = await foldedIncrements(t);
  const edit = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "edit")!;
  const contextOf = (claims: PlanClaim[]): LibraryVerbContext => ({
    library, project: "storytree", session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => claims,
    testedNumbers: async () => ({ tested: [], untested: [] }),
  });
  const holding = contextOf([
    { session: "lane", increment: own.id, since: "2026-12-04T10:00:00.000Z", branch: "claude/address-form" },
    { session: "lane", increment: folded.id, since: "2026-12-04T11:00:00.000Z" },
  ]);

  const held = await edit.act({ "<id>": form.id, "<fields>": { description: "Where they type it", increment: own.id }, live: false }, holding, WORDS);
  assert.ok(held.text.includes(`pending on increment ${own.id}`), held.text);
  assert.deepEqual(await pendingOn(own.id), [form.id], "the named increment carries the change");
  assert.deepEqual(await pendingOn(folded.id), [], "the last-claimed one carries none");
  assert.equal(await description(), undefined, "the live record is unchanged");

  await assert.rejects(
    edit.act({ "<id>": form.id, "<fields>": { description: "Typed anyway", increment: other.id }, live: false }, holding, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message.includes(other.id) && error.message.includes(own.id),
    "an increment it does not hold is refused, naming both",
  );
  assert.equal(await description(), undefined, "the refusal wrote nothing live");
  assert.deepEqual(await pendingOn(other.id), [], "the refusal wrote nothing pending");
  assert.deepEqual(await pendingOn(own.id), [form.id], "the held increment's pending is as it was");

  const free = await edit.act({ "<id>": form.id, "<fields>": { description: "Typed live", increment: other.id }, live: false }, contextOf([]), WORDS);
  assert.match(free.text, /^Edited capability/, free.text);
  assert.equal(await description(), "Typed live", "a session holding none applies it live");
});

type PendingEntry = { record: string; before?: Record<string, unknown>; after?: Record<string, unknown>; retire?: string };

test("10.83 · A live plan edit by a session whose held increment holds a pending change to the same record takes the fields it sets off that pending change, dropping the change when none remain; the fields it does not set and a pending retirement stay, and a refused live edit leaves the pending change as it was, so the increment's landed close finds nothing stale and queues no redo (friction_f02365572601)", async (t) => {
  const { library, form, own, description, pendingOn } = await foldedIncrements(t);
  const claims = [{ session: "lane", increment: own.id, since: "2026-12-22T10:00:00.000Z", branch: "claude/address-form" }];
  const writer = { actor: "session:lane" };
  const pendingOf = async (): Promise<PendingEntry[]> => ((await library.get(own.id))?.fields as { pending?: PendingEntry[] } | undefined)?.pending ?? [];
  const redos = async (): Promise<number> => (await library.list("increment")).length;

  const held = await editPlanRecord(library, claims, "lane", { type: "capability", id: form.id, fields: { description: "Where they type it" } }, writer);
  assert.deepEqual(held, { held: own.id }, "the edit waits on the held increment");
  const before = await pendingOf();
  assert.deepEqual(before.map((change) => change.record), [form.id]);

  await assert.rejects(
    editPlanRecord(library, claims, "lane", { type: "capability", id: form.id, fields: { description: "Typed live", story: "story_000000000000" }, live: true }, writer),
    "a live edit the editor refuses throws",
  );
  assert.deepEqual(await pendingOf(), before, "the refused live edit left the pending change as it was");
  assert.equal(await description(), undefined, "the refused live edit wrote nothing");

  const live = await editPlanRecord(library, claims, "lane", { type: "capability", id: form.id, fields: { description: "Typed live" }, live: true }, writer);
  assert.ok(live !== null && "edited" in live, `the live edit is applied: ${JSON.stringify(live)}`);
  assert.equal(await description(), "Typed live");
  assert.deepEqual(await pendingOn(own.id), [], "the change whose only field the live edit set is dropped whole");

  const count = await redos();
  const landed = await library.applyPending(own.id, "#9");
  assert.deepEqual(landed, { applied: [] }, "the landing finds nothing pending, so nothing stale");
  assert.equal(await description(), "Typed live", "the landing left the live edit as it was");
  assert.equal(await redos(), count, "no redo increment was parked");
});

test("10.83 · a live edit of one of two pended fields leaves the other pending, to apply at the landed close without parking a redo", async (t) => {
  const { library, form, own, description } = await foldedIncrements(t);
  const claims = [{ session: "lane", increment: own.id, since: "2026-12-22T10:00:00.000Z", branch: "claude/address-form" }];
  const writer = { actor: "session:lane" };
  const pendingOf = async (): Promise<PendingEntry[]> => ((await library.get(own.id))?.fields as { pending?: PendingEntry[] } | undefined)?.pending ?? [];
  const titleOf = async (): Promise<string | undefined> => ((await library.get(form.id))?.fields as { title?: string } | undefined)?.title;
  const redos = async (): Promise<number> => (await library.list("increment")).length;

  await editPlanRecord(library, claims, "lane", { type: "capability", id: form.id, fields: { title: "Address form", description: "Where they type it" } }, writer);
  const live = await editPlanRecord(library, claims, "lane", { type: "capability", id: form.id, fields: { description: "Typed live" }, live: true }, writer);
  assert.ok(live !== null && "edited" in live, `the live edit is applied: ${JSON.stringify(live)}`);

  const [change, ...others] = await pendingOf();
  assert.equal(others.length, 0, "one change to the record remains");
  assert.equal(change?.record, form.id);
  assert.deepEqual(change?.after, { title: "Address form" }, "the field the live edit did not set stays pending, the one it set is off");
  assert.deepEqual(Object.keys(change?.before ?? {}), ["title"], "its before follows the same fields");

  const count = await redos();
  const landed = await library.closeIncrement(own.id, { pr: "#9", disposition: "landed" });
  assert.equal(landed?.fields.status, "closed");
  assert.equal(await titleOf(), "Address form", "the field left pending applies at the landed close");
  assert.equal(await description(), "Typed live", "the field set live is not overwritten");
  assert.equal(await redos(), count, "the landed close queued no redo");
});

test("10.83 · a live edit of a record the held increment holds a pending retirement of leaves the retirement pending as it was", async (t) => {
  const { library, mail, own } = await foldedIncrements(t);
  const claims = [{ session: "lane", increment: own.id, since: "2026-12-22T10:00:00.000Z", branch: "claude/address-form" }];
  const writer = { actor: "session:lane" };
  const pendingOf = async (): Promise<PendingEntry[]> => ((await library.get(own.id))?.fields as { pending?: PendingEntry[] } | undefined)?.pending ?? [];

  await library.pendChange(own.id, { record: mail.id, retire: "overtaken by the address form" }, writer);
  const before = await pendingOf();
  assert.deepEqual(before.map((change) => [change.record, change.retire]), [[mail.id, "overtaken by the address form"]]);

  const live = await editPlanRecord(library, claims, "lane", { type: "capability", id: mail.id, fields: { description: "Typed live" }, live: true }, writer);
  assert.ok(live !== null && "edited" in live, `the live edit is applied: ${JSON.stringify(live)}`);
  assert.deepEqual(await pendingOf(), before, "the pending retirement is left as it is");
});

test("10.83 · a live edit takes its fields off the pending change of the increment it names, else of the one its session holds, and off no other increment's, nor when a person or a session holding another makes it", async (t) => {
  const { library, form, own, folded, description, pendingOn, branchOf } = await foldedIncrements(t);
  const writer = { actor: "session:lane" };
  const pendOnOwn = async (claims: readonly { session: string; increment: string; since: string; branch: string }[], text: string) => {
    const held = await editPlanRecord(library, claims, "lane", { type: "capability", id: form.id, fields: { description: text }, increment: own.id }, writer);
    assert.deepEqual(held, { held: own.id }, "the edit waits on the increment it names");
  };
  const both = [
    { session: "lane", increment: own.id, since: "2026-12-22T10:00:00.000Z", branch: "claude/address-form" },
    { session: "lane", increment: folded.id, since: "2026-12-22T11:00:00.000Z", branch: branchOf(folded.id) },
  ];

  await pendOnOwn(both, "Where they type it");
  const person = await editPlanRecord(library, both, "person:owner", { type: "capability", id: form.id, fields: { description: "Typed by the owner" }, live: true }, { actor: "person:owner" });
  assert.ok(person !== null && "edited" in person, "a person's live edit is applied");
  assert.deepEqual(await pendingOn(own.id), [form.id], "a person's live edit takes nothing off the increment's pending change");

  const other = await editPlanRecord(library, both, "lane", { type: "capability", id: form.id, fields: { description: "Typed by the folded lane" }, live: true }, writer);
  assert.ok(other !== null && "edited" in other, "a live edit by the session is applied");
  assert.deepEqual(await pendingOn(own.id), [form.id], "the session holds the folded increment, which has no change to the record, so the other increment's change stays");

  const named = await editPlanRecord(library, both, "lane", { type: "capability", id: form.id, fields: { description: "Typed naming it" }, live: true, increment: own.id }, writer);
  assert.ok(named !== null && "edited" in named, "a live edit naming the increment is applied");
  assert.deepEqual(await pendingOn(own.id), [], "naming the increment takes the field off its change");
  assert.equal(await description(), "Typed naming it");

  const carried = [{ session: "lane", increment: own.id, since: "2026-12-22T10:00:00.000Z", branch: branchOf(own.id) }];
  await pendOnOwn(carried, "Pended again");
  assert.deepEqual(await pendingOn(own.id), [form.id]);
  const held = await editPlanRecord(library, carried, "lane", { type: "capability", id: form.id, fields: { description: "Typed holding it" }, live: true }, writer);
  assert.ok(held !== null && "edited" in held, "a live edit naming none is applied");
  assert.deepEqual(await pendingOn(own.id), [], "naming none takes the field off the change of the increment the session holds");
});

test("10.82 · Given another live session holds an increment's claim, when a session (not a person) rewrites its body or edits its capabilities list to drop one it lists, then the edit is refused unwritten, naming the holder; an appended body, an added capability and the holder's own edit go through", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const mail = await library.addCapability({ story: story.id, title: "Welcome mail" });
  const page = await library.addCapability({ story: story.id, title: "Thanks page" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Welcome mail", objective: "Send it", body: "Red then green" });
  await library.editIncrement(increment.id, { capabilities: [form.id, mail.id] });
  await library.advanceIncrement(increment.id, "active");
  const claims: PlanClaim[] = [{ session: "mail-lane", increment: increment.id, since: "2026-12-20T14:00:00.000Z", holder: "live" }];
  const stored = async (): Promise<{ body?: string; capabilities?: string[] }> => (await library.get(increment.id))?.fields as { body?: string; capabilities?: string[] };
  const edit = async (session: string, fields: Record<string, unknown>, list: PlanClaim[] = claims) =>
    editPlanRecord(library, list, session, { type: "increment", id: increment.id, fields }, { actor: session.startsWith("person:") ? session : `session:${session}`, ...(fields.capabilities === undefined ? {} : { read: { capabilities: (await stored()).capabilities } }) });

  const rewritten = await edit("other-lane", { body: "Something else entirely" });
  assert.ok(rewritten !== null && "refused" in rewritten, `another session's rewrite of the body is refused: ${JSON.stringify(rewritten)}`);
  assert.ok(rewritten.refused.includes("mail-lane") && rewritten.refused.includes(increment.id), rewritten.refused);
  assert.equal((await stored()).body, "Red then green", "the refused rewrite wrote nothing");

  const dropped = await edit("other-lane", { capabilities: [mail.id] });
  assert.ok(dropped !== null && "refused" in dropped, `another session's list dropping a capability is refused: ${JSON.stringify(dropped)}`);
  assert.ok(dropped.refused.includes("mail-lane") && dropped.refused.includes(increment.id), dropped.refused);
  assert.deepEqual((await stored()).capabilities, [form.id, mail.id], "the refused edit wrote nothing");

  const emptied = await edit("other-lane", { capabilities: [] });
  assert.ok(emptied !== null && "refused" in emptied, `another session's emptying of the list is refused: ${JSON.stringify(emptied)}`);
  assert.deepEqual((await stored()).capabilities, [form.id, mail.id]);

  const both = await edit("other-lane", { title: "Renamed", body: "Another body" });
  assert.ok(both !== null && "refused" in both, "a title edit carrying a body rewrite is refused whole");
  assert.equal(((await library.get(increment.id))?.fields as { title?: string }).title, "Welcome mail", "the title beside a refused body was not written");

  const added = await edit("other-lane", { capabilities: [mail.id, form.id, page.id] });
  assert.ok(added !== null && "edited" in added, `a list that keeps every capability and adds one goes through: ${JSON.stringify(added)}`);
  assert.deepEqual((await stored()).capabilities, [mail.id, form.id, page.id]);

  const appended = await edit("other-lane", { appendBody: "Then a second pass" });
  assert.ok(appended !== null && "edited" in appended, `an appended body goes through: ${JSON.stringify(appended)}`);
  assert.equal((await stored()).body?.startsWith("Red then green"), true);
  assert.ok((await stored()).body?.includes("Then a second pass"));

  const own = await edit("mail-lane", { body: "The holder's rewrite", capabilities: [mail.id] });
  assert.ok(own !== null && "edited" in own, `the holder's own rewrite and drop go through: ${JSON.stringify(own)}`);
  assert.equal((await stored()).body, "The holder's rewrite");
  assert.deepEqual((await stored()).capabilities, [mail.id]);

  const person = await edit("person:owner", { body: "The owner's rewrite", capabilities: [] });
  assert.ok(person !== null && "edited" in person, "a person's edit goes through");
  assert.equal((await stored()).body, "The owner's rewrite");

  const idle = await edit("other-lane", { body: "After the holder went idle" }, [{ ...claims[0]!, holder: "idle" }]);
  assert.ok(idle !== null && "edited" in idle, "an idle session's claim does not hold the increment");
});

test("10.82 · refuseHeldIncrementEdit names the live holder of the increment, and says nothing for the holder, a person, a title-only edit, an added capability or no holder", () => {
  const claims: PlanClaim[] = [
    { session: "mail-lane", increment: "increment_a", since: "2026-12-20T14:00:00.000Z", holder: "live" },
    { session: "form-lane", capability: "capability_x", since: "2026-12-20T14:00:00.000Z", holder: "live" },
  ];
  const had = ["capability_x", "capability_y"];
  const said = planHold.refuseHeldIncrementEdit(claims, "other-lane", "increment_a", { body: "new" }, had);
  assert.ok(said !== undefined && said.includes("mail-lane") && said.includes("increment_a"), `${said}`);
  assert.ok(planHold.refuseHeldIncrementEdit(claims, "other-lane", "increment_a", { capabilities: ["capability_x"] }, had)?.includes("mail-lane"));
  assert.equal(planHold.refuseHeldIncrementEdit(claims, "other-lane", "increment_a", { capabilities: ["capability_x", "capability_y", "capability_z"] }, had), undefined);
  assert.equal(planHold.refuseHeldIncrementEdit(claims, "other-lane", "increment_a", {}, had), undefined);
  assert.equal(planHold.refuseHeldIncrementEdit(claims, "mail-lane", "increment_a", { body: "new", capabilities: [] }, had), undefined);
  assert.equal(planHold.refuseHeldIncrementEdit(claims, "person:owner", "increment_a", { body: "new", capabilities: [] }, had), undefined);
  assert.equal(planHold.refuseHeldIncrementEdit(claims, "other-lane", "increment_b", { body: "new" }, had), undefined, "a claim on another increment holds nothing here");
});

test("10.84 · Given the claims, the library's planned-work write guards (shared capability, held unstart, kept none-needed reason, hold off the question's arc) return the refusal the arc commands and edit_plan print, word for word, or nothing when the write may go through", async () => {
  const listed: Record<string, readonly string[]> = { increment_mail: ["capability_form", "capability_mail"], increment_page: ["capability_page"] };
  const library = { get: async (id: string) => (listed[id] === undefined ? null : { id, type: "increment", fields: { capabilities: listed[id] } }) } as unknown as Parameters<typeof planHold.refuseSharedCapability>[0];
  const since = "2026-12-20T14:00:00.000Z";
  const claims: PlanClaim[] = [
    { session: "page-lane", increment: "increment_page", since, holder: "live", label: "builder", reason: "building the page" },
    { session: "mail-lane", increment: "increment_mail", since, holder: "live", label: "test writer", reason: "red mail tests" },
  ];

  assert.equal(
    await planHold.refuseSharedCapability(library, claims, "other-lane", "increment_new", ["capability_other", "capability_mail"]),
    "capability_mail is already on the capabilities list of increment_mail, which test writer session mail-lane holds (red mail tests): two sessions never plan changes to the same capability (ADR-1528 D3). Leave it off this list, or take other work.",
  );
  assert.equal(
    await planHold.refuseSharedCapability(library, claims, "other-lane", "increment_new", ["capability_page"]),
    "capability_page is already on the capabilities list of increment_page, which builder session page-lane holds (building the page): two sessions never plan changes to the same capability (ADR-1528 D3). Leave it off this list, or take other work.",
  );
  assert.equal(await planHold.refuseSharedCapability(library, claims, "other-lane", "increment_new", ["capability_other"]), undefined, "a capability on no one's list goes through");
  assert.equal(await planHold.refuseSharedCapability(library, claims, "other-lane", "increment_new", []), undefined, "no added capability goes through");
  assert.equal(await planHold.refuseSharedCapability(library, claims, "mail-lane", "increment_new", ["capability_mail"]), undefined, "the holder's own list is not another session's");
  assert.equal(await planHold.refuseSharedCapability(library, claims, "other-lane", "increment_mail", ["capability_mail"]), undefined, "the increment's own list is not shared with itself");
  assert.equal(await planHold.refuseSharedCapability(library, claims.map((claim) => ({ ...claim, holder: "idle" })), "other-lane", "increment_new", ["capability_mail"]), undefined, "an idle holder does not refuse");
  assert.equal(
    await planHold.refuseSharedCapability(library, [...claims, { session: "form-lane", capability: "capability_mail", since, holder: "live" }], "other-lane", "increment_new", ["capability_mail"]),
    undefined,
    "a capability another live session holds itself is not refused here",
  );

  assert.equal(
    planHold.refuseHeldUnstart(claims, "increment_mail"),
    "increment_mail is held by test writer session mail-lane (red mail tests): it is work in progress. Its holder releases it, which returns it to proposal.",
  );
  assert.equal(planHold.refuseHeldUnstart(claims, "increment_other"), undefined, "an increment nobody holds goes through");
  assert.equal(planHold.refuseHeldUnstart([{ session: "form-lane", capability: "capability_mail", since, holder: "live" }], "capability_mail"), undefined, "a capability claim is no hold on an increment");

  assert.equal(
    planHold.refuseNoneNeededOverwrite("increment_mail", "no code change", ["capability_mail"], false),
    `increment_mail holds a none-needed reason ("no code change"): give --none-needed none in the same edit to clear it before setting capabilities`,
  );
  assert.equal(planHold.refuseNoneNeededOverwrite("increment_mail", "no code change", ["capability_mail"], true), undefined, "clearing it in the same edit goes through");
  assert.equal(planHold.refuseNoneNeededOverwrite("increment_mail", undefined, ["capability_mail"], false), undefined, "no kept reason goes through");
  assert.equal(planHold.refuseNoneNeededOverwrite("increment_mail", "no code change", [], false), undefined, "emptying the list goes through");
  assert.equal(planHold.refuseNoneNeededOverwrite("increment_mail", "no code change", undefined, false), undefined, "an edit that leaves the list alone goes through");

  assert.equal(
    planHold.refuseHoldOffArc(["increment_mail", "increment_gone"], ["increment_mail", "increment_page"], "arc_launch"),
    "increment_gone is not an increment on arc_launch: hold it afterwards with `storytree arc increment edit increment_gone --held-on <question>`",
  );
  assert.equal(
    planHold.refuseHoldOffArc(["increment_gone", "increment_alsogone"], ["increment_mail"], undefined),
    "increment_gone is not an increment on the question's arc: hold it afterwards with `storytree arc increment edit increment_gone --held-on <question>`",
  );
  assert.equal(planHold.refuseHoldOffArc(["increment_mail", "increment_page"], ["increment_mail", "increment_page"], "arc_launch"), undefined, "holds all on the arc go through");
  assert.equal(planHold.refuseHoldOffArc([], [], "arc_launch"), undefined, "no hold goes through");
});
