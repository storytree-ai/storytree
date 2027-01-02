import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { force } from "./fixtures/force-engine.mjs";
import { command, lane, startingLibrary } from "./fixtures/lane.mjs";
import { CLAIM_REFUSED, runLane } from "./runner.mjs";

const seenAtStart = (folder, receipts) => `const fs=require('node:fs');let made=false;try{made=fs.statSync(${JSON.stringify(folder)}).isDirectory();}catch{}
  fs.appendFileSync(${JSON.stringify(receipts)},JSON.stringify({args:process.argv.slice(1),made})+'\\n');`;
const startsOf = async (receipts) => (await readFile(receipts, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
function assertPublishingPlace(paragraph, folder) {
  assert.ok(paragraph.includes(folder), `names ${folder}:\n${paragraph}`);
  assert.match(paragraph, /pull request's body/i, paragraph);
  assert.match(paragraph, /library text/i, paragraph);
  assert.match(paragraph, /\bwrite\b/i, paragraph);
  assert.match(paragraph, /\bnever\b[^.]*\bshared \/tmp\b/i, paragraph);
}

test("14.25 · a run with no name has a folder beside its log, made before its engine starts and named at the head of its brief, a handed-over one included, for a pull request's body or library text and never the shared /tmp", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  options.log = join(options.lanesDir, "night.log.review.log");
  const folder = join(options.lanesDir, "night.log.review.texts"), receipts = join(options.home, "starts.jsonl");
  options.commands.codex = command(seenAtStart(folder, receipts) + `console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;`);
  options.commands.claude = command(seenAtStart(folder, receipts));
  assert.equal(await runLane(options), 0, options.lines.join("\n"));
  const [first, handed, ...more] = await startsOf(receipts);
  assert.deepEqual([first.args[0], handed.args[0], more.length], ["exec", "-p", 0], "Codex ran, then Claude took its hand-over");
  assert.deepEqual([first.made, handed.made], [true, true], `${folder} stood when each engine started`);
  const given = await readFile(options.brief, "utf8");
  assert.ok(first.args[1].endsWith(`\n\n${given}`), `the brief it was given follows the paragraph:\n${first.args[1]}`);
  const paragraph = first.args[1].slice(0, -given.length - 2);
  assertPublishingPlace(paragraph, folder);
  assert.ok(!paragraph.includes("\n\n"), `one paragraph:\n${paragraph}`);
  assert.ok(handed.args[1].includes(paragraph), `the handed-over brief names the same folder:\n${handed.args[1]}`);
  assert.ok(!handed.args[1].includes(join(options.lanesDir, "night.log.review.claude.texts")), handed.args[1]);
});

test("14.25 · a run that opens an increment has the folder, made before its engine starts and named at the head of its brief, before what the runner did for it; one whose claim is refused makes none", async (t) => {
  const options = await lane(t);
  const folder = join(options.lanesDir, "lane.texts"), receipts = join(options.home, "starts.jsonl");
  options.commands.claude = command(seenAtStart(folder, receipts));
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  await force(options, "claude");
  const refused = startingLibrary({ refuse: "increment_abc is held by Claude Code session other: theirs." });
  assert.equal(await runLane({ ...options, storytree: refused.storytree }), CLAIM_REFUSED, options.lines.join("\n"));
  assert.equal(existsSync(folder), false, "a lane whose claim is refused makes no folder");

  assert.equal(await runLane({ ...options, storytree: startingLibrary().storytree }), 0, options.lines.join("\n"));
  const [ran] = await startsOf(receipts);
  assert.equal(ran.made, true, `${folder} stood when the engine started`);
  const brief = ran.args[1], opened = brief.indexOf("## Started for you by the lane runner");
  assert.ok(opened > 0, `the paragraph comes before what the runner did:\n${brief}`);
  assertPublishingPlace(brief.slice(0, opened), folder);
  assert.ok(brief.endsWith(await readFile(options.brief, "utf8")), `followed by the brief it was given:\n${brief}`);
});
