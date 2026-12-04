// Capability 17 · Friction
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { SchemaError, type Library, type StoryPart, type StoryRecordKind } from "@storytree/library";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "@storytree/library/commands";
import { link } from "@storytree/library/librarian";
import { withTestClient } from "@storytree/library/testing/pg";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "@storytree/library/verbs";

import { frictionParts } from "./closing.js";
import * as frictionDoor from "./index.js";
import { withLibrary } from "./testing/pg.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

const head = { title: "The seed refused", description: "One line" };
const friction = { ...head, statement: "It refused", evidence: "The app holds pgdata (pid 37588)", impact: "The seed waits" };
const resteer = { ...head, doing: "Adding a checker", redirect: "No checker", evidence: "\"we dont need that\"", disposition: "taste", dispositionBy: "owner" };

const kindsOf = (parts: readonly StoryPart[]): StoryRecordKind[] => parts.filter((part): part is StoryRecordKind => "kind" in part);
const kindNamed = (name: string): StoryRecordKind => kindsOf(frictionParts).find(({ kind }) => kind === name)!;

const write = (library: Library, kind: "friction" | "resteer", fields: Record<string, unknown>) => library.writeKnowledge(kind, fields as never);
const fieldsOf = async (library: Library, id: string): Promise<Record<string, unknown>> => ((await library.get(id))?.fields ?? {}) as Record<string, unknown>;

test("17.33 · friction with no evidence is refused, and so is a re-steer marked a defect with no failure mode", async () => {
  await withLibrary(async (library) => {
    const before = await library.history();

    for (const evidence of [undefined, ""]) {
      await assert.rejects(
        write(library, "friction", { ...friction, evidence }),
        (error: unknown) => error instanceof SchemaError && error.fields.includes("evidence"),
        `friction with evidence ${JSON.stringify(evidence)} is refused`,
      );
    }
    await assert.rejects(
      write(library, "friction", { ...friction, reinforcedBy: [{ branch: "b", date: "2026-09-27" }] }),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("reinforcedBy"),
    );
    await assert.rejects(
      write(library, "resteer", { ...resteer, disposition: "defect" }),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("mode") && error.message.includes("defect"),
      "a defect with no failure mode is refused, saying why",
    );
    assert.deepEqual(await library.history(), before, "nothing was written");

    await write(library, "resteer", resteer);
    const defect = await write(library, "resteer", { ...resteer, disposition: "defect", mode: "tool-defect" });
    assert.equal((defect.fields as Record<string, unknown>)["mode"], "tool-defect");
  });
});

test("17.34 · a friction report is filed open, refuses an edit naming its state, and routing moves it: nothing dismisses it, a route routes it, a delivery stamp resolves it", async () => {
  await withLibrary(async (library) => {
    const before = await library.history();
    await assert.rejects(
      write(library, "friction", { ...friction, state: "resolved" }),
      (error: unknown) => error instanceof RangeError && /state/.test(error.message),
      "filing names no state: the library writes it",
    );
    assert.deepEqual(await library.history(), before, "a filing naming its state writes nothing");

    const filed = await write(library, "friction", friction);
    assert.equal((filed.fields as Record<string, unknown>)["state"], "open", "filed open");
    const unjudged = await library.history();
    for (const state of ["resolved", "open"]) {
      await assert.rejects(
        library.editNote(filed.id, { state } as never),
        (error: unknown) => error instanceof RangeError && /state/.test(error.message),
        `an edit naming state ${state} is refused`,
      );
    }
    assert.deepEqual(await library.history(), unjudged, "an edit naming the state writes nothing");

    const stateOf = async (id: string): Promise<unknown> => (await fieldsOf(library, id))["state"];
    const routed = await write(library, "friction", friction);
    await library.editNote(routed.id, { route: "tool", routeReason: "A verb is missing" } as never);
    assert.equal(await stateOf(routed.id), "routed", "a route with its remedy still owed reads routed");
    await library.editNote(routed.id, { routeReason: "A verb is still missing" } as never);
    assert.equal(await stateOf(routed.id), "routed", "an edit that is not a judgement leaves it");
    await library.editNote(routed.id, { dischargedBy: "#12" } as never);
    assert.equal(await stateOf(routed.id), "resolved", "a stamp added later resolves it");

    const dismissed = await write(library, "friction", friction);
    await library.editNote(dismissed.id, { route: "nothing", routeReason: "A one-off" } as never);
    assert.equal(await stateOf(dismissed.id), "dismissed", "routed to nothing it is dismissed");

    const delivered = await write(library, "friction", friction);
    await library.editNote(delivered.id, { route: "process", routeReason: "Already fixed", dischargedBy: "#9" } as never);
    assert.equal(await stateOf(delivered.id), "resolved", "a route carrying its stamp resolves it at once");
  });
});

test("17.35 · a recurrence on a resolved or dismissed friction report reopens it, clearing its judgement from its fields and keeping it in history; on an open or routed one it leaves the state", async () => {
  await withLibrary(async (library) => {
    const recurrence = (n: number) => Array.from({ length: n }, (_, i) => ({ branch: `b${i}`, date: "2026-10-12", evidence: `\`pnpm test\` failed again (${i})` }));

    for (const judgement of [
      { route: "tool" as const, routeReason: "Built the verb", dischargedBy: "#7" },
      { route: "nothing" as const, routeReason: "A one-off" },
    ]) {
      const report = await write(library, "friction", friction);
      await library.editNote(report.id, judgement as never);
      await library.editNote(report.id, { reinforcedBy: recurrence(1) } as never);
      const reopened = await fieldsOf(library, report.id);
      assert.equal(reopened["state"], "open", `a recurrence after ${judgement.route} reopens it`);
      for (const field of ["route", "routeReason", "dischargedBy"]) assert.equal(reopened[field], undefined, `${field} leaves its fields`);
      assert.deepEqual(reopened["reinforcedBy"], recurrence(1), "the recurrence is kept");
      const judged = (await library.history({ id: report.id })).map(({ record }) => record.fields).find((fields) => fields["route"] === judgement.route);
      assert.equal(judged?.["routeReason"], judgement.routeReason, "the earlier judgement stays in its history");
    }

    const open = await write(library, "friction", friction);
    await library.editNote(open.id, { reinforcedBy: recurrence(1) } as never);
    assert.equal((await fieldsOf(library, open.id))["state"], "open");
    const routed = await write(library, "friction", friction);
    await library.editNote(routed.id, { route: "adr", routeReason: "Needs a decision" } as never);
    await library.editNote(routed.id, { reinforcedBy: recurrence(2) } as never);
    const still = await fieldsOf(library, routed.id);
    assert.deepEqual([still["state"], still["route"]], ["routed", "adr"], "a recurrence on a routed report leaves its judgement standing");
  });
});

test("17.36 · a friction report written before reports carried a state reads one worked out from its route and stamp, and its next write stores it so", async () => {
  await withLibrary(async (library) => {
    const body = { ...head, statement: "It refused", evidence: "`pnpm seed` exit code 1", impact: "The seed waits" };
    const stored = [
      ["friction_000000000001", {}, "open"],
      ["friction_000000000002", { route: "nothing", routeReason: "A one-off" }, "dismissed"],
      ["friction_000000000003", { route: "tool", routeReason: "Built it", dischargedBy: "#4" }, "resolved"],
      ["friction_000000000004", { route: "principle", routeReason: "Needs a rule" }, "routed"],
    ] as const;
    const database = `storytree_${library.name}`;
    await withTestClient(async (client) => {
      for (const [id, judgement] of stored) {
        await client.query("INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ($1, 'friction', 1, $2, now(), now())", [id, JSON.stringify({ ...body, ...judgement })]);
      }
    }, database);
    for (const [id, judgement, state] of stored) {
      const read = await library.get(id);
      assert.equal(read?.version, 2);
      assert.deepEqual(read?.fields, { ...body, ...judgement, state }, `${id} reads ${state}`);
    }
    const owed = "friction_000000000004";
    const storedOf = (id: string) => withTestClient(async (client) => (await client.query<{ version: number; fields: Record<string, unknown> }>("SELECT version, fields FROM record WHERE id = $1", [id])).rows[0], database);
    assert.equal((await storedOf(owed))?.version, 1, "reading stores nothing");
    await library.editNote(owed, { impact: "The seed still waits" } as never);
    const rewritten = await storedOf(owed);
    assert.deepEqual([rewritten?.version, rewritten?.fields["state"]], [2, "routed"], "an edit stores it upgraded, in place");
  });
});

test("17.30 · Session management hands friction and resteer to the library as story kinds, each declaring its capture command and tool, that it keeps history and that it rests on nothing; friction also declares its state, which states settle it and the field that names what resolved it", () => {
  const [friction, resteer] = [kindNamed("friction"), kindNamed("resteer")];
  assert.deepEqual(kindsOf(frictionParts).map(({ kind }) => kind).sort(), ["friction", "resteer"], "it hands these two kinds and no other");
  assert.deepEqual([friction.version, resteer.version], [2, 1]);
  assert.deepEqual([friction.note?.name, resteer.note?.name], ["Friction", "Re-steer"]);

  assert.deepEqual(friction.note?.captured, { command: "storytree friction new", tool: "record_friction" });
  assert.deepEqual(resteer.note?.captured, { command: "storytree resteer new", tool: "record_resteer" });
  assert.deepEqual([friction.note?.history, resteer.note?.history], [true, true]);
  assert.deepEqual([friction.note?.unlinked, resteer.note?.unlinked], ["friction", "a re-steer"]);

  assert.deepEqual(friction.note?.state, { field: "state", settled: ["resolved", "dismissed"] });
  assert.deepEqual(friction.note?.linkedBy, ["dischargedBy"]);
  assert.equal(resteer.note?.state, undefined, "a re-steer carries no state");
  assert.equal(resteer.note?.linkedBy, undefined, "and nothing names a record by a field");
  const filed = { ...head, statement: "It refused", evidence: "`pnpm seed` exit code 1", impact: "The seed waits" };
  assert.deepEqual(friction.note?.filed?.(filed), { ...filed, state: "open" }, "friction files open");
  assert.throws(() => friction.note?.filed?.({ ...filed, state: "resolved" }), RangeError, "and names no state");
  assert.deepEqual(friction.note?.edited?.({ ...filed, state: "open" }, { route: "tool", routeReason: "A verb is missing" }), { route: "tool", routeReason: "A verb is missing", state: "routed" }, "a route moves it");
  assert.throws(() => friction.note?.edited?.({ ...filed, state: "open" }, { state: "resolved" }), RangeError, "an edit naming the state is refused");
  assert.equal(resteer.note?.filed, undefined);
  assert.equal(resteer.note?.edited, undefined);
});

test("17.31 · With Session management's kinds handed, the library keeps friction and resteer as it did: library new and write_note refuse them naming the capture command and tool, a friction's line in search carries its state, library list leaves resolved and dismissed friction out unless --all, library find and search leave both out unless --history, linkingIn names a friction by what resolved it, and link refuses either, naming that it rests on nothing", async () => {
  await withLibrary(async (library) => {
    const context: LibraryVerbContext = { library, project: library.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
    const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
    const run = async (name: string, inputs: object): Promise<string> => (await verbOf(name).act(inputs as never, context, WORDS)).text;
    const refusal = (attempt: Promise<unknown>): Promise<string> => attempt.then(() => "written", (error: Error) => error.message);

    const decision = await library.recordDecision({ status: "accepted", title: "Seed with the app closed", text: "Quit the app before seeding." });
    const open = await write(library, "friction", { ...friction, title: "Seed refused open" });
    const resolved = await write(library, "friction", { ...friction, title: "Seed refused resolved" });
    await library.editNote(resolved.id, { route: "adr", routeReason: "Decided it", dischargedBy: decision.id } as never);
    const dismissed = await write(library, "friction", { ...friction, title: "Seed refused dismissed" });
    await library.editNote(dismissed.id, { route: "nothing", routeReason: "A one-off" } as never);
    const steer = await write(library, "resteer", { ...resteer, title: "Seed refused redirect" });

    assert.ok((await refusal(verbOf("new").act({ "<kind>": "friction", "<fields>": {} } as never, context, WORDS))).includes("`storytree friction new`"));
    assert.ok((await refusal(verbOf("new").act({ "<kind>": "resteer", "<fields>": {} } as never, context, WORDS))).includes("`storytree resteer new`"));

    const current = await run("search", { words: ["seed", "refused"], limit: "20", history: false, kind: [] });
    for (const { id } of [open, resolved, dismissed, steer]) assert.ok(!current.includes(id), `${id} is history, left out of current state:\n${current}`);
    const named = await run("search", { words: ["seed", "refused"], limit: "20", history: false, kind: ["friction", "resteer"] });
    for (const [{ id }, kind] of [[open, "friction: open"], [resolved, "friction: resolved"], [dismissed, "friction: dismissed"], [steer, "resteer"]] as const) {
      assert.match(named, new RegExp(`${id}  \\[${kind}\\]`), `a named history kind is ranked, with its state:\n${named}`);
    }
    const found = await run("find", { words: ["seed", "refused"], history: false });
    for (const { id } of [open, resolved, dismissed, steer]) assert.ok(!found.includes(id), `find leaves ${id} out:\n${found}`);
    const foundAll = await run("find", { words: ["seed", "refused"], history: true });
    for (const { id } of [open, resolved, dismissed, steer]) assert.ok(foundAll.includes(id), `find --history brings ${id} back:\n${foundAll}`);

    const listed = await run("list", { kind: "friction", where: [], all: false });
    assert.ok(listed.includes(open.id) && !listed.includes(resolved.id) && !listed.includes(dismissed.id), listed);
    assert.ok(listed.endsWith("2 settled (resolved or dismissed) left out; --all lists them."), listed);
    const listedAll = await run("list", { kind: "friction", where: [], all: true });
    for (const { id } of [open, resolved, dismissed]) assert.ok(listedAll.includes(id), listedAll);
    assert.ok((await run("list", { kind: "friction", where: ["state=resolved"], all: false })).includes(resolved.id), "a filter on the state is answered as asked");
    assert.ok((await run("list", { kind: "resteer", where: [], all: false })).includes(steer.id), "a re-steer lists with no state to hide");

    assert.deepEqual((await library.linkingIn(decision.id)).map(({ id }) => id), [resolved.id], "the friction it resolved is linked in");
    const before = await library.history();
    await assert.rejects(link(library, open.id, decision.id), (error: unknown) => error instanceof Error && error.message.startsWith("friction rests on nothing"));
    await assert.rejects(link(library, steer.id, decision.id), (error: unknown) => error instanceof Error && error.message.startsWith("a re-steer rests on nothing"));
    assert.deepEqual(await library.history(), before, "nothing was written");
    await assert.rejects(library.refile(open.id, "friction", friction as never), RangeError);
    await assert.rejects(verbOf("refile").act({ "<id>": open.id, "<kind>": "resteer", "<fields>": resteer } as never, context, WORDS), VerbRefusal);
  });
});

test("17.32 · frictionRecords(library) gives the live friction records, each whole, in the order the library lists them, and none of a re-steer", async () => {
  await withLibrary(async (library) => {
    assert.deepEqual(await frictionDoor.frictionRecords(library), []);
    const first = await write(library, "friction", { ...friction, title: "First report" });
    const second = await write(library, "friction", { ...friction, title: "Second report" });
    await write(library, "resteer", resteer);
    await library.editNote(second.id, { route: "tool", routeReason: "Build the verb" } as never);
    const records = await frictionDoor.frictionRecords(library);
    assert.deepEqual(records.map(({ id, type }) => [id, type]), (await library.list("friction" as never)).map(({ id, type }) => [id, type]));
    assert.deepEqual(new Set(records.map(({ id }) => id)), new Set([first.id, second.id]));
    assert.deepEqual(records.find(({ id }) => id === second.id)?.fields, await fieldsOf(library, second.id), "whole, as stored now");
    await library.retire(first.id, "a duplicate");
    assert.deepEqual((await frictionDoor.frictionRecords(library)).map(({ id }) => id), [second.id], "a retired report is not live");
  });
});
