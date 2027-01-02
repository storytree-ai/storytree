import assert from "node:assert/strict";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { createReader, databaseOf, withStorytree } from "../../testing/project-libraries.js";
import { beforeQuery, deleteDatabaseUnder, dropTestRoles, testRoleUrl as as, testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";
import { ProjectGoneError, connect, type Project, type Storytree } from "../index.js";
import { FactoryCircle, type InheritedRecords } from "./factory.js";
import { amid } from "../../testing/amid.js";
import type { FieldsOf, RecordType } from "../../records/index.js";

test("1.35 a project records whether it is the user's factory or a product naming its factory, and refuses to be both (ADR-1040)", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    const built = await storytree.openProject(product);
    assert.deepEqual(await made.lineage.factory(), { kind: "none" }, "a new project names no factory");

    assert.equal(await made.lineage.markFactory(), true, "the first mark makes it the factory");
    assert.equal(await made.lineage.markFactory(), false, "a second mark finds it one already");
    await built.lineage.recordFactory(factory);
    assert.deepEqual(await made.lineage.factory(), { kind: "factory" });
    assert.deepEqual(await built.lineage.factory(), { kind: "product", factory });

    await built.close();
    assert.deepEqual(await (await storytree.openProject(product)).lineage.factory(), { kind: "product", factory });

    await assert.rejects(made.lineage.recordFactory(product), /is a factory/);
    await assert.rejects((await storytree.openProject(product)).lineage.markFactory(), /product project/);
    await assert.rejects((await storytree.openProject(product)).lineage.recordFactory(product), RangeError);
    assert.deepEqual(await made.lineage.factory(), { kind: "factory" }, "a refused write leaves it as it was");
  });
});

test("1.36 a product project reads its factory's roles, notes and checks, and its own record of the same kind and title wins (ADR-1040)", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const principle = (title: string, statement: string) => ({ title, description: `${title}.`, statement, why: "It helps.", howToApply: "Do it." });
    const shared = await made.knowledge.writeKnowledge("principle", principle("Keep it small", "The factory's wording."));
    const edited = await made.knowledge.writeKnowledge("principle", principle("Test first", "The factory's wording."));
    const check = await made.knowledge.writeKnowledge("check", { title: "Proxy assertion", description: "Proxies pass.", question: "Is any assertion a proxy?", enforces: [shared.id] });
    const role = await made.knowledge.writeKnowledge("agent", {
      title: "builder", description: "Builds.", oneLine: "Builds.", role: "Build.", outcome: "Built.", context: [shared.id, edited.id], tools: "All", workflow: "Build it.",
    });
    await made.knowledge.recordDecision({ title: "The factory's own decision", text: "Kept in the factory.", status: "accepted" });

    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    const own = await before.knowledge.writeKnowledge("principle", principle("Test first", "The product's own wording."));
    const added = await before.knowledge.writeKnowledge("principle", principle("Name things plainly", "The product's own note."));
    await before.close();

    const built = await storytree.openProject(product);
    const statements = (await built.records.list("principle")).map((each) => [each.fields.title, each.fields.statement]).sort();
    assert.deepEqual(statements, [
      ["Keep it small", "The factory's wording."],
      ["Name things plainly", "The product's own note."],
      ["Test first", "The product's own wording."],
    ]);
    assert.deepEqual((await built.records.list("agent")).map((each) => each.id), [role.id]);
    assert.deepEqual((await built.records.list("check")).map((each) => each.id), [check.id]);

    assert.equal((await built.records.get(shared.id))?.id, shared.id, "a note the product holds no copy of reads as the factory's");
    assert.equal((await built.records.get(edited.id))?.id, own.id, "the product's own note shadows the factory's under its id too");
    assert.equal((await built.records.get(added.id))?.id, added.id);
    assert.deepEqual((await built.knowledge.search("wording")).map((note) => note.id).sort(), [shared.id, own.id].sort());

    assert.deepEqual(await built.records.list("decision"), []);
    assert.deepEqual((await made.records.list("principle")).map((each) => each.fields.statement), ["The factory's wording.", "The factory's wording."]);

    await made.close();
    await storytree.dropProject(factory);
    const orphan = await storytree.openProject(product);
    assert.deepEqual((await orphan.records.list("principle")).map((each) => each.id).sort(), [own.id, added.id].sort());
    assert.equal(await orphan.records.get(shared.id), null);
  });
});

test("1.37 a product's link to a system record it retired, as moving onto its factory drops a copy, reads the record of that kind and title: its own, else the factory's (ADR-1040)", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const principle = (title: string, statement: string) => ({ title, description: `${title}.`, statement, why: "It helps.", howToApply: "Do it." });
    const theirs = await made.knowledge.writeKnowledge("principle", principle("Keep it small", "The factory's wording."));

    const before = await storytree.openProject(product);
    const copy = await before.knowledge.writeKnowledge("principle", principle("Keep it small", "The copy's wording."));
    const decision = await before.knowledge.recordDecision({ title: "A decision", text: "Kept.", status: "accepted" });
    await before.lineage.recordFactory(factory);
    await before.close();

    const built = await storytree.openProject(product);
    await built.records.retire(copy.id, "dropped for the factory's");
    assert.equal(((await built.records.get(copy.id))?.fields as { statement?: string } | undefined)?.statement, "The factory's wording.", "a link to the dropped copy reads the factory's record");
    assert.equal((await built.records.get(copy.id))?.id, theirs.id);

    const edited = await built.knowledge.writeKnowledge("principle", principle("Keep it small", "The product's later wording."));
    assert.equal((await built.records.get(copy.id))?.id, edited.id, "its own record of the title wins over the factory's");

    await built.records.retire(decision.id, "withdrawn");
    assert.equal(await built.records.get(decision.id), null);
  });
});

test("1.36 a change to the factory's system after a product was set up is in the factory's history and reaches the product's next session, the product's own edits still winning (ADR-1040)", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const principle = (title: string, statement: string) => ({ title, description: `${title}.`, statement, why: "It helps.", howToApply: "Do it." });
    const dropped = await made.knowledge.writeKnowledge("principle", principle("Keep it small", "The factory's wording."));
    const shadowed = await made.knowledge.writeKnowledge("principle", principle("Test first", "The factory's wording."));
    const role = await made.knowledge.writeKnowledge("agent", {
      title: "builder", description: "Builds.", oneLine: "Builds.", role: "Build.", outcome: "Built.", context: [shadowed.id], tools: "All", workflow: "Build it.",
    });
    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    const own = await before.knowledge.writeKnowledge("principle", principle("Test first", "The product's own wording."));
    await before.close();
    const since = Math.max(0, ...(await made.records.history()).map((entry) => entry.seq));

    await made.knowledge.editNote(role.id, { workflow: "Build it test-first." });
    const check = await made.knowledge.writeKnowledge("check", { title: "Proxy assertion", description: "Proxies pass.", question: "Is any assertion a proxy?", enforces: [shadowed.id] });
    await made.records.retire(dropped.id, "no longer part of the system");
    await made.knowledge.editNote(shadowed.id, { statement: "The factory's new wording." });

    const changes = (await made.records.history({ since })).map((entry) => [entry.recordId, entry.action]);
    assert.deepEqual(changes, [[role.id, "updated"], [check.id, "created"], [dropped.id, "retired"], [shadowed.id, "updated"]]);

    const built = await storytree.openProject(product);
    assert.equal(((await built.records.get(role.id))?.fields as { workflow?: string } | undefined)?.workflow, "Build it test-first.");
    assert.deepEqual((await built.records.list("agent")).map((each) => each.fields.workflow), ["Build it test-first."]);
    assert.deepEqual((await built.records.list("check")).map((each) => each.id), [check.id]);
    assert.deepEqual((await built.records.list("principle")).map((each) => [each.id, each.fields.statement]), [[own.id, "The product's own wording."]]);
    assert.equal(await built.records.get(dropped.id), null, "a retired factory note is gone from the product too");
    assert.equal((await built.records.get(shadowed.id))?.id, own.id);
  });
});

test("1.38 an edit through a product of a system record it reads from its factory writes the product's own copy, which wins, and retiring one hides it from the product; the factory is unchanged (ADR-1040)", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const principle = (title: string, statement: string) => ({ title, description: `${title}.`, statement, why: "It helps.", howToApply: "Do it." });
    const edited = await made.knowledge.writeKnowledge("principle", principle("Keep it small", "The factory's wording."));
    const retired = await made.knowledge.writeKnowledge("principle", principle("Test first", "The factory's wording."));
    const shadowed = await made.knowledge.writeKnowledge("principle", principle("Name things plainly", "The factory's wording."));
    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    const own = await before.knowledge.writeKnowledge("principle", principle("Name things plainly", "The product's own wording."));
    await before.close();

    const built = await storytree.openProject(product);
    const copy = await built.knowledge.editNote(edited.id, { statement: "The product's edit." }, { actor: "session:lane", outsideRead: async () => ["gh issue view 7"] });
    assert.equal(copy?.id, edited.id, "the copy keeps the factory's id, so links to it read the edit");
    assert.deepEqual((await built.records.history({ id: edited.id })).map((entry) => entry.outsideRead), [["gh issue view 7"]], "the copy is marked as its writer's edit would be (2.20)");
    assert.equal((copy?.fields as { why?: string } | undefined)?.why, "It helps.", "fields the edit leaves are the factory's");
    assert.equal(((await built.records.get(edited.id))?.fields as { statement?: string } | undefined)?.statement, "The product's edit.");
    await built.knowledge.editNote(edited.id, { statement: "The product's second edit." });

    assert.equal((await built.knowledge.editNote(shadowed.id, { statement: "The product's edited wording." }))?.id, own.id);

    await built.records.retire(retired.id, "not part of this product");
    assert.equal(await built.records.get(retired.id), null, "a retired inherited record reads as gone");
    assert.deepEqual((await built.records.list("principle")).map((each) => [each.id, each.fields.statement]).sort(), [
      [edited.id, "The product's second edit."],
      [own.id, "The product's edited wording."],
    ].sort());

    assert.deepEqual((await made.records.list("principle")).map((each) => each.fields.statement), ["The factory's wording.", "The factory's wording.", "The factory's wording."]);
    await made.knowledge.editNote(retired.id, { statement: "The factory's later wording." });
    await built.close();
    const again = await storytree.openProject(product);
    assert.equal(await again.records.get(retired.id), null, "a factory edit does not bring back what the product retired");
    assert.deepEqual((await again.records.list("principle")).map((each) => each.id).sort(), [edited.id, own.id].sort());

    await again.records.retire(shadowed.id, "not part of this product");
    assert.equal(await again.records.get(shadowed.id), null);
    assert.equal(await again.records.get(own.id), null);
    assert.deepEqual((await again.records.list("principle")).map((each) => each.id), [edited.id]);
  });
});

test("1.38 retiring a system record a product reads from its factory is all or nothing: a retire interrupted partway leaves the product's own copy standing and winning (ADR-1040)", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const principle = (title: string, statement: string) => ({ title, description: `${title}.`, statement, why: "It helps.", howToApply: "Do it." });
    const shadowed = await made.knowledge.writeKnowledge("principle", principle("Name things plainly", "The factory's wording."));
    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    const own = await before.knowledge.writeKnowledge("principle", principle("Name things plainly", "The product's own wording."));
    await before.close();

    const built = await storytree.openProject(product);
    let writes = 0;
    const interrupted = async (): Promise<string[]> => {
      writes += 1;
      if (writes === 2) throw new Error("interrupted between the writes");
      return [];
    };
    await assert.rejects(built.records.retire(shadowed.id, "not part of this product", { outsideRead: interrupted }), /interrupted between the writes/);

    const read = await built.records.get(shadowed.id);
    assert.equal(read?.id, own.id, "the product's own copy still answers to the factory record's id");
    assert.equal((read?.fields as { statement?: string } | undefined)?.statement, "The product's own wording.");
    assert.deepEqual((await built.records.list("principle")).map((each) => [each.id, (each.fields as { statement?: string }).statement]), [[own.id, "The product's own wording."]], "the product's own copy is still listed");
    assert.deepEqual((await built.records.history({ id: own.id })).map((entry) => entry.action), ["created"], "its copy was not retired");
    assert.deepEqual(await built.records.history({ id: shadowed.id }), [], "no record was written under the factory's id");
  });
});

test("1.63 · Retiring a system record a product only inherits from its factory, when the database fails the write of the product's own copy, rejects with that failure and its own code, never the aborted transaction's, and leaves the record still read from the factory", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const principle = (title: string) => ({ title, description: `${title}.`, statement: "The factory's wording.", why: "It helps.", howToApply: "Do it." });
    const failures = [
      { record: await made.knowledge.writeKnowledge("principle", principle("Keep it small")), code: "40P01", message: "deadlock detected writing the copy" },
      { record: await made.knowledge.writeKnowledge("principle", principle("Test first")), code: "53100", message: "the disk is full writing the copy" },
    ];
    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    await before.close();
    const built = await storytree.openProject(product);
    await withTestClient(async (client) => {
      await client.query(`CREATE FUNCTION fail_copy() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = TG_ARGV[0], MESSAGE = TG_ARGV[1]; END $$`);
      for (const [index, { record, code, message }] of failures.entries()) {
        await client.query(`CREATE TRIGGER fail_copy_${index} BEFORE INSERT ON record FOR EACH ROW WHEN (NEW.id = '${record.id}') EXECUTE FUNCTION fail_copy('${code}', '${message}')`);
      }
    }, databaseOf(product));

    const rejected: unknown[] = [];
    for (const { record } of failures) {
      rejected.push(await built.records.retire(record.id, "not part of this product").then(
        () => "retired",
        (error: unknown) => [(error as { code?: unknown }).code, (error as Error).message],
      ));
    }

    assert.deepEqual(rejected, failures.map(({ code, message }) => [code, message]));
    for (const { record } of failures) {
      assert.deepEqual(await built.records.get(record.id), await made.records.get(record.id), "the product still reads the factory's record");
      assert.deepEqual(await built.records.history({ id: record.id }), [], "the product wrote nothing under its id");
    }
    assert.deepEqual((await built.records.list("principle")).map((each) => each.id), failures.map(({ record }) => record.id).sort());
  });
});

test("1.65 · Adding to or removing from a list of a record a product only inherits from its factory writes the product's own copy holding the factory's entries with the change, leaving the factory's record as it was, and additions made at once from separate library instances are all kept", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const principle = (title: string) => made.knowledge.writeKnowledge("principle", { title, description: `${title}.`, statement: "Do it.", why: "It helps.", howToApply: "Do it." });
    const [first, second, third] = [await principle("Keep it small"), await principle("Test first"), await principle("Name things plainly")];
    const role = (title: string) => made.knowledge.writeKnowledge("agent", {
      title, description: "Builds.", oneLine: "Builds.", role: "Build.", outcome: "Built.", context: [first.id], tools: "All", workflow: "Build it.",
    });
    const [builder, reviewer, planner] = [await role("builder"), await role("reviewer"), await role("planner")];
    const check = await made.knowledge.writeKnowledge("check", { title: "Proxy assertion", description: "Proxies pass.", question: "Is any assertion a proxy?", enforces: [first.id, second.id] });
    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    await before.close();
    const built = await storytree.openProject(product);

    const added = await built.records.edit(builder.id, {}, { add: { context: [second.id] } });
    assert.deepEqual((added?.fields as { context?: string[] } | undefined)?.context, [first.id, second.id], "the copy holds the factory's entry and the added one");
    assert.deepEqual((await built.records.get(builder.id))?.fields, { ...builder.fields, context: [first.id, second.id] });
    assert.deepEqual((await built.records.history({ id: builder.id })).map((entry) => entry.action), ["created"], "it is the product's own copy");

    await built.records.edit(check.id, {}, { remove: { enforces: [first.id] }, add: { enforces: [third.id] } });
    assert.deepEqual((await built.records.get(check.id))?.fields, { ...check.fields, enforces: [second.id, third.id] });

    const opened: Awaited<ReturnType<typeof connect>>[] = [];
    const another = async () => {
      const other = await connect({ url: testServerUrl() });
      opened.push(other);
      return other.openProject(product);
    };
    try {
      await amid({ another }, reviewer.id, (one) => one.records.edit(reviewer.id, {}, { add: { context: [second.id] } }), [
        (two) => two.records.inOneWrite(() => two.records.edit(reviewer.id, {}, { add: { context: [third.id] } })),
      ]);

      const theirs = await another();
      const create = built.records.create.bind(built.records);
      built.records.create = (async (...given: Parameters<typeof create>) => {
        await theirs.records.edit(planner.id, {}, { add: { context: [third.id] } });
        return create(...given);
      }) as typeof create;
      const late = await built.records.edit(planner.id, {}, { add: { context: [second.id] } });
      assert.deepEqual((late?.fields as { context?: string[] } | undefined)?.context, [first.id, third.id, second.id], "an addition whose copy another instance made first is applied to that copy");
      assert.deepEqual((await theirs.records.get(planner.id))?.fields, { ...planner.fields, context: [first.id, third.id, second.id] });
      assert.deepEqual((await theirs.records.history({ id: planner.id })).map((entry) => entry.action), ["created", "updated"], "the other instance's copy came first");
    } finally {
      await Promise.all(opened.map((other) => other.close()));
    }
    const raced = (await built.records.get(reviewer.id))?.fields as { context?: string[] } | undefined;
    assert.deepEqual([...(raced?.context ?? [])].sort(), [first.id, second.id, third.id].sort(), "both additions are kept beside the factory's entry");

    for (const record of [builder, reviewer, planner, check]) {
      assert.deepEqual(await made.records.get(record.id), record, "the factory's record is as it was");
    }
  });
});

test("1.39 a product's inherited records are the factory's system records it reads and holds no record of its own for: its copies, shadows, retirements and the factory's memory left out (ADR-1040)", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const principle = (title: string, statement: string) => ({ title, description: `${title}.`, statement, why: "It helps.", howToApply: "Do it." });
    const read = await made.knowledge.writeKnowledge("principle", principle("Keep it small", "The factory's wording."));
    const shadowed = await made.knowledge.writeKnowledge("principle", principle("Name things plainly", "The factory's wording."));
    const edited = await made.knowledge.writeKnowledge("principle", principle("Test first", "The factory's wording."));
    const retired = await made.knowledge.writeKnowledge("principle", principle("Ship daily", "The factory's wording."));
    const check = await made.knowledge.writeKnowledge("check", { title: "Proxy assertion", description: "Proxies pass.", question: "Is any assertion a proxy?", enforces: [read.id] });
    await made.knowledge.recordDecision({ title: "The factory's decision", text: "Kept.", status: "accepted" });

    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    await before.knowledge.writeKnowledge("principle", principle("Name things plainly", "The product's own wording."));
    await before.close();
    const built = await storytree.openProject(product);
    await built.knowledge.editNote(edited.id, { statement: "The product's edit." });
    await built.records.retire(retired.id, "not part of this product");

    const inherited = async () => (await (built.records as InheritedRecords).inherited()).map((each) => each.id);
    assert.deepEqual(await inherited(), [read.id, check.id].sort());
    assert.ok(!(await inherited()).includes(shadowed.id), "the factory's record a product's own of that title shadows is not inherited");

    await made.knowledge.editNote(read.id, { statement: "The factory's new wording." });
    const [now] = (await (built.records as InheritedRecords).inherited()).filter((each) => each.id === read.id);
    assert.equal((now?.fields as { statement?: string } | undefined)?.statement, "The factory's new wording.");
  });
});

test("1.40 a project opened with system switches leaves each switched-off role, check and note out of its lists, selections and searches, a record's own title or id beating its group and a group beating all, while reading one by id still finds it and the plan stays whole (ADR-1092 D2)", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const principle = (title: string, statement: string) => ({ title, description: `${title}.`, statement, why: "It helps.", howToApply: "Do it." });
    const small = await made.knowledge.writeKnowledge("principle", principle("Keep it small", "The factory's wording."));
    await made.knowledge.writeKnowledge("principle", principle("Test first", "The factory's wording."));
    const check = await made.knowledge.writeKnowledge("check", { title: "Proxy assertion", description: "Proxies pass.", question: "Is any assertion a proxy?", enforces: [small.id] });
    const role = await made.knowledge.writeKnowledge("agent", {
      title: "builder", description: "Builds.", oneLine: "Builds.", role: "Build.", outcome: "Built.", context: [small.id], tools: "All", workflow: "Build it.",
    });
    await made.close();

    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    const own = await before.knowledge.writeKnowledge("principle", principle("Test first", "The product's own wording."));
    const plain = await before.knowledge.writeKnowledge("principle", principle("Name things plainly", "The product's own wording."));
    const story = await before.work.addStory({ title: "Play the game" });
    await before.close();

    const opened = (off: readonly string[], on: readonly string[] = []) => storytree.openProject(product, { system: { off, on } });
    const titles = async (project: Project, kind: "principle" | "agent" | "check") => (await project.records.list(kind)).map((each) => each.fields.title).sort();

    const bare = await opened(["all"]);
    for (const kind of ["principle", "agent", "check"] as const) assert.deepEqual(await titles(bare, kind), [], kind);
    assert.deepEqual(await bare.records.select("principle", ["statement"]), []);
    assert.deepEqual(await bare.knowledge.search("wording"), []);
    assert.equal((await bare.records.get(role.id))?.id, role.id, "a record switched off is still read by its id, as a link to it is followed");
    assert.deepEqual((await bare.records.list("story")).map((each) => each.id), [story.id], "the plan is never switched off");
    await bare.close();

    const some = await opened(["all"], ["notes", "builder"]);
    assert.deepEqual(await titles(some, "agent"), ["builder"], "a record's own title switched on beats all off");
    assert.deepEqual(await titles(some, "check"), []);
    assert.deepEqual(await titles(some, "principle"), ["Keep it small", "Name things plainly", "Test first"], "a group switched on beats all off");
    await some.close();

    const one = await opened(["notes", check.id], ["Test first"]);
    const shown = await one.records.list("principle");
    assert.deepEqual(shown.map((each) => [each.id, each.fields.statement]), [[own.id, "The product's own wording."]], "the product's own record is the one switched on, never the factory's it shadows");
    assert.deepEqual(await titles(one, "check"), [], "a record switched off by its id");
    assert.deepEqual(await titles(one, "agent"), ["builder"]);
    await one.close();

    const limited = await opened(["Keep it small"]);
    const first = await limited.records.list("principle", { limit: 1 });
    assert.deepEqual(first.map((each) => each.id), [[own.id, plain.id].sort()[0]], "a limit counts only what is shown");
    assert.deepEqual((await limited.records.select("principle", ["statement"], { limit: 5 })).map((each) => each.id).sort(), [own.id, plain.id].sort());
    assert.deepEqual(Object.keys((await limited.records.select("principle", ["statement"]))[0]!.fields), ["statement"], "a selection keeps only the fields asked for");
    await limited.close();
  });
});

test("1.42 a project opened with a plugin's kinds writes and reads them, its system switches and its factory beside; opened without them, a record of that kind reads dormant, as stored, in no list, and a write of it is refused (ADR-1178 D3)", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  const note = { kind: "voice.note", version: 1, fields: { type: "object", properties: { words: { type: "string" } }, required: ["words"] }, writers: ["storytree_voice"] };
  const voice = "voice.note" as RecordType;
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    await made.close();
    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    await before.close();

    const mounted = await storytree.openProject(product, { kinds: [note], system: { off: ["roles"], on: [] } });
    const written = await mounted.records.create(voice, { words: "park the globe idea" } as FieldsOf<RecordType>);
    assert.deepEqual(written.fields, { words: "park the globe idea" });
    const read = await mounted.records.get(written.id);
    assert.deepEqual([read?.fields, read?.dormant], [{ words: "park the globe idea" }, undefined], "read back live, not dormant");
    assert.deepEqual((await mounted.records.list(voice)).map((each) => each.id), [written.id]);
    await assert.rejects(mounted.records.create(voice, { said: "no words" } as FieldsOf<RecordType>), { name: "SchemaError" }, "fields outside the declared shape are refused");
    await mounted.close();

    const unmounted = await storytree.openProject(product);
    const stored = await unmounted.records.get(written.id);
    assert.deepEqual([stored?.fields, stored?.dormant], [{ words: "park the globe idea" }, true], "without the plugin it reads as stored, marked dormant");
    assert.deepEqual(await unmounted.records.list(voice), [], "and is in no list");
    await assert.rejects(unmounted.records.create(voice, { words: "another" } as FieldsOf<RecordType>), { name: "UnknownTypeError" });
    await unmounted.close();
  });
});

test("1.41 from a factory or any product naming it, a project reaches each library of that factory's circle by name, refuses one outside it, and lists the circle naming each project it cannot open (ADR-1348 D2)", async () => {
  const [factory, first, second, hidden, outside] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  const ours = [factory, first, second, hidden, outside];
  const reader = `${factory}-reader`;
  let opened: Storytree | undefined;
  try {
    await withStorytree(ours.map(databaseOf), async (storytree) => {
      const made = await storytree.openProject(factory);
      await made.lineage.markFactory();
      const role = await made.knowledge.writeKnowledge("principle", { title: "Keep it small", description: "Small.", statement: "Keep it small.", why: "It helps.", howToApply: "Do it." });
      const decisions: Record<string, string> = {};
      for (const name of [first, second, hidden]) {
        const product = await storytree.openProject(name);
        await product.lineage.recordFactory(factory);
        decisions[name] = (await product.knowledge.recordDecision({ title: `${name}'s own decision`, text: "Kept in the product.", status: "accepted" })).id;
      }
      await storytree.openProject(outside);

      const product = await made.reach(first);
      assert.equal(product.name, first);
      assert.equal(await made.reach(first), product, "a project reached again is the one opened before");
      assert.equal((await product.records.get(decisions[first]!))?.id, decisions[first], "the factory reads a product's own decision");
      assert.equal(await made.reach(factory), made, "its own name is itself");
      await assert.rejects(made.reach(outside), new RegExp(`"${outside}".*factory "${factory}"`, "s"));
      await assert.rejects(made.reach(uniqueProjectName()), /no project/);

      const note = { kind: "voice.note", version: 1, fields: { type: "object", properties: { words: { type: "string" } }, required: ["words"] }, writers: ["storytree_voice"] };
      const built = await storytree.openProject(second, { system: { off: [role.id], on: [] }, kinds: [note] });
      const theirs = await built.reach(factory);
      assert.equal((await theirs.records.get(role.id))?.id, role.id, "a switched-off note still reads by its id");
      assert.deepEqual(await theirs.records.list("principle"), [], "the factory reached reads with the product's switches");
      const sibling = await built.reach(first);
      assert.equal(((await sibling.records.get(decisions[first]!))?.fields as { title?: string } | undefined)?.title, `${first}'s own decision`);
      assert.deepEqual((await sibling.records.create("voice.note" as RecordType, { words: "a note" } as FieldsOf<RecordType>)).fields, { words: "a note" }, "and with its kinds");
      await assert.rejects(built.reach(outside), new RegExp(`"${outside}"`));
      await built.close();
      await assert.rejects(sibling.records.list("decision"), "what it reached is closed with it");
      await assert.rejects(theirs.records.list("decision"));

      const lost = new FactoryCircle(made, async () => {
        throw new ProjectGoneError("lost");
      }, async () => ["lost"]);
      assert.deepEqual(await lost.reachAll(), []);

      const alone = await storytree.openProject(outside);
      await assert.rejects(alone.reach(factory), /names no factory/);
      assert.deepEqual(await alone.reachAll(), []);

      await createReader(reader, databaseOf(factory));
      for (const name of [first, second, outside]) {
        await withTestClient((client) => client.query(`GRANT CONNECT ON DATABASE "${databaseOf(name)}" TO "${reader}"`));
        await withTestClient((client) => client.query(`GRANT USAGE ON SCHEMA public TO "${reader}"; GRANT SELECT ON library_meta, record, record_event TO "${reader}"`), databaseOf(name));
      }
      opened = await connect({ url: as(reader) });
      const reading = await opened.openProject(second);
      const circle = (await reading.reachAll()).filter(({ project }) => ours.includes(project));
      assert.deepEqual(circle.map(({ project, opened: library }) => [project, library?.name]), [[factory, factory], [first, first], [hidden, undefined]].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)));
      const unopened = circle.find(({ project }) => project === hidden);
      assert.match(unopened?.unopened ?? "", /permission denied/, "it says why it could not be opened");
    });
  } finally {
    await opened?.close();
    await dropTestRoles([reader]);
  }
});

test("1.56 a project deleted while a factory's circle is being listed is left out of the list, and one deleted while being reached by name is refused as gone, while one still on the server whose factory cannot be read is named with why (1.41)", async () => {
  const [factory, listedGone, reachedGone, denied, lost] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  const ours = [factory, listedGone, reachedGone, denied, lost];
  const reader = `${factory}-reader`;
  let reading: Storytree | undefined;
  let deleting: Storytree | undefined;
  let losing: Promise<void> | undefined;
  try {
    await withStorytree(ours.map(databaseOf), async (storytree) => {
      const made = await storytree.openProject(factory);
      await made.lineage.markFactory();
      for (const name of [listedGone, reachedGone, denied, lost]) await (await storytree.openProject(name)).lineage.recordFactory(factory);
      await createReader(reader, databaseOf(factory));
      await withTestClient((client) => client.query(`GRANT CONNECT ON DATABASE "${databaseOf(denied)}" TO "${reader}"`));
      await withTestClient((client) => client.query(`GRANT USAGE ON SCHEMA public TO "${reader}"; GRANT SELECT ON library_meta, record, record_event TO "${reader}"`), databaseOf(denied));
      reading = await connect({ url: as(reader) });
      deleting = await connect({ url: testServerUrl() });

      const loseTheNextRead = async (name: string): Promise<void> => {
        let locked = (): void => undefined;
        const held = new Promise<void>((resolve) => { locked = resolve; });
        losing = withTestClient(async (blocker) => {
          await blocker.query("BEGIN");
          await blocker.query("LOCK TABLE library_meta IN ACCESS EXCLUSIVE MODE");
          const { pid } = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!;
          locked();
          await waitUntil(async () => {
            await blocker.query("SELECT pg_stat_clear_snapshot()");
            const ended = await blocker.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))", [pid]);
            return ended.rows.length > 0;
          }, 5_000, "the factory read to be held, so its connection can be ended");
          await blocker.query("ROLLBACK");
        }, databaseOf(name));
        await Promise.race([held, losing]);
      };
      const circle = new FactoryCircle<Project>(made, async (name) => {
        const project = await (name === denied ? reading! : storytree).openProject(name, { create: false });
        if (name === listedGone || name === reachedGone) await deleting!.dropProject(name);
        if (name === denied) await withTestClient((client) => client.query(`REVOKE SELECT ON library_meta FROM "${reader}"`), databaseOf(denied));
        if (name === lost) await loseTheNextRead(name);
        return project;
      }, async () => (await storytree.listProjects()).filter((name) => ours.includes(name) && name !== reachedGone));

      const listed = await circle.reachAll();
      await losing;
      assert.deepEqual(
        listed.map(({ project, opened, unopened }) => [project, opened?.name, unopened]),
        [
          [denied, undefined, "permission denied for table library_meta"],
          [lost, undefined, "terminating connection due to administrator command"],
        ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
      );
      await assert.rejects(circle.reach(reachedGone), new ProjectGoneError(reachedGone));
    });
  } finally {
    await reading?.close();
    await deleting?.close();
    await dropTestRoles([reader]);
  }
});

const ASKING_WHETHER_A_FACTORY = /^SELECT key, value FROM library_meta/;

async function writeSystem(project: Project, note: string) {
  const principle = await project.knowledge.writeKnowledge("principle", { title: note, description: `${note}.`, statement: "Do it.", why: "It helps.", howToApply: "Do it." });
  const role = await project.knowledge.writeKnowledge("agent", {
    title: `${note} role`, description: "Builds.", oneLine: "Builds.", role: "Build.", outcome: "Built.", context: [principle.id], tools: "All", workflow: "Build it.",
  });
  const check = await project.knowledge.writeKnowledge("check", { title: `${note} check`, description: "Proxies pass.", question: "Is any assertion a proxy?", enforces: [principle.id] });
  return [principle, role, check] as const;
}

async function productOfFactory(storytree: Storytree, factory: string, product: string) {
  const made = await storytree.openProject(factory);
  await made.lineage.markFactory();
  const theirs = await writeSystem(made, "Keep it small");
  const unwanted = await made.knowledge.writeKnowledge("principle", { title: "Ship daily", description: "Ship daily.", statement: "Do it.", why: "It helps.", howToApply: "Do it." });
  await made.close();
  const built = await storytree.openProject(product);
  await built.lineage.recordFactory(factory);
  const own = await writeSystem(built, "Test first");
  await built.close();
  return { theirs, unwanted, own };
}

const idsOf = (records: readonly { readonly id: string }[]) => records.map((each) => each.id);
const listedIds = async (project: Project) => idsOf(await project.records.list(["agent", "check", "principle"]));

test("1.66 · a product project whose factory is deleted after the product opens it and before it is asked whether it is a factory opens with no factory, and reading its roles, notes and checks gives its own and none of the factory's; a factory still on the server that cannot be asked fails the open", async () => {
  const [factory, product, unreadable, stuck] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withStorytree([factory, product, unreadable, stuck].map(databaseOf), async (storytree) => {
    const { theirs, own } = await productOfFactory(storytree, factory, product);
    await productOfFactory(storytree, unreadable, stuck);

    await assert.rejects(
      beforeQuery(databaseOf(unreadable), { query: ASKING_WHETHER_A_FACTORY }, () => withTestClient((client) => client.query("ALTER TABLE library_meta RENAME TO library_meta_moved"), databaseOf(unreadable)), () => storytree.openProject(stuck)),
      /relation "library_meta" does not exist/,
    );

    const built = await beforeQuery(databaseOf(factory), { query: ASKING_WHETHER_A_FACTORY }, (pool) => deleteDatabaseUnder(databaseOf(factory), pool), () => storytree.openProject(product));

    assert.equal(built.factory, undefined);
    assert.deepEqual(await listedIds(built), idsOf(own).sort());
    for (const record of theirs) assert.equal(await built.records.get(record.id), null);
    for (const record of own) assert.deepEqual(await built.records.get(record.id), record);
  });
});

test("1.66 · a product project already open whose factory is then deleted reads its own roles, notes and checks and none of the factory's, whether listed, selected, inherited or got, one it had retired still reading as nothing, and retiring a record only the factory held does nothing; a factory still on the server that cannot be read is an error to each", async () => {
  const [factory, product, unreadable, stuck] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withStorytree([factory, product, unreadable, stuck].map(databaseOf), async (storytree) => {
    const { theirs, unwanted, own } = await productOfFactory(storytree, factory, product);
    const kept = await productOfFactory(storytree, unreadable, stuck);
    const built = await storytree.openProject(product);
    const blocked = await storytree.openProject(stuck);
    const selected = async (project: Project) => (await project.records.select("principle", ["title"])).map((each) => [each.id, each.fields.title]);
    const inherited = async (project: Project) => idsOf(await (project.records as InheritedRecords).inherited());
    await built.records.retire(unwanted.id, "not part of this product");
    assert.equal(await built.records.get(unwanted.id), null);
    assert.deepEqual(await listedIds(built), [...idsOf(theirs), ...idsOf(own)].sort(), "while its factory stands, the product reads it");

    await withTestClient((client) => client.query("ALTER TABLE record RENAME TO record_moved"), databaseOf(unreadable));
    const refused = /relation "record" does not exist/;
    await assert.rejects(listedIds(blocked), refused);
    await assert.rejects(selected(blocked), refused);
    await assert.rejects(inherited(blocked), refused);
    await assert.rejects(blocked.records.get(kept.theirs[0].id), refused);
    await assert.rejects(blocked.records.retire(kept.theirs[0].id, "not part of this product"), refused);

    await deleteDatabaseUnder(databaseOf(factory), built.factory!.pool);
    assert.deepEqual(await listedIds(built), idsOf(own).sort());
    assert.deepEqual(await selected(built), [[own[0].id, "Test first"]]);
    assert.deepEqual(await inherited(built), []);
    for (const record of theirs) assert.equal(await built.records.get(record.id), null);
    assert.equal(await built.records.get(unwanted.id), null);
    for (const record of own) assert.deepEqual(await built.records.get(record.id), record);
    await built.records.retire(theirs[0].id, "not part of this product");
    assert.deepEqual(await built.records.history({ id: theirs[0].id }), []);
  });
});

test("2.37 · in a product that has a factory, one write that read nothing is refused setting whole a list on the product's own record or on one it inherits, naming the record and field and writing nothing; after a get of the record in that write, the list is set", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withStorytree([databaseOf(factory), databaseOf(product)], async (storytree) => {
    const made = await storytree.openProject(factory);
    await made.lineage.markFactory();
    const role = (title: string) => ({ title, description: "Builds.", oneLine: "Builds.", role: "Build.", outcome: "Built.", context: ["principle_000000000001"], tools: "All", workflow: "Build it." });
    const inherited = await made.records.create("agent", role("builder"));
    const before = await storytree.openProject(product);
    await before.lineage.recordFactory(factory);
    await before.close();
    const built = await storytree.openProject(product);
    const own = await built.records.create("agent", role("reviewer"));
    const set = { context: ["principle_000000000002"] };

    for (const [whose, record, stored] of [["the product's own", own, ["created"]], ["inherited from the factory", inherited, []]] as const) {
      await assert.rejects(
        built.records.inOneWrite(() => built.records.edit(record.id, set)),
        (error: unknown) => error instanceof Error && error.message.includes(record.id) && error.message.includes("context"),
        `a record ${whose}, read by no one in the write`,
      );
      assert.deepEqual((await built.records.get(record.id))?.fields, record.fields, `a record ${whose} is as it was`);
      assert.deepEqual((await built.records.history({ id: record.id })).map((entry) => entry.action), stored, "nothing was written");

      await built.records.inOneWrite(async () => {
        await built.records.get(record.id);
        await built.records.edit(record.id, set);
      });
      assert.deepEqual((await built.records.get(record.id))?.fields, { ...record.fields, ...set }, `a record ${whose}, read in the write`);
    }
    assert.deepEqual(await made.records.get(inherited.id), inherited, "the factory's record is as it was");
  });
});
