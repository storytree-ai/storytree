import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { connect, useStoryKinds, type Library } from "@storytree/library";
import { VerbRefusal, type DoorWords, type Verb, type VerbContext, type VerbInputs } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

import { feedbackKinds, routeFeedback, sendFeedback, type FeedbackNote } from "../record/kind.js";
import { FEEDBACK_FAMILIES } from "./verbs.js";

useStoryKinds(feedbackKinds);

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const verbOf = (name: string) => FEEDBACK_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === name) as Verb<VerbInputs, VerbContext>;
const [list, show, route] = [verbOf("list"), verbOf("show"), verbOf("route")];

async function aProject(t: TestContext): Promise<{ library: Library; context: VerbContext }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  const folder = await mkdtemp(join(tmpdir(), "feedback-"));
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
      await rm(folder, { recursive: true, force: true });
    }
  });
  return { library, context: { library, project, session: "person:test", folder, writer: { actor: "session:manager" } } };
}

const note = (text: string, at: string): FeedbackNote => ({ text, surface: "arcs", story: "story_000000000001", version: "0.3.99", window: { width: 1440, height: 960 }, theme: "dark", at });

test("4.1 · `feedback list` shows each new feedback note, oldest first, with its id, time, surface, story and text, and whether it has a screenshot; routed notes only with --all, each with its route", async (t) => {
  const { library, context } = await aProject(t);
  assert.equal((await list.act({ all: false }, context, WORDS)).text, "No feedback notes wait to be routed.");

  const later = await sendFeedback(library, note("The drawer hides the island", "2026-10-24T10:00:00.000Z"), { screenshot: Uint8Array.from([0xff, 0xd8]) });
  const earlier = await sendFeedback(library, note("The gear menu is slow", "2026-10-24T09:00:00.000Z"));
  const done = await sendFeedback(library, note("Already handled", "2026-10-24T08:00:00.000Z"));
  const own = await workRecords(library).createArc({ title: "Own notes", intent: "An intent", endState: "An end state" });
  await routeFeedback(library, done.id, { route: "closed", arc: own.id, routeReason: "Covered by increment_000000000009" });

  const waiting = (await list.act({ all: false }, context, WORDS)).text;
  assert.match(waiting, /^2 feedback notes wait to be routed:/);
  assert.ok(waiting.indexOf(earlier.id) < waiting.indexOf(later.id), "oldest first");
  assert.ok(!waiting.includes(done.id), "a routed note is not offered again");
  assert.match(waiting, new RegExp(`${later.id}  2026-10-24T10:00:00.000Z  arcs \\(story_000000000001\\)  \\[screenshot\\]\\n    The drawer hides the island`));
  assert.match(waiting, new RegExp(`${earlier.id}  2026-10-24T09:00:00.000Z  arcs \\(story_000000000001\\)\\n    The gear menu is slow`));

  const all = (await list.act({ all: true }, context, WORDS)).text;
  assert.match(all, /^2 feedback notes wait to be routed, 1 routed:/);
  assert.match(all, new RegExp(`${done.id}.*\\n    Already handled  → closed: Covered by increment_000000000009`));
});

test("4.2 · `feedback route <feedback> --to increment|question|closed --reason` marks a new note routed with its route, target and reason; an increment or question target must be a live record of that kind, an already routed note or a non-feedback id is refused with nothing written", async (t) => {
  const { library, context } = await aProject(t);
  const arc = await workRecords(library).createArc({ title: "Arcs drawer", intent: "An intent", endState: "An end state" });
  const work = await workRecords(library).addIncrement({ arc: arc.id, title: "Keep the island in view", objective: "It stays in view", body: "…" });
  const sent = await sendFeedback(library, note("The drawer hides the island", "2026-10-24T10:00:00.000Z"));
  const refused = async (input: Record<string, string>, pattern: RegExp) => {
    await assert.rejects(route.act(input, context, WORDS), (error: Error) => error instanceof VerbRefusal && pattern.test(error.message));
    assert.equal(((await library.get(sent.id))!.fields as Record<string, unknown>).status, "new", "a refusal writes nothing");
  };

  await refused({ feedback: sent.id, to: "question", target: work.id, reason: "r" }, /is an increment, not a question/);
  await refused({ feedback: sent.id, to: "increment", reason: "r" }, /--target/);
  await refused({ feedback: sent.id, to: "closed", arc: arc.id, target: work.id, reason: "r" }, /no --target/);
  await refused({ feedback: sent.id, to: "elsewhere", reason: "r" }, /--to is one of/);
  await refused({ feedback: arc.id, to: "closed", arc: arc.id, reason: "r" }, /is an arc, not a feedback note/);
  await refused({ feedback: "feedback_000000000000", to: "closed", arc: arc.id, reason: "r" }, /no feedback note/);

  const answer = await route.act({ feedback: sent.id, to: "increment", target: work.id, reason: "The arcs drawer's arc owns it" }, context, WORDS);
  assert.equal(answer.text, `Routed ${sent.id} to increment ${work.id}.`);
  const routed = (await library.get(sent.id))!;
  const fields = routed.fields as Record<string, unknown>;
  assert.deepEqual([fields.status, (routed.fields as Record<string, unknown>).route, (routed.fields as Record<string, unknown>).routedTo, (routed.fields as Record<string, unknown>).routeReason], ["routed", "increment", work.id, "The arcs drawer's arc owns it"]);
  assert.equal((await library.history({ id: sent.id })).at(-1)!.actor, "session:manager");

  await assert.rejects(route.act({ feedback: sent.id, to: "closed", arc: arc.id, reason: "again" }, context, WORDS), (error: Error) => error instanceof VerbRefusal && /already routed: increment/.test(error.message));
  assert.equal(((await library.get(sent.id))!.fields as Record<string, unknown>).route, "increment", "a second route writes nothing");
});

test("4.3 · `feedback show <feedback> [--screenshot <file>]` prints the note whole with the element it points at and, given a file, writes its screenshot JPEG there and the element's crop beside it; a note sent without one says so", async (t) => {
  const { library, context } = await aProject(t);
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const crop = Uint8Array.from([0xff, 0xd8, 7, 0xff, 0xd9]);
  const anchor = {
    selector: "#arcs > button:nth-of-type(2)",
    tag: "button",
    role: "button",
    name: "Close",
    text: "Close now",
    marks: ['section[data-surface-id="arcs"]'],
    components: ["CloseButton", "ArcsDrawer"],
    box: { x: 10, y: 20, width: 60, height: 24 },
    styles: { color: "rgb(1, 2, 3)", "font-size": "15px" },
    html: '<button type="button">Close <b>now</b></button>',
    drawn: { kind: "gate" as const, story: "story_a", between: ["capability_a", "capability_b"] as [string, string], name: "A ↔ B", box: { x: 10, y: 20, width: 60, height: 24 } },
  };
  const pictured = await sendFeedback(library, { ...note("The drawer hides the island\nwhen I click it", "2026-10-24T10:00:00.000Z"), selection: "story_000000000002", project: "site", anchor }, { screenshot: jpeg, crop });
  const plain = await sendFeedback(library, note("No picture", "2026-10-24T11:00:00.000Z"));

  const shown = (await show.act({ feedback: pictured.id, screenshot: "shot.jpg" }, context, WORDS)).text;
  for (const line of ["surface: arcs", "story: story_000000000001", "selection: story_000000000002", "project: site", "version: 0.3.99", "window: 1440×960, dark", "text: The drawer hides the island\nwhen I click it"]) {
    assert.ok(shown.includes(line), `shows ${line}`);
  }
  assert.ok(shown.includes([
    "element: #arcs > button:nth-of-type(2)",
    '  button, role button, named "Close", 60×24 at 10,20',
    "  text: Close now",
    "  components: CloseButton < ArcsDrawer",
    '  marks: section[data-surface-id="arcs"]',
    "  styles: color: rgb(1, 2, 3); font-size: 15px",
    '  drawn: gate story_a, capability_a ↔ capability_b "A ↔ B"',
    '  html: <button type="button">Close <b>now</b></button>',
  ].join("\n")), `shows the element:\n${shown}`);
  assert.ok(shown.includes(`screenshot: saved to ${join(context.folder, "shot.jpg")}`));
  assert.deepEqual(new Uint8Array(await readFile(join(context.folder, "shot.jpg"))), jpeg);
  assert.ok(shown.includes(`element picture: saved to ${join(context.folder, "shot.element.jpg")}`));
  assert.deepEqual(new Uint8Array(await readFile(join(context.folder, "shot.element.jpg"))), crop);

  assert.match((await show.act({ feedback: plain.id, screenshot: "none.jpg" }, context, WORDS)).text, /screenshot: none was sent with this note/);
  await assert.rejects(readFile(join(context.folder, "none.jpg")), { code: "ENOENT" });
  assert.match((await show.act({ feedback: pictured.id }, context, WORDS)).text, /screenshot: yes; save it with --screenshot/);

  const arc = await workRecords(library).createArc({ title: "Messages", intent: "Place feedback", endState: "Feedback is placed" });
  const work = await workRecords(library).addIncrement({ arc: arc.id, title: "Place it", objective: "Write the arc", body: "Red then green" });
  await routeFeedback(library, plain.id, { route: "increment", routedTo: work.id, routeReason: "Its arc owns it" });
  const placed = (await show.act({ feedback: plain.id }, context, WORDS)).text;
  assert.ok(placed.includes(`arc: ${arc.id}`), `shows the routed note's arc:\n${placed}`);
});

test("4.25 · feedback route --replaces a,b records on the routed note the earlier messages it replaces; an id that is no message's is refused and the note stays unrouted", async (t) => {
  const { library, context } = await aProject(t);
  const earlier = await sendFeedback(library, note("The drawer hides the island", "2026-10-24T09:00:00.000Z"));
  const fyi = await workRecords(library).recordFyi({ title: "A pull request opened", what: "It is open", about: "PR #31", by: "watcher" });
  const voice = "voice.note_0123456789ab";
  const own = await workRecords(library).createArc({ title: "Own notes", intent: "An intent", endState: "An end state" });
  const sent = await sendFeedback(library, note("The drawer still hides the island", "2026-10-24T10:00:00.000Z"));
  const other = await sendFeedback(library, note("Unrelated", "2026-10-24T11:00:00.000Z"));

  for (const [bad, replaces] of [["fyi_000000000000", `${earlier.id},fyi_000000000000`], ["nonsense", "nonsense"], ["question_000000000000", "question_000000000000"]] as const) {
    await assert.rejects(route.act({ feedback: sent.id, to: "closed", arc: own.id, reason: "Covered", replaces }, context, WORDS), (error: Error) => error instanceof VerbRefusal && error.message.includes(bad), `refuses ${bad}`);
    const fields = (await library.get(sent.id))!.fields as Record<string, unknown>;
    assert.deepEqual([fields.status, fields.replaces], ["new", undefined], "a refusal leaves the note unrouted and writes nothing");
  }

  const answer = await route.act({ feedback: sent.id, to: "closed", arc: own.id, reason: "Covered", replaces: `${earlier.id},${fyi.id},${voice}` }, context, WORDS);
  assert.equal(answer.text, `Routed ${sent.id} to closed.`);
  const routed = (await library.get(sent.id))!.fields as Record<string, unknown>;
  assert.deepEqual([routed.status, routed.replaces], ["routed", [earlier.id, fyi.id, voice]]);
  await route.act({ feedback: other.id, to: "closed", arc: own.id, reason: "Nothing replaced" }, context, WORDS);
  assert.equal(((await library.get(other.id))!.fields as Record<string, unknown>).replaces, undefined, "a note routed without --replaces carries none");
});

test("4.26 · `feedback route <feedback> --to closed --arc <arc>` stores that arc on the note, which then shows among the arc's messages; a closed route naming no --arc is refused, saying to name the project's own-notes arc when none fits, as is --arc on an increment or question route, each with nothing written", async (t) => {
  const { library, context } = await aProject(t);
  const own = await workRecords(library).createArc({ title: "Own notes", intent: "Where closed notes sit", endState: "Every note is placed" });
  const other = await workRecords(library).createArc({ title: "Other arc", intent: "Elsewhere", endState: "Elsewhere" });
  const work = await workRecords(library).addIncrement({ arc: other.id, title: "Keep the island in view", objective: "It stays in view", body: "…" });
  const sent = await sendFeedback(library, note("Already covered elsewhere", "2026-10-24T10:00:00.000Z"));
  const unrouted = async (): Promise<void> => {
    const fields = (await library.get(sent.id))!.fields as Record<string, unknown>;
    assert.deepEqual([fields.status, Object.hasOwn(fields, "arc")], ["new", false], "a refusal writes nothing");
  };

  await assert.rejects(route.act({ feedback: sent.id, to: "closed", reason: "Covered" }, context, WORDS), (error: Error) => error instanceof VerbRefusal && /--arc/.test(error.message) && /own-notes/.test(error.message));
  await unrouted();
  await assert.rejects(route.act({ feedback: sent.id, to: "increment", target: work.id, arc: other.id, reason: "r" }, context, WORDS), (error: Error) => error instanceof VerbRefusal && /--arc/.test(error.message));
  await unrouted();
  await assert.rejects(route.act({ feedback: sent.id, to: "question", target: work.id, arc: other.id, reason: "r" }, context, WORDS), (error: Error) => error instanceof VerbRefusal && /--arc/.test(error.message));
  await unrouted();
  await assert.rejects(route.act({ feedback: sent.id, to: "closed", arc: work.id, reason: "Covered" }, context, WORDS), (error: Error) => error instanceof VerbRefusal && /arc/.test(error.message));
  await unrouted();

  const answer = await route.act({ feedback: sent.id, to: "closed", arc: own.id, reason: "Covered" }, context, WORDS);
  assert.equal(answer.text, `Routed ${sent.id} to closed.`);
  assert.equal(((await library.get(sent.id))!.fields as Record<string, unknown>).arc, own.id);
  assert.deepEqual((await workRecords(library).arcMessages(own.id)).map(({ record }) => record.id), [sent.id]);
  assert.deepEqual(await workRecords(library).arcMessages(other.id), [], "the note shows on no other arc");
});

test("4.27 · A feedback command naming a note or target the library does not hold is refused naming the project searched", async (t) => {
  const { context } = await aProject(t);
  const never = "feedback_000000000000";
  const answerTo = (command: typeof show, input: Record<string, string>) => command.act(input, context, WORDS).then(
    (answer) => `answered: ${answer.text}`,
    (error: unknown) => (error instanceof VerbRefusal ? error.message : `failed: ${String(error)}`),
  );

  assert.deepEqual(
    {
      show: await answerTo(show, { feedback: never }),
      route: await answerTo(route, { feedback: never, to: "closed", arc: "arc_000000000000", reason: "r" }),
      increment: await answerTo(route, { feedback: never, to: "increment", target: "increment_000000000000", reason: "r" }),
      question: await answerTo(route, { feedback: never, to: "question", target: "question_000000000000", reason: "r" }),
    },
    {
      show: `no feedback note "${never}" in project "${context.project}"`,
      route: `no feedback note "${never}" in project "${context.project}"`,
      increment: `increment_000000000000 is no live record in project "${context.project}", not an increment`,
      question: `question_000000000000 is no live record in project "${context.project}", not a question`,
    },
  );
});
