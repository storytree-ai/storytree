import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "@storytree/project-and-caller/testing/folders";
import { workRecords } from "@storytree/work-records";
import { readSessions } from "../sessions/index.js";
import { claim, makeWorkspace, readClaims, release } from "./index.js";
import * as workspace from "./workspace.js";
import * as standingQueries from "./standing.js";
import { sessionTools, type ToolCall } from "../door/tools.js";
import { WORKSPACE_FAMILIES } from "./verbs.js";
import { WORDS, withWorld, worktrees, branches, statusOf } from "../testing/workspace-world.js";

test("5.12 session A makes a workspace for a proposed increment: a new folder where its harness keeps worktrees, on a fresh branch cut from origin's main as just fetched, and A holds the increment there, the claim naming that branch, and the increment is active", async () => {
  await withWorld(async ({ log, library, project, site, fresh, park, as }) => {
    const increment = await park("email form");

    const made = await makeWorkspace(as("A"), increment, "building the email form");

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.equal(path.dirname(made.folder), path.join(site, ".claude", "worktrees"), "where Claude Code keeps its worktrees");
    assert.ok(existsSync(path.join(made.folder, "NEWS.md")), "cut from origin's main as just fetched, not the clone's stale view");
    assert.equal(git(made.folder, "rev-parse", "HEAD").trim(), fresh);
    assert.equal(git(made.folder, "rev-parse", "--abbrev-ref", "HEAD").trim(), made.branch);
    assert.match(made.branch, /^claude\//);
    assert.ok(worktrees(site).includes(path.resolve(made.folder)), "git knows it as a worktree, as the harness's own would be");
    assert.deepEqual(
      (await readClaims(log, project)).map(({ increment, session, reason, branch }) => ({ increment, session, reason, branch })),
      [{ increment, session: "A", reason: "building the email form", branch: made.branch }],
    );
    assert.equal(await statusOf(library, increment), "active");


  });
});

test("5.12 · making a workspace for a proposed increment with two listed capabilities claims the increment and both on the new branch, reading who holds what outside the claim lock at most twice", async () => {
  await withWorld(async ({ log, library, project, park, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = (await library.addCapability({ title: "Form", story: story.id })).id;
    const mail = (await library.addCapability({ title: "Mail", story: story.id })).id;
    const increment = await park("email form");
    await workRecords(library).editIncrement(increment, { capabilities: [form, mail] });
    const reading = log.reading.bind(log);
    let standingReads = 0;
    const whoHolds = [standingQueries.STANDING_CLAIMS, standingQueries.STANDING_BY_INDEX].map((query) => query?.text);
    log.reading = (of) => {
      const reads = reading(of);
      return {
        ...reads,
        read: (query) => {
          if (whoHolds.includes(query.text)) standingReads += 1;
          return reads.read(query);
        },
      };
    };

    const made = await makeWorkspace(as("A"), increment, "building the email form", { allOpenPulls: async () => new Map() });
    const outsideTheLock = standingReads;

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.deepEqual(
      (await readClaims(log, project)).map((one) => [one.increment ?? one.capability, one.session, one.branch]).sort(),
      [[increment, "A", made.branch], [form, "A", made.branch], [mail, "A", made.branch]].sort(),
    );
    assert.ok(outsideTheLock >= 1 && outsideTheLock <= 2, `who holds what was read ${outsideTheLock} times outside the claim lock`);
  });
});

test("5.12 making a workspace runs git with the repository's own commands off: the worktree is made and claimed, and neither its file-system monitor nor its hooks start", async () => {
  await withWorld(async ({ dir, log, project, site, fresh, park, as }) => {
    const increment = await park("quiet form");
    const marker = path.join(dir, "ran").replace(/\\/g, "/");
    const hooks = path.join(dir, "repo-hooks");
    mkdirSync(hooks);
    for (const hook of ["post-checkout", "reference-transaction", "post-index-change"]) {
      writeFileSync(path.join(hooks, hook), `#!/bin/sh\necho ${hook} >> '${marker}'\n`);
      chmodSync(path.join(hooks, hook), 0o755);
    }
    git(site, "config", "core.hooksPath", hooks);
    git(site, "config", "core.fsmonitor", `echo fsmonitor >> '${marker}'`);

    const made = await makeWorkspace(as("A"), increment, "building the quiet form");

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.equal(git(made.folder, "rev-parse", "HEAD").trim(), fresh);
    assert.deepEqual((await readClaims(log, project)).map(({ increment }) => increment), [increment]);
    assert.equal(existsSync(marker), false, existsSync(marker) ? readFileSync(marker, "utf8") : "");
  });
});

test("5.19 making a workspace for a capability from inside a worktree whose branch this session holds work on claims the capability there, on that branch, and makes no second worktree or branch", async () => {
  await withWorld(async ({ log, library, project, site, park, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = (await library.addCapability({ title: "Email form", story: story.id })).id;
    const made = await makeWorkspace(as("A"), await park("email form"), "building the email form");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    const [before, branchesBefore] = [worktrees(site), branches(site)];

    const here = await makeWorkspace(as("A", made.folder), form, "building the form");

    assert.ok(here.ok && here.status === "ready", JSON.stringify(here));
    assert.equal(here.existing, true);
    assert.equal(path.resolve(here.folder), path.resolve(made.folder));
    assert.equal(here.branch, made.branch);
    assert.deepEqual(worktrees(site), before, "git worktree list is unchanged");
    assert.deepEqual(branches(site), branchesBefore, "no branch is cut");
    const claimed = (await readClaims(log, project)).find((one) => one.capability === form);
    assert.deepEqual({ session: claimed?.session, branch: claimed?.branch }, { session: "A", branch: made.branch });

    const reset = (await library.addCapability({ title: "Password reset", story: story.id })).id;
    const other = await makeWorkspace(as("B", made.folder), reset, "building the reset");
    assert.ok(other.ok && other.status === "prepared", JSON.stringify(other));
  });
});

test("5.19 asking for a workspace for an available increment from inside a linked worktree, named or detached, from a subfolder, in either harness, is refused with the command that claims it there, and nothing is fetched, made, prepared, claimed or started; held work is still refused as held", async () => {
  await withWorld(async ({ dir, log, library, project, site, park, as }) => {
    const increment = await park("email form");
    const named = path.join(dir, "named");
    const detached = path.join(dir, "detached");
    git(site, "worktree", "add", "-b", "claude/older", named, "main");
    git(site, "worktree", "add", "--detach", detached, "main");
    const subfolder = path.join(named, "deep");
    mkdirSync(subfolder);
    const [before, branchesBefore, seen] = [worktrees(site), branches(site), git(site, "rev-parse", "refs/remotes/origin/main").trim()];

    for (const [session, folder] of [["A", named], ["A", detached], ["A", subfolder], ["B", named], ["B", detached]] as const) {
      const refused = await makeWorkspace(as(session, folder), increment, "build form");

      assert.ok(!refused.ok && refused.refused === "no-workspace", `${session} in ${folder}: ${JSON.stringify(refused)}`);
      assert.match(refused.why, new RegExp(`storytree workspace claim ${increment}`));
      assert.deepEqual(worktrees(site), before, "no worktree is made");
      assert.deepEqual(branches(site), branchesBefore, "no branch is cut");
      assert.equal(git(site, "rev-parse", "refs/remotes/origin/main").trim(), seen, "main is not fetched");
      assert.deepEqual(await readClaims(log, project), [], "nothing is claimed");
      assert.equal(await statusOf(library, increment), "proposal", "not started");
    }

    assert.equal((await claim({ ...as("B"), branch: "codex/form" }, increment, "wiring the form")).ok, true);
    const held = await makeWorkspace(as("A", named), increment, "build form");
    assert.ok(!held.ok && held.refused === "held", JSON.stringify(held));
  });
});

test("4.22 a workspace made from the main checkout places its branch under the workspace's folder, not the main checkout's (regression, 2026-10-02: the main checkout labelled unmerged)", async () => {
  await withWorld(async ({ log, project, site, park, as }) => {
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", folder: site, branch: "main", kind: "session-started", how: "startup" });
    const made = await makeWorkspace(as("A"), await park("email form"), "building the email form");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    const [session] = await readSessions(log, project);
    assert.deepEqual(session?.branchesByFolder.map(({ folder, branch }) => ({ folder, branch })), [{ folder: made.folder, branch: made.branch }]);
  });
});

test("5.13 making a workspace for work another live session holds, or for waiting work, is refused naming the holder or the blocker, and no folder, branch or claim is made, only a claim-refused line for the held work; for work the session already holds on a live worktree's branch it is refused naming that branch", async () => {
  await withWorld(async ({ dir, log, library, project, site, park, as }) => {
    const form = await park("email form");
    const confirm = await park("confirmation email");
    await workRecords(library).addWait(confirm, form, "it sends what the form collects");
    assert.equal((await claim({ ...as("B"), branch: "codex/form" }, form, "wiring the form")).ok, true);
    const lines = (await log.since(project, 0)).lines.length;

    const held = await makeWorkspace(as("A"), form, "building the email form");
    assert.ok(!held.ok && held.refused === "held" && held.holder.session === "B", JSON.stringify(held));

    const waiting = await makeWorkspace(as("A"), confirm, "sending the confirmation");
    assert.ok(!waiting.ok && waiting.refused === "waiting", JSON.stringify(waiting));
    assert.deepEqual(waiting.waits.map(({ on, reason }) => ({ on, reason })), [{ on: form, reason: "it sends what the form collects" }]);

    assert.deepEqual(worktrees(site), [path.resolve(site)], "no workspace was made");
    assert.deepEqual(branches(site), ["main"], "no branch was made");
    assert.deepEqual((await log.since(project, 0)).lines.slice(lines).map((line) => line.kind === "claim-refused" ? [line.session, line.increment, line.holder] : line.kind),
      [["A", form, "B"]], "only the refusal of held work was written");
    assert.equal(await statusOf(library, confirm), "proposal", "not started");

    const live = path.join(dir, "codex-form");
    git(site, "worktree", "add", "-b", "codex/form", live, "main");
    const mine = await makeWorkspace(as("B"), form, "again");
    assert.ok(!mine.ok && mine.refused === "yours" && mine.claim.branch === "codex/form", JSON.stringify(mine));
    assert.deepEqual(worktrees(site), [path.resolve(site), path.resolve(live)]);
  });
});

test("5.14 when main cannot be fetched fresh, as from a folder with no origin, it is refused saying why, and nothing is claimed or started", async () => {
  await withWorld(async ({ dir, log, library, project, park, as }) => {
    const alone = path.join(dir, "alone");
    mkdirSync(alone);
    git(alone, "init", "-b", "main");
    writeFileSync(path.join(alone, "README.md"), "alone\n");
    git(alone, "add", ".");
    git(alone, "commit", "-m", "first");
    const increment = await park("email form");

    const refused = await makeWorkspace(as("A", alone), increment, "building the email form");

    assert.ok(!refused.ok && refused.refused === "no-workspace", JSON.stringify(refused));
    assert.match(refused.why, /origin/);
    assert.deepEqual(await readClaims(log, project), []);
    assert.equal(await statusOf(library, increment), "proposal");
    assert.deepEqual(branches(alone), ["main"]);
  });
});

test("5.12 Codex prepares without creating or claiming, then attaches the app's detached or named worktree at the pinned fresh commit", async () => {
  await withWorld(async ({ dir, log, library, project, site, fresh, park, as }) => {
    for (const detached of [true, false]) {
      const increment = await park(detached ? "detached form" : "named form");
      const before = await readClaims(log, project);
      const prepared = await makeWorkspace(as("B"), increment, "build form");
      assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
      assert.equal(prepared.ref, fresh);
      assert.equal(prepared.base, "origin/main");
      assert.match(prepared.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      assert.ok(prepared.name.startsWith(increment.replace(/[^a-z0-9-]+/g, "-").slice(0, 32)));
      assert.deepEqual(await readClaims(log, project), before);
      assert.equal(await statusOf(library, increment), "proposal");
      assert.equal(worktrees(site).length, detached ? 1 : 2, "preparation made no worktree");

      const folder = path.join(dir, detached ? "app detached" : "app named");
      const branch = detached ? `codex/${prepared.name}` : "codex/app-chosen";
      git(site, "worktree", "add", ...(detached ? ["--detach"] : ["-b", branch]), folder, prepared.ref);
      git(site, "update-ref", "refs/remotes/origin/main", git(site, "rev-parse", "main").trim());
      const attached = await workspace.attachWorkspace(as("B"), increment, "build form", { folder, ref: prepared.ref, name: prepared.name });
      assert.ok(attached.ok, JSON.stringify(attached));
      assert.equal(attached.folder, folder);
      assert.equal(attached.branch, branch);
      assert.equal(git(folder, "rev-parse", "HEAD").trim(), fresh);
      assert.equal(git(folder, "symbolic-ref", "--short", "HEAD").trim(), branch);
      const held = (await readClaims(log, project)).find((c) => c.increment === increment);
      assert.equal(held?.session, "B");
      assert.equal(held?.branch, branch);
      assert.equal(await statusOf(library, increment), "active");
    }
  });
});

test("5.13 Codex checks held and waiting work before creation, and refuses a claim lost before attachment without changing the app worktree, recording only each refusal of held work", async () => {
  await withWorld(async ({ dir, log, library, project, site, park, as }) => {
    const increment = await park("email form");
    const waiting = await park("confirmation");
    await workRecords(library).addWait(waiting, increment, "needs the form");
    const prepared = await makeWorkspace(as("B"), increment, "build form");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    await claim({ ...as("A"), branch: "claude/winner" }, increment, "won the race");
    const lines = (await log.since(project, 0)).lines.length;
    const held = await makeWorkspace(as("B"), increment, "again");
    assert.ok(!held.ok && held.refused === "held");
    const blocked = await makeWorkspace(as("B"), waiting, "send confirmation");
    assert.ok(!blocked.ok && blocked.refused === "waiting");

    const refused = await workspace.attachWorkspace(as("B"), increment, "build form", { folder, ref: prepared.ref, name: prepared.name });
    assert.ok(!refused.ok && refused.refused === "held" && refused.holder.session === "A", JSON.stringify(refused));
    assert.equal(git(folder, "rev-parse", "--abbrev-ref", "HEAD").trim(), "HEAD");
    assert.deepEqual(branches(site), ["main"]);
    assert.ok(existsSync(folder));
    assert.deepEqual((await log.since(project, 0)).lines.slice(lines).map((line) => line.kind === "claim-refused" ? [line.session, line.increment, line.holder] : line.kind),
      [["B", increment, "A"], ["B", increment, "A"]]);
    assert.equal((await readClaims(log, project))[0]?.session, "A");
  });
});

test("5.14 Codex refuses invalid or missing returned directories and releases a claim if naming the branch fails, keeping the app worktree", async () => {
  await withWorld(async ({ dir, log, library, project, site, park, as }) => {
    const increment = await park("email form");
    const prepared = await makeWorkspace(as("B"), increment, "build form");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    const subfolder = path.join(folder, "nested");
    mkdirSync(subfolder);
    const foreign = path.join(dir, "foreign");
    git(dir, "clone", "--", site, foreign);
    const foreignWorktree = path.join(dir, "foreign-worktree");
    git(foreign, "worktree", "add", "--detach", foreignWorktree, prepared.ref);
    const stale = path.join(dir, "stale");
    git(site, "worktree", "add", "--detach", stale, "main");
    for (const badFolder of [foreignWorktree, site, subfolder, stale]) {
      const refused = await workspace.attachWorkspace(as("B"), increment, "build form", { folder: badFolder, ref: prepared.ref, name: prepared.name });
      assert.ok(!refused.ok && refused.refused === "no-workspace", JSON.stringify(refused));
      assert.deepEqual(await readClaims(log, project), []);
      assert.equal(await statusOf(library, increment), "proposal");
      assert.ok(existsSync(badFolder));
    }
    const missing = await workspace.attachWorkspace(as("B"), increment, "build form", { folder: path.join(dir, "missing"), ref: prepared.ref, name: prepared.name });
    assert.ok(!missing.ok && missing.refused === "no-workspace", JSON.stringify(missing));
    assert.deepEqual(await readClaims(log, project), []);
    git(site, "branch", `codex/${prepared.name}`, prepared.ref);
    const failed = await workspace.attachWorkspace(as("B"), increment, "build form", { folder, ref: prepared.ref, name: prepared.name });
    assert.ok(!failed.ok && failed.refused === "no-workspace", JSON.stringify(failed));
    assert.deepEqual(await readClaims(log, project), []);
    assert.deepEqual((await log.since(project, 0)).lines.filter((line) => line.kind === "claimed" || line.kind === "released").map((line) => line.kind), ["claimed", "released"]);
    assert.equal(git(folder, "rev-parse", "--abbrev-ref", "HEAD").trim(), "HEAD");
    assert.ok(existsSync(folder));
    assert.equal(await statusOf(library, increment), "proposal", "the released claim leaves it nobody's work: a proposal again (5.29)");
  });
});

test("5.59 a workspace for an increment claims every capability on its list with it, all or nothing; a listed capability another live session holds, before main is fetched or in the moment before the claim, refuses it naming that capability and its holder, leaving no worktree, branch or claim, and a claim-refused line under the increment", async () => {
  await withWorld(async ({ dir, log, library, project, site, park, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [form, mail, page, button, banner] = [await capability("Form"), await capability("Mail"), await capability("Page"), await capability("Button"), await capability("Banner")];
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const wide = async (title: string, capabilities: string[]) => {
      const { id } = await workRecords(library).addIncrement({ arc, title, objective: title, body: title });
      await workRecords(library).editIncrement(id, { capabilities });
      return id;
    };
    const refusedUnder = async (from: number) => (await log.since(project, 0)).lines.slice(from)
      .filter((line) => line.kind === "claim-refused").map((line) => [line.session, line.capability, line.under, line.holder]);
    const mine = async (session: string) => (await readClaims(log, project)).filter((one) => one.session === session);

    const both = await wide("form and mail", [mail, form]);
    const made = await makeWorkspace(as("A"), both, "form and mail");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.deepEqual((await mine("A")).map((one) => [one.increment ?? one.capability, one.branch]).sort(),
      [[both, made.branch], [form, made.branch], [mail, made.branch]].sort());
    const trees = worktrees(site);
    const branchesNow = branches(site);

    assert.equal((await claim({ ...as("B"), branch: "codex/page" }, page, "the page")).ok, true);
    const standing = await wide("page and button", [button, page]);
    let from = (await log.since(project, 0)).lines.length;
    const held = await makeWorkspace(as("A"), standing, "page and button");
    assert.ok(!held.ok && held.refused === "held" && held.holder.session === "B" && "listed" in held && held.listed === page, JSON.stringify(held));
    assert.deepEqual(await refusedUnder(from), [["A", page, standing, "B"]]);
    assert.equal(await statusOf(library, standing), "proposal", "not started");

    const raced = await wide("banner", [banner]);
    const locked = log.locked.bind(log);
    log.locked = async (project, work) => {
      log.locked = locked;
      await claim({ ...as("B"), branch: "codex/banner" }, banner, "the banner");
      return locked(project, work);
    };
    from = (await log.since(project, 0)).lines.length;
    const lost = await makeWorkspace(as("A"), raced, "banner");
    assert.ok(!lost.ok && lost.refused === "held" && "listed" in lost && lost.listed === banner, JSON.stringify(lost));
    assert.deepEqual(await refusedUnder(from), [["A", banner, raced, "B"]]);
    assert.deepEqual(worktrees(site), trees, "no worktree was made");
    assert.deepEqual(branches(site), branchesNow, "no branch was made");
    assert.deepEqual((await mine("A")).map((one) => one.increment ?? one.capability).sort(), [both, form, mail].sort(), "nothing else is held");
    assert.equal(await statusOf(library, raced), "proposal", "the released claim leaves it a proposal");

    const codex = await wide("button", [button]);
    const prepared = await makeWorkspace(as("B"), codex, "button");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    await release(as("A"), both);
    assert.equal((await claim({ ...as("A"), branch: "claude/button" }, button, "the button")).ok, true);
    const attached = await workspace.attachWorkspace(as("B"), codex, "button", { folder, ref: prepared.ref, name: prepared.name });
    assert.ok(!attached.ok && attached.refused === "held" && "listed" in attached && attached.listed === button, JSON.stringify(attached));
    assert.equal(git(folder, "rev-parse", "--abbrev-ref", "HEAD").trim(), "HEAD");
    assert.deepEqual((await mine("B")).map((one) => one.increment ?? one.capability).sort(), [banner, page].sort());
  });
});

test("5.13 a claim taken by this session during attachment is refused as already yours and never released or retargeted", async () => {
  await withWorld(async ({ dir, log, project, site, park, as }) => {
    const increment = await park("email form");
    const prepared = await makeWorkspace(as("B"), increment, "build form");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    const branch = `codex/${prepared.name}`;
    const locked = log.locked.bind(log);
    log.locked = async (project, work) => {
      log.locked = locked;
      await claim({ ...as("B"), branch }, increment, "the other call");
      return locked(project, work);
    };
    const refused = await workspace.attachWorkspace(as("B"), increment, "build form", { folder, ref: prepared.ref, name: prepared.name });
    assert.ok(!refused.ok && refused.refused === "yours", JSON.stringify(refused));
    const [held] = await readClaims(log, project);
    assert.equal(held?.branch, branch);
    assert.equal(held?.reason, "the other call");
    assert.equal(git(folder, "rev-parse", "--abbrev-ref", "HEAD").trim(), "HEAD");
  });
});

test("5.13 a session that holds work on a branch GitHub reports merged, before the merge watch has run, gets a fresh workspace instead of being pointed at the merged branch", async () => {
  await withWorld(async ({ log, project, park, as }) => {
    const increment = await park("email form");
    assert.equal((await claim({ ...as("A"), branch: "claude/landed" }, increment, "first unit")).ok, true);
    const mergedPulls = async (_folder: string, branch: string) => branch === "claude/landed" ? [{ number: 7, mergedAt: new Date(Date.now() + 1_000).toISOString() }] : [];

    const made = await makeWorkspace(as("A"), increment, "next unit", { mergedPulls });

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.notEqual(made.branch, "claude/landed");
    assert.deepEqual((await readClaims(log, project)).map(({ session, branch }) => ({ session, branch })), [{ session: "A", branch: made.branch }]);
  });
});

test("5.13 a session that holds work on a branch whose pull request waits in the merge queue gets a fresh workspace on a new branch, and still holds the work there", async () => {
  await withWorld(async ({ log, project, park, as }) => {
    const increment = await park("email form");
    assert.equal((await claim({ ...as("A"), branch: "claude/queued" }, increment, "first unit")).ok, true);
    const queuedPulls = async (_folder: string, branch: string) => branch === "claude/queued" ? [9] : [];

    const made = await makeWorkspace(as("A"), increment, "next unit", { mergedPulls: async () => [], queuedPulls });

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.notEqual(made.branch, "claude/queued");
    assert.deepEqual((await readClaims(log, project)).map(({ session, increment, branch }) => ({ session, increment, branch })), [{ session: "A", increment, branch: made.branch }]);
  });
});

test("5.13 a Claude Code session that holds work on the main checkout's branch gets a fresh workspace, and its claim moves onto the new branch without ever being released; held on a live worktree's branch it is still refused", async () => {
  await withWorld(async ({ log, project, site, park, as }) => {
    const increment = await park("email form");
    assert.equal((await claim({ ...as("A"), branch: "main" }, increment, "claimed from the main checkout")).ok, true);
    const lines = (await log.since(project, 0)).lines.length;

    const made = await makeWorkspace(as("A"), increment, "building the email form", { mergedPulls: async () => [], queuedPulls: async () => [] });

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.ok(worktrees(site).includes(path.resolve(made.folder)));
    assert.deepEqual((await readClaims(log, project)).map(({ session, increment, branch }) => ({ session, increment, branch })), [{ session: "A", increment, branch: made.branch }]);
    assert.deepEqual((await log.since(project, 0)).lines.slice(lines).filter((line) => line.kind === "released"), [], "no moment releases it");

    const again = await makeWorkspace(as("A", made.folder), increment, "again", { mergedPulls: async () => [], queuedPulls: async () => [] });
    assert.ok(!again.ok && again.refused === "yours" && again.claim.branch === made.branch, JSON.stringify(again));
    const fromMain = await makeWorkspace(as("A"), increment, "again", { mergedPulls: async () => [], queuedPulls: async () => [] });
    assert.ok(!fromMain.ok && fromMain.refused === "yours" && fromMain.claim.branch === made.branch, JSON.stringify(fromMain));
  });
});

test("5.13 a Codex session that holds work on the main checkout's branch has its workspace prepared and attached, and its claim moves onto the attached branch without ever being released; if attaching fails it goes back", async () => {
  await withWorld(async ({ dir, log, project, site, park, as }) => {
    const watch = { mergedPulls: async () => [], queuedPulls: async () => [], allOpenPulls: async () => new Map() };
    const increment = await park("email form");
    assert.equal((await claim({ ...as("B"), branch: "main" }, increment, "claimed from the main checkout")).ok, true);
    const lines = (await log.since(project, 0)).lines.length;

    const prepared = await makeWorkspace(as("B"), increment, "building the email form", watch);
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    const broken = path.join(dir, "broken-worktree");
    git(site, "worktree", "add", "--detach", broken, prepared.ref);
    git(site, "branch", `codex/${prepared.name}`, prepared.ref);
    const failed = await workspace.attachWorkspace(as("B"), increment, "building the email form", { folder: broken, ref: prepared.ref, name: prepared.name }, watch);
    assert.ok(!failed.ok && failed.refused === "no-workspace", JSON.stringify(failed));
    assert.deepEqual((await readClaims(log, project)).map(({ session, branch }) => ({ session, branch })), [{ session: "B", branch: "main" }]);
    git(site, "branch", "-D", `codex/${prepared.name}`);

    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    const attached = await workspace.attachWorkspace(as("B"), increment, "building the email form", { folder, ref: prepared.ref, name: prepared.name }, watch);

    assert.ok(attached.ok, JSON.stringify(attached));
    assert.deepEqual((await readClaims(log, project)).map(({ session, increment, branch }) => ({ session, increment, branch })), [{ session: "B", increment, branch: attached.branch }]);
    assert.deepEqual((await log.since(project, 0)).lines.slice(lines).filter((line) => line.kind === "released"), [], "no moment releases it");
    const again = await makeWorkspace(as("B"), increment, "again", watch);
    assert.ok(!again.ok && again.refused === "yours" && again.claim.branch === attached.branch, JSON.stringify(again));
  });
});

test("5.12 a Claude Code session the app started in its own linked worktree attaches that folder: it holds the work on that worktree's branch, and no second worktree is made", async () => {
  await withWorld(async ({ dir, log, library, project, site, park, as }) => {
    const increment = await park("email form");
    const folder = path.join(dir, "app-made");
    git(site, "worktree", "add", "-b", "claude/app-made", folder, "main");

    const attached = await workspace.attachWorkspace(as("A", folder), increment, "build form", { folder });

    assert.ok(attached.ok, JSON.stringify(attached));
    assert.equal(attached.folder, folder);
    assert.equal(attached.branch, "claude/app-made");
    assert.deepEqual(worktrees(site), [path.resolve(site), path.resolve(folder)], "no second worktree");
    assert.deepEqual((await readClaims(log, project)).map(({ session, branch }) => ({ session, branch })), [{ session: "A", branch: "claude/app-made" }]);
    assert.equal(await statusOf(library, increment), "active");
  });
});

test("5.25 making a workspace for work that already has an open pull request is refused naming it, before anything is claimed or made, unless the session says to build beside it; a GitHub that cannot be asked refuses nothing", async () => {
  await withWorld(async ({ log, project, site, park, as }) => {
    const increment = await park("email form");
    const stem = increment.replace(/_/g, "-");
    const pull = (number: number) => ({ number, draft: false, queued: false });
    const allOpenPulls = async () => new Map([[`codex/${stem}-a1b2c3`, pull(716)], ["claude/increment-other-d4e5f6", pull(700)]]);

    const refused = await makeWorkspace(as("A"), increment, "build form", { allOpenPulls });

    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.ok(!refused.ok && refused.refused === "no-workspace");
    assert.deepEqual(refused.openPulls, [{ number: 716, branch: `codex/${stem}-a1b2c3` }], "the pulls are data, not only wording");
    assert.match(refused.why, /#716/);
    assert.match(refused.why, new RegExp(`codex/${stem}-a1b2c3`));
    assert.doesNotMatch(refused.why, /#700/);
    assert.deepEqual(await readClaims(log, project), [], "nothing claimed");
    assert.deepEqual(worktrees(site), [path.resolve(site)], "no worktree made");

    const beside = await makeWorkspace(as("A"), increment, "build form", { allOpenPulls }, { despiteOpenPulls: true });
    assert.ok(beside.ok && beside.status === "ready", JSON.stringify(beside));
    await release(as("A"), increment);

    const unasked = await makeWorkspace(as("A"), increment, "build form", { allOpenPulls: async () => undefined });
    assert.ok(unasked.ok && unasked.status === "ready", JSON.stringify(unasked));
  });
});

test("5.69 making a workspace for work a local branch named for it carries with commits ahead of origin/main is refused naming each branch, its commits ahead and its worktree, before anything is claimed or made, unless the session says to build beside them; a branch with nothing ahead refuses nothing", async () => {
  await withWorld(async ({ dir, log, library, project, site, park, as }) => {
    const increment = await park("email form");
    const stem = increment.replace(/_/g, "-");
    const earlier = path.join(dir, "earlier-lane");
    git(site, "worktree", "add", "-b", `claude/${stem}-a1b2c3`, earlier, "main");
    writeFileSync(path.join(earlier, "form.txt"), "half a form\n");
    git(earlier, "add", ".");
    git(earlier, "commit", "-m", "half the form");
    git(site, "branch", `codex/${stem}-d4e5f6`, "main");
    git(site, "branch", "claude/increment-other-0a1b2c", `claude/${stem}-a1b2c3`);
    const before = worktrees(site);

    const refused = await makeWorkspace(as("A"), increment, "build form", { allOpenPulls: async () => undefined });

    assert.ok(!refused.ok && refused.refused === "no-workspace", JSON.stringify(refused));
    assert.deepEqual(refused.localBranches, [{ branch: `claude/${stem}-a1b2c3`, ahead: 1, folder: path.resolve(earlier) }], "the branches are data, not only wording");
    assert.match(refused.why, new RegExp(`claude/${stem}-a1b2c3`));
    assert.ok(refused.why.includes(path.resolve(earlier)), refused.why);
    assert.doesNotMatch(refused.why, /d4e5f6|increment-other/);
    assert.deepEqual(await readClaims(log, project), [], "nothing claimed");
    assert.deepEqual(worktrees(site), before, "no worktree made");

    const verb = WORKSPACE_FAMILIES[0]!.bare!;
    await assert.rejects(
      verb.act({ work: increment, reason: "build form", "despite-open-pulls": false, "despite-local-branches": false }, as("A"), WORDS),
      (error: Error) => error.message.includes(`storytree workspace ${increment} --reason <text> --despite-local-branches`),
      "the command line names its own way past them",
    );
    const tools = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string; data?: Record<string, unknown> }>>();
    sessionTools().registerTools?.((name, _description, _input, act) => { tools.set(name, act as never); });
    const beside = await tools.get("make_workspace")!({ increment, reason: "build form", despite_local_branches: true }, { library, log, project, caller: { session: "A" }, folder: site, quietMs: 0, writer: {} } as unknown as ToolCall);
    assert.equal(beside.data?.made, true, beside.text);
  });
});

test("5.47 a worktree git makes while printing to stderr is made and claimed; one git fails to make after its progress line is refused with git's own error, and leaves no claim, folder or branch behind", async () => {
  await withWorld(async ({ log, project, site, park, as }) => {
    const increment = await park("email form");

    const made = await makeWorkspace(as("A"), increment, "building the email form");

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.ok(worktrees(site).includes(path.resolve(made.folder)));
    assert.deepEqual((await readClaims(log, project)).map(({ increment, branch }) => ({ increment, branch })), [{ increment, branch: made.branch }]);

    renameSync(path.join(site, ".git", "worktrees"), path.join(site, ".git", "worktrees-aside"));
    writeFileSync(path.join(site, ".git", "worktrees"), "not a folder\n");
    const reset = await park("password reset");
    const [before, branchesBefore] = [worktrees(site), branches(site)];

    const refused = await makeWorkspace(as("A"), reset, "building the reset");

    assert.ok(!refused.ok && refused.refused === "no-workspace", JSON.stringify(refused));
    assert.match(refused.why, /fatal: could not create leading directories/);
    assert.doesNotMatch(refused.why, /Preparing worktree/);
    assert.deepEqual(worktrees(site), before, "the half-made worktree is removed");
    assert.deepEqual(branches(site), branchesBefore, "its branch is deleted");
    assert.deepEqual((await readClaims(log, project)).map(({ increment }) => increment), [increment]);
  });
});

test("5.48 a session claiming again, from a linked worktree, work it holds on another branch holds it on that worktree's branch from then on; claiming it again from the main checkout leaves it there", async () => {
  await withWorld(async ({ dir, log, project, site, park, as }) => {
    const increment = await park("email form");
    assert.equal((await claim({ ...as("A"), branch: "main" }, increment, "claimed from the main checkout")).ok, true);
    const folder = path.join(dir, "by-hand");
    git(site, "worktree", "add", "-b", "claude/by-hand", folder, "origin/main");

    const again = await claim({ ...as("A", folder), branch: "claude/by-hand" }, increment, "claimed again in its worktree");

    assert.ok(again.ok && again.alreadyHeld !== true, JSON.stringify(again));
    assert.deepEqual((await readClaims(log, project)).map(({ session, branch }) => ({ session, branch })), [{ session: "A", branch: "claude/by-hand" }]);
    const fromMain = await claim({ ...as("A"), branch: "main" }, increment, "claimed from the main checkout");
    assert.ok(fromMain.ok && fromMain.alreadyHeld === true, JSON.stringify(fromMain));
    assert.deepEqual((await readClaims(log, project)).map(({ branch }) => branch), ["claude/by-hand"]);
  });
});
