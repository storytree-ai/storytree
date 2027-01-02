import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { connect, useStoryKinds, type NewLine } from "@storytree/library";
import { waitUntil } from "@storytree/test-waits";
import { openActivityLog } from "../activity/index.js";
import { readContext } from "../session-measurement/context/index.js";
import { claim, release, releaseFor } from "../claims/index.js";
import { frictionParts } from "@storytree/friction/closing";
import { readSettings, setSetting } from "@storytree/project-and-caller";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { hookFailures } from "./failures.js";
import { recorded, runHook, storytreeHome, projectFolder, addedContext, prompted, useHookBuild } from "../testing/hook-world.js";

useHookBuild();

const GUARDED = { STORYTREE_TEST_GUARD_MS: "60000" };

test("3.7 at each prompt, every matching project definition is added for the agent: whole words in any case or plural, longest first, each once a session, meanings cut to 200 characters, by names only one definition answers to; a harness's own notice or an agent's message gets none, and with storytree stopped nothing is printed", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(project);
    const define = (term: string, meaning: string) => library.defineTerm({ term, meaning });
    const claim = await define("Claim", "Holding a capability while you build it.\nA second agent is refused.");
    const quiet = await define("Quiet time", "How long a session may say nothing before it reads as idle.");
    await define("Id", "Too short to look for.");
    const frontMeaning = "A decision that is the way into a story's knowledge. ".repeat(5);
    const front = await define("Front cover", frontMeaning);
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project);
      const home = storytreeHome(dir, true);
      const ask = async (harness: "claude-code" | "codex", prompt: string, session: string, where = home) => {
        const ran = await runHook(harness, prompted(harness, folder, prompt, `${project}-${session}`), where, [], GUARDED);
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" }, prompt);
        return addedContext(ran);
      };
      const why = (session: string, what?: string) => `${what === undefined ? "" : `${what}; `}hook failures: ${JSON.stringify(hookFailures(home, `${project}-${session}`))}`;

      const prompt = "Who holds the CLAIMS on the email form, and has its quiet-time passed? Give me the id, and skip the claimant.";
      assert.equal(
        await ask("claude-code", prompt, "cc-1"),
        [
          "[storytree] Definitions from this project's library for terms in this prompt (open an artifact by its id to read all of it):",
          `- Quiet time (${quiet.id}): How long a session may say nothing before it reads as idle.`,
          `- Claim (${claim.id}): Holding a capability while you build it.`,
        ].join("\n"),
        why("cc-1"),
      );
      assert.equal(await ask("claude-code", prompt, "cc-1"), undefined, "each once a session");
      assert.match((await ask("claude-code", prompt, "cc-2")) ?? "", /Quiet time/, why("cc-2", "and again in another session"));
      assert.equal(await ask("claude-code", `<task-notification>\nthe claim was released</task-notification>`, "cc-3"), undefined, "a harness's own notice");
      const report = `Another Claude session sent a message:\n<agent-message from="a81ff3bf99082a039">\n[Subagent hand-back] The final report of a subagent.\n${prompt}\n</agent-message>`;
      assert.equal(await ask("claude-code", report, "cc-5"), undefined, "a subagent's report");

      await define("Review/Ledger", "Where a review's findings are kept.");
      await define("Review/Ledger", "The ledger's second meaning.");
      const brief = await define("Review/Brief", "What a reviewer is handed.");
      assert.equal(
        await ask("claude-code", "Read the review for the claim, and the Review/Ledger", "cc-6"),
        [
          "[storytree] Definitions from this project's library for terms in this prompt (open an artifact by its id to read all of it):",
          `- Claim (${claim.id}): Holding a capability while you build it.`,
        ].join("\n"),
        why("cc-6", "a name two definitions answer to brings in neither"),
      );
      assert.match((await ask("claude-code", "Quoting the Review/Brief", "cc-7")) ?? "", new RegExp(`\\(${brief.id}\\)`), why("cc-7", "a name only one answers to"));
      assert.equal(await ask("claude-code", prompt, "cc-4", storytreeHome(path.join(dir, "stopped"), false)), undefined, "storytree stopped");

      for (const term of ["Arc", "Story", "Capability", "Contract", "Increment"]) await define(term, `The ${term.toLowerCase()}.`);
      const named = await ask("codex", "Each arc, story, capability, contract, increment and front cover", "cx-1");
      assert.deepEqual(
        named?.split("\n").slice(1).map((line) => line.split(" (")[0]),
        ["- Front cover", "- Capability", "- Increment", "- Contract", "- Story", "- Arc"],
        why("cx-1", "every matching definition, the longest terms first"),
      );
      assert.equal(named?.split("\n")[1], `- Front cover (${front.id}): ${frontMeaning.slice(0, 199)}…`, why("cx-1", "meanings cut to 200 characters"));
      assert.equal(await ask("codex", "Each arc, story, capability, contract, increment and front cover", "cx-1"), undefined, "all six remembered for the session");
    });
  } finally {
    await storytree.close();
    await dropTestProjects([project]);
  }
});

test("3.58 at each prompt, a session whose claims lapsed without its asking (the session manager released them, or another session took them over, between its own resumed turns) is told which work, when, why, and the claim that takes it again or who took it; one that claimed since, or released the work itself, is told nothing", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = (await library.addStory({ title: "Viewer" })).id;
    const page = (await library.addCapability({ title: "Stats page", story })).id;
    const arc = await workRecords(library).createArc({ title: "Stats", intent: "A stats page", endState: "Stats shown", stories: [story] });
    const work = (await workRecords(library).addIncrement({ arc: arc.id, title: "stats page", objective: "stats page", body: "stats page", capabilities: [page] })).id;
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project);
      const home = storytreeHome(dir, true);
      const session = `${project}-lapsed`;
      const as = { log, library, project, session, harness: "claude-code", folder };
      const ask = async () => {
        const ran = await runHook("claude-code", prompted("claude-code", folder, "carry on", session), home, [], { ...GUARDED, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return addedContext(ran);
      };

      assert.equal((await claim(as, work, "driving the stats page")).ok, true);
      assert.equal((await claim(as, page, "the stats page itself")).ok, true);
      assert.equal(await ask(), undefined, "nothing lapsed while it holds its work");

      await log.append(project, { session, harness: "claude-code", source: "hook", folder, kind: "session-ended", reason: "other" });
      assert.equal(await ask(), undefined, "the resumed turn still holds its work, so nothing lapsed");

      const lapse = () => releaseFor({ ...as, session: `${project}-manager`, quietMs: 0 }, work, session, "quiet for an hour");
      assert.equal((await lapse()).ok, true);
      const released = (await log.lines(project, { kinds: ["released"], where: { holder: session } })).at(-1)!;
      const told = (await ask()) ?? "";
      assert.match(told, new RegExp(`Your claim on ${work}, with ${page} under it, lapsed at ${released.at}`), "the resumed turn is told what lapsed and when");
      assert.match(told, /the session manager released it \(quiet for an hour\)/, "and why");
      assert.match(told, new RegExp(`storytree workspace claim ${work} ${page} --reason`), "and the claim that takes it again");

      assert.equal((await claim(as, work, "driving it again")).ok, true);
      assert.equal(await ask(), undefined, "claiming again ends the notice");
      assert.equal((await release(as, work)).ok, true);
      assert.equal(await ask(), undefined, "work it released itself did not lapse");

      assert.equal((await claim(as, work, "driving it again")).ok, true);
      await lapse();
      assert.equal((await claim({ ...as, session: `${project}-other` }, work, "taking up the stats page")).ok, true);
      assert.equal(await ask(), undefined, "work another session claimed since is not offered to claim again");

      const next = (await workRecords(library).addIncrement({ arc: arc.id, title: "stats chart", objective: "stats chart", body: "stats chart" })).id;
      assert.equal((await claim(as, next, "driving the stats chart")).ok, true);
      await log.append(project, { session, harness: "claude-code", source: "hook", folder, kind: "session-ended", reason: "other" });
      const taker = `${project}-taker`;
      const taken = await claim({ ...as, session: taker, harness: "codex" }, next, "taking up the stats chart");
      assert.equal(taken.ok && taken.takenOverFrom?.session, session);
      assert.match((await ask()) ?? "", new RegExp(`Your claim on ${next} lapsed at .*: Codex session ${taker} took it over`), "the resumed turn is told who took its work, while the taker holds it");
    });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("3.38 one prompt's definitions past 8 KB are all still added, and file one friction report a session, in the background; a prompt under it files none", { timeout: 150_000 }, async (t) => {
  t.after(useStoryKinds(frictionParts));
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(project);
    const meaning = "A part of the sprawl, defined at length so that forty of them pass eight kilobytes between them. ".repeat(3);
    const terms = Array.from({ length: 80 }, (_, i) => `Sprawl part ${i + 1}`);
    for (const term of terms) await library.defineTerm({ term, meaning });
    await library.defineTerm({ term: "Claim", meaning: "Holding a capability while you build it." });
    const naming = (from: number, to: number) => `Read ${terms.slice(from, to).join(", ")}.`;
    const reports = async () => (await library.list("friction")).filter(({ fields }) => fields.title === "One prompt's definitions passed 8 KB");
    const reportFor = async (session: string) =>
      await waitUntil(async () => {
        const found = (await reports()).filter(({ fields }) => fields.evidence.includes(session));
        return found.length > 0 ? found : undefined;
      }, 10_000, `${session}'s friction report`);
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project);
      const home = storytreeHome(dir, true);
      const ask = async (prompt: string, session: string) =>
        await waitUntil(async () => {
          const ran = await runHook("claude-code", prompted("claude-code", folder, prompt, session), home, [], GUARDED);
          assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" }, prompt);
          return addedContext(ran);
        }, 30_000, `the hook's context for ${session}'s prompt "${prompt.slice(0, 40)}"`);
      const big = `${project}-big`;

      assert.match((await ask("Who holds the claim?", big)) ?? "", /Claim/, "a prompt under 8 KB");
      const added = await ask(naming(0, 40), big);
      assert.equal(added?.split("\n").length, 41, "all forty added, nothing cut");
      assert.ok(Buffer.byteLength(added!) > 8 * 1024);
      const [report, ...more] = await reportFor(big);
      assert.ok(report !== undefined, "the big prompt files a report");
      assert.deepEqual(more, []);
      for (const said of [big, "40 definitions", `${Buffer.byteLength(added!)} bytes`, `"Sprawl part 40"`]) assert.ok(report.fields.evidence.includes(said), `evidence names ${said}: ${report.fields.evidence}`);

      assert.equal((await ask(naming(40, 80), big))?.split("\n").length, 41, "a second big prompt adds all forty too");
      const other = `${project}-other`;
      assert.equal((await ask(naming(0, 40), other))?.split("\n").length, 41);
      assert.equal((await reportFor(other)).length, 1);
      assert.equal((await reportFor(big)).length, 1, "one report a session");
      assert.equal((await reports()).length, 2, "the prompt under 8 KB filed none");
    });
  } finally {
    await storytree.close();
    await dropTestProjects([project]);
  }
});

type Harness = "claude-code" | "codex";

function guidanceTranscript(transcript: string) {
  return (tokens: number, harness: Harness = "claude-code") => writeFileSync(transcript, JSON.stringify(harness === "codex"
    ? { type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: tokens } } } }
    : { type: "assistant", requestId: "request-1", message: { model: "claude-opus-5-5", usage: { input_tokens: 1, cache_read_input_tokens: tokens - 1, cache_creation_input_tokens: 0 } } }) + "\n");
}

function guidanceSession(t: TestContext, { project, folder, home, transcript }: { project: string; folder: string; home: string; transcript: string }) {
  const writeTokens = guidanceTranscript(transcript);
  const start = async (session: string, harness: Harness = "claude-code") => {
    const input = { ...JSON.parse(recorded(harness, "session-start-startup", folder)), session_id: `${project}-${session}`, transcript_path: transcript };
    const ran = await runHook(harness, JSON.stringify(input), home, [], GUARDED);
    assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" });
  };
  const ask = async (session: string, harness: Harness = "claude-code", prompt = "Continue", where = home) => {
    const input = { ...JSON.parse(prompted(harness, folder, prompt, `${project}-${session}`)), transcript_path: transcript };
    const ran = await runHook(harness, JSON.stringify(input), where, [], GUARDED);
    assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" }, "the prompt is never refused");
    const context = addedContext(ran);
    if (context !== undefined) assert.deepEqual(JSON.parse(ran.stdout), { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } }, "only advice, no blocking decision");
    t.diagnostic(`${harness} ${session}: ${context ?? "(no additional context)"}`);
    return context;
  };
  return { writeTokens, start, ask };
}

function adviceNamed(context: string | undefined, tokens: number, guidance: number) {
  assert.match(context ?? "", /hand off/i);
  assert.match(context ?? "", /fresh session/i);
  assert.ok(context?.includes(tokens.toLocaleString("en-US")), "names tokens used");
  assert.ok(context?.includes(guidance.toLocaleString("en-US")), "names current guidance");
}

test("3.81 past context guidance, the Claude Code prompt hook advises handing off and starting fresh once per session; it never refuses a prompt, and Codex or absent readings get no advice", async (t) => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    await library.defineTerm({ term: "Claim", meaning: "Holding a capability while you build it." });
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project);
      const home = storytreeHome(dir, true);
      const transcript = path.join(dir, "session.jsonl");
      const { writeTokens, start, ask } = guidanceSession(t, { project, folder, home, transcript });
      const advice = adviceNamed;

      await t.test("under and at the default add none; past it adds advice once, alongside definitions", async () => {
        const guidance = readSettings(home)["context-guidance"].value;
        await start("default");
        writeTokens(guidance - 1);
        assert.equal(await ask("default"), undefined);
        writeTokens(guidance);
        assert.equal(await ask("default"), undefined);
        writeTokens(guidance + 1);
        await waitUntil(async () => {
          const reading = await readContext(log, project, `${project}-default`, { home });
          return "tokens" in reading && !("absent" in reading.guidance) && reading.guidance.position === "past" ? reading : undefined;
        }, 300_000, "the session's reading past guidance");
        const context = await waitUntil(() => ask("default", "claude-code", "Continue with the claim"), 300_000, "advice past guidance alongside definitions");
        advice(context, guidance + 1, guidance);
        assert.match(context!, /Claim .*Holding a capability/);
        assert.equal(await ask("default", "claude-code", "Continue with the claim"), undefined, "remembered across separate hook processes");
        writeTokens(guidance - 1);
        assert.equal(await ask("default"), undefined);
        writeTokens(guidance + 2);
        assert.equal(await ask("default"), undefined, "crossing again does not repeat advice");
      });
      await t.test("a changed setting is read afresh and a fresh session gets its own advice", async () => {
        setSetting("context-guidance", "123456", home);
        await start("changed");
        writeTokens(123_456);
        assert.equal(await ask("changed"), undefined);
        setSetting("context-guidance", "123455", home);
        advice(await waitUntil(async () => {
          const asked = await ask("changed");
          return /hand off/i.test(asked ?? "") ? asked : undefined;
        }, 300_000, "advice for the changed setting"), 123_456, 123_455);
        assert.equal(await ask("changed"), undefined);
      });
      await t.test("Codex past guidance still gets definitions without advice", async () => {
        writeTokens(900_000, "codex");
        await start("codex", "codex");
        const context = await waitUntil(() => ask("codex", "codex", "Continue with the claim"), 300_000, "Codex definitions without guidance advice");
        assert.match(context ?? "", /Claim .*Holding a capability/);
        assert.doesNotMatch(context!, /hand off|fresh session/i);
      });
      await t.test("no reading, an unreadable transcript, stopped storytree, and unreadable settings add none", async () => {
        writeTokens(900_000);
        const unrecorded = await runHook("claude-code", prompted("claude-code", folder, "Continue", `${project}-unrecorded`), home, [], GUARDED);
        assert.equal(addedContext(unrecorded), undefined);
        await start("missing");
        rmSync(transcript);
        assert.equal(await ask("missing"), undefined);
        writeTokens(900_000);
        assert.equal(await ask("missing", "claude-code", "Continue", storytreeHome(path.join(dir, "stopped"), false)), undefined);
        writeFileSync(path.join(home, "settings.json"), "{ broken");
        assert.equal(await ask("missing"), undefined);
        rmSync(path.join(home, "settings.json"));
        setSetting("context-guidance", "123455", home);
        advice(await waitUntil(async () => {
          const asked = await ask("missing");
          return /hand off/i.test(asked ?? "") ? asked : undefined;
        }, 300_000, "advice once readings and settings are readable again"), 900_000, 123_455);
      });
    });
  } finally {
    await log.close();
    await storytree.close();
    await dropTestProjects([project]);
  }
});

test("3.8 the status line shows what this session holds, how many other agents are working, and a warning when another is editing a file it edited; with storytree stopped it says so, and outside a project it shows nothing", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const emailForm = await library.addCapability({ title: "Email form", story: story.id });
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project);
      const home = storytreeHome(dir, true);
      const status = async (cwd: string, where = home) => {
        const input = JSON.stringify({ hook_event_name: "Status", session_id: "cc-1", cwd, workspace: { current_dir: cwd, project_dir: cwd } });
        const ran = await runHook("statusline", input, where, [], GUARDED);
        assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
        return ran.stdout;
      };
      const write = (line: NewLine) => log.append(project, { folder, ...line });

      await write({ session: "cc-1", harness: "claude-code", source: "hook", kind: "session-started", how: "startup" });
      assert.equal(await status(folder), "storytree · holds nothing · no other agents working");

      await write({ session: "cc-1", harness: "claude-code", source: "tool", kind: "claimed", capability: emailForm.id, reason: "building it" });
      await write({ session: "cc-1", harness: "claude-code", source: "hook", kind: "file-edited", files: [path.join(folder, "src", "signup.ts")] });
      await write({ session: "cx-1", harness: "codex", source: "hook", kind: "file-edited", files: ["src/other.ts"] });
      assert.equal(await status(folder), "storytree · holds 1 · Email form · 1 other agent working");

      await write({ session: "cx-1", harness: "codex", source: "hook", kind: "file-edited", files: ["src/signup.ts"] });
      await write({ session: "cx-2", harness: "codex", source: "hook", kind: "session-started", how: "startup" });
      assert.equal(await status(folder), "storytree · holds 1 · Email form · 2 other agents working · ⚠ src/signup.ts is being edited by Codex too");

      assert.equal(await status(folder, storytreeHome(path.join(dir, "stopped"), false)), "storytree isn't running");
      const outside = path.join(dir, "elsewhere");
      mkdirSync(outside);
      assert.equal(await status(outside, home), "");
    });
  } finally {
    await log.close();
    await storytree.close();
    await dropTestProjects([project]);
  }
});

test("3.48 · the status line shows a held capability whose title holds a terminal escape without its escape byte", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email\u001b]52;c;aGk=\u0007 form", story: story.id });
    await withTempDir(async (dir) => {
      const folder = await projectFolder(dir, project);
      await log.append(project, { folder, session: "cc-1", harness: "claude-code", source: "tool", kind: "claimed", capability: form.id, reason: "building it" });
      const input = JSON.stringify({ hook_event_name: "Status", session_id: "cc-1", cwd: folder, workspace: { current_dir: folder, project_dir: folder } });
      const ran = await runHook("statusline", input, storytreeHome(dir, true), [], GUARDED);
      assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
      assert.match(ran.stdout, /Email\uFFFD\]52;c;aGk=\uFFFD form/);
      assert.doesNotMatch(ran.stdout, /\u001b|\u0007/);
    });
  } finally {
    await log.close();
    await storytree.close();
    await dropTestProjects([project]);
  }
});

test("3.12 recorded Claude Code and Codex hook inputs record on their session the transcript the harness named, the latest one recorded being the session's: a `claude -p` run's transcript under an unrelated project directory, and a session moved into worktree B whose transcript is under folder A's, are read from exactly that path, with no folder searched", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, true);
      const worktreeB = await projectFolder(dir, project);
      const usage = (tokens: number) => `${JSON.stringify({ type: "assistant", requestId: `req_${tokens}`, message: { model: "claude-opus-5-5", usage: { input_tokens: tokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })}
`;
      const transcriptIn = (folder: string, name: string, text: string): string => {
        mkdirSync(folder, { recursive: true });
        const file = path.join(folder, name);
        writeFileSync(file, text);
        return file;
      };
      const hookWith = async (harness: "claude-code" | "codex", name: string, transcript: string, session?: string) => {
        const input = { ...JSON.parse(recorded(harness, name, worktreeB)), transcript_path: transcript, ...(session === undefined ? {} : { session_id: session }) };
        const ran = await runHook(harness, JSON.stringify(input), home, [], GUARDED);
        assert.deepEqual({ code: ran.code, stdout: ran.stdout, stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, name);
      };

      const batch = transcriptIn(path.join(dir, "claude", "projects", "C--elsewhere-main-checkout"), "batch.jsonl", usage(21_000));
      await hookWith("claude-code", "session-start-startup", batch, "batch-session");
      const batchReading = await readContext(log, project, "batch-session");
      assert.deepEqual({ tokens: "tokens" in batchReading ? batchReading.tokens : undefined, source: batchReading.source }, { tokens: 21_000, source: batch });

      const fromA = transcriptIn(path.join(dir, "claude", "projects", "C--work-folder-A"), "moved.jsonl", usage(43_000));
      await hookWith("claude-code", "post-tool-use-bash", fromA, "moved-session");
      const other = transcriptIn(path.join(dir, "claude", "projects", "C--work-folder-B"), "other.jsonl", usage(99_000));
      await hookWith("claude-code", "post-tool-use-write", other, "other-session");
      const moved = await readContext(log, project, "moved-session");
      assert.equal("tokens" in moved && moved.tokens, 43_000);
      assert.equal(moved.source, fromA);

      const later = transcriptIn(path.join(dir, "claude", "projects", "C--work-folder-A"), "later.jsonl", usage(7_000));
      await hookWith("claude-code", "session-end", later, "moved-session");
      assert.equal((await readContext(log, project, "moved-session")).source, later);

      const rollout = transcriptIn(path.join(dir, "codex", "sessions"), "rollout.jsonl", `${JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 12_348 } } } })}
`);
      await hookWith("codex", "post-tool-use-bash", rollout, "codex-session");
      const codex = await waitUntil(async () => {
        const reading = await readContext(log, project, "codex-session");
        if (reading.harness !== undefined) return reading;
        await hookWith("codex", "post-tool-use-bash", rollout, "codex-session");
        return undefined;
      }, 60_000, "the Codex transcript after its queued hook line uploads");
      assert.deepEqual({ harness: codex.harness, tokens: "tokens" in codex ? codex.tokens : undefined, source: codex.source }, { harness: "codex", tokens: 12_348, source: rollout });
    });
  } finally {
    await log.close();
    await dropTestProjects([project]);
  }
});
