import assert from "node:assert/strict";
import { test } from "node:test";

import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "../../door/commands/index.js";
import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function blankNoteWriter(t: { after(fn: () => Promise<void>): void }) {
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
  const write = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "write_note")! as Verb<VerbInputs, NoteToolContext>;
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [], notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined,
  };
  return { library, write, context };
}

test("6.63 · The open tool given a live increment's id, open or closed, refuses it as an increment, naming `storytree library read <id>`; an id nothing has is still refused as not in the project", async (t) => {
  const { library, context } = await blankNoteWriter(t);
  const open = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")!;
  const arc = await library.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const queued = await library.addIncrement({ arc: arc.id, title: "Email form", objective: "Build it", body: "Steps." });
  const closed = await library.addIncrement({ arc: arc.id, title: "Sign-up page", objective: "Build it", body: "Steps." });
  await library.closeIncrement(closed.id, { pr: "#1", disposition: "landed" });
  const refusal = (id: string): Promise<string> => open.act({ id }, context, WORDS).then(
    (answer) => assert.fail(`open answered for ${id}: ${answer.text}`),
    (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, String(error));
      return error.message;
    },
  );

  for (const { id } of [queued, closed]) assert.match(await refusal(id), new RegExp(`${id} is an increment\\b.*\`storytree library read ${id}\``));
  assert.equal(await refusal("increment_000000000000"), `Nothing in project "${library.name}" has the id increment_000000000000.`);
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
