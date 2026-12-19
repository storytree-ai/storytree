import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { BEAT_MS, DELIVERY_WAIT_MS, MESSAGES_WAIT_MS, register, USAGE_MS, type Engine, type Input, type Usage } from "./plugin/hooks/storytree.js";
import { FUNCTION_HOOKS, PLUGIN_FOLDER, SESSION_FILE } from "./index.mjs";

type Hook = (engine: Engine, e: Input, next: (e: Input) => Promise<unknown>) => Promise<unknown>;

function fakeHost() {
  const ran: { argv: readonly string[]; cwd?: string }[] = [];
  const answers = new Map<string, { exitCode: number; stdout: string; stderr: string } | "hang" | "reject">();
  const files = new Map<string, string>();
  const read = async (file: string) => {
    const text = files.get(file);
    if (text === undefined) throw new Error(`ENOENT: ${file}`);
    return text;
  };
  const run = async (argv: readonly string[], init?: { cwd?: string }) => {
    ran.push(init?.cwd === undefined ? { argv } : { argv, cwd: init.cwd });
    const answer = answers.get(argv.join(" "));
    if (answer === "hang") return new Promise<never>(() => undefined);
    if (answer === "reject") throw new Error("spawn git ENOENT");
    return answer ?? { exitCode: 1, stdout: "", stderr: "not a repository" };
  };
  return { ran, answers, files, fs: { read }, process: { run } };
}

function loaded(answer: () => Promise<unknown> = async () => ({ content: [] }), after: Engine["clock"]["after"] = (ms, fn) => {
  const timer = setTimeout(fn, ms);
  return { cancel: () => clearTimeout(timer) };
}) {
  const hooks = new Map<string, Hook>();
  register((event, hook) => void hooks.set(event, hook));
  const happened: string[] = [];
  const sent: { server: string; tool: string; args: Record<string, unknown> | undefined }[] = [];
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
  const env = new Map<string, string>();
  const written = new Map<string, string>();
  const host = fakeHost();
  let id = "session-1";
  let usage: Usage = { startedAt: 1_000, context: { window: 200_000 }, rateLimits: [] };
  let now = 5_000;
  const engine: Engine = {
    mcp: {
      call: async (server, tool, args) => {
        happened.push("delivered");
        sent.push({ server, tool, args });
        return answer();
      },
    },
    session: { id: async () => id, cwd: async () => "/work/start", usage: async () => usage },
    clock: {
      now: async () => (now += 1),
      after,
      every: (ms, fn) => {
        const timer = { ms, fn, cancelled: false };
        timers.push(timer);
        return { cancel: () => void (timer.cancelled = true) };
      },
    },
    env: { get: async (name) => env.get(name) },
    fs: { write: async (file, text) => void written.set(file, text), read: host.fs.read },
    process: host.process,
  };
  const raise = async (event: string, e: Input) => {
    const hook = hooks.get(`classic.${event}`);
    assert.ok(hook, `the module hooks classic.${event}`);
    let beneath: Input | undefined;
    await hook(engine, e, async (passed) => {
      happened.push("beneath");
      beneath = passed;
      return {};
    });
    await new Promise((resolve) => setImmediate(resolve));
    return beneath;
  };
  const own = async (event: string, e: Input) => {
    const hook = hooks.get(event);
    assert.ok(hook, `the module hooks ${event}`);
    await hook(engine, e, async () => ({}));
    await new Promise((resolve) => setImmediate(resolve));
  };
  const tick = async () => {
    for (const timer of timers.filter((one) => !one.cancelled)) timer.fn();
    await new Promise((resolve) => setImmediate(resolve));
  };
  const reply = async (event: string, e: Input, beneath: Record<string, unknown> = {}) => {
    const hook = hooks.get(`classic.${event}`);
    assert.ok(hook, `the module hooks classic.${event}`);
    return hook(engine, e, async () => beneath);
  };
  return { raise, reply, own, tick, happened, sent, timers, env, written, ran: host.ran, answers: host.answers, files: host.files, become: (next: string) => void (id = next), measure: (next: Usage) => void (usage = next) };
}

const base = { session_id: "session-1", transcript_path: "/home/dev/.claude/projects/p/session-1.jsonl", cwd: "/work/site", permission_mode: "default" };

test("1.1 · Each recorded classic event reaches the tool server's hook_event tool before the settings hooks beneath it run; a storytree tool's PreToolUse and an unrecorded event are passed on untouched; a failed or slow delivery still runs the hooks beneath", { timeout: 20_000 }, async () => {
  {
    const { raise, happened, sent } = loaded();
    const prompt = { ...base, hook_event_name: "UserPromptSubmit", prompt: "build it" };
    assert.deepEqual(await raise("UserPromptSubmit", prompt), prompt);
    assert.deepEqual(happened, ["delivered", "beneath"]);
    assert.deepEqual(sent, [{ server: "storytree", tool: "hook_event", args: { harness: "claude-code", input: prompt } }]);
  }
  {
    const { raise, sent } = loaded();
    const events: [string, Input][] = [
      ["SessionStart", { ...base, hook_event_name: "SessionStart", source: "startup" }],
      ["PostToolUse", { ...base, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_response: {}, tool_use_id: "toolu_1" }],
      ["PostToolUse", { ...base, hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: "/work/site/a.ts" }, tool_response: {}, tool_use_id: "toolu_2" }],
      ["PostToolUseFailure", { ...base, hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "false" }, tool_use_id: "toolu_3", error: "exit 1" }],
      ["Stop", { ...base, hook_event_name: "Stop", stop_hook_active: false }],
      ["SessionEnd", { ...base, hook_event_name: "SessionEnd", reason: "other" }],
    ];
    for (const [event, e] of events) assert.deepEqual(await raise(event, e), e, event);
    assert.deepEqual(sent.filter((one) => one.tool === "hook_event").map((one) => (one.args?.input as Input).hook_event_name), events.map(([event]) => event));
    assert.deepEqual(sent.filter((one) => one.tool !== "hook_event").map((one) => one.tool), ["heartbeat"], "the SessionStart's start-facts beat, and no other call");
  }
  {
    const { raise, sent } = loaded();
    await raise("SessionStart", { ...base, hook_event_name: "SessionStart", source: "startup" });
    const envelope = { tool: "Bash", tool_use_id: "toolu_4", command: "pnpm test", description: "Run the tests" };
    assert.deepEqual(await raise("PreToolUse", envelope), envelope);
    assert.deepEqual(sent.at(-1)?.args, {
      harness: "claude-code",
      input: { session_id: "session-1", transcript_path: base.transcript_path, cwd: "/work/site", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "pnpm test", description: "Run the tests" }, tool_use_id: "toolu_4" },
    });
  }
  {
    const { raise, happened } = loaded();
    const claim = { tool: "mcp__storytree__claim", tool_use_id: "toolu_5", increment: "increment_1", reason: "x" };
    assert.deepEqual(await raise("PreToolUse", claim), claim);
    const read = { ...base, hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "/work/site/a.ts" }, tool_response: {}, tool_use_id: "toolu_6" };
    assert.deepEqual(await raise("PostToolUse", read), read);
    assert.deepEqual(happened, ["beneath", "beneath"]);
  }
  {
    const { raise, happened } = loaded(async () => {
      throw new Error("no tool hook_event on a server named storytree");
    });
    await raise("UserPromptSubmit", { ...base, hook_event_name: "UserPromptSubmit", prompt: "a" });
    assert.deepEqual(happened, ["delivered", "beneath"]);
  }
  {
    const asked: number[] = [];
    const { raise, happened } = loaded(() => new Promise(() => undefined), (ms, fn) => {
      asked.push(ms);
      queueMicrotask(fn);
      return { cancel: () => undefined };
    });
    await raise("UserPromptSubmit", { ...base, hook_event_name: "UserPromptSubmit", prompt: "b" });
    assert.deepEqual(happened, ["delivered", "beneath"]);
    assert.deepEqual(asked, [DELIVERY_WAIT_MS], "the chain waits no longer than the delivery's bound");
  }
});

test("1.2 · From session.start the mod beats on its own timer for the session's current id, writes that id where STORYTREE_SESSION_FILE names, and at session.end reports the end; a /clear beats on under the new id, and a failed beat never fails the chain", async () => {
  const { own, tick, sent, timers, env, written, become } = loaded();
  const beats = () => sent.filter((one) => one.tool === "heartbeat").map((one) => one.args);
  env.set(SESSION_FILE, "/lanes/lane.session");
  await own("session.start", { cwd: "/work/start" });
  assert.deepEqual(written, new Map([["/lanes/lane.session", "session-1\n"]]), "its id, where the lane's runner reads it");
  assert.deepEqual(beats(), [{ session: "session-1", cwd: "/work/start" }], "a beat at once");
  assert.deepEqual(timers.filter((one) => one.ms === BEAT_MS).length, 1, "then one on the engine's timer, whatever the session does");
  await tick();
  await tick();
  assert.equal(beats().length, 3);

  await own("session.end", { reason: "clear", sessionId: "session-1" });
  assert.deepEqual(beats().at(-1), { session: "session-1", cwd: "/work/start", ended: true });
  become("session-2");
  await tick();
  assert.deepEqual(beats().at(-1), { session: "session-2", cwd: "/work/start" });

  await own("session.end", { reason: "prompt_input_exit", sessionId: "session-2" });
  assert.deepEqual(beats().at(-1), { session: "session-2", cwd: "/work/start", ended: true });
  const count = beats().length;
  await tick();
  assert.equal(beats().length, count);

  const again = loaded(async () => {
    throw new Error("no tool heartbeat on a server named storytree");
  });
  await again.own("session.start", { cwd: "/work/start" });
  await again.own("session.start", { cwd: "/work/start" });
  await again.tick();
  assert.equal(again.timers.filter((one) => !one.cancelled && one.ms === BEAT_MS).length, 1);
  assert.equal(again.written.size, 0);
});

test("1.3 · In a pool lane (STORYTREE_LANE_RUN set) the mod beats as a lane, adds the steers waiting for it to each tool call's result as added context, and at its turn's end keeps the turn going with a waiting follow-up; outside a lane, or with nothing waiting, it asks nothing or leaves the answer as it was", async () => {
  let waiting = "";
  const lane = loaded(async () => ({ content: [{ type: "text", text: waiting }] }));
  lane.env.set("STORYTREE_LANE_RUN", "lane-1");
  await lane.own("session.start", { cwd: "/work/start" });
  assert.deepEqual(lane.sent.find((one) => one.tool === "heartbeat")?.args, { session: "session-1", cwd: "/work/start", lane: true }, "a lane's beat says it is a lane");

  const asked = () => {
    const { before, ...rest } = lane.sent.at(-1)?.args ?? {};
    assert.equal(lane.sent.at(-1)?.tool, "lane_messages");
    assert.ok(typeof before === "number" && before >= 5_000 + MESSAGES_WAIT_MS, "the lane's deadline, by its clock");
    return rest;
  };
  const read = { ...base, session_id: "lane-session", hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "/work/site/a.ts" }, tool_response: {}, tool_use_id: "toolu_7" };
  assert.deepEqual(await lane.reply("PostToolUse", read, { additionalContext: ["beneath said"] }), { additionalContext: ["beneath said"] }, "nothing waiting: the answer as it was");
  assert.deepEqual(asked(), { session: "lane-session", cwd: "/work/site", at: "tool" });
  waiting = "Message to this lane: use the SES client.";
  assert.deepEqual(await lane.reply("PostToolUse", read, { additionalContext: ["beneath said"] }), { additionalContext: ["beneath said", waiting] }, "a steer joins the tool's result");
  const failed = { ...base, hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "false" }, tool_use_id: "toolu_8", error: "exit 1" };
  assert.deepEqual(await lane.reply("PostToolUseFailure", failed), { additionalContext: [waiting] }, "and a failed one's");

  waiting = "Follow-up for this lane: then write the docs.";
  assert.deepEqual(await lane.reply("Stop", { ...base, hook_event_name: "Stop", stop_hook_active: false }), { block: waiting }, "a follow-up keeps the turn going");
  assert.deepEqual(asked(), { session: "session-1", cwd: "/work/site", at: "stop" });
  waiting = "";
  assert.deepEqual(await lane.reply("Stop", { ...base, hook_event_name: "Stop", stop_hook_active: true }), {}, "nothing waiting: the turn ends");

  const slow = loaded(() => new Promise(() => undefined), (_ms, fn) => {
    queueMicrotask(fn);
    return { cancel: () => undefined };
  });
  slow.env.set("STORYTREE_LANE_RUN", "lane-1");
  assert.deepEqual(await slow.reply("PostToolUse", read, { additionalContext: ["beneath said"] }), { additionalContext: ["beneath said"] });
  assert.deepEqual(await slow.reply("Stop", { ...base, hook_event_name: "Stop", stop_hook_active: false }), {});

  const unread = loaded(async () => ({ content: [{ type: "text", text: "a steer" }] }));
  unread.env.get = () => {
    throw new Error("no environment");
  };
  assert.deepEqual(await unread.reply("PostToolUse", read), {});
  assert.deepEqual(unread.sent.filter((one) => one.tool === "lane_messages"), []);

  const own = loaded();
  await own.own("session.start", { cwd: "/work/start" });
  await own.reply("PostToolUse", read);
  await own.reply("Stop", { ...base, hook_event_name: "Stop", stop_hook_active: false });
  assert.deepEqual(own.sent.filter((one) => one.tool === "lane_messages"), []);
  assert.deepEqual(own.sent.find((one) => one.tool === "heartbeat")?.args, { session: "session-1", cwd: "/work/start" });
});

test("1.4 · A prompt carrying a routine fire payload that names an increment tags every later beat with that increment, in a lane or not; a prompt or payload naming none, an id outside the payload, or a malformed id leaves the beats untagged", async () => {
  const fire = (text: string) => `<routine-fire-payload>\n{"text":"${text}"}\n</routine-fire-payload>`;
  const prompt = (text: string) => ({ ...base, hook_event_name: "UserPromptSubmit", prompt: text });
  const beatsOf = (sent: { tool: string; args: Record<string, unknown> | undefined }[]) => sent.filter((one) => one.tool === "heartbeat").map((one) => one.args);

  const fresh = loaded();
  await fresh.own("session.start", { cwd: "/work/start" });
  assert.deepEqual(beatsOf(fresh.sent), [{ session: "session-1", cwd: "/work/start" }], "before any prompt, no increment key");
  await fresh.raise("UserPromptSubmit", prompt(`Start. ${fire("increment_0123456789ab")}`));
  await fresh.tick();
  assert.deepEqual(beatsOf(fresh.sent).at(-1), { session: "session-1", cwd: "/work/start", increment: "increment_0123456789ab" }, "a timer beat after the prompt names the increment");
  await fresh.tick();
  assert.deepEqual(beatsOf(fresh.sent).at(-1), { session: "session-1", cwd: "/work/start", increment: "increment_0123456789ab" }, "and every beat after it");
  await fresh.raise("UserPromptSubmit", prompt("carry on"));
  await fresh.tick();
  assert.deepEqual(beatsOf(fresh.sent).at(-1), { session: "session-1", cwd: "/work/start", increment: "increment_0123456789ab" }, "a later prompt naming none leaves the tag as it was");
  await fresh.own("session.end", { reason: "prompt_input_exit", sessionId: "session-1" });
  assert.deepEqual(beatsOf(fresh.sent).at(-1), { session: "session-1", cwd: "/work/start", ended: true, increment: "increment_0123456789ab" }, "the end's beat too");

  const lane = loaded();
  lane.env.set("STORYTREE_LANE_RUN", "lane-1");
  await lane.own("session.start", { cwd: "/work/start" });
  assert.deepEqual(beatsOf(lane.sent).at(-1), { session: "session-1", cwd: "/work/start", lane: true });
  await lane.raise("UserPromptSubmit", prompt(fire("increment_fedcba987654")));
  await lane.tick();
  assert.deepEqual(beatsOf(lane.sent).at(-1), { session: "session-1", cwd: "/work/start", lane: true, increment: "increment_fedcba987654" }, "a lane's beat carries both");

  const untagged = [
    ["a prompt naming none", "build it"],
    ["a payload naming none", fire("hello there")],
    ["an increment named outside the payload", "please look at increment_0123456789ab"],
    ["an id one character short", fire("increment_0123456789a")],
    ["an id that is not hex", fire("increment_zzzzzzzzzzzz")],
  ] as const;
  for (const [why, text] of untagged) {
    const one = loaded();
    await one.own("session.start", { cwd: "/work/start" });
    await one.raise("UserPromptSubmit", prompt(text));
    await one.tick();
    assert.deepEqual(beatsOf(one.sent).at(-1), { session: "session-1", cwd: "/work/start" }, why);
  }

  const both = loaded();
  await both.own("session.start", { cwd: "/work/start" });
  await both.raise("UserPromptSubmit", prompt(`see increment_aaaaaaaaaaaa. ${fire("increment_bbbbbbbbbbbb")}`));
  await both.tick();
  assert.deepEqual(beatsOf(both.sent).at(-1), { session: "session-1", cwd: "/work/start", increment: "increment_bbbbbbbbbbbb" }, "the payload's increment, not another named beside it");
});

const turn = (turnId: string, reason: string, extra: Input = {}): Input => ({ answer: "", durationMs: 10, isAborted: reason === "aborted", turnId, reason, ...extra });

const GIT_PATH = "git rev-parse --path-format=absolute --git-path storytree-session-start/session-1.json";
const RECORD = "/work/site/.git/storytree-session-start/session-1.json";
const startEvent = { ...base, hook_event_name: "SessionStart", source: "startup" };

function started(sent: { tool: string; args: Record<string, unknown> | undefined }[]) {
  const beats = sent.filter((one) => one.tool === "heartbeat");
  assert.equal(beats.length, 1, "one beat after the SessionStart hooks");
  return beats[0]?.args;
}

test("1.5 · After the SessionStart hooks beneath it have run, the mod sends one beat whose started carries the head commit, the hook's recorded outcome and the library's reachability, each left out when it cannot be read; the hook's own result is returned and the start is not held up", { timeout: 20_000 }, async () => {
  {
    const { reply, sent, happened, ran, answers, files } = loaded();
    answers.set("git rev-parse HEAD", { exitCode: 0, stdout: "4f2a9c1d\n", stderr: "" });
    answers.set(GIT_PATH, { exitCode: 0, stdout: `${RECORD}\n`, stderr: "" });
    files.set(RECORD, JSON.stringify({ ok: false, error: "pnpm install failed (exit 1)", library: { reachable: false, error: "storytree settings set library failed (exit 3)" } }));
    assert.deepEqual(await reply("SessionStart", startEvent, { hookSpecificOutput: "beneath" }), { hookSpecificOutput: "beneath" }, "the hook's own result");
    await new Promise((resolve) => setImmediate(resolve));
    const args = started(sent);
    assert.equal(args?.session, "session-1");
    assert.deepEqual(args?.started, {
      head: "4f2a9c1d",
      hook: { ok: false, error: "pnpm install failed (exit 1)" },
      library: { reachable: false, error: "storytree settings set library failed (exit 3)" },
    });
    assert.deepEqual(ran.map((one) => [one.argv.join(" "), one.cwd]).sort(), [["git rev-parse HEAD", "/work/site"], [GIT_PATH, "/work/site"]].sort());
    assert.deepEqual(happened, ["delivered", "delivered"], "the start event, then the beat");
  }
  {
    const { raise, sent, happened, answers, files } = loaded();
    answers.set("git rev-parse HEAD", { exitCode: 0, stdout: "abc123\n", stderr: "" });
    answers.set(GIT_PATH, { exitCode: 0, stdout: `${RECORD}\n`, stderr: "" });
    files.set(RECORD, JSON.stringify({ ok: true, library: { reachable: true } }));
    await raise("SessionStart", startEvent);
    assert.deepEqual(started(sent)?.started, { head: "abc123", hook: { ok: true }, library: { reachable: true } });
    assert.deepEqual(happened, ["delivered", "beneath", "delivered"], "the beat follows the hooks beneath");
  }
  {
    const { raise, sent, answers } = loaded();
    answers.set("git rev-parse HEAD", { exitCode: 0, stdout: "abc123\n", stderr: "" });
    answers.set(GIT_PATH, { exitCode: 0, stdout: `${RECORD}\n`, stderr: "" });
    await raise("SessionStart", startEvent);
    assert.deepEqual(started(sent)?.started, { head: "abc123" }, "no record: hook and library left out");
  }
  {
    const { raise, sent, answers, files } = loaded();
    answers.set("git rev-parse HEAD", { exitCode: 128, stdout: "fatal: not a git repository\n", stderr: "" });
    answers.set(GIT_PATH, { exitCode: 0, stdout: `${RECORD}\n`, stderr: "" });
    files.set(RECORD, JSON.stringify({ ok: true }));
    await raise("SessionStart", startEvent);
    assert.deepEqual(started(sent)?.started, { hook: { ok: true } }, "a failed git: no head, and no library the record does not name");
  }
});

test("1.5 · A fact the mod cannot read (git failing, rejecting or printing nothing; a record missing, not JSON or of the wrong shape) is left out, the beat carries no started when none is readable, a lane's start beat says it is a lane, and a git that never answers does not hold up the start", { timeout: 20_000 }, async () => {
  {
    const { raise, sent, answers, files } = loaded();
    answers.set("git rev-parse HEAD", "reject");
    answers.set(GIT_PATH, { exitCode: 0, stdout: `${RECORD}\n`, stderr: "" });
    files.set(RECORD, JSON.stringify({ ok: true, library: { reachable: true } }));
    await raise("SessionStart", startEvent);
    assert.deepEqual(started(sent)?.started, { hook: { ok: true }, library: { reachable: true } }, "a git that cannot run: no head, the outcome still read");
  }
  {
    const { raise, sent, answers } = loaded();
    answers.set("git rev-parse HEAD", { exitCode: 0, stdout: "abc123\n", stderr: "" });
    answers.set(GIT_PATH, "reject");
    await raise("SessionStart", startEvent);
    assert.deepEqual(started(sent)?.started, { head: "abc123" }, "the record's path unreadable: no outcome");
  }
  for (const [why, text] of [["not JSON", "{not json"], ["an ok that is no boolean", JSON.stringify({ ok: "yes", library: { reachable: "yes" } })]] as const) {
    const { raise, sent, answers, files } = loaded();
    answers.set("git rev-parse HEAD", { exitCode: 0, stdout: "abc123\n", stderr: "" });
    answers.set(GIT_PATH, { exitCode: 0, stdout: `${RECORD}\n`, stderr: "" });
    files.set(RECORD, text);
    await raise("SessionStart", startEvent);
    assert.deepEqual(started(sent)?.started, { head: "abc123" }, `a record that is ${why}: hook and library left out, never guessed`);
  }
  for (const [why, head, path] of [
    ["both git calls failing", { exitCode: 1, stdout: "", stderr: "x" }, { exitCode: 1, stdout: "", stderr: "x" }],
    ["both git calls printing nothing", { exitCode: 0, stdout: "\n", stderr: "" }, { exitCode: 0, stdout: "", stderr: "" }],
    ["both git calls rejecting", "reject", "reject"],
    ["no record where git points", { exitCode: 1, stdout: "", stderr: "x" }, { exitCode: 0, stdout: `${RECORD}\n`, stderr: "" }],
  ] as const) {
    const { raise, sent, answers } = loaded();
    answers.set("git rev-parse HEAD", head);
    answers.set(GIT_PATH, path);
    await raise("SessionStart", startEvent);
    const args = started(sent);
    assert.equal(args?.session, "session-1", `${why}: the beat is still sent`);
    assert.equal(Object.hasOwn(args ?? {}, "started"), false, `${why}: no fact readable, so no started at all`);
  }
  for (const lane of [true, false]) {
    const { raise, sent, env, answers } = loaded();
    if (lane) env.set("STORYTREE_LANE_RUN", "lane-1");
    answers.set("git rev-parse HEAD", { exitCode: 0, stdout: "abc123\n", stderr: "" });
    await raise("SessionStart", startEvent);
    const args = started(sent);
    assert.equal(args?.lane, lane ? true : undefined, lane ? "a lane's start beat says it is a lane" : "outside a lane, no lane mark");
    assert.equal(Object.hasOwn(args ?? {}, "lane"), lane);
  }
  {
    const { reply, sent, answers } = loaded();
    answers.set("git rev-parse HEAD", "hang");
    answers.set(GIT_PATH, "hang");
    assert.deepEqual(await reply("SessionStart", startEvent, { hookSpecificOutput: "beneath" }), { hookSpecificOutput: "beneath" });
    assert.deepEqual(sent.filter((one) => one.tool === "heartbeat"), [], "the start did not wait for its facts");
  }
});

test("3.1 · At each main-loop turn's end, and each minute while a turn runs when a figure moved, the session's usage reaches hook_event; an idle or ended session sends none", async () => {
  const { own, tick, sent, timers, measure } = loaded();
  const reports = () => sent.filter((one) => one.tool === "hook_event").map((one) => one.args?.input as Input);
  await own("session.start", { cwd: "/work/start" });
  assert.deepEqual(timers.map((one) => one.ms), [BEAT_MS, USAGE_MS], "the usage is looked at on the engine's timer");
  const figures: Usage = { startedAt: 1_000, context: { tokens: 50_000, window: 200_000, percent: 25 }, rateLimits: [{ kind: "five_hour", percentUsed: 12.5, resetsAt: "2026-10-17T09:00:00.000Z" }], cost: { usd: 0.42 } };
  measure(figures);

  await own("turn.complete", turn("turn-1", "answer"));
  const [first] = reports();
  assert.deepEqual({ ...first, measured_at: 0 }, { session_id: "session-1", cwd: "/work/start", measured_at: 0, usage: { context: figures.context, rateLimits: figures.rateLimits, cost: figures.cost },
    hook_event_name: "TurnComplete", turn_id: "turn-1", reason: "answer" });

  await tick();
  assert.equal(reports().length, 1, "an idle session sends none");
  measure({ ...figures, context: { tokens: 90_000, window: 200_000, percent: 45 } });
  await tick();
  assert.equal(reports().length, 2);
  assert.equal(reports()[1]?.hook_event_name, "UsageMeasured");
  assert.deepEqual((reports()[1]?.usage as Usage).context, { tokens: 90_000, window: 200_000, percent: 45 });
  assert.notEqual(reports()[1]?.measured_at, first?.measured_at, "each measurement is its own event");
  await tick();
  assert.equal(reports().length, 2);

  await own("session.end", { reason: "prompt_input_exit", sessionId: "session-1" });
  measure({ ...figures, cost: { usd: 9 } });
  await tick();
  assert.equal(reports().length, 2, "an ended session sends none");
});

test("3.2 · A main-loop turn ended by an API error or a refusal is reported with its reason; an answered or interrupted one as usage alone, and a subagent's turn sends nothing of its own", async () => {
  const { own, sent } = loaded();
  const reports = () => sent.filter((one) => one.tool === "hook_event").map((one) => one.args?.input as Input);
  const end = (e: Input) => own("turn.complete", e);
  await end(turn("t-error", "error"));
  await end(turn("t-refusal", "refusal", { refusal: { explanation: "no" } }));
  await end(turn("t-aborted", "aborted"));
  await end(turn("t-sub", "error", { agentId: "agent-1" }));
  assert.deepEqual(reports().map((one) => [one.hook_event_name, one.turn_id, one.reason]), [["TurnComplete", "t-error", "error"], ["TurnComplete", "t-refusal", "refusal"], ["TurnComplete", "t-aborted", "aborted"]]);
});

test("2.1 · The mod names a plugin folder Claude Code accepts: its manifest, and hooks.json naming the hooks module that exports register", async () => {
  const manifest = JSON.parse(readFileSync(path.join(PLUGIN_FOLDER, ".claude-plugin", "plugin.json"), "utf8")) as { name: string };
  assert.equal(manifest.name, "storytree");
  const hooks = JSON.parse(readFileSync(path.join(PLUGIN_FOLDER, "hooks", "hooks.json"), "utf8")) as { modules: string[] };
  assert.equal(hooks.modules.length, 1, "one hooks module");
  const module = (await import(pathToFileURL(path.join(PLUGIN_FOLDER, "hooks", hooks.modules[0]!)).href)) as { register?: unknown };
  assert.equal(typeof module.register, "function");
  assert.deepEqual(FUNCTION_HOOKS, { CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: "1" });
});
