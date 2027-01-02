import assert from "node:assert/strict";
import { test } from "node:test";

import type { SchemaRecord } from "../../records/index.js";
import { amid, type Write } from "../../testing/amid.js";
import { memory, postgres, type Backend, type Instance, type Library } from "../../testing/instances.js";

interface Case {
  readonly holder: string;
  readonly added: string;
  readonly operate: Write<Instance>;
  readonly stored: readonly string[];
  readonly face: readonly string[];
}

async function addingAtEveryReadOfTheHolder(backend: Backend, arrange: (library: Library) => Promise<Case>): Promise<void> {
  for (let earlier = 0; ; earlier += 1) {
    const library = await backend.open();
    try {
      const { holder, added, operate, stored, face } = await arrange(library);
      let linked = false;
      const idle: Write<Instance> = async () => {};
      const link: Write<Instance> = (other) => {
        linked = true;
        return other.records.inOneWrite(async () => {
          const held = (await other.records.get(holder)) as SchemaRecord<"capability">;
          await other.records.edit(holder, { dependsOn: [...(held.fields.dependsOn ?? []), added] });
        });
      };

      await amid(library, holder, operate, [...Array<Write<Instance>>(earlier).fill(idle), link]);

      if (!linked) {
        assert.ok(earlier > 0, "the link was added at least once");
        return;
      }
      const after = (await library.records.get(holder)) as SchemaRecord<"capability">;
      assert.deepEqual([...(after.fields.dependsOn ?? [])].sort(), [...stored].sort(), `the stored dependsOn, the link added at read ${earlier + 1}`);
      assert.deepEqual([...((await library.work.dependsOn(holder)) ?? [])].sort(), [...face].sort(), `everything it depends on, the link added at read ${earlier + 1}`);
    } finally {
      await library.cleanup();
    }
  }
}

async function planned({ work }: Library) {
  const story = async (title: string): Promise<string> => (await work.addStory({ title })).id;
  const [here, there, elsewhere] = [await story("Sign up"), await story("Mail"), await story("Billing")];
  const capability = async (title: string, at: string, dependsOn?: string[]): Promise<string> =>
    (await work.addCapability({ title, story: at, ...(dependsOn === undefined ? {} : { dependsOn }) })).id;
  return { here, there, elsewhere, capability };
}

for (const backend of [memory, postgres]) {
  test(`4.71 [${backend.label}] editing a capability's dependsOn keeps a link to another story's capability that another library instance adds to it at the same moment`, async () => {
    await addingAtEveryReadOfTheHolder(backend, async (library) => {
      const { here, there, capability } = await planned(library);
      const [dropped, taken, added] = [await capability("1 · Send", there), await capability("2 · Queue", there), await capability("3 · Bounce", there)];
      const holder = await capability("4 · Form", here, [dropped]);
      return { holder, added, operate: (one) => one.work.editCapability(holder, { dependsOn: [taken] }, { read: { dependsOn: [dropped] } }), stored: [taken, added], face: [taken, added] };
    });
  });

  test(`4.71 [${backend.label}] moving a capability to another story keeps a link to another story's capability that another library instance adds to it at the same moment`, async () => {
    await addingAtEveryReadOfTheHolder(backend, async (library) => {
      const { here, there, elsewhere, capability } = await planned(library);
      const [beside, ahead, added] = [await capability("1 · Fields", here), await capability("2 · Send", there), await capability("3 · Invoice", elsewhere)];
      const holder = await capability("4 · Form", here, [beside, ahead]);
      return { holder, added, operate: (one) => one.work.editCapability(holder, { story: there }), stored: [beside, added], face: [beside, ahead, added] };
    });
  });

  test(`4.71 [${backend.label}] moving a capability to another story keeps a link to another story's capability that another library instance adds to one of its dependents at the same moment`, async () => {
    await addingAtEveryReadOfTheHolder(backend, async (library) => {
      const { here, there, elsewhere, capability } = await planned(library);
      const [moved, ahead, added] = [await capability("1 · Fields", here), await capability("2 · Send", there), await capability("3 · Queue", there)];
      const holder = await capability("4 · Form", here, [moved, ahead]);
      return { holder, added, operate: (one) => one.work.editCapability(moved, { story: elsewhere }), stored: [moved, ahead, added], face: [moved, ahead, added] };
    });
  });

  test(`4.71 [${backend.label}] moveDependsOnToEdges keeps a link to another story's capability that another library instance adds to the same capability at the same moment`, async () => {
    await addingAtEveryReadOfTheHolder(backend, async (library) => {
      const { here, there, capability } = await planned(library);
      const [beside, ahead, added] = [await capability("1 · Fields", here), await capability("2 · Send", there), await capability("3 · Queue", there)];
      const holder = await capability("4 · Form", here);
      await library.records.edit(holder, { dependsOn: [beside, ahead] });
      return { holder, added, operate: (one) => one.work.moveDependsOnToEdges(), stored: [ahead, added], face: [beside, ahead, added] };
    });
  });
}
