import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, type Library } from "@storytree/library";
import { queueOf } from "@storytree/leases";
import { ACTIVITY_DATABASE, openActivityLog } from "../activity/index.js";
import { readClaim, readClaims } from "../index.js";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { claim, claimClearingOwnerWait, closed, closeRefusal, release, releaseAsked, releaseFor, type ClaimContext } from "./index.js";
import { type OpenPull } from "./merges.js";
import { staleClaims } from "./stale-claims.js";
import { WORKSPACE_FAMILIES } from "./verbs.js";
import { sessionTools, type ToolCall } from "../door/tools.js";
import { withWorld, arcOf, statusOf, clockPastLastLine } from "../testing/claims-world.js";

test("5.33 the session manager's worklist lists claimed increments whose holder is quiet, with no running command and no open pull request, routing a gone holder's, and one whose process stopped and that stayed quiet the quiet time since, to release, and a quiet one's to ask; nothing is ended until the manager releases", async () => {
  await withWorld(async ({ log, project, library, emailForm, as }) => {
    const quietMs = 1_000;
    const { arc, park } = await arcOf(library);
    const [crashed, waiting, reviewed, busy, ended] = [await park("crashed"), await park("waiting"), await park("reviewed"), await park("busy"), await park("ended")];
    assert.equal((await claim(as("C"), crashed, "driving it")).ok, true);
    assert.equal((await claim(as("A", { branch: "a-branch" }), waiting, "driving it")).ok, true);
    assert.equal((await claim(as("A"), emailForm, "building the form")).ok, true);
    assert.equal((await claim(as("D", { branch: "d-branch" }), reviewed, "driving it")).ok, true);
    const store = await connect({ url: testServerUrl() });
    try {
      await (await store.ownDatabase(ACTIVITY_DATABASE)).query("UPDATE activity SET at = at - interval '13 hours' WHERE project = $1 AND session = 'C'", [project]);
    } finally {
      await store.close();
    }
    assert.equal((await claim(as("E"), ended, "driving it")).ok, true);
    await log.append(project, { session: "E", harness: "claude-code", source: "hook", kind: "session-ended", reason: "other" });
    const justStopped = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: async () => new Map() });
    assert.deepEqual(justStopped.claims.filter(({ holder }) => holder === "E").map(({ route, ended }) => [route, ended]), [["ask", undefined]], "a holder stopped within the quiet time is only asked");
    await clockPastLastLine(log, project, quietMs + 300, "A and D to be quiet, waiting, and E to stay quiet since it stopped");
    assert.equal((await claim(as("B"), busy, "driving it")).ok, true);
    await log.append(project, { session: "B", harness: "codex", source: "hook", kind: "command-started", command: "pnpm test", call: "c1" });

    const open: OpenPull = { number: 7, draft: false, queued: false };
    const pulls = async () => new Map([["d-branch", open]]);
    const worklist = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: pulls });
    assert.deepEqual(worklist.claims.map(({ increment, holder, route }) => [increment, holder, route]), [[crashed, "C", "release"], [waiting, "A", "ask"], [ended, "E", "release"]],
      "B is busy, D's branch has an open pull request, A's capability claim is no increment, and E ended and stayed quiet (ADR-1311 D2)");
    assert.deepEqual(worklist.claims.map(({ ended }) => ended), [undefined, undefined, true], "E's release is for its ended process, not for reading gone");
    assert.equal(worklist.pullsUnread, undefined);
    assert.equal(worklist.claims[1]?.branch, "a-branch");
    assert.deepEqual((await log.since(project, 0)).lines.filter((line) => line.kind === "released"), [], "reading the worklist ends nothing");
    assert.equal(await statusOf(library, arc, crashed), "active", "the gone holder's increment stays active until released");

    assert.deepEqual(await releaseFor(as("B", { quietMs }), crashed, "C", "gone: no line for 13 hours"), { ok: true, returned: true });
    assert.deepEqual((await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: pulls })).claims.map(({ increment }) => increment), [waiting, ended]);

    const unread = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: async () => undefined });
    assert.equal(unread.pullsUnread, true, "a GitHub that cannot be asked is said, never read as no pull request");
    assert.deepEqual(unread.claims.map(({ increment }) => increment), [waiting, reviewed, ended]);
  });
});

test("5.81 · a pool lane's holder whose beats stopped, with no recent line and no recorded running command, reads idle but not stopped and is routed to ask, never release; it is routed release as ended only once its runner's exit line, or its beats' own end, is recorded and the quiet time has passed (regression: a Kimi lane's long quiet tool call, friction_3e90559c7bed, 2026-12-01)", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const quietMs = 30 * 60 * 1000;
    const { park } = await arcOf(library);
    const [quiet, exited, beatEnded] = [await park("quiet lane"), await park("exited lane"), await park("beat-ended lane")];
    assert.ok((await claim(as("A"), quiet, "a pool lane")).ok);
    assert.ok((await claim(as("C"), exited, "a pool lane")).ok);
    assert.ok((await claim(as("D"), beatEnded, "a pool lane")).ok);
    for (const session of ["A", "C", "D"]) await log.beats.beat(project, session, { lane: true });
    const beat = (await log.beats.of(project, ["A"])).get("A")!;
    assert.equal(beat.lane, true);
    const at = (ms: number) => new Date(Date.parse(beat.at) + ms);
    const own = (session: string) => ({ session, harness: session === "D" ? "codex" : "claude-code", source: "hook" }) as const;
    await log.append(project, { ...own("A"), kind: "command-started", command: "sleep 7200", call: "long" }, { at: at(-1_000).toISOString() });
    await log.append(project, { ...own("C"), kind: "prompt-submitted" }, { at: at(-1_000).toISOString() });
    await log.append(project, { ...own("C"), source: "tool", kind: "turn-ended", background: 0, exits: true }, { at: at(60_000).toISOString() });
    await log.beats.beat(project, "D", { lane: true, ended: true });
    const now = at(2 * 60 * 60 * 1000);
    const pulls = async () => new Map<string, OpenPull>();

    const quietClaim = (await readClaims(log, project, { quietMs, now })).find(({ session }) => session === "A");
    assert.equal(quietClaim?.holder, "idle", "quiet for two hours, its command past its limit");
    assert.notEqual(quietClaim?.quiet?.because, "stopped", "its beats stopping is not its process stopping");
    const worklist = await staleClaims({ log, project, folder: "." }, { quietMs, now, allOpenPulls: pulls });
    assert.deepEqual(worklist.claims.map(({ increment, holder, route, ended }) => [increment, holder, route, ended]), [
      [quiet, "A", "ask", undefined],
      [exited, "C", "release", true],
      [beatEnded, "D", "release", true],
    ]);
  });
});

test("5.33 a quiet holder whose claim was taken on the main line, on main or on no branch, but who worked on a branch of its own with an open pull request, is left off the worklist; one whose own branch has no open pull request is still listed (regression: friction_818dadd6a06a)", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const quietMs = 1_000;
    const { park } = await arcOf(library);
    const [onMain, branchless, unpulled] = [await park("claimed on main"), await park("claimed on no branch"), await park("no pull request")];
    assert.ok((await claim(as("A", { branch: "main" }), onMain, "driving it")).ok);
    assert.ok((await claim(as("B"), branchless, "driving it")).ok);
    assert.ok((await claim(as("C", { branch: "main" }), unpulled, "driving it")).ok);
    assert.equal((await readClaims(log, project)).find(({ increment }) => increment === onMain)?.branch, "main", "A's claim records the main line");
    for (const [session, harness] of [["A", "claude-code"], ["B", "codex"], ["C", "claude-code"]] as const) {
      await log.append(project, { session, harness, source: "hook", folder: `/worktrees/${session}`, branch: `claude/increment-${session}`, kind: "file-edited", files: ["x.ts"] });
    }
    await clockPastLastLine(log, project, quietMs + 300, "A, B and C to be quiet");

    const open: OpenPull = { number: 7, draft: false, queued: false };
    const pulls = async () => new Map([["claude/increment-A", open], ["claude/increment-B", { ...open, number: 8 }]]);
    const worklist = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: pulls });
    assert.deepEqual(worklist.claims.map(({ increment, holder, route }) => [increment, holder, route]), [[unpulled, "C", "ask"]],
      "A's and B's own branches have open pull requests; C's has none");
    assert.equal(worklist.pullsUnread, undefined);

    assert.deepEqual(await releaseFor(as("D", { quietMs }), onMain, "A", "quiet: checking the branchless rest"), { ok: true, returned: true });
    const branchlessOnly = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: pulls });
    assert.deepEqual(branchlessOnly.claims.map(({ increment }) => increment), [unpulled], "with no quiet claim naming a branch, GitHub is still asked for the holders' own branches");
  });
});

test("5.33 · a quiet holder whose command started between two of its other lines and has no run yet is not on the worklist, while a quiet holder with no command is", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const quietMs = 1_000;
    const { park } = await arcOf(library);
    const [building, idle] = [await park("building"), await park("idle")];
    assert.ok((await claim(as("B"), building, "driving it")).ok);
    assert.ok((await claim(as("C"), idle, "driving it")).ok);
    const own = { session: "B", harness: "codex", source: "hook", folder: "/worktrees/B" } as const;
    await log.append(project, { ...own, kind: "file-edited", files: ["a.ts"] });
    await log.append(project, { ...own, kind: "command-started", command: "pnpm gate", call: "c1" });
    await log.append(project, { ...own, kind: "file-edited", files: ["b.ts"] });
    await clockPastLastLine(log, project, quietMs + 300, "B and C to be quiet, B's command still unfinished");

    const worklist = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: async () => new Map() });
    assert.deepEqual(worklist.claims.map(({ increment, holder, route }) => [increment, holder, route]), [[idle, "C", "ask"]],
      "B's command is still running, so only C is listed");
  });
});

async function withOtherProject(body: (other: Library) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const other = await storytree.openProject(name);
    await other.addStory({ title: "Assessments are marked" });
    await body(other);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestProjects([name]);
    }
  }
}

function reaching(library: Library, other: Library): Library {
  return {
    ...library,
    reach: async (name: string) => {
      if (name === other.name) return other;
      throw Object.assign(new Error(`Project ${JSON.stringify(name)} is neither factory ${JSON.stringify(library.name)} nor a project that names it.`), { name: "OutsideCircleError" });
    },
  } as Library;
}

async function ageSession(project: string, session: string, hours: number): Promise<void> {
  const store = await connect({ url: testServerUrl() });
  try {
    await (await store.ownDatabase(ACTIVITY_DATABASE)).query(`UPDATE activity SET at = at - interval '${hours} hours' WHERE project = $1 AND session = $2`, [project, session]);
  } finally {
    await store.close();
  }
}

const COMMAND_WORDS = { door: "command", say: (step: { command?: string; tool?: string }) => step.command ?? step.tool! } as never;

function workspaceVerb(name: string) {
  return WORKSPACE_FAMILIES[0]!.verbs.find((verb) => (verb.command as { name?: string }).name === name)!;
}

test("5.77 · closing an increment from a checkout whose folder names another project ends its holder's claims on it and on the capability taken under it in the project whose library holds it, writing no closed line to the folder's project; another session's live claim there still refuses the close (regression: the mono-assessment claim closed from storytree's checkout)", async () => {
  await withWorld(async ({ log, project, as }) => {
    await withOtherProject(async (mono) => {
      const { park } = await arcOf(mono);
      const [work, other] = [await park("mark assessments"), await park("grade report")];
      const [story] = (await mono.projectTree()).stories;
      const marking = (await mono.addCapability({ title: "Marking", story: story!.id })).id;
      const inMono = (session: "A" | "B"): ClaimContext => ({ ...as(session), library: mono, project: mono.name });
      const fromStorytree = (session: "A" | "B"): ClaimContext => ({ ...as(session), library: mono });
      assert.ok((await claim(inMono("A"), work, "marking assessments")).ok);
      assert.ok((await claim(inMono("A"), marking, "building marking")).ok);
      assert.ok((await claim(inMono("B"), other, "grading")).ok);

      assert.equal(await closeRefusal(fromStorytree("A"), work), undefined, "its holder closes it");
      await closed(fromStorytree("A"), work, "landed");
      assert.deepEqual((await readClaims(log, mono.name)).map(({ increment, capability, session }) => [increment ?? capability, session]), [[other, "B"]],
        "A's claims on the increment and on the capability under it ended in mono-assessment; B's stands");
      assert.deepEqual((await log.since(mono.name, 0)).lines.flatMap((line) => (line.kind === "closed" ? [[line.session, line.increment, line.disposition]] : [])), [["A", work, "landed"]]);
      assert.deepEqual((await log.since(project, 0)).lines, [], "nothing is written to the folder's project");

      const refused = await closeRefusal(fromStorytree("A"), other);
      assert.equal(refused?.holder.session, "B", "B holds it live in mono-assessment, so A's close from storytree's checkout is refused naming B");
    });
  });
});

test("5.77 · the session manager's asked release from a checkout whose folder names another project returns its holder's claims on the increment and on the capability taken under it in the project whose library holds it, writing nothing to the folder's project", async () => {
  await withWorld(async ({ log, project, as }) => {
    await withOtherProject(async (mono) => {
      const { park } = await arcOf(mono);
      const work = await park("mark assessments");
      const [story] = (await mono.projectTree()).stories;
      const marking = (await mono.addCapability({ title: "Marking", story: story!.id })).id;
      const inMono = (session: "A" | "B"): ClaimContext => ({ ...as(session), library: mono, project: mono.name });
      const fromStorytree = (session: "A" | "B"): ClaimContext => ({ ...as(session), library: mono });
      assert.ok((await claim(inMono("A"), work, "marking assessments")).ok);
      assert.ok((await claim(inMono("A"), marking, "building marking")).ok);
      const before = (await log.since(project, 0)).lines;

      assert.deepEqual((await releaseAsked(fromStorytree("A"), work)).sort(), [marking, work].sort(), "A's claim on the increment and the capability under it are returned");
      assert.deepEqual(await readClaims(log, mono.name), [], "A holds nothing in mono-assessment any more");
      assert.deepEqual((await log.since(project, 0)).lines, before, "nothing is written to the folder's project");
    });
  });
});

test("5.77 · a session clearing an owner wait from a checkout whose folder names another project claims the increment in the project whose library holds it and clears the wait there, writing no claim to the folder's project", async () => {
  await withWorld(async ({ log, project, as }) => {
    await withOtherProject(async (mono) => {
      const { park } = await arcOf(mono);
      const work = await park("mark assessments");
      await workRecords(mono).addWaitFor(work, { releaser: "owner", note: "run the install", why: "it unblocks the work" });
      const before = (await log.since(project, 0)).lines;

      const cleared = await claimClearingOwnerWait({ ...as("A"), library: mono }, work, "finishing it");
      assert.ok(cleared.ok, JSON.stringify(cleared));
      assert.equal((await readClaim(log, mono.name, work))?.session, "A", "A holds it in mono-assessment");
      assert.equal(await readClaim(log, project, work), undefined, "the folder's project holds no claim on it");
      assert.deepEqual(await workRecords(mono).waitsFor(work), [], "the owner wait is cleared in mono-assessment");
      assert.deepEqual((await log.since(project, 0)).lines, before, "nothing is written to the folder's project");
    });
  });
});

test("5.78 · the stale-claim worklist and the session manager's release, by command, read and end claims in the project named, not the folder's, returning its increment there, and the release the worklist prints names that project; without one they act on the folder's project", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    await withOtherProject(async (mono) => {
      const { arc, park } = await arcOf(mono);
      const work = await park("mark assessments");
      assert.ok((await claim({ ...as("A"), library: mono, project: mono.name }, work, "marking assessments")).ok);
      await ageSession(mono.name, "A", 13);
      const context = { ...as("C"), library: reaching(library, mono) } as never;
      const stale = workspaceVerb("stale");
      const release = workspaceVerb("release");

      assert.equal((await stale.act({}, context, COMMAND_WORDS)).text, "No claimed increment is stale.", "the folder's project holds no claim");
      const listed = (await stale.act({ project: mono.name }, context, COMMAND_WORDS)).text;
      assert.match(listed, new RegExp(`^1 claimed increment is stale:\n- ${work}: Claude Code session A \\(marking assessments\\), last seen [^\n]*\\. Gone: storytree workspace release ${work} --holder A --project ${mono.name} --reason <why>\\.$`), listed);

      await assert.rejects(release.act({ work, holder: "A", reason: "gone 13 hours" }, context, COMMAND_WORDS), /A doesn't hold .*, and nobody else does/, "without a project the folder's is read");
      const released = (await release.act({ work, holder: "A", reason: "gone 13 hours", project: mono.name }, context, COMMAND_WORDS)).text;
      assert.equal(released, `Released ${work} for A: gone 13 hours; nobody holds it, so it is a proposal again.`);
      assert.deepEqual(await readClaims(log, mono.name), []);
      assert.deepEqual((await log.since(mono.name, 0)).lines.flatMap((line) => (line.kind === "released" ? [[line.session, line.holder, line.increment, line.reason]] : [])), [["C", "A", work, "gone 13 hours"]]);
      assert.equal(await statusOf(mono, arc, work), "proposal", "the increment is returned in mono-assessment's library");
      assert.deepEqual((await log.since(project, 0)).lines, [], "nothing is written to the folder's project");
    });
  });
});

test("5.78 · the stale_claims and release tools read and end claims in the project named, not the folder's, and the release the worklist names carries that project; without one they act on the folder's project", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    await withOtherProject(async (mono) => {
      await withTempDir(async (folder) => {
        const { park } = await arcOf(mono);
        const [gone, mine] = [await park("mark assessments"), await park("grade report")];
        assert.ok((await claim({ ...as("A"), library: mono, project: mono.name }, gone, "marking assessments")).ok);
        await ageSession(mono.name, "A", 13);
        assert.ok((await claim({ ...as("C"), library: mono, project: mono.name }, mine, "grading")).ok);
        const acts = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string; data?: Record<string, unknown>; refused?: boolean }>>();
        sessionTools({ merges: { allOpenPulls: async () => new Map() } }).registerTools?.((name, _description, _input, act) => { acts.set(name, act as never); });
        const call = { library: reaching(library, mono), log, project, caller: { session: "C", harness: "claude-code" }, folder, quietMs: 1_000, writer: {} } as unknown as ToolCall;
        const listed = (answer: { data?: Record<string, unknown> }) => (answer.data?.claims as { increment: string; holder: string; route: string }[]).map(({ increment, holder, route }) => [increment, holder, route]);

        assert.deepEqual(listed(await acts.get("stale_claims")!({}, call)), [], "the folder's project holds no claim");
        const named = await acts.get("stale_claims")!({ project: mono.name }, call);
        assert.deepEqual(listed(named), [[gone, "A", "release"]]);
        assert.ok(named.text.includes(`--holder A --project ${mono.name}`), named.text);

        const unnamed = await acts.get("release")!({ increment: mine }, call);
        assert.equal(unnamed.refused, true, "without a project the folder's is read, where C holds nothing");
        const released = await acts.get("release")!({ increment: mine, project: mono.name }, call);
        assert.equal(released.refused, undefined, released.text);
        assert.equal(released.text, `You released "grade report" (${mine}): nobody holds it, so it is a proposal again.`);
        assert.deepEqual((await readClaims(log, mono.name)).map(({ increment, session }) => [increment, session]), [[gone, "A"]]);
        assert.deepEqual((await log.since(project, 0)).lines, [], "nothing is written to the folder's project");
      });
    });
  });
});

test("5.79 · a claim standing on a closed increment is on the stale-claim worklist routed to release, marked closed, while its holder reads live with an open pull request on its branch, and the session manager's release ends it; a live claim on an open increment is not listed", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const quietMs = 60_000;
    const { arc, park } = await arcOf(library);
    const [done, open] = [await park("done"), await park("open")];
    assert.ok((await claim(as("A", { branch: "a-branch" }), done, "driving it")).ok);
    assert.ok((await claim(as("B", { branch: "b-branch" }), open, "driving it")).ok);
    await workRecords(library).closeIncrement(done, { disposition: "landed", pr: "#5", date: "2026-11-20" });
    const pulls = async () => new Map<string, OpenPull>([["a-branch", { number: 5, draft: false, queued: false }], ["b-branch", { number: 6, draft: false, queued: false }]]);

    const worklist = await staleClaims({ log, project, folder: ".", library } as never, { quietMs, allOpenPulls: pulls });
    assert.deepEqual(worklist.claims.map((stale) => [stale.increment, stale.holder, stale.route, (stale as { closed?: true }).closed]), [[done, "A", "release", true]]);
    assert.equal((await readClaim(log, project, done, { quietMs }))?.holder, "live", "A still reads live");

    assert.deepEqual(await releaseFor(as("C", { quietMs }), done, "A", "its increment closed"), { ok: true });
    assert.deepEqual((await readClaims(log, project, { quietMs })).map(({ increment, session }) => [increment, session]), [[open, "B"]]);
    assert.equal(await statusOf(library, arc, done), "closed", "a closed increment is not returned");
  });
});

test("5.107 · holders that are quiet but not dead (idle, gone by silence, stopped, closed out) are not freed by a read of the claims or a take of another claim: their claims and leases stand and each stays on the stale-claim worklist", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const quietMs = 1_000;
    const { park } = await arcOf(library);
    const [idle, gone, stopped, closedOut, other] = [await park("idle"), await park("gone"), await park("stopped"), await park("closed out"), await park("another")];
    assert.equal((await claim(as("A"), idle, "driving it")).ok, true);
    assert.equal((await claim(as("C"), gone, "driving it")).ok, true);
    assert.equal((await claim(as("E"), stopped, "driving it")).ok, true);
    assert.equal((await claim(as("D"), closedOut, "driving it")).ok, true);
    const store = await connect({ url: testServerUrl() });
    try {
      await (await store.ownDatabase(ACTIVITY_DATABASE)).query("UPDATE activity SET at = at - interval '13 hours' WHERE project = $1 AND session = 'C'", [project]);
    } finally {
      await store.close();
    }
    await log.append(project, { session: "E", harness: "claude-code", source: "hook", kind: "session-ended", reason: "other" });
    await log.append(project, { session: "D", harness: "codex", source: "tool", kind: "closed-out", safe: true, why: "finished", running: 0 });
    await clockPastLastLine(log, project, quietMs + 300, "the idle holder to be quiet for longer than the quiet time");

    const reading = async () => (await readClaims(log, project, { quietMs })).map(({ increment, session, holder, quiet }) => [increment, session, holder, quiet?.because]).sort();
    const expected = [[idle, "A", "idle", "idle"], [gone, "C", "idle", "gone"], [stopped, "E", "idle", "stopped"], [closedOut, "D", "idle", "closed-out"]].sort();
    assert.deepEqual(await reading(), expected, "each reads quiet for its own reason");
    assert.equal((await claim(as("B", { quietMs }), other, "taking another claim")).ok, true);
    assert.deepEqual(await reading(), [...expected, [other, "B", "live", undefined]].sort(), "the read and the take left every claim standing");
    assert.deepEqual((await log.since(project, 0)).lines.filter((line) => line.kind === "released"), [], "nothing was released");
    for (const [id, session] of [[idle, "A"], [gone, "C"], [stopped, "E"], [closedOut, "D"]] as const) {
      assert.deepEqual((await queueOf(await log.leases(), `claim:${project}/${id}`)).map((entry) => entry.session), [session], `${session}'s lease stands`);
    }

    const worklist = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: async () => new Map() });
    assert.deepEqual(worklist.claims.map(({ increment, holder }) => [increment, holder]).sort(), [[idle, "A"], [gone, "C"], [stopped, "E"], [closedOut, "D"]].sort());
  });
});

test("5.107 · a holder its own machine reads dead is not on the stale-claim worklist, while a quiet holder seen after that machine's restart is", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const mint = await openActivityLog(testServerUrl(), { machine: "mint" });
    try {
      const quietMs = 1_000;
      const { park } = await arcOf(library);
      const [dead, alive] = [await park("dead lane"), await park("quiet lane")];
      assert.equal((await claim(as("A", { log: mint }), dead, "driving it")).ok, true);
      await clockPastLastLine(log, project, 20, "the clock to pass the dead holder's last line");
      const restarted = { machine: "mint", at: new Date() };
      await clockPastLastLine(log, project, 20, "the clock to pass the restart");
      assert.equal((await claim(as("C", { log: mint }), alive, "driving it")).ok, true);
      await clockPastLastLine(log, project, quietMs + 300, "the surviving holder to be quiet for longer than the quiet time");

      const worklist = await staleClaims({ log, project, folder: "." }, { quietMs, restarted, allOpenPulls: async () => new Map() });
      assert.deepEqual(worklist.claims.map(({ increment, holder }) => [increment, holder]), [[alive, "C"]], "only the holder seen since the restart is listed");
    } finally {
      await mint.close();
    }
  });
});
