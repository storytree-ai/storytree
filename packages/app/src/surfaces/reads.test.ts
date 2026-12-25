import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { ACTIVITY_DATABASE, openActivityLog, pruneTranscripts, RETAIN_MS, shipTranscript, type ActivityLog } from "@storytree/session-management";
import { removeTemp } from "@storytree/test-waits";
import { nameThisMachine } from "@storytree/session-management/machines";
import { forgetTrunk, machineOf, recordImport, registerTrunk } from "@storytree/project-and-caller";
import { countingStore, longHistory } from "@storytree/project-and-caller/testing/egress";
import { connect, type Storytree } from "@storytree/library";
import pg from "pg";
import { dropTestDatabases } from "@storytree/local-postgres/testing";

import { pageReads, type PageReads } from "../index.js";

test("3.1 the page can ask the app for the library's changes and the agent log's new lines since a point, for the project on show, and only newer ones come back", async () => {
  const shown = uniqueProjectName();
  const other = uniqueProjectName();
  await withApp([shown, other], async ({ storytree, log, reads }) => {
    const library = await storytree.openProject(shown);
    const first = await library.addStory({ title: "Visitor can sign up" });
    await log.append(shown, { session: "A", source: "hook", kind: "session-started" });
    await (await storytree.openProject(other)).addStory({ title: "Another project's story" });
    await log.append(other, { session: "B", source: "hook", kind: "session-started" });

    const changes = await reads.changesSince(shown, 0);
    assert.deepEqual(changes.changes.map(({ recordId }) => recordId), [first.id], "the project on show's changes, and no other project's");
    const lines = await reads.linesSince(shown, 0);
    assert.deepEqual(lines.lines.map(({ session, kind }) => [session, kind]), [["A", "session-started"]], "its lines, and no other project's");

    const second = await library.addStory({ title: "Visitor can sign in" });
    await log.append(shown, { session: "A", source: "hook", kind: "file-edited", files: ["sign-in.ts"] });
    const newerChanges = await reads.changesSince(shown, changes.cursor);
    assert.deepEqual(newerChanges.changes.map(({ recordId }) => recordId), [second.id], "only the newer change comes back");
    const newerLines = await reads.linesSince(shown, lines.cursor);
    assert.deepEqual(newerLines.lines.map(({ kind }) => kind), ["file-edited"], "only the newer line comes back");
  });
});

test("3.24 · the app answers the page's start: its changes thinned by the filter the page gives, and the log's bounded start of the kinds it asks", async () => {
  const shown = uniqueProjectName();
  await withApp([shown], async ({ storytree, log, reads }) => {
    const library = await storytree.openProject(shown);
    const story = await library.addStory({ title: "Visitor can sign up", text: "Prose no surface reads" });
    const started = await log.append(shown, { session: "A", source: "hook", kind: "session-started" });
    const claim = await log.append(shown, { session: "A", source: "hook", kind: "claimed", increment: "increment_000000000001", reason: "mine" });

    const changes = await reads.changesSince(shown, 0, { fields: ["title"], healthColumns: ["reported"] });
    assert.deepEqual(changes.changes.map(({ recordId, record }) => [recordId, record.fields]), [[story.id, { title: "Visitor can sign up" }]], "only the fields the page asked");
    const start = await reads.linesStart(shown, ["claimed"]);
    assert.deepEqual(start.lines.map(({ seq }) => seq), [claim.seq], "every line of the kinds asked");
    assert.deepEqual(start.claims.map(({ seq }) => seq), [claim.seq], "and the standing claims");
    assert.deepEqual(start.sessions.map(({ seq }) => seq), [started.seq, claim.seq], "and the lines that decide the session in view");
    assert.equal(start.cursor, claim.seq);
    await assert.rejects(reads.linesStart(uniqueProjectName(), ["claimed"]), /there is no project called/);
  });
});

test("3.24 · the app answers the page's ask for new lines under a limit with only the oldest that many after the cursor, and the last one's number as the cursor, refused for a name that is not a project", async () => {
  const shown = uniqueProjectName();
  const other = uniqueProjectName();
  await withApp([shown, other], async ({ storytree, log, reads }) => {
    await storytree.openProject(shown);
    await storytree.openProject(other);
    const before = await log.append(shown, { session: "A", source: "hook", kind: "session-started" });
    await log.append(other, { session: "B", source: "hook", kind: "session-started" });
    const started = await log.append(shown, { session: "A", source: "hook", kind: "command-started", command: "pnpm gate", call: "c1" });
    const ran = await log.append(shown, { session: "A", source: "hook", kind: "command-run", command: "pnpm gate", call: "c1" });
    await log.append(other, { session: "B", source: "hook", kind: "turn-ended" });
    const edited = await log.append(shown, { session: "A", source: "hook", kind: "file-edited", files: ["a.ts"] });
    const ended = await log.append(shown, { session: "A", source: "hook", kind: "turn-ended" });
    const whole = await reads.linesSince(shown, before.seq);
    assert.deepEqual(whole.lines.map(({ seq }) => seq), [started.seq, ran.seq, edited.seq, ended.seq], "with no limit, every newer line");

    const first = await reads.linesSince(shown, before.seq, 2);
    assert.deepEqual(first, { lines: whole.lines.slice(0, 2), cursor: ran.seq }, "the oldest two after the cursor, each as the unlimited ask gives it");
    const rest = await reads.linesSince(shown, first.cursor, 10);
    assert.deepEqual(rest, { lines: whole.lines.slice(2), cursor: ended.seq }, "a limit no newer line fills answers what there is");
    assert.deepEqual(await reads.linesSince(shown, ended.seq, 2), { lines: [], cursor: ended.seq }, "with nothing newer, the cursor asked with");
    await assert.rejects(reads.linesSince(uniqueProjectName(), 0, 2), /there is no project called/);
  });
});

test("3.24 · the app passes the page's limit to the activity log, so a limited ask over a long log receives from the database only what it answers", async () => {
  const shown = uniqueProjectName();
  await withApp([shown], async ({ storytree }) => {
    await storytree.openProject(shown);
    const history = await longHistory(shown, "/old-work", 100, "other-machine");
    const store = await countingStore();
    const url = new URL(testServerUrl());
    url.port = String(store.port);
    const counted = await connect({ url: url.href });
    const reads = pageReads({ storytree: counted });
    try {
      await reads.linesSince(shown, Number.MAX_SAFE_INTEGER);
      const before = store.received();
      const limited = await reads.linesSince(shown, 0, 10);
      const received = store.received() - before;
      assert.equal(limited.lines.length, 10, "only the lines the limit allows");
      assert.ok(history > 2_000_000, `the log is long: ${history} bytes`);
      assert.ok(received < history / 10, `${received} bytes came from the database for 10 lines of a ${history} byte log`);
    } finally {
      await reads.close();
      await counted.close();
      await store.close();
    }
  });
});

test("3.25 · the app answers the page's ask for the lines that decide the sessions it names, from the activity log, refused for a name that is not a project", async () => {
  const shown = uniqueProjectName();
  await withApp([shown], async ({ storytree, log, reads }) => {
    await storytree.openProject(shown);
    const started = await log.append(shown, { session: "A", source: "hook", kind: "session-started", folder: "/work" });
    const named = await log.append(shown, { session: "A", source: "hook", kind: "session-named", title: "Fix the rail" });
    await log.append(shown, { session: "B", source: "hook", kind: "session-started" });

    assert.deepEqual((await reads.sessionLines(shown, ["A"])).map(({ seq }) => seq), [started.seq, named.seq], "the lines that decide the session named, and none of another");
    await assert.rejects(reads.sessionLines(uniqueProjectName(), ["A"]), /there is no project called/);
  });
});

test("3.21 · a project's library closed beneath the page's reads (deleted and made again under its name, which ends its pool) is opened again by the next read, which answers", async () => {
  const shown = uniqueProjectName();
  await withApp([shown], async ({ storytree, reads }) => {
    await (await storytree.openProject(shown)).addStory({ title: "The first one's story" });
    assert.deepEqual((await reads.projectTree(shown)).stories.map((story) => story.title), ["The first one's story"]);
    await storytree.dropProject(shown);
    await (await storytree.openProject(shown)).addStory({ title: "The second one's story" });
    assert.deepEqual((await reads.projectTree(shown)).stories.map((story) => story.title), ["The second one's story"]);
  });
});

test("3.22 · the page's reads open each project with the kinds of record the factory plugins the app mounts declare, and with none when it mounts none (ADR-1178 D3)", async () => {
  const reading = { kind: "my-health.reading", version: 1, fields: { type: "object", properties: {} }, writers: ["my_health"] };
  const opened: unknown[] = [];
  const storytree = {
    listProjects: async () => ["shown"],
    openProject: async (_name: string, options?: { kinds?: unknown }) => {
      opened.push(options?.kinds);
      return { projectTree: async () => ({ stories: [] }), close: async () => {} };
    },
  } as unknown as Storytree;
  for (const kinds of [[reading], undefined]) {
    const reads = pageReads({ storytree, ...(kinds === undefined ? {} : { kinds }) });
    await reads.projectTree("shown");
    await reads.close();
  }
  assert.deepEqual(opened, [[reading], undefined]);
});

test("3.2 a name that is not a project is refused, and never created", async () => {
  const missing = uniqueProjectName();
  await withApp([missing], async ({ storytree, reads }) => {
    const asks: [string, () => Promise<unknown>][] = [
      ["its tree", () => reads.projectTree(missing)],
      ["every arc", () => reads.arcViews(missing)],
      ["the board's arcs", () => reads.boardArcs(missing, { from: "2026-10-18", to: "2026-10-20" })],
      ["arcs closed in a window", () => reads.closedArcs(missing, { from: "2026-10-01", to: "2026-10-20" })],
      ["its holds", () => reads.holds(missing)],
      ["its repository cut-over", () => reads.prCutover(missing)],
      ["its changes", () => reads.changesSince(missing, 0)],
      ["its lines", () => reads.linesSince(missing, 0)],
      ["a shelf", () => reads.frontCovers(missing, "story_1")],
      ["a note's related notes", () => reads.relatedNotes(missing, "decision_1")],
    ];
    for (const [what, ask] of asks) {
      await assert.rejects(ask(), new RegExp(`there is no project called "${missing}"`), `asking for ${what} is refused`);
    }
    assert.ok(!(await storytree.listProjects()).includes(missing), "and asking created no project");
  });
});

test("3.4 the page can ask the app for a story's or capability's shelf of front covers, and for the notes that link to a note, for the project on show", async () => {
  const shown = uniqueProjectName();
  await withApp([shown], async ({ storytree, reads }) => {
    const library = await storytree.openProject(shown);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const other = await library.addStory({ title: "Visitor can sign in" });
    const cover = await library.recordDecision({ status: "accepted", title: "Sign-up asks for an email only", text: "Nothing else, to keep it short.", frontCoverOf: story.id });
    await library.recordDecision({ status: "accepted", title: "Sign-in remembers the device", text: "For thirty days.", frontCoverOf: other.id });
    const why = await library.defineTerm({ term: "Name field drop-off", meaning: "Asking for a name lost a third of visitors.", links: [cover.id] });

    assert.deepEqual((await reads.frontCovers(shown, story.id)).map(({ id }) => id), [cover.id], "the story's shelf, and no other's");
    assert.deepEqual((await reads.relatedNotes(shown, cover.id)).map(({ id }) => id), [why.id]);
  });
});

test("3.1 the page can ask the app for the project's repository cut-over, and a project without one answers with none", async () => {
  const shown = uniqueProjectName();
  const bare = uniqueProjectName();
  await withApp([shown, bare], async ({ storytree, reads }) => {
    await (await storytree.openProject(shown)).setPrCutover({ at: "2026-10-20T00:00:00.000Z", repository: "storytree-ai/storytree" });
    await storytree.openProject(bare);

    assert.deepEqual(await reads.prCutover(shown), { at: "2026-10-20T00:00:00.000Z", repository: "storytree-ai/storytree", before: "storytree-ai/storytree-history" });
    assert.equal(await reads.prCutover(bare), undefined);
  });
});

test("3.8 the page can ask the app for the project's standing delegations, and a project without the register answers with none", async () => {
  const shown = uniqueProjectName();
  const bare = uniqueProjectName();
  await withApp([shown, bare], async ({ storytree, reads }) => {
    const library = await storytree.openProject(shown);
    await library.defineTerm({ term: "Name field drop-off", meaning: "Asking for a name lost a third of visitors." });
    await library.defineTerm({ term: "Standing delegation", meaning: "1. Reversible engineering choices." });
    await storytree.openProject(bare);

    assert.equal(await reads.standingDelegations(shown), "1. Reversible engineering choices.");
    assert.equal(await reads.standingDelegations(bare), undefined);
  });
});

test("3.13 the page can ask the app for the system notes the project on show reads from its factory; a project with none answers with none", async () => {
  const [factory, product] = [uniqueProjectName(), uniqueProjectName()];
  await withApp([factory, product], async ({ storytree, reads }) => {
    const made = await storytree.openProject(factory);
    await made.markFactory();
    const note = await made.writeKnowledge("principle", { title: "Keep it small", description: "Keep it small.", statement: "Small steps.", why: "It helps.", howToApply: "Do it." });
    await made.recordDecision({ status: "accepted", title: "The factory's own decision", text: "Kept." });
    await (await storytree.openProject(product)).recordFactory(factory);

    assert.deepEqual((await reads.inherited(product)).map(({ id }) => id), [note.id], "the factory's system, and not its memory");
    assert.deepEqual(await reads.inherited(factory), []);
    await assert.rejects(reads.inherited(uniqueProjectName()), /there is no project called/);
  });
});

test("3.14 the app reads where a project sits among factories and whether a factory builds itself, for the app bar's switch, and refuses a name that is not a project", async () => {
  const [factory, product, loose] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withApp([factory, product, loose], async ({ storytree, reads }) => {
    await (await storytree.openProject(factory)).markFactory();
    await (await storytree.openProject(product)).recordFactory(factory);
    await storytree.openProject(loose);

    assert.deepEqual(await reads.projectLineage(factory), { kind: "factory" });
    assert.deepEqual(await reads.projectLineage(product), { kind: "product", factory });
    assert.deepEqual(await reads.projectLineage(loose), { kind: "none" });
    await assert.rejects(reads.projectLineage(uniqueProjectName()), /there is no project called/);

    assert.equal(await reads.projectBuildsItself(factory), false);
    await registerTrunk(storytree, { project: factory, machine: "another-machine", machineName: "another", folder: path.join(tmpdir(), factory) }, "setup");
    try {
      assert.equal(await reads.projectBuildsItself(factory), true);
      assert.equal(await reads.projectBuildsItself(product), false);
      await assert.rejects(reads.projectBuildsItself(uniqueProjectName()), /there is no project called/);
    } finally {
      await forgetTrunk(storytree, { project: factory });
    }
  });
});

async function ranElsewhere(log: ActivityLog, project: string, session: string, records: readonly unknown[]): Promise<string> {
  const folder = mkdtempSync(path.join(tmpdir(), "reads-"));
  const transcript = path.join(folder, `${session}.jsonl`);
  try {
    writeFileSync(transcript, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
    await log.append(project, { session, harness: "claude-code", source: "hook", kind: "session-started", transcript });
    await shipTranscript(log, project, session, transcript);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return transcript;
}

test("3.5 the page can ask the app for the context readings of sessions in the project on show, each parsed from the transcript records in the shared log, with no access to the machine the session ran on (ADR-0749 D3)", async () => {
  const shown = uniqueProjectName();
  await withApp([shown], async ({ storytree, log, reads }) => {
    await storytree.openProject(shown);
    await ranElsewhere(log, shown, "A", [{ type: "assistant", requestId: "r1",
      message: { model: "claude-opus-5-5", usage: { input_tokens: 100, cache_read_input_tokens: 200_000, cache_creation_input_tokens: 0 } } }]);
    await log.append(shown, { session: "B", harness: "codex", source: "hook", kind: "session-started" });

    const [a, b] = await reads.contextReadings(shown, ["A", "B"]);
    assert.equal(a?.session, "A");
    assert.equal(a !== undefined && "tokens" in a && a.tokens, 200_100);
    assert.deepEqual(b && "absent" in b && [b.session, b.absent], ["B", "no hook has named this session's transcript"]);
    await assert.rejects(reads.contextReadings(uniqueProjectName(), ["A"]), /there is no project called/);
  });
});

test("3.6 the page can ask the app for a session's window (Session management 9.10), parsed from the transcript records in the shared log, with no access to the machine the session ran on; a session with none named reads as an absence", async () => {
  const shown = uniqueProjectName();
  await withApp([shown], async ({ storytree, log, reads }) => {
    await storytree.openProject(shown);
    await ranElsewhere(log, shown, "A", [
      { type: "assistant", message: { content: [{ type: "tool_use", id: "c1", name: "mcp__storytree__open", input: { id: "decision_000000000001" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", content: "Claims" }] } },
    ]);

    const window = await reads.windowReading(shown, "A");
    assert.deepEqual("opens" in window && window.opens.map(({ id, resident }) => [id, resident]), [["decision_000000000001", true]]);
    const none = await reads.windowReading(shown, "B");
    assert.deepEqual("absent" in none && none.absent, "no hook has named this session's transcript");


    await ranElsewhere(log, shown, "B", [{ type: "user", message: { content: "hello" } }]);
    const named = await reads.windowReading(shown, "B");
    assert.ok("opens" in named, "a session named since the last read has its window");
  });
});

test("3.9 after each app start, context readings and windows read no more activity history from a long log than a short one", { timeout: 120_000 }, async (t) => {
  const projects = [uniqueProjectName(), uniqueProjectName()];
  await withApp(projects, async ({ storytree, log }) => {
    const taken: number[][] = [];
    let history = 0;
    for (const [index, project] of projects.entries()) {
      await storytree.openProject(project);
      if (index === 1) history = await longHistory(project, "/old-work", 400, "other-machine");
      for (const session of ["A", "B"]) {
        await log.append(project, { session, source: "hook", kind: "command-run", transcript: "/old/transcript.jsonl", command: "x".repeat(index === 1 ? 1_000_000 : 1) });
        const transcript = await ranElsewhere(log, project, session, [
          { type: "assistant", message: { model: "claude-opus-5-5", usage: { input_tokens: 321 }, content: [{ type: "tool_use", id: "c1", name: "mcp__storytree__open", input: { id: "decision_000000000001" } }] } },
          { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", content: "Claims" }] } },
        ]);
        await log.append(project, { session, harness: "claude-code", source: "hook", kind: "command-run", transcript, command: "x".repeat(index === 1 ? 1_000_000 : 1) });
        await log.append(project, { session, source: "hook", kind: "turn-ended" });
      }
      const store = await countingStore();
      const url = new URL(testServerUrl());
      url.port = String(store.port);
      const counted = await connect({ url: url.href });
      const bytes: number[] = [];
      try {
        for (const kind of ["context", "window"] as const) {
          const reads = pageReads({ storytree: counted });
          const before = store.received();
          try {
            if (kind === "context") {
              const contexts = await reads.contextReadings(project, ["B", "A", "missing"]);
              assert.deepEqual(contexts.map((one) => [one.session, "tokens" in one ? one.tokens : one.absent]), [
                ["B", 321], ["A", 321], ["missing", "no hook has named this session's transcript"],
              ]);
              assert.deepEqual(await reads.contextReadings(project, []), []);
            } else {
              const window = await reads.windowReading(project, "A");
              assert.equal(window.session, "A");
              assert.deepEqual("opens" in window && window.opens.map(({ id, resident }) => [id, resident]), [["decision_000000000001", true]]);
              assert.notEqual(window.source, "/old/transcript.jsonl");
            }
          } finally {
            await reads.close();
          }
          bytes.push(store.received() - before);
        }
        taken.push(bytes);
      } finally {
        await counted.close();
        await store.close();
      }
    }
    assert.ok(history > 20_000_000, `the long log has weeks of activity: ${history} bytes`);
    t.diagnostic(`startup bytes (context, window): short ${taken[0]}, long ${taken[1]}; long history ${history} bytes`);
    for (let index = 0; index < 2; index++) {
      assert.ok(taken[1]![index]! - taken[0]![index]! < 128 * 1024,
        `startup read ${index} took ${taken[0]![index]} bytes from the short log and ${taken[1]![index]} from one ${history} bytes longer: at most 128 KiB apart`);
    }
  });
});


test("3.10 app restarts fetch only appended transcript records and preserve readings through compaction", { timeout: 120_000 }, async (t) => {
  const project = uniqueProjectName();
  const cacheHome = mkdtempSync(path.join(tmpdir(), "transcript-cache-"));
  try {
    await withApp([project], async ({ storytree, log }) => {
      await storytree.openProject(project);
      const records: unknown[] = [
        { uuid: "call", type: "assistant", message: { model: "claude", usage: { input_tokens: 4321 }, content: [
          { type: "tool_use", id: "old", name: "Read", input: { file_path: "old.ts" } },
          { type: "tool_use", id: "kept", name: "Read", input: { file_path: "kept.ts" } },
        ] } },
        { uuid: "old", type: "user", message: { content: [{ type: "tool_result", tool_use_id: "old", content: "decision_000000000001" }] } },
        ...Array.from({ length: 128 }, (_, i) => ({ uuid: `large-${i}`, type: "user", message: { content: "x".repeat(64 * 1024) } })),
        { uuid: "kept", type: "user", message: { content: [{ type: "tool_result", tool_use_id: "kept", content: "decision_000000000002" }] } },
      ];
      let cursor = 0;
      const append = async (added: unknown[]) => {
        const batch = added.map((value) => {
          const record = JSON.stringify(value);
          const start = cursor;
          cursor += Buffer.byteLength(record) + 1;
          return { part: "", start, finish: cursor, record };
        });
        await log.transcripts.store(project, "session", batch);
      };
      await log.append(project, { session: "session", source: "hook", kind: "session-started", harness: "claude-code", transcript: "/remote/session.jsonl" });
      await append(records);
      const store = await countingStore();
      const url = new URL(testServerUrl());
      url.port = String(store.port);
      const counted = await connect({ url: url.href });
      const take = async () => {
        const reads = pageReads({ storytree: counted, transcriptCacheHome: cacheHome });
        const before = store.received();
        try {
          const [contexts, window] = await Promise.all([
            reads.contextReadings(project, ["session"]), reads.windowReading(project, "session"),
          ]);
          return { context: contexts[0]!, window, bytes: store.received() - before };
        } finally { await reads.close(); }
      };
      try {
        const cold = await take();
        assert.ok(cold.bytes > 8_000_000, `cold read fetched the long transcript: ${cold.bytes}`);
        const restarted = await take();
        assert.deepEqual(stable(restarted.context), stable(cold.context));
        assert.deepEqual(stable(restarted.window), stable(cold.window));
        t.diagnostic(`transcript server bytes: cold ${cold.bytes}; restarted ${restarted.bytes}`);
        assert.ok(restarted.bytes < 128 * 1024, `restart fetched ${restarted.bytes} bytes, expected only the tail`);
        const tail = [
          { type: "system", subtype: "compact_boundary", compactMetadata: { preservedSegment: { headUuid: "kept", tailUuid: "kept" } } },
          { type: "assistant", message: { model: "claude", usage: { input_tokens: 8765 }, content: [{ type: "tool_use", id: "new", name: "Read", input: { file_path: "new.ts" } }] } },
          { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "new", content: "decision_000000000003" }] } },
        ];
        await append(tail);
        const updated = await take();
        assert.equal("tokens" in updated.context && updated.context.tokens, 8765);
        assert.deepEqual("opens" in updated.window && updated.window.opens.map(({ id, resident }) => [id, resident]), [["old.ts", false], ["kept.ts", true], ["new.ts", true]]);
        assert.equal("compactions" in updated.window && updated.window.compactions, 1);
        assert.ok(updated.bytes < 128 * 1024, `append after restart fetched ${updated.bytes} bytes`);
        const freshHome = mkdtempSync(path.join(tmpdir(), "transcript-full-"));
        const fresh = pageReads({ storytree, transcriptCacheHome: freshHome });
        try {
          const [expected] = await fresh.contextReadings(project, ["session"]);
          assert.deepEqual("composition" in updated.context && updated.context.composition, expected && "composition" in expected && expected.composition);
        } finally { await fresh.close(); rmSync(freshHome, { recursive: true, force: true }); }
      } finally { await counted.close(); await store.close(); }
    });
  } finally { rmSync(cacheHome, { recursive: true, force: true }); }
});

test("3.10 a Codex session's kept records survive a torn or unreadable checkpoint and a store holding less, and retention retires them for the kept reading", { timeout: 120_000 }, async (t) => {
  const project = uniqueProjectName();
  const cacheHome = mkdtempSync(path.join(tmpdir(), "transcript-cache-"));
  try {
    await withApp([project], async ({ storytree, log }) => {
      await storytree.openProject(project);
      const tokens = (input: number) => ({ type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 1 }, model_context_window: 258_400 } } });
      let cursor = 0;
      const append = async (added: unknown[]) => {
        await log.transcripts.store(project, "codex", added.map((value) => {
          const record = JSON.stringify(value);
          const start = cursor;
          cursor += Buffer.byteLength(record) + 1;
          return { part: "", start, finish: cursor, record };
        }));
      };
      await log.append(project, { session: "codex", source: "hook", kind: "session-started", harness: "codex", transcript: "/remote/rollout.jsonl" });
      await append([{ type: "session_meta", payload: { id: "codex" } }, ...Array.from({ length: 32 }, (_, i) => ({ type: "response_item", payload: { id: i, text: "x".repeat(64 * 1024) } })), tokens(1000)]);
      const store = await countingStore();
      const url = new URL(testServerUrl());
      url.port = String(store.port);
      const counted = await connect({ url: url.href });
      const read = async () => {
        const reads = pageReads({ storytree: counted, transcriptCacheHome: cacheHome });
        const before = store.received();
        try {
          const [context] = await reads.contextReadings(project, ["codex"]);
          return { tokens: context && ("tokens" in context ? context.tokens : context.absent), bytes: store.received() - before };
        } finally { await reads.close(); }
      };
      const checkpoints = () => readdirSync(cacheHome, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => path.join(one.parentPath, one.name));
      try {
        assert.equal((await read()).tokens, 1000);
        const [file] = checkpoints();
        assert.ok(file !== undefined, "the records are kept on disk");

        const lines = readFileSync(file, "utf8").trimEnd().split("\n");
        writeFileSync(file, `${lines.join("\n")}\n{"from":12,"fini\n${lines.at(-1)}\n`);
        await append([tokens(2000)]);
        const torn = await read();
        t.diagnostic(`server bytes after a torn checkpoint: ${torn.bytes}`);
        assert.deepEqual(torn.tokens, 2000);
        assert.ok(torn.bytes < 128 * 1024, `a torn checkpoint fetched ${torn.bytes} bytes`);
        for (const line of readFileSync(file, "utf8").trimEnd().split("\n")) JSON.parse(line);

        writeFileSync(file, "not a checkpoint");
        assert.equal((await read()).tokens, 2000, "an unreadable checkpoint is fetched again whole");

        await activityQuery("DELETE FROM transcript_records WHERE project = $1", [project]);
        cursor = 0;
        await append([{ type: "session_meta", payload: { id: "codex" } }, tokens(3000)]);
        assert.equal((await read()).tokens, 3000);

        await activityQuery("UPDATE transcript_records SET at = at - $2 * interval '1 millisecond' WHERE project = $1", [project, RETAIN_MS + 60_000]);
        await pruneTranscripts(log);
        assert.equal((await read()).tokens, 3000);
        assert.deepEqual(checkpoints(), []);
      } finally { await counted.close(); await store.close(); }
    });
  } finally { rmSync(cacheHome, { recursive: true, force: true }); }
});

function stable<T extends { at: string }>(value: T): Omit<T, "at"> {
  const { at: _at, ...rest } = value;
  return rest;
}

interface App {
  storytree: Storytree;
  log: ActivityLog;
  reads: PageReads;
}

test("3.11 the page's survey reads the folders this machine imports for the project on show, and no other machine's or project's; a name that is not a project is refused", async () => {
  const [shown, other, missing] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  const home = mkdtempSync(path.join(tmpdir(), "app-imports-"));
  const url = testServerUrl();
  const storytree = await connect({ url });
  const reads = pageReads({ storytree, home });
  try {
    await storytree.openProject(shown);
    await storytree.openProject(other);
    const here = machineOf(home);
    const shop = { project: shown, machine: here.id, machineName: here.name, folder: path.join(home, "shop"), repository: "https://github.com/shop/shop.git" };
    await recordImport(storytree, shop);
    await recordImport(storytree, { ...shop, machine: "another-machine", machineName: "box", folder: path.join(home, "elsewhere") });
    await recordImport(storytree, { ...shop, project: other, folder: path.join(home, "other") });
    assert.deepEqual(await reads.projectImports(shown), [{ folder: path.join(home, "shop"), repository: "https://github.com/shop/shop.git" }]);
    await assert.rejects(reads.projectImports(missing), new RegExp(`there is no project called "${missing}"`));
  } finally {
    await reads.close();
    await storytree.close();
    await dropLibraries([shown, other, missing]);
    rmSync(home, { recursive: true, force: true });
  }
});

test("forest 7.13 · the page can ask the app for the machines store's hostname-to-short-name names, so the sessions list names each session's machine by its short name", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "app-machines-"));
  const [host, bare] = [`host-${randomBytes(4).toString("hex")}`, `host-${randomBytes(4).toString("hex")}`];
  const name = `m-${randomBytes(4).toString("hex")}`;
  const url = testServerUrl();
  const storytree = await connect({ url });
  const reads = pageReads({ storytree, home });
  try {
    await nameThisMachine(storytree, name, { home, host });
    const names = await reads.machineNames();
    assert.equal(names[host], name, "a named machine's hostname answers its short name");
    assert.equal(names[bare], undefined, "a hostname with no name is absent, so the view falls back to the hostname");
  } finally {
    await reads.close();
    await storytree.close();
    await removeTemp(home);
  }
});

async function withApp(projects: readonly string[], body: (app: App) => Promise<void>): Promise<void> {
  const url = testServerUrl();
  const storytree = await connect({ url });
  const log = await openActivityLog(url);
  const reads = pageReads({ storytree });
  try {
    await body({ storytree, log, reads });
  } finally {
    await reads.close();
    await log.close();
    await storytree.close();
    await dropLibraries(projects);
  }
}

async function activityQuery(text: string, values: unknown[]): Promise<void> {
  const url = new URL(testServerUrl());
  url.pathname = `/${ACTIVITY_DATABASE}`;
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  try {
    await client.query(text, values);
  } finally {
    await client.end();
  }
}

function testServerUrl(): string {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined || url === "") {
    throw new Error("STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres.");
  }
  return url;
}

function uniqueProjectName(): string {
  return `t-${randomBytes(4).toString("hex")}`;
}

async function dropLibraries(projects: readonly string[]): Promise<void> {
  await dropTestDatabases(projects.map((name) => `storytree_${name}`));
}
