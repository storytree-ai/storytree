import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "../../door/commands/index.js";
import { connect, useStoryKinds } from "../../index.js";
import { fileSlip, slip } from "../../testing/slip-kind.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";
import { ARTIFACT_KINDS, type HeldClaim, type NoteRead } from "../index.js";
import { narrowedSaid } from "./ranked.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function justifiedWorld(t: { after(fn: () => Promise<void>): void }) {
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
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const toolOf = (name: string): Verb<VerbInputs, NoteToolContext> => NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === name)!;
  const base = { library, project, session: "curator", folder: process.cwd(), writer: { actor: "session:curator" }, claims: async () => [] };
  const context: LibraryVerbContext = { ...base, testedNumbers: async () => ({ tested: [], untested: [] }) };
  const tools: NoteToolContext = { ...base, notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined };
  return { library, verbOf, toolOf, context, tools };
}

test("6.44 · write_note files a decision on no guessed part: a part in links is refused naming front_cover_of, and two held parts with none named is refused asking which", async (t) => {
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
  const write = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "write_note")!;
  const story = await library.addStory({ title: "Context service" });
  const packets = await library.addCapability({ story: story.id, title: "4 · Packet compilation" });
  const api = await library.addCapability({ story: story.id, title: "5 · HTTP API" });
  const claims: HeldClaim[] = [
    { session: "lane", capability: packets.id, since: "2026-11-11T15:00:00.000Z" },
    { session: "lane", capability: api.id, since: "2026-11-11T15:01:00.000Z" },
  ];
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => claims, notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  };
  const note = { kind: "decision", fields: {}, title: "No cache", text: "Compile each packet fresh.", term: undefined, meaning: undefined, front_cover_of: undefined };

  await assert.rejects(write.act({ ...note, links: [packets.id] }, context, WORDS), (error: Error) => error instanceof VerbRefusal && /"links" takes notes, not parts\. To file this decision on "4 · Packet compilation", pass front_cover_of: capability_/.test(error.message), "a part in links names the field that files a decision on it");
  await assert.rejects(write.act({ ...note, links: [] }, context, WORDS), (error: Error) => error instanceof VerbRefusal && /You hold 2 parts, "4 · Packet compilation" \(capability_\w+\) and "5 · HTTP API" \(capability_\w+\), and named none: give front_cover_of/.test(error.message), "two held parts are not guessed between");
  assert.deepEqual(await library.frontCovers(api.id), [], "nothing was filed on a guessed part");
  const filed = await write.act({ ...note, links: [], front_cover_of: packets.id }, context, WORDS);
  assert.deepEqual((await library.frontCovers(packets.id)).map(({ id }) => id), [(filed.data as { id: string }).id]);
});

async function shelvesWorld(t: { after(fn: () => Promise<void>): void }) {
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
  const write = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "write_note")!;
  const story = await library.addStory({ title: "Context service" });
  const packets = await library.addCapability({ story: story.id, title: "4 · Packet compilation" });
  const api = await library.addCapability({ story: story.id, title: "5 · HTTP API" });
  const held: { claims: HeldClaim[] } = { claims: [] };
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => held.claims, notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  };
  const note = (title: string) => ({ kind: "decision", fields: {}, title, text: "Decide it.", term: undefined, meaning: undefined, links: [], front_cover_of: undefined, whole_project: false });
  const stored = async (title: string) => (await library.list("decision")).filter((one) => one.fields.title === title);
  const holding = (...capabilities: string[]): void => {
    held.claims = capabilities.map((capability, index) => ({ session: "lane", capability, since: `2026-11-11T15:0${index}:00.000Z` }));
  };
  return { library, write, packets, api, context, note, stored, holding };
}

test("6.62 · write_note files a decision on each id of front_cover_of, one id stored as a one-id list and several in the order given, and says what each shelf holds", async (t) => {
  const { library, write, packets, api, context, note, stored } = await shelvesWorld(t);

  const one = await write.act({ ...note("On one shelf"), front_cover_of: packets.id } as never, context, WORDS);
  assert.deepEqual((await stored("On one shelf"))[0]?.fields.frontCoverOf, [packets.id], "one id is stored as a one-id list");
  const several = await write.act({ ...note("On two shelves"), front_cover_of: `${api.id},${packets.id}` } as never, context, WORDS);
  assert.deepEqual((await stored("On two shelves"))[0]?.fields.frontCoverOf, [api.id, packets.id], "several ids are stored in the order given");

  const idOf = (answer: { data?: unknown }) => (answer.data as { id: string }).id;
  assert.deepEqual((await library.frontCovers(api.id)).map(({ id }) => id), [idOf(several)]);
  assert.deepEqual((await library.frontCovers(packets.id)).map(({ id }) => id).sort(), [idOf(one), idOf(several)].sort());
  for (const title of ["4 · Packet compilation", "5 · HTTP API"]) assert.ok(several.text.includes(`"${title}"`), `the reply says what the shelf of ${title} holds:\n${several.text}`);
});

test("6.62 · write_note with whole_project files a decision on no shelf with the whole-project mark, whatever parts the session holds, and refuses it beside a front_cover_of", async (t) => {
  const { library, write, packets, api, context, note, stored, holding } = await shelvesWorld(t);

  await write.act({ ...note("About the whole project"), whole_project: true } as never, context, WORDS);
  const marked = (await stored("About the whole project"))[0];
  assert.equal(marked?.fields.wholeProject, true);
  assert.equal(marked?.fields.frontCoverOf, undefined, "on no shelf");

  holding(packets.id);
  await write.act({ ...note("Whole, holding one"), whole_project: true } as never, context, WORDS);
  holding(packets.id, api.id);
  await write.act({ ...note("Whole, holding two"), whole_project: true } as never, context, WORDS);
  for (const title of ["Whole, holding one", "Whole, holding two"]) {
    const [written] = await stored(title);
    assert.equal(written?.fields.wholeProject, true, `${title}: the mark is stored`);
    assert.equal(written?.fields.frontCoverOf, undefined, `${title}: not on the held part's shelf`);
  }

  const { cursor } = await library.changesSince(0);
  await assert.rejects(write.act({ ...note("Both"), front_cover_of: packets.id, whole_project: true } as never, context, WORDS), VerbRefusal);
  assert.deepEqual(await stored("Both"), [], "nothing written");
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "no change recorded");
});

test("6.62 · write_note refuses a decision naming neither front_cover_of nor whole_project while holding no part, naming both ways to fill it, and writes nothing", async (t) => {
  const { library, write, context, note, stored } = await shelvesWorld(t);
  const { cursor } = await library.changesSince(0);

  await assert.rejects(write.act(note("Neither") as never, context, WORDS), (error: unknown) => {
    assert.ok(error instanceof VerbRefusal, `a refusal, got: ${String(error)}`);
    assert.ok(error.message.includes("front_cover_of") && error.message.includes("whole_project"), `names both ways to fill it:\n${error.message}`);
    return true;
  });
  assert.deepEqual(await stored("Neither"), [], "nothing written");
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "no change recorded");
});

test("6.62 · write_note naming neither front_cover_of nor whole_project files a decision that names links on the one held capability's shelf, and refuses it holding none, naming both ways to fill it, nothing written", async (t) => {
  const { library, write, packets, context, note, stored, holding } = await shelvesWorld(t);
  const term = await library.defineTerm({ term: "Packet", meaning: "What is compiled." });

  holding(packets.id);
  const filed = await write.act({ ...note("Linked and held"), links: [term.id] } as never, context, WORDS);
  const [written] = await stored("Linked and held");
  assert.equal(written?.id, (filed.data as { id: string }).id);
  assert.deepEqual(written?.fields.frontCoverOf, [packets.id], "filed on the held capability's shelf though it names links");
  assert.deepEqual(written?.fields.links, [term.id], "and keeps its links");

  holding();
  const { cursor } = await library.changesSince(0);
  await assert.rejects(write.act({ ...note("Linked and nothing held"), links: [term.id] } as never, context, WORDS), (error: unknown) => {
    assert.ok(error instanceof VerbRefusal, `a refusal, got: ${String(error)}`);
    assert.ok(error.message.includes("front_cover_of") && error.message.includes("whole_project"), `names both ways to fill it:\n${error.message}`);
    return true;
  });
  assert.deepEqual(await stored("Linked and nothing held"), [], "nothing written");
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "no change recorded");
});

test("6.45 · A decision filed on a part answers with that part's and each part one link from it on the map: their descriptions and contract titles quoted, a part with none said so, the edit_plan sentence, and nothing of a part two links away", async (t) => {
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
  const write = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "write_note")!;
  const story = await library.addStory({ title: "Context service" });
  const api = await library.addCapability({ story: story.id, title: "5 · HTTP API", description: "Serves compiled packets over HTTP." });
  const packets = await library.addCapability({ story: story.id, title: "4 · Packet compilation", description: "Compiles a packet per request; caches packets." });
  const store = await library.addCapability({ story: story.id, title: "3 · Store" });
  const disk = await library.addCapability({ story: story.id, title: "2 · Disk", description: "Writes pages to disk." });
  await library.addEdge({ from: api.id, to: packets.id });
  await library.addEdge({ from: store.id, to: api.id });
  await library.addEdge({ from: packets.id, to: disk.id });
  await library.addContract({ capability: packets.id, title: "4.3 · A packet asked for twice is compiled once" });
  await library.addContract({ capability: api.id, title: "5.1 · GET /packet answers with the packet" });
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [], notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  };

  const filed = await write.act({ kind: "decision", fields: {}, title: "No cache", text: "Compile each packet fresh.", links: [], term: undefined, meaning: undefined, front_cover_of: api.id }, context, WORDS);
  assert.match(filed.text, /It is filed on "5 · HTTP API" \(capability_\w+\): Serves compiled packets over HTTP\. It has contracts "5\.1 · GET \/packet answers with the packet"\./, "the part filed on, quoted");
  assert.match(filed.text, /"4 · Packet compilation" \(capability_\w+\), which it depends on: Compiles a packet per request; caches packets\. It has contracts "4\.3 · A packet asked for twice is compiled once"\./, "a part it links to, quoted");
  assert.match(filed.text, /"3 · Store" \(capability_\w+\), which depends on it: no description written\. It has no contracts\./, "a part linking to it, with no description, said so");
  assert.match(filed.text, /correct it with edit_plan\./);
  assert.doesNotMatch(filed.text, /Disk|Writes pages/, "a part two links away is not quoted");

  const create = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
  const person: LibraryVerbContext = { ...context, testedNumbers: async () => ({ tested: [], untested: [] }) };
  const decision = (on: string) => ({ "<kind>": "decision", "<fields>": { status: "accepted", authority: JSON.stringify({ basis: "agent-derived", scribedBy: "person:owner", at: "2026-11-12T00:00:00.000Z" }), title: "No cache", text: "Fresh.", frontCoverOf: on } });
  const made = await create.act(decision(packets.id), person, WORDS);
  assert.match(made.text, /It is filed on "4 · Packet compilation"[^\n]*\n[^]*"5 · HTTP API" \(capability_\w+\), which depends on it: Serves compiled packets over HTTP\.[^]*"2 · Disk" \(capability_\w+\), which it depends on: Writes pages to disk\.[^]*correct it with `storytree library edit`\./);
  assert.doesNotMatch(made.text, /3 · Store/, "two links away from packets");
  const onStory = await create.act(decision(story.id), person, WORDS);
  assert.match(onStory.text, /It is filed on "Context service" \(story_\w+\): no description written\. It has no contracts\.\nIf this decision/);
});

test("6.46 · library search and read, and the search_notes and open tools, read the factory's library or a project it builds when named, from the factory's folder or a project's, each result under its project; all searches every one, naming one that could not be opened; a project outside is refused (ADR-1348 D2)", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const [factoryName, productName, outsideName] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  t.after(async () => {
    try {
      for (const name of [productName, factoryName, outsideName]) await storytree.dropProject(name).catch(() => undefined);
    } finally {
      await storytree.close();
    }
  });
  const factory = await storytree.openProject(factoryName);
  await factory.markFactory();
  const howToWork = await factory.recordDecision({ status: "accepted", title: "Land by pull request", text: "Every change lands by pull request." });
  const product = await storytree.openProject(productName);
  await product.recordFactory(factoryName);
  const sitePlan = await product.recordDecision({ status: "accepted", title: "The site's pages land by pull request", text: "The site lands by pull request too." });
  await storytree.openProject(outsideName);
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const toolOf = (name: string): Verb<VerbInputs, NoteToolContext> => NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === name)!;
  const reads: NoteRead[] = [];
  const contextOf = (library: typeof factory): LibraryVerbContext & NoteToolContext => ({
    library, project: library.name, session: "lane", folder: process.cwd(),
    claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
    notesRead: async () => reads, recordReads: async (more) => void reads.push(...more), presenterOf: async () => undefined,
  });
  const fromProduct = contextOf(await storytree.openProject(productName));
  const fromFactory = contextOf(factory);

  const searched = await verbOf("search").act({ words: ["land", "by", "pull", "request"], limit: undefined, history: false, kind: [], project: [productName] }, fromFactory, WORDS);
  assert.match(searched.text, new RegExp(`^project ${productName}:`));
  assert.ok(searched.text.includes(sitePlan.id) && !searched.text.includes(howToWork.id), "the product's decision, not the factory's");
  const read = await verbOf("read").act({ ids: [sitePlan.id], linked: false, field: undefined, out: undefined, project: productName }, fromFactory, WORDS);
  assert.match(read.text, new RegExp(`^project ${productName}:[\\s\\S]*${sitePlan.id}`));
  await assert.rejects(verbOf("read").act({ ids: [sitePlan.id], linked: false, field: undefined, out: undefined, project: undefined }, fromFactory, WORDS), new RegExp(`no record .* in project "${factoryName}"`), "named nowhere, it reads the folder's own");

  const all = await verbOf("search").act({ words: ["land", "by", "pull", "request"], limit: undefined, history: false, kind: ["decision"], project: ["all"] }, fromProduct, WORDS);
  const own = all.text.indexOf(`project ${productName}:`);
  const theirs = all.text.indexOf(`project ${factoryName}:`);
  assert.ok(own >= 0 && theirs > own, "its own first, then the factory's");
  assert.ok(all.text.slice(own, theirs).includes(sitePlan.id) && all.text.slice(theirs).includes(howToWork.id), "each result under its project");
  assert.ok(!all.text.includes(outsideName), "a project naming no factory is no part of it");
  const tool = await toolOf("search_notes").act({ query: "land by pull request", limit: undefined, history: false, kinds: ["decision"], projects: [factoryName] }, fromProduct, WORDS);
  assert.deepEqual((tool.data!.notes as { id: string; project: string }[]).map(({ id, project }) => [id, project]), [[howToWork.id, factoryName]]);
  const opened = await toolOf("open").act({ id: howToWork.id, field: undefined, project: factoryName }, fromProduct, WORDS);
  assert.match(opened.text, new RegExp(`^project ${factoryName}:\\n[\\s\\S]*Land by pull request`));
  assert.equal((await toolOf("open").act({ id: howToWork.id, field: "text", project: factoryName }, fromProduct, WORDS)).text, "Every change lands by pull request.", "one field, exactly as stored");
  assert.equal((await verbOf("read").act({ ids: [howToWork.id], linked: false, field: "title", out: undefined, project: factoryName }, fromProduct, WORDS)).text, "Land by pull request");
  assert.ok(!reads.some(({ note }) => note === howToWork.id), "another project's record is no read on this folder's knowledge core");

  await assert.rejects(verbOf("read").act({ ids: [sitePlan.id], linked: false, field: undefined, out: undefined, project: outsideName }, fromProduct, WORDS), (error: unknown) => error instanceof VerbRefusal && error.message.includes(outsideName));
  const shut = { ...fromProduct, library: { ...fromProduct.library, reachAll: async () => [{ project: "elsewhere", unopened: "permission denied for table record" }] } };
  const named = await verbOf("search").act({ words: ["land"], limit: undefined, history: false, kind: [], project: ["all"] }, shut, WORDS);
  assert.match(named.text, /project elsewhere: not read: it could not be opened from this computer: permission denied for table record/);
});

test("6.64 · The open tool given another project's name and an increment's id there refuses it naming `storytree library read <id> --project <name>`; the folder's own project, named or not, keeps the command without --project", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const [factoryName, productName] = [uniqueProjectName(), uniqueProjectName()];
  t.after(async () => {
    try {
      for (const name of [productName, factoryName]) await storytree.dropProject(name).catch(() => undefined);
    } finally {
      await storytree.close();
    }
  });
  const factory = await storytree.openProject(factoryName);
  await factory.markFactory();
  const product = await storytree.openProject(productName);
  await product.recordFactory(factoryName);
  const incrementIn = async (library: typeof factory, title: string): Promise<string> => {
    const arc = await library.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    return (await library.addIncrement({ arc: arc.id, title, objective: "Build it", body: "Steps." })).id;
  };
  const inFactory = await incrementIn(factory, "Land by pull request");
  const inProduct = await incrementIn(product, "Email form");
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const read: Verb<VerbInputs, LibraryVerbContext> = family.verbs.find((one) => mounted(one.command) && one.command.name === "read")!;
  const open: Verb<VerbInputs, NoteToolContext> = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")!;
  const contextOf = (library: typeof factory): LibraryVerbContext & NoteToolContext => ({
    library, project: library.name, session: "lane", folder: process.cwd(),
    claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
    notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  });
  const fromFactory = contextOf(factory);
  const fromProduct = contextOf(product);
  const refusal = (id: string, project: string | undefined, context: NoteToolContext): Promise<string> => open.act({ id, field: undefined, project }, context, WORDS).then(
    (answer) => assert.fail(`open answered for ${id}: ${answer.text}`),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, String(error));
      return error.message;
    },
  );
  const saying = (id: string, command: string): string => `${id} is an increment: read it with \`${command}\`.`;

  assert.deepEqual(
    {
      productFromFactory: await refusal(inProduct, productName, fromFactory),
      factoryFromProduct: await refusal(inFactory, factoryName, fromProduct),
      ownNamed: await refusal(inProduct, productName, fromProduct),
      ownUnnamed: await refusal(inProduct, undefined, fromProduct),
      factorysOwnNamed: await refusal(inFactory, factoryName, fromFactory),
    },
    {
      productFromFactory: saying(inProduct, `storytree library read ${inProduct} --project ${productName}`),
      factoryFromProduct: saying(inFactory, `storytree library read ${inFactory} --project ${factoryName}`),
      ownNamed: saying(inProduct, `storytree library read ${inProduct}`),
      ownUnnamed: saying(inProduct, `storytree library read ${inProduct}`),
      factorysOwnNamed: saying(inFactory, `storytree library read ${inFactory}`),
    },
  );
  const whole = await read.act({ ids: [inProduct], linked: false, field: undefined, out: undefined, project: productName }, fromFactory, WORDS);
  assert.match(whole.text, new RegExp(`^project ${productName}:\\n[\\s\\S]*${inProduct}[\\s\\S]*Email form`), "the command named reads the increment from the folder that was refused");
});

test("33.3 · Every kind ARTIFACT_KINDS registers or a story hands is ranked by library search --kind; one whose note declares it captured is refused by library new and write_note naming its capture command and tool, and any other reaches its writer, refused only for its missing fields; the core registers neither friction nor a re-steer", async (t) => {
  t.after(useStoryKinds([slip]));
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
  const reads: NoteRead[] = [];
  const context = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
    notesRead: async () => reads, recordReads: async (more: readonly NoteRead[]) => void reads.push(...more), presenterOf: async () => undefined,
  } satisfies LibraryVerbContext & NoteToolContext;
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verb = (name: string) => family.verbs.find((one) => mounted(one.command) && one.command.name === name) as Verb<VerbInputs, LibraryVerbContext>;
  const writeNote = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "write_note") as Verb<VerbInputs, NoteToolContext>;
  const refusal = (attempt: Promise<unknown>): Promise<string> => attempt.then(() => "written", (error: Error) => error.message);

  assert.deepEqual(Object.keys(ARTIFACT_KINDS).filter((name) => name === "friction" || name === "resteer"), [], "the core registers neither friction nor a re-steer");
  const kinds: readonly [string, { command: string; tool: string } | undefined][] = [...Object.keys(ARTIFACT_KINDS).map((name): [string, undefined] => [name, undefined]), ["slip", { command: "storytree slip new", tool: "record_slip" }]];
  for (const [kind, captured] of kinds) {
    await verb("search").act({ words: ["anything"], limit: undefined, history: false, kind: [kind] } as never, context, WORDS);
    const made = await refusal(verb("new").act({ "<kind>": kind, "<fields>": {} } as never, context, WORDS));
    const noted = await refusal(writeNote.act({ kind, fields: {}, links: [], title: undefined, text: undefined, term: undefined, meaning: undefined, front_cover_of: undefined } as never, context, WORDS));
    if (captured === undefined) {
      assert.ok(made.startsWith(`${kind}: missing required field "title"`), `library new ${kind}: ${made}`);
      assert.equal(noted, `Give the required fields for a ${kind} in fields.`, `write_note ${kind}`);
    } else {
      assert.ok(made.includes(`\`${captured.command}\``), `library new ${kind}: ${made}`);
      assert.ok(noted.includes(captured.tool), `write_note ${kind}: ${noted}`);
    }
  }
  assert.deepEqual(await library.list("principle"), [], "nothing was written");
});

test("6.48 · The open tool and library read, on a story or a capability, list everything attached to it: its covers, a story's capabilities with theirs, the open increments naming it or a capability of the story with the questions holding them, and every other record naming it in a field; a closed increment and a prose mention are not listed", async (t) => {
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
  const open = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")! as Verb<VerbInputs, NoteToolContext>;
  const read = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "read")! as Verb<VerbInputs, LibraryVerbContext>;
  const toolContext: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [],
    notesRead: async () => [],
    recordReads: async () => undefined,
    presenterOf: async () => undefined,
  };
  const readContext: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
  };

  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const link = await library.addCapability({ story: story.id, title: "Confirmation link", dependsOn: [form.id] });
  const storyCover = await library.recordDecision({ status: "accepted", title: "Sign up by email", text: "No passwords.", frontCoverOf: story.id });
  const formCover = await library.recordDecision({ status: "accepted", title: "Ask for the address once", text: "One field.", frontCoverOf: form.id });
  const linkCover = await library.recordDecision({ status: "accepted", title: "The link lasts a day", text: "Then it expires.", frontCoverOf: link.id });
  const contract = await library.addContract({ title: "Rejects a bad email", capability: form.id });
  const prose = await library.recordDecision({ status: "accepted", title: "Mentions both", text: `The story ${story.id} and its form ${form.id}, in prose only.` });
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
  const question = await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "s", statement: "q", context: "c", options: "o" });
  const closed = await library.addIncrement({ arc: arc.id, title: "First form", objective: "Done before", body: "Red then green", capabilities: [form.id] });
  await library.advanceIncrement(closed.id, "active");
  await library.closeIncrement(closed.id, { pr: "#1", disposition: "landed" });
  const held = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Build it", body: "Red then green", capabilities: [form.id], heldOn: [question.id] });
  const active = await library.addIncrement({ arc: arc.id, title: "Confirmation mail", objective: "Send it", body: "Red then green", capabilities: [link.id] });
  await library.advanceIncrement(active.id, "active");

  const byId = <T extends { id: string }>(list: readonly T[]): T[] => [...list].sort((one, other) => one.id.localeCompare(other.id));
  type Attached = { shelf: unknown[]; capabilities: { id: string; title: string; shelf: unknown[] }[]; increments: { id: string; title: string; heldOn: string[] }[]; namedBy: { id: string; kind: string; label: string }[] };
  const opened = async (id: string) => {
    const answer = await open.act({ id }, toolContext, WORDS);
    return { text: answer.text, data: answer.data as { shelf: unknown[]; attached: Attached } };
  };

  const edge = (await library.list("edge")).find(({ fields }) => fields.from === link.id && fields.to === form.id)!;
  const ofForm = await opened(form.id);
  const ofLink = await opened(link.id);
  assert.deepEqual(ofForm.data.attached?.shelf, ofForm.data.shelf, "a capability's own covers");
  assert.deepEqual((ofForm.data.attached.shelf as { id: string }[]).map(({ id }) => id), [formCover.id]);
  assert.deepEqual(ofForm.data.attached.capabilities, [], "a capability lists no capabilities");
  assert.deepEqual(ofForm.data.attached.increments, [{ id: held.id, title: "Address form", heldOn: [question.id] }], "the open increment naming it, with the question holding it, and not the closed one");
  assert.deepEqual(byId(ofForm.data.attached.namedBy).map(({ id, kind }) => ({ id, kind })), byId([{ id: contract.id, kind: "contract" }, { id: edge.id, kind: "edge" }]), "the other records naming it in a field, and not the prose mention, its cover or an increment");

  const ofStory = await opened(story.id);
  assert.deepEqual((ofStory.data.attached.shelf as { id: string }[]).map(({ id }) => id), [storyCover.id], "a story's own covers");
  assert.deepEqual(byId(ofStory.data.attached.capabilities), byId([{ id: form.id, title: "1 · Form", shelf: ofForm.data.shelf }, { id: link.id, title: "2 · Confirmation link", shelf: ofLink.data.shelf }]), "each of its capabilities with its covers");
  assert.deepEqual(byId(ofStory.data.attached.increments), byId([{ id: held.id, title: "Address form", heldOn: [question.id] }, { id: active.id, title: "Confirmation mail", heldOn: [] }]), "the open increments naming any of its capabilities");
  const storyNamedBy = ofStory.data.attached.namedBy.map(({ id }) => id);
  assert.ok(storyNamedBy.includes(arc.id), "the arc naming the story in its stories list");
  for (const listedElsewhere of [storyCover.id, held.id, active.id, closed.id, prose.id]) assert.ok(!storyNamedBy.includes(listedElsewhere), listedElsewhere);

  const readText = async (id: string) => (await read.act({ ids: [id], linked: false, field: undefined } as never, readContext, WORDS)).text;
  const shown = [
    { door: "open", part: form.id, text: ofForm.text, attached: [formCover.id, held.id, question.id, contract.id, edge.id] },
    { door: "library read", part: form.id, text: await readText(form.id), attached: [formCover.id, held.id, question.id, contract.id, edge.id] },
    { door: "open", part: story.id, text: ofStory.text, attached: [storyCover.id, form.id, formCover.id, link.id, linkCover.id, held.id, question.id, active.id, arc.id] },
    { door: "library read", part: story.id, text: await readText(story.id), attached: [storyCover.id, form.id, formCover.id, link.id, linkCover.id, held.id, question.id, active.id, arc.id] },
  ];
  for (const { door, part, text, attached } of shown) {
    for (const id of attached) assert.ok(text.includes(id), `${door} ${part} lists ${id}`);
    for (const id of [closed.id, prose.id]) assert.ok(!text.includes(id), `${door} ${part} leaves out ${id}`);
  }
});

test("6.48 · The open tool lists a decision naming two shelves among the covers of each, and not among the records naming it", async (t) => {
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
  const open = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")! as Verb<VerbInputs, NoteToolContext>;
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [], notesRead: async () => [], recordReads: async () => undefined, presenterOf: async () => undefined,
  };
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const link = await library.addCapability({ story: story.id, title: "Confirmation link" });
  const both = await library.recordDecision({ status: "accepted", title: "One mailer for every form", text: "Mailgun.", frontCoverOf: [form.id, link.id] });
  const wide = await library.recordDecision({ status: "accepted", title: "Sign up is one flow", text: "One flow.", frontCoverOf: [story.id, form.id] });

  const attached = async (id: string) => (await open.act({ id }, context, WORDS)).data as { shelf: { id: string }[]; attached: { shelf: { id: string }[]; namedBy: { id: string }[] } };
  for (const [part, covers] of [[form.id, [both.id, wide.id]], [link.id, [both.id]], [story.id, [wide.id]]] as const) {
    const shown = await attached(part);
    assert.deepEqual(shown.shelf.map(({ id }) => id).sort(), [...covers].sort(), `${part}'s covers`);
    assert.deepEqual(shown.attached.shelf.map(({ id }) => id).sort(), [...covers].sort(), `${part}'s attached covers`);
    for (const cover of covers) assert.ok(!shown.attached.namedBy.some(({ id }) => id === cover), `${cover} is a cover of ${part}, not among what names it`);
  }
});

test("6.49 · A search hit on a decision superseded in part says so after its title: \"(D2, D3 superseded by ADR-1379)\" with the clauses named, \"(partly superseded by ADR-1379)\" with none", () => {
  assert.equal(narrowedSaid([{ id: "decision_0123456789ab", number: 1379, clauses: ["D2", "D3"] }]), "  (D2, D3 superseded by ADR-1379)");
  assert.equal(narrowedSaid([{ id: "decision_0123456789ab", number: 1379 }]), "  (partly superseded by ADR-1379)");
  assert.equal(narrowedSaid([{ id: "decision_0123456789ab", clauses: ["D4"] }]), "  (D4 superseded by decision_0123456789ab)", "the id stands in for a missing number");
  assert.equal(
    narrowedSaid([{ id: "decision_0123456789ab", number: 7, clauses: ["D1"] }, { id: "decision_ba9876543210" }]),
    "  (D1 superseded by ADR-0007; partly superseded by decision_ba9876543210)",
    "several superseding decisions are joined with a semicolon",
  );
  assert.equal(narrowedSaid([]), "");
});

test("6.50 · library links, library read's \"Linked from:\" and the open tool's \"Linked from:\" list every record linking to a decision, an increment, a question and a record of a kind whose linkedBy field names it beside a note, and not a note citing it only in its text, each line of a kind that declares a state saying it; reading or opening a decision says \"Superseded by ADR-n\" when a later one supersedes it whole and \"Superseded in part by ADR-n (D2, D3)\" when one supersedes those clauses", async (t) => {
  t.after(useStoryKinds([slip]));
  const { library, verbOf, toolOf, context, tools } = await justifiedWorld(t);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "D1. Queue. D2. Retry. D3. Bounce." });
  const hand = await library.recordDecision({ status: "accepted", title: "Mail by hand", text: "By hand." });
  const topic = await library.recordDecision({ status: "accepted", title: "Mail by topic", text: "Topics replace sending by hand.", supersedes: [hand.id], justifications: { [hand.id]: "It replaces sending by hand." } } as never);
  const retries = await library.recordDecision({ status: "accepted", title: "Retries are twice", text: "Retry twice.", supersedesClauses: [{ decision: queue.id, clauses: ["D2", "D3"] }], justifications: { [queue.id]: "It replaces the queue's retry and bounce rules." } } as never);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Queue the mail", objective: "Build it", body: "Red then green", links: [queue.id] });
  const question = await library.raiseQuestion({ arc: arc.id, title: "Which queue?", stakes: "Mail needs one.", statement: "Which?", context: "Two.", options: "Redis or Postgres.", links: [queue.id] });
  const principle = await library.writeKnowledge("principle", {
    title: "Never send inline", description: "Inline sends block the request.", statement: "Mail leaves through the queue.", why: "Requests stay fast.", howToApply: "Enqueue, never send.", links: [queue.id],
  });
  const settled = await fileSlip(library, "Mail sent inline", { state: "done", settledBy: queue.id });
  const citing = await library.writeKnowledge("principle", {
    title: "Mail is cheap", description: "Sending costs little.", statement: `As ${queue.id} says, mail is queued.`, why: "It is.", howToApply: "Send freely.",
  });
  const linking = [increment, question, principle, settled];

  const listed = (await verbOf("links").act({ artifact: queue.id }, context, WORDS)).text;
  const listedLines = listed.split("\n");
  assert.equal(listedLines[0], `4 artifacts link to ${queue.id}:`, listed);
  for (const record of linking) assert.ok(listedLines.some((line) => line.startsWith(`  ${record.id}  [${record.type}]  `)), `library links lists the ${record.type}:\n${listed}`);
  assert.ok(!listed.includes(citing.id), `not the note citing it in its text:\n${listed}`);

  const read = (await verbOf("read").act({ ids: [queue.id], linked: false, field: undefined }, context, WORDS)).text;
  const readLines = read.split("\n");
  assert.ok(readLines.includes("Linked from:"), `library read has a Linked from section:\n${read}`);
  const readFrom = readLines.slice(readLines.indexOf("Linked from:") + 1);
  for (const record of linking) assert.ok(readFrom.some((line) => line.startsWith(`  ${record.id}  [${record.type}]  `)), `library read lists the ${record.type} under Linked from:\n${read}`);
  assert.ok(!read.includes(citing.id), `not the note citing it in its text:\n${read}`);
  assert.ok(readLines.includes("Superseded in part by ADR-0004 (D2, D3)"), `library read names the clause supersession:\n${read}`);
  const readHand = (await verbOf("read").act({ ids: [hand.id], linked: false, field: undefined }, context, WORDS)).text;
  assert.ok(readHand.split("\n").includes("Superseded by ADR-0003"), `library read names the whole supersession:\n${readHand}`);

  const opened = await toolOf("open").act({ id: queue.id }, tools, WORDS);
  const openLines = opened.text.split("\n");
  assert.ok(openLines.includes("Linked from:"), `open has a Linked from section:\n${opened.text}`);
  const openFrom = openLines.slice(openLines.indexOf("Linked from:") + 1);
  for (const record of linking) assert.ok(openFrom.some((line) => line.includes(record.id)), `open lists the ${record.type} under Linked from:\n${opened.text}`);
  assert.deepEqual((opened.data as { linkedFrom: { id: string }[] }).linkedFrom.map(({ id }) => id).sort(), linking.map(({ id }) => id).sort());
  assert.ok(openFrom.some((line) => line.includes(`(${settled.id}, done)`)), `open says the state of a record whose kind declares one:\n${opened.text}`);
  assert.ok(openFrom.some((line) => line.includes(`(${increment.id})`)), `and none of a kind that declares none:\n${opened.text}`);
  assert.deepEqual((opened.data as { linkedFrom: { id: string; state?: string }[] }).linkedFrom.map(({ id, state }) => [id, state]).sort(), linking.map(({ id }) => [id, id === settled.id ? "done" : undefined]).sort(), "and its data carries the state");
  assert.ok(!opened.text.includes(citing.id), `not the note citing it in its text:\n${opened.text}`);
  assert.ok(openLines.includes("Superseded in part by ADR-0004 (D2, D3)"), `open names the clause supersession:\n${opened.text}`);
  const openedHand = (await toolOf("open").act({ id: hand.id }, tools, WORDS)).text;
  assert.ok(openedHand.split("\n").includes("Superseded by ADR-0003"), `open names the whole supersession:\n${openedHand}`);
});

test("13.6 · search_notes on a meaning-ranked answer groups it as the words fallback does, says it ranked by meaning with ` under <id>` before its colon, applies limit inside the scope, and passes history and kinds on to the ranking", async (t) => {
  const { library, toolOf, tools } = await justifiedWorld(t);
  const story = await library.addStory({ title: "Sign up" });
  const email = await library.addCapability({ story: story.id, title: "Email" });
  const billing = await library.addCapability({ story: story.id, title: "Billing" });
  const elsewhere = await library.addContract({ capability: billing.id, title: "Invoice goes from a verified sender", description: "Never" });
  const before = await library.addContract({ capability: email.id, title: "Sender is verified before sending", description: "Always" });
  const domain = await library.addContract({ capability: email.id, title: "Verified sender domain", description: "Once" });
  const asked: { query: string; options: Record<string, unknown> }[] = [];
  t.mock.method(library, "rankAll", async (query: string, options: Record<string, unknown>) => {
    asked.push({ query, options });
    return { by: "meaning", hits: [elsewhere, before, domain].map((note, at) => ({ note, score: 0.9 - at * 0.1 })) };
  });

  const answer = await toolOf("search_notes").act({ query: "verified sender", limit: 1, under: email.id, history: true, kinds: ["contract"], projects: undefined }, tools, WORDS);

  assert.deepEqual(answer.text.split("\n"), [
    `closest in meaning to "verified sender" under ${email.id}:`,
    `${story.fields.title} ${story.id} > ${email.fields.title} ${email.id} (story: 1 shown, 2 hits, +1 more; capability: 1 shown, 2 hits, +1 more)`,
    `"${before.fields.title}" (${before.id}): Always  hits 2`,
  ]);
  assert.equal(answer.data!.by, "meaning");
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.query, "verified sender");
  assert.equal(asked[0]!.options.history, true);
  assert.deepEqual(asked[0]!.options.kinds, ["contract"]);
});

test("13.6 · search_notes on a meaning-ranked answer groups a decision naming two shelves once, under the first shelf it names", async (t) => {
  const { library, toolOf, tools } = await justifiedWorld(t);
  const story = await library.addStory({ title: "Sign up" });
  const email = await library.addCapability({ story: story.id, title: "Email" });
  const billing = await library.addCapability({ story: story.id, title: "Billing" });
  const both = await library.recordDecision({ status: "accepted", title: "One verified sender", text: "Every mail leaves from it.", frontCoverOf: [billing.id, email.id] });
  t.mock.method(library, "rankAll", async () => ({ by: "meaning", hits: [{ note: both, score: 0.9 }] }));

  const answer = await toolOf("search_notes").act({ query: "verified sender", limit: undefined, history: false, kinds: undefined, projects: undefined }, tools, WORDS);
  const lines = answer.text.split("\n");
  const at = lines.flatMap((line, index) => (line.includes(`(${both.id})`) ? [index] : []));
  assert.equal(at.length, 1, `the decision is listed once:\n${answer.text}`);
  const header = lines.slice(0, at[0]).reverse().find((line) => line.includes(" > "));
  assert.ok(header?.includes(billing.id) === true && !header.includes(email.id), `under the first shelf it names, Billing:\n${answer.text}`);
});

test("6.71 · library search --under and search_notes under, given an id that is not live in the library searched, never written or retired, are refused naming that project; a live record of another kind is refused without it", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const [factoryName, productName] = [uniqueProjectName(), uniqueProjectName()];
  t.after(async () => {
    try {
      for (const name of [productName, factoryName]) await storytree.dropProject(name).catch(() => undefined);
    } finally {
      await storytree.close();
    }
  });
  const factory = await storytree.openProject(factoryName);
  await factory.markFactory();
  await (await storytree.openProject(productName)).recordFactory(factoryName);
  const story = await factory.addStory({ title: "Visitor can sign up" });
  const gone = await factory.addCapability({ title: "Paper form", story: story.id });
  await factory.retire(gone.id, "overtaken");
  const contract = await factory.addContract({ title: "1.1 · Rejects a bad email", capability: (await factory.addCapability({ title: "Email form", story: story.id })).id });
  const term = await factory.defineTerm({ term: "Courier", meaning: "A bird that carries post." });

  const command = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "search")! as Verb<VerbInputs, LibraryVerbContext>;
  const tool = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "search_notes")! as Verb<VerbInputs, NoteToolContext>;
  const context: LibraryVerbContext & NoteToolContext = {
    library: factory, project: factoryName, session: "lane", folder: process.cwd(),
    claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }),
    notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  };
  const refusalOf = (answer: Promise<{ text: string }>) => answer.then(
    ({ text }) => `answered: ${text}`,
    (error: unknown) => (error instanceof VerbRefusal && error.misuse === true ? error.message : `failed: ${String(error)}`),
  );
  const doors = {
    command: (under: string, project: string[]) => refusalOf(command.act({ words: ["courier"], limit: undefined, under, history: false, kind: [], project }, context, WORDS)),
    tool: (under: string, projects: string[]) => refusalOf(tool.act({ query: "courier", limit: undefined, under, history: false, kinds: undefined, projects }, context, WORDS)),
  };
  const never = "capability_000000000000";
  const neither = (under: string, project?: string) => `under takes a story or capability id; ${under} is neither${project === undefined ? "" : ` in project "${project}"`}`;

  const answered = await Promise.all(Object.entries(doors).map(async ([door, search]) => [door, {
    neverWritten: await search(never, []),
    retired: await search(gone.id, []),
    contract: await search(contract.id, []),
    definition: await search(term.id, []),
    neverWrittenInTheProjectNamed: await search(never, [productName]),
  }] as const));
  const owed = {
    neverWritten: neither(never, factoryName),
    retired: neither(gone.id, factoryName),
    contract: neither(contract.id),
    definition: neither(term.id),
    neverWrittenInTheProjectNamed: neither(never, productName),
  };

  assert.deepEqual(Object.fromEntries(answered), { command: owed, tool: owed });
});
