import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { SchemaError, type SchemaRecord } from "../../records/index.js";
import { ANCHOR_ID, anchorGaps } from "./index.js";
import { at, BACKENDS, laterThan, schemaError, untyped } from "./testing/work-model.js";
import { withLibrary } from "../../testing/with-library.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("4.7 a contract planned without a number gets its capability's next free one, and a number another live contract of the capability carries is refused", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "3 · Email form", story: story.id });
    const other = await work.addCapability({ title: "4 · Confirmation link", story: story.id });
    const titleOf = (record: SchemaRecord<"contract">) => record.fields.title;

    assert.equal(titleOf(await work.addContract({ title: "Rejects a bad email", capability: form.id })), "3.1 · Rejects a bad email");
    assert.equal(titleOf(await work.addContract({ title: "Accepts a plus address", capability: form.id })), "3.2 · Accepts a plus address");
    assert.equal(titleOf(await work.addContract({ title: "3.5 · Trims spaces", capability: form.id })), "3.5 · Trims spaces", "a free number is kept");
    const next = await work.addContract({ title: "Lowercases the domain", capability: form.id });
    assert.equal(titleOf(next), "3.6 · Lowercases the domain", "the next free number follows the highest");
    assert.equal(titleOf(await work.addContract({ title: "The link expires", capability: other.id })), "4.1 · The link expires", "each capability numbers its own");
    const unnumbered = await work.addCapability({ title: "Password form", story: story.id });
    await work.editCapability(unnumbered.id, { title: "Password form" });
    assert.equal(titleOf(await work.addContract({ title: "Refuses a short password", capability: unnumbered.id })), "Refuses a short password", "a capability with no number gives none");

    const before = await transactions.history();
    await assert.rejects(work.addContract({ title: "3.2 · Accepts a plus address again", capability: form.id }), schemaError("contract", ["title"]));
    await assert.rejects(work.editContract(next.id, { title: "3.5 · Moved onto a taken number" }), schemaError("contract", ["title"]));
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    assert.equal((await work.editContract(next.id, { title: "3.6 · Lowercases the whole address" }))?.fields.title, "3.6 · Lowercases the whole address", "a contract keeps its own number");
    await records.retire(next.id, "out of scope");
    assert.equal(titleOf(await work.addContract({ title: "3.6 · Lowercases the domain, again", capability: form.id })), "3.6 · Lowercases the domain, again", "only a live contract holds its number");
  }));

  test("4.8 a capability planned without a number gets its story's next free one, so a contract planned on it moments later is numbered; a number given is kept", () => withLibrary(backend, async ({ work }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const first = await work.addCapability({ title: "Email form", story: story.id });
    assert.equal(first.fields.title, "1 · Email form", "the first of a story is 1");
    assert.equal((await work.addCapability({ title: "5 · Confirmation link", story: story.id })).fields.title, "5 · Confirmation link", "a number given is kept");
    const fresh = await work.addCapability({ title: "Lag instruments", story: story.id });
    assert.equal(fresh.fields.title, "6 · Lag instruments", "the next free number follows the highest");
    assert.equal((await work.addContract({ title: "The read is delayed", capability: fresh.id })).fields.title, "6.1 · The read is delayed");
    const elsewhere = await work.addStory({ title: "Visitor can sign in" });
    assert.equal((await work.addCapability({ title: "Password form", story: elsewhere.id })).fields.title, "1 · Password form", "each story numbers its own");
    const movedOut = [{ record: fresh.id, type: "capability" as const, base: 0, before: { story: story.id }, after: { story: elsewhere.id } }];
    assert.equal((await work.addCapability({ title: "Rate limits", story: story.id }, { pending: movedOut })).fields.title, "6 · Rate limits", "read as a pending move would leave the story, the number it frees is next");

    const gapped = await work.addStory({ title: "Factory host" });
    const held = [...Array.from({ length: 10 }, (_, index) => index + 1), 12];
    const heldTitles: string[] = [];
    for (const number of held) {
      heldTitles.push((await work.addCapability({ title: `${number} · Part ${number}`, story: gapped.id })).fields.title);
    }
    assert.deepEqual(heldTitles, held.map((number) => `${number} · Part ${number}`), "each number given is kept");
    assert.equal((await work.addCapability({ title: "11 · X", story: gapped.id })).fields.title, "11 · X", "a free number in a gap is kept, not moved past the highest");
    assert.equal((await work.addCapability({ title: "Y", story: gapped.id })).fields.title, "13 · Y", "the next number given none follows the highest");
    const titles = (await work.projectTree()).stories.find((story) => story.id === gapped.id)!.capabilities.map((capability) => capability.title).sort();
    assert.deepEqual(titles, [...held.map((number) => `${number} · Part ${number}`), "11 · X", "13 · Y"].sort(), "no other capability was renumbered");
  }));

  test("4.10 a contract planned without a number skips the numbers the capability's tests already carry; a number given is kept", () => withLibrary(backend, async ({ work }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "3 · Email form", story: story.id });
    await work.addContract({ title: "Rejects a bad email", capability: form.id });
    const tested = { testedNumbers: ["3.1", "3.2", "3.4", "7.9"] };
    assert.equal((await work.addContract({ title: "Trims spaces", capability: form.id }, tested)).fields.title, "3.5 · Trims spaces", "past the highest a test carries");
    assert.equal((await work.addContract({ title: "3.4 · Accepts a plus address", capability: form.id }, tested)).fields.title, "3.4 · Accepts a plus address", "a landed test's own number is kept");
    assert.equal((await work.addContract({ title: "Lowercases the domain", capability: form.id })).fields.title, "3.6 · Lowercases the domain", "with no tests named, the plan alone numbers");
  }));

  test("4.11 a contract planned without a number never takes the number of a numbered test no live contract carries: it gets the next free number past it, and only a number given binds it to that test", () => withLibrary(backend, async ({ work }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "3 · Email form", story: story.id });
    await work.addContract({ title: "Rejects a bad email", capability: form.id });
    await work.addContract({ title: "Accepts a plus address", capability: form.id });
    const orphan = { testedNumbers: ["3.1", "3.2", "3.3", "7.9"] };
    assert.equal((await work.addContract({ title: "Trims spaces", capability: form.id }, orphan)).fields.title, "3.4 · Trims spaces", "past the orphan test, not onto it");
    assert.equal((await work.addContract({ title: "3.3 · Lowercases the domain", capability: form.id }, orphan)).fields.title, "3.3 · Lowercases the domain", "the planner gives the orphan's number to take it");
  }));

  test("4.24 a capability planned or retitled with a number another live capability of its story carries is refused, naming that one and the story's next free number; nothing is written", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Factory host" });
    const running = await work.addCapability({ title: "3 · Keeping the host running", story: story.id });
    const other = await work.addCapability({ title: "4 · Reading the logs", story: story.id });
    const naming = (error: unknown) => {
      assert.ok(error instanceof SchemaError && error.type === "capability", `expected a capability SchemaError, got: ${String(error)}`);
      assert.match(error.message, new RegExp(`capability number 3 is taken: ${running.id}`), "it names the holder");
      assert.match(error.message, /next free number is 5/, "it names the next free number");
      return true;
    };

    const elsewhere = await work.addStory({ title: "Factory updates" });
    const moved = await work.addCapability({ title: "3 · Keeping the factory current", story: elsewhere.id });

    const before = await transactions.history();
    await assert.rejects(work.addCapability({ title: "3 · Keeping the factory current", story: story.id }), naming);
    await assert.rejects(work.editCapability(other.id, { title: "3 · Reading the logs" }), naming);
    await assert.rejects(work.editCapability(moved.id, { story: story.id }), naming);
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    assert.equal((await work.editCapability(running.id, { title: "3 · Keeping the host up" }))?.fields.title, "3 · Keeping the host up", "a capability keeps its own number");
    await records.retire(running.id, "split");
    assert.equal((await work.addCapability({ title: "3 · Keeping the factory current", story: story.id })).fields.title, "3 · Keeping the factory current", "only a live capability holds its number");

    const pending = [
      { record: other.id, type: "capability" as const, base: 0, before: { story: story.id, title: "4 · Reading the logs" }, after: { story: elsewhere.id, title: "9 · Reading the logs" } },
      { record: moved.id, type: "capability" as const, base: 0, before: { story: elsewhere.id, title: "3 · Keeping the factory current" }, after: { story: story.id, title: "5 · Keeping the factory current" } },
    ];
    assert.equal((await work.addCapability({ title: "4 · Watching the host", story: story.id }, { pending })).fields.title, "4 · Watching the host", "a number a pending move frees is not taken");
    const unwritten = await transactions.history();
    await assert.rejects(work.addCapability({ title: "5 · Rotating the logs", story: story.id }, { pending }), (error: unknown) => {
      assert.ok(error instanceof SchemaError, `expected a SchemaError, got: ${String(error)}`);
      assert.match(error.message, new RegExp(`capability number 5 is taken: ${moved.id}`), "the one a pending move brings in holds it");
      assert.match(error.message, /next free number is 6/);
      return true;
    });
    assert.deepEqual(await transactions.history(), unwritten, "nothing was written");
  }));

  test("4.12 only mapStories makes an imported story: a mapped field given to addStory or editStory is refused and nothing is written", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const before = await transactions.history();
    const mapped = { from: "/code/shop", package: ".", folders: ["."] };
    await assert.rejects(work.addStory({ title: "Shop", mapped } as never), schemaError("story", ["mapped"]));
    await assert.rejects(work.editStory(story.id, { mapped } as never), schemaError("story", ["mapped"]));
    await assert.rejects(work.addStory({ title: "Voice", plugin: "voice" } as never), schemaError("story", ["plugin"]), "nor is a story made a plugin's but by importing its plan");
    await assert.rejects(work.editStory(story.id, { plugin: "voice" } as never), schemaError("story", ["plugin"]));
    assert.deepEqual(await transactions.history(), before, "nothing was written");
    assert.deepEqual((await records.get(story.id))?.fields, { title: "Visitor can sign up" });
  }));

  test("4.13 mapStories adds an imported story per new package, retires those of the same import whose package is gone, and leaves every other story as it stands", () => withLibrary(backend, async ({ work, records }) => {
    const own = await work.addStory({ title: "Visitor can sign up" });
    const first = await work.mapStories("/code/shop", [
      { package: "packages/cart", title: "@shop/cart", description: "The cart", folders: ["packages/cart"] },
      { package: "packages/pay", title: "@shop/pay", folders: ["packages/pay"] },
    ]);
    assert.deepEqual(first.retired, []);
    assert.deepEqual(first.added.map((story) => story.fields), [
      { title: "@shop/cart", description: "The cart", mapped: { from: "/code/shop", package: "packages/cart", folders: ["packages/cart"] } },
      { title: "@shop/pay", mapped: { from: "/code/shop", package: "packages/pay", folders: ["packages/pay"] } },
    ]);
    const [cart, pay] = first.added;
    const elsewhere = await work.mapStories("git@github.com:shop/admin.git", [{ package: ".", title: "admin", folders: ["."] }]);

    const again = await work.mapStories("/code/shop", [
      { package: "packages/cart", title: "@shop/cart renamed", folders: ["packages/cart/src"] },
      { package: "packages/ship", title: "@shop/ship", folders: ["packages/ship"] },
    ]);
    assert.deepEqual(again.added.map((story) => story.fields.title), ["@shop/ship"], "only the new package is added");
    assert.deepEqual(again.retired, [pay!.id], "the story whose package is gone is retired");
    assert.deepEqual(again.kept, [cart!.id]);
    assert.deepEqual((await records.get(cart!.id))?.fields, cart!.fields, "a kept story stands as it was, its folders included");
    assert.equal(await records.get(pay!.id), null);
    assert.deepEqual(((await records.get(elsewhere.added[0]!.id)) as SchemaRecord<"story"> | null)?.fields.mapped, { from: "git@github.com:shop/admin.git", package: ".", folders: ["."] }, "another import's story is untouched");
    assert.deepEqual((await records.get(own.id))?.fields, { title: "Visitor can sign up" }, "a story storytree built is untouched");
  }));

  test("4.14 the plan's tree carries an imported story's import, package and folders as mapStories recorded them; a story storytree built carries none", () => withLibrary(backend, async ({ work }) => {
    const own = await work.addStory({ title: "Visitor can sign up" });
    const { added: [cart] } = await work.mapStories("/code/shop", [{ package: "packages/cart", title: "@shop/cart", folders: ["packages/cart"] }]);
    const { stories } = await work.projectTree();
    assert.deepEqual(stories.find((story) => story.id === cart!.id)?.mapped, { from: "/code/shop", package: "packages/cart", folders: ["packages/cart"] });
    assert.equal(Object.hasOwn(stories.find((story) => story.id === own.id)!, "mapped"), false);
  }));

  test("4.54 a story planned with folders keeps them, editStory replaces them, the tree node carries folders and no mapped, and folders given with mapped or a blank folder are refused with nothing written", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Checkout", folders: ["src/checkout", "."] });
    assert.deepEqual((await records.get(story.id))?.fields, { title: "Checkout", folders: ["src/checkout", "."] });
    await work.editStory(story.id, { folders: ["tests"] }, { read: { folders: ["src/checkout", "."] } });
    assert.deepEqual((await records.get(story.id))?.fields, { title: "Checkout", folders: ["tests"] });
    const node = (await work.projectTree()).stories.find((each) => each.id === story.id)!;
    assert.deepEqual(node.folders, ["tests"]);
    assert.equal(Object.hasOwn(node, "mapped"), false);
    const before = await transactions.history();
    const mapped = { from: "/code/shop", package: ".", folders: ["."] };
    await assert.rejects(work.addStory({ title: "Shop", folders: ["."], mapped } as never), schemaError("story", ["mapped"]));
    await assert.rejects(work.editStory(story.id, { folders: ["."], mapped } as never), schemaError("story", ["mapped"]));
    await assert.rejects(work.addStory({ title: "Blank", folders: [""] }), SchemaError);
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("4.15 a number given in a contract's title without its separator is written as number then \" · \", on planning and on correcting; a title already in that form is kept", () => withLibrary(backend, async ({ work }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "3 · Email form", story: story.id });
    const bare = await work.addContract({ title: "3.4 Accepts a plus address", capability: form.id });
    assert.equal(bare.fields.title, "3.4 · Accepts a plus address", "the separator is written in");
    assert.equal((await work.addContract({ title: "3.5 · Trims spaces", capability: form.id })).fields.title, "3.5 · Trims spaces", "a numbered title is kept");
    assert.equal((await work.editContract(bare.id, { title: "3.4 Accepts a plus address, any case" }))?.fields.title, "3.4 · Accepts a plus address, any case", "a correction is written in the same form");
  }));

  test("4.16 a capability on an imported story is planned with the folders and files of its import it covers, several roots allowed and written plainly; one with none, or a path outside its story's folders, is refused, as are covers on a built story", () => withLibrary(backend, async ({ work, transactions }) => {
    const own = await work.addStory({ title: "Visitor can sign up" });
    const { added: [app] } = await work.mapStories("/code/app", [{ package: ".", title: "app", folders: ["."] }]);
    const { added: [cart] } = await work.mapStories("/code/shop", [{ package: "packages/cart", title: "@shop/cart", folders: ["packages/cart"] }]);
    const stats = await work.addCapability({ title: "Stats page", story: app!.id, covers: ["./app/(app)/stats/", "components\\stats", "lib/stats.ts"] });
    assert.deepEqual(stats.fields.covers, ["app/(app)/stats", "components/stats", "lib/stats.ts"], "each path from the imported folder, in one form");
    const before = await transactions.history();
    await assert.rejects(work.addCapability({ title: "Checkout", story: app!.id }), schemaError("capability", ["covers"]), "an imported story's capability says what it covers");
    await assert.rejects(work.addCapability({ title: "Checkout", story: cart!.id, covers: ["packages/pay"] }), schemaError("capability", ["covers"]), "outside its story's folders");
    await assert.rejects(work.addCapability({ title: "Checkout", story: cart!.id, covers: ["../elsewhere"] }), schemaError("capability", ["covers"]), "outside its import");
    await assert.rejects(work.addCapability({ title: "Email form", story: own.id, covers: ["src"] }), schemaError("capability", ["covers"]), "a built story's capabilities are found by their tests");
    assert.deepEqual(await transactions.history(), before, "nothing was written");
    assert.deepEqual((await work.addCapability({ title: "Cart lines", story: cart!.id, covers: ["packages/cart/src/lines"] })).fields.covers, ["packages/cart/src/lines"]);
  }));

  test("4.17 no two capabilities of an imported story cover one file: a path equal to, inside or around another's is refused, naming the capability that covers it, on planning and on correcting", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const { added: [app] } = await work.mapStories("/code/app", [{ package: ".", title: "app", folders: ["."] }]);
    const { added: [other] } = await work.mapStories("/code/admin", [{ package: ".", title: "admin", folders: ["."] }]);
    const stats = await work.addCapability({ title: "Stats page", story: app!.id, covers: ["app/stats", "lib/stats.ts"] });
    const before = await transactions.history();
    for (const covers of [["lib/stats.ts"], ["app/stats/chart"], ["app"], ["."]]) {
      await assert.rejects(work.addCapability({ title: "Charts", story: app!.id, covers }), (error: unknown) => {
        assert.ok(error instanceof SchemaError && error.fields.includes("covers"), String(error));
        assert.match(error.message, new RegExp(stats.id), "the refusal names the capability to edit instead");
        return true;
      }, covers.join());
    }
    assert.deepEqual(await transactions.history(), before, "nothing was written");
    assert.ok(await work.addCapability({ title: "Stats", story: other!.id, covers: ["app/stats"] }), "another story's capability may cover the same path");
    const charts = await work.addCapability({ title: "Charts", story: app!.id, covers: ["app/charts"] });
    await assert.rejects(work.editCapability(charts.id, { covers: ["app/charts", "app/stats/chart.ts"] }), schemaError("capability", ["covers"]));
    await assert.rejects(work.editCapability(charts.id, { covers: undefined }), schemaError("capability", ["covers"]), "nor is an imported story's capability left covering nothing");
    assert.deepEqual((await work.editCapability(stats.id, { covers: ["app/stats"] }, { read: { covers: ["app/stats", "lib/stats.ts"] } }))?.fields.covers, ["app/stats"], "a capability's own paths never overlap itself");
    assert.deepEqual((await work.editCapability(charts.id, { covers: ["app/charts", "lib/stats.ts"] }, { read: { covers: ["app/charts"] } }))?.fields.covers, ["app/charts", "lib/stats.ts"], "a path its owner let go is free");
    assert.deepEqual(((await records.get(charts.id)) as SchemaRecord<"capability">).fields.covers, ["app/charts", "lib/stats.ts"]);
    const { stories } = await work.projectTree();
    const covers = new Map(stories.find((story) => story.id === app!.id)?.capabilities.map((capability) => [capability.id, capability.covers]));
    assert.deepEqual(covers, new Map([[stats.id, ["app/stats"]], [charts.id, ["app/charts", "lib/stats.ts"]]]), "the plan's tree carries each one's covers");
  }));

  test("4.49 a capability carries the store links the mapping agent judged, each naming a store, a table, a direction and the file and line that sends the statement; one with no cite, a cite with no line, or another direction is refused with nothing written, a correction replaces them, and the plan's tree carries them", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const { added: [app] } = await work.mapStories("/code/app", [{ package: ".", title: "app", folders: ["."] }]);
    const retrieval = await work.addCapability({ title: "Retrieval", story: app!.id, covers: ["src/retrieve.py"] });
    const read = { store: "postgres://db/ctx", table: "chunks", direction: "read" as const, cites: ["src/retrieve.py:16"] };
    const linked = await work.editCapability(retrieval.id, { storeLinks: [read, { store: "postgres://db/ctx", table: "grants", direction: "read", cites: ["src/retrieve.py:16", "src/auth.py:8"] }] });
    assert.deepEqual(linked?.fields.storeLinks?.map(({ table, cites }) => [table, cites]), [["chunks", ["src/retrieve.py:16"]], ["grants", ["src/retrieve.py:16", "src/auth.py:8"]]]);

    const before = await transactions.history();
    for (const bad of [{ ...read, cites: [] }, { ...read, cites: ["src/retrieve.py"] }, { ...read, direction: "reads" }, { ...read, table: "" }]) {
      await assert.rejects(work.editCapability(retrieval.id, { storeLinks: [bad as typeof read] }, { read: { storeLinks: linked!.fields.storeLinks } }), schemaError("capability", ["storeLinks"]), JSON.stringify(bad));
    }
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    await work.editCapability(retrieval.id, { storeLinks: [{ ...read, direction: "both" }] }, { read: { storeLinks: linked!.fields.storeLinks } });
    assert.deepEqual(((await records.get(retrieval.id)) as SchemaRecord<"capability">).fields.storeLinks, [{ ...read, direction: "both" }], "a correction replaces the list");
    const { stories } = await work.projectTree();
    assert.deepEqual(stories.find((story) => story.id === app!.id)?.capabilities.find((one) => one.id === retrieval.id)?.storeLinks, [{ ...read, direction: "both" }], "the plan's tree carries them");
  }));

  test("4.19 the project's anchor is written a half at a time, what it is and who it is for, at one id, and read back by anchor() and the plan's tree; an empty half is refused with nothing written", () => withLibrary(backend, async ({ work, records, transactions }) => {
    assert.equal(await work.anchor(), undefined, "a new project has no anchor");
    assert.ok(!("anchor" in (await work.projectTree())), "nor does its tree");
    await assert.rejects(work.setAnchor({ what: "" }), schemaError("anchor", ["what"]));
    assert.deepEqual(await transactions.history(), [], "nothing was written");
    const first = await work.setAnchor({ what: "a software factory" });
    assert.equal(first?.id, ANCHOR_ID);
    assert.deepEqual(await work.anchor(), { what: "a software factory" });
    const second = await work.setAnchor({ audience: "people building software with coding agents" });
    assert.equal(second?.id, ANCHOR_ID, "the second half is written to the same anchor");
    const both = { what: "a software factory", audience: "people building software with coding agents" };
    assert.deepEqual(await work.anchor(), both);
    assert.deepEqual((await work.projectTree()).anchor, both);
    assert.equal((await records.list("anchor")).length, 1, "a project has one anchor");
    await work.setAnchor({ what: undefined });
    assert.deepEqual(await work.anchor(), { audience: "people building software with coding agents" }, "a half given as undefined is removed");
  }));

  test("4.20 anchorGaps reads what the plan has not said, the anchor's missing halves only, and nothing when both are said; no story is ever named (ADR-1096)", () => withLibrary(backend, async ({ work }) => {
    await work.addStory({ title: "Visitor can sign up" });
    assert.deepEqual(anchorGaps(await work.projectTree()), { anchor: ["what", "audience"] });
    await work.setAnchor({ audience: "small shops" });
    assert.deepEqual(anchorGaps(await work.projectTree()), { anchor: ["what"] });
    await work.setAnchor({ what: "a shop builder" });
    assert.deepEqual(anchorGaps(await work.projectTree()), { anchor: [] });
  }));

  test("4.21 a story carries no audience (ADR-1096): one given an audience is refused with nothing written, and one stored with an audience before reads without failing, its tree node carries none, and its next edit stores it without one", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const before = await transactions.history();
    await assert.rejects(work.addStory(untyped({ title: "Admin", audience: "admins" })), schemaError("story", ["audience"]));
    assert.deepEqual(await transactions.history(), before, "nothing was written");
    await transactions.save({ id: "story-old", type: "story", version: 1, fields: { title: "Visitor can sign up", audience: "first-time visitors" } });
    assert.equal(((await records.get("story-old")) as SchemaRecord<"story"> | null)?.fields.title, "Visitor can sign up", "an old story still reads");
    const node = (await work.projectTree()).stories.find((story) => story.id === "story-old")!;
    assert.ok(!("audience" in node), "the plan's tree carries no audience");
    await assert.rejects(work.editStory("story-old", untyped({ audience: "visitors" })), schemaError("story", ["audience"]), "nor is one written on an edit");
    assert.deepEqual((await work.editStory("story-old", { description: "By email" }))?.fields, { title: "Visitor can sign up", description: "By email" });
    assert.deepEqual((await transactions.get("story-old"))?.fields, { title: "Visitor can sign up", description: "By email" }, "stored without it");
  }));

  test("4.22 the plan's tree carries a story's guardrails and a capability's guardrails, as stored; one without them carries none", () => withLibrary(backend, async ({ work }) => {
    const guardrails = [{ check: "a real-app run", trigger: "change" as const }];
    const desktop = await work.addStory({ title: "Desktop app", guardrails });
    const plain = await work.addStory({ title: "Visitor can sign up" });
    const install = await work.addCapability({ title: "Install and update", story: desktop.id, guardrails: [{ check: "a fresh-install sweep", trigger: "release" }] });
    const other = await work.addCapability({ title: "Sign-up form", story: plain.id });
    const { stories } = await work.projectTree();
    const [withChecks, visitor] = [desktop.id, plain.id].map((id) => stories.find((story) => story.id === id)!);
    assert.deepEqual(withChecks!.guardrails, guardrails);
    assert.deepEqual(withChecks!.capabilities.find(({ id }) => id === install.id)?.guardrails, [{ check: "a fresh-install sweep", trigger: "release" }]);
    assert.ok(!("guardrails" in visitor!), "a story without them carries none");
    assert.ok(!("guardrails" in visitor!.capabilities.find(({ id }) => id === other.id)!), "nor does a capability");
  }));

  test("4.37 a contract may name the existing tests that prove it (provedBy, each a pytest node id or a test's title): addContract and editContract store them, projectTree gives them, and an empty list or name is refused", () => withLibrary(backend, async ({ work, transactions }) => {
    const story = await work.addStory({ title: "Checkout" });
    const capability = await work.addCapability({ title: "Totals", story: story.id });
    const proved = await work.addContract({ title: "Sums the cart", capability: capability.id, provedBy: ["tests/test_total.py::test_sums"] });
    await laterThan(proved);
    const plain = await work.addContract({ title: "Rounds to the cent", capability: capability.id });
    const contracts = async () => (await work.projectTree()).stories[0]!.capabilities[0]!.contracts;
    assert.deepEqual(await contracts(), [
      { id: proved.id, title: "1.1 · Sums the cart", provedBy: ["tests/test_total.py::test_sums"] },
      { id: plain.id, title: "1.2 · Rounds to the cent" },
    ]);
    await work.editContract(plain.id, { provedBy: ["tests/test_total.py::TestRounding", "rounds a half cent up"] });
    assert.deepEqual((await contracts())[1], { id: plain.id, title: "1.2 · Rounds to the cent", provedBy: ["tests/test_total.py::TestRounding", "rounds a half cent up"] }, "an edit replaces them");
    const before = await transactions.history();
    await assert.rejects(work.addContract({ title: "Empty", capability: capability.id, provedBy: [] }), schemaError("contract", ["provedBy"]));
    await assert.rejects(work.editContract(proved.id, { provedBy: [""] }, { read: { provedBy: ["tests/test_total.py::test_sums"] } }), schemaError("contract", ["provedBy"]));
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("4.45 a contract moved to a numbered capability, its title carrying no number or one of another prefix, takes the new capability's next free number, past its contracts and tests; one given a title, or moved within its prefix, keeps its own", () => withLibrary(backend, async ({ work }) => {
    const story = await work.addStory({ title: "Context service" });
    const retrieval = await work.addCapability({ title: "3 · Retrieval", story: story.id });
    const api = await work.addCapability({ title: "5 · Context API", story: story.id });
    await work.addContract({ title: "Finds a matter's documents", capability: retrieval.id });
    const ranked = await work.addContract({ title: "Ranks by recency", capability: api.id });
    const cited = await work.addContract({ title: "Cites its sources", capability: api.id });
    const named = await work.addContract({ title: "Names its matter", capability: api.id });
    const titleOf = (record: SchemaRecord<"contract"> | null) => record?.fields.title;

    assert.equal(titleOf(await work.editContract(ranked.id, { capability: retrieval.id }, { testedNumbers: ["3.2"] })), "3.3 · Ranks by recency", "past the new capability's contracts and its tests");
    assert.equal(titleOf(await work.editContract(cited.id, { capability: retrieval.id })), "3.4 · Cites its sources", "the next after one moved in");
    assert.equal(titleOf(await work.editContract(named.id, { capability: retrieval.id, title: "5.3 · Names its matter" })), "5.3 · Names its matter", "a title given is kept");
    const stray = await work.addContract({ title: "3.9 · Reads a matter's notes", capability: api.id });
    assert.equal(titleOf(await work.editContract(stray.id, { capability: retrieval.id })), "3.9 · Reads a matter's notes", "one already numbered for its new capability keeps its number");

    const notes = await work.addCapability({ title: "Notes", story: story.id });
    await work.editCapability(notes.id, { title: "Notes" });
    const unnumbered = async (title: string) => {
      const planned = await work.addContract({ title, capability: notes.id });
      assert.equal(planned.fields.title, title, "planned on a capability with no number, it has none");
      return planned;
    };
    const logs = await unnumbered("Logs each read");
    const counts = await unnumbered("Counts each read");
    const times = await unnumbered("Times each read");
    assert.equal(titleOf(await work.editContract(logs.id, { capability: retrieval.id }, { testedNumbers: ["3.11"] })), "3.12 · Logs each read", "a title with no number is numbered past the new capability's contracts and tests");
    assert.equal(titleOf(await work.editContract(counts.id, { capability: retrieval.id })), "3.13 · Counts each read", "the next after one moved in");
    assert.equal(titleOf(await work.editContract(times.id, { capability: retrieval.id, title: "Times every read" })), "Times every read", "a title given with no number is kept");
  }));

  test("4.46 a contract may record how it is proved (proof: a test criterion or agentic user acceptance testing, with a one-line reason): addContract and editContract store it, projectTree gives it, and any other proof or an empty reason is refused", () => withLibrary(backend, async ({ work, transactions }) => {
    const story = await work.addStory({ title: "Checkout" });
    const capability = await work.addCapability({ title: "Totals", story: story.id });
    const byTest = { by: "test-criterion", reason: "The total is a returned value a test reads." } as const;
    const sums = await work.addContract({ title: "Sums the cart", capability: capability.id, proof: byTest });
    await laterThan(sums);
    const shown = await work.addContract({ title: "Shows the total where the buyer looks", capability: capability.id });
    const contracts = async () => (await work.projectTree()).stories[0]!.capabilities[0]!.contracts;
    assert.deepEqual(await contracts(), [
      { id: sums.id, title: "1.1 · Sums the cart", proof: byTest },
      { id: shown.id, title: "1.2 · Shows the total where the buyer looks" },
    ]);
    const onScreen = { by: "agentic-user-acceptance-testing", reason: "Whether a buyer can find the total is judged on screen." } as const;
    await work.editContract(shown.id, { proof: onScreen });
    assert.deepEqual((await contracts())[1], { id: shown.id, title: "1.2 · Shows the total where the buyer looks", proof: onScreen }, "an edit records it");
    const before = await transactions.history();
    await assert.rejects(work.addContract({ title: "Guessed", capability: capability.id, proof: { by: "a hunch", reason: "Seems fine." } as never }), schemaError("contract", ["proof"]));
    await assert.rejects(work.editContract(sums.id, { proof: { by: "test-criterion", reason: "" } }), schemaError("contract", ["proof"]));
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));
});
