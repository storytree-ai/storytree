import assert from "node:assert/strict";
import { test } from "node:test";

import type { Library } from "@storytree/library";
import { withLibrary } from "@storytree/library/testing/pg";

const frontDoor = () => import("./index.js");

const WORK_METHODS = [
  "addIncrement", "advanceIncrement", "returnIncrement", "closeIncrement", "correctIncrementClosure", "moveIncrement", "editIncrement", "pendChange", "pendChanges", "pendNew", "stalePending", "applyPending", "dropPending", "trimPending", "settleClosedPending", "openListing",
  "createArc", "editArc", "arcsFor", "parkArc", "unparkArc", "arcView", "arcViews", "boardArcs", "closedArcs", "arcMessages",
  "addWait", "removeWait", "waitHolds", "addWaitFor", "removeWaitFor", "waitsFor", "holds", "tellUntold", "investigateFlake",
  "raiseQuestion", "settleQuestion", "questions", "heldOnQuestion", "checkQuestion", "renewQuestion", "editQuestion", "linkNamedEvidence", "moveQuestion", "lapsedQuestions", "retireQuestion",
  "predictQuestion", "questionPrediction", "scoreQuestion", "prepQuestion", "questionDeviation", "retireQuestionByRule", "questionsRetiredByRule",
  "recordFyi", "unheardFyis", "fyisWith", "offeredFyis", "heldBackFyis", "nameFyiReason", "unplacedFyis", "fyisTouching", "markFyisHeard", "markFyisUnheard", "placeFyis",
  "overtakenBy", "workSurvey",
] as const satisfies readonly (keyof Library)[];

type WorkCalls = Pick<Library, (typeof WORK_METHODS)[number]>;
type Method = (...args: unknown[]) => Promise<unknown>;

const BY = { actor: "session:tester" };
const ASK = { title: "Mailer?", stakes: "Delivery", statement: "Which mailer?", context: "Sign-up", options: "1. Mailgun 2. Postmark", recommendation: "Mailgun" };

async function said(call: () => Promise<unknown>): Promise<{ answer: unknown } | { refusal: string; message: string }> {
  try {
    return { answer: await call() };
  } catch (error) {
    return { refusal: (error as Error).constructor.name, message: (error as Error).message };
  }
}

async function run(library: Library, work: WorkCalls) {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ story: story.id, title: "Email form" });
  const calls: [string, Awaited<ReturnType<typeof said>>][] = [];
  const call = async <T>(step: string, made: () => Promise<T>): Promise<T> => {
    const result = await said(made);
    calls.push([step, result]);
    return ("answer" in result ? result.answer : undefined) as T;
  };

  const arc = await call("createArc", () => work.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" }, BY));
  const mailer = await call("createArc again", () => work.createArc({ title: "Mailer", intent: "Send email", endState: "Email arrives" }, BY));
  const increment = await call("addIncrement", () => work.addIncrement({ arc: arc.id, title: "Form", objective: "Build it", body: "Form and checks", capabilities: [capability.id] }, BY));
  const question = await call("raiseQuestion", () => work.raiseQuestion({ arc: arc.id, ...ASK }, BY));
  await call("predictQuestion", () => work.predictQuestion(question.id, { pick: 1, confidence: "high", why: "Its API is simple" }, BY));
  await call("addWait", () => work.addWait(arc.id, mailer.id, "Needs mail", BY));
  await call("advanceIncrement", () => work.advanceIncrement(increment.id, "active", BY));
  const fyi = await call("recordFyi", () => work.recordFyi({ title: "Stuck", what: "No mail key", about: increment.id, by: "session:tester", at: "2026-12-01T00:00:00.000Z", reason: "stuck" }, BY));
  await call("arcView", () => work.arcView(arc.id));
  await call("arcMessages", () => work.arcMessages(arc.id));
  await call("unheardFyis", () => work.unheardFyis());
  await call("markFyisHeard", () => work.markFyisHeard([fyi.id], BY));
  await call("settleQuestion", () => work.settleQuestion(question.id, { answer: "Mailgun" }, BY));
  await call("closeIncrement", () => work.closeIncrement(increment.id, { disposition: "landed", pr: "#1", date: "2026-12-02" }, BY));
  await call("overtakenBy", async () => [...(await work.overtakenBy([increment.id]))]);
  await call("retireQuestion, no id", () => work.retireQuestion("nonsense", "Never asked", BY));
  await call("advanceIncrement, no increment", () => work.advanceIncrement("increment_000000000000", "active", BY));
  await call("createArc, no end state", () => work.createArc({ title: "Half", intent: "Half" } as never, BY));
  await call("addIncrement, no arc", () => work.addIncrement({ arc: "arc_000000000000", title: "Lost", objective: "Lost", body: "Lost" }, BY));
  await call("closeIncrement, already closed", () => work.closeIncrement(increment.id, { disposition: "landed", pr: "#2" }, BY));
  await call("markFyisHeard, no FYI", () => work.markFyisHeard(["fyi_000000000000"], BY));

  const stored = (await library.changesSince(0)).changes.map(({ seq: _seq, ...change }) => change);
  const ids = new Map<string, string>();
  const comparable = JSON.stringify({ calls, stored })
    .replace(/[a-z.]{1,30}_[0-9a-f]{12}/g, (id) => ids.get(id) ?? ids.set(id, `id ${ids.size}`).get(id)!)
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "a time")
    .replaceAll(library.name, "the project");
  return JSON.parse(comparable) as { calls: [string, { answer?: unknown; refusal?: string; message?: string }][]; stored: unknown[] };
}

test("1.1 · A work method called through a library's front door gives the same answer or refusal, and leaves the same stored records, as the same call made on that library", async () => {
  const { workRecords } = await frontDoor();

  await withLibrary(async (library) => {
    assert.deepEqual(WORK_METHODS.filter((name) => typeof library[name] !== "function"), [], "every name listed is a method the library offers");
  });

  const stub: Record<string, Method> = Object.fromEntries(WORK_METHODS.map((name) => [name, async () => "the method the door was made over"]));
  const handing = workRecords(stub as unknown as Library) as unknown as Record<string, Method>;
  assert.deepEqual(WORK_METHODS.filter((name) => typeof handing[name] !== "function"), [], "every work method the library offers is on its front door");
  for (const name of WORK_METHODS) {
    const given = [{}, {}, {}, {}];
    const answer = { from: name };
    let received: unknown[] = [];
    stub[name] = async (...args) => {
      received = args;
      return answer;
    };
    assert.strictEqual(await handing[name]!(...given), answer, `${name} answers as the library does`);
    assert.equal(received.length, given.length, `${name} is given every argument`);
    given.forEach((argument, at) => assert.strictEqual(received[at], argument, `${name} is given argument ${at} unchanged`));

    const refusal = new RangeError(`${name} refuses`);
    stub[name] = async () => {
      throw refusal;
    };
    await assert.rejects(handing[name]!(...given), (error) => error === refusal, `${name} refuses as the library does`);
  }

  const narrowed = workRecords({ arcView: async () => null } as unknown as Library) as unknown as Record<string, Method>;
  assert.deepEqual(WORK_METHODS.filter((name) => typeof narrowed[name] === "function"), ["arcView"], "a narrowed library's door offers what that library has");

  await withLibrary(async (direct) => {
    await withLibrary(async (fronted) => {
      const own = await run(direct, direct);
      const through = await run(fronted, workRecords(fronted));

      assert.deepEqual(
        own.calls.filter(([, result]) => result.refusal !== undefined).map(([step, result]) => [step, result.refusal]),
        [
          ["createArc, no end state", "SchemaError"],
          ["addIncrement, no arc", "MissingReferenceError"],
          ["closeIncrement, already closed", "LifecycleError"],
          ["markFyisHeard, no FYI", "Error"],
        ],
        `the library's own run refuses only what it should: ${JSON.stringify(own.calls.filter(([, result]) => result.refusal !== undefined))}`,
      );
      assert.deepEqual(through.calls, own.calls);
      assert.deepEqual(through.stored, own.stored);
    });
  });
});

test("1.2 · Each open library has one front door of its own: with two libraries open together, each one's front door reads and writes only its own library, and asking again for the same library gives the same front door", async () => {
  const { workRecords } = await frontDoor();
  await withLibrary(async (one) => {
    await withLibrary(async (other) => {
      const first = workRecords(one);
      const second = workRecords(other);
      assert.strictEqual(workRecords(one), first, "asked again after another library's door, the same front door");
      assert.strictEqual(workRecords(other), second);
      assert.notStrictEqual(first, second);

      const ours = await first.createArc({ title: "Ours", intent: "Ship sign-up", endState: "Visitors join" });
      const theirs = await second.createArc({ title: "Theirs", intent: "Send email", endState: "Email arrives" });

      const titles = (arcs: readonly { fields: { title: string } }[]) => arcs.map(({ fields }) => fields.title);
      assert.deepEqual(titles(await first.listArcs()), ["Ours"]);
      assert.deepEqual(titles(await second.listArcs()), ["Theirs"]);
      assert.deepEqual(titles(await one.list("arc")), ["Ours"]);
      assert.deepEqual(titles(await other.list("arc")), ["Theirs"]);
      assert.equal((await first.arcView(ours.id))?.arc.fields.title, "Ours");
      assert.equal((await second.arcView(theirs.id))?.arc.fields.title, "Theirs");
      assert.equal(await first.arcView(theirs.id), null);
      assert.equal(await second.arcView(ours.id), null);
    });
  });
});

test("1.3 · The front door reads work records as the library holds them: its list of arcs, increments, questions, predictions or FYIs is the library's own list of that kind, and a record already read is told to be an arc, an increment or a question only when it is one", async () => {
  const { workRecords, isArc, isIncrement, isQuestion } = await frontDoor();
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = await library.addCapability({ story: story.id, title: "Email form" });
    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" });
    const mailer = await library.createArc({ title: "Mailer", intent: "Send email", endState: "Email arrives" });
    const open = await library.addIncrement({ arc: arc.id, title: "Form", objective: "Build it", body: "Form and checks" });
    const closed = await library.addIncrement({ arc: arc.id, title: "Spike", objective: "Try it", body: "A spike", outcome: { disposition: "landed", pr: "#1", date: "2026-12-02" } });
    const asked = await library.raiseQuestion({ arc: arc.id, ...ASK });
    const settled = await library.raiseQuestion({ arc: mailer.id, ...ASK, title: "Sender?" });
    const guesses = [];
    for (const { id } of [asked, settled]) guesses.push((await library.predictQuestion(id, { pick: 1, confidence: "high", why: "Its API is simple" }))!);
    await library.settleQuestion(settled.id, { answer: "Mailgun" });
    const heard = await library.recordFyi({ title: "Stuck", what: "No mail key", about: open.id, by: "session:tester", reason: "stuck" });
    const unheard = await library.recordFyi({ title: "Status", what: "Half built", about: mailer.id, by: "session:tester" });
    await library.markFyisHeard([heard.id]);

    const door = workRecords(library);
    const lists = [
      ["arc", await door.listArcs(), [arc, mailer]],
      ["increment", await door.listIncrements(), [open, closed]],
      ["question", await door.listQuestions(), [asked, settled]],
      ["prediction", await door.listPredictions(), guesses],
      ["fyi", await door.listFyis(), [heard, unheard]],
    ] as const;
    for (const [kind, listed, written] of lists) {
      assert.deepEqual(listed, await library.list(kind), `the ${kind} list is the library's own`);
      assert.deepEqual(listed.map(({ id }) => id).sort(), written.map(({ id }) => id).sort(), `the ${kind} list holds each ${kind}`);
    }

    const read = Object.fromEntries(await Promise.all(
      Object.entries({ arc, increment: open, closedIncrement: closed, question: asked, settledQuestion: settled, prediction: guesses[0]!, fyi: unheard, story, capability })
        .map(async ([what, { id }]) => [what, await library.get(id)] as const),
    ));
    assert.deepEqual(Object.entries(read).filter(([, record]) => record === null), [], "each record was read");
    const told = Object.fromEntries(Object.entries({ ...read, nothing: null }).map(([what, record]) => [what, [isArc(record), isIncrement(record), isQuestion(record)]]));
    assert.deepEqual(told, {
      arc: [true, false, false],
      increment: [false, true, false],
      closedIncrement: [false, true, false],
      question: [false, false, true],
      settledQuestion: [false, false, true],
      prediction: [false, false, false],
      fyi: [false, false, false],
      story: [false, false, false],
      capability: [false, false, false],
      nothing: [false, false, false],
    });

    const held = await library.get(open.id);
    assert.ok(isIncrement(held));
    assert.equal(held.fields.objective, "Build it");
  });
});
