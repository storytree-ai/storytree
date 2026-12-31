import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { claim, openActivityLog, readClaims, release } from "@storytree/session-management";

import { parseArgs } from "./door/args.js";
import type { Context } from "./door/door.js";
import { ARC_FAMILIES } from "@storytree/arc-surface/verbs";
import { workRecords } from "@storytree/work-records";
import { family } from "./door/mount.js";
import { BuiltCommand, inWorld, testServerUrl, type World } from "./testing/cli.js";

const command = new BuiltCommand();
const arcs = family(ARC_FAMILIES.find((declared) => declared.name === "arc")!);

before(() => command.build());
after(() => command.remove());

test("arc-surface 3.52 · `arc show` labels listed capabilities as the queue-time prediction, shows explicit none with its reason apart from an unchecked empty list, and says the taking session claims what it actually needs including later discoveries", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const capability = await library.addCapability({ story: story.id, title: "Form" });
    const listed = await workRecords(library).addIncrement({ arc, title: "Listed", objective: "Build", body: "…", capabilities: [capability.id] });
    const unchecked = await workRecords(library).addIncrement({ arc, title: "Unchecked", objective: "Build", body: "…" });
    const initial = await world.run(["arc", "show", arc]);
    assert.equal(initial.code, 0, initial.stderr);
    const section = (text: string, id: string): string => {
      const lines = text.split("\n");
      const start = lines.findIndex((line) => line.includes(id));
      assert.ok(start >= 0, text);
      const end = lines.findIndex((line, index) => index > start && (/^  - /.test(line) || /^Questions waiting/.test(line)));
      return lines.slice(start, end < 0 ? undefined : end).join("\n");
    };
    const taking = "The taking session claims what it actually needs, including capabilities discovered mid-work.";
    assert.match(section(initial.stdout, listed.id), new RegExp(`Queue-time capability prediction:[^\\n]*${capability.id}`));
    assert.match(section(initial.stdout, unchecked.id), /Queue-time capability prediction:\s*not checked/i);
    assert.ok(initial.stdout.includes(taking), initial.stdout);

    const explicit = await workRecords(library).addIncrement({ arc, title: "Explicit none", objective: "Study", body: "…", noneNeeded: "Library research only" });
    const shown = await world.run(["arc", "show", arc]);
    assert.equal(shown.code, 0, shown.stderr);
    const none = section(shown.stdout, explicit.id);
    assert.match(none, /Queue-time capability prediction:\s*none needed/i);
    assert.ok(none.includes("None-needed reason: Library research only"), none);
    assert.ok(!none.includes(capability.id), none);
    assert.ok(shown.stdout.includes(taking), shown.stdout);
  });
});

test("arc-surface 3.73 `arc list` names each live arc with the library's state, and the arcs closed yesterday or today; older closed arcs by a closing-day window (--closed today|yesterday|week, or --from and --to), refusing a wrong one", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const first = await anArc(world);
    const parked = await anArc(world);
    await workRecords(library).parkArc(parked);
    const dated = await anArc(world);
    await workRecords(library).parkArc(dated, { until: "2099-01-01" });
    const retired = await anArc(world);
    await library.retire(retired, "Duplicate plan");
    const today = await aClosedArc(world, localToday());
    const old = await aClosedArc(world, "2026-01-02");
    const ran = await world.run(["arc", "list"]);
    assert.equal(ran.code, 0, ran.stderr);
    for (const id of [first, parked, today]) {
      const view = await workRecords(library).arcView(id);
      const line = ran.stdout.split("\n").find((line) => line.includes(id));
      assert.ok(line?.includes(view!.arc.fields.title) && line.includes(view!.state), ran.stdout);
    }
    assert.ok(ran.stdout.split("\n").find((line) => line.includes(dated))?.includes("parked until 2099-01-01"), ran.stdout);
    assert.ok(!ran.stdout.includes(retired), ran.stdout);
    assert.ok(!ran.stdout.includes(old), `an arc closed before yesterday is left out:\n${ran.stdout}`);

    const window = await world.run(["arc", "list", "--from", "2026-01-01", "--to", "2026-01-02"]);
    assert.equal(window.code, 0, window.stderr);
    assert.ok(window.stdout.split("\n").find((line) => line.includes(old))?.includes("closed 2026-01-02"), window.stdout);
    for (const id of [first, parked, today]) assert.ok(!window.stdout.includes(id), `a window lists closed arcs alone:\n${window.stdout}`);
    const week = await world.run(["arc", "list", "--closed", "week"]);
    assert.ok(week.stdout.includes(today) && !week.stdout.includes(old) && !week.stdout.includes(first), week.stdout);

    for (const wrong of [["--closed", "month"], ["--from", "2026-01-01"], ["--from", "2026-1-1", "--to", "2026-01-02"], ["--from", "2026-01-03", "--to", "2026-01-02"], ["--closed", "week", "--from", "2026-01-01", "--to", "2026-01-02"]]) {
      const refused = await world.run(["arc", "list", ...wrong]);
      assert.equal(refused.code, 1, `${wrong.join(" ")} was taken`);
      assert.match(refused.stderr, /--closed|--from|--to/);
    }
  });
});

test("arc-surface 3.73 `arc list` reads the board's arcs in one ask, or the closed arcs in one, however many arcs the project has (ADR-0836 D3)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    for (let n = 0; n < 3; n++) await anArc(world);
    const asked = { arcView: 0, arcViews: 0, boardArcs: 0, closedArcs: 0 };
    const counted = new Proxy(library, {
      get(target, key) {
        if (typeof key === "string" && key in asked) asked[key as keyof typeof asked]++;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const list = arcs.verbs.find((verb) => verb.name === "list")!;
    const listed = (words: string[]) => list.act(parseArgs(words, [], world.folder), { cwd: world.folder, activityContext: async () => ({ library: counted }) } as unknown as Context);
    assert.match((await listed([])).text, /^3 arcs:/);
    assert.deepEqual(asked, { arcView: 0, arcViews: 0, boardArcs: 1, closedArcs: 0 });
    await listed(["--closed", "week"]);
    assert.deepEqual(asked, { arcView: 0, arcViews: 0, boardArcs: 1, closedArcs: 1 });
  });
});

test("arc-surface 3.76 `arc show` reads the arc's view once and every hold in one ask, however many open increments the arc has: never a hold read per increment", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const first = await workRecords(library).addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" });
    for (const title of ["Form", "Email", "Thanks page"]) {
      const next = await workRecords(library).addIncrement({ arc, title, objective: title, body: "…" });
      await workRecords(library).addWait(next.id, first.id, "needs the tables");
    }
    const asked = { arcView: 0, holds: 0, waitHolds: 0, heldOnQuestion: 0 };
    const counted = new Proxy(library, {
      get(target, key) {
        if (typeof key === "string" && key in asked) asked[key as keyof typeof asked]++;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const show = arcs.verbs.find((verb) => verb.name === "show")!;
    const answer = await show.act(parseArgs([arc], [], world.folder), { cwd: world.folder, activityContext: async () => ({ library: counted }) } as unknown as Context);
    assert.equal(answer.text.split("\n").filter((line) => line.includes(`waits on ${first.id}: needs the tables`)).length, 3, answer.text);
    assert.deepEqual(asked, { arcView: 1, holds: 1, waitHolds: 0, heldOnQuestion: 0 });
  });
});

test("arc-surface 3.116 · `arc show` says under each increment which landed increment, on any arc, overtook it, whole or in part, the day it landed and what no longer holds, from one ask however many increments the arc has", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const [arc, other] = [await anArc(world), await anArc(world)];
    const work = { objective: "Grow", body: "…" };
    const landed = (title: string) => workRecords(library).addIncrement({ arc, title, ...work, outcome: { disposition: "landed", pr: "#1", date: "2026-11-01" } });
    const [stream, desert] = [await landed("Stream"), await landed("Desert")];
    const [land, rain] = [await workRecords(library).addIncrement({ arc, title: "Land", ...work }), await workRecords(library).addIncrement({ arc, title: "Rain", ...work })];
    const strip = await workRecords(library).addIncrement({ arc: other, title: "Strip the stream", ...work, overtakes: [{ increment: stream.id, extent: "part", noLongerHolds: "The stream no longer floods" }, { increment: land.id, extent: "whole", noLongerHolds: "Land is not shaped" }] });
    const dry = await workRecords(library).addIncrement({ arc: other, title: "Dry bed", ...work, overtakes: [{ increment: stream.id, extent: "part", noLongerHolds: "No bed either" }] });
    await workRecords(library).addIncrement({ arc: other, title: "Still open", ...work, overtakes: [{ increment: rain.id, extent: "whole", noLongerHolds: "Not yet" }] });
    await workRecords(library).closeIncrement(strip.id, { disposition: "landed", pr: "#2", date: "2026-11-07" });
    await workRecords(library).closeIncrement(dry.id, { disposition: "landed", pr: "#3", date: "2026-11-05" });

    const asked = { arcView: 0, overtakenBy: 0 };
    const counted = new Proxy(library, {
      get(target, key) {
        if (typeof key === "string" && key in asked) asked[key as keyof typeof asked]++;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const show = arcs.verbs.find((verb) => verb.name === "show")!;
    const answer = await show.act(parseArgs([arc], [], world.folder), { cwd: world.folder, activityContext: async () => ({ library: counted }) } as unknown as Context);
    const lines = answer.text.split("\n");
    const under = (id: string): string[] => {
      const start = lines.findIndex((line) => line.startsWith("  - ") && line.includes(`${id}  `));
      assert.ok(start >= 0, answer.text);
      const end = lines.findIndex((line, index) => index > start && (line.startsWith("  - ") || line === ""));
      return lines.slice(start + 1, end < 0 ? undefined : end).map((line) => line.trim()).filter((line) => line.startsWith("Overtaken"));
    };
    assert.deepEqual(under(stream.id), [
      `Overtaken in part by ${dry.id} "Dry bed", landed 2026-11-05: No bed either`,
      `Overtaken in part by ${strip.id} "Strip the stream", landed 2026-11-07: The stream no longer floods`,
    ], answer.text);
    assert.deepEqual(under(land.id), [`Overtaken whole by ${strip.id} "Strip the stream", landed 2026-11-07: Land is not shaped`], answer.text);
    assert.deepEqual([under(rain.id), under(desert.id)], [[], []], answer.text);
    assert.equal(lines.filter((line) => line.trim().startsWith("Overtaken")).length, 3, answer.text);
    assert.deepEqual(asked, { arcView: 1, overtakenBy: 1 });
  });
});

test("arc-surface 3.77 `arc increment wait --for` makes an increment wait for you, or for an outside event until a check-back day, with a note, and `unwait --for` clears it; a wrong wait is refused readably, with nothing written", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const increment = (await workRecords(library).addIncrement({ arc: await anArc(world), title: "Ship to TestFlight", objective: "A build testers install", body: "…" })).id;

    const writing = new Date().toISOString();
    const owner = await world.run(["arc", "increment", "wait", increment, "--for", "owner", "--note", "Sign the Apple developer agreement", "--why", "it unblocks the work"]);
    assert.equal(owner.code, 0, owner.stderr);
    const event = await world.run(["arc", "increment", "wait", increment, "--for", "event", "--note", "Apple reviews build 12", "--check-back", "2099-01-01"]);
    assert.equal(event.code, 0, event.stderr);
    const signed = { releaser: "owner", note: "Sign the Apple developer agreement", why: "it unblocks the work", reviewed: readAt((await workRecords(library).waitsFor(increment))[0]?.reviewed, writing), holds: true };
    assert.deepEqual(await workRecords(library).waitsFor(increment), [signed, { releaser: "event", note: "Apple reviews build 12", checkBack: "2099-01-01", holds: true }]);
    const reranking = new Date().toISOString();
    const ranked = await world.run(["arc", "increment", "wait", increment, "--for", "owner", "--rank", "2"]);
    assert.equal(ranked.code, 0, ranked.stderr);
    assert.match(ranked.stdout, /waits for the owner: Sign the Apple developer agreement\./, "re-ranked, it keeps its note");
    assert.deepEqual((await workRecords(library).waitsFor(increment))[0], { ...signed, rank: 2, reviewed: readAt((await workRecords(library).waitsFor(increment))[0]?.reviewed, reranking) });

    const before = (await library.changesSince(0)).cursor;
    for (const [words, code, said] of [
      [["--for", "event", "--note", "DNS has propagated"], 1, /check-back day/],
      [["--for", "event"], 2, /--note/],
      [["--for", "owner", "--rank", "0"], 2, /--rank is a whole number/],
      [["--for", "owner", "--note", "Pay it", "--why", "it unblocks the work", "--on", increment, "--reason", "why"], 2, /--on[\s\S]*--for/],
      [["--for", "someone", "--note", "Pay it"], 2, /owner or event/],
    ] as const) {
      const ran = await world.run(["arc", "increment", "wait", increment, ...words]);
      assert.equal(ran.code, code, `${words.join(" ")}: ${ran.stdout}${ran.stderr}`);
      assert.match(ran.stderr, said);
    }
    assert.deepEqual((await library.changesSince(before)).changes, []);

    const cleared = await world.run(["arc", "increment", "unwait", increment, "--for", "owner", "--reason", "he signed it"]);
    assert.equal(cleared.code, 0, cleared.stderr);
    assert.deepEqual((await workRecords(library).waitsFor(increment)).map(({ releaser }) => releaser), ["event"]);
  });
});

test("arc-surface 3.97 `arc increment unwait` and `arc unwait` record the clear's `--reason` in the record's history, and refuse a clear that gives none, an event clear's included, with nothing written; `--claim` records its claim's reason", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const blocker = (await workRecords(library).addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" })).id;
    const increment = (await workRecords(library).addIncrement({ arc, title: "Re-register the dispatcher", objective: "The laptop takes lanes", body: "…" })).id;
    const other = await anArc(world);
    await workRecords(library).addWaitFor(increment, { releaser: "owner", note: "Re-register the laptop's dispatcher", why: "the laptop takes no lanes until he does" });
    await workRecords(library).addWait(increment, blocker, "needs the tables");
    await workRecords(library).addWait(other, arc, "after the first arc");
    await workRecords(library).addWaitFor(increment, { releaser: "event", note: "PR #9 lands", checkBack: "2099-01-01" });
    const reasonOf = async (id: string) => (await library.history({ id })).at(-1)?.reason;

    const before = (await library.changesSince(0)).cursor;
    for (const words of [["increment", "unwait", increment, "--for", "owner"], ["increment", "unwait", increment, "--for", "event"], ["increment", "unwait", increment, "--on", blocker], ["unwait", other, "--on", arc]]) {
      const bare = await world.run(["arc", ...words]);
      assert.equal(bare.code, 2, `${words.join(" ")}: ${bare.stdout}`);
      assert.match(bare.stderr, /--reason/);
    }
    assert.deepEqual((await library.changesSince(before)).changes, [], "a bare clear writes nothing");

    for (const [id, words, reason] of [
      [increment, ["increment", "unwait", increment, "--for", "owner", "--reason", "he re-registered it on 2026-11-05"], "he re-registered it on 2026-11-05"],
      [increment, ["increment", "unwait", increment, "--for", "event", "--reason", "PR #9 merged"], "PR #9 merged"],
      [increment, ["increment", "unwait", increment, "--on", blocker, "--reason", "the tables are no longer needed"], "the tables are no longer needed"],
      [other, ["unwait", other, "--on", arc, "--reason", "the arcs are independent"], "the arcs are independent"],
    ] as const) {
      const ran = await world.run(["arc", ...words]);
      assert.equal(ran.code, 0, ran.stderr);
      assert.equal(await reasonOf(id), reason);
    }
    assert.deepEqual(await workRecords(library).waitsFor(increment), []);
    const history = await world.run(["library", "history", increment]);
    assert.match(history.stdout, /he re-registered it on 2026-11-05/, "library history shows why the state changed");

    const claimed = (await workRecords(library).addIncrement({ arc, title: "Upload", objective: "Ship", body: "…" })).id;
    await workRecords(library).addWaitFor(claimed, { releaser: "owner", note: "Sign in", why: "it unblocks the upload" });
    const finishing = await world.run(["arc", "increment", "unwait", claimed, "--for", "owner", "--claim", "finishing the upload"], { CODEX_THREAD_ID: "codex-reason" });
    assert.equal(finishing.code, 0, finishing.stderr);
    assert.match((await reasonOf(claimed)) ?? "", /finishing the upload/);
  });
});

test("arc-surface 3.82 `arc increment wait --for owner` releases the waiting session's claims on the increment and the capability claims taken under it; `--for event` releases nothing; `unwait --for owner --claim` claims it for the session before the wait clears", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const increment = (await workRecords(library).addIncrement({ arc, title: "Ship to TestFlight", objective: "A build testers install", body: "…" })).id;
    const other = (await workRecords(library).addIncrement({ arc, title: "Store listing", objective: "Write it", body: "…" })).id;
    const story = await library.addStory({ title: "Release" });
    const capability = (await library.addCapability({ story: story.id, title: "TestFlight upload" })).id;
    const log = await openActivityLog(testServerUrl());
    try {
      const waiter = { log, library, project: world.project, session: "codex-wait", harness: "codex" } as const;
      for (const id of [other, increment, capability]) assert.equal((await claim(waiter, id, "shipping")).ok, true, id);
      const held = async () => (await readClaims(log, world.project)).map((one) => one.increment ?? one.capability);

      const event = await world.run(["arc", "increment", "wait", increment, "--for", "event", "--note", "Apple reviews build 12", "--check-back", "2099-01-01"], { CODEX_THREAD_ID: "codex-wait" });
      assert.equal(event.code, 0, event.stderr);
      assert.doesNotMatch(event.stdout, /Released/);
      assert.deepEqual((await held()).sort(), [other, increment, capability].sort());

      const owner = await world.run(["arc", "increment", "wait", increment, "--for", "owner", "--note", "Sign the Apple developer agreement", "--why", "it unblocks the work"], { CODEX_THREAD_ID: "codex-wait" });
      assert.equal(owner.code, 0, owner.stderr);
      assert.match(owner.stdout, new RegExp(`Released your claims on ${increment}, ${capability}`));
      assert.deepEqual(await held(), [other]);

      const unevent = await world.run(["arc", "increment", "unwait", increment, "--for", "event", "--reason", "the build is uploaded"], { CODEX_THREAD_ID: "codex-wait" });
      assert.equal(unevent.code, 0, unevent.stderr);
      const finishing = await world.run(["arc", "increment", "unwait", increment, "--for", "owner", "--claim", "finishing the upload"], { CODEX_THREAD_ID: "codex-wait" });
      assert.equal(finishing.code, 0, finishing.stderr);
      assert.deepEqual(await workRecords(library).waitsFor(increment), []);
      assert.deepEqual((await held()).sort(), [other, increment].sort(), "it holds the increment from the clear on");
    } finally {
      await log.close();
    }
  });
});

test("arc-surface 3.72 `arc show` names each wait for you or an outside event under its increment, and an event whose check-back day has come", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const [sign, review, dns] = await Promise.all(["Ship to TestFlight", "Release", "Point the domain"].map((title) => workRecords(library).addIncrement({ arc, title, objective: title, body: "…" })));
    await workRecords(library).addWaitFor(sign!.id, { releaser: "owner", note: "Sign the Apple developer agreement", why: "it unblocks the work" });
    await workRecords(library).addWaitFor(review!.id, { releaser: "event", note: "Apple reviews build 12", checkBack: "2099-01-01" });
    await workRecords(library).addWaitFor(dns!.id, { releaser: "event", note: "DNS has propagated", checkBack: today() });

    const ran = await world.run(["arc", "show", arc]);

    assert.equal(ran.code, 0, ran.stderr);
    const lines = ran.stdout.split(/\r?\n/);
    const under = (id: string) => lines[lines.findIndex((line) => line.includes(id)) + 1]?.trim();
    assert.equal(under(sign!.id), "waiting on you: Sign the Apple developer agreement", ran.stdout);
    assert.equal(under(review!.id), "waits for an event: Apple reviews build 12 (check back 2099-01-01)", ran.stdout);
    assert.equal(under(dns!.id), `check-back passed ${today()}: DNS has propagated`, ran.stdout);
  });
});

test("arc-surface 3.78 `arc waits` lists every open increment's waits for you or an outside event across arcs, yours first by rank with each one's why, the unranked after (leaving out a wait for you on an increment that still waits on open work, and counting those on a parked arc in one closing line), then events by check-back day with the overdue flagged, from one read of the holds and one of the arcs; it offers no `arc waits --audit` as a next step (friction_b695e38eab8d)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const verb = arcs.verbs.find((one) => one.name === "waits")!;
    const none = await verb.act(parseArgs([], [], world.folder), { cwd: world.folder, activityContext: async () => ({ library }) } as unknown as Context);
    assert.equal(none.text, "No waits for you or an outside event.");

    const launch = await anArc(world);
    const docs = (await workRecords(library).createArc({ title: "Docs site", intent: "Explain it", endState: "Readers find answers" })).id;
    const release = await workRecords(library).addIncrement({ arc: launch, title: "Release", objective: "On the store", body: "…" });
    const dns = await workRecords(library).addIncrement({ arc: docs, title: "Point the domain", objective: "docs.example", body: "…" });
    const sign = await workRecords(library).addIncrement({ arc: docs, title: "Ship to TestFlight", objective: "A build", body: "…" });
    const gone = await workRecords(library).addIncrement({ arc: launch, title: "Old plan", objective: "Dropped", body: "…" });
    await workRecords(library).addWaitFor(release.id, { releaser: "event", note: "Apple reviews build 12", checkBack: "2099-01-01" });
    await workRecords(library).addWaitFor(dns.id, { releaser: "event", note: "DNS has propagated", checkBack: today() });
    await workRecords(library).addWaitFor(sign.id, { releaser: "owner", note: "Sign the Apple developer agreement", why: "testers get builds", rank: 1 });
    const rotate = await workRecords(library).addIncrement({ arc: launch, title: "Rotate the key", objective: "A fresh key", body: "…" });
    await workRecords(library).addWaitFor(rotate.id, { releaser: "owner", note: "Rotate the deploy key", why: "a leaked key can deploy", rank: 2 });
    await workRecords(library).addWaitFor(gone.id, { releaser: "owner", note: "Never listed: its increment is closed", why: "it unblocks the work" });
    const build = await workRecords(library).addIncrement({ arc: docs, title: "Build the pages", objective: "Pages", body: "…" });
    const behind = await workRecords(library).addIncrement({ arc: docs, title: "Approve the launch", objective: "Go", body: "…" });
    await workRecords(library).addWait(behind.id, build.id, "needs the pages");
    await workRecords(library).addWaitFor(behind.id, { releaser: "owner", note: "Approve the launch once the pages are built", why: "it unblocks the work" });
    await workRecords(library).closeIncrement(gone.id, { disposition: "withdrawn", note: "Folded in" });
    const shelved = (await workRecords(library).createArc({ title: "Shelved", intent: "Later", endState: "Someday" })).id;
    const later = await workRecords(library).addIncrement({ arc: shelved, title: "Tidy the org", objective: "Tidy", body: "…" });
    const handed = await workRecords(library).addIncrement({ arc: shelved, title: "Handed over", objective: "Merge", body: "…" });
    await workRecords(library).addWaitFor(later.id, { releaser: "owner", note: "Tidy the GitHub organisation", why: "it unblocks the work" });
    await workRecords(library).addWaitFor(handed.id, { releaser: "event", note: "PR #9 merges", checkBack: "2099-01-02" });
    await workRecords(library).parkArc(shelved);
    const asked = { arcView: 0, arcViews: 0, holds: 0, waitsFor: 0 };
    const counted = new Proxy(library, {
      get(target, key) {
        if (typeof key === "string" && key in asked) asked[key as keyof typeof asked]++;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const answer = await verb.act(parseArgs([], [], world.folder), { cwd: world.folder, activityContext: async () => ({ library: counted }) } as unknown as Context);

    assert.deepEqual(answer.text.split("\n"), [
      "5 waits for you or an outside event:",
      `  - you    #1  Sign the Apple developer agreement (why: testers get builds) — ${sign.id}  Ship to TestFlight, on ${docs}  Docs site`,
      `  - you    #2  Rotate the deploy key (why: a leaked key can deploy) — ${rotate.id}  Rotate the key, on ${launch}  Launch v1`,
      `  - event  DNS has propagated — ${dns.id}  Point the domain, on ${docs}  Docs site; check back ${today()}, overdue`,
      `  - event  Apple reviews build 12 — ${release.id}  Release, on ${launch}  Launch v1; check back 2099-01-01`,
      `  - event  PR #9 merges — ${handed.id}  Handed over, on ${shelved}  Shelved; check back 2099-01-02`,
      `1 more for you waits on a parked arc until it is unparked: ${shelved} (storytree arc show <arc> names them).`,
    ]);
    assert.deepEqual(asked, { arcView: 0, arcViews: 1, holds: 1, waitsFor: 0 });
    assert.ok(answer.next?.some((step) => step.command.startsWith("storytree arc show")), JSON.stringify(answer.next));
    assert.ok(!(answer.next ?? []).some((step) => step.command.startsWith("storytree arc waits --audit")), JSON.stringify(answer.next));

    await workRecords(library).closeIncrement(build.id, { disposition: "landed", note: "Built" });
    const landed = await verb.act(parseArgs([], [], world.folder), { cwd: world.folder, activityContext: async () => ({ library }) } as unknown as Context);
    const approve = `  - you    Approve the launch once the pages are built (why: it unblocks the work) — ${behind.id}  Approve the launch, on ${docs}  Docs site`;
    assert.equal(landed.text.split("\n")[3], approve, `once the work it waits on lands, it is listed, unranked after the ranked:\n${landed.text}`);
  });
});

test("arc-surface 3.94 `arc waits --audit` lists the owner actions that need attention, oldest read first, each with every reason: a note saying not yet while nothing holds it, a note naming an increment closed since it was last read again, no why, no rank, a parked arc, or not read again in seven days; its text says how to rewrite one, and it offers no `arc increment wait` as a next step (friction_5cc9608469a8)", async () => {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const increment = (id: string, title: string, status = "proposal") => ({ id, fields: { title, status } });
  const owner = (note: string, more: Record<string, unknown> = { why: "it closes a live exposure", rank: 1, reviewed: day(0) }) => [{ releaser: "owner", note, holds: true, ...more }];
  const closed = { id: "increment_aaaaaaaaaaaa", fields: { title: "Keep the push URL", status: "closed", outcome: { date: day(-1), disposition: "landed", pr: "#3" } } };
  const views = [
    { arc: { id: "arc_security", fields: { title: "Security hygiene" } }, state: "active", questions: [], increments: [
      increment("increment_000000000001", "Revoke the old token"),
      increment("increment_000000000002", "Rotate the box key"),
      increment("increment_000000000003", "Rotate the laptop key"),
      increment("increment_000000000004", "Drop the old org"),
      increment("increment_000000000005", "Re-read the push URL"),
      increment("increment_000000000006", "Check the mirror"),
      closed,
    ] },
    { arc: { id: "arc_later", fields: { title: "Later" } }, state: "parked", questions: [], increments: [increment("increment_000000000007", "Tidy the org")] },
  ];
  const holds = {
    waits: { increment_000000000003: [{ on: "increment_000000000009", reason: "after the box", forGood: false }] },
    heldOn: {},
    waitsFor: {
      increment_000000000001: owner("Revoke the token"),
      increment_000000000002: owner("Not yet: this opens once the push URL lands"),
      increment_000000000003: owner("Not yet: after the box key"),
      increment_000000000004: owner("Drop the old organisation", {}),
      increment_000000000005: owner(`Set the push URL once ${closed.id} lands`, { why: "pushes reach the right remote", rank: 2, reviewed: `${day(-8)}T09:30:00.000Z` }),
      increment_000000000006: [{ releaser: "event", note: "the mirror syncs", checkBack: day(1), holds: true }],
      increment_000000000007: owner("Tidy the GitHub organisation"),
    },
  };
  const library = { arcViews: async () => views, holds: async () => holds };
  await inWorld(command, async (world) => {
    const verb = arcs.verbs.find((one) => one.name === "waits")!;
    const answer = await verb.act(parseArgs(["--audit"], ["audit"], world.folder), { cwd: world.folder, activityContext: async () => ({ library }) } as unknown as Context);
    assert.deepEqual(answer.text.split("\n"), [
      "4 actions of yours need attention, oldest read first:",
      "  - increment_000000000004  Drop the old org, on arc_security  Security hygiene: it has no why; it has no rank; it has never been read again",
      "      Drop the old organisation",
      `  - increment_000000000005  Re-read the push URL, on arc_security  Security hygiene: its note names ${closed.id}, which has closed since it was last read; it was last read again on ${day(-8)}`,
      `      #2  Set the push URL once ${closed.id} lands (why: pushes reach the right remote)`,
      "  - increment_000000000002  Rotate the box key, on arc_security  Security hygiene: its note says \"not yet\", but nothing holds it",
      "      #1  Not yet: this opens once the push URL lands (why: it closes a live exposure)",
      "  - increment_000000000007  Tidy the org, on arc_later  Later: its arc is parked",
      "      #1  Tidy the GitHub organisation (why: it closes a live exposure)",
      "arc increment wait <increment> --for owner [--note …] [--why …] [--rank <n>] rewrites one's note, why or rank; written again, it reads as read again today.",
    ]);
    assert.ok(!(answer.next ?? []).some((step) => step.command.startsWith("arc increment wait")), JSON.stringify(answer.next));

    const tidy = { arcViews: async () => views.slice(0, 1).map((view) => ({ ...view, increments: view.increments.slice(0, 1) })), holds: async () => holds };
    const none = await verb.act(parseArgs(["--audit"], ["audit"], world.folder), { cwd: world.folder, activityContext: async () => ({ library: tidy }) } as unknown as Context);
    assert.equal(none.text, "No action of yours needs attention.");
  });
});

test("arc-surface 3.99 `arc waits --audit` lists an owner wait whose note names, or whose increment waits on, an increment closed at or after the wait was last read again, comparing the full closing date with the full stamp, a day-only closing taking its time from the record's last write on that same day (on or after its day for a stamp holding only a day; any closing when never read again), or which an increment landed since then, with or without a pull request, names in its body or outcome note; a closing before that stamp, a day-only closing on a timed stamp's day with no same-day write after it, or a withdrawn increment naming it, lists nothing", async () => {
  const views = auditViews();
  const holds = auditHolds();
  const library = { arcViews: async () => views, holds: async () => holds };
  await inWorld(command, async (world) => {
    const verb = arcs.verbs.find((one) => one.name === "waits")!;
    const answer = await verb.act(parseArgs(["--audit"], ["audit"], world.folder), { cwd: world.folder, activityContext: async () => ({ library }) } as unknown as Context);
    assert.deepEqual(answer.text.split("\n"), [
      "8 actions of yours need attention, oldest read first:",
      "  - increment_000000000017  Name the mirror, on arc_release  Release: its note names increment_0000000000a3, which has closed since it was last read; it has never been read again",
      "      #1  Name the mirror once increment_0000000000a3 lands (why: it unblocks the release)",
      "  - increment_000000000011  Set the push URL, on arc_release  Release: its note names increment_0000000000a1, increment_0000000000a2, which have closed since it was last read",
      "      #1  Set the push URL once increment_0000000000a1 and increment_0000000000a2 land (why: it unblocks the release)",
      "  - increment_000000000013  Approve the release, on arc_release  Release: it waits on increment_0000000000a4, which has closed since it was last read",
      "      #1  Approve the release (why: it unblocks the release)",
      "  - increment_000000000014  Rotate the box key, on arc_release  Release: increment_0000000000a6, which names it, has landed since it was last read",
      "      #1  Rotate the box key (why: it unblocks the release)",
      "  - increment_000000000015  Check the token, on arc_release  Release: increment_0000000000a7, which names it, has landed since it was last read",
      "      #1  Check the token still works (why: it unblocks the release)",
      "  - increment_000000000020  Read the remote by day, on arc_release  Release: its note names increment_0000000000a9, which has closed since it was last read",
      "      #1  Set the remote by day once increment_0000000000a9 lands (why: it unblocks the release)",
      "  - increment_000000000019  Re-read the host, on arc_release  Release: its note names increment_0000000000aa, which has closed since it was last read",
      "      #1  Point at the host once increment_0000000000aa lands (why: it unblocks the release)",
      "  - increment_000000000021  Re-read the proxy, on arc_release  Release: its note names increment_0000000000ab, which has closed since it was last read",
      "      #1  Point at the proxy once increment_0000000000ab lands (why: it unblocks the release)",
      "arc increment wait <increment> --for owner [--note …] [--why …] [--rank <n>] rewrites one's note, why or rank; written again, it reads as read again today.",
    ]);
  });
});

test("arc-surface 3.96 `arc increment unwait --for event --merged <pr>` clears the event wait and marks the owner wait with that merged pull request, which `arc waits --audit` then lists as merged since it was last read, until the owner wait is written again", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const increment = (await workRecords(library).addIncrement({ arc: await anArc(world), title: "Ship in two pull requests", objective: "Both halves land", body: "…" })).id;
    for (const words of [
      ["--for", "owner", "--note", "Turn the setting on", "--why", "the second pull request needs it", "--rank", "1"],
      ["--for", "event", "--note", "PR #173 lands", "--check-back", "2099-01-01"],
    ]) {
      const ran = await world.run(["arc", "increment", "wait", increment, ...words]);
      assert.equal(ran.code, 0, ran.stderr);
    }
    const refused = await world.run(["arc", "increment", "unwait", increment, "--for", "event", "--merged", "PR 173"]);
    assert.equal(refused.code, 2, refused.stdout);
    assert.match(refused.stderr, /--merged is a pull request number/);
    const unpaired = await world.run(["arc", "increment", "unwait", increment, "--for", "owner", "--merged", "173"]);
    assert.equal(unpaired.code, 2, unpaired.stdout);
    assert.match(unpaired.stderr, /--merged goes with --for event/);
    assert.equal((await workRecords(library).waitsFor(increment)).length, 2, "a refused unwait clears nothing");
    const cleared = await world.run(["arc", "increment", "unwait", increment, "--for", "event", "--merged", "173"]);
    assert.equal(cleared.code, 0, cleared.stderr);
    assert.deepEqual((await workRecords(library).waitsFor(increment)).map(({ releaser, merged }) => ({ releaser, merged })), [{ releaser: "owner", merged: 173 }]);
    assert.equal((await library.history({ id: increment })).at(-1)?.reason, "pull request #173 merged", "the merged pull request is the clear's reason");

    const audit = await world.run(["arc", "waits", "--audit"]);
    assert.equal(audit.code, 0, audit.stderr);
    assert.match(audit.stdout, new RegExp(`${increment}  Ship in two pull requests, on .*: PR #173, which it was handed over with, has merged since it was last read`));

    const reread = await world.run(["arc", "increment", "wait", increment, "--for", "owner"]);
    assert.equal(reread.code, 0, reread.stderr);
    const after = await world.run(["arc", "waits", "--audit"]);
    assert.doesNotMatch(after.stdout, new RegExp(increment), "read again, it no longer needs attention");
  });
});

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function readAt(stamp: unknown, from: string): string {
  assert.match(String(stamp), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, `stamped with the instant of the write, not only its day: ${String(stamp)}`);
  assert.ok(String(stamp) >= from && String(stamp) <= new Date().toISOString(), `${String(stamp)} is the instant of the write, at or after ${from}`);
  return String(stamp);
}

function localToday(): string {
  const day = new Date();
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

async function aClosedArc(world: World, date: string): Promise<string> {
  const library = await world.library();
  const arc = await anArc(world);
  const increment = await workRecords(library).addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" });
  await workRecords(library).closeIncrement(increment.id, { pr: "#1", disposition: "landed", date });
  return arc;
}

async function anArc(world: World): Promise<string> {
  const arc = await workRecords((await world.library())).createArc({ title: "Launch v1", intent: "Ship sign-up", endState: "Visitors sign up" });
  return arc.id;
}

function auditDay(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

function auditOpen(id: string, title: string, more: Record<string, unknown> = {}) {
  return { id, fields: { title, status: "active", body: "…", ...more } };
}

function auditShut(id: string, title: string, body: string, outcome: Record<string, unknown>) {
  return { id, fields: { title, status: "closed", body, outcome } };
}

function auditOwner(note: string, more: Record<string, unknown> = { reviewed: auditDay(-3) }) {
  return [{ releaser: "owner", note, why: "it unblocks the release", rank: 1, holds: true, ...more }];
}

function auditViews() {
  return [
    { arc: { id: "arc_release", fields: { title: "Release" } }, state: "active", questions: [], increments: [
      auditOpen("increment_000000000011", "Set the push URL"),
      auditOpen("increment_000000000012", "Turn on the mirror", { waits: [{ on: "increment_0000000000a3", reason: "after the mirror host" }] }),
      auditOpen("increment_000000000013", "Approve the release", { waits: [{ on: "increment_0000000000a4", reason: "after the build" }] }),
      auditOpen("increment_000000000014", "Rotate the box key"),
      auditOpen("increment_000000000015", "Check the token"),
      auditOpen("increment_000000000016", "Drop the old org"),
      auditOpen("increment_000000000017", "Name the mirror"),
      auditOpen("increment_000000000018", "Re-read the remote"),
      auditOpen("increment_000000000019", "Re-read the host"),
      auditOpen("increment_000000000020", "Read the remote by day"),
      auditOpen("increment_000000000021", "Re-read the proxy"),
      auditOpen("increment_000000000022", "Re-read the cache"),
      auditOpen("increment_000000000023", "Re-read the gateway"),
      auditShut("increment_0000000000a1", "Pick the remote", "…", { date: auditDay(-1), disposition: "landed", pr: "#10" }),
      auditShut("increment_0000000000a2", "Move the remote", "…", { date: auditDay(-3), disposition: "withdrawn", note: "Not needed" }),
      auditShut("increment_0000000000a3", "Stand up the mirror host", "Does what increment_000000000012 waits for", { date: auditDay(-4), disposition: "landed", pr: "#9", note: "increment_000000000012 can go ahead" }),
      auditShut("increment_0000000000a4", "Build the release", "…", { date: auditDay(-2), disposition: "landed", pr: "#11" }),
      auditShut("increment_0000000000a9", "Pick the new remote", "…", { date: auditDay(0), disposition: "landed", pr: "#13" }),
      auditShut("increment_0000000000aa", "Move the host", "…", { date: `${auditDay(0)}T00:00:02.000Z`, disposition: "landed", pr: "#14" }),
      { ...auditShut("increment_0000000000ab", "Move the proxy", "…", { date: auditDay(0), disposition: "landed", pr: "#15" }), updatedAt: `${auditDay(0)}T00:00:05.000Z` },
      { ...auditShut("increment_0000000000ac", "Move the cache", "…", { date: auditDay(0), disposition: "landed", pr: "#16" }), updatedAt: `${auditDay(0)}T00:00:03.000Z` },
      { ...auditShut("increment_0000000000ad", "Move the gateway", "…", { date: auditDay(-1), disposition: "landed", pr: "#17" }), updatedAt: `${auditDay(0)}T00:00:05.000Z` },
    ] },
    { arc: { id: "arc_keys", fields: { title: "Keys" } }, state: "active", questions: [], increments: [
      auditShut("increment_0000000000a6", "Rotate keys by hand", "Does the steps of increment_000000000014", { date: auditDay(-1), disposition: "landed", note: "Landed on main with no pull request" }),
      auditShut("increment_0000000000a7", "Revoke the token", "…", { date: auditDay(0), disposition: "landed", pr: "#12", note: "This also does increment_000000000015" }),
      auditShut("increment_0000000000a8", "Retire the org", "Does the steps of increment_000000000016", { date: auditDay(0), disposition: "withdrawn", note: "Folded into increment_000000000016" }),
    ] },
  ];
}

function auditHolds() {
  return {
    waits: {},
    heldOn: {},
    waitsFor: {
      increment_000000000011: auditOwner("Set the push URL once increment_0000000000a1 and increment_0000000000a2 land"),
      increment_000000000012: auditOwner("Turn the mirror on once increment_0000000000a3 lands"),
      increment_000000000013: auditOwner("Approve the release"),
      increment_000000000014: auditOwner("Rotate the box key"),
      increment_000000000015: auditOwner("Check the token still works"),
      increment_000000000016: auditOwner("Drop the old organisation"),
      increment_000000000017: auditOwner("Name the mirror once increment_0000000000a3 lands", {}),
      increment_000000000018: auditOwner("Set the remote once increment_0000000000a9 lands", { reviewed: `${auditDay(0)}T00:00:01.000Z` }),
      increment_000000000019: auditOwner("Point at the host once increment_0000000000aa lands", { reviewed: `${auditDay(0)}T00:00:01.000Z` }),
      increment_000000000020: auditOwner("Set the remote by day once increment_0000000000a9 lands", { reviewed: auditDay(0) }),
      increment_000000000021: auditOwner("Point at the proxy once increment_0000000000ab lands", { reviewed: `${auditDay(0)}T00:00:04.000Z` }),
      increment_000000000022: auditOwner("Point at the cache once increment_0000000000ac lands", { reviewed: `${auditDay(0)}T00:00:04.000Z` }),
      increment_000000000023: auditOwner("Point at the gateway once increment_0000000000ad lands", { reviewed: `${auditDay(-1)}T12:00:00.000Z` }),
    },
  };
}
