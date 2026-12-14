import assert from "node:assert/strict";
import { test } from "node:test";

import type { NewLine } from "@storytree/library";
import { testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";

import { openActivityLog, type ActivityLog } from "../activity/index.js";
import { sessionLines, start } from "./session-lines.js";

async function withLog(body: (log: ActivityLog) => Promise<void>): Promise<void> {
  const log = await openActivityLog(testServerUrl());
  try {
    await body(log);
  } finally {
    await log.close();
  }
}

test("4.64 · sessionLines reads the lines that decide each session named, however long ago it began, as a page's start reads them, and nothing of any other", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const write = (line: Record<string, unknown>, minutesAgo: number) => log.append(project, { source: "hook", folder: "/work", ...line } as NewLine, { at: at(minutesAgo) });
    const days = 3 * 24 * 60;
    const started = await write({ session: "back", kind: "session-started" }, days);
    const named = await write({ session: "back", kind: "session-named", title: "Fix the rail" }, days - 1);
    await write({ session: "other", kind: "session-started" }, days);
    const prompt = await write({ session: "back", kind: "prompt-submitted" }, 1);

    assert.deepEqual((await sessionLines(log.reading(project), ["back"])).map((line) => line.seq), [started.seq, named.seq, prompt.seq], "its start, its name and its latest, and nothing of another session");
    assert.deepEqual(await sessionLines(log.reading(project), []), [], "no session named reads nothing");
  });
});

test("4.63 · a page's start reads every line of the kinds asked, the lines that decide each session in view and each claim holder, the standing claims, and the cursor of the log's latest line, and nothing of a session long quiet", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const write = (line: Record<string, unknown>, minutesAgo: number) => log.append(project, { source: "hook", folder: "/work", ...line } as NewLine, { at: at(minutesAgo) });
    const days = 3 * 24 * 60;
    await write({ session: "quiet", kind: "session-started" }, days);
    const quietClaim = await write({ session: "quiet", kind: "claimed", increment: "increment_000000000001", reason: "old work" }, days - 1);
    const quietRelease = await write({ session: "quiet", kind: "released", increment: "increment_000000000001" }, days - 2);
    const read = await write({ session: "quiet", kind: "note-read", note: "principle_000000000001", found: "id", read: "whole" }, days - 3);
    const holderStart = await write({ session: "holder", kind: "session-started" }, days);
    const held = await write({ session: "holder", kind: "claimed", increment: "increment_000000000002", reason: "still mine" }, days - 1);
    const recentStart = await write({ session: "recent", kind: "session-started" }, 5);
    const prompt = await write({ session: "recent", kind: "prompt-submitted" }, 4);
    const last = await write({ session: "quiet", kind: "command-started", command: "pnpm gate", call: "c1" }, days - 4);

    const page = await start(log, project, { kinds: ["claimed", "released", "note-read"] });
    assert.deepEqual(page.lines.map((line) => line.seq), [quietClaim.seq, quietRelease.seq, read.seq, held.seq], "every line of the kinds asked, oldest first");
    assert.deepEqual(page.claims.map((line) => line.seq), [held.seq], "the standing claim, not the one released");
    assert.deepEqual(page.sessions.map((line) => line.seq), [holderStart.seq, held.seq, recentStart.seq, prompt.seq], "the lines that decide the holder and the session in view, and nothing of a session long quiet");
    assert.equal(page.cursor, last.seq, "the cursor of the log's latest line");
    assert.deepEqual(await start(log, uniqueProjectName(), { kinds: ["claimed"] }), { lines: [], sessions: [], claims: [], cursor: 0 }, "an empty log starts at 0");
  });
});
