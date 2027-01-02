import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { connect, DependencyLoopError, MissingReferenceError, SchemaError, useStoryKinds, type Library, type Storytree } from "@storytree/library";

import { at, type ErrorClass } from "../../testing/library-api.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { chit } from "../../testing/reading-kinds.js";

const name = uniqueProjectName();
const voiceNote = {
  kind: "voice.note",
  version: 1,
  fields: { type: "object", properties: { words: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["words"], additionalProperties: false },
  writers: ["storytree_voice"],
};
const connections: Storytree[] = [];
const libraries: Library[] = [];
let forgetKinds = (): void => {};

before(async () => {
  forgetKinds = useStoryKinds([chit]);
  while (libraries.length < 5) {
    const storytree = await connect({ url: testServerUrl() });
    connections.push(storytree);
    libraries.push(await storytree.openProject(name, { kinds: [voiceNote] }));
  }
});

after(async () => {
  forgetKinds();
  try {
    await Promise.all(connections.map((storytree) => storytree.close()));
  } finally {
    await dropTestDatabases([`storytree_${name}`]);
  }
});

type Lists = Readonly<Record<string, readonly unknown[]>>;

interface ListOptions {
  readonly read?: Readonly<Record<string, unknown>>;
  readonly add?: Lists;
  readonly remove?: Lists;
}

type Fields = Record<string, unknown>;

interface Arranged {
  readonly id: string;
  readonly held: string;
  readonly entries: readonly string[];
  readonly bad: readonly (readonly [entry: unknown, refusal: ErrorClass])[];
}

interface Editor {
  readonly editor: string;
  readonly field: string;
  arrange(library: Library): Promise<Arranged>;
  edit(library: Library, id: string, fields: Fields, options?: ListOptions): Promise<unknown>;
  list?(library: Library, id: string): Promise<string[]>;
  add?(library: Library, id: string, entry: string): Promise<unknown>;
  change?(library: Library, id: string, write: (stored: Record<string, string[]>) => Fields, options?: ListOptions): Promise<unknown>;
}

async function principle(library: Library, title: string, links?: string[]): Promise<string> {
  return (await library.writeKnowledge("principle", { title, description: `${title}, in one line.`, statement: "State it.", why: "Because.", howToApply: "Apply it.", ...(links === undefined ? {} : { links }) })).id;
}

async function principles(library: Library, count: number): Promise<string[]> {
  const ids: string[] = [];
  while (ids.length < count) ids.push(await principle(library, `Rule ${ids.length + 1}`));
  return ids;
}

async function arcNamed(library: Library, stories?: string[]) {
  return library.createArc({ title: "Launch", intent: "Ship it", endState: "It is shipped", ...(stories === undefined ? {} : { stories }) });
}

const MISSING_NOTE = "principle_000000000000";

const EDITORS: readonly Editor[] = [
  {
    editor: "editStory",
    field: "folders",
    async arrange(library) {
      const { id } = await library.addStory({ title: "Sign up", folders: ["apps/held"] });
      return { id, held: "apps/held", entries: ["apps/a", "apps/b", "apps/c", "apps/d", "apps/e"], bad: [["", SchemaError]] };
    },
    edit: (library, id, fields, options) => library.editStory(id, fields as never, options as never),
  },
  {
    editor: "editCapability",
    field: "dependsOn",
    async arrange(library) {
      const here = (await library.addStory({ title: "Sign up" })).id;
      const there = (await library.addStory({ title: "Mail" })).id;
      const capability = async (title: string, story: string, dependsOn?: string[]) => (await library.addCapability({ title, story, ...(dependsOn === undefined ? {} : { dependsOn }) })).id;
      const held = await capability("Held", here);
      const entries = [await capability("A", here), await capability("B", there), await capability("C", here), await capability("D", there), await capability("E", here)];
      const id = await capability("Holder", here, [held]);
      const dependent = await capability("Dependent", here, [id]);
      return { id, held, entries, bad: [["capability_000000000000", MissingReferenceError], [dependent, DependencyLoopError], [id, DependencyLoopError]] };
    },
    edit: (library, id, fields, options) => library.editCapability(id, fields as never, options as never),
    list: async (library, id) => (await library.dependsOn(id)) ?? assert.fail(`${id} is not a live capability`),
    add: (library, id, entry) => library.addEdge({ from: id, to: entry }),
  },
  {
    editor: "editContract",
    field: "provedBy",
    async arrange(library) {
      const story = await library.addStory({ title: "Sign up" });
      const capability = await library.addCapability({ title: "Email form", story: story.id });
      const { id } = await library.addContract({ title: "A bad email is refused", capability: capability.id, provedBy: ["held.test.ts"] });
      return { id, held: "held.test.ts", entries: ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts", "e.test.ts"], bad: [["", SchemaError]] };
    },
    edit: (library, id, fields, options) => library.editContract(id, fields as never, options as never),
  },
  {
    editor: "editArc",
    field: "stories",
    async arrange(library) {
      const stories: string[] = [];
      while (stories.length < 6) stories.push((await library.addStory({ title: `Story ${stories.length + 1}` })).id);
      const [held, ...entries] = stories;
      const { id } = await arcNamed(library, [held!]);
      return { id, held: held!, entries, bad: [["story_000000000000", MissingReferenceError]] };
    },
    edit: (library, id, fields, options) => library.editArc(id, fields as never, options as never),
    change: (library, id, write, options) => library.editArc(id, (stored) => write(stored as never) as never, options as never),
  },
  {
    editor: "editIncrement",
    field: "links",
    async arrange(library) {
      const [held, ...entries] = await principles(library, 6);
      const arc = await arcNamed(library);
      const { id } = await library.addIncrement({ arc: arc.id, title: "Email form", objective: "Build it", body: "The breakdown.", noneNeeded: "a test", links: [held!] });
      return { id, held: held!, entries, bad: [[MISSING_NOTE, MissingReferenceError]] };
    },
    edit: (library, id, fields, options) => library.editIncrement(id, fields as never, options as never),
    change: (library, id, write, options) => library.editIncrement(id, (stored) => write(stored as never) as never, options as never),
  },
  {
    editor: "editQuestion",
    field: "links",
    async arrange(library) {
      const [held, ...entries] = await principles(library, 6);
      const arc = await arcNamed(library);
      const { id } = await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Sign-up", statement: "Pick one.", context: "None yet.", options: "1. A\n2. B", links: [held!] });
      return { id, held: held!, entries, bad: [[MISSING_NOTE, MissingReferenceError]] };
    },
    edit: (library, id, fields, options) => library.editQuestion(id, fields as never, options as never),
    change: (library, id, write, options) => library.editQuestion(id, (stored) => write(stored as never) as never, options as never),
  },
  {
    editor: "editNote",
    field: "links",
    async arrange(library) {
      const [held, ...entries] = await principles(library, 6);
      const id = await principle(library, "Holder", [held!]);
      return { id, held: held!, entries, bad: [[MISSING_NOTE, MissingReferenceError]] };
    },
    edit: (library, id, fields, options) => library.editNote(id, fields as never, options as never),
  },
  {
    editor: "editStoryRecord",
    field: "parts",
    async arrange(library) {
      const { id } = await library.createStoryRecord("chit" as never, { title: "Gutters", line: "Clear them.", stage: "waiting", parts: ["held"] } as never);
      return { id, held: "held", entries: ["a", "b", "c", "d", "e"], bad: [[7, SchemaError]] };
    },
    edit: (library, id, fields, options) => library.editStoryRecord(id, fields, options as never),
  },
  {
    editor: "editPluginRecord",
    field: "tags",
    async arrange(library) {
      const { id } = await library.createPluginRecord("voice.note", { words: "park the globe idea", tags: ["held"] });
      return { id, held: "held", entries: ["a", "b", "c", "d", "e"], bad: [[7, SchemaError]] };
    },
    edit: (library, id, fields, options) => library.editPluginRecord(id, fields, options as never),
  },
];

async function listOf(editor: Editor, library: Library, id: string): Promise<string[]> {
  if (editor.list !== undefined) return editor.list(library, id);
  const record = await library.get(id);
  assert.ok(record, `${id} is live`);
  return ((record.fields as unknown as Record<string, string[] | undefined>)[editor.field]) ?? [];
}

const historyLength = async (library: Library, id: string): Promise<number> => (await library.history({ id })).length;

async function refusedNaming(write: Promise<unknown>, id: string, fields: string | readonly string[], why: string): Promise<void> {
  await assert.rejects(write, (error: unknown) => {
    assert.ok(error instanceof Error, why);
    assert.ok(error.message.includes(id) && [fields].flat().some((field) => error.message.includes(field)), `${why}: the refusal names ${id} and ${String(fields)}: ${error.message}`);
    return true;
  }, `${why}: refused`);
}

for (const editor of EDITORS) {
  const { field } = editor;

  test(`7.101 · ${editor.editor}: entries added to ${field} at once from separate library instances are all kept, as are removals; a field set whole and also added to or removed from is refused; an added entry is checked as one set whole is`, async () => {
    const [main, ...others] = libraries;
    const { id, held, entries, bad } = await editor.arrange(main!);
    const [a, b, c, d, e] = [0, 1, 2, 3, 4].map((index) => at(entries, index));
    const change = (library: Library, options: ListOptions) => editor.edit(library, id, {}, options);
    const holds = async (expected: readonly (string | undefined)[], why: string) => assert.deepEqual([...(await listOf(editor, main!, id))].sort(), [...expected].sort(), why);

    await Promise.all([a, b, c, d].map((entry, n) => change(at(others, n), { add: { [field]: [entry] } })));
    await holds([held, a, b, c, d], "every addition made at once is kept");

    await Promise.all([
      change(at(others, 0), { remove: { [field]: [held] } }),
      change(at(others, 1), { remove: { [field]: [a] } }),
      change(at(others, 2), { add: { [field]: [e] } }),
      change(at(others, 3), { add: { [field]: [b] } }),
    ]);
    await holds([b, c, d, e], "removals and additions made at once are all applied, and an entry already held is held once");

    const now = await listOf(editor, main!, id);
    const history = await historyLength(main!, id);
    for (const [how, options] of [["added to", { add: { [field]: [a] } }], ["removed from", { remove: { [field]: [b] } }]] as const) {
      await assert.rejects(editor.edit(main!, id, { [field]: now }, { read: { [field]: now }, ...options }), new RegExp(field), `set whole and ${how} in one edit`);
    }
    for (const [entry, refusal] of bad) {
      await assert.rejects(change(main!, { add: { [field]: [entry] } }), refusal, `adding ${JSON.stringify(entry)}`);
    }
    assert.deepEqual(await listOf(editor, main!, id), now, "nothing was written");
    assert.equal(await historyLength(main!, id), history, "no history entry was written");
  });

  test(`7.102 · ${editor.editor}: ${field} set whole is refused, naming the record and field and writing nothing, when what was read is unsaid or stale; named as it is now, or inside one write that read the record${editor.change === undefined ? "" : ", or with the function form"}, it is replaced`, async () => {
    const [main, other] = libraries as [Library, Library];
    const { id, held, entries } = await editor.arrange(main);
    const [a, b, c, d] = [0, 1, 2, 3].map((index) => at(entries, index));
    const whole = (list: readonly (string | undefined)[] | undefined): Fields => ({ [field]: list });
    const holds = async (expected: readonly (string | undefined)[], why: string) => assert.deepEqual([...(await listOf(editor, main, id))].sort(), [...expected].sort(), why);
    const history = await historyLength(main, id);

    await refusedNaming(editor.edit(main, id, whole([held, a])), id, field, "a list set whole with nothing said");
    await refusedNaming(editor.edit(main, id, whole(undefined)), id, field, "a list removed whole with nothing said");
    await refusedNaming(main.inOneWrite(() => editor.edit(main, id, whole([a]))), id, field, "inside a write whose caller did not read the record");
    await holds([held], "nothing was written");
    assert.equal(await historyLength(main, id), history, "no history entry was written");

    const read = await listOf(editor, main, id);
    if (editor.add !== undefined) await editor.add(other, id, a!);
    else {
      await other.inOneWrite(async () => {
        await other.get(id);
        await editor.edit(other, id, whole([held, a]));
      });
    }
    const after = await listOf(editor, main, id);
    await holds([held, a], "the other instance's entry is stored");
    await refusedNaming(editor.edit(main, id, whole([held, b]), { read: { [field]: read } }), id, field, "the list read has changed since");
    await refusedNaming(
      main.inOneWrite(async () => {
        await main.get(id);
        await editor.edit(main, id, whole([held, b]), { read: { [field]: read } });
      }),
      id, field, "a stale list named inside a write that read the record",
    );
    await holds([held, a], "nothing was written over the other instance's entry");

    await editor.edit(main, id, whole([a, b]), { read: { [field]: after } });
    await holds([a, b], "the list named as it is now is replaced");
    await main.inOneWrite(async () => {
      await main.get(id);
      await editor.edit(main, id, whole([c]));
    });
    await holds([c], "inside one write that read the record, it need not be said");
    if (editor.change !== undefined) {
      await editor.change(main, id, (stored) => whole([...stored[field]!, d]));
      await holds([c, d], "with the function form it need not be said");
    }
  });
}

for (const editor of EDITORS) {
  const { field, change } = editor;
  if (change === undefined) continue;

  test(`7.101 · ${editor.editor}: the function form given add or remove is refused, naming that the function's own answer is where its list changes go, with nothing written`, async () => {
    const main = libraries[0]!;
    const { id, held, entries } = await editor.arrange(main);
    const added = { add: { [field]: [at(entries, 0)] } };
    const removed = { remove: { [field]: [held] } };
    const before = await main.get(id);
    const history = await historyLength(main, id);

    for (const [how, options] of [["add", added], ["remove", removed], ["both", { ...added, ...removed }]] as const) {
      await assert.rejects(change(main, id, () => ({ title: "Renamed" }), options), (error: unknown) => {
        assert.ok(error instanceof Error, how);
        assert.match(error.message, /function/i, `${how}: the refusal names the function form`);
        assert.match(error.message, /answer|return/i, `${how}: and says the function's own answer is where list changes go`);
        return true;
      }, `the function form given ${how}`);
    }

    assert.deepEqual(await main.get(id), before, "nothing was written");
    assert.equal(await historyLength(main, id), history, "no history entry was written");
  });
}

test("7.101 · adding to a settled question's links gains the link, and removing one it has is refused, as a whole list dropping it is", async () => {
  const main = libraries[0]!;
  const [held, added] = await principles(main, 2);
  const arc = await arcNamed(main);
  const { id } = await main.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Sign-up", statement: "Pick one.", context: "None yet.", options: "1. A\n2. B", links: [held!] });
  await main.settleQuestion(id, { answer: "A" });

  await main.editQuestion(id, {}, { add: { links: [added!] } } as never);
  assert.deepEqual(((await main.get(id))!.fields as { links?: string[] }).links, [held, added]);
  await assert.rejects(main.editQuestion(id, {}, { remove: { links: [held!] } } as never), /is settled/);
  assert.deepEqual(((await main.get(id))!.fields as { links?: string[] }).links, [held, added]);
});

test("7.102 · editCapability compares a dependsOn as all its links: a read naming only the links to other stories is stale, and the whole of library.dependsOn is accepted", async () => {
  const main = libraries[0]!;
  const here = (await main.addStory({ title: "Sign up" })).id;
  const there = (await main.addStory({ title: "Mail" })).id;
  const capability = async (title: string, story: string, dependsOn?: string[]) => (await main.addCapability({ title, story, ...(dependsOn === undefined ? {} : { dependsOn }) })).id;
  const [same, cross] = [await capability("Beside", here), await capability("Ahead", there)];
  const id = await capability("Holder", here, [same, cross]);
  const stored = ((await main.get(id))!.fields as { dependsOn?: string[] }).dependsOn;
  assert.deepEqual(stored, [cross], "control: the record holds the other story's link only");

  await refusedNaming(main.editCapability(id, { dependsOn: [cross] }, { read: { dependsOn: stored } } as never), id, "dependsOn", "a read that leaves out the link inside the story");
  assert.deepEqual([...(await main.dependsOn(id))!].sort(), [same, cross].sort(), "nothing was written");
  await main.editCapability(id, { dependsOn: [cross] }, { read: { dependsOn: await main.dependsOn(id) } } as never);
  assert.deepEqual(await main.dependsOn(id), [cross]);
});

test("7.103 · refile over a live note holding lists is refused, leaving the note as it was, when it does not name every list read or one has changed since; naming them as they are, it replaces the note", async () => {
  const [main, other] = libraries as [Library, Library];
  const [enforced, linked, added] = await principles(main, 3);
  const { id } = await main.writeKnowledge("check", { title: "Silent skip", description: "Tests that skip quietly.", question: "Does any test skip silently?", enforces: [enforced!], links: [linked!] });
  const replacement = { title: "Skips are seen", description: "A skip says so.", statement: "A skip says its kind.", why: "A silent skip hides.", howToApply: "Name the kind.", links: [linked!] };
  const refile = (options?: ListOptions) => main.refile(id, "principle", replacement, options as never);
  const before = await main.get(id);
  const history = await historyLength(main, id);

  await refusedNaming(refile(), id, ["links", "enforces"], "nothing said");
  await refusedNaming(refile({ read: { links: [linked!] } }), id, "enforces", "one of its two lists unsaid");
  await refusedNaming(main.inOneWrite(() => refile()), id, ["links", "enforces"], "inside a write whose caller did not read the note");
  assert.deepEqual(await main.get(id), before, "the note is as it was");
  assert.equal(await historyLength(main, id), history, "no history entry was written");

  await other.inOneWrite(async () => {
    await other.get(id);
    await other.editNote(id, { links: [linked!, added!] });
  });
  const changed = await main.get(id);
  await refusedNaming(refile({ read: { links: [linked!], enforces: [enforced!] } }), id, "links", "a list changed since it was read");
  assert.deepEqual(await main.get(id), changed, "the note keeps the link added since");

  const refiled = await refile({ read: { links: [linked!, added!], enforces: [enforced!] } });
  assert.equal(refiled?.type, "principle");
  assert.deepEqual((await main.get(id))?.fields, replacement);
});

test("2.37 · createArc given a live arc's id, whose stories it would wipe, is refused naming the arc and its stories, and the arc is unchanged", async () => {
  const main = libraries[0]!;
  const story = (await main.addStory({ title: "Sign up" })).id;
  const { id } = await arcNamed(main, [story]);
  const before = await main.get(id);
  const history = await historyLength(main, id);

  await refusedNaming(main.createArc({ title: "Replaced", intent: "Another intent", endState: "Another end" }, { id }), id, "stories", "a whole save over a live arc with nothing said");

  assert.deepEqual(await main.get(id), before, "the arc is unchanged");
  assert.equal(await historyLength(main, id), history, "no history entry was written");
});
