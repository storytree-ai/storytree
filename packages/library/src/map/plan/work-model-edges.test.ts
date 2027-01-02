import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Knowledge } from "../../knowledge/index.js";
import { supersede } from "../../knowledge/decisions/supersede.js";
import { LIBRARY_SCHEMA } from "../../project/index.js";
import { MemoryTransactions, SchemaError, SchemaRecords, type SchemaRecord } from "../../records/index.js";
import { withLibrary } from "../../testing/pg.js";
import { withLibrary as withBackend } from "../../testing/with-library.js";
import { WorkModel, type PluginPlan } from "./index.js";
import { BACKENDS, dependencyLoop, laterThan, missingReference, NO_CAPABILITY, schemaError, untyped } from "./testing/work-model.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("4.62 an edge planned while the pending changes retire its reverse edge is written, the reverse edge left live; a loop through an edge not retired is refused, with nothing written", () => withBackend(backend, async ({ work, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const a = await work.addCapability({ title: "A", story: story.id });
    const b = await work.addCapability({ title: "B", story: story.id });
    const ab = await work.addEdge({ from: a.id, to: b.id });
    const retireAb = [{ record: ab.id, type: "edge" as const, base: 0, retire: "B depends on A instead" }];

    await assert.rejects(work.addEdge({ from: b.id, to: a.id }), dependencyLoop([b.id, a.id, b.id]), "with no pending retire, B → A closes a loop");
    const ba = await work.addEdge({ from: b.id, to: a.id }, { pending: retireAb });
    assert.deepEqual((await transactions.get(ba.id))?.fields, { from: b.id, to: a.id }, "B → A is written");
    assert.deepEqual(await work.dependsOn(b.id), [a.id]);
    assert.deepEqual(await work.dependsOn(a.id), [b.id], "the retire is only pending: A → B stays live");

    const p = await work.addCapability({ title: "P", story: story.id });
    const q = await work.addCapability({ title: "Q", story: story.id });
    const r = await work.addCapability({ title: "R", story: story.id });
    const pq = await work.addEdge({ from: p.id, to: q.id });
    const pr = await work.addEdge({ from: p.id, to: r.id });
    await work.addEdge({ from: r.id, to: q.id });
    const retirePq = [{ record: pq.id, type: "edge" as const, base: 0, retire: "Q depends on P instead" }];
    const retirePr = [{ record: pr.id, type: "edge" as const, base: 0, retire: "P no longer reads R" }];
    const editPq = [{ record: pq.id, type: "edge" as const, base: 0, before: {}, after: { description: "Reads Q's answer" } }];
    const before = await transactions.history();
    await assert.rejects(work.addEdge({ from: q.id, to: p.id }, { pending: retirePq }), dependencyLoop([q.id, p.id, r.id, q.id]), "Q → P → R → Q is a loop the retire of P → Q leaves");
    await assert.rejects(work.addEdge({ from: q.id, to: p.id }, { pending: retirePr }), dependencyLoop([q.id, p.id, q.id]), "another edge's retire leaves P → Q live");
    await assert.rejects(work.addEdge({ from: q.id, to: p.id }, { pending: [...editPq, ...retirePr] }), dependencyLoop([q.id, p.id, q.id]), "a pending edit of P → Q is no retire");
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");
  }));

  test("4.25 importPluginPlan writes a plugin's story, capabilities and contracts from its plan, adopting a live story the first time; a later import matches capabilities by number and contracts by theirs, edits what changed, adds what is new and retires what the plan no longer holds, keeping ids", () => withBackend(backend, async ({ work, records }) => {
    const voice = await work.addStory({ title: "Voice", description: "old" });
    const address = await work.addCapability({ title: "1 · The address", story: voice.id, proposed: false });
    const notFound = await work.addContract({ title: "1.1 · A wrong path is answered 404", capability: address.id });
    const speech = await work.addCapability({ title: "2 · Speech", story: voice.id });
    const spoken = await work.addContract({ title: "2.1 · Speaks", capability: speech.id });
    const other = await work.addStory({ title: "Desktop app" });

    const first = await work.importPluginPlan("voice", {
      story: { title: "Voice", description: "Talk to storytree by voice" },
      capabilities: [
        { title: "1 · The address", proposed: false, contracts: [{ title: "1.1 · A wrong path is answered 404" }, { title: "1.2 · A wrong method is answered 405" }] },
        { title: "2 · Speech", proposed: true, contracts: [{ title: "2.1 · Speaks" }] },
      ],
    }, { adopt: voice.id });
    assert.equal(first.story, voice.id, "the live story is adopted, keeping its id");
    assert.equal(first.added.length, 1);
    assert.deepEqual(first.edited, [voice.id], "only the story's description changed");
    assert.deepEqual(first.retired, []);
    assert.deepEqual(new Set(first.kept), new Set([address.id, notFound.id, speech.id, spoken.id]));
    assert.deepEqual((await records.get(voice.id))?.fields, { title: "Voice", description: "Talk to storytree by voice", plugin: "voice" });
    const added = (await records.get(first.added[0]!)) as SchemaRecord<"contract">;
    assert.deepEqual(added.fields, { title: "1.2 · A wrong method is answered 405", capability: address.id });

    const again = await work.importPluginPlan("voice", {
      story: { title: "Voice", description: "Talk to storytree by voice" },
      capabilities: [{ title: "1 · The address and its guards", proposed: false, contracts: [{ title: "1.1 · A wrong path is answered 404, with no body" }] }],
    });
    assert.equal(again.story, voice.id, "the plugin's story is found by its plugin");
    assert.deepEqual(again.added, []);
    assert.deepEqual(new Set(again.edited), new Set([address.id, notFound.id]));
    assert.deepEqual(new Set(again.retired), new Set([first.added[0], speech.id, spoken.id]), "what the plan no longer holds is retired, a capability's contracts with it");
    assert.equal(((await records.get(notFound.id)) as SchemaRecord<"contract">).fields.title, "1.1 · A wrong path is answered 404, with no body", "a contract keeps its id across an edit");
    assert.deepEqual(new Map((await work.projectTree()).stories.map(({ id, plugin }) => [id, plugin])), new Map([[voice.id, "voice"], [other.id, undefined]]), "the plan's tree says whose plan a story is");

    const fresh = await work.importPluginPlan("notes", { story: { title: "Notes" }, capabilities: [{ title: "1 · Taking a note", contracts: [{ title: "1.1 · A note is kept" }] }] });
    const made = (await records.get(fresh.story)) as SchemaRecord<"story">;
    assert.deepEqual(made.fields, { title: "Notes", plugin: "notes" }, "with no story to adopt, the plugin's story is made");
    assert.equal(fresh.added.length, 3);
  }));

  test("4.26 a plugin's story, its capabilities and its contracts are refused every plan edit (story, capability, proposed flag, contract), each naming the plugin's plan; nothing is written", () => withBackend(backend, async ({ work, transactions }) => {
    const { story } = await work.importPluginPlan("voice", { story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: [{ title: "1.1 · A wrong path is answered 404" }] }] });
    const { stories } = await work.projectTree();
    const capability = stories.find(({ id }) => id === story)!.capabilities[0]!;
    const promise = capability.contracts[0]!;
    const before = await transactions.history();
    const naming = (error: unknown) => {
      assert.ok(error instanceof SchemaError, String(error));
      assert.match(error.message, /voice's plan/);
      return true;
    };
    await assert.rejects(work.editStory(story, { title: "Talk" }), naming);
    await assert.rejects(work.addCapability({ title: "2 · Speech", story }), naming);
    await assert.rejects(work.editCapability(capability.id, { title: "1 · An address" }), naming);
    await assert.rejects(work.setProposed(capability.id, false), naming);
    await assert.rejects(work.addContract({ title: "1.2 · A wrong method", capability: capability.id }), naming);
    await assert.rejects(work.editContract(promise.id, { title: "1.1 · Not found" }), naming);
    const elsewhere = await work.addStory({ title: "Desktop" });
    const outside = await work.addCapability({ title: "1 · Window", story: elsewhere.id });
    await assert.rejects(work.editCapability(outside.id, { story }), naming, "nor is a capability moved into it");
    assert.deepEqual((await transactions.history()).slice(0, before.length), before);
    assert.equal((await transactions.history()).length, before.length + 2, "only the two writes outside the plugin's story were made");
  }));

  test("4.27 a plugin plan with a capability or contract carrying no number, a number twice, or a contract numbered under another capability is refused, as is adopting an imported story or another plugin's, with nothing written", () => withBackend(backend, async ({ work, transactions }) => {
    const mine = await work.addStory({ title: "Voice" });
    const { added: [mapped] } = await work.mapStories("/code/shop", [{ package: ".", title: "shop", folders: ["."] }]);
    const { story: theirs } = await work.importPluginPlan("notes", { story: { title: "Notes" }, capabilities: [] });
    const before = await transactions.history();
    const bad = [
      [{ title: "The address", contracts: [] }],
      [{ title: "1 · The address", contracts: [{ title: "A wrong path" }] }],
      [{ title: "1 · The address", contracts: [] }, { title: "1 · Again", contracts: [] }],
      [{ title: "1 · The address", contracts: [{ title: "1.1 · One" }, { title: "1.1 · Two" }] }],
      [{ title: "1 · The address", contracts: [{ title: "2.1 · Elsewhere" }] }],
    ];
    for (const capabilities of bad) {
      await assert.rejects(work.importPluginPlan("voice", { story: { title: "Voice" }, capabilities }, { adopt: mine.id }), SchemaError, JSON.stringify(capabilities));
    }
    await assert.rejects(work.importPluginPlan("voice", { story: { title: "Voice" }, capabilities: [] }, { adopt: mapped!.id }), SchemaError, "an imported story is its import's");
    await assert.rejects(work.importPluginPlan("voice", { story: { title: "Voice" }, capabilities: [] }, { adopt: theirs }), SchemaError, "another plugin's story is its own");
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("4.38 an edge joins two live capabilities of one story and the dependent's dependsOn reads it: a same-story id in dependsOn becomes an edge and only another story's ids are stored; an edge across stories, to itself, twice, to no live capability or closing a loop is refused, with nothing written", () => withBackend(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const elsewhere = await work.addStory({ title: "Mail" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const mailer = await work.addCapability({ title: "Mailer", story: elsewhere.id });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id, dependsOn: [form.id, mailer.id] });
    assert.deepEqual(link.fields.dependsOn, [form.id, mailer.id], "the capability reads both of its links");
    assert.deepEqual((await transactions.get(link.id))?.fields.dependsOn, [mailer.id], "only the other story's id is stored on it");
    const edges = await records.list("edge");
    assert.deepEqual(edges.map(({ fields }) => fields), [{ from: link.id, to: form.id }], "its own story's link is an edge, holding no contracts");
    assert.deepEqual(await work.dependsOn(link.id), [form.id, mailer.id]);
    const tree = await work.projectTree();
    const signUp = tree.stories.find(({ id }) => id === story.id)!;
    assert.deepEqual(signUp.capabilities.find(({ id }) => id === link.id)?.dependsOn, [form.id, mailer.id], "the tree's dependsOn reads the edge, then the stored id");
    assert.deepEqual(signUp.edges, [{ id: edges[0]!.id, from: link.id, to: form.id, contracts: [] }]);
    assert.equal(tree.stories.find(({ id }) => id === elsewhere.id)?.edges, undefined, "a story with no edges lists none");

    const welcome = await work.addCapability({ title: "Welcome email", story: story.id });
    const direct = await work.addEdge({ from: welcome.id, to: link.id, description: "Sent once the link is used" });
    assert.deepEqual(await work.dependsOn(welcome.id), [link.id]);
    assert.equal((await work.editEdge(direct.id, { description: "Sent after the link" }))?.fields.description, "Sent after the link");

    const dropped = await records.create("capability", { title: "9 · Dropped", story: story.id, proposed: true });
    await records.retire(dropped.id, "gone");
    const beforeRefusals = await transactions.history();
    await assert.rejects(work.addEdge({ from: link.id, to: mailer.id }), schemaError("edge", ["to"]), "an edge across stories is refused");
    await assert.rejects(work.addEdge({ from: form.id, to: form.id }), schemaError("edge", ["to"]), "an edge to itself is refused");
    await assert.rejects(work.addEdge({ from: link.id, to: form.id }), schemaError("edge", ["to"]), "an edge the story has is refused");
    await assert.rejects(work.addEdge({ from: form.id, to: dropped.id }), missingReference("to", dropped.id));
    await assert.rejects(work.addEdge({ from: NO_CAPABILITY, to: form.id }), missingReference("from", NO_CAPABILITY));
    await assert.rejects(work.addEdge({ from: form.id, to: welcome.id }), dependencyLoop([form.id, welcome.id, link.id, form.id]), "form → welcome → link → form");
    await assert.rejects(work.editCapability(form.id, { dependsOn: [welcome.id] }), dependencyLoop([form.id, welcome.id, link.id, form.id]), "the loop check reads edges");
    await assert.rejects(work.editEdge(direct.id, untyped({ to: form.id })), schemaError("edge", ["to"]), "an edge keeps its two capabilities");
    assert.deepEqual(await transactions.history(), beforeRefusals, "none of them wrote anything");

    const captcha = await work.addCapability({ title: "Captcha", story: story.id });
    const edited = await work.editCapability(link.id, { dependsOn: [mailer.id, captcha.id] }, { read: { dependsOn: [form.id, mailer.id] } });
    assert.deepEqual(edited?.fields.dependsOn, [captcha.id, mailer.id], "edges read first, then the stored ids");
    assert.deepEqual((await records.list("edge")).filter(({ fields }) => fields.from === link.id).map(({ fields }) => fields.to), [captcha.id], "the edge to the form is retired");
  }));

  test("4.39 an edge holds its own contracts: one added to an edge keeps a number given, a number another live contract of its story carries is refused, and one given none gets its dependent capability's next free number, past every number the story's contracts carry, which that capability never gives again; the tree lists it under the story's edge, never among either capability's contracts", () => withBackend(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const own = await work.addContract({ title: "Rejects a bad email", capability: form.id });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id, dependsOn: [form.id] });
    const edge = (await records.list("edge"))[0]!;

    const loose = await work.addContract({ title: "The link reads the form's address", edge: edge.id });
    await laterThan(loose);
    assert.equal(loose.fields.title, "2.1 · The link reads the form's address", "its dependent capability's next free number");
    const numbered = await work.addContract({ title: "1.7 The address arrives checked", edge: edge.id });
    assert.equal(numbered.fields.title, "1.7 · The address arrives checked", "a number given is kept, written with its separator");

    const before = await transactions.history();
    await assert.rejects(work.addContract({ title: "1.1 · Taken by the form", edge: edge.id }), schemaError("contract", ["title"]), "a number a capability's contract in the story carries");
    await assert.rejects(work.addContract({ title: "1.7 · Taken by the edge", edge: edge.id }), schemaError("contract", ["title"]), "a number another edge contract carries");
    await assert.rejects(work.addContract({ title: "Nowhere", edge: "edge_000000000000" }), missingReference("edge", "edge_000000000000"));
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    const tree = await work.projectTree();
    const node = tree.stories[0]!;
    assert.deepEqual(new Map(node.capabilities.map(({ id, contracts }) => [id, contracts.map((contract) => contract.id)])), new Map([[form.id, [own.id]], [link.id, []]]), "each capability's own contracts are unchanged");
    assert.deepEqual(node.edges?.[0]?.contracts.map(({ id }) => id), [loose.id, numbered.id]);

    const moved = await work.editContract(own.id, { edge: edge.id });
    assert.deepEqual(moved?.fields, { title: "1.1 · Rejects a bad email", edge: edge.id }, "it leaves its capability");
    const back = await work.editContract(own.id, { capability: form.id });
    assert.deepEqual(back?.fields, { title: "1.1 · Rejects a bad email", capability: form.id }, "it leaves the edge");

    const shop = await work.addStory({ title: "Shopper checks out" });
    const cart = await work.addCapability({ title: "1 · Cart", story: shop.id });
    const pay = await work.addCapability({ title: "2 · Payment", story: shop.id, dependsOn: [cart.id] });
    const charged = await work.addContract({ title: "Charges the card", capability: pay.id });
    const kept = await work.addContract({ title: "Keeps the basket", capability: cart.id });
    const reads = (await records.list("edge")).find(({ fields }) => fields.from === pay.id)!;
    const across = await work.addContract({ title: "Payment reads the cart's total", edge: reads.id }, { testedNumbers: ["2.2"] });
    assert.equal(across.fields.title, "2.3 · Payment reads the cart's total", "past the dependent's contracts and its tests");
    await work.editContract(kept.id, { edge: reads.id });
    assert.equal((await work.addContract({ title: "Empties itself", capability: cart.id })).fields.title, "1.2 · Empties itself", "a number moved onto an edge is not given again");
    assert.equal((await work.addContract({ title: "Refunds the card", capability: pay.id })).fields.title, "2.4 · Refunds the card", "nor is one an edge contract was given");
    assert.equal(charged.fields.title, "2.1 · Charges the card");
  }));

  test("4.40 moving a capability to another story turns its edges and its dependents' edges to it into stored dependsOn ids, and stored ids of its new story into edges; a dependsOn edit or move that would drop an edge holding contracts is refused, with nothing written", () => withBackend(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const mail = await work.addStory({ title: "Mail" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const sender = await work.addCapability({ title: "Sender", story: mail.id });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id, dependsOn: [form.id, sender.id] });
    const welcome = await work.addCapability({ title: "Welcome email", story: story.id, dependsOn: [link.id] });

    await work.editCapability(link.id, { story: mail.id });
    assert.deepEqual(new Set(await work.dependsOn(link.id)), new Set([form.id, sender.id]), "its links read the same");
    assert.deepEqual(await work.dependsOn(welcome.id), [link.id], "and so does its dependent's");
    const edges = () => records.list("edge").then((all) => all.map(({ fields }) => [fields.from, fields.to]));
    assert.deepEqual(await edges(), [[link.id, sender.id]], "only the link to its new story's capability is an edge");
    assert.deepEqual((await transactions.get(link.id))?.fields.dependsOn, [form.id], "the form, now another story's, is stored");
    assert.deepEqual((await transactions.get(welcome.id))?.fields.dependsOn, [link.id], "the dependent stores its link, now across stories");

    const edge = (await records.list("edge"))[0]!;
    await work.addContract({ title: "The sender takes the link", edge: edge.id });
    const before = await transactions.history();
    await assert.rejects(work.editCapability(link.id, { dependsOn: [form.id] }, { read: { dependsOn: await work.dependsOn(link.id) } }), schemaError("capability", ["dependsOn"]), "dropping the edge would lose its contract");
    await assert.rejects(work.editCapability(link.id, { story: story.id }), schemaError("capability", ["dependsOn"]), "so would moving it out of the edge's story");
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("4.41 moveDependsOnToEdges moves every stored same-story dependsOn id onto an edge with no contracts, leaving another story's ids stored, and every capability's dependsOn reads back the same ids; a second run writes nothing", () => withBackend(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const mail = await work.addStory({ title: "Mail" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const sender = await work.addCapability({ title: "Sender", story: mail.id });
    const link = await records.create("capability", { title: "2 · Confirmation link", story: story.id, proposed: true, dependsOn: [sender.id, form.id] });
    const lone = await records.create("capability", { title: "2 · Bounce handling", story: mail.id, proposed: true, dependsOn: [form.id] });
    const faces = async () => Object.fromEntries(await Promise.all([form, sender, link, lone].map(async ({ id }) => [id, new Set(await work.dependsOn(id))])));
    const read = await faces();
    assert.deepEqual(read[link.id], new Set([sender.id, form.id]), "a stored same-story id counts before it is moved");

    const moved = await work.moveDependsOnToEdges();
    assert.deepEqual(moved.capabilities, [link.id]);
    assert.equal(moved.edges.length, 1);
    assert.deepEqual((await records.get(moved.edges[0]!))?.fields, { from: link.id, to: form.id });
    assert.deepEqual((await transactions.get(link.id))?.fields.dependsOn, [sender.id], "another story's id stays stored");
    assert.deepEqual((await transactions.get(lone.id))?.fields.dependsOn, [form.id], "a capability with only another story's ids is untouched");
    assert.deepEqual(await faces(), read, "every capability's dependsOn reads back the same ids");

    const before = await transactions.history();
    assert.deepEqual(await work.moveDependsOnToEdges(), { edges: [], capabilities: [] });
    assert.deepEqual(await transactions.history(), before, "a second run writes nothing");
  }));

  test("4.42 importPluginPlan writes a plan capability's same-story dependsOn as edges and another story's as stored ids; a re-import naming the same ids writes nothing", () => withBackend(backend, async ({ work, records, transactions }) => {
    const other = await work.addStory({ title: "Desktop app" });
    const window = await work.addCapability({ title: "Window", story: other.id });
    const first = await work.importPluginPlan("voice", { story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: [] }] });
    const address = first.added.find((id) => id.startsWith("capability_"))!;
    const plan = {
      story: { title: "Voice" },
      capabilities: [
        { title: "1 · The address", contracts: [] },
        { title: "2 · Speech", dependsOn: [address, window.id], contracts: [] },
      ],
    };
    const second = await work.importPluginPlan("voice", plan);
    const speech = second.added.find((id) => id.startsWith("capability_"))!;
    assert.deepEqual(await work.dependsOn(speech), [address, window.id]);
    assert.deepEqual((await transactions.get(speech))?.fields.dependsOn, [window.id], "another story's id is stored");
    assert.deepEqual((await records.list("edge")).map(({ fields }) => fields), [{ from: speech, to: address }], "the plugin's own capability is an edge");

    const before = await transactions.history();
    const third = await work.importPluginPlan("voice", plan);
    assert.deepEqual(third.edited, []);
    assert.deepEqual(await transactions.history(), before, "a re-import naming the same ids writes nothing");

    const fourth = await work.importPluginPlan("voice", { ...plan, capabilities: [plan.capabilities[0]!, { ...plan.capabilities[1]!, dependsOn: [window.id] }] });
    assert.deepEqual(fourth.edited, [speech]);
    assert.deepEqual(await work.dependsOn(speech), [window.id], "the edge the plan no longer names is gone");
    await assert.rejects(work.addEdge({ from: speech, to: address }), schemaError("edge", ["from"]), "an edge on a plugin's story is its plan's to write");
  }));

  test("4.42 a re-import dropping another story's id from a plan capability's dependsOn removes it from the stored ids, keeping the other story's ids and the same-story edge the plan still names", () => withBackend(backend, async ({ work, records, transactions }) => {
    const other = await work.addStory({ title: "Desktop app" });
    const window = await work.addCapability({ title: "Window", story: other.id });
    const tray = await work.addCapability({ title: "Tray", story: other.id });
    const first = await work.importPluginPlan("voice", { story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: [] }] });
    const address = first.added.find((id) => id.startsWith("capability_"))!;
    const plan = (dependsOn: string[]): PluginPlan => ({ story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: [] }, { title: "2 · Speech", dependsOn, contracts: [] }] });
    const second = await work.importPluginPlan("voice", plan([address, window.id, tray.id]));
    const speech = second.added.find((id) => id.startsWith("capability_"))!;
    assert.deepEqual((await transactions.get(speech))?.fields.dependsOn, [window.id, tray.id]);

    const third = await work.importPluginPlan("voice", plan([address, tray.id]));
    assert.deepEqual(third.edited, [speech]);
    assert.deepEqual((await transactions.get(speech))?.fields.dependsOn, [tray.id], "the dropped id is gone from the stored ids and the other stays");
    assert.deepEqual(await work.dependsOn(speech), [address, tray.id]);
    assert.deepEqual((await records.list("edge")).map(({ fields }) => fields), [{ from: speech, to: address }]);
  }));

  test("4.43 importPluginPlan given the numbers its plan's source ever held retires only a live capability or contract among them; any other (one another lane landed after the source was cut) stays live with its id and is reported left, not retired", () => withBackend(backend, async ({ work, records }) => {
    const plan = (capabilities: PluginPlan["capabilities"]): PluginPlan => ({ story: { title: "Voice" }, capabilities });
    const address = { title: "1 · The address", contracts: [{ title: "1.1 · A wrong path is answered 404" }, { title: "1.2 · A wrong method is answered 405" }] };
    const first = await work.importPluginPlan("voice", plan([address, { title: "2 · Speech", contracts: [{ title: "2.1 · Speaks" }] }]));
    const ids = async () => new Map((await work.projectTree()).stories.find(({ id }) => id === first.story)!.capabilities.flatMap((capability) => [[capability.title, capability.id], ...capability.contracts.map((contract) => [contract.title, contract.id] as const)]));
    const landed = await ids();

    const stale = await work.importPluginPlan("voice", plan([{ title: "1 · The address", contracts: [{ title: "1.1 · A wrong path is answered 404" }] }]), { held: { capabilities: [1], contracts: ["1.1", "1.3"] } });
    assert.deepEqual(stale.retired, [], "nothing the source never held is retired");
    assert.deepEqual(new Set(stale.left), new Set([landed.get("1.2 · A wrong method is answered 405"), landed.get("2 · Speech"), landed.get("2.1 · Speaks")]), "another lane's capability and contracts are left, and said");
    assert.deepEqual(await ids(), landed, "they stay live under their ids");

    const removed = await work.importPluginPlan("voice", plan([{ title: "1 · The address", contracts: [{ title: "1.1 · A wrong path is answered 404" }] }]), { held: { capabilities: [1, 2], contracts: ["1.1", "1.2", "2.1"] } });
    assert.deepEqual(new Set(removed.retired), new Set([landed.get("1.2 · A wrong method is answered 405"), landed.get("2 · Speech"), landed.get("2.1 · Speaks")]), "what the source's own history held and dropped is retired");
    assert.deepEqual(removed.left, []);
    assert.equal(await records.get(landed.get("2 · Speech")!), null);
  }));

  test("4.44 importPluginPlan given the versions of its plan its source ever held edits a kept record's field only from a value one of them held; a field another lane changed since the source was cut stays as it stands and the record is reported stood", () => withBackend(backend, async ({ work, records }) => {
    const plan = (capability: string, contract: string): PluginPlan => ({ story: { title: "Voice" }, capabilities: [{ title: "1 · The address", description: capability, contracts: [{ title: "1.1 · A wrong path is answered 404", description: contract }] }] });
    const cut = plan("Where it listens.", "Any path it does not serve.");
    const first = await work.importPluginPlan("voice", cut);
    const [capability, contract] = [first.added.find((id) => id.startsWith("capability_"))!, first.added.find((id) => id.startsWith("contract_"))!];
    const held = (...versions: PluginPlan[]) => ({ held: { capabilities: [1], contracts: ["1.1"], versions } });
    const landed = plan("The port and path it listens on.", "Any path outside its routes.");
    await work.importPluginPlan("voice", landed, held(cut, landed));

    const stale = await work.importPluginPlan("voice", plan("Where it listens.", "A path it never serves."), held(cut, plan("Where it listens.", "A path it never serves.")));
    assert.deepEqual(stale.edited, [], "nothing another lane changed is written back");
    assert.deepEqual(new Set(stale.stood), new Set([capability, contract]), "each is said");
    assert.equal(((await records.get(capability))?.fields as { description?: string } | undefined)?.description, "The port and path it listens on.");
    assert.equal(((await records.get(contract))?.fields as { description?: string } | undefined)?.description, "Any path outside its routes.");

    const merged = await work.importPluginPlan("voice", plan("The port and path it listens on.", "A path it never serves."), held(cut, landed, plan("The port and path it listens on.", "A path it never serves.")));
    assert.deepEqual(merged.edited, [contract]);
    assert.deepEqual(merged.stood, []);
    assert.equal(((await records.get(contract))?.fields as { description?: string } | undefined)?.description, "A path it never serves.");
  }));

  test("4.51 importPluginPlan given the versions its source held retires a live capability or contract under a held number only when its title is one that source held there; another lane's record under a number the source once held and renumbered stays live and is reported left", () => withBackend(backend, async ({ work, records }) => {
    const plan = (capabilities: PluginPlan["capabilities"]): PluginPlan => ({ story: { title: "Voice" }, capabilities });
    const address = (...contracts: string[]) => ({ title: "1 · The address", contracts: [{ title: "1.1 · A wrong path is answered 404" }, ...contracts.map((title) => ({ title }))] });
    const cut = plan([address()]);
    await work.importPluginPlan("voice", cut);
    const a = plan([address("1.2 · A wrong method is answered 405"), { title: "2 · Speech", contracts: [{ title: "2.1 · Speaks" }] }]);
    const theirs = await work.importPluginPlan("voice", a, { held: { capabilities: [1, 2], contracts: ["1.1", "1.2", "2.1"], versions: [cut, a] } });
    const b = (contract: string, capability: string) => plan([address(`${contract} · A slow request is cut off`), { title: `${capability} · Listening`, contracts: [{ title: `${capability}.1 · Hears` }] }]);
    const mine = await work.importPluginPlan("voice", b("1.3", "3"), { held: { capabilities: [1, 2, 3], contracts: ["1.1", "1.2", "1.3", "2.1", "3.1"], versions: [cut, b("1.2", "2"), b("1.3", "3")] } });
    assert.deepEqual(mine.retired, [], "nothing of lane A's is retired under a number lane B's folder once held");
    assert.deepEqual(new Set(mine.left), new Set(theirs.added.filter((id) => !id.startsWith("story_"))), "lane A's contract and capability are left, and said");
    for (const id of theirs.added) assert.notEqual(await records.get(id), null, `${id} stays live`);
  }));

  test("4.64 importPluginPlan retiring a capability carries each live decision front-covering it onto the plugin's story and reports it edited, so that decision can still be superseded", () => withBackend(backend, async ({ work, records, transactions }) => {
    const plan = (capabilities: PluginPlan["capabilities"]): PluginPlan => ({ story: { title: "Voice" }, capabilities });
    const first = await work.importPluginPlan("voice", plan([{ title: "1 · The address", contracts: [] }, { title: "2 · Speech", contracts: [] }]));
    const capabilities = (await work.projectTree()).stories.find(({ id }) => id === first.story)!.capabilities;
    const speech = capabilities.find(({ title }) => title === "2 · Speech")!;
    const address = capabilities.find(({ title }) => title === "1 · The address")!;
    const knowledge = new Knowledge(records);
    const cover = await knowledge.recordDecision({ title: "Speak through the browser", text: "Speech goes through the browser's own synthesiser.", status: "accepted", frontCoverOf: speech.id });
    const shared = await knowledge.recordDecision({ title: "Answer in a voice", text: "Every answer is spoken.", status: "accepted", frontCoverOf: [address.id, speech.id] });
    const already = await knowledge.recordDecision({ title: "Speak slowly", text: "A slow voice.", status: "accepted", frontCoverOf: [speech.id, first.story] });

    const second = await work.importPluginPlan("voice", plan([{ title: "1 · The address", contracts: [] }]));
    assert.ok(second.retired.includes(speech.id), "the capability is retired");
    assert.deepEqual((await knowledge.decision(cover.id))?.record.fields.frontCoverOf, [first.story], "its cover moves onto the plugin's story");
    assert.ok(second.edited.includes(cover.id), "the decision is reported edited");
    assert.deepEqual((await knowledge.decision(shared.id))?.record.fields.frontCoverOf, [address.id, first.story], "in a list, the gone capability is replaced by its story and the other shelf is kept");
    assert.deepEqual((await knowledge.decision(already.id))?.record.fields.frontCoverOf, [first.story], "a story the list already names is not named twice");
    assert.ok(second.edited.includes(shared.id) && second.edited.includes(already.id), "each is reported edited");

    const successor = await supersede({ inOneWrite: (write) => transactions.inOneWrite(write), decision: (id) => knowledge.decision(id), editNote: (id, changes, writer) => knowledge.editNote(id, changes, writer), recordDecision: (decision, writer) => knowledge.recordDecision(decision, writer) }, [cover.id], { title: "Speak through a server", text: "Speech goes through a server voice." }, undefined, { [cover.id]: "A server voice replaces the browser's." });
    assert.deepEqual(successor.fields.frontCoverOf, [first.story], "the successor takes the cover onto the story");
    assert.equal((await knowledge.decision(cover.id))?.status, "superseded");
  }));

  test("4.63 importPluginPlan given the versions its source held refuses, with nothing written, a plan contract whose number a live contract of the same capability holds under titles that source never held there, naming that contract, its title and who wrote it; a live contract the source held there under any of its titles is matched as before", () => withBackend(backend, async ({ work, transactions }) => {
    const plan = (...contracts: string[]): PluginPlan => ({ story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: [{ title: "1.1 · A wrong path is answered 404" }, ...contracts.map((title) => ({ title }))] }] });
    const cut = plan();
    await work.importPluginPlan("voice", cut);
    const theirTitle = "1.2 · A wrong method is answered 405";
    const a = plan(theirTitle);
    const theirs = await work.importPluginPlan("voice", a, { actor: "session:lane-a", held: { capabilities: [1], contracts: ["1.1", "1.2"], versions: [cut, a] } });
    const lane = theirs.added.find((id) => id.startsWith("contract_"))!;

    const mine = plan("1.2 · A slow request is cut off");
    const before = await transactions.history();
    await assert.rejects(
      work.importPluginPlan("voice", mine, { held: { capabilities: [1], contracts: ["1.1", "1.2"], versions: [cut, mine] } }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : "";
        for (const part of [lane, theirTitle, "session:lane-a"]) assert.ok(message.includes(part), `the refusal names ${part}: ${message}`);
        return true;
      },
    );
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("4.47 a plugin plan's contract may carry its proof: importPluginPlan writes it, changes it and, when the plan holds none, removes it; a proof another lane landed stands against a stale source; any other proof is refused with nothing written", () => withBackend(backend, async ({ work, records, transactions }) => {
    const byTest = { by: "test-criterion", reason: "The status code is a returned value a test reads." } as const;
    const onScreen = { by: "agentic-user-acceptance-testing", reason: "Whether a speaker can tell it is listening is judged on screen." } as const;
    const plan = (proof?: typeof byTest | typeof onScreen): PluginPlan => ({ story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: [{ title: "1.1 · A wrong path is answered 404", ...(proof === undefined ? {} : { proof }) }] }] });
    const first = await work.importPluginPlan("voice", plan(byTest));
    const contract = first.added.find((id) => id.startsWith("contract_"))!;
    const proof = async () => ((await records.get(contract))?.fields as { proof?: unknown } | undefined)?.proof;
    assert.deepEqual(await proof(), byTest, "an import writes it");
    assert.deepEqual((await work.importPluginPlan("voice", plan(onScreen))).edited, [contract]);
    assert.deepEqual(await proof(), onScreen, "a changed one is written");
    await work.importPluginPlan("voice", plan());
    assert.equal(await proof(), undefined, "the plan file is its one source, so a plan holding none removes it");

    await work.importPluginPlan("voice", plan(onScreen), { held: { capabilities: [1], contracts: ["1.1"], versions: [plan(), plan(onScreen)] } });
    const stale = await work.importPluginPlan("voice", plan(byTest), { held: { capabilities: [1], contracts: ["1.1"], versions: [plan(), plan(byTest)] } });
    assert.deepEqual(stale.stood, [contract], "a folder whose history never held the live proof writes none back");
    assert.deepEqual(await proof(), onScreen);

    const before = await transactions.history();
    await assert.rejects(work.importPluginPlan("voice", plan({ by: "a hunch", reason: "Seems fine." } as never)), schemaError("contract", ["proof"]));
    await assert.rejects(work.importPluginPlan("voice", plan({ by: "test-criterion", reason: "" } as never)), schemaError("contract", ["proof"]));
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("4.48 a contract moved onto an edge, or retitled there, with a new title carrying no number keeps its own number; one with no number moved onto an edge gets its dependent capability's next free one, past its tests", () => withBackend(backend, async ({ work, records }) => {
    const shop = await work.addStory({ title: "Shopper checks out" });
    const cart = await work.addCapability({ title: "1 · Cart", story: shop.id });
    const pay = await work.addCapability({ title: "2 · Payment", story: shop.id, dependsOn: [cart.id] });
    const loose = await work.addCapability({ title: "Basket notes", story: shop.id });
    await work.editCapability(loose.id, { title: "Basket notes" });
    await work.addContract({ title: "Charges the card", capability: pay.id });
    const kept = await work.addContract({ title: "Keeps the basket", capability: cart.id });
    const bare = await work.addContract({ title: "Notes a gift", capability: loose.id });
    const plain = await work.addContract({ title: "Notes a coupon", capability: loose.id });
    const reads = (await records.list("edge")).find(({ fields }) => fields.from === pay.id)!;
    const titleOf = (record: SchemaRecord<"contract"> | null) => record?.fields.title;

    assert.equal(titleOf(await work.editContract(kept.id, { edge: reads.id, title: "Payment reads the basket" })), "1.1 · Payment reads the basket", "a bare new title keeps the contract's number");
    assert.equal(titleOf(await work.editContract(kept.id, { title: "Payment reads the whole basket" })), "1.1 · Payment reads the whole basket", "so does a bare retitle on the edge");
    assert.equal(titleOf(await work.editContract(bare.id, { edge: reads.id }, { testedNumbers: ["2.2"] })), "2.3 · Notes a gift", "past the dependent's contracts and its tests");
    assert.equal(titleOf(await work.editContract(plain.id, { edge: reads.id, title: "Payment applies the coupon" })), "2.4 · Payment applies the coupon", "a bare title on a contract with no number");
  }));
});

test("4.70 · a plugin plan import adopting an id that is not a live story, missing or retired, is refused naming the project whose library was searched, and no project where the records have no name, writing nothing", async () => {
  const plan = { story: { title: "Voice" }, capabilities: [] };
  const refusal = (id: string, where: string) => ({ name: "SchemaError", fields: ["plugin"], message: `story: ${id} is not a live story${where} to adopt` });
  await withLibrary(async (library) => {
    const gone = await library.addStory({ title: "Voice" });
    await library.retire(gone.id, "overtaken");
    const { cursor } = await library.changesSince(0);
    for (const id of ["story_000000000000", gone.id]) {
      await assert.rejects(library.importPluginPlan("voice", plan, { adopt: id }), refusal(id, ` in project "${library.name}"`));
    }
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
  const unnamed = new WorkModel(new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA));
  await assert.rejects(unnamed.importPluginPlan("voice", plan, { adopt: "story_000000000000" }), refusal("story_000000000000", ""));
});
