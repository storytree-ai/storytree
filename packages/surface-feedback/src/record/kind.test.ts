import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { connect, useStoryKinds, type Library } from "@storytree/library";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "@storytree/library/testing/pg";
import { workRecords } from "@storytree/work-records";

import { feedbackKinds, feedbackScreenshot, routeFeedback, sendFeedback } from "./kind.js";

useStoryKinds(feedbackKinds);

async function withProject(body: (library: Library) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    await body(await storytree.openProject(name));
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
}

function untyped(value: unknown): never {
  return value as never;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function fieldsOf(lib: Library, id: string): Promise<Record<string, unknown> | undefined> {
  return (await lib.get(id))?.fields as Record<string, unknown> | undefined;
}

test("3.4 · sendFeedback writes a feedback record, with the element it points at, and keeps its screenshot and the crop to that element beside it as the record's media (screenshot.jpg, element.jpg), out of the record's history; feedbackScreenshot returns the bytes, and none for a note sent without one; a send whose picture cannot be kept leaves no live record and throws", async () => {
  await withProject(async (lib) => {
    const note = {
      text: "The arcs drawer hides the island I clicked",
      surface: "arcs",
      story: "arc-surface",
      selection: "story_000000000001",
      project: "site",
      version: "0.3.99",
      window: { width: 1440, height: 960 },
      theme: "dark" as const,
      at: "2026-10-21T12:00:00.000Z",
    };
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
    const sent = await sendFeedback(lib, note, { screenshot: jpeg, actor: "session:feedback-test" });
    assert.match(sent.id, /^feedback_[0-9a-f]{12}$/);
    assert.equal(sent.type, "feedback");
    assert.deepEqual(sent.fields, { ...note, status: "new", screenshot: true });
    assert.deepEqual((await lib.list("feedback")).map(({ id }) => id), [sent.id]);
    assert.deepEqual(await feedbackScreenshot(lib, sent.id), jpeg);
    assert.deepEqual(
      (await lib.media(sent.id)).map(({ recordId, name, type, size, sha256: hash }) => ({ recordId, name, type, size, sha256: hash })),
      [{ recordId: sent.id, name: "screenshot.jpg", type: "image/jpeg", size: jpeg.length, sha256: sha256(jpeg) }],
      "the window picture is the record's media screenshot.jpg",
    );
    const history = await lib.history({ id: sent.id });
    assert.equal(history.length, 1);
    assert.equal(history[0]!.actor, "session:feedback-test");
    assert.equal(JSON.stringify(history[0]!.record).includes("screenshot\":true"), true, "the history says a screenshot was taken");
    assert.ok(JSON.stringify(history[0]!.record).length < 2_000, "the picture's bytes are not copied into the history");

    const plain = await sendFeedback(lib, { ...note, text: "No picture this time" });
    assert.equal(plain.fields.screenshot, false);
    assert.equal(await feedbackScreenshot(lib, plain.id), null);
    assert.deepEqual(await lib.media(plain.id), [], "a note sent without a picture has no media");
    assert.equal(await feedbackScreenshot(lib, sent.id, { element: true }), null, "a note sent without a crop has none");

    const anchor = {
      selector: "#arcs > button:nth-of-type(2)",
      tag: "button",
      role: "button",
      name: "Close",
      text: "Close",
      marks: ['section[data-surface-id="arcs"]'],
      components: ["ArcsDrawer"],
      box: { x: 10, y: 20, width: 60, height: 24 },
      styles: { color: "rgb(236, 234, 227)" },
      html: '<button type="button">Close</button>',
    };
    const crop = Uint8Array.from([0xff, 0xd8, 9, 0xff, 0xd9]);
    const pointed = await sendFeedback(lib, { ...note, anchor }, { screenshot: jpeg, crop });
    assert.deepEqual(pointed.fields, { ...note, anchor, status: "new", screenshot: true, crop: true });
    assert.deepEqual(await feedbackScreenshot(lib, pointed.id, { element: true }), crop);
    assert.deepEqual(await feedbackScreenshot(lib, pointed.id), jpeg);
    assert.deepEqual(
      (await lib.media(pointed.id)).map(({ name, type, size, sha256: hash }) => ({ name, type, size, sha256: hash })),
      [
        { name: "element.jpg", type: "image/jpeg", size: crop.length, sha256: sha256(crop) },
        { name: "screenshot.jpg", type: "image/jpeg", size: jpeg.length, sha256: sha256(jpeg) },
      ],
      "the crop is the record's media element.jpg, beside screenshot.jpg",
    );
    await assert.rejects(sendFeedback(lib, { ...note, anchor }, { crop }), /only with its window picture/, "a crop is kept only with its window picture");
    await assert.rejects(sendFeedback(lib, untyped({ ...note, anchor: { ...anchor, html: "x".repeat(2049) } })), (error: Error) => error.name === "SchemaError", "an anchor's HTML is at most 2 KB");
    assert.equal(await feedbackScreenshot(lib, "feedback_000000000000"), null);

    await assert.rejects(sendFeedback(lib, untyped({ ...note, text: "" })), (error: Error) => error.name === "SchemaError", "a note with no text is refused");
    await assert.rejects(sendFeedback(lib, untyped({ ...note, surface: undefined }), { screenshot: jpeg }), (error: Error) => error.name === "SchemaError", "a note with no surface is refused");
    assert.equal((await lib.list("feedback")).length, 3, "a refused note writes nothing");
    assert.equal((await lib.history()).length, 3, "nor any history");

    const tooBig = new Uint8Array(10 * 1024 * 1024 + 1);
    await assert.rejects(sendFeedback(lib, { ...note, text: "A picture past 10 MB" }, { screenshot: tooBig }), /screenshot\.jpg is 10,485,761 bytes; a file kept in the library is at most 10 MB/);
    const unkept = (await lib.history()).slice(3);
    assert.deepEqual(unkept.map(({ type, action }) => ({ type, action })), [{ type: "feedback", action: "created" }, { type: "feedback", action: "retired" }], "the record written for the send is retired");
    assert.equal(unkept[0]!.recordId, unkept[1]!.recordId);
    assert.equal(await lib.get(unkept[0]!.recordId), null, "no live record is left for a send whose picture could not be kept");
    assert.deepEqual((await lib.list("feedback")).map(({ id }) => id).sort(), [sent.id, plain.id, pointed.id].sort());
  });
});

test("3.5 · routeFeedback marks a new feedback record routed with its route, target and reason; a missing, non-feedback or already routed record is refused with nothing written, and a routed record must carry its route and reason", async () => {
  await withProject(async (lib) => {
    const note = { text: "The gear menu hides the version", surface: "gear", version: "0.3.99", window: { width: 800, height: 600 }, theme: "light" as const, at: "2026-10-24T09:00:00.000Z" };
    const arc = await workRecords(lib).createArc({ title: "Gear", intent: "An intent", endState: "An end state" });
    const sent = await sendFeedback(lib, note);
    const routed = await routeFeedback(lib, sent.id, { route: "increment", routedTo: "increment_000000000001", routeReason: "The gear menu's arc owns it" }, { actor: "session:manager" });
    const expected = { ...note, status: "routed", screenshot: false, route: "increment", routedTo: "increment_000000000001", routeReason: "The gear menu's arc owns it" };
    assert.deepEqual(routed?.fields, expected);
    assert.deepEqual(await fieldsOf(lib, sent.id), expected, "the route is written");
    assert.equal((await lib.history({ id: sent.id })).at(-1)!.actor, "session:manager");

    await assert.rejects(routeFeedback(lib, sent.id, { route: "closed", arc: arc.id, routeReason: "again" }), /already routed/);
    assert.deepEqual(await fieldsOf(lib, sent.id), expected, "a second route writes nothing");
    assert.equal(await routeFeedback(lib, "feedback_000000000000", { route: "closed", arc: arc.id, routeReason: "gone" }), null);
    assert.equal(await routeFeedback(lib, arc.id, { route: "closed", arc: arc.id, routeReason: "not a note" }), null);
    assert.equal((await fieldsOf(lib, arc.id))?.title, "Gear", "a record of another kind is left as it is");

    const other = await sendFeedback(lib, { ...note, text: "Another" });
    await assert.rejects(routeFeedback(lib, other.id, untyped({ route: "closed", arc: arc.id, routeReason: "" })), (error: Error) => error.name === "SchemaError", "a route needs its reason");
    assert.equal((await fieldsOf(lib, other.id))?.status, "new", "a refused route writes nothing");
    const closed = await routeFeedback(lib, other.id, { route: "closed", arc: arc.id, routeReason: "Covered by increment_000000000002" });
    assert.equal(closed?.fields.status, "routed");
    assert.equal(closed?.fields.route, "closed");
    assert.equal(closed?.fields.routedTo, undefined);
  });
});

test("3.6 · routeFeedback to an increment or question copies that target's arc into the note's one arc field in the same routed write; routing to closed stores the live arc the route names, a closed route naming no arc or a record that is not a live arc is refused with nothing written, and an already routed note keeps its placement", async () => {
  await withProject(async (lib) => {
    const arc = await workRecords(lib).createArc({ title: "Messages", intent: "Place feedback", endState: "Feedback is placed" });
    const increment = await workRecords(lib).addIncrement({ arc: arc.id, title: "Place it", objective: "Write the arc", body: "Red then green" });
    const question = await workRecords(lib).raiseQuestion({ arc: arc.id, title: "Which surface?", stakes: "Placement needs one.", statement: "Which?", context: "Two.", options: "Arcs or board." });
    const note = { text: "The gear menu hides the version", surface: "gear", version: "0.3.99", window: { width: 800, height: 600 }, theme: "light" as const, at: "2026-10-24T09:00:00.000Z" };
    const forIncrement = await sendFeedback(lib, note);
    const forQuestion = await sendFeedback(lib, { ...note, text: "Which question?" });
    const forClosed = await sendFeedback(lib, { ...note, text: "Close it" });

    const routed = await routeFeedback(lib, forIncrement.id, { route: "increment", routedTo: increment.id, routeReason: "Its arc owns it" });
    assert.equal((routed?.fields as Record<string, unknown>).arc, arc.id);
    const history = await lib.history({ id: forIncrement.id });
    assert.deepEqual(history.map(({ action }) => action), ["created", "updated"], "placement is part of the one routed write");
    assert.equal(history.at(-1)?.record.fields.arc, arc.id);
    const placed = await fieldsOf(lib, forIncrement.id);
    await assert.rejects(routeFeedback(lib, forIncrement.id, { route: "closed", arc: arc.id, routeReason: "Again" }), /already routed/);
    assert.deepEqual(await fieldsOf(lib, forIncrement.id), placed, "a second route changes neither route nor placement");

    const answered = await routeFeedback(lib, forQuestion.id, { route: "question", routedTo: question.id, routeReason: "Its question owns it" });
    assert.equal((answered?.fields as Record<string, unknown>).arc, arc.id);
    const own = await workRecords(lib).createArc({ title: "Own notes", intent: "Where a closed note sits", endState: "Every note is placed" });
    const gone = await workRecords(lib).createArc({ title: "Retired", intent: "Gone", endState: "Gone" });
    await lib.retire(gone.id, "no longer wanted");
    const unplaced = async (): Promise<void> => {
      const fields = (await fieldsOf(lib, forClosed.id))!;
      assert.deepEqual([fields.status, Object.hasOwn(fields, "arc")], ["new", false], "a refused route writes nothing");
    };
    await assert.rejects(routeFeedback(lib, forClosed.id, { route: "closed", routeReason: "Nothing to do" }), /arc/, "a closed route naming no arc is refused");
    await unplaced();
    for (const [what, named] of [["an increment", increment.id], ["a question", question.id], ["a retired arc", gone.id], ["no record", "arc_000000000000"]] as const) {
      await assert.rejects(routeFeedback(lib, forClosed.id, { route: "closed", arc: named, routeReason: "Nothing to do" }), /arc/, `${what} is not a live arc`);
      await unplaced();
    }
    const closed = await routeFeedback(lib, forClosed.id, { route: "closed", arc: own.id, routeReason: "Nothing to do" });
    assert.equal(closed?.fields.status, "routed");
    assert.equal(closed?.fields.arc, own.id, "closed stores the arc the route names");
    const closedHistory = await lib.history({ id: forClosed.id });
    assert.deepEqual(closedHistory.map(({ action }) => action), ["created", "updated"], "placement is part of the one routed write");
    assert.equal(closedHistory.at(-1)?.record.fields.arc, own.id);
    assert.deepEqual((await workRecords(lib).arcMessages(own.id)).map(({ record }) => record.id), [forClosed.id]);
    await assert.rejects(routeFeedback(lib, forClosed.id, { route: "closed", arc: arc.id, routeReason: "Again" }), /already routed/);
    assert.equal((await fieldsOf(lib, forClosed.id))?.arc, own.id, "an already routed closed note keeps its placement");
  });
});

test("3.7 · a feedback route replacing an FYI or question that does not exist is refused naming the project whose library was searched, and the note stays new", async () => {
  await withProject(async (lib) => {
    const arc = await workRecords(lib).createArc({ title: "Gear", intent: "An intent", endState: "An end state" });
    const note = { text: "The gear menu hides the version", surface: "gear", version: "0.3.99", window: { width: 800, height: 600 }, theme: "light" as const, at: "2026-10-24T09:00:00.000Z" };
    const sent = await sendFeedback(lib, note);
    const { cursor } = await lib.changesSince(0);
    for (const missing of ["fyi_000000000000", "question_000000000000"]) {
      await assert.rejects(
        routeFeedback(lib, sent.id, { route: "closed", arc: arc.id, routeReason: "Already said", replaces: [missing] }),
        { name: "RangeError", message: `"${missing}" is no FYI or question in project "${lib.name}"; nothing was written` },
      );
    }
    assert.equal((await fieldsOf(lib, sent.id))?.status, "new");
    assert.deepEqual((await lib.changesSince(cursor)).changes, []);
  });
});
