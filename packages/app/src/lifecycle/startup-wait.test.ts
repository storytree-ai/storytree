import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { ConnectionError } from "@storytree/library";
import { fc, propertyCheck } from "@storytree/property-checks";

import { keepTrying, keepTryingBehind, openAtStartup, openPatiently, type LibraryQuery } from "./startup-wait.js";

function sshDown(): Error {
  const key = Object.assign(new Error("The command saved for key postgres failed (exit 255)"), { name: "KeyCommandError", unreachable: true });
  return new Error(`The library is set to the Postgres at postgres://box/storytree, and it could not be reached: ${key.message}`, { cause: key });
}

function clock() {
  let at = 0;
  const waits: number[] = [];
  return { now: () => at, sleep: async (ms: number) => { waits.push(ms); at += ms; }, waits };
}

test("1.46 at startup an unreachable library is tried again, with growing waits, saying it waits and why, for about two minutes; any other failure stands at once", async () => {
  const time = clock();
  const said: string[] = [];
  let tries = 0;
  const opened = await openPatiently({
    open: async () => { tries += 1; if (tries < 4) throw tries % 2 === 0 ? sshDown() : new ConnectionError("unreachable", "the box did not answer"); return "library"; },
    waiting: (reason) => { said.push(reason); },
    stopped: () => false,
    ...time,
  });
  assert.equal(opened, "library");
  assert.equal(tries, 4);
  assert.deepEqual(time.waits, [1_000, 2_000, 4_000]);
  assert.equal(said.length, 3);
  assert.match(said[0]!, /cannot be reached yet.*the box did not answer/);
  assert.match(said[1]!, /exit 255/);

  const never = clock();
  let attempts = 0;
  await assert.rejects(openPatiently({ open: async () => { attempts += 1; throw sshDown(); }, waiting: () => {}, stopped: () => false, ...never }), /could not be reached/);
  assert.ok(never.now() <= 120_000 && never.now() >= 100_000, `gave up after ${never.now()} ms`);
  assert.ok(attempts > 5);

  const refused = clock();
  attempts = 0;
  await assert.rejects(
    openPatiently({ open: async () => { attempts += 1; throw new ConnectionError("password", "the box refused the password"); }, waiting: () => assert.fail("never waits"), stopped: () => false, ...refused }),
    /refused the password/,
  );
  assert.equal(attempts, 1);
  assert.deepEqual(refused.waits, []);
});

async function lineWhileWaiting(failure: Error): Promise<string | undefined> {
  const shown: LibraryQuery[] = [];
  let tries = 0;
  await openAtStartup({
    open: async () => { tries += 1; if (tries < 2) throw failure; return "library"; },
    show: (query) => { shown.push(query); },
    log: () => {},
    stopped: () => false,
    ...clock(),
  });
  return shown[0]?.waiting;
}

test("1.46 · the waiting line adds no second full stop after a message that ends in one", async () => {
  const failure = new ConnectionError("unreachable", "Storytree could not reach db.example.com:5432. Check that the server is running and this network can reach it, then try again.");

  assert.equal(
    await lineWhileWaiting(failure),
    "The library cannot be reached yet: Storytree could not reach db.example.com:5432. Check that the server is running and this network can reach it, then try again. The app tries again until it answers.",
  );
});

test("1.46 · the waiting line adds no full stop after a message whose last sentence ends inside brackets, in \".)\"", async () => {
  const failure = new Error(
    "The library is set to the Postgres at postgres://box/storytree, and it could not be reached: the box did not answer (To use this computer's own library instead, run `storytree settings set library local` and open the app again.)",
    { cause: new ConnectionError("unreachable", "the box did not answer") },
  );

  assert.equal(
    await lineWhileWaiting(failure),
    "The library cannot be reached yet: The library is set to the Postgres at postgres://box/storytree, and it could not be reached: the box did not answer (To use this computer's own library instead, run `storytree settings set library local` and open the app again.) The app tries again until it answers.",
  );
});

test("1.46 · the waiting line adds a full stop after a message that ends without one", async () => {
  const failure = new ConnectionError("unreachable", "the box did not answer");

  assert.equal(await lineWhileWaiting(failure), "The library cannot be reached yet: the box did not answer. The app tries again until it answers.");
});

test("1.47 after the startup wait the app keeps trying an unreachable library and hands it on once it answers; a failure that will not fix itself ends the trying and is said", async () => {
  const time = clock();
  let tries = 0;
  const opened: string[] = [];
  await keepTrying({
    open: async () => { tries += 1; if (tries < 3) throw sshDown(); return "library"; },
    opened: (library) => { opened.push(library); },
    failed: () => assert.fail("it answered"),
    stopped: () => false,
    ...time,
  });
  assert.deepEqual(opened, ["library"]);
  assert.deepEqual(time.waits, [30_000, 30_000, 30_000]);

  const failed: unknown[] = [];
  tries = 0;
  await keepTrying({
    open: async () => { tries += 1; throw tries === 1 ? sshDown() : new ConnectionError("password", "the box refused the password"); },
    opened: () => assert.fail("never answers"),
    failed: (error) => { failed.push(error); },
    stopped: () => false,
    ...clock(),
  });
  assert.equal(tries, 2);
  assert.match(String(failed[0]), /refused the password/);

  let quitting = false;
  tries = 0;
  await keepTrying({
    open: async () => { tries += 1; quitting = true; throw sshDown(); },
    opened: () => assert.fail("never answers"),
    failed: () => assert.fail("quitting is not a failure"),
    stopped: () => quitting,
    ...clock(),
  });
  assert.equal(tries, 1, "a quitting app stops trying");
});

test("1.46 · the app's start shows the page waiting while it waits, then the project's library, or the problem, saying it keeps trying only when the library could not be reached", async () => {
  const shown: LibraryQuery[] = [];
  const logged: string[] = [];
  let tries = 0;
  const opened = await openAtStartup({
    open: async () => { tries += 1; if (tries < 2) throw sshDown(); return "library"; },
    show: (query) => { shown.push(query); },
    log: (line) => { logged.push(line); },
    stopped: () => false,
    ...clock(),
  });
  assert.deepEqual(opened, { opened: "library" });
  assert.equal(shown.length, 1);
  assert.match(shown[0]!.waiting ?? "", /cannot be reached yet.*exit 255/);
  assert.deepEqual(logged, [shown[0]!.waiting]);

  const gaveUp = await openAtStartup({ open: async () => { throw sshDown(); }, show: () => {}, log: () => {}, stopped: () => false, ...clock() });
  assert.ok("problem" in gaveUp && gaveUp.unreachable);
  assert.match(gaveUp.problem, /^The app's library could not be opened: .*exit 255.* The app keeps trying, and opens your project once the library answers\.$/);

  const refused = await openAtStartup({ open: async () => { throw new ConnectionError("password", "the box refused the password"); }, show: () => assert.fail("never waits"), log: () => {}, stopped: () => false, ...clock() });
  assert.deepEqual(refused, { problem: "The app's library could not be opened: the box refused the password", unreachable: false });
});

test("1.47 · behind the error page, a library that answers is handed on and the page shown with no problem; one that refuses for good shows why", async () => {
  const shown: LibraryQuery[] = [];
  const opened: string[] = [];
  let tries = 0;
  await keepTryingBehind({
    open: async () => { tries += 1; if (tries < 2) throw sshDown(); return "library"; },
    opened: (library) => { opened.push(library); assert.deepEqual(shown, [], "handed on before the page reads it"); },
    show: (query) => { shown.push(query); },
    log: () => {},
    stopped: () => false,
    ...clock(),
  });
  assert.deepEqual(opened, ["library"]);
  assert.deepEqual(shown, [{}]);

  shown.length = 0;
  await keepTryingBehind({
    open: async () => { throw new ConnectionError("password", "the box refused the password"); },
    opened: () => assert.fail("never answers"),
    show: (query) => { shown.push(query); },
    log: () => {},
    stopped: () => false,
    ...clock(),
  });
  assert.deepEqual(shown, [{ problem: "The app's library could not be opened: the box refused the password" }]);
});

interface Wait {
  readonly entry: "startup" | "behind";
  readonly unreachable: number;
  readonly ending: "opens" | "refused";
  readonly stopAt: number | undefined;
}

const waits: fc.Arbitrary<Wait> = fc.record({
  entry: fc.constantFrom("startup" as const, "behind" as const),
  unreachable: fc.nat({ max: 14 }),
  ending: fc.constantFrom("opens" as const, "refused" as const),
  stopAt: fc.option(fc.nat({ max: 30 }), { nil: undefined }),
});

async function waitThrough({ entry, unreachable, ending, stopAt }: Wait) {
  const time = clock();
  let stopped = stopAt === 0;
  let moment = 0;
  let tries = 0;
  const pass = () => { moment += 1; if (moment === stopAt) stopped = true; };
  const late = { pages: [] as LibraryQuery[], tries: 0, handedOn: [] as string[] };
  const options = {
    now: time.now,
    sleep: async (ms: number) => { pass(); await time.sleep(ms); },
    stopped: () => stopped,
    open: async () => {
      if (stopped) late.tries += 1;
      tries += 1;
      pass();
      if (tries <= unreachable) throw sshDown();
      if (ending === "refused") throw new ConnectionError("password", "the box refused the password");
      return "library";
    },
    show: (query: LibraryQuery) => { if (stopped) late.pages.push(query); },
    log: () => {},
  };
  if (entry === "behind") {
    await keepTryingBehind({ ...options, opened: (library) => { if (stopped) late.handedOn.push(library); } });
    return { ...late, stopped, answer: undefined };
  }
  const answer = await openAtStartup(options);
  if (stopped && "opened" in answer) late.handedOn.push(answer.opened);
  return { ...late, stopped, answer };
}

test("1.50 · once the app begins to stop, its wait for the library makes no further try, shows no page and hands no library on, at startup or behind the error page, and the startup wait answers that it was stopped", async (t) => {
  const never = async (event: string, happened: (seen: Awaited<ReturnType<typeof waitThrough>>) => boolean) => {
    try {
      await propertyCheck(t, { why: { pattern: "escape_f07cf365f7a4" } }, fc.asyncProperty(waits, async (wait) => !happened(await waitThrough(wait))));
    } catch (error) {
      throw new Error(`failed on ${event}\n${(error as Error).message}`, { cause: error });
    }
  };

  await never("a page shown after the stop", ({ pages }) => pages.length > 0);
  await never("a try made after the stop", ({ tries }) => tries > 0);
  await never("a library handed on after the stop", ({ handedOn }) => handedOn.length > 0);
  await never("a startup wait stopped during it that did not answer just that it was stopped", ({ stopped, answer }) =>
    answer !== undefined && stopped && !isDeepStrictEqual(answer, { stopped: true }));
  await never("a startup wait that answered it was stopped with no stop asked", ({ stopped, answer }) =>
    answer !== undefined && !stopped && "stopped" in answer);
});
