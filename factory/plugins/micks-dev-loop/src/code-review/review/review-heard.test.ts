import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Library, Storytree } from "@storytree/library";
import { PLUGIN_INTERFACE } from "@storytree/plugin-loader/factory";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import "../testing/no-host-factory.js";
import { withLibrary } from "../testing/pg.js";
import { branchCheckout, plan, sliceReturn } from "../testing/review-fixtures.js";
import { LIVE, LINE, LIST, TIP, body, change, escaped, driveAt, reviewPlan, reviewCode, judged, drove, world, storedReadings, registered, command, atTheClock } from "../testing/review-words-world.js";
import { briefText, drivesPrompt, drivesText, factoryPlugins, openReviews, sliceChange, worktreeChange, type Reviews } from "../index.js";

const HEARD_TEXT = "HEARD-TEXT: you have 172 FYIs, the first says the merge queue is on";

function heardFiles(t: TestContext): { first: string; second: string; empty: string; missing: string } {
  const root = mkdtempSync(join(tmpdir(), "qa-words-heard-"));
  t.after(() => removeTemp(root));
  const folder = join(root, "qa-increment_0123456789ab-pictures");
  mkdirSync(folder);
  const [first, second, empty] = ["1-catch_up.txt", "2-catch_up.txt", "3-catch_up.txt"].map((name) => join(folder, name)) as [string, string, string];
  writeFileSync(first, HEARD_TEXT);
  writeFileSync(second, `${HEARD_TEXT}, page two`);
  writeFileSync(empty, "");
  return { first, second, empty, missing: join(folder, "4-catch_up.txt") };
}

function heard(guardrail: string, verdict: "passed" | "failed", files: readonly string[]) {
  return { guardrail, verdict, ...(verdict === "failed" ? { why: `${guardrail} is told twice` } : {}), heard: files, trace: "ran quality hear and read the saved text", minutes: 3 };
}

async function storedVerdict(library: Library, storytree: Storytree, increment: string, guardrail: string) {
  const [reading] = await storedReadings(library, storytree, increment);
  const verdict = reading?.verdicts.find((one) => one["guardrail"] === guardrail);
  assert.ok(verdict, `${guardrail} is stored: ${JSON.stringify(reading)}`);
  return verdict["evidence"] as { heard?: string[]; pictures?: string[] };
}

function naming(text: string, id: string): string {
  const line = text.split("\n").find((one) => one.includes(id));
  assert.ok(line, `a line names ${id}:\n${text}`);
  return line;
}

test("15.105 · `quality take --drives` takes a line of his words answered with the files it heard and no picture, stores their paths and not their text, prints them as heard, and a later brief lists the passed one by the file it heard", async (t) => {
  atTheClock(t, LIVE);
  const files = heardFiles(t);
  const checkout = branchCheckout();
  t.after(() => removeTemp(checkout));
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST, TIP] }]);
    const coded = sliceChange(increment, "code");
    await reviewPlan(library, reviews, increment);
    const brief = await reviews.brief(library, coded, worktreeChange(checkout));
    await reviews.take(library.name, coded, sliceReturn(brief));
    const [list, tip] = [driveAt(brief, LIST), driveAt(brief, TIP)];

    const { text } = await command(library, storytree)("take")({ increment, drives: JSON.stringify({ review: 1, drives: [judged(panel, "passed"), heard(list, "failed", [files.first, files.second]), heard(tip, "passed", [files.second])] }) }) as { text: string };

    for (const [id, listed] of [[list, [files.first, files.second]], [tip, [files.second]]] as const) {
      const line = naming(text, id);
      assert.ok(/heard/i.test(line) && listed.every((file) => line.includes(file)), `the take prints what ${id} heard: ${line}`);
      assert.doesNotMatch(line, /\bevidence\b/, `a drive answered with no picture prints no picture evidence: ${line}`);
      const evidence = await storedVerdict(library, storytree, increment, id);
      assert.deepEqual(evidence.heard, listed);
      assert.deepEqual(evidence.pictures ?? [], []);
    }
    assert.ok(!text.includes("HEARD-TEXT") && !JSON.stringify(await storedReadings(library, storytree, increment)).includes("HEARD-TEXT"), "the text stays in its files");

    const later = await reviews.brief(library, coded, worktreeChange(checkout));
    const passed = briefText(later).split("\n").find((one) => one.includes(tip) && one.includes("passed at review 1"));
    assert.ok(passed !== undefined && passed.includes(files.second) && /heard/i.test(passed) && !/pictures:/.test(passed), `the passed drive is listed by what it heard: ${passed ?? briefText(later)}`);
  });
});

test("15.105 · the quality_take tool records the heard files a drive of his words gives in place of a picture", async (t) => {
  atTheClock(t, LIVE);
  const files = heardFiles(t);
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST] }]);
    await reviewPlan(library, reviews, increment);
    const list = driveAt(await reviewCode(library, reviews, increment), LIST);

    const { text } = await registered()("quality_take")({ increment, drives: { review: 1, drives: [judged(panel, "passed"), { ...heard(list, "passed", [files.first]), pictures: ["seen.png"] }] } }, library, storytree);

    assert.ok(naming(text, list).includes(`(evidence seen.png; heard ${files.first}; trace `), `both kinds of evidence are printed apart: ${naming(text, list)}`);

    assert.deepEqual((await storedVerdict(library, storytree, increment, list)).heard, [files.first]);
  });
});

test("15.105 · a failure whose evidence is heard text is the change's own and counts at the bound, though its file sits in another increment's pictures folder", async (t) => {
  const files = heardFiles(t);
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST] }]);
    const coded = sliceChange(increment, "code");
    await reviewPlan(library, reviews, increment);
    let list = "";
    for (const [review, more] of [[1, "a"], [2, "b"], [3, "c"]] as const) {
      list = driveAt(await reviewCode(library, reviews, increment, change(more)), LIST);
      await drove(library, reviews, increment, review, [judged(panel, "passed"), heard(list, "failed", [files.first])]);
    }

    assert.deepEqual(await reviews.failed(library.name, coded), [{ guardrail: list, why: `${list} is told twice` }]);
    await assert.rejects(reviews.brief(library, coded, change("d")), /no further review runs/);
  });
});

test("15.105 · `quality take --drives` refuses, recording nothing, heard files that are missing or empty or none, and heard files on a drive that is not a line of his words", async (t) => {
  atTheClock(t, LIVE);
  const files = heardFiles(t);
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST] }]);
    await reviewPlan(library, reviews, increment);
    const list = driveAt(await reviewCode(library, reviews, increment), LIST);
    const take = command(library, storytree)("take");
    const given = (guardrail: object, line: object) => take({ increment, drives: JSON.stringify({ review: 1, drives: [guardrail, line] }) });
    const sound = heard(list, "passed", [files.first]);

    for (const bad of [files.missing, files.empty]) {
      await assert.rejects(given(judged(panel, "passed"), heard(list, "passed", [files.first, bad])), (error: Error) => {
        assert.ok(error.message.includes(list) && error.message.includes(bad), `the drive and the file at fault are named: ${error.message}`);
        return true;
      });
    }
    await assert.rejects(given(judged(panel, "passed"), heard(list, "passed", [])), new RegExp(escaped(list)));
    for (const onGuardrail of [{ ...judged(panel, "passed"), heard: [files.first] }, { ...heard(panel, "passed", [files.first]), minutes: undefined }]) {
      await assert.rejects(given(onGuardrail, sound), new RegExp(`${escaped(panel)}[^\\n]*heard`, "i"));
    }
    assert.deepEqual(await storedReadings(library, storytree, increment), [null], "nothing is recorded");
  });
});

function factoryCheckout(): string {
  const dir = branchCheckout();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  mkdirSync(join(dir, "plugins/voice/src/bins"), { recursive: true });
  writeFileSync(join(dir, "plugins/voice/src/bins/voice.ts"), "export const door = 1;\n");
  git("add", ".");
  git("commit", "-qm", "the voice door");
  return dir;
}

test("15.106 · the drives brief of a line of his words gives the `quality hear` command, with `--factory` naming the factory worktree the review read and only then, and says the saved text is judged against his words and stays on the box", async (t) => {
  const factory = factoryCheckout();
  const other = branchCheckout();
  t.after(() => removeTemp(factory));
  t.after(() => removeTemp(other));
  await withLibrary(async (library, storytree) => {
    const { increment, reviews } = await world(library, storytree, []);
    const coded = sliceChange(increment, "code");
    const read = async () => drivesText(await drivesPrompt(library, await reviews.drives(library.name, increment)));
    const briefedOn = async (diff: Parameters<Reviews["brief"]>[2], halves: readonly string[] = []) => {
      const brief = await reviews.brief(library, coded, diff, undefined, undefined, halves.map((half) => worktreeChange(half)));
      await reviews.take(library.name, coded, sliceReturn(brief));
      return read();
    };
    const commandIn = (text: string) => {
      const line = text.split("\n").find((one) => one.includes("quality hear"));
      assert.ok(line, `the drives brief gives the quality hear command:\n${text}`);
      assert.ok(line.includes(`quality hear ${increment} --ask @`), `for this increment, with its step file: ${line}`);
      return line;
    };
    const factoryIn = (text: string) => {
      const named = /--factory\s+["']?([^\s"'`]+)/.exec(commandIn(text))?.[1];
      return named === undefined ? undefined : realpathSync.native(named);
    };
    assert.doesNotMatch(await briefedOn(change("none")), /quality hear/, "with no line of his there is nothing to hear");

    await workRecords(library).editIncrement(increment, { body: body({ line: LINE, places: [LIST] }) });
    await reviewPlan(library, reviews, increment);

    const alone = await briefedOn(change("a"));
    assert.equal(factoryIn(alone), undefined);
    assert.doesNotMatch(alone, /--factory/);
    const lines = alone.split("\n");
    assert.ok(lines.some((one) => /saved/i.test(one) && /judg/i.test(one) && /his words/i.test(one)), `the saved text is judged against his words:\n${alone}`);
    assert.match(alone, /stays on (the|this) (Mint )?box/i);
    assert.match(alone, /"heard"/, "and how its answer gives the files");

    assert.equal(factoryIn(await briefedOn(change("b"), [other])), undefined, "another half with no voice door is no factory");
    assert.equal(factoryIn(await briefedOn(change("c"), [other, factory])), realpathSync.native(factory), "the factory half");
    assert.equal(factoryIn(await briefedOn(worktreeChange(factory))), realpathSync.native(factory), "the factory worktree read as the change itself");
  });
});

test("15.106 · the drives brief's `quality hear` command puts a factory folder whose path holds a space in quotes, whole, after `--factory`", async (t) => {
  const parent = mkdtempSync(join(tmpdir(), "qa words spaced "));
  t.after(() => removeTemp(parent));
  const factory = join(parent, "the factory");
  renameSync(factoryCheckout(), factory);
  await withLibrary(async (library, storytree) => {
    const { increment, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST] }]);
    const coded = sliceChange(increment, "code");
    await reviewPlan(library, reviews, increment);
    const brief = await reviews.brief(library, coded, worktreeChange(factory));
    await reviews.take(library.name, coded, sliceReturn(brief));

    const text = drivesText(await drivesPrompt(library, await reviews.drives(library.name, increment)));

    const command = text.split("\n").find((one) => one.includes("quality hear"));
    assert.ok(command, `the drives brief gives the quality hear command:\n${text}`);
    const named = /--factory "([^"]+)"/.exec(command)?.[1];
    assert.ok(named !== undefined, `the folder is given in quotes: ${command}`);
    assert.equal(realpathSync.native(named), realpathSync.native(factory));
  });
});

test("15.105 · `quality take --drives` refuses, recording nothing, a heard file that is a folder or not a path, heard given as one path rather than a list, and a line of his words giving neither heard files nor a picture", async (t) => {
  atTheClock(t, LIVE);
  const files = heardFiles(t);
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST] }]);
    await reviewPlan(library, reviews, increment);
    const list = driveAt(await reviewCode(library, reviews, increment), LIST);
    const take = command(library, storytree)("take");
    const given = (line: object) => take({ increment, drives: JSON.stringify({ review: 1, drives: [judged(panel, "passed"), line] }) });

    for (const bad of [dirname(files.first), 7]) {
      await assert.rejects(given({ ...heard(list, "passed", []), heard: [files.first, bad] }), (error: Error) => {
        assert.ok(error.message.includes(`drive ${list} names heard file ${bad}, which is missing or empty`), error.message);
        return true;
      });
    }
    await assert.rejects(given({ ...heard(list, "passed", []), heard: files.first }), new RegExp(`${escaped(list)} names no heard file`));
    await assert.rejects(given({ guardrail: list, verdict: "passed", trace: "ran quality hear", minutes: 3 }), new RegExp(`${escaped(list)} names no picture`));
    assert.deepEqual(await storedReadings(library, storytree, increment), [null], "nothing is recorded");
  });
});

function voiceRepo(t: TestContext): { factory: string; git: (...args: string[]) => void; worktree: string } {
  const root = mkdtempSync(join(tmpdir(), "qa-words-voice-"));
  t.after(() => removeTemp(root));
  const factory = join(root, "factory");
  const git = (...args: string[]) => void execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: factory });
  mkdirSync(join(factory, "plugins/voice/src/bins"), { recursive: true });
  writeFileSync(join(factory, "plugins/voice/package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
  writeFileSync(join(factory, "plugins/voice/plan.json"), JSON.stringify({ story: { title: "Talk by voice" }, capabilities: [{ title: "1 · Connector", proposed: false, contracts: [{ title: "1.1 · A wrong secret is answered 404" }] }] }));
  writeFileSync(join(factory, "plugins/voice/src/bins/voice.ts"), "export const door = 1;\n");
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "the voice plugin");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return { factory, git, worktree: join(root, "wt") };
}

test("15.106 · a brief given as a diff, of a change to the factory's voice plugin, names the factory worktree it read after `--factory`, and with no such worktree its drives brief gives `quality hear` with no `--factory`", async (t) => {
  const { factory, git, worktree } = voiceRepo(t);
  await withLibrary(async (library, storytree) => {
    const imported = await library.importPluginPlan("voice", JSON.parse(readFileSync(join(factory, "plugins/voice/plan.json"), "utf8")));
    const capability = (await library.list("capability")).find(({ fields }) => fields.story === imported.story)!;
    const arc = await workRecords(library).createArc({ title: "Voice grows", intent: "Voice does more", endState: "Voice does more", stories: [imported.story] });
    const { id: increment } = await workRecords(library).addIncrement({ arc: arc.id, title: "Voice grows", objective: "Voice does more", body: body({ line: LINE, places: [LIST] }), capabilities: [capability.id] });
    await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
    const reviews = await openReviews(storytree, () => LIVE);
    const coded = sliceChange(increment, "code");
    await reviewPlan(library, reviews, increment);
    const readBrief = async (more: string) => {
      const brief = await reviews.brief(library, coded, change(more), undefined, factoryPlugins(factory, increment));
      await reviews.take(library.name, coded, sliceReturn(brief));
      const text = drivesText(await drivesPrompt(library, await reviews.drives(library.name, increment)));
      const line = text.split("\n").find((one) => one.includes("quality hear"));
      assert.ok(line, `the drives brief gives the quality hear command:\n${text}`);
      return { brief, line };
    };

    const crossed = await readBrief("crossed");
    assert.ok(crossed.brief.factory?.crossed, "the plugin is crossed only, with no worktree carrying the id");
    assert.doesNotMatch(crossed.line, /--factory/);

    git("worktree", "add", "-q", "-b", `claude/increment-${increment.slice("increment_".length)}-a1b2c3`, worktree, "main");
    writeFileSync(join(worktree, "plugins/voice/src/door.ts"), "export const timeout = 30;\n");
    execFileSync("git", ["add", "--", "plugins/voice/src/door.ts"], { cwd: worktree });

    const read = await readBrief("read");
    const [, quoted, bare] = /--factory (?:"([^"]+)"|(\S+))/.exec(read.line) ?? [];
    const named = quoted ?? bare;
    assert.ok(named !== undefined, `the factory worktree is named: ${read.line}`);
    assert.equal(realpathSync.native(named), realpathSync.native(worktree));
  });
});
