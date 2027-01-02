import assert from "node:assert/strict";
import { test } from "node:test";

import * as entry from "@storytree/library";

import { withStorytree } from "../testing/library-api.js";
import { uniqueProjectName } from "../testing/pg.js";
import { WorkInFlight } from "./index.js";

const ARC = { title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" };

const assertExported = () => {
  assert.equal(typeof entry.recordsOf, "function", "@storytree/library exports recordsOf");
  assert.equal(typeof entry.planOf, "function", "@storytree/library exports planOf");
};

test("7.99 · work code run over recordsOf and planOf of an open library writes in one write with that library's own writes: a kept write keeps every record, and one that fails part-way keeps none and throws the failure on", async () => {
  assertExported();
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const library = await storytree.openProject(name);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const rejects = await library.addContract({ title: "Rejects a bad email", capability: form.id });
    const flight = new WorkInFlight(entry.recordsOf(library), entry.planOf(library));

    const tighten = async (storyTitle: string, arcTitle: string, description: string, added: string) => {
      await library.editStory(story.id, { title: storyTitle });
      const arc = await flight.createArc({ ...ARC, title: arcTitle, stories: [story.id] });
      const increment = await flight.addIncrement({ arc: arc.id, title: `${arcTitle}: the form`, objective: "Trim addresses", body: "Red then green" });
      await flight.advanceIncrement(increment.id, "active");
      await flight.pendChange(increment.id, { record: rejects.id, fields: { description } });
      const applied = await flight.applyPending(increment.id, "#7");
      await entry.planOf(library).addContract({ title: added, capability: form.id });
      return applied?.applied;
    };

    const stored = async () => ({
      story: (await library.get(story.id))?.fields,
      contracts: (await library.list("contract")).map(({ fields }) => [fields.title, fields.description]).sort(),
      arcs: (await library.list("arc")).map(({ fields }) => fields.title).sort(),
      increments: (await library.list("increment")).map(({ fields }) => [fields.title, fields.status, fields.pending?.length ?? 0]).sort(),
    });

    assert.deepEqual(await library.inOneWrite(() => tighten("Visitor can join", "Launch", "Trims before checking", "Accepts a plus address")), [rejects.id]);
    const kept = {
      story: { title: "Visitor can join" },
      contracts: [["1.1 · Rejects a bad email", "Trims before checking"], ["1.2 · Accepts a plus address", undefined]],
      arcs: ["Launch"],
      increments: [["Launch: the form", "active", 0]],
    };
    assert.deepEqual(await stored(), kept, "every write is kept and read back through the library");

    const { cursor } = await library.changesSince(0);
    const failure = new Error("the mailer went away part-way");
    let inside: unknown;
    await assert.rejects(
      library.inOneWrite(async () => {
        await tighten("Visitor can enrol", "Relaunch", "Refuses a second address", "Refuses an empty address");
        inside = await stored();
        throw failure;
      }),
      (error) => {
        assert.equal(error, failure);
        return true;
      },
    );
    assert.deepEqual(
      inside,
      {
        story: { title: "Visitor can enrol" },
        contracts: [["1.1 · Rejects a bad email", "Refuses a second address"], ["1.2 · Accepts a plus address", undefined], ["1.3 · Refuses an empty address", undefined]],
        arcs: ["Launch", "Relaunch"],
        increments: [["Launch: the form", "active", 0], ["Relaunch: the form", "active", 0]],
      },
      "control: the failed write had made all of its writes before it failed",
    );
    assert.deepEqual(await stored(), kept, "none of them is kept");
    assert.deepEqual((await library.changesSince(cursor)).changes, [], "and the feed tells no change");
  });
});

test("7.100 · recordsOf and planOf give the same object each time for one open library, opened or reached through reach, reachAll or factoryLibrary, each working that library's own records and plan; an object that is no open library is refused", async () => {
  assertExported();
  const [factoryName, productName] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([productName, factoryName], async (storytree) => {
    const factory = await storytree.openProject(factoryName);
    await factory.markFactory();
    const before = await storytree.openProject(productName);
    await before.recordFactory(factoryName);
    await before.close();
    const product = await storytree.openProject(productName);

    const amongAll = async () => {
      const found = (await product.reachAll()).find(({ project }) => project === factoryName)?.opened;
      assert.ok(found !== undefined, "reachAll opens the product's factory");
      return found;
    };
    const inherited = async () => {
      const found = product.factoryLibrary();
      assert.ok(found !== undefined, "the product has its factory's library");
      return found;
    };
    const libraries = [
      ["opened", async () => product, productName, product],
      ["reached by its own name", () => product.reach(productName), productName, product],
      ["reached by name", () => product.reach(factoryName), factoryName, factory],
      ["reached among all", amongAll, factoryName, factory],
      ["the factory's library", inherited, factoryName, factory],
    ] as const;

    for (const [how, open, name, owner] of libraries) {
      const library = await open();
      const records = entry.recordsOf(library);
      const plan = entry.planOf(library);
      assert.equal(entry.recordsOf(await open()), records, `${how}: the same records each time`);
      assert.equal(entry.planOf(await open()), plan, `${how}: the same plan each time`);
      assert.equal(records.project, name, `${how}: its project's name`);

      const arc = await records.create("arc", { ...ARC, title: `Arc ${how}` });
      assert.equal((await owner.get(arc.id))?.id, arc.id, `${how}: a record written is that library's`);
      const story = await plan.addStory({ title: `Story ${how}` });
      assert.equal((await owner.get(story.id))?.id, story.id, `${how}: a story planned is that library's`);
    }
    assert.equal(entry.recordsOf(await amongAll()), entry.recordsOf(await product.reach(factoryName)), "one open library, however it was reached");
    assert.deepEqual((await product.list("arc")).map(({ fields }) => fields.title).sort(), ["Arc opened", "Arc reached by its own name"], "nothing written through a reached library lands in the product");

    const records = entry.recordsOf(product);
    const arc = await records.create("arc", ARC);
    await records.edit(arc.id, { title: "Relaunch" });
    assert.deepEqual((await product.get(arc.id))?.fields, { ...ARC, title: "Relaunch" });
    assert.deepEqual(await records.get(arc.id), await product.get(arc.id));
    assert.deepEqual(await records.list("arc"), await product.list("arc"));
    assert.deepEqual((await records.select("arc", ["title"], { where: { title: "Relaunch" } })).map(({ id, fields }) => [id, fields]), [[arc.id, { title: "Relaunch" }]]);
    const history = await records.history({ id: arc.id });
    assert.deepEqual(history, await product.history({ id: arc.id }));
    assert.deepEqual(history.map(({ record }) => (records.current(record).fields as { title: string }).title).sort(), ["Launch", "Relaunch"]);
    assert.throws(() => records.check("arc", { ...ARC, title: "" }), entry.SchemaError);
    const gone = new Error("part-way");
    await assert.rejects(
      records.inOneWrite(async () => {
        await records.create("arc", { ...ARC, title: "Never kept" });
        throw gone;
      }),
      (error) => {
        assert.equal(error, gone);
        return true;
      },
    );
    await records.retire(arc.id, "superseded");
    assert.equal(await product.get(arc.id), null);
    assert.deepEqual((await product.list("arc")).map(({ fields }) => fields.title).sort(), ["Arc opened", "Arc reached by its own name"]);

    const lookAlike = { name: product.name, identity: product.identity, get: product.get, list: product.list };
    for (const [what, value] of [["an empty object", {}], ["the connection", storytree], ["an object with a library's name and reads", lookAlike]] as const) {
      assert.throws(() => entry.recordsOf(value as never), /open library/i, `recordsOf refuses ${what}`);
      assert.throws(() => entry.planOf(value as never), /open library/i, `planOf refuses ${what}`);
    }
  });
});
