import assert from "node:assert/strict";
import { test } from "node:test";

import { connect as connectLibrary, type Storytree } from "../../door/api/index.js";
import { WorkModel } from "../../map/index.js";
import { LIBRARY_SCHEMA } from "../../project/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { MemoryTransactions, MissingReferenceError, SchemaError, SchemaRecords } from "../index.js";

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

test("3.26 · a write to a project standing alone naming a missing id is refused naming the field, the id, the kind expected and that project, with nothing written; records opened with no project name are refused as before", async () => {
  const unnamed = new WorkModel(new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA));
  await assert.rejects(
    unnamed.addContract({ title: "It sends", capability: "capability_000000000000" }),
    refused('field "capability" names "capability_000000000000": there is no capability with that id (it is missing or retired)'),
  );

  const name = uniqueProjectName();
  await withProjects([name], async (storytree) => {
    const library = await storytree.openProject(name);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const before = await library.history();

    await assert.rejects(
      library.addContract({ title: "It sends", capability: "capability_000000000000" }),
      refused(`field "capability" names "capability_000000000000": there is no capability with that id in project "${name}" (it is missing or retired)`),
    );
    await assert.rejects(
      library.addEdge({ from: form.id, to: "capability_000000000000" }),
      refused(`field "to" names "capability_000000000000": there is no capability with that id in project "${name}" (it is missing or retired)`),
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
      library.addContract({ title: "It sends", capability: "capability_000000000000" }),
      refused(`field "capability" names "capability_000000000000": there is no capability with that id in project "${name}" (it is missing or retired)`),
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
