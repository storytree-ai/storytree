import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { poolRules } from "./queue.mjs";

const RUNNER = "factory/plugins/micks-agent-runner/src";
const REPOSITORY = new URL("../../../../", import.meta.url);

const rulesOf = (text) => text.split(/\n(?=- )/);

const cloudBrief = async () => (await readFile(new URL("./pool-brief-cloud.md", import.meta.url), "utf8")
  .catch((error) => assert.fail(`src/pool-brief-cloud.md is not shipped: ${error.message}`))).replace(/\r\n/g, "\n");

function says(text, what, ...patterns) {
  assert.ok(rulesOf(text).some((rule) => patterns.every((pattern) => pattern.test(rule))), `no rule says ${what} (${patterns.join(" ")}):\n${text}`);
}

test("14.23 · a box build lane's rules tell a lane whose increment names a cloud lane's branch to continue from the newest one, and to build from main instead once a pull request from it is merged or closed or the branch is gone", async () => {
  const brief = await poolRules("");
  const found = rulesOf(brief).filter((rule) => rule.includes("Cloud lane branch: <branch>"));
  assert.ok(found.length > 0, `no rule names the line "Cloud lane branch: <branch>":\n${brief}`);
  const rule = found.join("\n");

  assert.match(rule, /newest|latest|most recent/i, rule);
  const asked = /gh api [^\n`]*repos\/storytree-ai\/storytree\/pulls\?[^\n`"]*/.exec(rule)?.[0];
  assert.ok(asked, `asks for the branch's pull requests through the REST API: ${rule}`);
  assert.match(asked, /\bstate=all\b/, "merged and closed pull requests are listed too");
  assert.match(asked, /\bhead=storytree-ai:<branch>/, asked);
  assert.match(rule, /git fetch origin <branch>/, rule);
  assert.match(rule, /git merge\b/, rule);
  assert.match(rule, /\bworktree\b/i, rule);
  assert.match(rule, /\bcontinue\b/i, rule);
  assert.match(rule, /merged or closed|closed or merged|merged or was closed/i, rule);
  const spent = rule.split(/(?<=\.)\s+|\n/).filter((one) => /\b(merged|closed|gone)\b/i.test(one) && !/\bnone\b/i.test(one));
  for (const end of ["merged", "closed", "gone"]) assert.ok(spent.some((one) => new RegExp(`\\b${end}\\b`, "i").test(one) && /\bbuild\b[^.]*\bfrom main\b/i.test(one)), `${end} means building from main: ${rule}`);
  assert.deepEqual(spent.filter((one) => /\bcontinu/i.test(one)), [], `nothing merged, closed or gone is continued from: ${rule}`);
  assert.match(rule, /(update-ref -d refs\/remotes\/|branch (-dr|-rd|-d -r|-r -d) )origin\/<branch>/, `removes the earlier branch's remote ref: ${rule}`);
  assert.match(rule, /before\b[^.]*\breview\b/i, rule);
  assert.match(rule, /\bledger\b/i, `the earlier reviews still stand in the ledger: ${rule}`);
});

test("39.1 · the shipped cloud brief sends a build lane to the pool brief beside it, says what the lane does for itself that a box lane's runner does, and names only files that stand in the checkout, none of packages/agent-pool", async () => {
  const brief = await cloudBrief();

  says(brief, "to read pool-brief.md whole and keep it except where this differs", /pool-brief\.md/, /\bwhole\b/i, /except|differ|unless|overrid/i);
  says(brief, "that no runner claimed, made a worktree or named the session, so it claims first and ends if refused", /\brunner\b/i, /\bclaim/i, /\bworktree\b/i, /\bnamed?\b|name_session|session name/i, /\bfirst\b|\bbefore\b/i, /\brefus/i, /\bends?\b/i);
  says(brief, "that {checkout} and {home} are its own clone and home folder", /\{checkout\}/, /\{home\}/, /\bclone\b/i, /home (folder|directory)/i);
  says(brief, "to push at its first commit and after each later one to the branch its harness allows", /\bpush/i, /first commit/i, /\b(each|every)\b/i, /\bharness\b/i);
  says(brief, "to write the branch on its increment", /Cloud lane branch: <branch>/, /\bincrement\b/i);
  says(brief, "that its pull request's body holds the increment line", /pull request/i, /\bbody\b/i, /\bIncrement: <[^>\n]+>/);
  says(brief, "never to land unreviewed without storytree quality", /storytree quality/, /never lands? unreviewed|never lands?\b[^.]*without[^.]*review/i);
  says(brief, "that a picture or look added at plan review makes the increment the Mint box's", /plan review/i, /\bpicture\b|\blook\b/i, /\bMint\b/i);
  says(brief, "to hand over with this runner's watch.mjs", new RegExp(`${RUNNER}/watch\\.mjs handover`));
  says(brief, "to close itself out", /close_out|session close-out/, /yourself|itself|no runner/i);
  says(brief, "that its report is a paragraph on its increment's body", /Cloud lane report/, /\bincrement\b/i, /\bbody\b/i);

  assert.doesNotMatch(brief, /packages\/agent-pool/);
  const named = brief.match(/(?<![\w./-])(?:factory|packages|scripts|\.claude)\/[\w./-]*\.(?:mjs|js|ts|json|md|sh|yml)\b/g) ?? [];
  assert.deepEqual(named.filter((path) => !existsSync(new URL(path, REPOSITORY))), [], "every repository file it names stands in the checkout");
});

test("39.2 · the shipped cloud brief tells a question prep session to prep or score only the question its payload names, change only the library, and record ok or failed there under the attempt's name", async () => {
  const brief = await cloudBrief();
  says(brief, "that a prep session reads it alone, without the pool brief", /prep/i, /\balone\b|\b(without|not|never)\b[^.]*pool[- ]brief/i);
  const rules = rulesOf(brief).filter((rule) => rule.includes("schedule ran process_04f988e3237f"));
  assert.equal(rules.length, 1, `one rule records a prep attempt's outcome:\n${brief}`);
  const [rule] = rules;

  assert.match(rule, /Question prep <attempt> for <question>/, rule);
  assert.match(rule, /library read process_04f988e3237f|\bprocess_04f988e3237f\b[^.]*prep session/i, rule);
  assert.match(rule, /only the library/i, rule);
  assert.match(rule, /no claim/i, rule);
  assert.match(rule, /no worktree/i, rule);
  assert.match(rule, /no pull request/i, rule);

  const sentences = rule.split(/(?<=\.)\s+/);
  const worked = sentences.filter((one) => /\bPREP SESSION\b|\bsteps 4 to 11\b/.test(one));
  assert.ok(worked.length > 0 && worked.every((one) => /\b(that|the) (one |named )?question only\b|\bonly (that|the) (one |named )?question\b/i.test(one)), `it preps and scores the one question the payload names: ${rule}`);
  assert.ok(sentences.some((one) => /\b(leave|leaving|never|not)\b[^.]*\bothers?\b|\bothers?\b[^.]*\bown attempts?\b/i.test(one)), `the other questions are left to their own attempts: ${rule}`);
  const own = rule.split(/[.;,]\s+| and (?=leave\b|never\b)/).filter((clause) => !/\bothers?\b/i.test(clause));
  assert.ok(own.some((clause) => /\bscor/i.test(clause) && /\b(only|names?|named)\b/i.test(clause)), `it scores the question the payload names: ${rule}`);

  assert.match(rule, /--outcome failed --note "[^"]*\[attempt=<attempt>\]"/, rule);
  const ok = rule.slice(0, rule.indexOf("--outcome failed"));
  assert.match(ok, /would-be answer/i, rule);
  assert.match(ok, /prep mark/i, rule);
  assert.match(ok, /\bor\b[^`]*\bretired\b[^`]*\bstanding rule\b[^`]*\bstep 7a\b/i, `a retirement under a standing rule is ok too: ${rule}`);
  const notes = [...ok.matchAll(/--outcome ok --note "([^"]*) \[attempt=<attempt>\]"/g)].map((found) => found[1]);
  assert.ok(notes.some((note) => /\bstep 10\b/.test(note) && /\b7a\b/.test(note)), `a prep's note is step 10's line, or step 7a's: ${rule}`);
  assert.ok(notes.some((note) => /\bverdicts?\b/i.test(note)), `a score's note is its verdicts: ${rule}`);
  assert.ok(ok.split(/(?<=\.)\s+/).some((one) => /\bsettled\b/i.test(one) && /\b(score|verdicts)\b[^,`]*\b(recorded|written)\b|\brecorded\b[^,`]*\b(score|verdicts)\b/i.test(one)), `a settled question's recorded score is ok too: ${rule}`);
});

test("39.3 · the shipped cloud brief tells a lane that cannot reach the library to wait up to an hour in its turn, what to do on exit 75, 0 and 1, and to push, report and say so before it stops, never on GitHub", async () => {
  const brief = await cloudBrief();
  const rules = rulesOf(brief).filter((rule) => rule.includes("library-wait.mjs"));
  assert.equal(rules.length, 1, `one rule names the wait command:\n${brief}`);
  const [rule] = rules;

  assert.match(rule, /cannot reach the library/i, rule);
  assert.match(rule, /Cloudflare Access/, rule);
  assert.match(rule, /\b401\b/, rule);
  assert.match(rule, /\b403\b/, rule);
  assert.ok(rule.includes(`node --import tsx ${RUNNER}/library-wait.mjs`), rule);
  assert.ok(existsSync(new URL(`${RUNNER}/library-wait.mjs`, REPOSITORY)), "the wait command it names stands in the checkout");
  assert.match(rule, /foreground/i, rule);
  assert.match(rule, /longest time limit/i, rule);
  assert.match(rule, /never end(ing)? (the|your|a|its) turn/i, rule);
  assert.match(rule, /\bhour\b/i, rule);

  const marks = [...rule.matchAll(/\bexits?(?: code)? `?(75|0|1)\b/gi)];
  const on = (code) => {
    const at = marks.findIndex((mark) => mark[1] === code);
    assert.ok(at >= 0, `says what to do on exit ${code}: ${rule}`);
    const next = marks.slice(at + 1).find((mark) => mark[1] !== code);
    return rule.slice(marks[at].index, next?.index);
  };
  assert.match(on("75"), /command it prints/i);
  const back = on("0");
  assert.match(back, /claim/i);
  assert.match(back, /another lane/i);
  assert.match(back, /push/i);
  assert.match(back, /\bend\b/i);

  const over = on("1");
  const report = `node --import tsx ${RUNNER}/lane-report.mjs`;
  const reported = over.indexOf(report);
  assert.ok(reported >= 0, `once the hour is over it runs lane-report: ${over}`);
  assert.ok(existsSync(new URL(`${RUNNER}/lane-report.mjs`, REPOSITORY)), "the report command it names stands in the checkout");
  const committed = over.search(/\bcommit/i), pushed = over.search(/\bpush/i);
  assert.ok(committed >= 0 && committed < reported && pushed >= 0 && pushed < reported, `commits and pushes before the report: ${over}`);
  assert.ok(over.toLowerCase().lastIndexOf("last message") > reported, `reports before the last message: ${over}`);
  for (const flag of ["--increment", "--cause", "--error @", "--doing @"]) assert.ok(over.includes(flag), `gives ${flag}: ${over}`);
  assert.match(over, /full error/i);
  assert.match(over, /no retry|(do not|don't|never) (retry|run it (again|twice))|without retrying|run it once/i);
  assert.match(over, /which of the two|cause/i);
  assert.match(over, /printed line|line it prints|prints[^.]*\bline\b|\bline\b[^.]*print/i);
  assert.match(over, /\bstop\b/i);
  assert.match(over, /never\b[^.]*\bGitHub\b/i);
});
