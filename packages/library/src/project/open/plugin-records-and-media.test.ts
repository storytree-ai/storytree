import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { z } from "zod";

import { useStoryKinds, type FieldsOf, type RecordType, type StoryRecordKind } from "@storytree/library";

import { withStorytree } from "../../testing/library-api.js";
import { uniqueProjectName, withTestClient } from "../../testing/pg.js";

test("1.48 · pluginRecords lists a switched-off plugin's records by kind, with how many and their ids, and removePluginRecords removes exactly what it was handed and nothing else, refusing a listing that no longer matches with nothing removed", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    await withTestClient(async (client) => {
      for (const [id, type] of [["voice.note_2", "voice.note"], ["voice.note_1", "voice.note"], ["voice.tag_1", "voice.tag"], ["voicemail.note_1", "voicemail.note"]]) {
        await client.query("INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ($1, $2, 1, '{}', now(), now())", [id, type]);
      }
    }, `storytree_${name}`);
    const story = await lib.addStory({ title: "Visitor can sign up" });

    const listed = await lib.pluginRecords("voice");
    assert.deepEqual(listed, {
      plugin: "voice",
      kinds: [
        { kind: "voice.note", count: 2, ids: ["voice.note_1", "voice.note_2"] },
        { kind: "voice.tag", count: 1, ids: ["voice.tag_1"] },
      ],
    });
    assert.deepEqual(await lib.pluginRecords("nobody"), { plugin: "nobody", kinds: [] });
    await assert.rejects(lib.pluginRecords("voice%"), /not a plugin's name/);

    const stale = { plugin: "voice", kinds: [{ kind: "voice.note", count: 1, ids: ["voice.note_1"] }] };
    await assert.rejects(lib.removePluginRecords(stale, "the owner removed voice"), /changed since they were listed/);
    assert.deepEqual(await lib.pluginRecords("voice"), listed);

    assert.deepEqual(await lib.removePluginRecords(listed, "the owner removed voice", { actor: "session:remove-test" }), listed);
    assert.deepEqual(await lib.pluginRecords("voice"), { plugin: "voice", kinds: [] });
    assert.deepEqual((await lib.pluginRecords("voicemail")).kinds.map(({ ids }) => ids), [["voicemail.note_1"]], "another plugin's records are kept");
    assert.deepEqual(await lib.get(story.id), story, "the core's records are kept");
    const removed = await lib.history({ id: "voice.tag_1" });
    assert.deepEqual(removed.map(({ action, reason, actor }) => ({ action, reason, actor })).at(-1), { action: "retired", reason: "the owner removed voice", actor: "session:remove-test" });
  });
});

test("1.47 · createPluginRecord saves a record of a plugin's kind the project was opened with, with the writer on its history; a kind it was not opened with, a core kind and fields outside the declared shape are refused with nothing written (ADR-1178 D3)", async () => {
  const name = uniqueProjectName();
  const note = { kind: "voice.note", version: 1, fields: { type: "object", properties: { words: { type: "string" } }, required: ["words"] }, writers: ["storytree_voice"] };
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name, { kinds: [note] });
    const written = await lib.createPluginRecord("voice.note", { words: "park the globe idea" }, { actor: "voice door" });
    assert.deepEqual([written.type, written.fields], ["voice.note", { words: "park the globe idea" }]);
    assert.deepEqual((await lib.get(written.id))?.fields, { words: "park the globe idea" });
    assert.equal((await lib.history({ id: written.id })).at(-1)!.actor, "voice door");
    await assert.rejects(lib.createPluginRecord("voice.note", { said: "no words" }), { name: "SchemaError" });
    await assert.rejects(lib.createPluginRecord("story", { title: "Through the side door" }), { name: "UnknownTypeError" }, "a core kind has its own write");
    await assert.rejects(lib.createPluginRecord("chat.line", { words: "hello" }), { name: "UnknownTypeError" }, "a kind no mounted plugin declares");
    assert.deepEqual((await lib.history()).map((entry) => entry.recordId), [written.id], "nothing else was written");
    await lib.close();
  });
});

test("1.49 · editPluginRecord changes the named fields of a record of a plugin's kind the project was opened with, its writer on the history, and checkCurrent refuses an edit the record as it stands rules out; a core kind's record, a kind it was not opened with and fields outside the declared shape are refused with nothing written, and an id that is no live record is null", async () => {
  const name = uniqueProjectName();
  const note = { kind: "voice.note", version: 1, fields: { type: "object", properties: { words: { type: "string" }, takenBy: { type: "string" } }, required: ["words"], additionalProperties: false }, writers: ["storytree_voice"] };
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name, { kinds: [note] });
    const written = await lib.createPluginRecord("voice.note", { words: "park the globe idea" });
    const untaken = (current: { fields: Record<string, unknown> }) => {
      if (current.fields.takenBy !== undefined) throw new Error(`already taken by ${String(current.fields.takenBy)}`);
    };
    const taken = await lib.editPluginRecord(written.id, { takenBy: "run 7" }, { actor: "owner", checkCurrent: untaken });
    assert.deepEqual(taken?.fields, { words: "park the globe idea", takenBy: "run 7" });
    assert.equal((await lib.history({ id: written.id })).at(-1)!.actor, "owner");
    await assert.rejects(lib.editPluginRecord(written.id, { takenBy: "run 8" }, { checkCurrent: untaken }), /already taken by run 7/);
    await assert.rejects(lib.editPluginRecord(written.id, { said: "no words" }), { name: "SchemaError" });
    const story = await lib.addStory({ title: "Through the side door" });
    await assert.rejects(lib.editPluginRecord(story.id, { title: "Edited from a plugin" }), { name: "UnknownTypeError" }, "a core kind has its own edit");
    assert.equal(await lib.editPluginRecord("voice_note_000000000000", { takenBy: "run 9" }), null);
    const before = (await lib.history()).length;
    await lib.close();
    const without = await storytree.openProject(name);
    await assert.rejects(without.editPluginRecord(written.id, { takenBy: "run 9" }), { name: "UnknownTypeError" }, "a kind no mounted plugin declares");
    assert.equal((await without.history()).length, before, "nothing else was written");
    assert.deepEqual((await without.history({ id: written.id })).length, 2);
    await without.close();
  });
});

test("1.51 · editStoryRecord changes the named fields of a record of a story kind the process handed, its writer on the history, and checkCurrent refuses an edit the record as it stands rules out; a core or plugin kind's record and fields outside the declared shape are refused with nothing written, and an id that is no live record is null", async (t) => {
  const errand: StoryRecordKind = { kind: "errand", version: 1, schema: z.object({ words: z.string().min(1), takenBy: z.string().min(1).optional() }).strict() };
  t.after(useStoryKinds([errand]));
  const name = uniqueProjectName();
  const note = { kind: "voice.note", version: 1, fields: { type: "object", properties: { words: { type: "string" }, takenBy: { type: "string" } }, required: ["words"], additionalProperties: false }, writers: ["storytree_voice"] };
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name, { kinds: [note] });
    const written = await lib.createStoryRecord("errand" as RecordType, { words: "post the letters" } as FieldsOf<RecordType>);
    const untaken = (current: { fields: Record<string, unknown> }) => {
      if (current.fields.takenBy !== undefined) throw new Error(`already taken by ${String(current.fields.takenBy)}`);
    };
    const taken = await lib.editStoryRecord(written.id, { takenBy: "run 7" }, { actor: "owner", checkCurrent: untaken });
    assert.deepEqual([taken?.id, taken?.type, taken?.fields], [written.id, "errand", { words: "post the letters", takenBy: "run 7" }]);
    assert.deepEqual((await lib.get(written.id))?.fields, { words: "post the letters", takenBy: "run 7" }, "the edit is kept");
    const history = await lib.history({ id: written.id });
    assert.deepEqual([history.length, history.at(-1)!.action, history.at(-1)!.actor], [2, "updated", "owner"]);
    await assert.rejects(lib.editStoryRecord(written.id, { takenBy: "run 8" }, { checkCurrent: untaken }), /already taken by run 7/);
    await assert.rejects(lib.editStoryRecord(written.id, { said: "no words" }), { name: "SchemaError" });
    await assert.rejects(lib.editStoryRecord(written.id, { words: "" }), { name: "SchemaError" });
    const story = await lib.addStory({ title: "Through the side door" });
    await assert.rejects(lib.editStoryRecord(story.id, { title: "Edited from a story kind" }), { name: "UnknownTypeError" }, "a core kind has its own edit");
    const voiced = await lib.createPluginRecord("voice.note", { words: "park the globe idea" });
    await assert.rejects(lib.editStoryRecord(voiced.id, { takenBy: "run 9" }), { name: "UnknownTypeError" }, "a plugin's kind has its own edit");
    assert.equal(await lib.editStoryRecord("errand_000000000000", { takenBy: "run 9" }), null);
    assert.deepEqual((await lib.get(written.id))?.fields, { words: "post the letters", takenBy: "run 7" }, "a refused edit writes nothing");
    assert.deepEqual((await lib.get(story.id))?.fields, story.fields);
    assert.deepEqual((await lib.get(voiced.id))?.fields, { words: "park the globe idea" });
    assert.deepEqual((await lib.history()).map((entry) => entry.recordId), [written.id, written.id, story.id, voiced.id], "nothing else was written");
  });
});

test("1.50 · attachMedia keeps a file beside a live record, with its type, size and SHA-256, out of the record's history; media lists them and mediaFile reads one back exactly; a record that is not live, a file past 10 MB and a name taken by other bytes are refused, unless replacing", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const note = await lib.defineTerm({ term: "Approved look", meaning: "The forest at dusk, as the owner approved it." });
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 0xff]);
    const sha256 = createHash("sha256").update(png).digest("hex");
    const before = (await lib.history()).length;

    const attached = await lib.attachMedia(note.id, { name: "dusk.png", type: "image/png", bytes: png }, { actor: "session:media-test" });
    assert.equal(attached.outcome, "added");
    assert.deepEqual([attached.recordId, attached.name, attached.type, attached.size, attached.sha256, attached.addedBy], [note.id, "dusk.png", "image/png", png.length, sha256, "session:media-test"]);
    assert.equal((await lib.history()).length, before, "the bytes are not written into the record's history");
    const listed = await lib.media(note.id);
    assert.deepEqual(listed, [{ recordId: note.id, name: "dusk.png", type: "image/png", size: png.length, sha256, addedAt: attached.addedAt, addedBy: "session:media-test" }]);
    const file = await lib.mediaFile(note.id, "dusk.png");
    assert.deepEqual(file?.bytes, png, "read back exactly");
    assert.equal(file?.sha256, sha256);
    assert.equal(await lib.mediaFile(note.id, "other.png"), null);
    assert.deepEqual(await lib.media("glossary_000000000000"), []);

    assert.equal((await lib.attachMedia(note.id, { name: "dusk.png", type: "image/png", bytes: png })).outcome, "same");
    const redrawn = Uint8Array.from([...png, 7]);
    await assert.rejects(lib.attachMedia(note.id, { name: "dusk.png", type: "image/png", bytes: redrawn }), /already holds other bytes.*replace/s);
    assert.deepEqual((await lib.mediaFile(note.id, "dusk.png"))?.bytes, png, "a refusal changes nothing");
    const replaced = await lib.attachMedia(note.id, { name: "dusk.png", type: "image/png", bytes: redrawn }, { replace: true });
    assert.deepEqual([replaced.outcome, replaced.size], ["replaced", redrawn.length]);
    assert.deepEqual((await lib.mediaFile(note.id, "dusk.png"))?.bytes, redrawn);

    const cap = new Uint8Array(10 * 1024 * 1024);
    assert.equal((await lib.attachMedia(note.id, { name: "clip.mp4", type: "video/mp4", bytes: cap })).size, cap.length);
    await assert.rejects(lib.attachMedia(note.id, { name: "long.mp4", type: "video/mp4", bytes: new Uint8Array(cap.length + 1) }), /10 MB/);
    await assert.rejects(lib.attachMedia("glossary_000000000000", { name: "dusk.png", type: "image/png", bytes: png }), /no live record/);
    const gone = await lib.defineTerm({ term: "Old look", meaning: "Retired." });
    await lib.retire(gone.id, "overtaken");
    await assert.rejects(lib.attachMedia(gone.id, { name: "dusk.png", type: "image/png", bytes: png }), /no live record/);
    await assert.rejects(lib.attachMedia(note.id, { name: "../dusk.png", type: "image/png", bytes: png }), /file name/);
    await assert.rejects(lib.attachMedia(note.id, { name: "dusk.png", type: "a png", bytes: png }), /media type/);
    assert.deepEqual((await lib.media(note.id)).map((entry) => entry.name), ["clip.mp4", "dusk.png"], "in name order, the refused ones not kept");
  });
});

test("1.67 · attaching media to an id that is no live record, never written or retired, is refused naming the project whose library was searched, keeping nothing", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const gone = await lib.defineTerm({ term: "Old look", meaning: "Retired." });
    await lib.retire(gone.id, "overtaken");
    const file = { name: "dusk.png", type: "image/png", bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]) };

    const ids = ["glossary_000000000000", gone.id];
    const refusalOf = (id: string) => lib.attachMedia(id, file).then(
      ({ outcome }) => outcome,
      (error: unknown) => String(error),
    );

    assert.deepEqual(
      await Promise.all(ids.map(refusalOf)),
      ids.map((id) => `Error: no live record ${id} in project "${name}": a file is kept only beside a live record`),
    );
    assert.deepEqual(await Promise.all(ids.map((id) => lib.media(id))), [[], []], "nothing is kept");
  });
});

test("5.37 the library's health worklist holds a plugin's story's capability verified before its plugin's main moved, naming the commit and storytree health plugin <plugin>", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const story = await lib.addStory({ title: "Mick's dev loop" });
    const capability = await lib.addCapability({ title: "Guidance check", story: story.id });
    const contract = await lib.addContract({ title: "1.1 · Checks the guidance", capability: capability.id });
    await lib.setProposed(capability.id, false);
    const recorded = await lib.recordVerified(contract.id, "failing");
    const plugins = new Map([[story.id, { plugin: "micks-dev-loop", commit: "5f1e2d3c", at: new Date(Date.parse(recorded.at) + 1000).toISOString() }]]);

    const waits = (await lib.healthWorklist({ plugins })).find((item) => item.capability === capability.id)?.waits;
    assert.match(waits?.note ?? "", /5f1e2d3c/, "held on the plugin's commit");
    assert.match(waits?.note ?? "", /storytree health plugin micks-dev-loop/);
    await lib.close();
  });
});
