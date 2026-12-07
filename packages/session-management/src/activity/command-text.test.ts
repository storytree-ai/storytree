// Capability 2 · Agent activity log
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Line } from "@storytree/library";
import { testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import pg from "pg";

import { ACTIVITY_DATABASE, openActivityLog, type ActivityLog } from "./index.js";

const COMMAND = `pnpm gate ${"--reason a-long-reason-for-this-run ".repeat(120)}`;

async function storedDetail(seq: number): Promise<Record<string, unknown>> {
  const url = new URL(testServerUrl());
  url.pathname = `/${ACTIVITY_DATABASE}`;
  const client = new pg.Client({ connectionString: url.href });
  client.on("error", () => undefined);
  await client.connect();
  try {
    const { rows } = await client.query<{ detail: Record<string, unknown> }>("SELECT detail FROM activity WHERE seq = $1", [seq]);
    return rows[0]!.detail;
  } finally {
    await client.end();
  }
}

function runsOf(lines: readonly Line[]): { seq: number; command: string; call?: string }[] {
  return lines.flatMap((line) => (line.kind === "command-run" ? [{ seq: line.seq, command: line.command, ...(line.call === undefined ? {} : { call: line.call }) }] : []));
}

async function withLog(body: (log: ActivityLog) => Promise<void>): Promise<void> {
  const log = await openActivityLog(testServerUrl());
  try {
    await body(log);
  } finally {
    await log.close();
  }
}

test("2.21 · a command-run whose command-started line the log holds, with the same call and command, is stored without its command and reads back with it from lines, since and a locked read; one with no such started line is stored with its command", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const base = { session: "s1", harness: "claude-code", source: "hook" } as const;
    await log.append(project, { ...base, kind: "command-started", command: COMMAND, call: "c1" });
    const finished = await log.append(project, { ...base, kind: "command-run", command: COMMAND, call: "c1" });

    const stored = await storedDetail(finished.seq);
    assert.equal("command" in stored, false, `the stored row has no command text: ${JSON.stringify(stored).slice(0, 200)}`);
    assert.equal(stored.call, "c1");

    const wanted = [{ seq: finished.seq, command: COMMAND, call: "c1" }];
    assert.deepEqual(runsOf(await log.lines(project, { kinds: ["command-run"] })), wanted, "a bounded read");
    assert.deepEqual(runsOf((await log.since(project, 0)).lines), wanted, "a read since a line");
    assert.deepEqual(runsOf(await log.locked(project, (locked) => locked.lines(["command-run"]))), wanted, "a locked read");

    const other = await log.append(project, { ...base, kind: "command-run", command: "pnpm test", call: "c1" });
    const unstarted = await log.append(project, { ...base, kind: "command-run", command: COMMAND, call: "c-never-started" });
    const bare = await log.append(project, { session: "codex-1", harness: "codex", source: "hook", kind: "command-run", command: COMMAND });
    for (const [what, line, command] of [["a different command under the same call", other, "pnpm test"], ["a call never started", unstarted, COMMAND], ["no call", bare, COMMAND]] as const) {
      assert.equal((await storedDetail(line.seq)).command, command, `${what} is stored with its command`);
    }
    assert.deepEqual(runsOf((await log.since(project, finished.seq)).lines).map(({ command }) => command), ["pnpm test", COMMAND, COMMAND]);
  });
});

test("2.21 · a started and a finished command appended in one batch store the finished one without its command, and it reads back with it", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const base = { session: "s1", harness: "claude-code", source: "hook" } as const;
    await log.appendMany(project, [
      { line: { ...base, kind: "command-started", command: COMMAND, call: "c1" }, at: "2026-11-01T00:00:00.000Z" },
      { line: { ...base, kind: "command-run", command: COMMAND, call: "c1" }, at: "2026-11-01T00:00:05.000Z" },
    ]);
    const runs = runsOf(await log.lines(project, { kinds: ["command-run"] }));
    assert.deepEqual(runs.map(({ command, call }) => [command, call]), [[COMMAND, "c1"]], "reads back with its command");
    assert.equal("command" in (await storedDetail(runs[0]!.seq)), false, "stored without it");
  });
});
