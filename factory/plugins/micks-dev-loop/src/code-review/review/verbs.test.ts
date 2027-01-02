import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import type { Library } from "@storytree/library";
import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";
import { PLUGIN_INTERFACE } from "@storytree/plugin-loader/factory";
import type { SessionVerbContext } from "@storytree/session-management/verbs";

import { claim, forgetProjectActivity, openActivityLog, readClaims } from "@storytree/session-management";
import { workRecords } from "@storytree/work-records";

import "../testing/no-host-factory.js";
import { testServerUrl, withLibrary } from "../testing/pg.js";
import { branchCheckout, DIFF, plan, planReturn, savedBrief, sliceReturn } from "../testing/review-fixtures.js";
import { drillChange, LEDGER_DATABASE, openLedger, openReviews, qualityTools, sliceChange, worktreeChange, type Brief } from "../index.js";
import { QUALITY_FAMILIES } from "../verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

function keepRun(dir: string): void {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir");
  mkdirSync(join(common, "storytree", "test-runs"), { recursive: true });
  writeFileSync(join(common, "storytree", "test-runs", `${git("rev-parse", "HEAD")}.jsonl`), `${JSON.stringify({ file: "packages/library/src/notes.test.ts", name: "kept", suites: [], status: "passed" })}\n`);
}

test("15.8 · `quality brief` runs in a worktree whose generic claimed branch was renamed to name the increment read that worktree's change, and another increment's claim is still refused naming its branch", async () => {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-renamed-"));
  const dir = join(root, "repo");
  const worktree = join(root, "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    git(dir, "init", "-q");
    writeFileSync(join(dir, "packages/library/package.json"), JSON.stringify({ name: "@storytree/library" }));
    writeFileSync(join(dir, "packages/library/src/notes.md"), "base\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");

    await withLibrary(async (library, storytree) => {
      const story = await library.addStory({ title: "The library" });
      const arc = await workRecords(library).createArc({ title: "Notes", intent: "Write notes", endState: "Written", stories: [story.id] });
      const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Notes", objective: "Write notes", body: "b", capabilities: [] });
      const other = await workRecords(library).addIncrement({ arc: arc.id, title: "Other", objective: "Other", body: "b", capabilities: [] });
      const id = increment.id.replace(/^increment_/, "");
      git(dir, "worktree", "add", "-q", "-b", "work", worktree, "origin/main");
      writeFileSync(join(worktree, "packages/library/src/notes.md"), "base\nthe renamed branch's change\n");
      git(worktree, "commit", "-qam", "the change");
      const log = await openActivityLog(testServerUrl());
      try {
        for (const [session, held, branch] of [["S", increment.id, "work"], ["T", other.id, "elsewhere"]] as const) {
          assert.equal((await claim({ log, library, project: library.name, session, branch }, held, "notes", { keepBranch: true })).ok, true);
        }
        git(worktree, "branch", "-m", `claude/increment-${id}-x`);
        const context = { folder: worktree, library, project: library.name, session: "person:test", server: storytree, log, claims: () => readClaims(log, library.name) } as unknown as SessionVerbContext;
        const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));

        const brief = await verbs.get("brief")!.act({ increment: increment.id }, context, WORDS);
        savedBrief(brief.text);
        assert.match(brief.text, /\+the renamed branch's change/);
        await assert.rejects(verbs.get("brief")!.act({ increment: other.id }, context, WORDS), /branch elsewhere/);
      } finally {
        await log.close();
        await forgetProjectActivity(storytree, library.name);
      }
    });
  } finally {
    await removeTemp(root);
  }
});

test("15.8 · `quality brief` run from the main checkout with the increment's claim released reads the change of the worktree on the branch carrying the increment's id, not the main checkout's stray file", async () => {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-released-"));
  const dir = join(root, "repo");
  const worktree = join(root, "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    git(dir, "init", "-q");
    writeFileSync(join(dir, "packages/library/package.json"), JSON.stringify({ name: "@storytree/library" }));
    writeFileSync(join(dir, "packages/library/src/notes.md"), "base\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");

    await withLibrary(async (library, storytree) => {
      const story = await library.addStory({ title: "The library" });
      const arc = await workRecords(library).createArc({ title: "Notes", intent: "Write notes", endState: "Written", stories: [story.id] });
      const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Notes", objective: "Write notes", body: "b", capabilities: [] });
      const id = increment.id.replace(/^increment_/, "");
      git(dir, "worktree", "add", "-q", "-b", `claude/increment-${id}-x`, worktree, "origin/main");
      writeFileSync(join(worktree, "packages/library/src/notes.md"), "base\nthe worktree's change\n");
      git(worktree, "commit", "-qam", "the change");
      writeFileSync(join(dir, "packages/library/src/stray.md"), "the main checkout's stray file\n");
      const log = await openActivityLog(testServerUrl());
      try {
        const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree, log, claims: () => readClaims(log, library.name) } as unknown as SessionVerbContext;
        const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));

        const brief = await verbs.get("brief")!.act({ increment: increment.id }, context, WORDS);
        savedBrief(brief.text);
        assert.match(brief.text, /\+the worktree's change/);
        assert.doesNotMatch(brief.text, /stray file/);
      } finally {
        await log.close();
        await forgetProjectActivity(storytree, library.name);
      }
    });
  } finally {
    await removeTemp(root);
  }
});

test("15.8 · `quality brief` run from the main checkout reads the worktree on the branch the door's claims hand it for the increment, though the activity log it was given holds no claim, and another increment's claim from that reader is still refused naming its branch", async () => {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-door-claims-"));
  const dir = join(root, "repo");
  const worktree = join(root, "wt");
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd });
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    git(dir, "init", "-q");
    writeFileSync(join(dir, "packages/library/package.json"), JSON.stringify({ name: "@storytree/library" }));
    writeFileSync(join(dir, "packages/library/src/notes.md"), "base\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");

    await withLibrary(async (library, storytree) => {
      const story = await library.addStory({ title: "The library" });
      const arc = await workRecords(library).createArc({ title: "Notes", intent: "Write notes", endState: "Written", stories: [story.id] });
      const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Notes", objective: "Write notes", body: "b", capabilities: [] });
      const other = await workRecords(library).addIncrement({ arc: arc.id, title: "Other", objective: "Other", body: "b", capabilities: [] });
      git(dir, "worktree", "add", "-q", "-b", "work-the-door-claimed", worktree, "origin/main");
      writeFileSync(join(worktree, "packages/library/src/notes.md"), "base\nthe door's claimed branch's change\n");
      git(worktree, "commit", "-qam", "the change");
      const log = await openActivityLog(testServerUrl());
      try {
        assert.deepEqual(await readClaims(log, library.name), [], "the log the verb is given holds no claim");
        const claims = async () => [{ increment: increment.id, branch: "work-the-door-claimed" }, { increment: other.id, branch: "elsewhere" }];
        const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree, log, claims } as unknown as SessionVerbContext;
        const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));

        const brief = await verbs.get("brief")!.act({ increment: increment.id }, context, WORDS);
        savedBrief(brief.text);
        assert.match(brief.text, /\+the door's claimed branch's change/);
        await assert.rejects(verbs.get("brief")!.act({ increment: other.id }, context, WORDS), /branch elsewhere/);
      } finally {
        await log.close();
        await forgetProjectActivity(storytree, library.name);
      }
    });
  } finally {
    await removeTemp(root);
  }
});

test("15.22 · `quality brief` lists beside the diff the library record the increment's claiming session wrote, with its kind and text, and not one it wrote before claiming the increment", async () => {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-records-"));
  const dir = join(root, "repo");
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    git("init", "-q");
    writeFileSync(join(dir, "packages/library/package.json"), JSON.stringify({ name: "@storytree/library" }));
    writeFileSync(join(dir, "packages/library/src/notes.md"), "base\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-qb", "work");
    writeFileSync(join(dir, "packages/library/src/notes.md"), "base\nthe file beside the record\n");
    git("commit", "-qam", "the change");

    await withLibrary(async (library, storytree) => {
      const story = await library.addStory({ title: "The library" });
      const arc = await workRecords(library).createArc({ title: "Manager", intent: "Sweep", endState: "Swept", stories: [story.id] });
      const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Sweep", objective: "Sweep", body: "b", capabilities: [] });
      const steps = { trigger: "Every two hours.", steps: "Release quiet claims.", surfaces: "The sessions list.", failureModes: "A live claim released." };
      await library.writeKnowledge("process", { title: "An older process", description: "Written before the claim.", statement: "Older.", ...steps }, { actor: "session:S" });
      const log = await openActivityLog(testServerUrl());
      try {
        assert.equal((await claim({ log, library, project: library.name, session: "S", branch: "work" }, increment.id, "sweep", { keepBranch: true })).ok, true);
        const process = await library.writeKnowledge("process", { title: "Manager: sweep stale claims", description: "The two-hourly sweep.", statement: "Release a claim only after its holder is quiet.", ...steps }, { actor: "session:S" });
        const context = { folder: dir, library, project: library.name, session: "person:test", server: storytree, log, claims: () => readClaims(log, library.name) } as unknown as SessionVerbContext;
        const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));

        const { text } = await verbs.get("brief")!.act({ increment: increment.id }, context, WORDS);
        savedBrief(text);
        assert.match(text, /\+the file beside the record/);
        assert.match(text, new RegExp(`${process.id}  process  Manager: sweep stale claims  created\\n    [^\\n]*Release a claim only after its holder is quiet\\.`));
        assert.doesNotMatch(text, /An older process/);
      } finally {
        await log.close();
        await forgetProjectActivity(storytree, library.name);
      }
    });
  } finally {
    await removeTemp(root);
  }
});

test("15.38 · `quality brief` saves its brief and names its return at paths in the temporary folder that differ by session and by checkout, each brief file holding its own checkout's diff, and `quality take` with no --return records the return at its own session's path and refuses one with nothing there, naming that path", async () => {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-paths-"));
  const dir = join(root, "repo");
  const written = new Set<string>();
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    mkdirSync(join(dir, "packages/library/src"), { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "packages/library/package.json"), JSON.stringify({ name: "@storytree/library" }));
    writeFileSync(join(dir, "packages/library/src/notes.md"), "base\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    const checkouts: Record<string, string> = {};
    for (const name of ["first", "second", "drill-a", "drill-b"]) {
      checkouts[name] = join(root, name);
      git(dir, "worktree", "add", "-q", "-b", `change-${name}`, checkouts[name]!, "origin/main");
      writeFileSync(join(checkouts[name]!, "packages/library/src/notes.md"), `base\nthe ${name} checkout's change\n`);
      git(checkouts[name]!, "commit", "-qam", `the ${name} change`);
      keepRun(checkouts[name]!);
    }

    await withLibrary(async (library, storytree) => {
      const story = await library.addStory({ title: "The library" });
      const arc = await workRecords(library).createArc({ title: "Notes", intent: "Write notes", endState: "Written", stories: [story.id] });
      const increment = (await workRecords(library).addIncrement({ arc: arc.id, title: "Notes", objective: "Write notes", body: "b", capabilities: [] })).id;
      const log = await openActivityLog(testServerUrl());
      try {
        const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
        const sessions = ["session:6f0e2b7c-1d4a-4c8e-9b3f-2a5d7e9c1b04", "session:c3a91f58-7e26-4b0d-a8c4-5f1e3d9b6a27"] as const;
        const at = (session: string, folder: string) => ({ folder, library, project: library.name, session, server: storytree, log, claims: () => readClaims(log, library.name) }) as unknown as SessionVerbContext;
        const act = (verb: string, inputs: Record<string, unknown>, context: SessionVerbContext) => verbs.get(verb)!.act({ increment, slice: "code", ...inputs } as never, context, WORDS);
        const brief = async (context: SessionVerbContext, inputs: Record<string, unknown> = {}) => {
          const { text, next } = await act("brief", inputs, context);
          const saved = /Brief saved to (\S+)/.exec(text)?.[1];
          const back = /Return to (\S+)/.exec(text)?.[1];
          assert.ok(saved !== undefined && back !== undefined, `the brief prints where it is saved and where its return goes:\n${text}`);
          written.add(saved).add(back);
          return { saved, back, held: readFileSync(saved, "utf8"), next };
        };
        const inTemp = (file: string) => !relative(tmpdir(), file).startsWith("..") && !isAbsolute(relative(tmpdir(), file));

        const one = await brief(at(sessions[0], checkouts["first"]!));
        const other = await brief(at(sessions[1], checkouts["first"]!));
        const second = await brief(at(sessions[0], checkouts["second"]!));
        const drillA = await brief(at(sessions[0], checkouts["first"]!), { checkout: checkouts["drill-a"] });
        const drillB = await brief(at(sessions[0], checkouts["first"]!), { checkout: checkouts["drill-b"] });

        for (const { saved, back } of [one, other, second, drillA, drillB]) {
          for (const file of [saved, back]) {
            assert.ok(isAbsolute(file) && inTemp(file), `${file} lies in the temporary folder ${tmpdir()}`);
            assert.ok(file.includes(increment.replace(/^increment_/, "")), `${file} names the increment ${increment}`);
            assert.ok(file.includes("code"), `${file} names the slice`);
          }
          assert.notEqual(saved, back);
        }
        assert.notEqual(one.saved, other.saved, "two sessions in one checkout save their briefs apart");
        assert.notEqual(one.back, other.back, "two sessions in one checkout expect their returns apart");
        assert.notEqual(one.saved, second.saved, "one session in two checkouts saves its briefs apart");
        assert.notEqual(one.back, second.back, "one session in two checkouts expects its returns apart");
        assert.notEqual(drillA.saved, drillB.saved, "two --checkout folders save their briefs apart");
        assert.notEqual(drillA.back, drillB.back, "two --checkout folders expect their returns apart");
        assert.equal(one.next?.[0]?.command, `quality take ${increment} --slice code`, "the take the brief names is the code slice's, reading its return from the printed path");
        assert.ok(one.next?.[0]?.why?.includes(one.back), `the take step names the return path ${one.back}`);
        assert.match(one.held, /\+the first checkout's change/);
        assert.match(other.held, /\+the first checkout's change/);
        assert.match(second.held, /\+the second checkout's change/);
        assert.doesNotMatch(second.held, /the first checkout's change/);
        assert.match(drillA.held, /\+the drill-a checkout's change/);
        assert.match(drillB.held, /\+the drill-b checkout's change/);
        assert.doesNotMatch(drillB.held, /the drill-a checkout's change/);

        const again = await brief(at(sessions[0], checkouts["first"]!));
        assert.deepEqual([again.saved, again.back], [one.saved, one.back], "the same session and checkout briefing again use the same paths");
        const review = Number(/Review (\d+) of the code slice/.exec(again.held)?.[1]);
        mkdirSync(dirname(again.back), { recursive: true });
        writeFileSync(again.back, JSON.stringify({ review, checks: [{ check: "out-of-kind", tripped: false, hits: [] }, { check: "unnamed-defect", tripped: false, hits: [] }], contracts: [] }));

        await assert.rejects(act("take", {}, at(sessions[1], checkouts["first"]!)), (error: Error) => {
          assert.ok(error.message.includes(other.back), `the refusal names the other session's return path ${other.back}: ${error.message}`);
          assert.equal(/no return at (\S+?)[:;,.]?\s/.exec(error.message)?.[1], other.back, `the other session looks for its return at its own path, never at this session's ${again.back}, whose return it would otherwise have recorded: ${error.message}`);
          return true;
        });
        const taken = await act("take", {}, at(sessions[0], checkouts["first"]!));
        assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#${review}: no hits\\.`));

        const drilled = await brief(at(sessions[0], checkouts["first"]!), { checkout: checkouts["drill-a"], drill: true });
        assert.match(drilled.held, /\+the drill-a checkout's change/);
        const drillReview = Number(/Review (\d+) of the code slice/.exec(drilled.held)?.[1]);
        writeFileSync(drilled.back, JSON.stringify({ review: drillReview, checks: [{ check: "out-of-kind", tripped: false, hits: [] }, { check: "unnamed-defect", tripped: false, hits: [] }], contracts: [] }));
        const drillTaken = await act("take", { checkout: checkouts["drill-a"], drill: true }, at(sessions[0], checkouts["first"]!));
        assert.match(drillTaken.text, new RegExp(`^Recorded review drill:${increment}@drill-a/code#${drillReview}: no hits\\.`));
      } finally {
        await log.close();
        await forgetProjectActivity(storytree, library.name);
        const { forgetProjectQuality } = await import("../index.js");
        await forgetProjectQuality(storytree, library.name);
      }
    });
  } finally {
    for (const file of written) rmSync(file, { force: true });
    await removeTemp(root);
  }
});

async function claimedWorktreeWorld(body: (world: {
  increment: string;
  main: string;
  worktree: string;
  sessions: readonly [string, string];
  act: (verb: string, inputs: Record<string, unknown>, session: string, folder: string) => Promise<{ text: string; next?: { command: string; why: string }[] }>;
  brief: (session: string, folder: string, slice?: string) => Promise<{ saved: string; back: string; held: string }>;
  written: Set<string>;
  planAwaiting: () => Promise<Brief>;
}) => Promise<void>, kept = true): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-claimed-paths-"));
  const main = join(root, "repo");
  const worktree = join(root, "wt");
  const written = new Set<string>();
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    mkdirSync(join(main, "packages/library/src"), { recursive: true });
    git(main, "init", "-q", "-b", "main");
    writeFileSync(join(main, "packages/library/package.json"), JSON.stringify({ name: "@storytree/library" }));
    writeFileSync(join(main, "packages/library/src/notes.md"), "base\n");
    git(main, "add", ".");
    git(main, "commit", "-qm", "base");
    git(main, "update-ref", "refs/remotes/origin/main", "HEAD");

    await withLibrary(async (library, storytree) => {
      const story = await library.addStory({ title: "The library" });
      const arc = await workRecords(library).createArc({ title: "Notes", intent: "Write notes", endState: "Written", stories: [story.id] });
      const increment = (await workRecords(library).addIncrement({ arc: arc.id, title: "Notes", objective: "Write notes", body: "b", capabilities: [] })).id;
      const branch = `claude/increment-${increment.replace(/^increment_/, "")}-take`;
      git(main, "worktree", "add", "-q", "-b", branch, worktree, "origin/main");
      writeFileSync(join(worktree, "packages/library/src/notes.md"), "base\nthe claimed worktree's change\n");
      git(worktree, "commit", "-qam", "the claimed change");
      if (kept) keepRun(worktree);
      const sessions = ["session:4b7d2e91-8a3c-4f6e-b1d5-9c2a7e4f8b30", "session:e8f13a6c-5b92-4d07-a3e1-6c8b4f2d9a15"] as const;
      const log = await openActivityLog(testServerUrl());
      try {
        assert.equal((await claim({ log, library, project: library.name, session: sessions[0], branch }, increment, "notes", { keepBranch: true })).ok, true);
        assert.equal((await readClaims(log, library.name)).find((held) => held.increment === increment)?.branch, branch);
        const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
        const act = (verb: string, inputs: Record<string, unknown>, session: string, folder: string) =>
          verbs.get(verb)!.act({ increment, slice: "code", ...inputs } as never, { folder, library, project: library.name, session, server: storytree, log, claims: () => readClaims(log, library.name) } as unknown as SessionVerbContext, WORDS) as Promise<{ text: string; next?: { command: string; why: string }[] }>;
        const brief = async (session: string, folder: string, slice = "code") => {
          const { text } = await act("brief", { slice }, session, folder);
          const saved = /Brief saved to (\S+)/.exec(text)?.[1];
          const back = /Return to (\S+)/.exec(text)?.[1];
          assert.ok(saved !== undefined && back !== undefined, `the brief prints where it is saved and where its return goes:\n${text}`);
          written.add(saved).add(back);
          return { saved, back, held: readFileSync(saved, "utf8") };
        };
        const planAwaiting = async () => (await (await openReviews(storytree)).awaiting(library.name, sliceChange(increment, "plan")))!;
        await body({ increment, main, worktree, sessions, act, brief, written, planAwaiting });
      } finally {
        await log.close();
        await forgetProjectActivity(storytree, library.name);
        const { forgetProjectQuality } = await import("../index.js");
        await forgetProjectQuality(storytree, library.name);
      }
    });
  } finally {
    for (const file of written) rmSync(file, { force: true });
    await removeTemp(root);
  }
}

test("15.38 · `quality take` with no --return run from the main checkout records the return at the path a brief of the same session printed in the worktree of the branch the increment was claimed on", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, brief }) => {
    const briefed = await brief(sessions[0], worktree);
    assert.match(briefed.held, /\+the claimed worktree's change/);
    const review = Number(/Review (\d+) of the code slice/.exec(briefed.held)?.[1]);
    writeFileSync(briefed.back, JSON.stringify({ review, checks: [{ check: "out-of-kind", tripped: false, hits: [] }, { check: "unnamed-defect", tripped: false, hits: [] }], contracts: [] }));

    const taken = await act("take", {}, sessions[0], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#${review}: no hits\\.`));
  });
});

test("15.38 · `quality take` with no --return and no return at its path is refused naming the path it looked for and each return path a brief of that increment and slice printed, and not a brief of another slice's", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, brief }) => {
    const code = await brief(sessions[0], worktree);
    const testSlice = await brief(sessions[0], worktree, "test");

    await assert.rejects(act("take", {}, sessions[1], main), (error: Error) => {
      const looked = /no return at (\S+?)[:;,.]?\s/.exec(error.message)?.[1];
      assert.ok(looked !== undefined, `the refusal names the path it looked for: ${error.message}`);
      assert.notEqual(looked, code.back, "the other session looks at its own path, not the briefing session's");
      assert.ok(!relative(tmpdir(), looked).startsWith("..") && !isAbsolute(relative(tmpdir(), looked)), `${looked} lies in the temporary folder ${tmpdir()}`);
      assert.ok(looked.includes(increment.replace(/^increment_/, "")) && looked.includes("code"), `${looked} names the increment and the slice`);
      assert.ok(error.message.includes(code.back), `the refusal names the return path the code slice's brief printed, ${code.back}: ${error.message}`);
      assert.ok(!error.message.includes(testSlice.back), `the refusal names no return path of the test slice's brief, ${testSlice.back}:${error.message}`);
      return true;
    });
  });
});

test("15.55 · `quality take` with no return at its path is refused naming `--return @<path>` for each return path a brief of that increment and slice printed, and the file at that path read as the return is recorded", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, brief }) => {
    const code = await brief(sessions[0], worktree);
    const testSlice = await brief(sessions[0], worktree, "test");
    writeFileSync(code.back, returnFor(code.held));
    const review = Number(/Review (\d+) of the code slice/.exec(code.held)?.[1]);

    let refusal = "";
    await assert.rejects(act("take", {}, sessions[1], main), (error: Error) => {
      refusal = error.message;
      return true;
    });
    assert.ok(refusal.includes(`--return @${code.back}`), `the refusal names the plain input --return @${code.back}: ${refusal}`);
    assert.ok(!refusal.includes(`--return @${testSlice.back}`), `the refusal names no input for the test slice's return, ${testSlice.back}: ${refusal}`);

    const named = /--return @(\S+?)[,;:]?(?:\s|$)/.exec(refusal)?.[1];
    assert.equal(named, code.back);
    const taken = await act("take", { return: readFileSync(named, "utf8") }, sessions[1], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#${review}: no hits\\.`));
  });
});

function commitAgain(worktree: string): void {
  writeFileSync(join(worktree, "packages/library/src/notes.md"), "base\nthe claimed worktree's change\nthe second round's fix\n");
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", "the fix"], { cwd: worktree, stdio: ["ignore", "pipe", "pipe"] });
  keepRun(worktree);
}

function refusedNaming(back: string): (error: Error) => true {
  return (error) => {
    assert.ok(error.message.startsWith(`no return at ${back}: `), `the take finds nothing at ${back}: ${error.message}`);
    return true;
  };
}

test("15.71 · `quality brief` of the code slice after a taken review leaves no file at the return path it prints, `quality take` with no --return is then refused naming that path, and once the new brief's return is written there records it", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, brief }) => {
    const first = await brief(sessions[0], worktree);
    writeFileSync(first.back, returnFor(first.held));
    await act("take", {}, sessions[0], main);
    commitAgain(worktree);

    const second = await brief(sessions[0], worktree);
    assert.equal(second.back, first.back);
    assert.equal(existsSync(second.back), false, `the first round's return is still at ${second.back}`);
    await assert.rejects(act("take", {}, sessions[0], main), refusedNaming(second.back));

    writeFileSync(second.back, returnFor(second.held));
    const taken = await act("take", {}, sessions[0], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#2: no hits\\.`));
  });
});

test("15.71 · `quality brief` of the code or test slice leaves no file at the return path it prints where an earlier brief's return was written and never taken", async () => {
  await claimedWorktreeWorld(async ({ worktree, sessions, brief }) => {
    for (const slice of ["code", "test"]) {
      const first = await brief(sessions[0], worktree, slice);
      writeFileSync(first.back, "the earlier reviewer's answers, never taken");

      const second = await brief(sessions[0], worktree, slice);
      assert.equal(second.back, first.back);
      assert.equal(existsSync(second.back), false, `the earlier ${slice} brief's return is still at ${second.back}`);
    }
  });
});

test("15.71 · `quality brief --slice plan` leaves no file at the return path it prints, whether the earlier return was taken or not, `quality take --slice plan` with no --return is then refused naming that path, and once the new brief's return is written there records it", async () => {
  await claimedWorktreeWorld(async ({ increment, main, sessions, act, brief, planAwaiting }) => {
    const answered = async () => JSON.stringify(planReturn(await planAwaiting()));
    const first = await brief(sessions[0], main, "plan");
    writeFileSync(first.back, await answered());
    await act("take", { slice: "plan" }, sessions[0], main);

    const second = await brief(sessions[0], main, "plan");
    assert.equal(second.back, first.back);
    assert.equal(existsSync(second.back), false, `the taken return is still at ${second.back}`);
    await assert.rejects(act("take", { slice: "plan" }, sessions[0], main), refusedNaming(second.back));
    writeFileSync(second.back, await answered());

    const third = await brief(sessions[0], main, "plan");
    assert.equal(third.back, first.back);
    assert.equal(existsSync(third.back), false, `the return never taken is still at ${third.back}`);
    await assert.rejects(act("take", { slice: "plan" }, sessions[0], main), refusedNaming(third.back));

    writeFileSync(third.back, await answered());
    const taken = await act("take", { slice: "plan" }, sessions[0], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/plan#2: no hits\\.`));
  });
});

test("15.71 · `quality brief` of the code slice refused as having nothing new to review leaves the file at its return path as it was", async () => {
  await claimedWorktreeWorld(async ({ main, worktree, sessions, act, brief }) => {
    const first = await brief(sessions[0], worktree);
    const written = returnFor(first.held);
    writeFileSync(first.back, written);
    await act("take", {}, sessions[0], main);

    await assert.rejects(brief(sessions[0], worktree), /has nothing new to review/);
    assert.equal(readFileSync(first.back, "utf8"), written);
  });
});

test("15.71 · `quality brief --slice plan` refused while the last review's hit is unanswered leaves the file at its return path as it was", async () => {
  await claimedWorktreeWorld(async ({ main, sessions, act, brief, planAwaiting }) => {
    const first = await brief(sessions[0], main, "plan");
    const written = JSON.stringify(planReturn(await planAwaiting(), { "plan-done": [{ part: "done", found: "Done names no check an agent can run" }] }));
    writeFileSync(first.back, written);
    await act("take", { slice: "plan" }, sessions[0], main);

    await assert.rejects(brief(sessions[0], main, "plan"), /has no recorded answer/);
    assert.equal(readFileSync(first.back, "utf8"), written);
  });
});

function otherCheckout(main: string): string {
  const other = join(dirname(main), "other");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: other, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["worktree", "add", "-q", "-b", "change-other", other, "origin/main"], { cwd: main, stdio: ["ignore", "pipe", "pipe"] });
  writeFileSync(join(other, "packages/library/src/notes.md"), "base\nthe other checkout's change\n");
  git("commit", "-qam", "the other change");
  keepRun(other);
  return other;
}

function returnFor(held: string): string {
  const review = Number(/Review (\d+) of the code slice/.exec(held)?.[1]);
  return JSON.stringify({ review, checks: [{ check: "out-of-kind", tripped: false, hits: [] }, { check: "unnamed-defect", tripped: false, hits: [] }], contracts: [] });
}

test("15.58 · `quality take` of a code slice from a checkout with no test run kept at its reviewed commit is refused naming the folder, the commit and pnpm test and records no review, and once a run is kept at that commit the same return is recorded", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, brief }) => {
    const briefed = await brief(sessions[0], worktree);
    const review = Number(/Review (\d+) of the code slice/.exec(briefed.held)?.[1]);
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();

    await assert.rejects(act("take", { return: returnFor(briefed.held) }, sessions[0], main), (error: Error) => {
      const named = /No test run is kept for (.+?) at commit /.exec(error.message)?.[1];
      assert.ok(named !== undefined && realpathSync.native(named) === realpathSync.native(worktree), `the refusal names the folder ${worktree}: ${error.message}`);
      assert.ok(error.message.includes(head.slice(0, 12)), `the refusal names the commit ${head}: ${error.message}`);
      assert.ok(error.message.includes("pnpm test"), `the refusal names the command: ${error.message}`);
      return true;
    });
    keepRun(worktree);
    const taken = await act("take", { return: returnFor(briefed.held) }, sessions[0], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#${review}: no hits\\.`), "the refused take recorded nothing, so this review is still the first");
  }, false);
});

test("15.45 · `quality take` given --checkout and no --return, after a brief of the slice from the same session run with no --checkout, records the return at the path that brief printed", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, brief }) => {
    const other = otherCheckout(main);
    const briefed = await brief(sessions[0], worktree);
    writeFileSync(briefed.back, returnFor(briefed.held));
    const review = Number(/Review (\d+) of the code slice/.exec(briefed.held)?.[1]);

    const taken = await act("take", { checkout: other }, sessions[0], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#${review}: no hits\\.`));
  });
});

test("15.45 · `quality take` given --checkout and no --return records the return at the path the slice's later brief of the same session printed, whether that brief ran with or without --checkout", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, brief }) => {
    const other = otherCheckout(main);
    const briefedWith = async () => {
      const { text } = await act("brief", { slice: "code", checkout: other }, sessions[0], main);
      const saved = /Brief saved to (\S+)/.exec(text)?.[1]!;
      const back = /Return to (\S+)/.exec(text)?.[1]!;
      return { saved, back, held: readFileSync(saved, "utf8") };
    };
    const back = (file: string, ago: number) => utimesSync(file, new Date(Date.now() - ago), new Date(Date.now() - ago));
    const reviewOf = (held: string) => Number(/Review (\d+) of the code slice/.exec(held)?.[1]);

    const earlier = await briefedWith();
    writeFileSync(earlier.back, "the earlier brief's return, not yet written");
    back(earlier.saved, 20000);
    const later = await brief(sessions[0], worktree);
    writeFileSync(later.back, returnFor(later.held));
    back(later.saved, 10000);
    assert.notEqual(earlier.back, later.back);
    const taken = await act("take", { checkout: other }, sessions[0], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#${reviewOf(later.held)}: no hits\\.`));

    writeFileSync(later.back, "the earlier brief's return, not yet written");
    back(later.saved, 20000);
    const again = await briefedWith();
    writeFileSync(again.back, returnFor(again.held));
    const last = await act("take", { checkout: other }, sessions[0], main);
    assert.match(last.text, new RegExp(`^Recorded review ${increment}/code#${reviewOf(again.held)}: no hits\\.`));
  });
});

async function diffOfUnworktreedBranch(main: string, worktree: string): Promise<string> {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: main, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const branch = git("-C", worktree, "symbolic-ref", "--short", "HEAD").trim();
  git("worktree", "remove", "--force", worktree);
  assert.equal(git("worktree", "list", "--porcelain").includes(`branch refs/heads/${branch}`), false, "no worktree is on the claimed branch");
  return git("diff", "origin/main", branch);
}

test("15.52 · `quality take` given the --diff its brief was given, run where no worktree is on the claimed branch, records the return at the path that brief printed and records no graduated checks of the change", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, written }) => {
    const diff = await diffOfUnworktreedBranch(main, worktree);
    assert.match(diff, /\+the claimed worktree's change/);
    await assert.rejects(act("take", { return: "{}" }, sessions[0], main), /no worktree/, "without the diff the change cannot be found");

    const { text } = await act("brief", { diff }, sessions[0], main);
    const saved = /Brief saved to (\S+)/.exec(text)?.[1];
    const back = /Return to (\S+)/.exec(text)?.[1];
    assert.ok(saved !== undefined && back !== undefined, `the brief prints where it is saved and where its return goes:\n${text}`);
    written.add(saved).add(back);
    const held = readFileSync(saved, "utf8");
    assert.match(held, /\+the claimed worktree's change/);
    const review = Number(/Review (\d+) of the code slice/.exec(held)?.[1]);

    writeFileSync(back, returnFor(held));
    const taken = await act("take", { diff }, sessions[0], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#${review}: no hits\\.`));
    assert.match(taken.text, /Architecture checks' graduated checks did not run, so nothing of theirs is recorded/);
  });
});

test("15.52 · `quality brief` given --diff names the take it asks for with --diff, and the slice", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, written }) => {
    const diff = await diffOfUnworktreedBranch(main, worktree);
    const { text, next } = await act("brief", { diff }, sessions[0], main);
    written.add(/Brief saved to (\S+)/.exec(text)![1]!).add(/Return to (\S+)/.exec(text)![1]!);
    const command = next?.[0]?.command ?? "";
    assert.ok(command.startsWith(`quality take ${increment} `) && command.includes("--diff") && command.includes("--slice code"), `the take it names: ${command}`);
  });
});

test("15.52 · `quality take` given --diff with --checkout is refused naming both, and records no review", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, brief }) => {
    const briefed = await brief(sessions[0], worktree);
    const review = Number(/Review (\d+) of the code slice/.exec(briefed.held)?.[1]);
    const other = otherCheckout(main);
    const diff = execFileSync("git", ["diff", "origin/main", "change-other"], { cwd: main, encoding: "utf8" });

    await assert.rejects(act("take", { diff, checkout: other, return: returnFor(briefed.held) }, sessions[0], main), (error: Error) => {
      assert.ok(error instanceof VerbRefusal, `a refusal, not a crash: ${error.message}`);
      assert.match(error.message, /diff/);
      assert.match(error.message, /checkout/);
      return true;
    });
    const taken = await act("take", { checkout: other, return: returnFor(briefed.held) }, sessions[0], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#${review}: no hits\\.`), "the refused take recorded nothing, so this review is still the first");
  });
});

test("15.24 · `quality brief` and `take` run with no --checkout read the factory's worktree on a branch carrying the increment's id as the change's other half, though no capability it names is a plugin's, and the brief is refused naming such a branch with no worktree on it", async () => {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-factory-half-"));
  const home = process.env.STORYTREE_HOME;
  const ambientFactory = process.env.STORYTREE_FACTORY;
  try {
    const project = join(root, "project");
    const factory = join(root, "factory");
    const worktree = join(root, "factory-wt");
    branchOnMain(project, "work", { "packages/forms/src/email.ts": "export const valid = 1;\n" });
    mkdirSync(join(root, "home"));
    writeFileSync(join(root, "home", "settings.json"), JSON.stringify({ factory }));
    process.env.STORYTREE_HOME = join(root, "home");
    delete process.env.STORYTREE_FACTORY;
    await graduatedWorld(async ({ increment, check, act, standing }) => {
      const branch = `claude/increment-${increment.replace(/^increment_/, "")}-voice`;
      branchOnMain(factory, branch, { "plugins/voice/src/door.test.ts": DOOR_TEST });
      const git = (...args: string[]) => execFileSync("git", args, { cwd: factory, stdio: ["ignore", "pipe", "pipe"] });
      git("checkout", "-q", "main");
      git("worktree", "add", "-q", worktree, branch);

      const brief = await act("brief", { increment });
      assert.match(brief.text, /packages it touches: forms, voice\./);
      assert.match(brief.text, /assert\.equal\(door\(1\), door\(1\)\)/);
      await act("take", { increment, return: JSON.stringify({ review: 1, checks: [{ check, tripped: false, hits: [] }], contracts: [] }) });
      assert.deepEqual((await standing()).map(({ file, line, package: unit }) => ({ file, line, unit })), [{ file: "plugins/voice/src/door.test.ts", line: 2, unit: "voice" }], "the graduated check ran on the factory's worktree");

      git("worktree", "remove", worktree);
      await assert.rejects(act("brief", { increment }), new RegExp(`branch ${branch}, carrying ${increment}'s id, and no worktree is on it`));
    }, project);
  } finally {
    if (home === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = home;
    if (ambientFactory === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambientFactory;
    await removeTemp(root);
  }
});

function branchOnMain(dir: string, branch: string, files: Record<string, string | null>, base: Record<string, string> = {}): void {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  const write = (held: Record<string, string | null>) => {
    for (const [file, text] of Object.entries(held)) {
      if (text === null) {
        rmSync(join(dir, file));
        continue;
      }
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "first\n");
  write(base);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "first");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-qb", branch);
  write(files);
  git("add", ".");
  git("commit", "-qm", "the change");
}

async function graduatedWorld(body: (world: { increment: string; check: string; act: (verb: string, inputs: Record<string, unknown>) => Promise<{ text: string }>; standing: () => Promise<{ file: string; line: number; package: string }[]> }) => Promise<void>, folder: string): Promise<void> {
  await withLibrary(async (library, storytree) => {
    const story = await library.addStory({ title: "Talk by voice" });
    const capability = await library.addCapability({ title: "1 · Connector", story: story.id });
    const arc = await workRecords(library).createArc({ title: "Voice moves out", intent: "Voice is a plugin", endState: "Voice runs from the factory", stories: [story.id] });
    const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Move voice", objective: "Voice in the factory", body: "Red then green", capabilities: [capability.id] });
    const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const check = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] });
    const log = await openActivityLog(testServerUrl());
    const context = { folder, library, project: library.name, session: "person:test", server: storytree, log, claims: () => readClaims(log, library.name) } as unknown as SessionVerbContext;
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
    const act = async (verb: string, inputs: Record<string, unknown>) => {
      const done = await verbs.get(verb)!.act(inputs as never, context, WORDS);
      if (verb === "brief") savedBrief(done.text);
      return done;
    };
    await act("graduate", { check: check.id, part: "the same call on both sides of an equality", "enforced-by": "self-equal-assertion" });
    const { openReviews } = await import("../index.js");
    const reviews = await openReviews(storytree);
    try {
      await body({ increment: increment.id, check: check.id, act, standing: () => reviews.standing(library.name, increment.id) });
    } finally {
      const { forgetProjectQuality } = await import("../index.js");
      await forgetProjectQuality(storytree, library.name);
      await log.close();
      await forgetProjectActivity(storytree, library.name);
    }
  });
}

const DOOR_TEST = "import assert from \"node:assert/strict\";\nassert.equal(door(1), door(1));\n";

test("15.16 · `quality brief` and `take` with --checkout review the branch in a folder outside the project, a plugin's files in the plugin's package, and the project's ledger holds its finding", async () => {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-checkout-"));
  try {
    const project = join(root, "project");
    mkdirSync(project);
    const factory = join(root, "factory");
    branchOnMain(factory, "move-voice", { "plugins/voice/src/door.test.ts": DOOR_TEST });
    await graduatedWorld(async ({ increment, check, act, standing }) => {
      const brief = await act("brief", { increment, checkout: factory });
      assert.match(brief.text, /packages it touches: voice\./);
      assert.match(brief.text, /assert\.equal\(door\(1\), door\(1\)\)/);

      await act("take", { increment, return: JSON.stringify({ review: 1, checks: [{ check, tripped: false, hits: [] }], contracts: [] }), checkout: factory });
      assert.deepEqual((await standing()).map(({ file, line, package: unit }) => ({ file, line, unit })), [{ file: "plugins/voice/src/door.test.ts", line: 2, unit: "voice" }], "the graduated check ran on the factory, and its hit stands in the project's ledger");
    }, project);
  } finally {
    await removeTemp(root);
  }
});

test("15.19 · `quality brief` and `take` with --also cover the project's branch and an outside checkout's in one review: both diffs and both packages in the brief, the graduated checks run on both", async () => {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-also-"));
  try {
    const project = join(root, "project");
    branchOnMain(project, "move-voice", { "packages/forms/src/email.ts": "export const valid = 1;\n" });
    const factory = join(root, "factory");
    branchOnMain(factory, "move-voice", { "plugins/voice/src/door.test.ts": DOOR_TEST });
    await graduatedWorld(async ({ increment, check, act, standing }) => {
      const brief = await act("brief", { increment, also: [factory], checkout: project });
      assert.match(brief.text, /packages it touches: forms, voice\./);
      assert.match(brief.text, /export const valid = 1;/);
      assert.match(brief.text, /assert\.equal\(door\(1\), door\(1\)\)/);

      await act("take", { increment, return: JSON.stringify({ review: 1, checks: [{ check, tripped: false, hits: [] }], contracts: [] }), also: [factory] });
      assert.deepEqual((await standing()).map(({ file, line, package: unit }) => ({ file, line, unit })), [{ file: "plugins/voice/src/door.test.ts", line: 2, unit: "voice" }], "the graduated check ran on the outside checkout too");
    }, project);
  } finally {
    await removeTemp(root);
  }
});

test("15.29 · `quality drives` prints the drive agent's brief and `quality take --drives` records its answers given as JSON, refusing one that is not JSON or is given with a return", async () => {
  await withLibrary(async (library, storytree) => {
    const story = await library.addStory({ title: "Desktop app", guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const capability = await library.addCapability({ title: "1 · Panel", story: story.id });
    const arc = await workRecords(library).createArc({ title: "Panel", intent: "Show it", endState: "Shown", stories: [story.id] });
    const increment = (await workRecords(library).addIncrement({ arc: arc.id, title: "Panel", objective: "Show it", body: "b", capabilities: [capability.id] })).id;
    const { openReviews } = await import("../index.js");
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, "diff --git a/packages/app/src/a.ts b/packages/app/src/a.ts\n+x\n");
    const guardrail = `${story.id}#1`;
    await reviews.take(library.name, increment, { review: 1, checks: [], contracts: [] });
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;
    const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));

    assert.match((await verbs.get("drives")!.act({ increment }, context, WORDS)).text, new RegExp(`Panel[^]*Show it[^]*${guardrail}[^]*Desktop app[^]*Drive the real app`));
    await assert.rejects(verbs.get("take")!.act({ increment, drives: "{not json" } as never, context, WORDS), /not JSON/);
    for (const given of ["null", "3", "\"x\"", "true"]) {
      await assert.rejects(verbs.get("take")!.act({ increment, drives: given } as never, context, WORDS), (error: unknown) => error instanceof VerbRefusal && /drives[^]*object/.test(error.message));
    }
    const required = Object.entries(verbs.get("take")!.inputs).filter(([, input]) => input.kind === "text" && input.optional !== true).map(([name]) => name);
    assert.deepEqual(required, ["increment"], "a plain `quality take <increment>` needs no --drives, as each of its other inputs is optional too");
    const drives = JSON.stringify({ review: 1, drives: [{ guardrail, verdict: "inconclusive", why: "cut off", pictures: ["a.png"], trace: "t" }] });
    await assert.rejects(verbs.get("take")!.act({ increment, drives, return: "{}" } as never, context, WORDS), /return[^]*drives|drives[^]*return/);
    const read = await verbs.get("take")!.act({ increment, drives } as never, context, WORDS);
    assert.match(read.text, new RegExp(`drive ${guardrail} inconclusive: cut off[^]*1 shown inconclusive, not standing`));
  });
});

test("15.67 · `quality drives` offers `quality take --drives` while a drive is open, and on an answered review with no open drive offers no such next step", async () => {
  await withLibrary(async (library, storytree) => {
    const story = await library.addStory({ title: "Desktop app", guardrails: [{ check: "Drive the real app", trigger: "change" }] });
    const capability = await library.addCapability({ title: "1 · Panel", story: story.id });
    const arc = await workRecords(library).createArc({ title: "Panel", intent: "Show it", endState: "Shown", stories: [story.id] });
    const increment = (await workRecords(library).addIncrement({ arc: arc.id, title: "Panel", objective: "Show it", body: "b", capabilities: [capability.id] })).id;
    const reviews = await openReviews(storytree);
    await reviews.brief(library, increment, "diff --git a/packages/app/src/a.ts b/packages/app/src/a.ts\n+x\n");
    await reviews.take(library.name, increment, { review: 1, checks: [], contracts: [] });
    const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;
    const drivesVerb = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "drives")!;
    const offered = async () => ((await drivesVerb.act({ increment }, context, WORDS)).next ?? []).map(({ command }) => command);
    const drove = (verdict: string, why?: string) => reviews.drove(library.name, increment, { review: 1, drives: [{ guardrail: `${story.id}#1`, verdict, ...(why === undefined ? {} : { why }), pictures: ["a.png"], trace: "t" }] } as never);
    const record = [`quality take ${increment} --drives @<file>`];

    assert.deepEqual(await offered(), record);
    await drove("inconclusive", "cut off");
    assert.deepEqual(await offered(), record);
    await drove("passed");
    assert.deepEqual(await offered(), []);
  });
});

const RESET = "packages/visitor-can-sign-up/src/reset.ts";
const RESET_CAPABILITY = "packages/visitor-can-sign-up/src/capability.json";
const SIGN_UP = "packages/visitor-can-sign-up/src";

async function crossingWorld(body: (world: { increment: string; named: string; crossed: string; contracts: { first: string; second: string; crossed: string }; checkout: string; library: Library; log: Awaited<ReturnType<typeof openActivityLog>>; door: (drill: boolean) => Promise<string>; tool: (drill: boolean) => Promise<Brief>; call: (name: string, args: object) => Promise<{ text: string; data?: Record<string, unknown> }>; act: (name: string, input: object, folder?: string) => Promise<string>; reviews: Awaited<ReturnType<typeof openReviews>> }) => Promise<void>, { changed = { [RESET]: "export const ttl = 1;\n", [RESET_CAPABILITY]: JSON.stringify({ capability: "2 · Password reset" }) }, base = {} }: { changed?: Record<string, string | null>; base?: Record<string, string> } = {}): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-crossed-"));
  try {
    const checkout = join(root, "checkout");
    branchOnMain(checkout, "plant", changed, base);
    await withLibrary(async (library, storytree) => {
      const { increment, capability, contracts } = await plan(library);
      const crossed = (await library.list("capability")).find(({ fields }) => (fields as { title?: string }).title === "2 · Password reset")!.id;
      const reset = (await library.list("contract")).find(({ fields }) => (fields as { title?: string }).title === "2.1 · A reset link expires")!.id;
      const log = await openActivityLog(testServerUrl());
      try {
        const context = { folder: root, library, project: library.name, session: "person:test", server: storytree, log, claims: () => readClaims(log, library.name) } as unknown as SessionVerbContext;
        const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
        const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
        qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
        const door = async (drill: boolean) => savedBrief((await verbs.get("brief")!.act({ increment, checkout, slice: "code", ...(drill ? { drill: true } : {}) } as never, context, WORDS)).text);
        const tool = async (drill: boolean) => (await tools["quality_brief"]!({ increment, worktree: checkout, slice: "code", ...(drill ? { drill: true } : {}) }, { library, storytree, project: library.name, log })).data!.brief as Brief;
        const call = (name: string, args: object) => tools[name]!(args, { library, storytree, project: library.name, log });
        const act = async (name: string, input: object, folder?: string) => (await verbs.get(name)!.act(input as never, folder === undefined ? context : { ...context, folder }, WORDS)).text;
        await body({ increment, named: capability, crossed, contracts: { first: contracts[0]!, second: contracts[1]!, crossed: reset }, checkout, library, log, door, tool, call, act, reviews: await openReviews(storytree) });
      } finally {
        await log.close();
        await forgetProjectActivity(storytree, library.name);
        const { forgetProjectQuality } = await import("../index.js");
        await forgetProjectQuality(storytree, library.name);
      }
    });
  } finally {
    await removeTemp(root);
  }
}

test("15.40 · a drill's brief read from a checkout whose change edits a file of capability 2, which its increment does not name, lists capability 2 beside the named capability 1 with contract 2.1 under it, on both front doors, and records no claim and no change to the increment's capabilities", async () => {
  await crossingWorld(async ({ increment, named, crossed, contracts, library, log, door, tool }) => {
    const brief = await tool(true);
    assert.deepEqual(brief.capabilities!.map(({ id, title, story }) => ({ id, title, story: story.title })), [
      { id: named, title: "1 · Email form", story: "Visitor can sign up" },
      { id: crossed, title: "2 · Password reset", story: "Visitor can sign up" },
    ]);
    assert.deepEqual(brief.contracts.map(({ id, title, capability }) => ({ id, title, capability })), [
      { id: contracts.first, title: "1.1 · A bad email is refused", capability: named },
      { id: contracts.second, title: "1.2 · A good email is kept", capability: named },
      { id: contracts.crossed, title: "2.1 · A reset link expires", capability: crossed },
    ]);

    const text = await door(true);
    assert.match(text, /^Contracts \(3\): /m);
    assert.ok(text.includes(`  Visitor can sign up › 2 · Password reset  (${crossed})\n    ${contracts.crossed}`), `the command line's drill brief lists capability 2 with contract 2.1 under it:\n${text}`);

    assert.deepEqual((await readClaims(log, library.name)).map((claim) => claim.capability ?? claim.increment), [], "briefing a drill claims nothing");
    assert.deepEqual(((await library.get(increment))!.fields as { capabilities?: string[] }).capabilities, [named], "the increment still names only capability 1");
  });
});

const changeDiff = (checkout: string) => execFileSync("git", ["diff", "origin/main...HEAD"], { cwd: checkout, encoding: "utf8" });

async function refusalOf(run: () => Promise<unknown>): Promise<string> {
  let answer: unknown;
  try {
    answer = await run();
  } catch (error) {
    return (error as Error).message;
  }
  assert.fail(`the brief was not refused: ${JSON.stringify(answer).slice(0, 600)}`);
}

interface Unlisted { id: string; title: string; files: string[] }

function namesUnlisted(refusal: string, increment: string, unlisted: Unlisted[]): void {
  assert.ok(refusal.includes(`storytree arc increment edit ${increment} --capabilities`), `the refusal names the command that lists a capability:\n${refusal}`);
  for (const { id, title, files } of unlisted) {
    const line = refusal.split("\n").find((one) => one.includes(id) && one.includes(title));
    assert.ok(line !== undefined, `the refusal names ${title} (${id}):\n${refusal}`);
    for (const file of files) assert.ok(line.includes(file), `the refusal names ${file} with ${title}:\n${refusal}`);
    for (const other of unlisted.flatMap((one) => one.files).filter((file) => !files.includes(file))) assert.ok(!line.includes(other), `the refusal does not give ${title} the file ${other}:\n${refusal}`);
  }
}

test("15.40 · the same change briefed not as a drill lists neither capability 2 nor contract 2.1: given by hand as a diff, on both front doors, it lists only the named capability 1 and its contracts 1.1 and 1.2, and read from the checkout it is refused on both, leaving the brief awaiting a return as it was", async () => {
  await crossingWorld(async ({ increment, named, crossed, contracts, checkout, library, reviews, door, tool, call, act }) => {
    const diff = changeDiff(checkout);
    const brief = (await call("quality_brief", { increment, diff, slice: "code" })).data!.brief as Brief;
    assert.deepEqual(brief.capabilities!.map(({ id }) => id), [named]);
    assert.deepEqual(brief.contracts.map(({ id }) => id), [contracts.first, contracts.second]);

    const text = savedBrief(await act("brief", { increment, diff, slice: "code" }));
    assert.match(text, /^Contracts \(2\): /m);
    assert.ok(!text.includes(crossed) && !text.includes(contracts.crossed) && !text.includes("› 2 · Password reset"), `the command line's brief names neither capability 2 nor contract 2.1:\n${text}`);

    const awaiting = await reviews.awaiting(library.name, sliceChange(increment, "code"));
    for (const refused of [() => tool(false), () => door(false)]) namesUnlisted(await refusalOf(refused), increment, [{ id: crossed, title: "2 · Password reset", files: [RESET] }]);
    assert.deepEqual(await reviews.awaiting(library.name, sliceChange(increment, "code")), awaiting);
  });
});

const TWO_AND_THREE_CROSSED = {
  [RESET]: "export const ttl = 1;\n",
  [`${SIGN_UP}/token.ts`]: "export const token = 1;\n",
  [`${SIGN_UP}/email.ts`]: "export const email = 1;\n",
  [`${SIGN_UP}/email.test.ts`]: "import assert from \"node:assert/strict\";\nassert.ok(true);\n",
  [`${SIGN_UP}/session.ts`]: "export const session = 1;\n",
  [RESET_CAPABILITY]: JSON.stringify({ capability: "2 · Password reset", exceptions: { "email.ts": "1 · Email form", "email.test.ts": "1 · Email form", "session.ts": "3 · Session" } }),
};

const SHAPES = [["the code slice", "code"], ["the test slice", "test"], ["the whole change", undefined]] as const;

async function listedByEachStep(library: Library, increment: string, named: string, crossed: string, briefOf: (slice: "code" | "test" | undefined) => Promise<unknown>, reviews: Awaited<ReturnType<typeof openReviews>>): Promise<void> {
  const story = (await library.list("story"))[0]!.id;
  const third = (await library.addCapability({ title: "3 · Session", story })).id;
  const two: Unlisted = { id: crossed, title: "2 · Password reset", files: [RESET, `${SIGN_UP}/token.ts`] };
  const three: Unlisted = { id: third, title: "3 · Session", files: [`${SIGN_UP}/session.ts`] };
  const changeOf = (slice: "code" | "test" | undefined) => (slice === undefined ? increment : sliceChange(increment, slice));

  for (const [shape, slice] of SHAPES) {
    const refusal = await refusalOf(() => briefOf(slice));
    namesUnlisted(refusal, increment, [two, three]);
    assert.ok(!refusal.includes("1 · Email form") && !refusal.includes(`${SIGN_UP}/email`), `the refusal of ${shape} names neither capability 1 nor its files:\n${refusal}`);
    assert.equal(await reviews.awaiting(library.name, changeOf(slice)), undefined, `no brief of ${shape} is recorded`);
  }
  assert.deepEqual(readdirSync(tmpdir()).filter((name) => name.startsWith(`qa-${increment}-`)), [], "no brief is saved");

  await workRecords(library).editIncrement(increment, { capabilities: [named, crossed] }, { read: { capabilities: [named] } });
  for (const [shape, slice] of SHAPES) {
    const refusal = await refusalOf(() => briefOf(slice));
    namesUnlisted(refusal, increment, [three]);
    assert.ok(!refusal.includes("2 · Password reset") && !refusal.includes(RESET) && !refusal.includes(`${SIGN_UP}/token.ts`), `the refusal of ${shape} no longer names the listed capability 2:\n${refusal}`);
  }

  await workRecords(library).editIncrement(increment, { capabilities: [named, crossed, third] }, { read: { capabilities: [named, crossed] } });
  for (const [shape, slice] of SHAPES) {
    await briefOf(slice);
    assert.notEqual(await reviews.awaiting(library.name, changeOf(slice)), undefined, `the brief of ${shape} is issued`);
  }
}

test("15.98 · `quality brief` of the code slice, the test slice and the whole change, read from a checkout that edits files of capabilities 2 and 3, which the increment does not name, is refused naming each with its id, its files and the command that lists it, recording and saving no brief; with capability 2 listed it names capability 3 alone, and with both listed each brief is issued", async () => {
  await crossingWorld(async ({ increment, named, crossed, checkout, library, reviews, act }) => {
    await listedByEachStep(library, increment, named, crossed, async (slice) => savedBrief(await act("brief", { increment, checkout, ...(slice === undefined ? {} : { slice }) })), reviews);
  }, { changed: TWO_AND_THREE_CROSSED });
});

test("15.98 · the quality_brief tool's code slice, test slice and whole change, read from a worktree that edits files of capabilities 2 and 3, which the increment does not name, are refused naming each with its id, its files and the command that lists it, recording and saving no brief; with capability 2 listed it names capability 3 alone, and with both listed each brief is issued", async () => {
  await crossingWorld(async ({ increment, named, crossed, checkout, library, reviews, call }) => {
    await listedByEachStep(library, increment, named, crossed, (slice) => call("quality_brief", { increment, worktree: checkout, ...(slice === undefined ? {} : { slice }) }), reviews);
  }, { changed: TWO_AND_THREE_CROSSED });
});

test("15.98 · `quality brief` with no --checkout, run in the checkout whose change edits a file of capability 2, is refused naming it; issued once it is listed, and refused again once it is taken off the list, it leaves the saved brief, the return at its path and the brief awaiting a return as they were", async () => {
  await crossingWorld(async ({ increment, named, crossed, checkout, library, reviews, act }) => {
    const two = { id: crossed, title: "2 · Password reset", files: [RESET] };
    const brief = () => act("brief", { increment, slice: "code" }, checkout);
    namesUnlisted(await refusalOf(brief), increment, [two]);

    await workRecords(library).editIncrement(increment, { capabilities: [named, crossed] }, { read: { capabilities: [named] } });
    const printed = /^Brief saved to (\S+)\nReturn to (\S+)$/m.exec(await brief());
    assert.ok(printed !== null, "the listed brief names its saved and return paths");
    const [, saved, back] = printed as unknown as [string, string, string];
    try {
      writeFileSync(back, "a reviewer's return not yet taken");
      const held = readFileSync(saved, "utf8");
      const awaiting = await reviews.awaiting(library.name, sliceChange(increment, "code"));

      await workRecords(library).editIncrement(increment, { capabilities: [named] }, { read: { capabilities: [named, crossed] } });
      namesUnlisted(await refusalOf(brief), increment, [two]);
      assert.equal(readFileSync(saved, "utf8"), held);
      assert.equal(readFileSync(back, "utf8"), "a reviewer's return not yet taken");
      assert.deepEqual(await reviews.awaiting(library.name, sliceChange(increment, "code")), awaiting);
    } finally {
      rmSync(saved, { force: true });
      rmSync(back, { force: true });
    }
  });
});

test("15.98 · a change refused when read from a checkout is still briefed, on both front doors, when given by hand as a diff, and when the increment's capabilities list is empty", async () => {
  await crossingWorld(async ({ increment, named, crossed, checkout, library, door, tool, call, act }) => {
    const diff = changeDiff(checkout);
    assert.ok((await call("quality_brief", { increment, diff, slice: "code" })).data!.brief, "the tool briefs the hand-given diff");
    assert.match(savedBrief(await act("brief", { increment, diff, slice: "code" })), /\+export const ttl = 1;/);
    for (const refused of [() => tool(false), () => door(false)]) namesUnlisted(await refusalOf(refused), increment, [{ id: crossed, title: "2 · Password reset", files: [RESET] }]);

    await workRecords(library).editIncrement(increment, { capabilities: [] }, { read: { capabilities: [named] } });
    assert.equal((await tool(false)).slice, "code");
    assert.match(await door(false), /\+export const ttl = 1;/);
  });
});

test("15.98 · in a checkout with no origin/main, whose change is read against the local main, a change editing a file of capability 2 is refused on both front doors, and briefed once capability 2 is listed", async () => {
  await crossingWorld(async ({ increment, named, crossed, checkout, library, door, tool }) => {
    execFileSync("git", ["update-ref", "-d", "refs/remotes/origin/main"], { cwd: checkout });
    for (const brief of [() => tool(false), () => door(false)]) namesUnlisted(await refusalOf(brief), increment, [{ id: crossed, title: "2 · Password reset", files: [RESET] }]);

    await workRecords(library).editIncrement(increment, { capabilities: [named, crossed] }, { read: { capabilities: [named] } });
    assert.deepEqual((await tool(false)).base, { ref: "main", local: true });
    assert.match(await door(false), /\+export const ttl = 1;/);
  });
});

test("15.98 · a file whose only change follows a renamed package's import is no capability change: with a real edit to capability 3 beside it both front doors are refused naming capability 3 and not capability 2, and with capability 3 alone listed the brief is issued", async () => {
  const declared = JSON.stringify({ capability: "2 · Password reset", exceptions: { "session.ts": "3 · Session" } });
  await crossingWorld(async ({ increment, named, crossed, library, door, tool }) => {
    const story = (await library.list("story"))[0]!.id;
    const third = (await library.addCapability({ title: "3 · Session", story })).id;
    for (const brief of [() => tool(false), () => door(false)]) {
      const refusal = await refusalOf(brief);
      namesUnlisted(refusal, increment, [{ id: third, title: "3 · Session", files: [`${SIGN_UP}/session.ts`] }]);
      assert.ok(!refusal.includes(crossed) && !refusal.includes(RESET), `the refusal names neither capability 2 nor the file that only follows the rename:\n${refusal}`);
    }

    await workRecords(library).editIncrement(increment, { capabilities: [named, third] }, { read: { capabilities: [named] } });
    assert.equal((await tool(false)).slice, "code");
    assert.match(await door(false), /\+export const session = 1;/);
  }, {
    base: { "packages/mailer/package.json": JSON.stringify({ name: "@t/mailer" }), [RESET]: "import \"@t/mailer\";\nexport const ttl = 1;\n", [RESET_CAPABILITY]: declared },
    changed: { "packages/mailer/package.json": JSON.stringify({ name: "@t/post" }), [RESET]: "import \"@t/post\";\nexport const ttl = 1;\n", [`${SIGN_UP}/session.ts`]: "export const session = 1;\n" },
  });
});

test("15.98 · a change whose only edit is deleting a test file of capability 2, which the increment does not name, is refused on both front doors naming capability 2 and that file, and briefed on both once capability 2 is listed", async () => {
  const expiry = `${SIGN_UP}/expiry.test.ts`;
  await crossingWorld(async ({ increment, named, crossed, checkout, library, call, act }) => {
    const briefs = [() => call("quality_brief", { increment, worktree: checkout }), async () => savedBrief(await act("brief", { increment, checkout }))];
    for (const brief of briefs) namesUnlisted(await refusalOf(brief), increment, [{ id: crossed, title: "2 · Password reset", files: [expiry] }]);

    await workRecords(library).editIncrement(increment, { capabilities: [named, crossed] }, { read: { capabilities: [named] } });
    for (const brief of briefs) await brief();
  }, {
    base: { [expiry]: "import { test } from \"node:test\";\ntest(\"2.1 · A reset link expires\", () => {});\n" },
    changed: { [expiry]: null },
  });
});

test("15.98 · a change that adds an entry naming capability 3 to an existing capability.json is refused on both front doors naming capability 3 and that file, not capability 2, which only an untouched entry names, and briefed once capability 3 alone is listed beside capability 1", async () => {
  const untouched = { "token.ts": "2 · Password reset" };
  await crossingWorld(async ({ increment, named, crossed, library, door, tool }) => {
    const story = (await library.list("story"))[0]!.id;
    const third = (await library.addCapability({ title: "3 · Session", story })).id;
    for (const brief of [() => tool(false), () => door(false)]) {
      const refusal = await refusalOf(brief);
      namesUnlisted(refusal, increment, [{ id: third, title: "3 · Session", files: [RESET_CAPABILITY] }]);
      assert.ok(!refusal.includes(crossed) && !refusal.includes("2 · Password reset"), `the refusal does not name capability 2:\n${refusal}`);
    }

    await workRecords(library).editIncrement(increment, { capabilities: [named, third] }, { read: { capabilities: [named] } });
    assert.equal((await tool(false)).slice, "code");
    assert.match(await door(false), /3 · Session/);
  }, {
    base: { [RESET_CAPABILITY]: JSON.stringify({ capability: "1 · Email form", exceptions: untouched }) },
    changed: { [RESET_CAPABILITY]: JSON.stringify({ capability: "1 · Email form", exceptions: { ...untouched, "session.ts": "3 · Session" } }) },
  });
});

test("17.18 · a drill whose brief listed contract 2.1 of capability 2, which its diff crosses and its increment does not name, and whose review found 2.1 not met, has 2.1 standing not met in the code slice, for the builder, with its reason, on both front doors; the increment's own standing holds no unmet contract", async () => {
  await crossingWorld(async ({ increment, checkout, contracts, call, act }) => {
    const brief = (await call("quality_brief", { increment, worktree: checkout, slice: "code", drill: true })).data!.brief as Brief;
    assert.ok(brief.contracts.some(({ id }) => id === contracts.crossed), "the drill's brief lists contract 2.1");
    const returned = sliceReturn(brief);
    keepRun(checkout);
    await call("quality_take", {
      increment, worktree: checkout, slice: "code", drill: true,
      return: { ...returned, contracts: returned.contracts.map((one) => (one.contract === contracts.crossed ? { contract: one.contract, met: false, why: "a reset link never expires" } : one)) },
    });

    const drill = await call("quality_standing", { increment, drill: true, worktree: checkout });
    assert.deepEqual(drill.data!.unmet, [{ contract: contracts.crossed, why: "a reset link never expires", slice: "code" }]);
    assert.ok(drill.text.includes(`contract ${contracts.crossed} not met  code slice, builder: a reset link never expires`), `the tool's drill standing names 2.1 not met:\n${drill.text}`);
    assert.doesNotMatch(drill.text, /ready for the gate/);
    const text = await act("standing", { increment, drill: true, checkout });
    assert.ok(text.includes(`contract ${contracts.crossed} not met  code slice, builder: a reset link never expires`), `the command line's drill standing names 2.1 not met:\n${text}`);

    const own = await call("quality_standing", { increment });
    assert.deepEqual(own.data!.unmet, []);
    assert.ok(!own.text.includes(contracts.crossed), `the increment's own standing does not name 2.1:\n${own.text}`);
  });
});

test("15.59 · `quality brief --slice plan` and the quality_brief tool's slice plan issue the plan brief with no claimed worktree, diff or checkout, and `quality take --slice plan` and quality_take record its return, a plan hit given as its part", async () => {
  const folder = mkdtempSync(join(tmpdir(), "qa-plan-verbs-"));
  const saved: string[] = [];
  try {
    await withLibrary(async (library, storytree) => {
      const { arc, increment } = await plan(library);
      const second = (await workRecords(library).addIncrement({ arc, title: "Second", objective: "Do a second thing", body: "Second breakdown.", noneNeeded: "nothing to build" })).id;
      const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
      const context = { folder, library, project: library.name, session: "person:plan", server: storytree, claims: async () => [] } as unknown as SessionVerbContext;
      const inputs: Record<string, { parse(args: object): object }> = {};
      const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
      qualityTools().registerTools!((name, _description, input, act) => { tools[name] = act as never; inputs[name] = input as never; });
      const call = { library, storytree, project: library.name };
      const ledger = await openLedger(storytree);

      const briefed = await verbs.get("brief")!.act({ increment, slice: "plan" } as never, context, WORDS);
      for (const path of [/Brief saved to (\S+)/, /Return to (\S+)/]) saved.push(path.exec(briefed.text)?.[1] ?? "");
      assert.match(briefed.text, /SECRET BREAKDOWN of how to build it/);
      assert.match(briefed.text, /the plan slice of change/);
      assert.ok(briefed.next?.some(({ command }) => command === `quality take ${increment} --slice plan`), JSON.stringify(briefed.next));
      const awaiting = await (await openReviews(storytree)).awaiting(library.name, sliceChange(increment, "plan"));
      const taken = await verbs.get("take")!.act({ increment, slice: "plan", return: JSON.stringify(planReturn(awaiting!)) } as never, context, WORDS);
      assert.match(taken.text, new RegExp(`${sliceChange(increment, "plan")}#1`));

      const tool = await tools.quality_brief!(inputs.quality_brief!.parse({ increment: second, slice: "plan" }), call);
      const brief = tool.data!["brief"] as Brief;
      assert.deepEqual([brief.slice, brief.iteration, brief.change], ["plan", 1, sliceChange(second, "plan")]);
      assert.match(tool.text, /Second breakdown\./);
      const answered = await tools.quality_take!(inputs.quality_take!.parse({ increment: second, slice: "plan", return: planReturn(brief, { "plan-done": [{ part: "done", found: "Done names no check an agent can run" }] }) }), call);
      assert.match(answered.text, new RegExp(`${sliceChange(second, "plan")}#1`));
      const { hits } = await ledger.rows(library.name);
      assert.deepEqual(hits.map(({ check, slice, agent, file, line }) => ({ check, slice, agent, file, line })), [{ check: "plan-done", slice: "plan", agent: "planner", file: "done", line: 1 }]);
    });
  } finally {
    for (const file of saved) rmSync(file, { force: true });
    await removeTemp(folder);
  }
});

type Refusals = Record<string, string>;

interface PlanDoors {
  library: Library;
  story: string;
  folder: string;
  checkout: string;
  planned: string;
  another: () => Promise<string>;
  command: (verb: "brief" | "take", inputs: object) => Promise<string>;
  tool: (name: "quality_brief" | "quality_take", args: object) => Promise<{ text: string; data?: Record<string, unknown> }>;
  awaiting: (change: string) => Promise<Brief | undefined>;
}

async function planDoorsWorld(body: (world: PlanDoors) => Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "qa-plan-alone-"));
  try {
    const checkout = join(folder, "checkout");
    branchOnMain(checkout, "plant", { "packages/library/src/a.ts": "export const a = 1;\n" });
    await withLibrary(async (library, storytree) => {
      const { arc, increment, capability } = await plan(library);
      const story = ((await library.get(capability))!.fields as { story: string }).story;
      const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
      const context = { folder, library, project: library.name, session: "person:plan", server: storytree, claims: async () => [] } as unknown as SessionVerbContext;
      const inputs: Record<string, { parse(args: object): object }> = {};
      const tools: Record<string, (args: object, call: object) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
      qualityTools().registerTools!((name, _description, input, act) => { tools[name] = act as never; inputs[name] = input as never; });
      try {
        await body({
          library,
          story,
          folder,
          checkout,
          planned: increment,
          another: async () => (await workRecords(library).addIncrement({ arc, title: "Another", objective: "Do another thing", body: "b", noneNeeded: "nothing to build" })).id,
          command: async (verb, given) => {
            const { text } = await verbs.get(verb)!.act(given as never, context, WORDS);
            if (verb === "brief") savedBrief(text);
            return text;
          },
          tool: (name, args) => tools[name]!(inputs[name]!.parse(args), { library, storytree, project: library.name, folder }),
          awaiting: async (change) => (await openReviews(storytree)).awaiting(library.name, change),
        });
      } finally {
        const { forgetProjectQuality } = await import("../index.js");
        await forgetProjectQuality(storytree, library.name);
      }
    });
  } finally {
    await removeTemp(folder);
  }
}

async function planAloneAnswer(door: "command" | "tool", run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const { message } = error as Error;
    const alone = /\bplan\b/.test(message) && /\bincrement alone\b/.test(message);
    return alone && (door === "tool" || error instanceof VerbRefusal) ? "refused" : message;
  }
  return "accepted";
}

async function briefedAnyway(world: PlanDoors, increment: string): Promise<string> {
  const changes = [increment, drillChange(increment), drillChange(increment, world.checkout)].map((change) => sliceChange(change, "plan"));
  const issued = await Promise.all(changes.map(world.awaiting));
  return issued.every((brief) => brief === undefined) ? "nothing issued" : "a brief issued";
}

const each = (inputs: Record<string, object>, answer: string): Refusals => Object.fromEntries(Object.keys(inputs).map((name) => [name, answer]));

const commandInputs = (checkout: string): Record<string, object> => ({ diff: { diff: DIFF }, checkout: { checkout }, also: { also: [checkout] }, drill: { drill: true } });

const NOT_GIVEN = { drill: false, also: [] };

test("15.88 · `quality brief --slice plan` given a diff, a checkout, --also or --drill is refused as a plan reviewed from its increment alone, issuing no brief, and issues one given drill false and an empty also", async () => {
  await planDoorsWorld(async (world) => {
    const inputs = commandInputs(world.checkout);
    const answers: Refusals = {};
    for (const [name, given] of Object.entries(inputs)) {
      const increment = await world.another();
      const answer = await planAloneAnswer("command", () => world.command("brief", { increment, slice: "plan", ...given }));
      answers[name] = `${answer}; ${await briefedAnyway(world, increment)}`;
    }
    assert.deepEqual(answers, each(inputs, "refused; nothing issued"));

    await world.command("brief", { increment: world.planned, slice: "plan", ...NOT_GIVEN });
    assert.equal((await world.awaiting(sliceChange(world.planned, "plan")))?.iteration, 1);
  });
});

test("15.88 · `quality take --slice plan` given a diff, a checkout, --also or --drill is refused as a plan reviewed from its increment alone, recording no review, and records the return given drill false and an empty also", async () => {
  await planDoorsWorld(async (world) => {
    const inputs = commandInputs(world.checkout);
    const answers: Refusals = {};
    for (const [name, given] of Object.entries(inputs)) {
      const increment = await world.another();
      const change = sliceChange(increment, "plan");
      await world.command("brief", { increment, slice: "plan" });
      const returned = JSON.stringify(planReturn((await world.awaiting(change))!));
      const answer = await planAloneAnswer("command", () => world.command("take", { increment, slice: "plan", return: returned, ...given }));
      answers[name] = `${answer}; ${(await world.awaiting(change)) === undefined ? "a review recorded" : "nothing recorded"}`;
    }
    assert.deepEqual(answers, each(inputs, "refused; nothing recorded"));

    const change = sliceChange(world.planned, "plan");
    await world.command("brief", { increment: world.planned, slice: "plan" });
    const returned = JSON.stringify(planReturn((await world.awaiting(change))!));
    const taken = await world.command("take", { increment: world.planned, slice: "plan", return: returned, ...NOT_GIVEN });
    assert.match(taken, new RegExp(`^Recorded review ${change}#1: no hits\\.`));
  });
});

test("15.88 · the quality_brief tool's slice plan given a diff, a worktree, `also` or a drill is refused as a plan reviewed from its increment alone, issuing no brief, and issues one given drill false and an empty also", async () => {
  await planDoorsWorld(async (world) => {
    const inputs: Record<string, object> = { diff: { diff: DIFF }, worktree: { worktree: world.checkout }, also: { also: [world.checkout] }, drill: { drill: true } };
    const answers: Refusals = {};
    for (const [name, given] of Object.entries(inputs)) {
      const increment = await world.another();
      const answer = await planAloneAnswer("tool", () => world.tool("quality_brief", { increment, slice: "plan", ...given }));
      answers[name] = `${answer}; ${await briefedAnyway(world, increment)}`;
    }
    assert.deepEqual(answers, each(inputs, "refused; nothing issued"));

    const issued = (await world.tool("quality_brief", { increment: world.planned, slice: "plan", ...NOT_GIVEN })).data!.brief as Brief;
    assert.deepEqual([issued.change, issued.iteration], [sliceChange(world.planned, "plan"), 1]);
  });
});

test("15.88 · the quality_take tool's slice plan given a worktree, `also` or a drill is refused as a plan reviewed from its increment alone, recording no review, and records the return given drill false and an empty also", async () => {
  await planDoorsWorld(async (world) => {
    const inputs: Record<string, object> = { worktree: { worktree: world.checkout }, also: { also: [world.checkout] }, drill: { drill: true } };
    const answers: Refusals = {};
    for (const [name, given] of Object.entries(inputs)) {
      const increment = await world.another();
      const change = sliceChange(increment, "plan");
      const returned = planReturn((await world.tool("quality_brief", { increment, slice: "plan" })).data!.brief as Brief);
      const answer = await planAloneAnswer("tool", () => world.tool("quality_take", { increment, slice: "plan", return: returned, ...given }));
      answers[name] = `${answer}; ${(await world.awaiting(change)) === undefined ? "a review recorded" : "nothing recorded"}`;
    }
    assert.deepEqual(answers, each(inputs, "refused; nothing recorded"));

    const returned = planReturn((await world.tool("quality_brief", { increment: world.planned, slice: "plan" })).data!.brief as Brief);
    const taken = await world.tool("quality_take", { increment: world.planned, slice: "plan", return: returned, ...NOT_GIVEN });
    assert.match(taken.text, new RegExp(`^Recorded review ${sliceChange(world.planned, "plan")}#1: no hits\\.`));
  });
});

test("15.88 · 15.62 · the quality_brief tool's plan brief, given no worktree, lists the twin list of the plan's node found in the call's folder", async () => {
  await planDoorsWorld(async (world) => {
    mkdirSync(join(world.folder, "packages/quiet/src"), { recursive: true });
    writeFileSync(join(world.folder, "packages/quiet/package.json"), JSON.stringify({ name: "@storytree/quiet", story: world.story }));
    writeFileSync(join(world.folder, "packages/quiet/src/only.ts"), "export function lonely(p) {\n  return p.value + 1;\n}\n");

    const issued = await world.tool("quality_brief", { increment: world.planned, slice: "plan" });

    const { twins } = (issued.data!.brief as Brief).planned as unknown as { twins?: { node: string; pairs: unknown[] }[] };
    assert.deepEqual(twins?.map(({ node, pairs }) => ({ node, pairs })), [{ node: "quiet", pairs: [] }], issued.text);
  });
});

test("15.72 · `quality take --slice code --diff` on a brief read from a worktree is refused asking for the worktree, recording nothing, and the same return taken without --diff is recorded", async () => {
  await claimedWorktreeWorld(async ({ increment, main, worktree, sessions, act, brief }) => {
    const briefed = await brief(sessions[0], worktree);
    const review = Number(/Review (\d+) of the code slice/.exec(briefed.held)?.[1]);
    const diff = execFileSync("git", ["diff", "origin/main"], { cwd: worktree, encoding: "utf8" });
    assert.match(diff, /\+the claimed worktree's change/);

    await assert.rejects(act("take", { diff, return: returnFor(briefed.held) }, sessions[0], main), /\bworktree\b/);
    const taken = await act("take", { return: returnFor(briefed.held) }, sessions[0], main);
    assert.match(taken.text, new RegExp(`^Recorded review ${increment}/code#${review}: no hits\\.`), "the refused take recorded nothing, so this review is still the first");
  });
});

const HELD = "1.1 · A wrong secret is answered 404";
const INCREMENTS_OWN = "1.3 · A slow caller is timed out";
const PLANTED = "1.3 · A planted caller is let in";

const gitAs = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });

function commitVoice(dir: string, contracts: string[], files: Record<string, string>): void {
  const plan = { story: { title: "Talk by voice" }, capabilities: [{ title: "1 · Connector", proposed: false, contracts: contracts.map((title) => ({ title })) }] };
  for (const [file, text] of Object.entries({ "plugins/voice/plan.json": JSON.stringify(plan), ...files })) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  gitAs(dir, "add", ".");
  gitAs(dir, "commit", "-qm", "voice");
}

async function drillWorld(body: (world: { increment: string; factory: string; half: string; root: string; check: string; library: Library; reviews: Awaited<ReturnType<typeof openReviews>>; act: (verb: string, inputs: Record<string, unknown>, folder?: string) => Promise<{ text: string }> }) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "qa-verbs-drill-"));
  const ambient = process.env.STORYTREE_FACTORY;
  try {
    const project = join(root, "project");
    const factory = join(root, "factory");
    const half = join(root, "factory-wt");
    branchOnMain(project, "work", { "packages/forms/src/email.ts": "export const valid = 1;\n" });
    mkdirSync(factory);
    gitAs(factory, "init", "-q", "-b", "main");
    commitVoice(factory, [HELD], {
      "plugins/voice/package.json": JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }),
      "plugins/voice/src/door/capability.json": JSON.stringify({ capability: "1 · Connector" }),
      "plugins/voice/src/door/door.ts": "export const timeout = 10;\n",
    });
    gitAs(factory, "update-ref", "refs/remotes/origin/main", "HEAD");
    process.env.STORYTREE_FACTORY = factory;
    await withLibrary(async (library, storytree) => {
      const imported = await library.importPluginPlan("voice", JSON.parse(readFileSync(join(factory, "plugins/voice/plan.json"), "utf8")));
      const capability = (await library.list("capability")).find(({ fields }) => fields.story === imported.story)!.id;
      const arc = await workRecords(library).createArc({ title: "Voice grows", intent: "Voice does more", endState: "Voice does more", stories: [imported.story] });
      const increment = (await workRecords(library).addIncrement({ arc: arc.id, title: "Voice grows", objective: "Voice does more", body: "Red then green", capabilities: [capability] })).id;
      gitAs(factory, "worktree", "add", "-q", "-b", `claude/increment-${increment.replace(/^increment_/, "")}-voice`, half, "main");
      commitVoice(half, [HELD, INCREMENTS_OWN], { "plugins/voice/src/door/door.ts": "export const timeout = 30;\n", "plugins/voice/src/door/door.test.ts": DOOR_TEST });
      const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
      const check = (await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] })).id;
      const log = await openActivityLog(testServerUrl());
      const context = { folder: project, library, project: library.name, session: "person:test", server: storytree, log, claims: () => readClaims(log, library.name) } as unknown as SessionVerbContext;
      const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
      const act = async (verb: string, inputs: Record<string, unknown>, folder = project) => {
        const done = await verbs.get(verb)!.act(inputs as never, { ...context, folder }, WORDS);
        if (verb === "brief") savedBrief(done.text);
        return done;
      };
      try {
        await act("graduate", { check, part: "the same call on both sides of an equality", "enforced-by": "self-equal-assertion" });
        await body({ increment, factory, half, root, check, library, reviews: await openReviews(storytree), act });
      } finally {
        const { forgetProjectQuality } = await import("../index.js");
        await forgetProjectQuality(storytree, library.name);
        await log.close();
        await forgetProjectActivity(storytree, library.name);
      }
    });
  } finally {
    if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = ambient;
    await removeTemp(root);
  }
}

test("15.73 · `quality brief --drill --checkout` of a linked factory worktree on a branch carrying no increment id reads the plugin's plan from that worktree, and nothing of the one on the increment's branch", async () => {
  await drillWorld(async ({ increment, factory, root, act }) => {
    const drilled = join(root, "factory-drill");
    gitAs(factory, "worktree", "add", "-q", "-b", "drill/plant", drilled, "main");
    commitVoice(drilled, [HELD, PLANTED], { "plugins/voice/src/door/door.ts": "export const timeout = 0;\n" });

    const { text } = await act("brief", { increment, checkout: drilled, drill: true });

    assert.deepEqual([...text.matchAll(/^ {4}\S+ {2}(1\.\d · .+)$/gm)].map(([, title]) => title), [HELD, `${PLANTED}  (only in voice's plan)`], text);
    assert.doesNotMatch(text, /timeout = 30/);
  });
});

test("15.73 · `quality brief --drill` and `quality take --drill` with no --checkout read no factory worktree on the increment's branch, as the other half, for the plugin's plan or for graduated checks, and both read one named with --also", async () => {
  await drillWorld(async ({ increment, half, check, library, reviews, act }) => {
    const change = drillChange(increment);
    const drilled = async (also?: string[]) => {
      const given = { increment, drill: true, ...(also === undefined ? {} : { also }) };
      const { text } = await act("brief", given);
      const brief = (await reviews.awaiting(library.name, change))!;
      await act("take", { ...given, return: JSON.stringify({ review: brief.iteration, checks: brief.checks.map(({ id }) => ({ check: id, tripped: false, hits: [] })), contracts: brief.contracts.map(({ id }) => ({ contract: id, met: true, touched: false })) }) });
      return {
        ofTheIncrement: [...new Set(text.match(/timeout = 30|door\(1\), door\(1\)|A slow caller is timed out/g))].sort(),
        graduated: (await reviews.standing(library.name, change)).map(({ check: found, file, line }) => ({ check: found, file, line })),
      };
    };

    assert.deepEqual(await drilled(), { ofTheIncrement: [], graduated: [] });
    assert.deepEqual(await drilled([half]), {
      ofTheIncrement: ["A slow caller is timed out", "door(1), door(1)", "timeout = 30"],
      graduated: [{ check, file: "plugins/voice/src/door/door.test.ts", line: 2 }],
    });
  });
});

test("15.73 · `quality brief --drill --diff` run from a linked factory worktree reads no plugin plan from that folder, since a hand-given diff names no checkout: the plugin is crossed only", async () => {
  await drillWorld(async ({ increment, factory, root, act }) => {
    const drilled = join(root, "factory-drill");
    gitAs(factory, "worktree", "add", "-q", "-b", "drill/plant", drilled, "main");
    commitVoice(drilled, [HELD, PLANTED], { "plugins/voice/src/door/door.ts": "export const timeout = 0;\n" });
    const diff = String(gitAs(drilled, "diff", "main", "--", "plugins/voice/src"));

    const { text } = await act("brief", { increment, diff, drill: true }, drilled);

    assert.deepEqual([...text.matchAll(/^ {4}\S+ {2}(1\.\d · .+)$/gm)].map(([, title]) => title), [HELD], text);
    assert.match(text, /voice is crossed only/);
  });
});

const CONTINUED = "⤷ ";
const FIRST_FILE = "diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts";

const joined = (text: string) => text.replaceAll(`\n${CONTINUED}`, "");

function longLine(length: number, tag: string): string {
  const spaced = Array.from({ length: Math.ceil(length / 8) }, (_, i) => `${tag}${i}`).join(" ").slice(0, length / 2);
  const unspaced = Array.from({ length: Math.ceil(length / 8) }, (_, i) => `${tag}-${i};`).join("");
  return `${spaced}${unspaced}`.slice(0, length);
}

const manyLines = (count: number) => Array.from({ length: count }, (_, i) => `+export const value${i} = ${i};`).join("\n");

const padding = (length: number) => `${`\n+${"p".repeat(98)}`.repeat(Math.floor(length / 100))}${length % 100 === 0 ? "" : `\n${"p".repeat(length % 100 - 1)}`}`;

function broken(held: string): void {
  const longest = Math.max(...held.split("\n").map((line) => line.length));
  assert.ok(longest <= 1_900, `a line of the brief is ${longest} characters`);
}

function readInParts(held: string, saved: string, back?: string): void {
  const lines = held.split("\n");
  const first = lines[0]!;
  broken(held);
  assert.ok(held.length > 25_000, `the brief is longer than one read: ${held.length}`);
  assert.ok(first.includes(saved), `the first line names the saved copy ${saved}: ${first}`);
  if (back === undefined) assert.doesNotMatch(first, /-return\.json|return (?:to|at|path)/i, `the first line names no return path: ${first}`);
  else assert.ok(first.includes(back), `the first line names the return path ${back}: ${first}`);
  for (const [count, unit] of [[held.length, "characters"], [lines.length, "lines"]] as const) {
    assert.match(first, new RegExp(`(?<![\\d,])(?:${count}|${count.toLocaleString("en-US")}) ${unit}\\b`), `the first line says the saved text's ${count} ${unit}: ${first}`);
  }
  assert.match(first, /\bone read\b/i);
  assert.doesNotMatch(first, /\bfits (?:in |within )?one read\b/i);
  const worded = first.replaceAll(saved, "").replaceAll(back ?? saved, "").replace(/\(project [^)]*\)/, "");
  const ranges = [...worded.matchAll(/(?<![\w-])(\d+)-(\d+)(?![\w-])/g)].map((match) => [Number(match[1]), Number(match[2])] as const);
  assert.ok(ranges.length > 1, `the first line names the line ranges to read: ${first}`);
  assert.deepEqual(ranges.map(([from]) => from), [1, ...ranges.slice(0, -1).map(([, to]) => to + 1)], `the ranges follow one another from line 1: ${first}`);
  assert.equal(ranges.at(-1)![1], lines.length, `the last range ends at the last line: ${first}`);
  for (const [from, to] of ranges) {
    const length = lines.slice(from - 1, to).join("\n").length;
    assert.ok(to >= from && length <= 25_000, `lines ${from}-${to} are ${length} characters`);
  }
}

function savedCopy(text: string): string {
  const first = text.split("\n")[0]!;
  const from = first.indexOf(tmpdir());
  const saved = from === -1 ? undefined : /^[^,;)]*?\.txt/.exec(first.slice(from))?.[0];
  assert.ok(saved !== undefined, `the first line names a copy saved in the temporary folder: ${first}`);
  return saved;
}

function copiesOf(text: string): string[] {
  return readdirSync(tmpdir()).filter((name) => {
    if (!name.endsWith(".txt")) return false;
    try {
      const file = join(tmpdir(), name);
      return statSync(file).size === Buffer.byteLength(text) && readFileSync(file, "utf8") === text;
    } catch {
      return false;
    }
  });
}

async function longBriefWorld(body: (world: {
  library: Library;
  storytree: Parameters<typeof openLedger>[0];
  arc: string;
  increment: string;
  folder: string;
  written: Set<string>;
  act: (verb: string, inputs: Record<string, unknown>, session?: string) => Promise<{ text: string }>;
  brief: (inputs: Record<string, unknown>) => Promise<{ text: string; saved: string; back: string; held: string }>;
  tool: (args: object) => Promise<{ text: string }>;
}) => Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "qa-verbs-long-"));
  const written = new Set<string>();
  try {
    await withLibrary(async (library, storytree) => {
      const { arc, increment } = await plan(library);
      const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
      const act = (verb: string, inputs: Record<string, unknown>, session = "person:long") =>
        verbs.get(verb)!.act({ increment, ...inputs } as never, { folder, library, project: library.name, session, server: storytree, claims: async () => [] } as unknown as SessionVerbContext, WORDS) as Promise<{ text: string }>;
      const brief = async (inputs: Record<string, unknown>) => {
        const { text } = await act("brief", inputs);
        const saved = [...text.matchAll(/^Brief saved to (\S+)$/gm)].at(-1)?.[1];
        const back = [...text.matchAll(/^Return to (\S+)$/gm)].at(-1)?.[1];
        assert.ok(saved !== undefined && back !== undefined, `the brief prints where it is saved and where its return goes:\n${text.slice(-500)}`);
        written.add(saved).add(back);
        return { text, saved, back, held: readFileSync(saved, "utf8") };
      };
      const tools: Record<string, (args: object, call: { library: Library; storytree: typeof storytree; project: string }) => Promise<{ text: string }>> = {};
      qualityTools().registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
      const tool = (args: object) => tools.quality_brief!({ increment, ...args }, { library, storytree, project: library.name });
      await body({ library, storytree, arc, increment, folder, written, act, brief, tool });
    });
  } finally {
    for (const file of written) rmSync(file, { force: true });
    await removeTemp(folder);
  }
}

test("15.77 · `quality brief` of a brief longer than one read says on its first line its length in characters and lines, that one read does not show it, its saved and return paths and the line ranges that cover the saved file in order at 25,000 characters or less each, and breaks a 53,565-character line at 1,900 with ⤷, losing no character and halving no astral character at the first break or a continuation break", async () => {
  await longBriefWorld(async ({ brief }) => {
    const over = `+${longLine(53_564, "w")}`;
    const astral = `+${"a".repeat(1_898)}😀${"c".repeat(1_895)}😀${"e".repeat(100)}`;
    const diff = [FIRST_FILE, over, astral, manyLines(6_000)].join("\n");

    const { text, saved, back, held } = await brief({ slice: "code", diff });
    assert.equal(text, `${held}\n\nBrief saved to ${saved}\nReturn to ${back}`, "the brief printed is the brief saved, followed by its two paths");
    readInParts(held, saved, back);
    assert.deepEqual(text.split("\n").filter((line) => /\p{Surrogate}/u.test(line)), [], "no line holds half of an astral character");
    assert.ok(joined(held).split("\n").includes(astral), "both astral characters read back whole from the saved copy");
    assert.ok(joined(held).split("\n").includes(over), "the continuations joined give the long line back whole");
    assert.ok(joined(held).includes(diff), "no character of the diff is lost");
  });
});

test("15.77 · a brief within one read, up to exactly 25,000 characters, says no length, path or range on its first line, on both front doors, keeps a line of 1,900 characters whole and breaks a longer one, the quality_brief tool saving no copy of it; one character past one read it says them", async () => {
  await longBriefWorld(async ({ library, increment, brief, tool }) => {
    const opening = `Review 1 of the code slice of change ${increment} (project ${library.name}); packages it touches: library.`;
    const kept = `+${longLine(1_899, "k")}`;
    const over = `+${longLine(3_000, "o")}`;
    const diff = [FIRST_FILE, kept, over].join("\n");

    const fromTool = await tool({ slice: "code", diff });
    assert.deepEqual(copiesOf(fromTool.text), [], "the tool saves no copy of a brief within one read");
    const short = await brief({ slice: "code", diff });
    for (const [door, held] of [["quality brief", short.held], ["quality_brief", fromTool.text]] as const) {
      assert.equal(held.split("\n")[0], opening, door);
      broken(held);
      assert.ok(held.split("\n").includes(kept), `${door} keeps a line of 1,900 characters whole`);
      assert.ok(joined(held).includes(diff), `${door} loses no character of the longer line`);
    }

    const room = 25_000 - short.held.length;
    const exact = await brief({ slice: "code", diff: `${diff}${padding(room)}` });
    assert.equal(exact.held.length, 25_000);
    assert.equal(exact.held.split("\n")[0], opening, "a brief of exactly one read says none of it");
    const past = await brief({ slice: "code", diff: `${diff}${padding(room + 1)}` });
    readInParts(past.held, past.saved, past.back);
  });
});

test("15.77 · a plan slice's brief longer than one read says its length, saved path and line ranges with its long line broken and nothing lost, `quality brief` naming its return path and the quality_brief tool saving a copy and naming none", async () => {
  await longBriefWorld(async ({ library, arc, written, brief, tool }) => {
    const over = longLine(53_565, "b");
    const body = [over, ...Array.from({ length: 1_500 }, (_, i) => `Step ${i} of the build plan, as the planner wrote it.`)].join("\n");
    const add = async (title: string) => (await workRecords(library).addIncrement({ arc, title, objective: "Plan at length", body, noneNeeded: "nothing to build" })).id;
    const command = await add("By command");
    const served = await add("By tool");

    const planned = await brief({ increment: command, slice: "plan" });
    readInParts(planned.held, planned.saved, planned.back);
    assert.ok(joined(planned.held).includes(body), "the plan's body reads back whole");

    const fromTool = await tool({ increment: served, slice: "plan" });
    const saved = savedCopy(fromTool.text);
    written.add(saved);
    assert.equal(readFileSync(saved, "utf8"), fromTool.text, "the tool saves the text it gives");
    readInParts(fromTool.text, saved);
    assert.ok(joined(fromTool.text).includes(body));
  });
});

test("15.77 · the quality_brief tool saves a long brief's copy in the temporary folder, says its length, path and line ranges with no return path, and `quality take` does not take that copy for one of its briefs", async () => {
  await longBriefWorld(async ({ written, brief, tool, act }) => {
    const diff = [FIRST_FILE, manyLines(2_000)].join("\n");
    const commanded = await brief({ slice: "code", diff: FIRST_FILE });

    const fromTool = await tool({ slice: "code", diff });
    const saved = savedCopy(fromTool.text);
    written.add(saved);
    assert.equal(dirname(saved), join(tmpdir()), "the copy is in the temporary folder");
    assert.equal(readFileSync(saved, "utf8"), fromTool.text, "the tool saves the text it gives");
    assert.deepEqual(copiesOf(fromTool.text), [basename(saved)], "one copy of a long brief is saved");
    readInParts(fromTool.text, saved);
    assert.equal(readFileSync(commanded.saved, "utf8"), commanded.held, "the command's saved brief is left as it was");

    await assert.rejects(act("take", { slice: "code", diff }, "person:another"), (error: Error) => {
      assert.deepEqual([...error.message.matchAll(/--return @([^\s,]+)/g)].map((match) => match[1]), [commanded.back], `only the command's brief is listed: ${error.message}`);
      return true;
    });
  });
});

test("15.77 · the reports appended after a brief count toward one read: a checkout's brief short by itself, made long by its kill listing, says the saved text's length and ranges that reach the listing's last line", async () => {
  await longBriefWorld(async ({ library, storytree, increment, folder, brief }) => {
    const checkout = join(folder, "checkout");
    branchOnMain(checkout, "noted", { "packages/library/src/notes.md": "a note\n" });
    await openLedger(storytree);
    const ledger = await storytree.ownDatabase(LEDGER_DATABASE);
    const failing = (hit: number) => `packages/library/src/a.test.ts:${hit}:3 9.${hit} · ${"a kill run of the change names this test as failing ".repeat(4)}end ${hit}`;
    for (let hit = 1; hit <= 150; hit += 1) {
      await ledger.query(
        "INSERT INTO quality_kills (project, hit, change, test, red, failing, file, line, what) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [library.name, hit, increment, "packages/library/src/a.test.ts", true, JSON.stringify([failing(hit)]), "packages/library/src/a.ts", 2, "flip"],
      );
    }

    const { saved, back, held } = await brief({ checkout });
    assert.ok(held.indexOf("Kill runs") > 0 && held.indexOf("Kill runs") < 25_000, `the brief before its reports is within one read: ${held.indexOf("Kill runs")}`);
    readInParts(held, saved, back);
    assert.ok(joined(held).includes(failing(150)) && joined(held).includes(failing(1)), "every listed kill run is in the saved brief");
  });
});

test("15.77 · 15.25 · in a long brief with an over-long check question and an over-long line in the first repository's diff, the lines are broken and each diff still starts at the brief line its index names", async () => {
  const half = branchCheckout();
  try {
    writeFileSync(join(half, "packages/library/src/a.ts"), `export const a = 1;\nexport const b = 2;\nexport const long = "${"x".repeat(5_000)}";\n`);
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", "a long line"], { cwd: half });
    await longBriefWorld(async ({ library, brief }) => {
      const principle = await library.writeKnowledge("principle", { title: "A read shows its lines", description: "Lines a read shows whole.", statement: "A line is short enough to read.", why: "A cut line is unread.", howToApply: "Break it." });
      await library.writeKnowledge("check", { title: "Long question", description: "A check asked at length.", question: `Is any line unread? ${"and is it said at length ".repeat(250)}`, enforces: [principle.id] });
      const diff = ["diff --git a/packages/forest-world/src/camera.ts b/packages/forest-world/src/camera.ts", manyLines(2_000)].join("\n");

      const { saved, back, held } = await brief({ slice: "code", diff, also: [half] });
      readInParts(held, saved, back);
      const lines = held.split("\n");
      const starts = lines.slice(0, 40).flatMap((line) => /^ {2}.+, from line (\d+)$/.exec(line)?.[1] ?? []).map(Number);
      assert.deepEqual(starts.map((start) => lines[start - 1]), [worktreeChange(half).diff.split("\n")[0], diff.split("\n")[0]]);
    });
  } finally {
    await removeTemp(half);
  }
});
