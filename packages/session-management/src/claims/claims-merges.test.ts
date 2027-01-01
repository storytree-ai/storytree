import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { type WriteOptions } from "@storytree/library";
import { type LockedLog } from "../activity/index.js";
import { readClaims } from "../index.js";
import { runHook } from "../hooks/index.js";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, testServerDataDir } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { claim, claimRefusal, holdForPull, release, type MergedPull, type MergeWatch } from "./index.js";
import { allMergedPullsThrough, allOpenPullsThrough, boardClaims, queuedPullsThrough, due, endMergedClaims, mergedPullsThrough, projectTempFile } from "./merges.js";
import { NOTICEBOARD_BOARD } from "./board-verbs.js";
import { withWorld, arcOf, clockPastLastLine } from "../testing/claims-world.js";

test("5.10 a claim taken on branch feature/signup ends with a merged line once GitHub shows a pull request from that branch merged after the claim was taken, found at the next tool call or hook line; one merged before the claim, or still open, ends nothing", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    await withTempDir(async (folder) => {
      writeMarker(folder, `${JSON.stringify({ project })}
`);
      await approveCheckout(folder, project);
      const pulls = new Map<string, MergedPull[]>();
      const merges: MergeWatch = { mergedPulls: async (_folder, branch) => pulls.get(branch) ?? [], everyMs: 0 };
      const held = async () => (await readClaims(log, project)).map(({ capability, session }) => [capability, session]);

      pulls.set("feature/signup", [{ number: 6, mergedAt: new Date(Date.now() - 3_600_000).toISOString() }]);
      assert.equal((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok, true);
      assert.equal((await claim(as("B", { branch: "feature/reset" }), passwordReset, "building the reset")).ok, true);
      await clockPastLastLine(log, project, 20, "the clock to pass the claims, so a merge now comes after them");

      const toolCall = () => endMergedClaims({ log, project, folder, session: "C", harness: "claude-code", source: "tool" }, merges);
      await toolCall();
      assert.deepEqual(await held(), [[emailForm, "A"], [passwordReset, "B"]], "a merge from before the claim, and an open pull request, end nothing");

      pulls.set("feature/signup", [...pulls.get("feature/signup")!, { number: 7, mergedAt: new Date().toISOString() }]);
      await toolCall();
      assert.deepEqual(await held(), [[passwordReset, "B"]], "the merge ended A's claim, at the next tool call");
      const merged = (await log.since(project, 0)).lines.filter((line) => line.kind === "merged");
      assert.deepEqual(
        merged.map((line) => line.kind === "merged" && { capability: line.capability, holder: line.holder, branch: line.branch, pr: line.pr, session: line.session }),
        [{ capability: emailForm, holder: "A", branch: "feature/signup", pr: 7, session: "C" }],
      );

      pulls.set("feature/reset", [{ number: 8, mergedAt: new Date().toISOString() }]);
      const edit = JSON.parse(readFileSync(new URL("../hooks/fixtures/claude-code/post-tool-use-write.json", import.meta.url), "utf8")) as Record<string, unknown>;
      await runHook({ argv: ["claude-code"], input: JSON.stringify({ ...edit, cwd: folder, session_id: "D" }), merges, locate: { dataDir: testServerDataDir() } });
      assert.deepEqual(await held(), [], "the merge ended B's claim, at the next hook line");
    });
  });
});

test("5.75 · a claim on increment B, or a capability under it, taken on increment A's branch records no branch, so A's merge ends A's claims with merged lines and B's stand; a claim under A on that branch records it", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const a = await park("email form", [emailForm]);
    const b = await park("password reset", [passwordReset]);
    const branch = "claude/increment-a-111111";
    const onA = as("A", { branch });
    assert.ok((await claim(onA, a, "driving the email form")).ok);
    assert.ok((await claim(onA, emailForm, "building the email form")).ok);
    assert.ok((await claim(onA, b, "driving the password reset")).ok);
    assert.ok((await claim(onA, passwordReset, "building the password reset")).ok);
    const branches = async () => new Map((await readClaims(log, project)).map(({ increment, capability, branch }) => [increment ?? capability, branch]));
    assert.deepEqual(await branches(), new Map([[a, branch], [emailForm, branch], [b, undefined], [passwordReset, undefined]]),
      "A and the capability under it are on A's branch; B and its capability record none");

    await clockPastLastLine(log, project, 20, "the clock to pass the claims, so a merge now comes after them");
    const merges: MergeWatch = { mergedPulls: async (_folder, asked) => (asked === branch ? [{ number: 12, mergedAt: new Date().toISOString() }] : []), everyMs: 0 };
    await endMergedClaims({ log, project, folder: "/work/site", session: "C", source: "tool" }, merges);
    assert.deepEqual(new Set((await readClaims(log, project)).map(({ increment, capability }) => increment ?? capability)), new Set([b, passwordReset]), "B's claims stand");
    const merged = (await log.since(project, 0)).lines.filter((line) => line.kind === "merged");
    assert.deepEqual(new Set(merged.map((line) => line.kind === "merged" && (line.increment ?? line.capability))), new Set([a, emailForm]), "A's claims ended merged");
  });
});

test("5.75 · after A's claim is held for its pull request, the session still on A's branch claims increment B with no branch, and the pull request's merge ends A's held claim while B's stands", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const a = await park("email form", [emailForm]);
    const b = await park("password reset", [passwordReset]);
    const branch = "claude/increment-a-111111";
    assert.ok((await claim(as("A", { branch }), a, "driving the email form")).ok);
    await holdForPull(as("C"), "A", 12, branch);
    assert.ok((await claim(as("A", { branch }), b, "driving the password reset")).ok);
    assert.deepEqual(new Map((await readClaims(log, project)).map(({ increment, session, branch }) => [increment, [session, branch]])),
      new Map([[a, ["pull-request-12", branch]], [b, ["A", undefined]]]), "B's claim records no branch");

    await clockPastLastLine(log, project, 20, "the clock to pass the claims, so a merge now comes after them");
    const merges: MergeWatch = { mergedPulls: async (_folder, asked) => (asked === branch ? [{ number: 12, mergedAt: new Date().toISOString() }] : []), everyMs: 0 };
    await endMergedClaims({ log, project, folder: "/work/site", session: "C", source: "tool" }, merges);
    assert.deepEqual((await readClaims(log, project)).map(({ increment, session }) => [increment, session]), [[b, "A"]], "the merge ended A's held claim, and B's stands");
  });
});

test("5.76 a capability claim is refused, naming the holder, while another session holds its parent or any capability inside it, at any depth, directly or through a claimed increment that lists it; siblings under one parent do not block each other", async () => {
  await withWorld(async ({ library, emailForm, as }) => {
    const [story] = (await library.projectTree()).stories;
    const behind = { levels: ["packages/signup/src/email-form"] };
    const confirm = (await library.addCapability({ title: "Confirmation link", story: story!.id, parent: emailForm }, behind)).id;
    const expiry = (await library.addCapability({ title: "Link expiry", story: story!.id, parent: confirm }, { levels: ["packages/signup/src/email-form/confirm"] })).id;
    const hints = (await library.addCapability({ title: "Typo hints", story: story!.id, parent: emailForm }, behind)).id;
    const holderSeen = async (id: string): Promise<string | undefined> => {
      const answer = await claim(as("B"), id, "I need it");
      return answer.ok ? undefined : answer.refused === "held" ? answer.holder.session : answer.refused;
    };

    assert.ok((await claim(as("A"), expiry, "expiring the link")).ok);
    assert.deepEqual([await holderSeen(confirm), await holderSeen(emailForm)], ["A", "A"], "a grandchild held refuses its parent and its grandparent");
    assert.equal(await holderSeen(hints), undefined, "a sibling of its parent is claimed");
    await release(as("B"), hints);
    await release(as("A"), expiry);

    assert.ok((await claim(as("A"), emailForm, "the whole form")).ok);
    assert.deepEqual([await holderSeen(expiry), await holderSeen(confirm), await holderSeen(hints)], ["A", "A", "A"], "a parent held refuses every capability inside it");
    await release(as("A"), emailForm);

    assert.ok((await claim(as("A"), confirm, "the confirmation link")).ok);
    assert.equal(await holderSeen(hints), undefined, "siblings under one parent do not block each other");
    await release(as("B"), hints);
    await release(as("A"), confirm);

    const { park } = await arcOf(library);
    const driving = await park("confirmation link", [confirm]);
    assert.ok((await claim(as("A"), driving, "driving the confirmation link")).ok);
    assert.deepEqual([await holderSeen(emailForm), await holderSeen(expiry)], ["A", "A"], "held through a claimed increment that lists it, its parent and what is inside it are refused");
    assert.equal(await holderSeen(hints), undefined, "and its sibling is claimed");
  });
});

test("5.115 · a capability claim refused under 5.76 records the held capability that blocks it as `through`, and the increment whose list holds it as `listedOn` when held through a list, on its claim-refused line and in the Held answer, from claim() and claimRefusal() alike; a refusal on the capability itself, held directly, carries neither", async () => {
  await withWorld(async ({ library, log, project, emailForm, passwordReset, as }) => {
    const [story] = (await library.projectTree()).stories;
    const confirm = (await library.addCapability({ title: "Confirmation link", story: story!.id, parent: emailForm }, { levels: ["packages/signup/src/email-form"] })).id;
    const { park } = await arcOf(library);
    const driving = await park("confirmation link", [passwordReset, confirm]);
    const refusals = async () => (await log.since(project, 0)).lines.filter((line) => line.kind === "claim-refused" && line.session === "B")
      .map((line) => Object.fromEntries(Object.entries(line).filter(([key]) => ["capability", "holder", "through", "listedOn"].includes(key))));
    const answered = (answer: { ok: boolean; refused?: string; heldFor?: string[] } | undefined) => {
      assert.ok(answer !== undefined && !answer.ok && answer.refused === "held", `refused as held, not ${JSON.stringify(answer)}`);
      const { through, listedOn } = answer as unknown as { through?: string; listedOn?: string };
      return Object.fromEntries(Object.entries({ through, listedOn }).filter(([, value]) => value !== undefined));
    };

    assert.ok((await claim(as("A"), driving, "driving the confirmation link")).ok);
    assert.deepEqual(answered(await claim(as("B"), emailForm, "I need the form")), { through: confirm, listedOn: driving }, "claim(): held through a list, the answer names the listed child and the increment");
    assert.deepEqual(await refusals(), [{ capability: emailForm, holder: "A", through: confirm, listedOn: driving }], "claim(): the line names them too");
    assert.deepEqual(answered(await claimRefusal(as("B"), emailForm, "I need the form again")), { through: confirm, listedOn: driving }, "claimRefusal(): the answer names them");
    assert.deepEqual((await refusals()).at(-1), { capability: emailForm, holder: "A", through: confirm, listedOn: driving }, "claimRefusal(): the line names them");
    await release(as("A"), driving);

    assert.ok((await claim(as("A"), confirm, "the confirmation link")).ok);
    assert.deepEqual(answered(await claim(as("B"), emailForm, "I need the form")), { through: confirm }, "claim(): held on the child directly, the child is named and no increment");
    assert.deepEqual((await refusals()).at(-1), { capability: emailForm, holder: "A", through: confirm }, "claim(): the line names the child only");
    assert.deepEqual(answered(await claimRefusal(as("B"), emailForm, "I need the form again")), { through: confirm }, "claimRefusal(): the answer names the child only");
    assert.deepEqual((await refusals()).at(-1), { capability: emailForm, holder: "A", through: confirm }, "claimRefusal(): the line names the child only");
    await release(as("A"), confirm);

    assert.ok((await claim(as("A"), emailForm, "the whole form")).ok);
    assert.deepEqual(answered(await claim(as("B"), emailForm, "I need it too")), {}, "claim(): a capability held directly names neither");
    assert.deepEqual((await refusals()).at(-1), { capability: emailForm, holder: "A" }, "claim(): its line names neither");
    assert.deepEqual(answered(await claimRefusal(as("B"), emailForm, "I need it again")), {}, "claimRefusal(): the answer names neither");
    assert.deepEqual((await refusals()).at(-1), { capability: emailForm, holder: "A" }, "claimRefusal(): its line names neither");
  });
});

test("5.37 when a claim on an increment ends because its branch's pull request merged, that increment's pending plan changes are applied first, marked with the pull request and written by the session that saw the merge", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const arc = await workRecords(library).createArc({ title: "Sign-up", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Rename the email form." });
    assert.equal((await claim(as("A", { branch: "feature/signup" }), increment.id, "renaming the form")).ok, true);
    await workRecords(library).pendChange(increment.id, { record: emailForm, fields: { title: "Address form" } });

    const mergedAt = new Date(Date.now() + 60_000).toISOString();
    const merges: MergeWatch = { mergedPulls: async (_folder, branch) => (branch === "feature/signup" ? [{ number: 7, mergedAt }] : []), everyMs: 0 };
    let applied: readonly string[] | undefined;
    const reach = async () => ({
      applyPending: async (id: string, pr?: string, options?: WriteOptions) => {
        assert.deepEqual((await readClaims(log, project)).map(({ increment }) => increment), [increment.id], "applied before the claim ends");
        const done = await workRecords(library).applyPending(id, pr, options);
        applied = done?.applied;
        return done;
      },
    });
    await endMergedClaims({ log, project, folder: "/work/site", session: "C", source: "tool", library: reach }, merges);

    assert.deepEqual(applied, [emailForm]);
    assert.equal(((await library.get(emailForm))?.fields as { title?: string } | undefined)?.title, "Address form");
    const [entry] = await library.history({ id: emailForm, newest: 1 });
    assert.equal(entry?.reason, `applied at the merge of PR #7 (${increment.id})`);
    assert.equal(entry?.actor, "session:C", "the history names who applied it");
    assert.deepEqual(await readClaims(log, project), [], "and then the claim ended");
  });
});

test("5.37 the noticeboard, which the box's runner and watcher read from the main checkout, applies a merged increment's pending plan changes before it ends the claim (regression: PR #426's change left unapplied, 2026-11-04)", { skip: process.platform === "win32" && "platform:posix: a stand-in gh on PATH must be an .exe on Windows" }, async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    await withTempDir(async (dir) => {
      const { park } = await arcOf(library);
      const work = await park("email form", [emailForm]);
      assert.ok((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok);
      await workRecords(library).pendChange(work, { record: emailForm, fields: { title: "Address form" } });
      await holdForPull(as("C"), "A", 12, "feature/signup");
      const bin = path.join(dir, "bin");
      mkdirSync(bin);
      const pulls = JSON.stringify([{ number: 12, mergedAt: new Date(Date.now() + 60_000).toISOString(), isCrossRepository: false }]);
      writeFileSync(path.join(bin, "gh"), `#!${process.execPath}\nconsole.log(${JSON.stringify(pulls)});\n`, { mode: 0o755 });
      const was = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${was ?? ""}`;
      try {
        await NOTICEBOARD_BOARD.act({}, { ...as("C"), session: "person:owner", folder: dir } as never, { door: "command", say: (step) => step.command ?? step.tool! });
      } finally {
        process.env.PATH = was;
      }
      assert.deepEqual(await readClaims(log, project), [], "the board saw the merge and ended the claims");
      assert.equal(((await library.get(emailForm))?.fields as { title?: string } | undefined)?.title, "Address form", "after applying the change");
      const [entry] = await library.history({ id: emailForm, newest: 1 });
      assert.equal(entry?.reason, `applied at the merge of PR #12 (${work})`);
    });
  });
});

test("5.10 the board asks GitHub itself before it shows claims, even in a minute a hook has already asked: a claim whose branch merged is not shown (regression: a merged branch's claim stood for 7 hours, 2026-09-29)", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    assert.equal((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok, true);
    let locks = 0;
    const counted = new Proxy(log, {
      get(target, key) {
        if (key === "locked") return (of: string, work: (locked: LockedLog) => Promise<unknown>) => { locks++; return log.locked(of, work); };
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const context = { log: counted, project, folder: "/work/site", session: "person:owner", source: "tool" as const };
    const unmerged = await boardClaims(context, { mergedPulls: async () => [] });
    assert.deepEqual(unmerged.map((claim) => claim.session), ["A"]);
    assert.equal(locks, 0, "with no merge to reconcile, displaying claims does not queue behind writers (concurrent scan waits, 2026-10-02)");
    await clockPastLastLine(log, project, 20, "the clock to pass A's claim, so a merge now comes after it");
    const merges: MergeWatch = { mergedPulls: async (_folder, branch) => (branch === "feature/signup" ? [{ number: 7, mergedAt: new Date().toISOString() }] : []) };
    due(project, 60_000);
    const shown = await boardClaims(context, merges);
    assert.deepEqual(shown, [], "the merge ended the claim");
    assert.equal(locks, 1, "a merge still rechecks the current holder under the project lock");
    assert.deepEqual(await readClaims(log, project), [], "and a merged line says so for every reader");
  });
});

test("5.10 asking gh for merged pull requests answers when gh exits, even while a process it started still holds its output (regression: gh's tzutil, 2026-09-28)", { timeout: 30_000 }, async (t) => {
  await withTempDir(async (folder) => {
    const gh = path.join(folder, "gh.mjs");
    const pidFile = path.join(folder, "descendant.pid");
    const merged = [{ number: 9, mergedAt: "2026-09-28T00:00:00Z", isCrossRepository: false }];
    writeFileSync(gh, `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "inherit", detached: true, cwd: tmpdir() });
writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
process.stdout.write(${JSON.stringify(JSON.stringify(merged))}, () => process.exit(0));
`);

    const started = Date.now();
    try {
      const result = await mergedPullsThrough(process.execPath, [gh])(folder, "feature/signup & more");
      const elapsed = Date.now() - started;
      t.diagnostic(`gh merge query returned in ${elapsed} ms`);
      assert.deepEqual(result, [{ number: 9, mergedAt: "2026-09-28T00:00:00Z" }], `gh must return its merged result while output is held (query took ${elapsed} ms)`);
      const pid = Number(readFileSync(pidFile, "utf8"));
      assert.doesNotThrow(() => process.kill(pid, 0), "the descendant still holds gh's output when the answer arrives");
    } finally {
      try { process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL"); } catch { }
    }
  });
});

function fakeGh(folder: string, name: string, answers: Record<string, unknown>): string {
  const gh = path.join(folder, `${name}.mjs`);
  writeFileSync(gh, String.raw`const answers = ${JSON.stringify(answers)};
const arg = (name) => process.argv.find((one) => one.startsWith(name))?.slice(name.length);
function selections(tokens) {
  const fields = [];
  for (let token = tokens.shift(); token !== undefined && token !== "}"; token = tokens.shift()) {
    if (token === "{") fields.at(-1).sub = selections(tokens);
    else if (token !== "...") fields.push({ name: token });
    else {
      const [, type] = tokens.splice(0, 3);
      fields.push({ type, sub: selections(tokens) });
    }
  }
  return fields;
}
function asked(value, fields) {
  if (Array.isArray(value)) return value.map((one) => asked(one, fields));
  if (value === null || typeof value !== "object") return value;
  const given = {};
  for (const { name, type, sub } of fields) {
    if (type !== undefined) Object.assign(given, value.__typename === type ? asked(value, sub) : {});
    else if (Object.hasOwn(value, name)) given[name] = sub === undefined ? value[name] : asked(value[name], sub);
  }
  return given;
}
const answer = answers[arg("after=") ?? ""];
let query = arg("query=");
if (query !== undefined) {
  while (query !== (query = query.replace(/\([^()]*\)/g, "")));
  answer.data = asked(answer.data, selections(query.match(/\.\.\.|[{}]|\w+/g))[0].sub);
}
process.stdout.write(JSON.stringify(answer));
`);
  return gh;
}

test("5.25 the open pull requests a workspace is refused beside are only this repository's, read page by page: a fork's on a branch named for the work is left out, and one GitHub does not say the head of, or an unfinished page, leaves the read incomplete", async () => {
  await withTempDir(async (folder) => {
    const node = (number: number, headRefName: string, from: string | null, cross: unknown = from !== "acme/app") =>
      ({ number, headRefName, isDraft: false, isInMergeQueue: false, ...(cross === null ? {} : { isCrossRepository: cross }), headRepository: from === null ? null : { nameWithOwner: from } });
    const page = (nodes: unknown[], next?: string) => ({ data: { repository: { nameWithOwner: "acme/app", pullRequests: { pageInfo: { hasNextPage: next !== undefined, endCursor: next ?? null }, nodes } } } });
    const read = (name: string, answers: Record<string, unknown>) => allOpenPullsThrough(process.execPath, [fakeGh(folder, name, answers)])(folder);

    const pulls = await read("paged", {
      "": page([node(800, "codex/increment-x-a1b2c3", "mallory/app"), node(801, "codex/increment-y-b2c3d4", null), node(716, "claude/increment-z-d4e5f6", "acme/app")], "c1"),
      c1: page([node(717, "codex/increment-x-a1b2c3", "acme/app")]),
    });
    assert.deepEqual(pulls && [...pulls].map(([branch, pull]) => [branch, pull.number]), [["claude/increment-z-d4e5f6", 716], ["codex/increment-x-a1b2c3", 717]],
      "the fork's pull requests are left out before the branch is taken, and the second page is read");

    assert.equal(await read("unsaid", { "": page([node(716, "claude/increment-z-d4e5f6", "acme/app", null)]) }), undefined, "no isCrossRepository: incomplete, never this repository's");
    assert.equal(await read("headless", { "": page([node(716, "claude/increment-z-d4e5f6", null, false)]) }), undefined, "no head repository: incomplete");
    const queued = (name: string, nodes: unknown[]) => queuedPullsThrough(process.execPath, [fakeGh(folder, name, { "": page(nodes.map((one) => ({ ...(one as object), isInMergeQueue: true }))) })])(folder, "codex/increment-x-a1b2c3");
    assert.deepEqual(await queued("queued", [node(800, "codex/increment-x-a1b2c3", "mallory/app"), node(717, "codex/increment-x-a1b2c3", "acme/app")]), [717], "a fork's queued pull request does not hold the branch");
    assert.deepEqual(await queued("queued-unsaid", [node(717, "codex/increment-x-a1b2c3", "acme/app", null)]), []);
    assert.equal(await read("unfinished", { "": { data: { repository: { nameWithOwner: "acme/app", pullRequests: { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] } } } } }), undefined, "a next page it cannot ask for");
  });
});

test("5.10 a fork's merged pull request from a claim's branch ends nothing: merged reads keep only this repository's, and one GitHub does not say the head of means no merge seen", async () => {
  await withTempDir(async (folder) => {
    const mergedAt = "2026-10-01T00:00:00Z";
    const ours = { number: 10, mergedAt, headRefName: "feature/signup", isCrossRepository: false };
    const fork = { number: 9, mergedAt, headRefName: "feature/signup", isCrossRepository: true };
    const unsaid = { number: 11, mergedAt, headRefName: "feature/signup" };

    assert.deepEqual(await mergedPullsThrough(process.execPath, [fakeGh(folder, "one", { "": [fork, ours] })])(folder, "feature/signup"), [{ number: 10, mergedAt }]);
    assert.deepEqual(await mergedPullsThrough(process.execPath, [fakeGh(folder, "one-unsaid", { "": [ours, unsaid] })])(folder, "feature/signup"), []);
    assert.deepEqual([...await allMergedPullsThrough(process.execPath, [fakeGh(folder, "all", { "": [fork, ours] })])(folder)], [["feature/signup", [{ number: 10, mergedAt }]]]);
    assert.deepEqual([...await allMergedPullsThrough(process.execPath, [fakeGh(folder, "all-unsaid", { "": [ours, unsaid] })])(folder)], []);
  });
});

type Suite = { id: string; conclusion: string | null; workflowRun?: { event: string; runNumber: number; workflow: { id: string } } | null };

const cancelledCi: Suite = { id: "CS_kwDOQm7abM8AAAAhTUqLVQ", conclusion: "CANCELLED" };
const cancelledCodeql: Suite = { id: "CS_kwDOQm7abM8AAAAhTUqMpg", conclusion: "CANCELLED" };
const failedRun: Suite = { id: "CS_kwDOQm7abM8AAAAhTUqN9w", conclusion: "FAILURE" };
const newerRun: Suite = { id: "CS_kwDOQm7abM8AAAAhTUqPSA", conclusion: null };

const clock = (time: string) => `2026-12-31T${time}Z`;

const checkRun = (name: string, checkSuite: Suite, conclusion: string | null, started: string, completed: string | null) =>
  ({ __typename: "CheckRun", name, checkSuite, conclusion, startedAt: clock(started), completedAt: completed === null ? null : clock(completed) });

const commitStatus = (state: string) => ({ __typename: "StatusContext", context: "deploy/preview", state });

const cutOff = (suite: Suite = cancelledCi) => checkRun("test (linux)", suite, "CANCELLED", "14:36:02", "14:39:25");

const follower = (suite: Suite = cancelledCi, conclusion = "FAILURE") => checkRun("verify", suite, conclusion, "14:39:47", "14:39:52");

interface Head { readonly state: string; readonly checks: readonly unknown[] | null; readonly more?: boolean }

async function openPulls(folder: string, heads: Record<string, Head>) {
  const nodes = Object.entries(heads).map(([headRefName, { state, checks, more = false }], at) => ({
    number: at + 1, headRefName, isDraft: false, isInMergeQueue: false, isCrossRepository: false, headRepository: { nameWithOwner: "acme/app" }, mergeQueueEntry: null,
    commits: { nodes: [{ commit: { statusCheckRollup: { state, ...(checks === null ? {} : { contexts: { pageInfo: { hasNextPage: more }, nodes: checks } }) } } }] },
  }));
  const answer = { data: { repository: { nameWithOwner: "acme/app", pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } };
  const pulls = await allOpenPullsThrough(process.execPath, [fakeGh(folder, "open", { "": answer })])(folder);
  assert.ok(pulls !== undefined, "the look read GitHub's answer");
  return pulls;
}

const checksOf = async (folder: string, heads: Record<string, Head>) =>
  Object.fromEntries([...await openPulls(folder, heads)].map(([branch, pull]) => [branch, pull.checks]));

test("5.142 · a run cancelled for a newer one, whose verify and CodeQL verdict jobs then failed, reads pending, not failing (PR 2377)", async () => {
  await withTempDir(async (folder) => {
    const pulls = await openPulls(folder, {
      "claude/superseded": { state: "FAILURE", checks: [
        checkRun("verify", cancelledCi, "FAILURE", "14:39:47", "14:39:55"),
        checkRun("CodeQL verdict", cancelledCodeql, "FAILURE", "14:39:49", "14:39:53"),
        checkRun("test (linux)", cancelledCi, "CANCELLED", "14:36:02", "14:39:25"),
        checkRun("test (windows)", cancelledCi, "CANCELLED", "14:36:04", "14:39:41"),
        checkRun("analyze (javascript)", cancelledCodeql, "CANCELLED", "14:36:10", "14:39:31"),
        checkRun("test (linux)", newerRun, null, "14:40:05", null),
      ] },
    });
    assert.deepEqual(Object.fromEntries(pulls), { "claude/superseded": { number: 1, draft: false, checks: "pending", queued: false, checksSince: clock("14:36:02") } });
  });
});

test("5.142 · a failing rollup reads pending when a check run was cancelled or stale and no job or status failed, and when a failed job of a cancelled run started after any one of that run's cancelled jobs had completed", async () => {
  await withTempDir(async (folder) => {
    const passed = [checkRun("lint", failedRun, "SUCCESS", "14:36:00", "14:37:00"), checkRun("docs", failedRun, "SKIPPED", "14:36:00", "14:36:00"), checkRun("size", failedRun, "NEUTRAL", "14:36:00", "14:36:30"), commitStatus("SUCCESS")];
    assert.deepEqual(await checksOf(folder, {
      "claude/cancelled-only": { state: "FAILURE", checks: [...passed, cutOff()] },
      "claude/stale-only": { state: "FAILURE", checks: [...passed, checkRun("test (linux)", newerRun, "STALE", "14:36:02", "14:39:25")] },
      "claude/between-cancellations": { state: "FAILURE", checks: [
        checkRun("test (linux)", cancelledCi, "CANCELLED", "14:36:02", "14:39:25"),
        checkRun("verify", cancelledCi, "FAILURE", "14:39:30", "14:39:35"),
        checkRun("test (windows)", cancelledCi, "CANCELLED", "14:36:04", "14:39:41"),
      ] },
    }), { "claude/cancelled-only": "pending", "claude/stale-only": "pending", "claude/between-cancellations": "pending" });
  });
});

test("5.142 · it still reads failing beside a cancelled run when a job failed before the cancellation, a job of an uncancelled run failed, a job timed out or could not run, a commit status failed, or GitHub lists more checks than it gave", async () => {
  await withTempDir(async (folder) => {
    const beside = (...failed: unknown[]): Head => ({ state: "FAILURE", checks: [follower(), cutOff(), ...failed] });
    const read = await checksOf(folder, {
      "failed-before-the-cancellation": beside(checkRun("test (mac)", cancelledCi, "FAILURE", "14:36:02", "14:38:10")),
      "failed-before-its-own-run-was-cancelled": beside(
        checkRun("analyze (javascript)", cancelledCodeql, "FAILURE", "14:39:47", "14:39:58"),
        checkRun("analyze (python)", cancelledCodeql, "CANCELLED", "14:39:40", "14:40:10"),
      ),
      "failed-in-an-uncancelled-run": beside(checkRun("list", failedRun, "FAILURE", "14:39:47", "14:39:58")),
      "failed-run-with-a-cancelled-job": beside(cutOff(failedRun), checkRun("list", failedRun, "FAILURE", "14:39:47", "14:39:58")),
      "failed-in-a-run-still-going": beside(checkRun("list", newerRun, "FAILURE", "14:40:05", "14:40:20")),
      "timed-out": beside(follower(cancelledCi, "TIMED_OUT")),
      "action-required": beside(follower(cancelledCi, "ACTION_REQUIRED")),
      "startup-failure": beside(follower(cancelledCi, "STARTUP_FAILURE")),
      "status-failure": beside(commitStatus("FAILURE")),
      "status-error": beside(commitStatus("ERROR")),
      "more-checks-than-listed": { ...beside(), more: true },
    });
    assert.deepEqual(read, Object.fromEntries(Object.keys(read).map((branch) => [branch, "failing"])));
    assert.equal(Object.keys(read).length, 11);
  });
});

test("5.142 · with nothing cancelled or stale, or no checks listed, the rollup reads as GitHub's summary says, and a passing or pending one stays so beside a cancelled job", async () => {
  await withTempDir(async (folder) => {
    assert.deepEqual(await checksOf(folder, {
      "nothing-cancelled-a-job-failed": { state: "FAILURE", checks: [checkRun("verify", failedRun, "FAILURE", "14:39:47", "14:39:52")] },
      "nothing-cancelled-none-seen-failed": { state: "FAILURE", checks: [checkRun("lint", failedRun, "SUCCESS", "14:36:00", "14:37:00")] },
      "empty-failure": { state: "FAILURE", checks: [] },
      "unlisted-failure": { state: "FAILURE", checks: null },
      "empty-error": { state: "ERROR", checks: [] },
      "empty-pending": { state: "PENDING", checks: [] },
      "empty-success": { state: "SUCCESS", checks: [] },
      "passing-with-a-cancelled-job": { state: "SUCCESS", checks: [cutOff()] },
      "pending-with-a-cancelled-job": { state: "PENDING", checks: [cutOff()] },
    }), {
      "nothing-cancelled-a-job-failed": "failing",
      "nothing-cancelled-none-seen-failed": "failing",
      "empty-failure": "failing",
      "unlisted-failure": "failing",
      "empty-error": "failing",
      "empty-pending": "pending",
      "empty-success": "passing",
      "passing-with-a-cancelled-job": "passing",
      "pending-with-a-cancelled-job": "pending",
    });
  });
});

const capabilityList = "W_kwDOQm7abM4JQm1a";
const ci = "W_kwDOQm7abM4JQm2b";
const rehearsal = "W_kwDOQm7abM4JQm3c";

const runOf = (workflow: string, runNumber: number, conclusion: string | null, event = "pull_request"): Suite =>
  ({ id: `CS_${workflow}_${event}_${runNumber}`, conclusion, workflowRun: { event, runNumber, workflow: { id: workflow } } });

const olderList = runOf(capabilityList, 5535, "FAILURE");
const newerList = runOf(capabilityList, 5536, "SUCCESS");

const listFailed = (suite: Suite = olderList) => checkRun("Capability list", suite, "FAILURE", "14:38:05", "14:38:30");
const listPassed = (suite: Suite = newerList) => checkRun("Capability list", suite, "SUCCESS", "14:40:20", "14:40:46");
const listReplaced = () => [listFailed(), listPassed()];

const failingRollup = (...checks: unknown[]): Head => ({ state: "FAILURE", checks });

const all = (branches: object, checks: string) => Object.fromEntries(Object.keys(branches).map((branch) => [branch, checks]));

test("5.143 · a failed run that a newer run of its workflow replaced is left out: the PR 2377 shape reads pending while the newer CI runs, and passing once everything has finished green", async () => {
  await withTempDir(async (folder) => {
    const olderCi = runOf(ci, 7605, "CANCELLED");
    const newerCi = runOf(ci, 7606, null);
    const greenCi = runOf(ci, 7606, "SUCCESS");
    const before = [
      ...listReplaced(),
      checkRun("test (linux)", olderCi, "CANCELLED", "14:36:02", "14:39:25"),
      checkRun("verify", olderCi, "FAILURE", "14:39:47", "14:39:52"),
    ];
    assert.deepEqual(await checksOf(folder, {
      "newer-ci-going": failingRollup(...before, checkRun("test (linux)", newerCi, null, "14:40:05", null)),
      "all-green": failingRollup(...before,
        checkRun("test (linux)", greenCi, "SUCCESS", "14:40:05", "14:44:10"),
        checkRun("verify", greenCi, "SUCCESS", "14:44:20", "14:44:31")),
    }), { "newer-ci-going": "pending", "all-green": "passing" });
  });
});

test("5.143 · with the replaced run left out, the rest reads pending when a check or commit status has not finished or a check was cancelled or stale, and passing when it was all skipped, neutral or green", async () => {
  await withTempDir(async (folder) => {
    const newer = (conclusion: string | null) => checkRun("Capability list", runOf(capabilityList, 5536, conclusion), conclusion, "14:40:20", conclusion === null ? null : "14:40:46");
    assert.deepEqual(await checksOf(folder, {
      "newer-still-going": failingRollup(listFailed(), newer(null)),
      "newer-cancelled": failingRollup(listFailed(), newer("CANCELLED")),
      "newer-stale": failingRollup(listFailed(), newer("STALE")),
      "unfinished-in-another-workflow": failingRollup(...listReplaced(), checkRun("test (linux)", runOf(ci, 7606, null), null, "14:40:05", null)),
      "cancelled-run-nothing-replaced": failingRollup(...listReplaced(), cutOff(), follower()),
      "status-pending": failingRollup(...listReplaced(), commitStatus("PENDING")),
      "status-expected": failingRollup(...listReplaced(), commitStatus("EXPECTED")),
      "rest-green": failingRollup(...listReplaced(),
        checkRun("docs", runOf(ci, 7606, "SUCCESS"), "SKIPPED", "14:40:05", "14:40:05"),
        checkRun("size", runOf(ci, 7606, "SUCCESS"), "NEUTRAL", "14:40:05", "14:40:30"),
        commitStatus("SUCCESS")),
    }), {
      "newer-still-going": "pending",
      "newer-cancelled": "pending",
      "newer-stale": "pending",
      "unfinished-in-another-workflow": "pending",
      "cancelled-run-nothing-replaced": "pending",
      "status-pending": "pending",
      "status-expected": "pending",
      "rest-green": "passing",
    });
  });
});

test("5.143 · the higher run number replaces, however the checks are listed or timed, and one check of the newer run that was not skipped is enough", async () => {
  await withTempDir(async (folder) => {
    const skipped = (suite: Suite) => checkRun("rehearse", suite, "SKIPPED", "14:41:00", "14:41:00");
    const read = await checksOf(folder, {
      "newer-listed-first": failingRollup(listPassed(), listFailed()),
      "older-started-later": failingRollup(checkRun("Capability list", olderList, "FAILURE", "14:52:00", "14:52:30"), listPassed()),
      "run-number-gains-a-digit": failingRollup(listFailed(runOf(capabilityList, 999, "FAILURE")), listPassed(runOf(capabilityList, 1000, "SUCCESS"))),
      "two-older-runs": failingRollup(listFailed(runOf(capabilityList, 5533, "FAILURE")), listPassed(), listFailed()),
      "newer-run-partly-skipped": failingRollup(listFailed(), skipped(newerList), listPassed()),
      "skipped-run-after-the-one-that-replaced": failingRollup(...listReplaced(), skipped(runOf(capabilityList, 5537, "SKIPPED"))),
    });
    assert.deepEqual(read, all(read, "passing"));
    assert.equal(Object.keys(read).length, 6);
  });
});

test("5.143 · it still reads failing when the newer run itself failed, and when the only newer run is of another workflow, another event or another pull request's head", async () => {
  await withTempDir(async (folder) => {
    const newerBroke = (conclusion: string) => failingRollup(listFailed(), checkRun("Capability list", runOf(capabilityList, 5536, conclusion), conclusion, "14:40:20", "14:40:46"));
    const ciPassed = checkRun("verify", runOf(ci, 7606, "SUCCESS"), "SUCCESS", "14:44:20", "14:44:31");
    const read = await checksOf(folder, {
      "newer-failed": newerBroke("FAILURE"),
      "newer-timed-out": newerBroke("TIMED_OUT"),
      "newer-action-required": newerBroke("ACTION_REQUIRED"),
      "newer-startup-failure": newerBroke("STARTUP_FAILURE"),
      "newer-failed-listed-first-and-started-earlier": failingRollup(
        checkRun("Capability list", runOf(capabilityList, 5536, "FAILURE"), "FAILURE", "14:38:05", "14:38:30"),
        checkRun("Capability list", runOf(capabilityList, 5535, "SUCCESS"), "SUCCESS", "14:40:20", "14:40:46")),
      "another-workflow": failingRollup(listFailed(), ciPassed),
      "another-workflow-beside-a-replaced-run": failingRollup(...listReplaced(), listFailed(runOf(rehearsal, 6, "FAILURE")), ciPassed),
      "another-event": failingRollup(listFailed(), listPassed(runOf(capabilityList, 5536, "SUCCESS", "push"))),
    });
    assert.deepEqual(read, all(read, "failing"));
    assert.equal(Object.keys(read).length, 8);

    assert.deepEqual(await checksOf(folder, {
      "newer-run-on-this-head": { state: "SUCCESS", checks: [listPassed()] },
      "older-run-on-another-head": failingRollup(listFailed()),
    }), { "newer-run-on-this-head": "passing", "older-run-on-another-head": "failing" });
  });
});

test("5.143 · beside a replaced run, it still reads failing for a failed commit status, a failed check of no workflow run, a failure in a run nothing replaced, and a list GitHub says is longer than it gave", async () => {
  await withTempDir(async (folder) => {
    const appFailed = checkRun("pages deploy", { id: "CS_kwDOQm7abM8AAAAhTUqSsA", conclusion: "FAILURE", workflowRun: null }, "FAILURE", "14:38:05", "14:38:30");
    const appPassed = checkRun("pages deploy", { id: "CS_kwDOQm7abM8AAAAhTUqTtB", conclusion: "SUCCESS", workflowRun: null }, "SUCCESS", "14:40:20", "14:40:46");
    const read = await checksOf(folder, {
      "status-failure": failingRollup(...listReplaced(), commitStatus("FAILURE")),
      "status-error": failingRollup(...listReplaced(), commitStatus("ERROR")),
      "check-of-no-workflow-run": failingRollup(...listReplaced(), appFailed),
      "checks-of-no-workflow-run-never-replace": failingRollup(...listReplaced(), appFailed, appPassed),
      "failed-before-an-unreplaced-cancellation": failingRollup(...listReplaced(), checkRun("test (mac)", cancelledCi, "FAILURE", "14:36:02", "14:38:10"), cutOff()),
      "more-checks-than-listed": { ...failingRollup(...listReplaced()), more: true },
    });
    assert.deepEqual(read, all(read, "failing"));
    assert.equal(Object.keys(read).length, 6);
  });
});

test("5.143 · a newer run whose checks were all skipped replaces nothing, so the older failed run still reads failing", async () => {
  await withTempDir(async (folder) => {
    const labelled = (runNumber: number, conclusion: string, job = "rehearse") => checkRun(job, runOf(rehearsal, runNumber, conclusion), conclusion, "14:41:00", "14:41:00");
    const read = await checksOf(folder, {
      "newer-run-all-skipped": failingRollup(labelled(5, "FAILURE"), labelled(6, "SKIPPED"), labelled(6, "SKIPPED", "report")),
      "skipped-run-listed-first": failingRollup(labelled(6, "SKIPPED"), labelled(5, "FAILURE")),
      "two-newer-skipped-runs": failingRollup(labelled(5, "FAILURE"), labelled(6, "SKIPPED"), labelled(7, "SKIPPED")),
      "beside-a-replaced-run": failingRollup(...listReplaced(), labelled(5, "FAILURE"), labelled(6, "SKIPPED")),
    });
    assert.deepEqual(read, all(read, "failing"));
    assert.equal(Object.keys(read).length, 4);
  });
});

test("5.143 · where no run was replaced, or GitHub does not sum the checks up as failing, checks of workflow runs read as 5.142 and GitHub's summary say", async () => {
  await withTempDir(async (folder) => {
    const run = runOf(ci, 7606, "FAILURE");
    const green = checkRun("lint", run, "SUCCESS", "14:36:00", "14:37:00");
    assert.deepEqual(await checksOf(folder, {
      "one-run-with-a-failed-job": failingRollup(checkRun("verify", run, "FAILURE", "14:39:47", "14:39:52"), green),
      "none-seen-failed": failingRollup(green, listPassed()),
      "none-seen-failed-one-still-going": failingRollup(green, checkRun("test (linux)", runOf(capabilityList, 5536, null), null, "14:40:05", null)),
      "cancelled-with-no-newer-run": failingRollup(checkRun("test (linux)", runOf(ci, 7605, "CANCELLED"), "CANCELLED", "14:36:02", "14:39:25")),
      "expected-beside-a-replaced-run": { state: "EXPECTED", checks: listReplaced() },
      "pending-beside-a-replaced-run": { state: "PENDING", checks: listReplaced() },
    }), {
      "one-run-with-a-failed-job": "failing",
      "none-seen-failed": "failing",
      "none-seen-failed-one-still-going": "failing",
      "cancelled-with-no-newer-run": "pending",
      "expected-beside-a-replaced-run": "pending",
      "pending-beside-a-replaced-run": "pending",
    });
  });
});

test("5.32 a project text that is not a plain name never writes a temp-file stamp or cache outside the temp directory, and an approved name's stamp still holds off the next ask", async () => {
  await withTempDir((folder) => {
    const inner = path.join(folder, "a", "b");
    mkdirSync(inner, { recursive: true });
    const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
    process.env.TMPDIR = process.env.TEMP = process.env.TMP = inner;
    try {
      for (const project of ["../../escape", "..\\..\\escape", "x/../../../escape"]) {
        assert.equal(path.dirname(projectTempFile("storytree-branches-", project, ".json")), inner, `${project} names a file in the temp directory`);
        assert.equal(due(project, 60_000), true);
        assert.equal(due(project, 60_000), false, `${project}'s stamp is kept, encoded`);
      }
      assert.equal(due("my-site", 60_000), true);
      assert.equal(due("my-site", 60_000), false, "an approved name's stamp still holds off the next ask");
      assert.ok(readdirSync(inner).includes("storytree-merges-my-site.stamp"), "an approved name is used as it is");
      assert.deepEqual(readdirSync(folder), ["a"], "nothing is written above the temp directory");
      assert.deepEqual(readdirSync(path.join(folder, "a")), ["b"]);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
