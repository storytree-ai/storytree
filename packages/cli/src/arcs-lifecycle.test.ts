import assert from "node:assert/strict";
import { copyFileSync, linkSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import pg from "pg";

import { connect, type Library, type Line } from "@storytree/library";
import { claim, openActivityLog, readClaims, type ActivityLog } from "@storytree/session-management";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { workRecords } from "@storytree/work-records";

import { BuiltCommand, dropTestProjects, inWorld, testServerUrl, uniqueProjectName, type World } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

test("arc-surface 3.85 `arc edit --priority` sets and clears an arc's priority, refusing anything but a whole number of 1 or more or `none`, and `arc list` orders live arcs by it (ADR-0963)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const unranked = await anArc(world);
    const second = await anArc(world);
    const first = await anArc(world);
    const cleared = await anArc(world);
    for (const [id, priority] of [[second, "2"], [first, "1"], [cleared, "1"]] as const) {
      const ran = await world.run(["arc", "edit", id, "--priority", priority]);
      assert.equal(ran.code, 0, ran.stderr);
    }
    assert.equal((await workRecords(library).arcView(first))!.arc.fields.priority, 1);
    assert.equal((await world.run(["arc", "edit", cleared, "--priority", "none"])).code, 0);
    assert.equal((await workRecords(library).arcView(cleared))!.arc.fields.priority, undefined);

    const before = (await library.changesSince(0)).changes.length;
    for (const wrong of ["0", "-1", "1.5", "first", ""]) {
      const ran = await world.run(["arc", "edit", unranked, "--priority", wrong]);
      assert.equal(ran.code, 1, `--priority ${wrong} was taken`);
      assert.match(ran.stderr, /priority/);
    }
    assert.equal((await library.changesSince(0)).changes.length, before, "a refused priority writes nothing");

    const listed = await world.run(["arc", "list"]);
    const order = listed.stdout.split("\n").flatMap((line) => [first, second, unranked, cleared].filter((id) => line.includes(id)));
    assert.deepEqual(order, [first, second, unranked, cleared], listed.stdout);
    assert.match(listed.stdout.split("\n").find((line) => line.includes(first))!, /priority 1/);
    assert.match((await world.run(["arc", "show", second])).stdout, /Priority: 2/);
  });
});

test("arc-surface 3.69 an arc with no intent is refused", async () => {
  await inWorld(command, async (world) => {
    const ran = await world.run(["arc", "new", "--title", "Launch v1", "--end-state", "Visitors sign up", "--project", world.project]);

    assert.equal(ran.code, 1);
    assert.match(ran.stderr, /\bintent\b/);
    assert.deepEqual((await (await world.library()).changesSince(0)).changes, []);
  });
});

test("arc-surface 3.70 a close with no pull request needs a note", async () => {
  await inWorld(command, async (world) => {
    const arc = await anArc(world);
    const parked = await world.run(["arc", "increment", "new", "--arc", arc, "--title", "2027", "--objective", "Build it", "--body", "The form, then its checks"]);
    assert.equal(parked.code, 0, parked.stderr);
    const increment = idIn(parked.stdout, "increment");
    assert.equal((await workRecords((await world.library())).arcView(arc))?.increments[0]?.fields.title, "2027");

    const bare = await world.run(["arc", "increment", "close", increment, "--disposition", "withdrawn"]);
    assert.equal(bare.code, 1);
    assert.match(bare.stderr, /\bnote\b/);

    const noted = await world.run(["arc", "increment", "close", increment, "--disposition", "withdrawn", "--note", "Folded into the sign-up page"]);
    assert.equal(noted.code, 0, noted.stderr);
    const view = await workRecords((await world.library())).arcView(arc);
    assert.deepEqual(view?.increments.map((one) => one.fields.outcome?.note), ["Folded into the sign-up page"]);
  });
});

test("arc-surface 3.70 correct-closure requires a reason and corrects a closed outcome visibly in its history", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const increment = await workRecords(library).addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" });
    const args = ["arc", "increment", "correct-closure", increment.id, "--disposition", "landed", "--pr", "857"];
    const reason = "Its own pull request merged; withdrawn was a mistake";
    const before = await library.history({ id: increment.id });
    const open = await world.run([...args, "--reason", reason]);
    assert.equal(open.code, 1, open.stderr);
    assert.match(open.stderr, /must be closed/);
    assert.deepEqual(await library.history({ id: increment.id }), before);
    await workRecords(library).closeIncrement(increment.id, { disposition: "withdrawn", date: "2026-10-01", note: "Already done" });
    const closed = await library.history({ id: increment.id });
    const bare = await world.run(args);
    assert.equal(bare.code, 2, bare.stderr);
    assert.match(bare.stderr, /--reason/);
    const invalid = await world.run(["arc", "increment", "correct-closure", increment.id, "--disposition", "failed", "--reason", reason]);
    assert.equal(invalid.code, 1, invalid.stderr);
    assert.match(invalid.stderr, /note/);
    assert.deepEqual(await library.history({ id: increment.id }), closed, "refused corrections write nothing");

    const corrected = await world.run([...args, "--reason", reason]);
    assert.equal(corrected.code, 0, corrected.stderr);
    assert.match(corrected.stdout, /Corrected closure.*landed/);
    const record = await library.get(increment.id);
    assert.ok(record?.type === "increment");
    assert.equal(record.fields.status, "closed");
    assert.deepEqual(record.fields.outcome, { disposition: "landed", pr: "857", date: "2026-10-01" });
    const history = await world.run(["library", "history", increment.id, "--fields"]);
    assert.equal(history.code, 0, history.stderr);
    assert.ok(history.stdout.includes(reason), history.stdout);
    assert.match(history.stdout, /withdrawn/);
    assert.match(history.stdout, /landed/);
    const shown = await world.run(["arc", "show", arc]);
    assert.equal(shown.code, 0, shown.stderr);
    assert.match(shown.stdout, /2026-10-01\s+landed\s+857/);
  });
});

test("arc-surface 3.71 a wait that would close a loop is refused, naming the loop, and nothing is written", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const first = await workRecords(library).addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" });
    const second = await workRecords(library).addIncrement({ arc, title: "Form", objective: "The form", body: "…" });
    const waited = await world.run(["arc", "increment", "wait", second.id, "--on", first.id, "--reason", "needs the tables"]);
    assert.equal(waited.code, 0, waited.stderr);
    const before = (await library.changesSince(0)).cursor;

    const ran = await world.run(["arc", "increment", "wait", first.id, "--on", second.id, "--reason", "needs the form"]);

    assert.equal(ran.code, 1);
    assert.ok(ran.stderr.includes(first.id) && ran.stderr.includes(second.id), ran.stderr);
    assert.match(ran.stderr, /loop/);
    assert.deepEqual((await library.changesSince(before)).changes, []);
  });
});

test("arc-surface 3.72 `arc show` names what each waiting increment waits for", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const first = await workRecords(library).addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" });
    const second = await workRecords(library).addIncrement({ arc, title: "Form", objective: "The form", body: "…" });
    await workRecords(library).addWait(second.id, first.id, "needs the tables");

    const ran = await world.run(["arc", "show", arc]);

    assert.equal(ran.code, 0, ran.stderr);
    const lines = ran.stdout.split(/\r?\n/);
    const form = lines.findIndex((line) => line.includes(second.id));
    assert.ok(form >= 0, ran.stdout);
    const block = lines.slice(form, form + 4).join("\n");
    assert.ok(block.includes(first.id) && block.includes("needs the tables"), `no wait under ${second.id}:\n${ran.stdout}`);
    assert.match(ran.stdout, /Ship sign-up/);
    assert.match(ran.stdout, /Visitors sign up/);
  });
});

test("arc-surface 3.72 `arc show` reads a wait on work held on your question as waiting on you, naming the question however many hops away", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const held = await workRecords(library).addIncrement({ arc, title: "Mailer", objective: "Mail", body: "…" });
    const middle = await workRecords(library).addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" });
    const far = await workRecords(library).addIncrement({ arc, title: "Form", objective: "The form", body: "…" });
    const question = await workRecords(library).raiseQuestion({ arc, title: "Which mailer?", stakes: "s", statement: "q", context: "c", options: "o" });
    await workRecords(library).editIncrement(held.id, { heldOn: [question.id] });
    await workRecords(library).addWait(middle.id, held.id, "needs the mailer");
    await workRecords(library).addWait(far.id, middle.id, "needs the tables");

    const ran = await world.run(["arc", "show", arc]);

    assert.equal(ran.code, 0, ran.stderr);
    const lines = ran.stdout.split(/\r?\n/);
    const under = (id: string) => lines.slice(lines.findIndex((line) => line.includes(`- ${id}`)) + 1).join("\n").split("\n  - ")[0] ?? "";
    const through = `waiting on you: question ${question.id} (through other work)`;
    assert.ok(under(middle.id).includes(through), ran.stdout);
    assert.ok(under(far.id).includes(through), ran.stdout);
    assert.ok(!under(held.id).includes("through other work"), ran.stdout);
  });
});

test("arc-surface 3.79 `arc show` says nothing of a wait whose blocker has landed: closing the blocker cleared it", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const first = await workRecords(library).addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" });
    const second = await workRecords(library).addIncrement({ arc, title: "Form", objective: "The form", body: "…" });
    await workRecords(library).addWait(second.id, first.id, "needs the tables");
    await workRecords(library).closeIncrement(first.id, { pr: "#1", disposition: "landed" });

    const ran = await world.run(["arc", "show", arc]);

    assert.equal(ran.code, 0, ran.stderr);
    const lines = ran.stdout.split(/\r?\n/);
    const form = lines.findIndex((line) => line.includes(second.id));
    assert.ok(!lines[form + 1]?.includes(first.id), `a wait still said under ${second.id}:\n${ran.stdout}`);
  });
});

test("arc-surface 3.80 `arc increment unstart` returns an active increment nobody holds to proposal; a held, proposed or closed one is refused, naming why, with nothing written", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const log = await openActivityLog(testServerUrl());
    try {
      const held = await workRecords(library).addIncrement({ arc, title: "Email form", objective: "Build it", body: "…" });
      assert.equal((await claim({ log, library, project: world.project, session: "holder", harness: "claude-code" }, held.id, "building the form")).ok, true);
      const proposal = await workRecords(library).addIncrement({ arc, title: "Copy", objective: "Write it", body: "…" });
      const closed = await workRecords(library).addIncrement({ arc, title: "Done", objective: "Done", body: "…", outcome: { pr: "#2", disposition: "landed" } });
      for (const [id, why] of [[held.id, /holder/], [proposal.id, /proposal/], [closed.id, /closed/]] as const) {
        const history = await library.history({ id });
        const refused = await world.run(["arc", "increment", "unstart", id]);
        assert.equal(refused.code, 1, refused.stdout);
        assert.match(refused.stderr, why);
        assert.deepEqual(await library.history({ id }), history, "nothing was written");
      }

      const stranded = await workRecords(library).addIncrement({ arc, title: "Stranded", objective: "Left active", body: "…" });
      await workRecords(library).advanceIncrement(stranded.id, "active");
      const ran = await world.run(["arc", "increment", "unstart", stranded.id]);
      assert.equal(ran.code, 0, ran.stderr);
      assert.match(ran.stdout, /proposal/);
      assert.equal((await workRecords(library).arcView(arc))?.increments.find(({ id }) => id === stranded.id)?.fields.status, "proposal");
    } finally {
      await log.close();
    }
  });
});

test("arc-surface 3.80 `arc increment unstart --project <another>` refuses an active increment a session holds in that project's library, naming its holder, with nothing written, run from a folder whose project is not that one", async () => {
  await inWorld(command, async (world) => {
    await withABuiltProject(world, async (built) => {
      const arc = (await workRecords(built).createArc({ title: "Launch v1", intent: "Ship sign-up", endState: "Visitors sign up" })).id;
      const log = await openActivityLog(testServerUrl());
      try {
        const held = await workRecords(built).addIncrement({ arc, title: "Email form", objective: "Build it", body: "…" });
        assert.equal((await claim({ log, library: built, project: built.name, session: "holder", harness: "claude-code" }, held.id, "building the form")).ok, true);
        const history = await built.history({ id: held.id });

        const refused = await world.run(["arc", "increment", "unstart", held.id, "--project", built.name]);

        assert.equal(refused.code, 1, `${refused.stdout}${refused.stderr}`);
        assert.match(refused.stderr, new RegExp(`${held.id} is held by .*session holder \\(building the form\\)`));
        assert.deepEqual(await built.history({ id: held.id }), history, "nothing was written");
        assert.equal(((await built.get(held.id))?.fields as { status: string }).status, "active");
      } finally {
        await log.close();
      }
    });
  });
});

test("arc-surface 3.74 closing an increment ends its claim for any outcome, closed by its holder or the owner; a refused close, or one by another live session, leaves it held", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const log = await openActivityLog(testServerUrl());
    try {
      for (const [disposition, env, session] of [
        ["landed", { CLAUDE_CODE_SESSION_ID: "holder" }, "holder"],
        ["failed", { CODEX_THREAD_ID: "holder" }, "holder"],
        ["withdrawn", {}, `person:${userInfo().username}`],
      ] as const) {
        const increment = await workRecords(library).addIncrement({ arc, title: "Email form", objective: "Build it", body: "…" });
        const held = await claim({ log, library, project: world.project, session: "holder", harness: "claude-code" }, increment.id, "building the form");
        assert.equal(held.ok, true);
        const before = await logged(log, world.project);
        const close = ["arc", "increment", "close", increment.id, "--disposition", disposition];
        const refused = await world.run(close, env);
        assert.equal(refused.code, 1, refused.stdout);
        assert.match(refused.stderr, /note/);
        assert.equal((await readClaims(log, world.project))[0]?.increment, increment.id);
        assert.deepEqual(await logged(log, world.project), before);

        const outcome = disposition === "landed" ? ["--pr", "132"] : ["--note", "Folded into the sign-up page"];
        const another = await world.run([...close, ...outcome], { CODEX_THREAD_ID: "closer" });
        assert.equal(another.code, 1, another.stdout);
        assert.match(another.stderr, /held by .*holder/);
        assert.notEqual((await workRecords(library).arcView(arc))?.increments.find((one) => one.id === increment.id)?.fields.status, "closed", "another live session's close leaves it open");
        assert.deepEqual(await logged(log, world.project), before);

        const ran = await world.run([...close, ...outcome], env);
        assert.equal(ran.code, 0, ran.stderr);
        const closed = (await workRecords(library).arcView(arc))?.increments.find((one) => one.id === increment.id)?.fields.outcome;
        assert.equal(closed?.disposition, disposition);
        if (disposition === "landed") assert.equal(closed?.pr, "132");
        assert.deepEqual(await readClaims(log, world.project), [], "closing it must end the claim");
        const line = (await logged(log, world.project)).lines.at(-1);
        assert.equal(line?.kind, "closed");
        if (line?.kind === "closed") assert.deepEqual([line.increment, line.disposition, line.session], [increment.id, disposition, session]);
      }
      const before = await logged(log, world.project);
      const missing = await world.run(["arc", "increment", "close", "increment_000000000000", "--disposition", "landed", "--pr", "#132"]);
      assert.equal(missing.code, 2);
      assert.match(missing.stderr, /holds increment increment_000000000000/);
      assert.deepEqual(await logged(log, world.project), before);
    } finally {
      await log.close();
    }
  });
});

test("arc-surface 3.75 `arc increment move` re-homes open work with its claim and closed history with its outcome", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const [from, to] = [await anArc(world), await anArc(world)];
    const increment = await workRecords(library).addIncrement({ arc: from, title: "Email form", objective: "Build it", body: "…" });
    const log = await openActivityLog(testServerUrl());
    try {
      assert.equal((await claim({ log, library, project: world.project, session: "holder", harness: "claude-code" }, increment.id, "building the form")).ok, true);
      const bare = await world.run(["arc", "increment", "move", increment.id, "--to", to]);
      assert.notEqual(bare.code, 0, bare.stdout);
      assert.match(bare.stderr, /--reason/);

      const ran = await world.run(["arc", "increment", "move", increment.id, "--to", to, "--reason", "belongs with the launch"]);
      assert.equal(ran.code, 0, ran.stderr);
      assert.deepEqual((await workRecords(library).arcView(to))?.increments.map(({ id }) => id), [increment.id]);
      assert.deepEqual((await workRecords(library).arcView(from))?.increments, []);
      assert.equal((await readClaims(log, world.project))[0]?.increment, increment.id, "the claim survives the move");

      await workRecords(library).closeIncrement(increment.id, { disposition: "landed", pr: "#7" });
      const historyArc = await anArc(world);
      const closedSeed = await workRecords(library).addIncrement({ arc: historyArc, title: "Earlier", objective: "Done", body: "Done" });
      await workRecords(library).closeIncrement(closedSeed.id, { disposition: "landed", pr: "#6" });
      const historyMove = await world.run(["arc", "increment", "move", increment.id, "--to", historyArc, "--reason", "separate the completed phase"]);
      assert.equal(historyMove.code, 0, historyMove.stderr);
      const moved = (await workRecords(library).arcView(historyArc))?.increments.find(({ id }) => id === increment.id);
      assert.equal(moved?.fields.status, "closed");
      assert.equal(moved?.fields.outcome?.pr, "#7");
    } finally {
      await log.close();
    }
  });
});

test("arc-surface 3.86 `arc show` says under each open increment how many pending plan changes it holds and the command that lists them, never the changes themselves (ADR-0966 D3)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const promise = await library.addContract({ capability: form.id, title: "Accepts an address" });
    const increment = await workRecords(library).addIncrement({ arc, title: "Address form", objective: "Rename it", body: "Red then green" });
    await workRecords(library).advanceIncrement(increment.id, "active");
    await workRecords(library).pendChange(increment.id, { record: form.id, fields: { description: "Where they type it" } });
    await workRecords(library).pendChange(increment.id, { record: promise.id, retire: "overtaken" });

    const shown = await world.run(["arc", "show", arc]);
    assert.equal(shown.code, 0, shown.stderr);
    const below = shown.stdout.slice(shown.stdout.indexOf(increment.id));
    assert.match(below, new RegExp(`Pending changes \\(2\\), applied when its branch merges: storytree library read ${increment.id} lists them`));
    assert.doesNotMatch(shown.stdout, new RegExp(`${form.id}|${promise.id}|Where they type it|retire: overtaken`));
  });
});

test("arc-surface 3.87 `arc increment settle-pending` applies the leftover pending plan changes of every closed increment that landed and drops those of every one that did not, naming each, and says so when none is left", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const promise = await library.addContract({ capability: form.id, title: "Accepts an address" });
    const landed = await workRecords(library).addIncrement({ arc, title: "Address form", objective: "Rename it", body: "Red then green" });
    const failed = await workRecords(library).addIncrement({ arc, title: "Drop the check", objective: "Drop it", body: "Red then green" });
    await workRecords(library).advanceIncrement(landed.id, "active");
    await workRecords(library).advanceIncrement(failed.id, "active");
    await workRecords(library).pendChange(landed.id, { record: form.id, fields: { description: "Where they type it" } });
    await workRecords(library).pendChange(failed.id, { record: promise.id, retire: "overtaken" });
    const url = new URL(testServerUrl());
    url.pathname = `/storytree_${world.project}`;
    const client = new pg.Client({ connectionString: url.href });
    await client.connect();
    try {
      for (const [id, outcome] of [[landed.id, { date: "2026-10-11", pr: "1130", disposition: "landed" }], [failed.id, { date: "2026-10-11", note: "abandoned", disposition: "failed" }]] as const) {
        await client.query("UPDATE record SET fields = fields || $2::jsonb WHERE id = $1", [id, JSON.stringify({ status: "closed", outcome })]);
      }
    } finally {
      await client.end();
    }

    const settled = await world.run(["arc", "increment", "settle-pending", "--project", world.project]);
    assert.equal(settled.code, 0, settled.stderr);
    assert.match(settled.stdout, new RegExp(`${landed.id}: applied 1 \\(${form.id}\\)`));
    assert.match(settled.stdout, new RegExp(`${failed.id}: dropped 1`));
    assert.equal(((await library.get(form.id))?.fields as { description?: string } | undefined)?.description, "Where they type it");
    assert.notEqual(await library.get(promise.id), null, "the failed increment's retirement was dropped, not applied");

    const none = await world.run(["arc", "increment", "settle-pending", "--project", world.project]);
    assert.equal(none.code, 0, none.stderr);
    assert.match(none.stdout, /No closed increment has pending plan changes left/);
  });
});

test("arc-surface 3.93 `arc increment drop-pending <increment> <record> --reason …` drops that one pending plan change from the open increment, saying which, and refuses a record the increment holds no change for", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const promise = await library.addContract({ capability: form.id, title: "Accepts an address" });
    const increment = await workRecords(library).addIncrement({ arc, title: "Address form", objective: "Rename it", body: "Red then green" });
    await workRecords(library).advanceIncrement(increment.id, "active");
    await workRecords(library).pendChange(increment.id, { record: form.id, fields: { description: "Where they type it" } });
    await workRecords(library).pendChange(increment.id, { record: promise.id, retire: "overtaken" });

    const dropped = await world.run(["arc", "increment", "drop-pending", increment.id, form.id, "--reason", "overtaken by the plugin's plan"]);
    assert.equal(dropped.code, 0, dropped.stderr);
    assert.match(dropped.stdout, new RegExp(`Dropped the pending change to ${form.id} from increment ${increment.id}; 1 left`));
    assert.match(dropped.stdout, /Writer: /, "a write names its writer below the answer");
    assert.deepEqual(((await library.get(increment.id))?.fields as { pending?: { record: string }[] }).pending?.map(({ record }) => record), [promise.id]);

    const refused = await world.run(["arc", "increment", "drop-pending", increment.id, form.id, "--reason", "again"]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, new RegExp(`holds no pending change to "${form.id}"`));
  });
});

test("arc-surface 3.95 `arc increment apply-pending <increment> --pr <n>` applies an open increment's pending plan changes under a merged pull request's mark, naming what it applied and what was stale, and refuses a pull request that has not merged, or a fork's, applying nothing", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await anArc(world);
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const promise = await library.addContract({ capability: form.id, title: "Accepts an address" });
    const increment = await workRecords(library).addIncrement({ arc, title: "Address form", objective: "Rename it", body: "Red then green" });
    await workRecords(library).advanceIncrement(increment.id, "active");
    await workRecords(library).pendChange(increment.id, { record: form.id, fields: { description: "Where they type it" } });
    await workRecords(library).pendChange(increment.id, { record: promise.id, fields: { title: "Accepts an email address" } });
    await library.editContract(promise.id, { title: "Accepts a postal address" });
    await withTempDir(async (ghFolder) => {
      fakeGh(ghFolder);
      writeFileSync(path.join(world.folder, "pr"), [
        "const number = Number(process.argv[3]);",
        "const pull = { 151: { state: 'MERGED', mergedAt: '2026-10-31T12:00:00Z', isCrossRepository: false }, 152: { state: 'OPEN', mergedAt: null, isCrossRepository: false }, 153: { state: 'MERGED', mergedAt: '2026-10-31T12:00:00Z', isCrossRepository: true } }[number];",
        "process.stdout.write(JSON.stringify({ number, ...pull }));",
      ].join("\n"));
      const env = { PATH: [ghFolder, process.env.PATH ?? process.env.Path ?? ""].join(path.delimiter) };

      for (const [pr, why] of [["152", /#152 has not merged/], ["#153", /#153 is from a fork/]] as const) {
        const refused = await world.run(["arc", "increment", "apply-pending", increment.id, "--pr", pr], env);
        assert.notEqual(refused.code, 0);
        assert.match(refused.stderr, why);
        assert.equal(((await library.get(increment.id))?.fields as { pending?: unknown[] }).pending?.length, 2, "nothing applied");
      }

      const applied = await world.run(["arc", "increment", "apply-pending", increment.id, "--pr", "151"], env);
      assert.equal(applied.code, 0, applied.stderr);
      assert.match(applied.stdout, new RegExp(`Applied 1 of increment ${increment.id}'s pending plan changes at the merge of PR #151: ${form.id}`));
      assert.match(applied.stdout, new RegExp(`${promise.id}: stale`));
      assert.match(applied.stdout, /Writer: /, "a write names its writer below the answer");
      assert.equal(((await library.get(form.id))?.fields as { description?: string }).description, "Where they type it");
      assert.equal(((await library.get(promise.id))?.fields as { title?: string }).title, "Accepts a postal address");
      assert.equal(((await library.get(increment.id))?.fields as { pending?: unknown[] }).pending, undefined);
      const [entry] = await library.history({ id: form.id, newest: 1 });
      assert.match(entry?.reason ?? "", /applied at the merge of PR #151/);
    });
  });
});

async function anArc(world: World): Promise<string> {
  const arc = await workRecords((await world.library())).createArc({ title: "Launch v1", intent: "Ship sign-up", endState: "Visitors sign up" });
  return arc.id;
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

function idIn(text: string, type: string): string {
  const id = new RegExp(`\\b${type}_[0-9a-f]+\\b`).exec(text)?.[0];
  assert.ok(id !== undefined, `no ${type} id in:\n${text}`);
  return id;
}

function fakeGh(folder: string): void {
  const gh = path.join(folder, process.platform === "win32" ? "gh.exe" : "gh");
  if (process.platform !== "win32") return symlinkSync(process.execPath, gh);
  try {
    linkSync(process.execPath, gh);
  } catch {
    copyFileSync(process.execPath, gh);
  }
}

async function logged(log: ActivityLog, project: string): Promise<{ lines: Line[] }> {
  return { lines: (await log.since(project, 0)).lines.filter((line) => line.kind !== "door-answered") };
}
