import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { connect as connectLibrary, type Storytree } from "../../door/api/index.js";
import { useStoryKinds, type ClosingStep, type StoryPart } from "../../index.js";
import { WorkModel } from "../../map/index.js";
import { connect as connectProjects, LIBRARY_SCHEMA } from "../../project/index.js";
import { writtenLibrary } from "../../project/shared/where.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { WorkInFlight } from "../../work/index.js";
import { MemoryTransactions, MissingReferenceError, SchemaError, SchemaRecords, type FieldsOf, type RecordType } from "../index.js";

const FRICTION: readonly StoryPart[] = [
  { kind: "friction", version: 1, schema: z.object({ statement: z.string().min(1) }).strict() },
  { step: "increment closed", remedies: "friction" as RecordType } as ClosingStep,
];

const ARC = { title: "Small fixes", intent: "Fix small things", endState: "Small things are fixed" };
const WORK = { title: "Name the project", objective: "Say where it looked", body: "The refusal, then its test." };

const refused = (message: string) => (error: unknown): boolean => {
  assert.ok(error instanceof MissingReferenceError, String(error));
  assert.equal(error.message, message);
  return true;
};

const parentRefused = (message: string) => (error: unknown): boolean => {
  assert.ok(error instanceof SchemaError, String(error));
  assert.deepEqual({ type: error.type, fields: error.fields, message: error.message }, { type: "capability", fields: ["parent"], message });
  return true;
};

async function withProjects(names: readonly string[], body: (storytree: Storytree) => Promise<void>): Promise<void> {
  let storytree: Storytree | undefined;
  try {
    storytree = await connectLibrary({ url: testServerUrl() });
    await body(storytree);
  } finally {
    try {
      await storytree?.close();
    } finally {
      await dropTestDatabases(names.map((name) => `storytree_${name}`));
    }
  }
}

test("3.26 · a write routed by its arc to another project of the factory, remedying a friction only this project holds, is refused naming the project whose library was searched, with nothing written", async (t) => {
  t.after(useStoryKinds(FRICTION));
  const [factory, shop, other] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withProjects([factory, shop, other], async (storytree) => {
    await (await storytree.openProject(factory)).markFactory();
    for (const name of [shop, other]) {
      const product = await storytree.openProject(name);
      await product.recordFactory(factory);
      await product.close();
    }
    const seeding = await connectProjects({ url: testServerUrl() });
    let friction: string;
    try {
      const project = await seeding.openProject(shop);
      friction = (await project.records.create("friction" as RecordType, { statement: "The refusal named no project" } as FieldsOf<RecordType>)).id;
    } finally {
      await seeding.close();
    }
    const here = await storytree.openProject(shop);
    const arc = await (await storytree.openProject(other)).createArc(ARC);
    assert.equal((await here.get(friction))?.id, friction, "precondition: this folder's project holds the friction");

    const target = await writtenLibrary(here, { arc: arc.id });
    assert.equal(target.name, other, "precondition: the write lands in the library holding the arc");
    const before = await target.history();

    await assert.rejects(
      target.addIncrement({ arc: arc.id, ...WORK, remedies: [friction] }),
      refused(`field "remedies" names "${friction}": there is no friction with that id in project "${other}" (it is missing or retired)`),
    );
    assert.deepEqual(await target.history(), before, "nothing was written");
  });
});

test("3.26 · a write to a project standing alone naming a missing id is refused naming the field, the id, the kind expected and that project, with nothing written; records opened with no project name are refused as before", async () => {
  const records = new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA);
  const unnamed = new WorkInFlight(records, new WorkModel(records));
  await assert.rejects(
    unnamed.addIncrement({ arc: "arc_000000000000", ...WORK }),
    refused('field "arc" names "arc_000000000000": there is no arc with that id (it is missing or retired)'),
  );

  const name = uniqueProjectName();
  await withProjects([name], async (storytree) => {
    const library = await storytree.openProject(name);
    const arc = await library.createArc(ARC);
    const before = await library.history();

    await assert.rejects(
      library.addIncrement({ arc: "arc_000000000000", ...WORK }),
      refused(`field "arc" names "arc_000000000000": there is no arc with that id in project "${name}" (it is missing or retired)`),
    );
    await assert.rejects(
      library.addIncrement({ arc: arc.id, ...WORK, waits: [{ on: "increment_000000000000", reason: "after it" }] }),
      refused(`field "on" names "increment_000000000000": there is no increment or capability with that id in project "${name}" (it is missing or retired)`),
    );
    assert.deepEqual(await library.history(), before, "nothing was written");
  });
});

test("3.26 · a write to a project opened with system switches naming a missing id is refused naming that project, with nothing written", async () => {
  const name = uniqueProjectName();
  await withProjects([name], async (storytree) => {
    const library = await storytree.openProject(name, { system: { off: ["roles"], on: [] } });
    const before = await library.history();

    await assert.rejects(
      library.addIncrement({ arc: "arc_000000000000", ...WORK }),
      refused(`field "arc" names "arc_000000000000": there is no arc with that id in project "${name}" (it is missing or retired)`),
    );
    assert.deepEqual(await library.history(), before, "nothing was written");
  });
});

test("3.26 · a live add of a capability whose parent names no live capability is refused naming that project, with nothing written; records opened with no project name are refused as before", async () => {
  const unnamed = new WorkModel(new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA));
  const lone = await unnamed.addStory({ title: "Visitor can sign up" });
  await assert.rejects(
    unnamed.addCapability({ title: "Email form", story: lone.id, parent: "capability_000000000000" }),
    parentRefused("capability: capability_000000000000 is no live capability"),
  );

  const name = uniqueProjectName();
  await withProjects([name], async (storytree) => {
    const library = await storytree.openProject(name);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const before = await library.history();

    await assert.rejects(
      library.addCapability({ title: "Email form", story: story.id, parent: "capability_000000000000" }),
      parentRefused(`capability: capability_000000000000 is no live capability in project "${name}"`),
    );
    assert.deepEqual(await library.history(), before, "nothing was written");
  });
});

test("3.26 · a live edit giving a capability a parent that names no live capability is refused naming that project, with nothing written; records opened with no project name are refused as before", async () => {
  const unnamed = new WorkModel(new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA));
  const lone = await unnamed.addStory({ title: "Visitor can sign up" });
  const alone = await unnamed.addCapability({ title: "Email form", story: lone.id });
  await assert.rejects(
    unnamed.editCapability(alone.id, { parent: "capability_000000000000" }),
    parentRefused("capability: capability_000000000000 is no live capability"),
  );

  const name = uniqueProjectName();
  await withProjects([name], async (storytree) => {
    const library = await storytree.openProject(name);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const before = await library.history();

    await assert.rejects(
      library.editCapability(form.id, { parent: "capability_000000000000" }),
      parentRefused(`capability: capability_000000000000 is no live capability in project "${name}"`),
    );
    assert.deepEqual(await library.history(), before, "nothing was written");
  });
});
