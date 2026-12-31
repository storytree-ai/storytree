import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";

import { connect, type Library } from "@storytree/library";
import { nameThisMachine } from "@storytree/session-management/machines";
import { recordFriction } from "@storytree/friction";
import { claim, openActivityLog, release } from "@storytree/session-management";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { workRecords } from "@storytree/work-records";

import { BuiltCommand, dropTestProjects, inWorld, testServerUrl, uniqueProjectName, type World } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

test("arc-surface 3.51 · `arc increment new --none-needed <reason>` passes an explicit-none prediction to parking, and `arc increment edit --none-needed <reason>` replaces it", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const parked = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Library study", "--objective", "Study", "--body", "Read the records", "--none-needed", "Library research only"]);
    assert.equal(parked.code, 0, parked.stderr);
    const id = /increment_[0-9a-f]+/.exec(parked.stdout)![0];
    const fieldsOf = async () => (await library.get(id))?.fields as { capabilities?: string[]; noneNeeded?: string };
    assert.equal((await fieldsOf()).noneNeeded, "Library research only");
    assert.deepEqual((await fieldsOf()).capabilities ?? [], []);

    const edited = await world.run(["arc", "increment", "edit", id, "--none-needed", "Only a decision record changes"]);
    assert.equal(edited.code, 0, edited.stderr);
    assert.equal((await fieldsOf()).noneNeeded, "Only a decision record changes");
  });
});

test("arc-surface 3.51 · `arc increment edit --none-needed none` clears an increment's existing noneNeeded reason through the command line", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const work = await workRecords(library).addIncrement({ arc, title: "Library study", objective: "Study", body: "Read the records" });
    const url = new URL(testServerUrl());
    url.pathname = `/storytree_${world.project}`;
    const client = new pg.Client({ connectionString: url.href });
    client.on("error", () => undefined);
    await client.connect();
    try {
      await client.query("UPDATE record SET fields = fields || $2::jsonb WHERE id = $1", [work.id, JSON.stringify({ noneNeeded: "Library research only" })]);
    } finally {
      await client.end();
    }
    const reasonOf = async () => ((await library.get(work.id))?.fields as { noneNeeded?: string }).noneNeeded;
    assert.equal(await reasonOf(), "Library research only");

    const cleared = await world.run(["arc", "increment", "edit", work.id, "--none-needed", "none"]);

    assert.equal(cleared.code, 0, cleared.stderr);
    assert.equal(await reasonOf(), undefined);
  });
});

test("arc-surface 3.51 · `arc increment edit --help` lists `--none-needed <reason>, or none to clear` in its usage", async () => {
  await inWorld(command, async (world) => {
    const help = await world.run(["arc", "increment", "edit", "--help"]);

    assert.equal(help.code, 0, help.stderr);
    assert.match(help.stdout, /arc increment edit <increment>[^\n]*\[--none-needed <reason>, or none to clear\]/);
  });
});

test("arc-surface 3.51 · `arc increment edit --capabilities` on an increment holding a none-needed reason is refused naming `--none-needed none`, with the reason kept and the capabilities still empty", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const parked = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Library study", "--objective", "Study", "--body", "Read the records", "--none-needed", "Library research only"]);
    assert.equal(parked.code, 0, parked.stderr);
    const id = /increment_[0-9a-f]+/.exec(parked.stdout)![0];
    const fieldsOf = async () => (await library.get(id))?.fields as { capabilities?: string[]; noneNeeded?: string };

    const refused = await world.run(["arc", "increment", "edit", id, "--capabilities", form.id]);

    assert.notEqual(refused.code, 0, refused.stdout);
    assert.match(refused.stderr, /--none-needed none/);
    assert.equal((await fieldsOf()).noneNeeded, "Library research only");
    assert.deepEqual((await fieldsOf()).capabilities ?? [], []);
  });
});

test("arc-surface 3.51 · `arc increment edit --none-needed none --capabilities <cap>` clears the reason and sets the capabilities list in one edit", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const parked = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Library study", "--objective", "Study", "--body", "Read the records", "--none-needed", "Library research only"]);
    assert.equal(parked.code, 0, parked.stderr);
    const id = /increment_[0-9a-f]+/.exec(parked.stdout)![0];

    const edited = await world.run(["arc", "increment", "edit", id, "--none-needed", "none", "--capabilities", form.id]);

    assert.equal(edited.code, 0, edited.stderr);
    const fields = (await library.get(id))?.fields as { capabilities?: string[]; noneNeeded?: string };
    assert.equal(fields.noneNeeded, undefined);
    assert.deepEqual(fields.capabilities, [form.id]);
  });
});

test("arc-surface 3.81 `arc increment edit --remedies` adds live friction to an increment's remedies, keeping those it had, so `friction route --to tool` accepts it; friction that is not live is refused with nothing written", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const friction = (title: string) => recordFriction(library, { title, description: "Delay", statement: "Timeout", evidence: "src/mail.ts: TimeoutError", impact: "Readers wait" });
    const first = await friction("Slow mail");
    const later = await friction("Slow mail again");
    const fix = await workRecords(library).addIncrement({ arc, title: "Retry mail", objective: "Retry", body: "…", remedies: [first.id] });

    const history = await library.history({ id: fix.id });
    const refused = await world.run(["arc", "increment", "edit", fix.id, "--remedies", "friction_000000000000"]);
    assert.equal(refused.code, 1, refused.stdout);
    assert.deepEqual(await library.history({ id: fix.id }), history, "nothing was written");

    const edited = await world.run(["arc", "increment", "edit", fix.id, "--remedies", later.id]);
    assert.equal(edited.code, 0, edited.stderr);
    assert.deepEqual(((await library.get(fix.id))?.fields as { remedies?: string[] } | undefined)?.remedies, [first.id, later.id]);
    const routed = await world.run(["friction", "route", later.id, "--to", "tool", "--reason", "Its fix is parked", "--project", world.project]);
    assert.equal(routed.code, 0, routed.stderr);
  });
});

test("arc-surface 3.83 `arc increment new` and `edit` take --capabilities and --links, edit replacing each list; a story as a capability, or the retired --touches, is refused with nothing written (ADR-0949 D2)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const [form, page] = await Promise.all(["Form", "Page"].map((title) => library.addCapability({ story: story.id, title })));
    const parked = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Form", "--objective", "Enter", "--body", "Build it", "--capabilities", form!.id, "--links", story.id]);
    assert.equal(parked.code, 0, parked.stderr);
    const id = /increment_[0-9a-f]+/.exec(parked.stdout)![0];
    const fieldsOf = async () => (await library.get(id))?.fields as { capabilities?: string[]; links?: string[] };
    assert.deepEqual([(await fieldsOf()).capabilities, (await fieldsOf()).links], [[form!.id], [story.id]]);

    const before = (await library.changesSince(0)).cursor;
    for (const flags of [["--capabilities", story.id], ["--touches", form!.id]]) {
      const refused = await world.run(["arc", "increment", "edit", id, ...flags]);
      assert.notEqual(refused.code, 0, refused.stdout);
    }
    const touched = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Old", "--objective", "Old", "--body", "Old", "--touches", form!.id]);
    assert.match(touched.stderr, /--touches is retired/);
    assert.deepEqual((await library.changesSince(before)).changes, [], "nothing was written");

    const edited = await world.run(["arc", "increment", "edit", id, "--capabilities", `${form!.id},${page!.id}`]);
    assert.equal(edited.code, 0, edited.stderr);
    assert.deepEqual([(await fieldsOf()).capabilities, (await fieldsOf()).links], [[form!.id, page!.id], [story.id]], "the list is replaced, the links kept");
  });
});

test("arc-surface 3.89 `arc increment edit --held-on \"\"` clears a hold put on by mistake: the increment reads held on nothing", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const held = await workRecords(library).addIncrement({ arc, title: "Mailer", objective: "Mail", body: "…" });
    const question = await workRecords(library).raiseQuestion({ arc, title: "Which mailer?", stakes: "s", statement: "q", context: "c", options: "o" });
    await workRecords(library).editIncrement(held.id, { heldOn: [question.id] });

    const cleared = await world.run(["arc", "increment", "edit", held.id, "--held-on", ""]);

    assert.equal(cleared.code, 0, cleared.stderr);
    assert.equal(((await library.get(held.id))?.fields as { heldOn?: string[] }).heldOn, undefined);
  });
});

test("arc-surface 3.89 `arc increment edit --held-on none` clears a hold, for a shell that drops an empty argument (Windows PowerShell 5.1): the increment reads held on nothing", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const held = await workRecords(library).addIncrement({ arc, title: "Mailer", objective: "Mail", body: "…" });
    const question = await workRecords(library).raiseQuestion({ arc, title: "Which mailer?", stakes: "s", statement: "q", context: "c", options: "o" });
    await workRecords(library).editIncrement(held.id, { heldOn: [question.id] });

    const cleared = await world.run(["arc", "increment", "edit", held.id, "--held-on", "none"]);

    assert.equal(cleared.code, 0, cleared.stderr);
    assert.equal(((await library.get(held.id))?.fields as { heldOn?: string[] }).heldOn, undefined);
  });
});

test("arc-surface 3.89 `arc increment edit --capabilities \"\"`, or `--capabilities none` for a shell that drops an empty argument, empties an increment's capabilities list", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    for (const empty of ["", "none"]) {
      const work = await workRecords(library).addIncrement({ arc, title: "Mailer", objective: "Mail", body: "…" });

      const emptied = await world.run(["arc", "increment", "edit", work.id, "--capabilities", empty]);

      assert.equal(emptied.code, 0, emptied.stderr);
      assert.deepEqual(((await library.get(work.id))?.fields as { capabilities?: string[] }).capabilities, [], JSON.stringify(empty));
    }
  });
});

test("arc-surface 3.90 `arc increment edit --machine <name>` names the one machine that can take an increment, `--machine none` clears it, and a name Machines does not know is refused with nothing written; `--machine cloud` names a cloud container, and clearing its owner wait says the pool never starts it", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const work = await workRecords(library).addIncrement({ arc, title: "Installer", objective: "Install", body: "…" });
    const mint = `m-${randomBytes(4).toString("hex")}`;
    const storytree = await connect({ url: testServerUrl() });
    try {
      await withTempDir((home) => nameThisMachine(storytree, mint, { home, host: `host-${randomBytes(4).toString("hex")}` }));
    } finally {
      await storytree.close();
    }
    const machineOf = async () => ((await library.get(work.id))?.fields as { machine?: string }).machine;

    const named = await world.run(["arc", "increment", "edit", work.id, "--machine", mint]);
    assert.equal(named.code, 0, named.stderr);
    assert.equal(await machineOf(), mint);

    const unknown = `m-${randomBytes(4).toString("hex")}`;
    const refused = await world.run(["arc", "increment", "edit", work.id, "--machine", unknown]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, new RegExp(`no machine is called "${unknown}"`));
    assert.equal(await machineOf(), mint, "nothing written");

    const cleared = await world.run(["arc", "increment", "edit", work.id, "--machine", "none"]);
    assert.equal(cleared.code, 0, cleared.stderr);
    assert.equal(await machineOf(), undefined);

    const cloud = await world.run(["arc", "increment", "edit", work.id, "--machine", "cloud"]);
    assert.equal(cloud.code, 0, cloud.stderr);
    assert.equal(await machineOf(), "cloud");
    assert.equal((await world.run(["arc", "increment", "wait", work.id, "--for", "owner", "--note", "Prove it in a cloud session", "--why", "it unblocks the work"])).code, 0);
    const unwaited = await world.run(["arc", "increment", "unwait", work.id, "--for", "owner", "--reason", "he gave the cloud container its key"]);
    assert.equal(unwaited.code, 0, unwaited.stderr);
    assert.match(unwaited.stdout, /cloud container[\s\S]*the pool never starts it/);
    assert.doesNotMatch(unwaited.stdout, /pool may start it/);
  });
});

test("arc-surface 3.100 `arc increment new --estimate-hours <n>` parks an increment carrying estimateHours n, `arc increment edit --estimate-hours <n>` sets it, `--estimate-hours none` clears it, `library read` prints it back, and zero, a negative or a non-number is refused with nothing written", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const parked = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Installer", "--objective", "Install", "--body", "Build it", "--none-needed", "No capability yet", "--estimate-hours", "1.5"]);
    assert.equal(parked.code, 0, parked.stderr);
    const id = /increment_[0-9a-f]+/.exec(parked.stdout)![0];
    const hoursOf = async () => ((await library.get(id))?.fields as { estimateHours?: number }).estimateHours;
    assert.equal(await hoursOf(), 1.5);

    const edited = await world.run(["arc", "increment", "edit", id, "--estimate-hours", "6"]);
    assert.equal(edited.code, 0, edited.stderr);
    assert.equal(await hoursOf(), 6);
    const read = await world.run(["library", "read", id]);
    assert.equal(read.code, 0, read.stderr);
    assert.match(read.stdout, /^estimateHours: 6$/m);

    const before = (await library.changesSince(0)).cursor;
    for (const bad of ["0", "-2", "soon"]) {
      const refusedEdit = await world.run(["arc", "increment", "edit", id, "--estimate-hours", bad]);
      assert.notEqual(refusedEdit.code, 0, `${bad}: ${refusedEdit.stdout}`);
      const refusedNew = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Other", "--objective", "Other", "--body", "Build it", "--none-needed", "No capability yet", "--estimate-hours", bad]);
      assert.notEqual(refusedNew.code, 0, `${bad}: ${refusedNew.stdout}`);
    }
    assert.deepEqual((await library.changesSince(before)).changes, [], "nothing was written");
    assert.equal(await hoursOf(), 6);

    const cleared = await world.run(["arc", "increment", "edit", id, "--estimate-hours", "none"]);
    assert.equal(cleared.code, 0, cleared.stderr);
    assert.equal("estimateHours" in ((await library.get(id))?.fields as object), false, "the field is absent, not null");
  });
});

test("arc-surface 3.88 `arc increment new --waits-on --wait-reason` parks an increment born waiting on each named increment or capability's claim; one flag without the other, or a blocker that is neither, is refused with nothing written", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const [mailer, domain] = await Promise.all(["Mailer", "Domain"].map((title) => workRecords(library).addIncrement({ arc, title, objective: "Mail", body: "…" })));
    const parked = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Welcome", "--objective", "Greet", "--body", "Build it", "--waits-on", `${mailer!.id},${domain!.id}`, "--wait-reason", "sends through them"]);
    assert.equal(parked.code, 0, parked.stderr);
    const id = /increment_[0-9a-f]+/.exec(parked.stdout)![0];
    assert.deepEqual(await workRecords(library).waitHolds(id), [
      { on: mailer!.id, reason: "sends through them", forGood: false },
      { on: domain!.id, reason: "sends through them", forGood: false },
    ]);
    const story = await library.addStory({ title: "Mail" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    await workRecords(library).addIncrement({ arc, title: "Email form", objective: "Build it", body: "…", capabilities: [form.id] } as never);
    const split = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Form checks", "--objective", "Check", "--body", "Build it", "--capabilities", form.id, "--waits-on", form.id, "--wait-reason", "its claim is held"]);
    assert.equal(split.code, 0, split.stderr);
    const splitId = /increment_[0-9a-f]+/.exec(split.stdout)![0];
    assert.deepEqual(((await library.get(splitId))?.fields as { waits?: unknown }).waits, [{ on: form.id, reason: "its claim is held" }]);

    const before = (await library.changesSince(0)).cursor;
    for (const flags of [["--waits-on", mailer!.id], ["--wait-reason", "why"]]) {
      const refused = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Bounces", "--objective", "Handle", "--body", "Build it", ...flags]);
      assert.equal(refused.code, 2, `refused as a misuse: ${refused.stdout}${refused.stderr}`);
    }
    const notABlocker = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Bounces", "--objective", "Handle", "--body", "Build it", "--waits-on", arc, "--wait-reason", "why"]);
    assert.notEqual(notABlocker.code, 0, notABlocker.stdout);
    assert.deepEqual((await library.changesSince(before)).changes, [], "nothing was written");
  });
});

test("arc-surface 3.92 `arc increment new --wait-for owner --wait-note <text|@file> --wait-why <text|@file> [--wait-rank <n>]` parks an increment born waiting for the owner with that note, why and rank; one flag without the others it needs, a rank that is not a whole number from 1, or a releaser other than the owner, is refused with nothing written", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const parking = new Date().toISOString();
    const parked = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Real install", "--objective", "Install", "--body", "Run it", "--wait-for", "owner", "--wait-note", "power on the old laptop", "--wait-why", "it unblocks the work"]);
    assert.equal(parked.code, 0, parked.stderr);
    const id = /increment_[0-9a-f]+/.exec(parked.stdout)![0];
    assert.deepEqual(await workRecords(library).waitsFor(id), [{ releaser: "owner", note: "power on the old laptop", why: "it unblocks the work", reviewed: readAt((await workRecords(library).waitsFor(id))[0]?.reviewed, parking), holds: true }]);
    const plain = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Docs", "--objective", "Write", "--body", "Write them"]);
    assert.equal(plain.code, 0, plain.stderr);
    assert.deepEqual(await workRecords(library).waitsFor(/increment_[0-9a-f]+/.exec(plain.stdout)![0]), [], "without the flags it waits for nothing");

    const before = (await library.changesSince(0)).cursor;
    for (const flags of [["--wait-for", "owner"], ["--wait-note", "why"], ["--wait-for", "event", "--wait-note", "the release"], ["--wait-why", "it unblocks the work"], ["--wait-for", "owner", "--wait-note", "sign in", "--wait-why", "it unblocks", "--wait-rank", "first"]]) {
      const refused = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "Sign-in", "--objective", "Sign in", "--body", "Run it", ...flags]);
      assert.equal(refused.code, 2, `refused as a misuse: ${refused.stdout}${refused.stderr}`);
    }
    assert.deepEqual((await library.changesSince(before)).changes, [], "nothing was written");
  });
});

test("arc-surface 3.84 `arc increment edit --capabilities` refuses a capability already on the list of another live session's claimed increment, naming that increment and its holder, with nothing written; the caller's own lists, and a released increment's, are not refused (ADR-0949 D2)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const log = await openActivityLog(testServerUrl());
    try {
      const holder = { log, library, project: world.project, session: "holder", harness: "claude-code" } as const;
      const caller = { log, library, project: world.project, session: "caller", harness: "claude-code" } as const;
      const as = { CLAUDE_CODE_SESSION_ID: "caller" };
      const theirs = await workRecords(library).addIncrement({ arc, title: "Email form", objective: "Build it", body: "…", capabilities: [form.id] } as never);
      assert.equal((await claim(holder, theirs.id, "driving the email form")).ok, true);
      const mine = await workRecords(library).addIncrement({ arc, title: "Form copy", objective: "Reword it", body: "…" });
      const own = await workRecords(library).addIncrement({ arc, title: "Form polish", objective: "Polish it", body: "…" });
      await workRecords(library).editIncrement(own.id, { capabilities: [form.id] });
      for (const id of [mine.id, own.id]) assert.equal((await claim(caller, id, "rewording the form")).ok, true);

      const history = await library.history({ id: mine.id });
      const refused = await world.run(["arc", "increment", "edit", mine.id, "--capabilities", form.id], as);
      assert.equal(refused.code, 1, refused.stdout);
      assert.ok(refused.stderr.includes(form.id) && refused.stderr.includes(theirs.id) && refused.stderr.includes("holder"), refused.stderr);
      assert.deepEqual(await library.history({ id: mine.id }), history, "nothing was written");

      assert.equal((await release(holder, theirs.id)).ok, true);
      const edited = await world.run(["arc", "increment", "edit", mine.id, "--capabilities", form.id], as);
      assert.equal(edited.code, 0, `${edited.stderr}: the caller's own list, and a released one's, may share`);
      assert.deepEqual(((await library.get(mine.id))?.fields as { capabilities?: string[] }).capabilities, [form.id]);
    } finally {
      await log.close();
    }
  });
});

test("arc-surface 3.84 `arc increment edit --capabilities --project <another>` refuses a capability already on the list of an increment another live session holds in that project's library, naming it and its holder, with nothing written, run from a folder whose project is not that one", async () => {
  await inWorld(command, async (world) => {
    await withABuiltProject(world, async (built) => {
      const arc = (await workRecords(built).createArc({ title: "Launch v1", intent: "Ship sign-up", endState: "Visitors sign up" })).id;
      const story = await built.addStory({ title: "Sign up" });
      const form = await built.addCapability({ story: story.id, title: "Form" });
      const log = await openActivityLog(testServerUrl());
      try {
        const theirs = await workRecords(built).addIncrement({ arc, title: "Email form", objective: "Build it", body: "…", capabilities: [form.id] } as never);
        assert.equal((await claim({ log, library: built, project: built.name, session: "holder", harness: "claude-code" }, theirs.id, "driving the email form")).ok, true);
        const mine = await workRecords(built).addIncrement({ arc, title: "Form copy", objective: "Reword it", body: "…" });
        const history = await built.history({ id: mine.id });

        const refused = await world.run(["arc", "increment", "edit", mine.id, "--capabilities", form.id, "--project", built.name], { CLAUDE_CODE_SESSION_ID: "caller" });

        assert.equal(refused.code, 1, `${refused.stdout}${refused.stderr}`);
        assert.match(refused.stderr, new RegExp(`${form.id} is already on the capabilities list of ${theirs.id}, which .*session holder holds \\(driving the email form\\)`));
        assert.deepEqual(await built.history({ id: mine.id }), history, "nothing was written");
      } finally {
        await log.close();
      }
    });
  });
});

test("arc-surface 3.98 `arc increment edit --capabilities` takes a capability off a list though one it keeps is on the list of another live session's claimed increment: only the capabilities an edit adds are checked (ADR-0949 D2)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const copy = await library.addCapability({ story: story.id, title: "Copy" });
    const log = await openActivityLog(testServerUrl());
    try {
      const holder = { log, library, project: world.project, session: "holder", harness: "claude-code" } as const;
      const theirs = await workRecords(library).addIncrement({ arc, title: "Email form", objective: "Build it", body: "…", capabilities: [form.id] } as never);
      assert.equal((await claim(holder, theirs.id, "driving the email form")).ok, true);
      const mine = await workRecords(library).addIncrement({ arc, title: "Form copy", objective: "Reword it", body: "…" });
      await workRecords(library).editIncrement(mine.id, { capabilities: [form.id, copy.id] });

      const edited = await world.run(["arc", "increment", "edit", mine.id, "--capabilities", form.id], { CLAUDE_CODE_SESSION_ID: "caller" });
      assert.equal(edited.code, 0, `${edited.stdout}${edited.stderr}: dropping a capability adds none to check`);
      assert.deepEqual(((await library.get(mine.id))?.fields as { capabilities?: string[] }).capabilities, [form.id]);
    } finally {
      await log.close();
    }
  });
});

test("arc-surface 3.91 `arc increment edit --capabilities` lets the session holding a capability's claim list it, though a lane that backed off from that claim left it on its own claimed increment's list", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Website" });
    const site = await library.addCapability({ story: story.id, title: "Pages" });
    const log = await openActivityLog(testServerUrl());
    try {
      const lane = { log, library, project: world.project, session: "lane", harness: "codex" } as const;
      const caller = { log, library, project: world.project, session: "caller", harness: "claude-code" } as const;
      const mine = await workRecords(library).addIncrement({ arc, title: "Short phone claims step", objective: "Fit it", body: "…" });
      assert.equal((await claim(caller, mine.id, "fitting the claims step")).ok, true);
      assert.equal((await claim(caller, site.id, "editing the pages")).ok, true);
      const theirs = await workRecords(library).addIncrement({ arc, title: "Checkout copy", objective: "Reword it", body: "…", capabilities: [site.id] } as never);
      assert.equal((await claim(lane, theirs.id, "rewording checkout")).ok, true);
      assert.equal((await claim(lane, site.id, "rewording checkout")).ok, false, "the lane backs off, its list left as it was");

      const edited = await world.run(["arc", "increment", "edit", mine.id, "--capabilities", site.id], { CLAUDE_CODE_SESSION_ID: "caller" });
      assert.equal(edited.code, 0, edited.stderr);
      assert.deepEqual(((await library.get(mine.id))?.fields as { capabilities?: string[] }).capabilities, [site.id]);
    } finally {
      await log.close();
    }
  });
});


test("arc-surface 3.115 · `arc increment new`, `add`, `edit` and `close` take --overtakes, --extent and --no-longer-holds together and record it; edit and close keep the other increments named, edit --overtakes none clears them, and one without the others or a wrong extent is refused as misuse with nothing written", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const [stream, land, rain] = await Promise.all(["Stream", "Land", "Rain"].map((title) => workRecords(library).addIncrement({ arc, title, objective: "Grow", body: "…" })));
    const sorted = (list: readonly { increment: string }[]) => [...list].sort((a, b) => a.increment.localeCompare(b.increment));
    const overtakesOf = async (id: string) => sorted(((await library.get(id))?.fields as { overtakes?: { increment: string }[] }).overtakes ?? []);
    const flags = (increment: string, extent: string, line: string) => ["--overtakes", increment, "--extent", extent, "--no-longer-holds", line];
    const entry = (increment: string, extent: "whole" | "part", noLongerHolds: string) => ({ increment, extent, noLongerHolds });
    const made = async (words: readonly string[]): Promise<string> => {
      const ran = await world.run([...words]);
      assert.equal(ran.code, 0, ran.stderr);
      return /increment_[0-9a-f]+/.exec(ran.stdout)![0];
    };
    const queued = ["--title", "Dry bed", "--objective", "Dry", "--body", "Build it"];

    const id = await made(["arc", "increment", "new", "--arc", arc, ...queued, ...flags(stream!.id, "part", "The stream no longer floods")]);
    assert.deepEqual(await overtakesOf(id), [entry(stream!.id, "part", "The stream no longer floods")]);

    writeFileSync(path.join(world.folder, "line.txt"), "Land is not shaped");
    await made(["arc", "increment", "edit", id, ...flags(land!.id, "whole", "@line.txt")]);
    assert.deepEqual(await overtakesOf(id), sorted([entry(stream!.id, "part", "The stream no longer floods"), entry(land!.id, "whole", "Land is not shaped")]));
    await made(["arc", "increment", "edit", id, ...flags(stream!.id, "whole", "There is no stream")]);
    assert.deepEqual(await overtakesOf(id), sorted([entry(stream!.id, "whole", "There is no stream"), entry(land!.id, "whole", "Land is not shaped")]), "that increment's entry replaced, the other kept");

    const born = await made(["arc", "increment", "add", "--arc", arc, ...queued, "--disposition", "landed", "--pr", "#3", ...flags(rain!.id, "whole", "No rain")]);
    assert.deepEqual(await overtakesOf(born), [entry(rain!.id, "whole", "No rain")]);

    const before = (await library.changesSince(0)).cursor;
    const whole = flags(rain!.id, "part", "Rain falls only near her");
    const [which, extent, line] = [whole.slice(0, 2), whole.slice(2, 4), whole.slice(4)];
    const wrong = [which, extent, line, [...which, ...extent], [...which, ...line], [...extent, ...line], flags(rain!.id, "some", "Gone")];
    for (const words of [
      ...wrong.map((given) => ["edit", id, ...given]),
      ["new", "--arc", arc, ...queued, ...which],
      ["add", "--arc", arc, ...queued, "--disposition", "landed", "--pr", "#4", ...which, ...extent],
      ["close", id, "--disposition", "landed", "--pr", "#2", ...which, ...line],
    ]) {
      const refused = await world.run(["arc", "increment", ...words]);
      assert.equal(refused.code, 2, `refused as a misuse: ${words.join(" ")}: ${refused.stdout}${refused.stderr}`);
      assert.match(refused.stderr, /--overtakes|--extent|--no-longer-holds/);
    }
    assert.deepEqual((await library.changesSince(before)).changes, [], "nothing was written");

    await made(["arc", "increment", "close", id, "--disposition", "landed", "--pr", "#2", ...whole]);
    assert.deepEqual(await overtakesOf(id), sorted([entry(stream!.id, "whole", "There is no stream"), entry(land!.id, "whole", "Land is not shaped"), entry(rain!.id, "part", "Rain falls only near her")]), "the close keeps the others named");

    const cleared = await world.run(["arc", "increment", "edit", id, "--overtakes", "none"]);
    assert.equal(cleared.code, 0, cleared.stderr);
    assert.deepEqual(await overtakesOf(id), []);
  });
});


async function anArc(world: World): Promise<string> {
  const arc = await workRecords((await world.library())).createArc({ title: "Launch v1", intent: "Ship sign-up", endState: "Visitors sign up" });
  return arc.id;
}

function readAt(stamp: unknown, from: string): string {
  assert.match(String(stamp), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, `stamped with the instant of the write, not only its day: ${String(stamp)}`);
  assert.ok(String(stamp) >= from && String(stamp) <= new Date().toISOString(), `${String(stamp)} is the instant of the write, at or after ${from}`);
  return String(stamp);
}

async function withABuiltProject(world: World, body: (built: Library) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  const server = await connect({ url: testServerUrl() });
  try {
    await (await world.library()).markFactory();
    const built = await server.openProject(name);
    await built.recordFactory(world.project);
    await body(built);
  } finally {
    try {
      await server.close();
    } finally {
      await dropTestProjects([name]);
    }
  }
}
