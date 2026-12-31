import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { NOTE_TOOLS, type NoteToolContext } from "../../door/commands/index.js";
import { useStoryKinds, type Library, type StoryRecordKind } from "../../index.js";
import { rankedSearch } from "../../knowledge/notes/ranked.js";
import { LIBRARY_SCHEMA } from "../../project/index.js";
import { withLibrary } from "../../testing/pg.js";
import { binder, blank, bulletin, chit, errand, knock, stub } from "../../testing/reading-kinds.js";
import { mounted, VerbRefusal, type DoorWords } from "../../verbs/verb.js";
import { withStoryKinds, type StoryClosing } from "./story-kinds.js";

const WORDS: DoorWords = { door: "tool", say: (step) => step.tool ?? `storytree ${step.command}` };

const file = (library: Library, kind: string, fields: Record<string, unknown>) =>
  library.createStoryRecord(kind as never, fields as never) as Promise<{ id: string }>;

const today = async (library: Library, id: string): Promise<string> => (await library.get(id))!.updatedAt.slice(0, 10);

const rankedIds = async (library: Library, query: string, kinds: string[]): Promise<string[]> =>
  (await library.rankAll(query, { kinds: kinds as never, limit: 50 })).hits.map(({ note }) => note.id);

const searchNotes = async (library: Library, query: string, kinds: string[]): Promise<string> => {
  const tool = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "search_notes")!;
  const context: NoteToolContext = {
    library, project: library.name, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [], notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  };
  return (await tool.act({ query, limit: undefined, under: undefined, history: false, kinds, projects: undefined }, context, WORDS)).text;
};

const refusedByName = (kind: string) => (error: unknown) =>
  error instanceof VerbRefusal && error.message.startsWith(`${kind} is not a kind a search ranks`);

test("3.27 · a handed kind declaring its search field, state and settled closing is ranked closed after open, shown by that field, counted by state with an old value read as declared, and listed by title with a closed one only with history, marked as declared; a phrase-only kind is found by phrase and refused by ranked search, as is a kind declaring nothing", async (t) => {
  t.after(useStoryKinds([chit, stub, blank]));
  await withLibrary(async (library) => {
    const shelved = await file(library, "chit", { title: "Gutter audit", line: "Cleared by the north wall.", stage: "shelved", putAway: { how: "by hand", date: "2026-02-03" } });
    const dropped = await file(library, "chit", { title: "Gutter audit", line: "Given up.", stage: "dropped", putAway: { how: "as moot", date: "2026-03-04" } });
    const queued = await file(library, "chit", { title: "Sweep every gutter before the audit", line: "Start at the porch.", stage: "queued" });
    const waiting = await file(library, "chit", { title: "Second pass of the gutter audit", line: "After the rain.", stage: "waiting" });
    const phrased = await file(library, "stub", { title: "Gutter audit stub", line: "Torn off." });
    await file(library, "blank", { title: "Gutter audit blank" });
    const open = new Set([queued.id, waiting.id]);
    const closed = new Set([shelved.id, dropped.id]);

    await assert.rejects(rankedSearch(library, "gutter audit", { kinds: ["blank"] }), refusedByName("blank"));
    await assert.rejects(rankedSearch(library, "gutter audit", { kinds: ["stub"] }), refusedByName("stub"));
    assert.deepEqual((await rankedSearch(library, "gutter audit", { kinds: ["chit"] })).hits.length, 4, "a kind declaring ranked search is taken by name");

    const ranked = await rankedIds(library, "gutter audit", ["chit"]);
    assert.deepEqual(new Set(ranked.slice(0, 2)), open, "open records first, though the closed ones are titled as the query");
    assert.deepEqual(new Set(ranked.slice(2)), closed, "closed ones after them");
    const everything = (await library.rankAll("gutter audit", { limit: 50 })).hits.map(({ note }) => note.id);
    assert.deepEqual(new Set(everything), new Set([...open, ...closed]), "an unnarrowed ranked search finds the ranked kind and no phrase-only or undeclared one");

    const shown = await searchNotes(library, "porch gutter", ["chit"]);
    assert.match(shown, new RegExp(`"Sweep every gutter before the audit" \\(${queued.id}[^)]*\\): Start at the porch\\.`), shown);

    assert.deepEqual((await library.findPhrase("Gutter audit stub")).records.map((record) => record.id), [phrased.id], "the exact-phrase search finds a phrase-only kind unasked");
    assert.deepEqual((await library.findPhrase("Torn off.", { kinds: ["stub" as never] })).records.map((record) => record.id), [phrased.id], "and takes it by name");

    const counted = (await library.counts()).kinds.find(({ kind }) => kind === "chit");
    assert.deepEqual(counted, { kind: "chit", count: 4, statuses: [{ status: "queued", count: 2 }, { status: "dropped", count: 1 }, { status: "shelved", count: 1 }] });

    const chits = async (history: boolean) => (await library.findByTitle(["gutter"], { history })).filter((hit) => hit.type === "chit");
    assert.deepEqual(new Set((await chits(false)).map((hit) => hit.id)), open, "closed ones are left out unless history is asked for");
    const all = await chits(true);
    assert.deepEqual(new Set(all.slice(0, 2).map((hit) => hit.id)), open, "history lists open ones first");
    assert.deepEqual(
      Object.fromEntries(all.map((hit) => [hit.id, hit.mark])),
      {
        [queued.id]: `queued ${await today(library, queued.id)}`,
        [waiting.id]: `queued ${await today(library, waiting.id)}`,
        [shelved.id]: "put away by hand 2026-02-03",
        [dropped.id]: "put away as moot 2026-03-04",
      },
    );
  });
});

test("3.27 · a handed kind closed by its members is closed only with members all closed and no open record naming it, and one closed by replacement only once replaced; each is ranked after open ones and listed by title only with history, marked as declared, a parked one listed as parked until its day passes", async (t) => {
  t.after(useStoryKinds([chit, knock, binder, bulletin]));
  await withLibrary(async (library) => {
    const bind = (title: string, more: Record<string, unknown> = {}) => file(library, "binder", { title, line: "Papers.", ...more });
    const member = (holder: { id: string }, date?: string) =>
      file(library, "chit", { title: "A page", line: "Filed.", binder: holder.id, ...(date === undefined ? { stage: "queued" } : { stage: "shelved", putAway: { how: "flat", date } }) });
    const ask = (holder: { id: string }, stage: string) => file(library, "knock", { title: "A knock", binder: holder.id, stage });

    const done = await bind("Harbour");
    await member(done, "2026-02-03");
    await member(done, "2026-03-04");
    await ask(done, "answered");
    const parked = await bind("Harbour", { shelved: true });
    await member(parked, "2026-02-03");
    const woken = await bind("Harbour", { shelved: true, shelvedUntil: "2000-01-01" });
    await member(woken, "2026-04-05");
    const half = await bind("Harbour log of the half done");
    await member(half, "2026-02-03");
    await member(half);
    const asked = await bind("Harbour log of the asked");
    await member(asked, "2026-02-03");
    await ask(asked, "unanswered");
    const empty = await bind("Harbour log of the empty");

    const note = (title: string, replaces?: string[]) => file(library, "bulletin", { title, line: "Posted.", ...(replaces === undefined ? {} : { replaces }) });
    const stale = await note("Harbour");
    const newer = await note("Harbour log of the newer", [stale.id]);
    const answered = await note("Harbour");
    const answering = await file(library, "knock", { title: "A reply", binder: empty.id, stage: "answered", replaces: [answered.id] });

    const marks = new Map((await library.findByTitle(["harbour"], { history: true })).map((hit) => [hit.id, hit.mark]));
    assert.deepEqual(
      [done, woken, parked, half, asked, empty, stale, answered, newer].map(({ id }) => marks.get(id)),
      [
        "bound 2026-03-04",
        "bound 2026-04-05",
        `parked ${await today(library, parked.id)}`,
        `active ${await today(library, half.id)}`,
        `active ${await today(library, asked.id)}`,
        `active ${await today(library, empty.id)}`,
        `overtaken ${(await library.get(newer.id))!.createdAt.slice(0, 10)}`,
        `overtaken ${(await library.get(answering.id))!.createdAt.slice(0, 10)}`,
        await today(library, newer.id),
      ],
    );
    assert.deepEqual(
      new Set((await library.findByTitle(["harbour"])).map((hit) => hit.id)),
      new Set([parked.id, half.id, asked.id, empty.id, newer.id]),
      "closed and replaced ones are left out, a parked one is not",
    );

    const ranked = await rankedIds(library, "harbour", ["binder", "bulletin"]);
    assert.equal(ranked.length, 9, "every binder and bulletin is ranked");
    assert.deepEqual(new Set(ranked.slice(0, 4)), new Set([half.id, asked.id, empty.id, newer.id]), "open ones first");
    assert.deepEqual(new Set(ranked.slice(4)), new Set([done.id, woken.id, parked.id, stale.id, answered.id]), "closed ones after, parking making no difference here");
  });
});

test("3.27 · a handed note kind that declares it closes by its note state is ranked once each, closed after open, and listed by title only with history, marked as declared", async (t) => {
  t.after(useStoryKinds([errand]));
  await withLibrary(async (library) => {
    const run = await file(library, "errand", { title: "Buy lamp oil", description: "Oil.", detail: "Two tins.", state: "done", settledBy: "#4" });
    const open = await file(library, "errand", { title: "Buy more lamp oil later", description: "Oil.", detail: "One tin.", state: "open" });

    assert.deepEqual(await rankedIds(library, "buy lamp oil", ["errand"]), [open.id, run.id], "each once, the closed one after the open one though it is titled as the query");
    assert.deepEqual((await library.findByTitle(["lamp"])).map((hit) => hit.id), [open.id]);
    assert.deepEqual(
      (await library.findByTitle(["lamp"], { history: true })).map((hit) => [hit.id, hit.mark]),
      [[open.id, `open ${await today(library, open.id)}`], [run.id, "run #4"]],
    );
  });
});

test("3.27 · a handed kind closed by its members, declaring a parked flag with no day for it to pass, is listed by title as parked while the flag is set, whatever day a record holds, and as bound only with history once it is unset", async (t) => {
  const closes = binder.reading!.closes as Extract<StoryClosing, { by: "members" }>;
  const tray: StoryRecordKind = { ...binder, reading: { ...binder.reading, closes: { ...closes, parked: { flag: "shelved" } } } };
  t.after(useStoryKinds([chit, knock, tray]));
  await withLibrary(async (library) => {
    const bind = (title: string, more: Record<string, unknown> = {}) => file(library, "binder", { title, line: "Papers.", ...more });
    const filed = (holder: { id: string }) => file(library, "chit", { title: "A page", line: "Filed.", binder: holder.id, stage: "shelved", putAway: { how: "flat", date: "2026-02-03" } });
    const unparked = await bind("Orchard");
    await filed(unparked);
    const parked = await bind("Orchard kept back", { shelved: true });
    await filed(parked);
    const dated = await bind("Orchard kept back long ago", { shelved: true, shelvedUntil: "2000-01-01" });
    await filed(dated);
    const empty = await bind("Orchard kept back with nothing in it", { shelved: true });
    const bare = await bind("Orchard with nothing in it");

    const marks = Object.fromEntries((await library.findByTitle(["orchard"], { history: true })).map((hit) => [hit.id, hit.mark]));
    assert.deepEqual(marks, {
      [unparked.id]: "bound 2026-02-03",
      [parked.id]: `parked ${await today(library, parked.id)}`,
      [dated.id]: `parked ${await today(library, dated.id)}`,
      [empty.id]: `parked ${await today(library, empty.id)}`,
      [bare.id]: `active ${await today(library, bare.id)}`,
    });
    assert.deepEqual(new Set((await library.findByTitle(["orchard"])).map((hit) => hit.id)), new Set([parked.id, dated.id, empty.id, bare.id]), "only the unparked, closed one is left out");
  });
});

const ringed = (kind: string, members: string): StoryRecordKind => ({
  kind,
  version: 1,
  schema: z.object({ title: z.string(), line: z.string(), inside: z.string().optional() }).strict(),
  reading: {
    search: { ranked: true, field: "line" },
    closes: { by: "members", says: "emptied", members: { kind: members, field: "inside" }, open: { kind: "chit", field: "binder", value: "waiting" }, date: "putAway.date" },
  },
});

const wound = (library: Library, kind: string, title: string, inside?: string) => file(library, kind, { title, line: "Wound.", ...(inside === undefined ? {} : { inside }) });

const putInside = (library: Library, holder: { id: string }, inside: { id: string }) => library.editStoryRecord(holder.id, { inside: inside.id } as never);

test("3.27 · a handed kind whose closing goes through itself, naming its own kind as members or two kinds naming each other, still answers: records in a ring of members are ranked and listed by title as open", async (t) => {
  const shapes: { readonly kinds: StoryRecordKind[]; readonly names: string[]; ring(library: Library): Promise<{ id: string }[]> }[] = [
    {
      kinds: [ringed("coil", "coil")],
      names: ["coil"],
      ring: async (library) => {
        const first = await wound(library, "coil", "A long wound cable of copper");
        const second = await wound(library, "coil", "A long wound cable of tin", first.id);
        await putInside(library, first, second);
        const itself = await wound(library, "coil", "A long wound cable of lead");
        await putInside(library, itself, itself);
        return [first, second, itself];
      },
    },
    {
      kinds: [ringed("hoop", "band"), ringed("band", "hoop")],
      names: ["hoop", "band"],
      ring: async (library) => {
        const hoop = await wound(library, "hoop", "A long wound cable of iron");
        const band = await wound(library, "band", "A long wound cable of zinc", hoop.id);
        await putInside(library, hoop, band);
        return [hoop, band];
      },
    },
  ];
  for (const { kinds, names, ring } of shapes) {
    const undo = useStoryKinds([chit, ...kinds]);
    t.after(undo);
    await withLibrary(async (library) => {
      const shelved = await file(library, "chit", { title: "Wound cable", line: "Wound.", stage: "shelved", putAway: { how: "flat", date: "2026-02-03" } });
      const rings = (await ring(library)).map(({ id }) => id);

      const ranked = await rankedIds(library, "wound cable", ["chit", ...names]);
      assert.deepEqual(new Set(ranked.slice(0, rings.length)), new Set(rings), "every ringed record is ranked as open, ahead of the closed one titled as the query");
      assert.deepEqual(ranked.slice(rings.length), [shelved.id]);
      const listed = await library.findByTitle(["cable"]);
      assert.deepEqual(
        Object.fromEntries(listed.map((hit) => [hit.id, hit.mark])),
        Object.fromEntries(await Promise.all(rings.map(async (id) => [id, `active ${await today(library, id)}`]))),
        "the title find lists the ringed records unasked for history, as active, and leaves the closed one out",
      );
    });
    undo();
  }
});

test("3.27 · with as many handed kinds as the product ships, the title find still answers, not hangs, when one of them closes through itself", async (t) => {
  const plain = (kind: string): StoryRecordKind => ({ kind, version: 1, schema: z.object({ title: z.string() }).strict() });
  t.after(useStoryKinds([chit, ringed("coil", "coil"), ...["washer", "rivet", "bolt", "nut", "cotter", "peg"].map(plain)]));
  const options = process.env.PGOPTIONS;
  t.after(() => {
    if (options === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = options;
  });
  process.env.PGOPTIONS = "-c statement_timeout=10000";
  await withLibrary(async (library) => {
    const itself = await wound(library, "coil", "A long wound cable of lead");
    await putInside(library, itself, itself);
    assert.deepEqual((await library.findByTitle(["cable"])).map((hit) => [hit.id, hit.mark]), [[itself.id, `active ${await today(library, itself.id)}`]]);
  });
});

test("3.27 · a kind declaring both a note state and a reading state is refused by name", () => {
  const twice: StoryRecordKind = { ...errand, kind: "twice", reading: { state: { field: "state", settled: ["done"] } } };
  assert.throws(
    () => withStoryKinds(LIBRARY_SCHEMA, [twice]),
    (error: unknown) => error instanceof Error && error.message.includes('"twice"') && /state/.test(error.message),
  );
});
