import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";

import { openActivityLog } from "../activity/index.js";
import { sessionTools, type ToolCall } from "../index.js";

type Act = (args: Record<string, unknown>, call: { owner: undefined; locate: { dataDir: string } }) => Promise<{ text: string; data?: Record<string, unknown> }>;

test("21.2 · the runs tools refuse a caller the server could not resolve, all but list_all_runs, which reads every session's runs with nobody resolved", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "session-tools-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const acts = new Map<string, { act: Act; anyCaller: boolean }>();
  sessionTools({ ledger: path.join(home, "own") }).registerOwnerTools?.((name, _description, _input, act, options) => {
    acts.set(name, { act: act as unknown as Act, anyCaller: options?.anyCaller === true });
  });
  assert.deepEqual([...acts.keys()], ["list_own_runs", "list_all_runs", "stop_own_run", "clear_own_runs"]);
  assert.deepEqual([...acts].filter(([, { anyCaller }]) => anyCaller).map(([name]) => name), ["list_all_runs"], "only list_all_runs is served to an unresolved caller");
  const call = { owner: undefined, locate: { dataDir: path.join(home, "pgdata") } };
  for (const [name, args] of [["list_own_runs", {}], ["stop_own_run", { runs: ["one"] }], ["clear_own_runs", {}]] as const) {
    await assert.rejects(acts.get(name)!.act(args, call), /needs a resolved session identity/, name);
  }
  const all = await acts.get("list_all_runs")!.act({}, call);
  const inventory = all.data?.inventory as { rows: unknown[]; shared: unknown[] };
  assert.deepEqual(inventory.rows, [], "the empty ledger is read: no session has a run");
  assert.equal(inventory.shared.length, 1, "the app's database is named as shared work beside them");
});

test("5.16 the claim and make_workspace tools take a reason longer than 40 characters on to the library, refusing nothing for its length", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "session-tools-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const acts = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string; refused?: boolean }>>();
  sessionTools().registerTools?.((name, _description, _input, act) => { acts.set(name, act as never); });
  const untouchable = new Proxy({}, { get: () => { throw new Error("read or wrote the library"); } });
  const call = { library: untouchable, log: untouchable, project: "p", caller: { session: "s" }, folder, quietMs: 0, writer: {} } as unknown as ToolCall;
  const reason = "x".repeat(200);
  for (const [name, args] of [["claim", { capability: "capability_a", reason }], ["make_workspace", { increment: "increment_a", reason }]] as const) {
    await assert.rejects(acts.get(name)!(args, call), /read or wrote the library/, `${name} goes on to the library`);
  }
});

test("21.3 · present_question of a question the library does not hold is refused naming the project searched", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const acts = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string; refused?: boolean }>>();
    sessionTools().registerTools?.((name, _description, _input, act) => { acts.set(name, act as never); });
    const call = { library, log, project, caller: { session: "claude-1", harness: "claude-code" }, folder: tmpdir(), quietMs: 60_000, writer: {} } as unknown as ToolCall;

    const answer = await acts.get("present_question")!({ question: "question_000000000000" }, call);

    assert.deepEqual([answer.refused, answer.text], [true, `There is no question question_000000000000 in project "${project}".`]);
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});
