import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";
import { forgetProjectActivity, openActivityLog } from "@storytree/session-management";
import type { SessionVerbContext } from "@storytree/session-management/verbs";
import { workRecords } from "@storytree/work-records";

import "../testing/no-host-factory.js";
import { testServerUrl, withConnections, withLibrary } from "../testing/pg.js";
import { QUALITY_FAMILIES } from "../verbs.js";
import { branchCheckout, clean, codeCheck, COVERING, cutNextLane, DIFF, LANE_FILE, plan, planReturn, savedBrief, sliceReturn, unverifying } from "../testing/review-fixtures.js";
import { drillChange, LEDGER_DATABASE, openLedger, openReviews, qualityTools, worktreeChange, type Brief } from "../index.js";
import * as qa from "../index.js";
import { ledgerDatabase } from "./ledger.js";
import { projectRecords } from "./project-records.js";

const projectName = () => `t-${randomBytes(4).toString("hex")}`;

test("16.1 · recording a review writes each check's run in each package and each hit with its file and line, and a second connection reads them back", async () => {
  await withConnections(async (first, second) => {
    const project = projectName();
    const recorded = await (await openLedger(first)).record({
      project,
      review: "review-1",
      packages: ["forest-world", "library"],
      ran: [
        { check: "check_a", hits: [{ package: "forest-world", file: "src/a.test.ts", line: 12 }, { package: "library", file: "src/b.test.ts", line: 3 }] },
        { check: "check_b", hits: [] },
      ],
    });
    assert.deepEqual(recorded.hits.map(({ check, package: pkg, file, line }) => ({ check, package: pkg, file, line })), [
      { check: "check_a", package: "forest-world", file: "src/a.test.ts", line: 12 },
      { check: "check_a", package: "library", file: "src/b.test.ts", line: 3 },
    ]);

    const rows = await (await openLedger(second)).rows(project);
    assert.deepEqual(rows.runs.map(({ review, check, package: pkg }) => ({ review, check, package: pkg })), [
      { review: "review-1", check: "check_a", package: "forest-world" },
      { review: "review-1", check: "check_a", package: "library" },
      { review: "review-1", check: "check_b", package: "forest-world" },
      { review: "review-1", check: "check_b", package: "library" },
    ]);
    assert.deepEqual(rows.hits.map(({ id, review, check, package: pkg, file, line, answer }) => ({ id, review, check, package: pkg, file, line, answer })),
      recorded.hits.map(({ id, check, package: pkg, file, line }) => ({ id, review: "review-1", check, package: pkg, file, line, answer: "unanswered" })));
    for (const row of [...rows.runs, ...rows.hits]) {
      assert.equal(row.project, project);
      assert.ok(Number.isFinite(Date.parse(row.at)), `each row is stamped with when it was recorded: ${row.at}`);
    }
  });
});

test("16.1 · a review written while another connection opens the ledger for the first time is recorded, and the opening succeeds: no deadlock", async () => {
  await withConnections(async (first, second) => {
    const project = projectName();
    await openLedger(first);
    const writer = await (await first.ownDatabase(LEDGER_DATABASE)).connect();
    let committed = false;
    try {
      await writer.query("BEGIN");
      const held = (await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      await writer.query("INSERT INTO quality_runs (project, review, check_id, package) VALUES ($1, 'review-1', 'check_a', 'library')", [project]);
      let settled = false;
      const opening = openLedger(second).finally(() => { settled = true; });
      opening.catch(() => undefined);
      const watcher = await first.ownDatabase(LEDGER_DATABASE);
      await waitUntil(async () => settled || (await watcher.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [held])).rowCount !== 0, 10_000, "the opening to wait on the review's lock or finish");
      await writer.query("INSERT INTO quality_hits (project, review, check_id, package, file, line) VALUES ($1, 'review-1', 'check_a', 'library', 'src/a.ts', 1)", [project]);
      await writer.query("COMMIT");
      committed = true;
      const rows = await (await opening).rows(project);
      assert.deepEqual([rows.runs.length, rows.hits.length], [1, 1]);
    } finally {
      if (!committed) await writer.query("ROLLBACK").catch(() => undefined);
      writer.release();
    }
  });
});

test("16.1 · a hit in a package the review does not name is refused and nothing of the review is written", async () => {
  await withConnections(async (first) => {
    const project = projectName();
    const ledger = await openLedger(first);
    await assert.rejects(ledger.record({ project, review: "r", packages: ["library"], ran: [{ check: "check_a", hits: [{ package: "app", file: "x.ts", line: 1 }] }] }), /app/);
    assert.deepEqual(await ledger.rows(project), { runs: [], hits: [] });
  });
});

test("16.2 · an answer is recorded on a hit as fixed or as rejected with its reason; no reason, or a hit the ledger does not hold, is refused and nothing is written", async () => {
  await withConnections(async (first) => {
    const project = projectName();
    const other = projectName();
    const ledger = await openLedger(first);
    const { hits: [fixed, rejected, open] } = await ledger.record({ project, review: "r", packages: ["library"], ran: [{ check: "check_a", hits: [
      { package: "library", file: "a.ts", line: 1 },
      { package: "library", file: "b.ts", line: 2 },
      { package: "library", file: "c.ts", line: 3 },
    ] }] });
    await ledger.answer(project, fixed!.id, { answer: "fixed" });
    await ledger.answer(project, rejected!.id, { answer: "rejected", reason: "the expected value is a worked number" });
    await assert.rejects(ledger.answer(project, open!.id, { answer: "rejected", reason: "  " }), /reason/);
    await assert.rejects(ledger.answer(project, 0, { answer: "fixed" }), /no hit 0/);
    await assert.rejects(ledger.answer(other, open!.id, { answer: "fixed" }), new RegExp(`no hit ${open!.id}`));

    const answers = (await ledger.rows(project)).hits.map(({ answer, reason }) => ({ answer, reason }));
    assert.deepEqual(answers, [
      { answer: "fixed", reason: undefined },
      { answer: "rejected", reason: "the expected value is a worked number" },
      { answer: "unanswered", reason: undefined },
    ]);
  });
});

test("16.3 · the reading counts, per check and package, the reviews that ran it and its hits by answer; a check that never hit reads ran, and another project's rows are not counted", async () => {
  await withConnections(async (first) => {
    const project = projectName();
    const other = projectName();
    const ledger = await openLedger(first);
    const one = await ledger.record({ project, review: "r1", packages: ["library", "app"], ran: [
      { check: "check_a", hits: [{ package: "library", file: "a.ts", line: 1 }, { package: "library", file: "b.ts", line: 2 }] },
      { check: "check_b", hits: [] },
    ] });
    const two = await ledger.record({ project, review: "r2", packages: ["library"], ran: [{ check: "check_a", hits: [{ package: "library", file: "c.ts", line: 3 }] }] });
    await ledger.record({ project: other, review: "r1", packages: ["library"], ran: [{ check: "check_a", hits: [{ package: "library", file: "z.ts", line: 9 }] }] });
    await ledger.answer(project, one.hits[0]!.id, { answer: "fixed" });
    await ledger.answer(project, two.hits[0]!.id, { answer: "rejected", reason: "not computed by the code" });

    assert.deepEqual(await ledger.reading(project), [
      { check: "check_a", package: "app", reviews: 1, hits: 0, fixed: 0, rejected: 0, unanswered: 0, graduated: 0 },
      { check: "check_a", package: "library", reviews: 2, hits: 3, fixed: 1, rejected: 1, unanswered: 1, graduated: 0 },
      { check: "check_b", package: "app", reviews: 1, hits: 0, fixed: 0, rejected: 0, unanswered: 0, graduated: 0 },
      { check: "check_b", package: "library", reviews: 1, hits: 0, fixed: 0, rejected: 0, unanswered: 0, graduated: 0 },
    ]);
  });
});

test("16.5 · the project records this package contributes forget a project's runs and hits as it is deleted, and leave another project's", async () => {
  await withConnections(async (first) => {
    const [project, other] = [projectName(), projectName()];
    const ledger = await openLedger(first);
    for (const name of [project, other]) await ledger.record({ project: name, review: "r1", packages: ["library"], ran: [{ check: "check_a", hits: [{ package: "library", file: "a.ts", line: 1 }] }] });

    for (const records of projectRecords) await records.forget(first, project);

    assert.deepEqual(await ledger.rows(project), { runs: [], hits: [] });
    const kept = await ledger.rows(other);
    assert.deepEqual([kept.runs.length, kept.hits.length], [1, 1], "another project's rows stay");
  });
});

test("16.8 · the project records say each increment's review rounds: the briefs whose return was taken, an increment with none counting 0, and another project's not counted", async () => {
  await withConnections(async (first) => {
    const [project, other] = [projectName(), projectName()];
    await openLedger(first);
    const pool = await ledgerDatabase(first);
    const brief = (project: string, change: string, iteration: number, taken: boolean) => pool.query(
      "INSERT INTO quality_briefs (project, change, iteration, brief, taken_at) VALUES ($1, $2, $3, '{}'::jsonb, $4)",
      [project, change, iteration, taken ? new Date() : null],
    );
    await brief(project, "increment_aaaaaaaaaaaa", 1, true);
    await brief(project, "increment_aaaaaaaaaaaa", 2, true);
    await brief(project, "increment_aaaaaaaaaaaa", 3, false);
    await brief(other, "increment_bbbbbbbbbbbb", 1, true);

    const [records] = projectRecords;
    const rounds = await records!.reviewRounds!(first, project, ["increment_aaaaaaaaaaaa", "increment_bbbbbbbbbbbb"]);
    assert.deepEqual([...rounds].sort(), [["increment_aaaaaaaaaaaa", 2], ["increment_bbbbbbbbbbbb", 0]], "a brief not yet taken is no round, and another project's are not this one's");
  });
});

test("16.15 · the project records say each increment's review rounds per slice: the briefs whose return was taken under its code and its test change, an untaken brief and one under the increment alone counting in neither, an increment with none counting 0 in both, and another project's not counted", async () => {
  await withConnections(async (first) => {
    const [project, other] = [projectName(), projectName()];
    await openLedger(first);
    const pool = await ledgerDatabase(first);
    const brief = (project: string, change: string, iteration: number, taken: boolean) => pool.query(
      "INSERT INTO quality_briefs (project, change, iteration, brief, taken_at) VALUES ($1, $2, $3, '{}'::jsonb, $4)",
      [project, change, iteration, taken ? new Date() : null],
    );
    await brief(project, "increment_aaaaaaaaaaaa/code", 1, true);
    await brief(project, "increment_aaaaaaaaaaaa/code", 2, true);
    await brief(project, "increment_aaaaaaaaaaaa/code", 3, false);
    await brief(project, "increment_aaaaaaaaaaaa/test", 1, true);
    await brief(project, "increment_aaaaaaaaaaaa", 1, true);
    await brief(project, "increment_cccccccccccc/test", 1, true);
    await brief(project, "increment_cccccccccccc/test", 2, true);
    await brief(project, "increment_cccccccccccc/test", 3, true);
    await brief(project, "increment_dddddddddddd", 1, true);
    await brief(other, "increment_bbbbbbbbbbbb/code", 1, true);
    await brief(other, "increment_bbbbbbbbbbbb/test", 1, true);

    const [records] = projectRecords;
    const slices = await records!.reviewSlices!(first, project, ["increment_aaaaaaaaaaaa", "increment_bbbbbbbbbbbb", "increment_cccccccccccc", "increment_dddddddddddd", "increment_eeeeeeeeeeee"]);
    assert.deepEqual([...slices].sort(), [
      ["increment_aaaaaaaaaaaa", { code: 2, test: 1, plan: 0 }],
      ["increment_bbbbbbbbbbbb", { code: 0, test: 0, plan: 0 }],
      ["increment_cccccccccccc", { code: 0, test: 3, plan: 0 }],
      ["increment_dddddddddddd", { code: 0, test: 0, plan: 0 }],
      ["increment_eeeeeeeeeeee", { code: 0, test: 0, plan: 0 }],
    ], "an untaken brief is no round, a brief under the increment alone is in neither slice, and another project's are not this one's");
  });
});

test("16.15 · the per-slice rounds refuse an empty project name, saying a review's project is named", async () => {
  await withConnections(async (first) => {
    await openLedger(first);
    const [records] = projectRecords;
    await assert.rejects(records!.reviewSlices!(first, "  ", ["increment_aaaaaaaaaaaa"]), /project is named, not empty/);
  });
});

test("16.4 · the tool this package registers answers the folder's project's ledger reading as data and as the text the command line prints", async () => {
  await withConnections(async (storytree) => {
    const project = projectName();
    const ledger = await openLedger(storytree);
    const review = await ledger.record({ project, review: "r1", packages: ["library"], ran: [
      { check: "check_a", hits: [{ package: "library", file: "a.ts", line: 1 }, { package: "library", file: "b.ts", line: 2 }] },
      { check: "check_b", hits: [] },
    ] });
    await ledger.answer(project, review.hits[0]!.id, { answer: "fixed" });
    await ledger.record({ project: projectName(), review: "r1", packages: ["library"], ran: [{ check: "check_a", hits: [{ package: "library", file: "z.ts", line: 9 }] }] });

    const tools: Record<string, (args: object, call: { storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const answer = await tools.quality_ledger!({}, { storytree, project });

    assert.equal(answer.text, [
      "QA ledger: per check and package, reviews that ran it, and its hits (fixed, rejected, unanswered):",
      "  check_a  library  ran 1, 2 hits (1 fixed, 0 rejected, 1 unanswered)",
      "  check_b  library  ran 1, no hits",
    ].join("\n"));
    assert.deepEqual(answer.data, { ledger: [
      { check: "check_a", package: "library", reviews: 1, hits: 2, fixed: 1, rejected: 0, unanswered: 1, graduated: 0 },
      { check: "check_b", package: "library", reviews: 1, hits: 0, fixed: 0, rejected: 0, unanswered: 0, graduated: 0 },
    ] });
  });
});

test("16.4 · `quality ledger` on the command line gives the ledger reading the agent link's tool gives, its counts and each graduated part's trial", async () => {
  await withLibrary(async (library, storytree) => {
    const ledger = await openLedger(storytree);
    await ledger.record({ project: library.name, review: "r1", packages: ["library"], ran: [{ check: "check_a", hits: [{ package: "library", file: "a.ts", line: 1 }] }] });
    const story = await library.addStory({ title: "Reviewing" });
    const arc = await workRecords(library).createArc({ title: "Reviewing", intent: "Review", endState: "Reviewed", stories: [story.id] });
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const check = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] });
    await qa.graduate(library, check.id, { part: "the same call on both sides of an equality", enforcedBy: "self-equal-assertion", arc: arc.id });
    const tools: Record<string, (args: object, call: { library: typeof library; storytree: typeof storytree; project: string }) => Promise<{ text: string }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const verb = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "ledger")!;
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;

    const line = await verb.act({} as never, context, { door: "command", say: (step) => `storytree ${step.command}` });

    assert.deepEqual(line.text.split("\n").slice(0, 2), [
      "QA ledger: per check and package, reviews that ran it, and its hits (fixed, rejected, unanswered):",
      "  check_a  library  ran 1, 1 hit (0 fixed, 0 rejected, 1 unanswered)",
    ], line.text);
    assert.match(line.text, /the same call on both sides of an equality/);
    assert.equal(line.text, (await tools.quality_ledger!({}, { library, storytree, project: library.name })).text);
  });
});

async function recordReading(storytree: Parameters<typeof openLedger>[0], project: string, change: string, iteration: number, at: string, verdicts: readonly { guardrail: string; verdict: string; why?: string }[]): Promise<void> {
  const reading = { review: `${change}#${iteration}`, verdicts: verdicts.map((one) => ({ ...one, evidence: { pictures: [], trace: "" } })) };
  await (await storytree.ownDatabase(LEDGER_DATABASE)).query(
    "INSERT INTO quality_briefs (project, change, iteration, brief, reading, read_at) VALUES ($1, $2, $3, '{}', $4, $5)",
    [project, change, iteration, JSON.stringify(reading), at],
  );
}

test("16.7 · the ledger lists a project's hits and drive readings filtered by since, verdict and check, and both front doors list the same rows", async () => {
  await withLibrary(async (library, storytree) => {
    const project = library.name;
    const ledger = await openLedger(storytree);
    const old = await ledger.record({ project, review: "r1", packages: ["library"], ran: [{ check: "check_a", hits: [{ package: "library", file: "a.ts", line: 1 }] }] });
    const recent = await ledger.record({ project, review: "r2", change: "increment_b", packages: ["library"], ran: [
      { check: "check_a", hits: [{ package: "library", file: "b.ts", line: 2 }] },
      { check: "check_b", hits: [{ package: "library", file: "c.ts", line: 3 }] },
    ] });
    await ledger.record({ project: projectName(), review: "r1", packages: ["library"], ran: [{ check: "check_a", hits: [{ package: "library", file: "z.ts", line: 9 }] }] });
    await (await storytree.ownDatabase(LEDGER_DATABASE)).query("UPDATE quality_hits SET at = CASE WHEN id = $1 THEN '2026-10-20T00:00:00Z'::timestamptz ELSE '2026-11-03T00:00:00Z' END WHERE project = $2", [old.hits[0]!.id, project]);
    await ledger.answer(project, recent.hits[0]!.id, { answer: "rejected", reason: "the line is a fixture" });
    await recordReading(storytree, project, "increment_a", 1, "2026-10-21T00:00:00Z", [{ guardrail: "check_d", verdict: "failed", why: "the panel is blank" }]);
    await recordReading(storytree, project, "increment_b", 1, "2026-11-02T00:00:00Z", [
      { guardrail: "check_d", verdict: "failed", why: "the label overlaps" },
      { guardrail: "check_e", verdict: "passed" },
    ]);

    const all = await ledger.listed(project, {});
    assert.deepEqual(all.hits.map(({ file }) => file), ["a.ts", "b.ts", "c.ts"], "another project's hit is never listed");
    assert.deepEqual(all.drives.map(({ change, guardrail, verdict }) => [change, guardrail, verdict]), [["increment_a", "check_d", "failed"], ["increment_b", "check_d", "failed"], ["increment_b", "check_e", "passed"]]);

    const since = await ledger.listed(project, { since: "2026-11-01" });
    assert.deepEqual(since.hits.map(({ file, foundBy, change, line, answer, reason }) => ({ file, foundBy, change, line, answer, reason })), [
      { file: "b.ts", foundBy: "reviewer", change: "increment_b", line: 2, answer: "rejected", reason: "the line is a fixture" },
      { file: "c.ts", foundBy: "reviewer", change: "increment_b", line: 3, answer: "unanswered", reason: undefined },
    ]);
    assert.deepEqual(since.drives.map(({ guardrail, verdict, at, why }) => ({ guardrail, verdict, at, why })), [
      { guardrail: "check_d", verdict: "failed", at: "2026-11-02T00:00:00.000Z", why: "the label overlaps" },
      { guardrail: "check_e", verdict: "passed", at: "2026-11-02T00:00:00.000Z", why: undefined },
    ]);

    const failed = await ledger.listed(project, { verdict: "failed" });
    assert.deepEqual([failed.hits.length, failed.drives.map(({ change }) => change)], [0, ["increment_a", "increment_b"]], "a drive's verdict lists only drives");
    const rejected = await ledger.listed(project, { verdict: "rejected" });
    assert.deepEqual([rejected.hits.map(({ file }) => file), rejected.drives.length], [["b.ts"], 0], "a hit's answer lists only hits");
    const checked = await ledger.listed(project, { check: "check_a", since: "2026-11-01" });
    assert.deepEqual([checked.hits.map(({ file }) => file), checked.drives.length], [["b.ts"], 0]);
    await assert.rejects(ledger.listed(project, { since: "last week" }), /since/);
    await assert.rejects(ledger.listed(project, { verdict: "maybe" }), /verdict/);

    const tools: Record<string, (args: object, call: { storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const ledgerVerb = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "ledger")!;
    const context = { folder: process.cwd(), library, project, session: "person:test", server: storytree } as unknown as SessionVerbContext;
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const [a, b] = [old.hits[0]!.id, recent.hits[0]!.id];
    for (const [filter, text] of [
      [{ check: "check_a" }, [
        "QA ledger, check check_a:",
        "Hits: 2 (0 fixed, 1 rejected, 1 unanswered)",
        `  2026-10-20  #${a}  check_a  reviewer  no change  whole  a.ts:1  unanswered`,
        `  2026-11-03  #${b}  check_a  reviewer  increment_b  whole  b.ts:2  rejected: the line is a fixture`,
        "Drive readings: 0 (0 passed, 0 failed, 0 inconclusive)",
      ]],
      [{ since: "2026-11-01", verdict: "passed" }, [
        "QA ledger, since 2026-11-01, verdict passed:",
        "Hits: 0 (0 fixed, 0 rejected, 0 unanswered)",
        "Drive readings: 1 (1 passed, 0 failed, 0 inconclusive)",
        "  2026-11-02  check_e  passed  increment_b review 1",
      ]],
      [{ verdict: "failed" }, [
        "QA ledger, verdict failed:",
        "Hits: 0 (0 fixed, 0 rejected, 0 unanswered)",
        "Drive readings: 2 (0 passed, 2 failed, 0 inconclusive)",
        "  2026-10-21  check_d  failed  increment_a review 1: the panel is blank",
        "  2026-11-02  check_d  failed  increment_b review 1: the label overlaps",
      ]],
    ] as const) {
      const tool = await tools.quality_ledger!(filter, { storytree, project });
      assert.equal(tool.text, text.join("\n"));
      assert.deepEqual(tool.data, { listed: await ledger.listed(project, filter) });
      assert.equal((await ledgerVerb.act(filter, context, words)).text, tool.text);
    }
    await assert.rejects(ledgerVerb.act({ since: "last week" }, context, words), (error: unknown) => error instanceof VerbRefusal && error.misuse && /since is a date/.test(error.message));
  });
});

test("16.7 · a hit a brief set apart as another branch's is listed under the change it was made on, answered fixed or rejected", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const codeChange = qa.sliceChange(increment, "code");
    const dir = branchCheckout();
    try {
      const brief = await reviews.brief(library, codeChange, worktreeChange(dir));
      const { hits: [fixed, rejected] } = await reviews.take(library.name, codeChange, sliceReturn(brief, { [code]: [{ file: LANE_FILE, line: 1, found: "rebuilt on news" }, { file: LANE_FILE, line: 2, found: "rebuilt on a tick" }] }));
      await ledger.answer(library.name, fixed!.id, { answer: "fixed" });
      await ledger.answer(library.name, rejected!.id, { answer: "rejected", reason: "the surface asked for it" });
      cutNextLane(dir);
      assert.deepEqual((await reviews.brief(library, codeChange, worktreeChange(dir))).apart, [1]);

      const made = [[fixed!.id, codeChange, "fixed"], [rejected!.id, codeChange, "rejected"]];
      const shown = (hits: readonly { id: number; change?: string | undefined; answer: string }[]) => hits.map(({ id, change, answer }) => [id, change, answer]);
      assert.deepEqual(shown((await ledger.listed(library.name, {})).hits), made);
      assert.deepEqual(shown((await ledger.rows(library.name)).hits), made);
    } finally {
      await removeTemp(dir);
    }
  });
});

test("16.7 · a drive driven again on its review is listed with each reading under the date it was recorded, and a drive not driven again keeps its date", async () => {
  await withConnections(async (storytree) => {
    const project = projectName();
    const ledger = await openLedger(storytree);
    const [first, second, third, fourth] = ["2026-10-21T00:00:00.000Z", "2026-10-28T00:00:00.000Z", "2026-11-05T00:00:00.000Z", "2026-11-06T00:00:00.000Z"] as const;
    const entry = (guardrail: string, verdict: string, why?: string, at?: string) => ({ guardrail, verdict, ...(why === undefined ? {} : { why }), ...(at === undefined ? {} : { at }), evidence: { pictures: [], trace: "" } });
    const reading = {
      review: "increment_a#1",
      verdicts: [entry("check_d", "passed", undefined, third), entry("check_e", "failed", "the label overlaps"), entry("check_f", "passed", undefined, fourth)],
      earlier: [entry("check_d", "inconclusive", "the label is cut off"), { guardrail: "check_f", fault: "the build broke" }, entry("check_d", "inconclusive", "still cut off", second)],
    };
    await (await storytree.ownDatabase(LEDGER_DATABASE)).query(
      "INSERT INTO quality_briefs (project, change, iteration, brief, reading, read_at) VALUES ($1, 'increment_a', 1, '{}', $2, $3)",
      [project, JSON.stringify(reading), first],
    );

    const listed = async (filter: { since?: string; verdict?: string; check?: string }) => (await ledger.listed(project, filter)).drives;
    const rows = async (filter: { since?: string; verdict?: string; check?: string }) => [...await listed(filter)].sort((a, b) => a.at.localeCompare(b.at) || a.guardrail.localeCompare(b.guardrail));
    const row = (guardrail: string, verdict: string, at: string, why?: string) => ({ change: "increment_a", iteration: 1, guardrail, verdict, ...(why === undefined ? {} : { why }), at });
    const cut = row("check_d", "inconclusive", first, "the label is cut off");
    const untouched = row("check_e", "failed", first, "the label overlaps");
    const still = row("check_d", "inconclusive", second, "still cut off");
    const redriven = [row("check_d", "passed", third), row("check_f", "passed", fourth)];

    assert.deepEqual(await rows({}), [cut, untouched, still, ...redriven]);
    assert.deepEqual((await listed({})).map(({ at }) => at), [first, first, second, third, fourth], "the listing is oldest first");
    assert.deepEqual(await rows({ since: "2026-10-22" }), [still, ...redriven], "since reads each reading's own date");
    assert.deepEqual(await rows({ since: "2026-11-01" }), redriven);
    assert.deepEqual(await rows({ verdict: "inconclusive" }), [cut, still]);
    assert.deepEqual(await rows({ check: "check_e" }), [untouched]);
  });
});

test("16.10 · a review marked a drill at `quality brief` and `quality take`, on either front door, is kept under the drill of its increment, and each run and hit it records carries the drill mark", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const file = "packages/forest-world/src/camera.test.ts";
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const log = await openActivityLog(testServerUrl());
    try {
      const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree, log } as unknown as SessionVerbContext;
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const tools: Record<string, (args: object, call: { library: typeof library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
      qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
      const call = { library, storytree, project: library.name };

      const briefed = await verbs.get("brief")!.act({ increment, diff: DIFF, drill: true } as never, context, words);
      savedBrief(briefed.text);
      assert.match(briefed.text, new RegExp(`of change ${drillChange(increment)}`));
      assert.match(briefed.next![0]!.command!, new RegExp(`^quality take ${increment} --drill`));
      const first = await verbs.get("take")!.act({ increment, return: JSON.stringify(clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "a planted defect" }] })), drill: true } as never, context, words);
      assert.match(first.text, new RegExp(`${drillChange(increment)}#1`));
      const brief = (await tools.quality_brief!({ increment, diff: DIFF, drill: true }, call)).data!.brief as { change: string; iteration: number; drill?: boolean };
      assert.deepEqual([brief.change, brief.iteration, brief.drill], [`drill:${increment}`, 2, true], "a drill is kept under drill:<increment>, a name no increment has");
      await tools.quality_take!({ increment, return: clean(checks, contracts, { [checks[1]!]: [{ file, line: 3, found: "another plant" }] }, 2), drill: true }, call);

      const drills = await (await openLedger(storytree)).rows(library.name, { drill: true });
      assert.deepEqual(drills.hits.map(({ change, line, drill }) => ({ change, line, drill })), [
        { change: drillChange(increment), line: 2, drill: true },
        { change: drillChange(increment), line: 3, drill: true },
      ]);
      assert.ok(drills.runs.length > 0 && drills.runs.every((run) => run.drill === true), "every run the drill recorded carries the mark");
      const briefs = await (await storytree.ownDatabase(LEDGER_DATABASE)).query<{ drill: boolean }>("SELECT drill FROM quality_briefs WHERE project = $1", [library.name]);
      assert.deepEqual(briefs.rows.map(({ drill }) => drill), [true, true]);
    } finally {
      await log.close();
      await forgetProjectActivity(storytree, library.name);
    }
  });
});

const SCRATCH_CODE = "packages/library/src/notes.md";
const SCRATCH_TEST = "packages/forest-world/src/camera.test.ts";

function scratchCheckouts(): { root: string; checkout: (name: string, files: Record<string, string>) => string; commit: (dir: string, files: Record<string, string>) => void } {
  const root = mkdtempSync(join(tmpdir(), "qa-drill-scratch-"));
  const repo = join(root, "repo");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const write = (dir: string, files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
  };
  const commit = (dir: string, files: Record<string, string>) => {
    write(dir, files);
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "plant");
  };
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commit(repo, { [SCRATCH_CODE]: "base\n", [SCRATCH_TEST]: "base test\n" });
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  const checkout = (name: string, files: Record<string, string>) => {
    const dir = join(root, name);
    git(repo, "worktree", "add", "-q", "-b", `drill-${name}`, dir, "origin/main");
    commit(dir, files);
    return dir;
  };
  return { root, checkout, commit };
}

function drillDoors(library: Parameters<typeof plan>[0], storytree: Parameters<typeof openLedger>[0]) {
  const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
  const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;
  const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
  const tools: Record<string, (args: object, call: { library: typeof library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
  qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
  const call = { library, storytree, project: library.name };
  const act = async (name: string, inputs: Record<string, unknown>) => {
    const done = await verbs.get(name)!.act(inputs as never, context, words);
    return name === "brief" ? { ...done, text: savedBrief(done.text) } : done;
  };
  const testBrief = async (increment: string, checkout: string) => {
    const { text, next } = await act("brief", { increment, checkout, drill: true, slice: "test" });
    const head = /^Review (\d+) of the test slice of change (\S+) \(project/m.exec(text);
    assert.ok(head !== null, text.slice(0, 400));
    return { review: Number(head[1]), change: head[2]!, next };
  };
  return { act, tools, call, testBrief };
}

function testSliceReturn(review: number, checks: readonly string[], contracts: readonly string[], tripped: Record<string, { file: string; line: number; found: string }[]> = {}) {
  return {
    review,
    checks: [...checks, qa.OUT_OF_KIND, "unnamed-defect"].map((check) => ({ check, tripped: (tripped[check] ?? []).length > 0, hits: tripped[check] ?? [] })),
    contracts: contracts.map((contract) => ({ contract, touched: true, test: `${COVERING} › the contract's test` })),
  };
}

test("16.14 · two scratch checkouts' drill briefs of one increment's test slice, pending at once on either front door, are each review 1 of a drill of that increment of its own, and each take lands on its own brief", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const scratch = scratchCheckouts();
    try {
      const a = scratch.checkout("a", { [SCRATCH_CODE]: "base\nplant a\n" });
      const b = scratch.checkout("b", { [SCRATCH_CODE]: "base\nplant b\n" });
      const { act, tools, call, testBrief } = drillDoors(library, storytree);

      const briefA = await testBrief(increment, a);
      const briefB = (await tools.quality_brief!({ increment, worktree: b, drill: true, slice: "test" }, call)).data!.brief as Brief;
      const changeB = qa.unsliced(briefB.change);
      assert.deepEqual([briefA.review, briefB.iteration], [1, 1]);
      assert.notEqual(briefA.change, changeB, "each checkout's drill is kept under a change of its own");
      for (const change of [briefA.change, changeB]) {
        assert.equal(qa.isDrill(change), true, `${change} is a drill`);
        assert.equal(qa.incrementOf(change), increment, `${change} is a drill of ${increment}`);
      }
      assert.ok(briefA.next![0]!.command!.startsWith(`quality take ${increment} --drill`), briefA.next![0]!.command);
      assert.ok(briefA.next![0]!.command!.includes(`--checkout ${a}`), `the take the brief names reads its checkout's drill: ${briefA.next![0]!.command}`);

      const takenA = await act("take", { increment, checkout: a, drill: true, slice: "test", return: JSON.stringify(testSliceReturn(1, checks, contracts)) });
      assert.ok(takenA.text.startsWith(`Recorded review ${briefA.change}/test#1: no hits.`), takenA.text);
      const takenB = await tools.quality_take!({ increment, worktree: b, drill: true, slice: "test", return: sliceReturn(briefB) }, call);
      assert.ok(takenB.text.startsWith(`Recorded review ${changeB}/test#1: no hits.`), takenB.text);
    } finally {
      await removeTemp(scratch.root);
    }
  });
});

test("16.14 · a code-only plant on a second scratch checkout gets its drill's test-slice brief, though a checkout whose test code is the same had its review taken", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const scratch = scratchCheckouts();
    try {
      const a = scratch.checkout("a", { [SCRATCH_CODE]: "base\nplant a\n" });
      const b = scratch.checkout("b", { [SCRATCH_CODE]: "base\nplant b\n" });
      const { act, testBrief } = drillDoors(library, storytree);

      assert.equal((await testBrief(increment, a)).review, 1);
      await act("take", { increment, checkout: a, drill: true, slice: "test", return: JSON.stringify(testSliceReturn(1, checks, contracts)) });
      const other = await testBrief(increment, b);
      assert.equal(other.review, 1);
    } finally {
      await removeTemp(scratch.root);
    }
  });
});

test("16.14 · on one scratch checkout, a drill's test-slice brief whose change is as its last review taken read it is refused as having nothing new to review, and once a code file, not a test, changes it is briefed as the next review", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const scratch = scratchCheckouts();
    try {
      const a = scratch.checkout("a", { [SCRATCH_CODE]: "base\nplant a\n" });
      const { act, testBrief } = drillDoors(library, storytree);

      const first = await testBrief(increment, a);
      assert.equal(first.review, 1);
      await act("take", { increment, checkout: a, drill: true, slice: "test", return: JSON.stringify(testSliceReturn(1, checks, contracts)) });
      await assert.rejects(testBrief(increment, a), (error: Error) => error.message.includes("test slice") && error.message.includes("nothing new to review"));

      scratch.commit(a, { [SCRATCH_CODE]: "base\nplant a\nplant a moved\n" });
      const second = await testBrief(increment, a);
      assert.deepEqual([second.review, second.change], [2, first.change]);
    } finally {
      await removeTemp(scratch.root);
    }
  });
});

test("16.14 · a take and the standing on one scratch checkout's drill list none of another checkout's drill hits, and each checkout's standing lists its own, on either front door", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const scratch = scratchCheckouts();
    try {
      const a = scratch.checkout("a", { [SCRATCH_CODE]: "base\nplant a\n", [SCRATCH_TEST]: "base test\nplant a test\n" });
      const b = scratch.checkout("b", { [SCRATCH_CODE]: "base\nplant b\n", [SCRATCH_TEST]: "base test\nplant b test\n" });
      const { act, tools, call, testBrief } = drillDoors(library, storytree);

      const briefA = await testBrief(increment, a);
      const takenA = await act("take", { increment, checkout: a, drill: true, slice: "test", return: JSON.stringify(testSliceReturn(briefA.review, checks, contracts, { [checks[0]!]: [{ file: SCRATCH_TEST, line: 2, found: "a planted defect" }] })) });
      const planted = Number(/^ {2}hit (\d+) /m.exec(takenA.text)?.[1]);
      assert.ok(Number.isInteger(planted), takenA.text);
      const own = new RegExp(`hit ${planted}\\b`);

      const briefB = await testBrief(increment, b);
      const takenB = await act("take", { increment, checkout: b, drill: true, slice: "test", return: JSON.stringify(testSliceReturn(briefB.review, checks, contracts)) });
      assert.doesNotMatch(takenB.text, own, "checkout b's take lists no hit checkout a's review made");

      const standingB = (await act("standing", { increment, drill: true, checkout: b })).text;
      assert.doesNotMatch(standingB, own);
      const standingA = (await act("standing", { increment, drill: true, checkout: a })).text;
      assert.match(standingA, own);
      const toolB = await tools.quality_standing!({ increment, drill: true, worktree: b }, call);
      const toolA = await tools.quality_standing!({ increment, drill: true, worktree: a }, call);
      assert.deepEqual([toolB.text, toolA.text], [standingB, standingA]);
      assert.deepEqual([(toolB.data!["standing"] as { id: number }[]).map(({ id }) => id), (toolA.data!["standing"] as { id: number }[]).map(({ id }) => id)], [[], [planted]]);
    } finally {
      await removeTemp(scratch.root);
    }
  });
});

test("16.9 · `quality ledger`, `quality standing` and the ledger's rows leave a drill's runs and hits out, and a drill reading shows only them, on both front doors", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const file = "packages/forest-world/src/camera.test.ts";
    const drill = drillChange(increment);
    await reviews.brief(library, increment, DIFF);
    const real = await reviews.take(library.name, increment, clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "a real hit" }] }));
    await reviews.brief(library, drill, DIFF);
    const planted = await reviews.take(library.name, drill, clean(checks, contracts, { [checks[0]!]: [{ file, line: 7, found: "a planted defect" }, { file, line: 8, found: "another" }] }));
    await recordReading(storytree, library.name, increment, 9, "2026-11-02T00:00:00Z", [{ guardrail: "check_d", verdict: "failed" }]);
    await (await storytree.ownDatabase(LEDGER_DATABASE)).query(
      "INSERT INTO quality_briefs (project, change, iteration, brief, reading, read_at, drill) VALUES ($1, $2, 9, '{}', $3, '2026-11-02T00:00:00Z', true)",
      [library.name, drill, JSON.stringify({ review: `${drill}#9`, verdicts: [{ guardrail: "check_e", verdict: "failed", opened: [], evidence: { pictures: [], trace: "" } }] })],
    );

    const live = await ledger.rows(library.name);
    assert.deepEqual(live.hits.map(({ id }) => id), real.hits.map(({ id }) => id));
    assert.ok(live.runs.every((run) => run.review === `${increment}#1`), "no drill run is in the live rows");
    const reading = await ledger.reading(library.name);
    assert.equal(reading.find(({ check }) => check === checks[0])!.hits, 1);
    assert.ok(reading.every(({ reviews: ran }) => ran === 1), "a drill review counts as no review of any check");
    assert.deepEqual((await ledger.reading(library.name, { drill: true })).find(({ check }) => check === checks[0])!.hits, 2);
    const listed = await ledger.listed(library.name, {});
    assert.deepEqual([listed.hits.map(({ id }) => id), listed.drives.map(({ guardrail }) => guardrail)], [real.hits.map(({ id }) => id), ["check_d"]]);
    const drilled = await ledger.listed(library.name, { drill: true });
    assert.deepEqual([drilled.hits.map(({ id }) => id), drilled.drives.map(({ guardrail }) => guardrail)], [planted.hits.map(({ id }) => id), ["check_e"]]);

    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const tools: Record<string, (args: object, call: { library: typeof library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };
    for (const [inputs, hits] of [[{}, "1 hit"], [{ drill: true }, "2 hits"]] as const) {
      const text = (await verbs.get("ledger")!.act(inputs as never, context, words)).text;
      assert.match(text, new RegExp(`${checks[0]}  forest-world  ran 1, ${hits} `));
      assert.equal((await tools.quality_ledger!(inputs, call)).text, text);
      const listing = (await verbs.get("ledger")!.act({ ...inputs, check: checks[0] } as never, context, words)).text;
      assert.match(listing, new RegExp(`^Hits: ${hits === "1 hit" ? 1 : 2} `, "m"));
      assert.equal((await tools.quality_ledger!({ ...inputs, check: checks[0] }, call)).text, listing);
    }
    const standing = (await verbs.get("standing")!.act({ increment } as never, context, words)).text;
    assert.match(standing, new RegExp(`hit ${real.hits[0]!.id}\\b`));
    assert.doesNotMatch(standing, new RegExp(`hit ${planted.hits[0]!.id}\\b`));
    const drillStanding = (await verbs.get("standing")!.act({ increment, drill: true } as never, context, words)).text;
    assert.match(drillStanding, new RegExp(`hit ${planted.hits[1]!.id}\\b`));
    assert.doesNotMatch(drillStanding, new RegExp(`hit ${real.hits[0]!.id}\\b`));
    assert.equal((await tools.quality_standing!({ increment }, call)).text, standing);
    assert.equal((await tools.quality_standing!({ increment, drill: true }, call)).text, drillStanding);
  });
});

test("16.11 · every hit records its slice and answering agent: out-of-kind the agent it names, test code the test writer in either slice, other code-slice hits the builder; the listing shows both", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const log = await openActivityLog(testServerUrl());
    try {
      const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree, log } as unknown as SessionVerbContext;
      const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
      const tools: Record<string, (args: object, call: { library: typeof library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
      qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
      const call = { library, storytree, project: library.name };
      const source = "packages/library/src/a.ts";
      const tested = "packages/forest-world/src/camera.test.ts";

      savedBrief((await verbs.get("brief")!.act({ increment, diff: DIFF, slice: "code" } as never, context, words)).text);
      await verbs.get("take")!.act({ increment, slice: "code", return: JSON.stringify({ review: 1, checks: [
        { check: code, tripped: true, hits: [{ file: source, line: 1, found: "rebuilt on news" }, { file: tested, line: 2, found: "a tautology" }] },
        { check: qa.OUT_OF_KIND, tripped: true, hits: [{ file: source, line: 1, found: "a fake only the tests use", to: "test-writer" }] },
        { check: "unnamed-defect", tripped: false },
      ], contracts: contracts.map((contract) => ({ contract, met: true })) }) } as never, context, words);
      await tools.quality_brief!({ increment, diff: DIFF, slice: "test" }, call);
      await tools.quality_take!({ increment, slice: "test", return: { review: 1, checks: [
        { check: checks[0]!, tripped: true, hits: [{ file: tested, line: 2, found: "a tautology" }] },
        { check: checks[1]!, tripped: false },
        { check: qa.OUT_OF_KIND, tripped: false },
        { check: "unnamed-defect", tripped: false },
      ], contracts: contracts.map((contract) => ({ contract, touched: false })) } }, call);
      await reviews.brief(library, increment, DIFF);
      await reviews.take(library.name, increment, clean([...checks, code].sort(), contracts, { [checks[1]!]: [{ file: tested, line: 2, found: "a silent skip" }] }));

      const { hits } = await ledger.rows(library.name);
      assert.deepEqual(hits.map(({ check, slice, agent }) => (slice === "whole" ? { check, slice } : { check, slice, agent })), [
        { check: code, slice: "code", agent: "builder" },
        { check: code, slice: "code", agent: "test-writer" },
        { check: qa.OUT_OF_KIND, slice: "code", agent: "test-writer" },
        { check: checks[0], slice: "test", agent: "test-writer" },
        { check: checks[1], slice: "whole" },
      ]);
      const listing = (await tools.quality_ledger!({ since: "2000-01-01" }, call)).text.split("\n");
      const lineOf = (id: number) => listing.find((line) => line.includes(`#${id} `)) ?? "";
      assert.match(lineOf(hits[0]!.id), /\bcode slice\b.*\bbuilder\b|\bbuilder\b.*\bcode slice\b/);
      assert.match(lineOf(hits[1]!.id), /\bcode slice\b.*\btest-writer\b|\btest-writer\b.*\bcode slice\b/);
      assert.match(lineOf(hits[2]!.id), /\bcode slice\b.*\btest-writer\b|\btest-writer\b.*\bcode slice\b/);
      assert.match(lineOf(hits[3]!.id), /\btest slice\b.*\btest-writer\b|\btest-writer\b.*\btest slice\b/);
      assert.match(lineOf(hits[4]!.id), /\bwhole\b/);
    } finally {
      await log.close();
      await forgetProjectActivity(storytree, library.name);
    }
  });
});

test("16.13 · the ledger's load reading gives per slice, over the reviews taken since a date, their count, their briefs' mean size, the hits they made and the mean minutes from brief to take; the command line and the tool give the same", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, checks } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const pool = await storytree.ownDatabase(LEDGER_DATABASE);
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const tools: Record<string, (args: object, call: { library: typeof library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };
    const sizes: Record<string, number[]> = { code: [], test: [] };
    const review = async (slice: "code" | "test", tripped: Parameters<typeof sliceReturn>[1], briefed: string, taken: string, since: boolean) => {
      const handed = await tools.quality_brief!({ increment, diff: DIFF, slice }, call);
      const brief = handed.data!["brief"] as qa.Brief;
      const change = qa.sliceChange(increment, slice);
      const { hits } = await reviews.take(library.name, change, { ...sliceReturn(brief, tripped), rejections: brief.judge.map((hit) => ({ hit, accepted: true, why: "the reason holds on the diff" })) });
      await pool.query("UPDATE quality_briefs SET at = $4, taken_at = $5 WHERE project = $1 AND change = $2 AND iteration = $3", [library.name, change, brief.iteration, briefed, taken]);
      for (const { id } of hits) await ledger.answer(library.name, id, { answer: "rejected", reason: "not a defect" });
      if (since) sizes[slice]!.push(handed.text.length);
    };
    const source = "packages/library/src/a.ts";
    const tested = "packages/forest-world/src/camera.test.ts";
    await review("code", { [code]: [{ file: source, line: 1, found: "rebuilt on news" }] }, "2026-10-01T10:00:00Z", "2026-10-01T10:20:00Z", false);
    await review("code", { [code]: [{ file: source, line: 2, found: "rebuilt again" }] }, "2026-11-05T10:00:00Z", "2026-11-05T10:06:00Z", true);
    await review("test", { [checks[0]!]: [{ file: tested, line: 2, found: "a tautology" }, { file: tested, line: 3, found: "another" }] }, "2026-11-05T09:00:00Z", "2026-11-05T09:30:00Z", true);
    await review("test", {}, "2026-11-06T09:00:00Z", "2026-11-06T09:10:00Z", true);

    const load = await ledger.load(library.name, { since: "2026-11-01" });
    const of = (slice: string) => load.find((one: { slice: string }) => one.slice === slice)!;
    const [codeSize] = sizes["code"]!;
    const [first, second] = sizes["test"]!;
    assert.deepEqual([of("code").reviews, of("code").hits, of("code").meanMinutes], [1, 1, 6]);
    assert.deepEqual([of("test").reviews, of("test").hits, of("test").meanMinutes], [2, 2, 20]);
    assert.equal(of("code").meanBriefSize, codeSize);
    assert.equal(of("test").meanBriefSize, (first! + second!) / 2);

    const tool = await tools.quality_load!({ since: "2026-11-01" }, call);
    assert.deepEqual(tool.data, { load });
    assert.equal(tool.text, [
      "QA load per slice, over the reviews taken since 2026-11-01: reviews, their briefs' mean size, the hits they made, and the mean minutes from brief to take:",
      `  code slice  1 review, briefs ${codeSize} characters on average, 1 hit, 6 minutes on average`,
      `  test slice  2 reviews, briefs ${Math.round((first! + second!) / 2)} characters on average, 2 hits, 20 minutes on average`,
    ].join("\n"));
    assert.equal((await verbs.get("load")!.act({ since: "2026-11-01" } as never, context, words)).text, tool.text);
    assert.equal((await verbs.get("load")!.act({ since: "2030-01-01" } as never, context, words)).text, "The QA ledger holds no reviews taken since 2030-01-01 in this project.");
    await assert.rejects(verbs.get("load")!.act({ since: "last week" } as never, context, words), (error: unknown) => error instanceof VerbRefusal && error.misuse && /since is a date/.test(error.message));
  });
});

test("16.16 · a plan slice's change is its increment's key with /plan: the slice reads back as plan and the increment as its own, and the key unsliced is the increment", () => {
  const increment = "increment_aaaaaaaaaaaa";
  assert.equal(qa.sliceChange(increment, "plan"), `${increment}/plan`);
  assert.equal(qa.sliceOf(`${increment}/plan`), "plan");
  assert.equal(qa.incrementOf(`${increment}/plan`), increment);
  assert.equal(qa.unsliced(`${increment}/plan`), increment);
  assert.deepEqual([qa.sliceOf(qa.sliceChange(increment, "code")), qa.sliceOf(qa.sliceChange(increment, "test")), qa.sliceOf(increment)], ["code", "test", undefined]);
});

test("16.16 · the project records say each increment's plan reviews as the plan slice's rounds, beside code and test, an untaken plan brief counting in none and a plan review in neither code nor test", async () => {
  await withConnections(async (first) => {
    const project = projectName();
    await openLedger(first);
    const pool = await ledgerDatabase(first);
    const brief = (change: string, iteration: number, taken: boolean) => pool.query(
      "INSERT INTO quality_briefs (project, change, iteration, brief, taken_at) VALUES ($1, $2, $3, '{}'::jsonb, $4)",
      [project, change, iteration, taken ? new Date() : null],
    );
    await brief("increment_aaaaaaaaaaaa/plan", 1, true);
    await brief("increment_aaaaaaaaaaaa/plan", 2, true);
    await brief("increment_aaaaaaaaaaaa/plan", 3, false);
    await brief("increment_aaaaaaaaaaaa/code", 1, true);
    await brief("increment_bbbbbbbbbbbb/plan", 1, true);

    const [records] = projectRecords;
    const slices = await records!.reviewSlices!(first, project, ["increment_aaaaaaaaaaaa", "increment_bbbbbbbbbbbb", "increment_cccccccccccc"]);
    assert.deepEqual([...slices].sort(), [
      ["increment_aaaaaaaaaaaa", { code: 1, test: 0, plan: 2 }],
      ["increment_bbbbbbbbbbbb", { code: 0, test: 0, plan: 1 }],
      ["increment_cccccccccccc", { code: 0, test: 0, plan: 0 }],
    ]);
  });
});

test("16.16 · a plan review is kept under the plan slice: its brief and hits record the plan slice and the planner, the hit is answered with quality answer, the listing and the load reading name the plan slice, and the code and test slices' load is not changed by it", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const code = await codeCheck(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const pool = await storytree.ownDatabase(LEDGER_DATABASE);
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const tools: Record<string, (args: object, call: { library: typeof library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const call = { library, storytree, project: library.name };
    const planChange = qa.sliceChange(increment, "plan");
    const codeChange = qa.sliceChange(increment, "code");

    const planBrief = await reviews.brief(library, planChange, "");
    const { hits } = await reviews.take(library.name, planChange, planReturn(planBrief, { "plan-done": [{ part: "done", found: "Done names no check an agent can run" }] }));
    const codeBrief = await reviews.brief(library, codeChange, DIFF);
    await reviews.take(library.name, codeChange, sliceReturn(codeBrief, { [code]: [{ file: "packages/library/src/a.ts", line: 1, found: "rebuilt on news" }] }));

    const stored = await pool.query<{ change: string; slice: string }>("SELECT change, slice FROM quality_briefs WHERE project = $1 ORDER BY change", [library.name]);
    assert.deepEqual(stored.rows, [{ change: codeChange, slice: "code" }, { change: planChange, slice: "plan" }]);
    const rows = await ledger.rows(library.name);
    assert.deepEqual(rows.hits.map(({ check, slice, agent, package: pkg, file, line }) => ({ check, slice, agent, pkg, file, line })), [
      { check: "plan-done", slice: "plan", agent: "planner", pkg: "plan", file: "done", line: 1 },
      { check: code, slice: "code", agent: "builder", pkg: "library", file: "packages/library/src/a.ts", line: 1 },
    ]);
    const listing = (await tools.quality_ledger!({ since: "2000-01-01" }, call)).text.split("\n");
    assert.match(listing.find((line) => line.includes(`#${hits[0]!.id} `)) ?? "", /\bplan slice, planner\b/);

    const load = await ledger.load(library.name, { since: "2000-01-01" });
    const of = (slice: string) => load.find((one: { slice: string }) => one.slice === slice);
    assert.deepEqual([of("plan")?.reviews, of("plan")?.hits, of("code")?.reviews, of("code")?.hits], [1, 1, 1, 1]);
    assert.match((await tools.quality_load!({ since: "2000-01-01" }, call)).text, /^  plan slice  1 review, briefs \d+ characters on average, 1 hit, \d+(\.\d)? minutes on average$/m);
    assert.match((await verbs.get("load")!.act({ since: "2000-01-01" } as never, context, words)).text, /^  plan slice  1 review, /m);

    await verbs.get("answer")!.act({ hit: String(hits[0]!.id), how: "fixed" } as never, context, words);
    assert.equal((await ledger.rows(library.name)).hits.find(({ id }) => id === hits[0]!.id)?.answer, "fixed");
  });
});

test("16.16 · `quality standing` on the increment lists an unanswered plan hit with its slice", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree);
    const planChange = qa.sliceChange(increment, "plan");
    const { hits } = await reviews.take(library.name, planChange, planReturn(await reviews.brief(library, planChange, ""), { "plan-done": [{ part: "done", found: "Done names no check an agent can run" }] }));
    const tools: Record<string, (args: object, call: { library: typeof library; storytree: typeof storytree; folder: string }) => Promise<{ text: string }>> = {};
    qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
    const folder = branchCheckout();

    const { text } = await tools.quality_standing!({ increment }, { library, storytree, folder }).finally(() => removeTemp(folder));

    assert.deepEqual(text.split("\n").slice(1), [
      `  hit ${hits[0]!.id}  plan-done  done:1  plan slice, planner  unanswered`,
      "  code slice has no review of the current change.",
      "  test slice has no review of the current change.",
    ], text);
  });
});

test("16.8 · the project records sum each increment's review rounds over its whole, code, test and plan reviews, a plan review among them, the untaken not counted", async () => {
  await withConnections(async (first) => {
    const project = projectName();
    await openLedger(first);
    const pool = await ledgerDatabase(first);
    const brief = (change: string, iteration: number, taken: boolean) => pool.query(
      "INSERT INTO quality_briefs (project, change, iteration, brief, taken_at) VALUES ($1, $2, $3, '{}'::jsonb, $4)",
      [project, change, iteration, taken ? new Date() : null],
    );
    await brief("increment_aaaaaaaaaaaa", 1, true);
    await brief("increment_aaaaaaaaaaaa/code", 1, true);
    await brief("increment_aaaaaaaaaaaa/test", 1, true);
    await brief("increment_aaaaaaaaaaaa/plan", 1, true);
    await brief("increment_aaaaaaaaaaaa/plan", 2, true);
    await brief("increment_aaaaaaaaaaaa/plan", 3, false);
    await brief("increment_bbbbbbbbbbbb/plan", 1, true);

    const [records] = projectRecords;
    const rounds = await records!.reviewRounds!(first, project, ["increment_aaaaaaaaaaaa", "increment_bbbbbbbbbbbb", "increment_cccccccccccc"]);
    assert.deepEqual([...rounds].sort(), [["increment_aaaaaaaaaaaa", 5], ["increment_bbbbbbbbbbbb", 1], ["increment_cccccccccccc", 0]]);
  });
});

test("16.18 · a check a return answers unverified is not recorded as run by the reviewer, so the reading does not count that review among those that ran it, while a graduated check's own run of it is still recorded as its own", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, contracts, checks } = await plan(library);
    const reviews = await openReviews(storytree);
    const ledger = await openLedger(storytree);
    const [left, judged] = checks as [string, string];
    const why = "the seeded Postgres would not start";
    const runsOf = async (check: string, review: string) => (await ledger.rows(library.name)).runs
      .filter((row) => row.check === check && row.review === review)
      .map(({ package: name, foundBy }) => ({ package: name, foundBy }));
    const counted = async () => (await ledger.reading(library.name))
      .filter(({ check }) => checks.includes(check))
      .map(({ check, package: name, reviews: ran }) => ({ check, package: name, reviews: ran }));

    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, unverifying(clean(checks, contracts), { [left]: why }));
    assert.deepEqual(await runsOf(left, `${increment}#1`), []);
    assert.deepEqual(await counted(), [
      { check: judged, package: "forest-world", reviews: 1 },
      { check: judged, package: "library", reviews: 1 },
    ]);

    await reviews.brief(library, increment, DIFF);
    await reviews.take(library.name, increment, unverifying(clean(checks, contracts, {}, 2), { [left]: why }), { ran: true, checks: [{ check: left, hits: [] }] });
    assert.deepEqual(await runsOf(left, `${increment}#2`), [
      { package: "forest-world", foundBy: "graduated" },
      { package: "library", foundBy: "graduated" },
    ]);

    const change = qa.sliceChange(increment, "plan");
    await reviews.take(library.name, change, unverifying(planReturn(await reviews.brief(library, change, "")), { "plan-done": why }));
    assert.deepEqual(await runsOf("plan-done", `${change}#1`), []);
    assert.deepEqual(await runsOf("plan-contracts", `${change}#1`), [{ package: "plan", foundBy: "reviewer" }]);
  });
});
