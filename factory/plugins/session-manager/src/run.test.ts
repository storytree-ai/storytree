import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { boxProjects, startRun, tellOwner } from "./run.js";
import * as manager from "./run.js";
import "./testing/private-home.js";

const now = new Date("2026-10-27T02:15:00.000Z");
const instructions = "---\nname: mint-box-overnight-manager\n---\n\nYou are the SESSION MANAGER.\n";

function fakeRunLane(dir: string, exit: number) {
  const script = path.join(dir, "run-lane.sh");
  writeFileSync(script, `printf '%s\\n' "$PWD" "$@" > "${path.join(dir, "called").replace(/\\/g, "/")}"\nexit ${exit}\n`);
  return ["sh", script];
}

test("1.1 · a scheduled run hands run-lane.sh its brief, log and error files from the storytree checkout, and marks its end", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const repoDir = mkdtempSync(path.join(os.tmpdir(), "checkout-"));
  const { code, files } = startRun({ instructions, runsDir: path.join(dir, "storytree-lanes", "manager-runs"), runLane: fakeRunLane(dir, 0), repoDir, env: process.env, now });
  assert.equal(code, 0);
  const called = readFileSync(path.join(dir, "called"), "utf8").trim().split("\n");
  assert.deepEqual(called.slice(1), [files.brief, files.log, files.err]);
  assert.equal(path.basename(files.brief), "manager-run-2026-10-27T02-15-00-000Z.brief.md");
  const brief = readFileSync(files.brief, "utf8");
  assert.match(brief, /^# A scheduled session manager run on the Mint box \(2026-10-27T02:15:00\.000Z\)/);
  assert.match(brief, /You are the SESSION MANAGER\./);
  assert.doesNotMatch(brief, /name: mint-box-overnight-manager/);
  assert.equal(readFileSync(files.ended, "utf8").trim(), "0");
});

test("1.2 · a run whose engine fails still marks its end, with the failing code, and returns it", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const { code, files } = startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: fakeRunLane(dir, 75), repoDir: dir, env: process.env, now });
  assert.equal(code, 75);
  assert.equal(readFileSync(files.ended, "utf8").trim(), "75");
});

test("1.3 · a run whose runner cannot start at all (run-lane.sh missing) reads as failed, code 1, and still marks its end", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const missing = [path.join(dir, "no-such-run-lane")];
  const { code, files } = startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: missing, repoDir: dir, env: process.env, now });
  assert.equal(code, 1);
  assert.equal(readFileSync(files.ended, "utf8").trim(), "1");
});

test("1.4 · the engine is found on a bare PATH: the run's node and ~/.local/bin (claude's home) go first on run-lane.sh's PATH", { skip: process.platform === "win32" && "platform:posix: the stand-in run-lane.sh is run by /bin/sh and reads a colon-separated PATH" },  () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const home = path.join(dir, "home");
  const script = path.join(dir, "run-lane.sh");
  writeFileSync(script, `printf '%s' "$PATH" > "${path.join(dir, "path").replace(/\\/g, "/")}"\n`);
  const env = { HOME: home, PATH: "/usr/local/bin:/usr/bin:/bin" };
  startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: ["/bin/sh", script], repoDir: dir, env, now, home });
  const seen = readFileSync(path.join(dir, "path"), "utf8").split(path.delimiter);
  assert.deepEqual(seen, [path.dirname(process.execPath), path.join(home, ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin"]);
});

test("1.5 · an engine run-lane.sh cannot find is said plainly in the run's log and told to the owner once, until an engine starts again", { skip: process.platform === "win32" && "platform:posix: the stand-in run-lane.sh is run by /bin/sh" },  () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const runsDir = path.join(dir, "runs");
  const missing = path.join(dir, "run-lane-no-engine.sh");
  writeFileSync(missing, `echo "spawn claude ENOENT" > "$3"\nexit 75\n`);
  const told: string[] = [];
  const tell = (title: string, what: string, about: string) => { told.push(`${title} | ${what} | ${about}`); };
  const first = startRun({ instructions, runsDir, runLane: ["/bin/sh", missing], repoDir: dir, env: process.env, now, tell });
  assert.equal(first.code, 75);
  assert.match(readFileSync(first.files.log, "utf8"), /no claude engine: run-lane\.sh could not find `claude` on PATH/);
  assert.equal(told.length, 1);
  assert.match(told[0], /claude/);
  assert.ok(told[0].endsWith(first.files.err));
  startRun({ instructions, runsDir, runLane: ["/bin/sh", missing], repoDir: dir, env: process.env, now: new Date(now.getTime() + 7_200_000), tell });
  assert.equal(told.length, 1, "a second run with the engine still missing tells the owner nothing new");
  startRun({ instructions, runsDir, runLane: fakeRunLane(dir, 0), repoDir: dir, env: process.env, now: new Date(now.getTime() + 14_400_000), tell });
  startRun({ instructions, runsDir, runLane: ["/bin/sh", missing], repoDir: dir, env: process.env, now: new Date(now.getTime() + 21_600_000), tell });
  assert.equal(told.length, 2, "once an engine has started again, a new outage is told afresh");
});

test("1.6 · the owner is told through storytree's FYIs from the checkout, a missing engine with the reason broken, and a telling that fails is said, not the run's failure", { skip: process.platform === "win32" && "platform:posix: the stand-in pnpm is a shell script" },  (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const pnpm = path.join(dir, "pnpm");
  const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
  const said: string[] = [];
  t.mock.method(console, "error", (line: string) => { said.push(line); });
  writeFileSync(pnpm, `#!/bin/sh\nprintf '%s\\n' "$PWD" "$@" > "${path.join(dir, "told")}"\n`);
  chmodSync(pnpm, 0o755);
  tellOwner(dir, env)("The box's session manager cannot find claude", "what happened", "/runs/x.err");
  const unnamed = readFileSync(path.join(dir, "told"), "utf8").trim().split("\n");
  assert.deepEqual(unnamed.slice(unnamed.indexOf("--project"), unnamed.indexOf("--project") + 2), ["--project", "storytree"], "a checkout naming no project tells storytree's library");
  mkdirSync(path.join(dir, ".storytree"));
  writeFileSync(path.join(dir, ".storytree", "project.json"), JSON.stringify({ project: "ricky-site" }));
  tellOwner(dir, env)("The box's session manager cannot find claude", "what happened", "/runs/x.err");
  const argv = readFileSync(path.join(dir, "told"), "utf8").trim().split("\n");
  const reason = argv.indexOf("--reason");
  assert.deepEqual(argv.slice(reason, reason + 2), ["--reason", "broken"], `the FYI about a missing engine names the reason broken: ${argv.join(" ")}`);
  assert.deepEqual(argv.toSpliced(reason, 2),
    [realpathSync(dir), "-s", "storytree", "fyi", "new", "--title", "The box's session manager cannot find claude", "--what", "what happened", "--about", "/runs/x.err", "--project", "ricky-site"], "the FYI names the checkout's project, where it is written (ADR-1348 D3)");
  assert.deepEqual(said, []);
  writeFileSync(pnpm, "#!/bin/sh\necho 'library unreachable' >&2\nexit 1\n");
  tellOwner(dir, env)("The box's session manager cannot find claude", "what happened", "/runs/x.err");
  assert.deepEqual(said, ["could not tell the owner (library unreachable): The box's session manager cannot find claude"]);
});

test("1.7 · a box whose pool names other projects briefs its run with each one's checkout, to read and act in from there; storytree alone, as before", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const repoDir = "/home/owner/code/storytree03";
  const projects = [{ name: "storytree" }, { name: "storytree-website", checkout: "/home/owner/code/storytree-website" }];
  const { files } = startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: fakeRunLane(dir, 0), repoDir, env: process.env, now, projects });
  const brief = readFileSync(files.brief, "utf8");
  assert.match(brief, /You are the SESSION MANAGER\.[\s\S]*THE PROJECTS THE BOX NAMES/);
  assert.match(brief, /- storytree, in \/home\/owner\/code\/storytree03\n- storytree-website, in \/home\/owner\/code\/storytree-website\n/);
  assert.match(brief, /cd \/home\/owner\/code\/storytree-website && storytree question list/);
  const alone = startRun({ instructions, runsDir: path.join(dir, "alone"), runLane: fakeRunLane(dir, 0), repoDir, env: process.env, now, projects: [{ name: "storytree" }] });
  assert.equal(readFileSync(alone.files.brief, "utf8"), readFileSync(startRun({ instructions, runsDir: path.join(dir, "none"), runLane: fakeRunLane(dir, 0), repoDir, env: process.env, now }).files.brief, "utf8"));
  assert.doesNotMatch(readFileSync(alone.files.brief, "utf8"), /THE PROJECTS THE BOX NAMES/);
});

test("1.8 · the projects come from the machine's pool configuration, storytree's checkout being the run's own", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const file = path.join(dir, "agent-pool.json");
  writeFileSync(file, JSON.stringify({ projects: [{ name: "storytree" }, { name: "storytree-website", checkout: "~/code/storytree-website" }] }));
  assert.deepEqual(boxProjects({ home: dir, env: { AGENT_POOL_CONFIG: file } }), [{ name: "storytree" }, { name: "storytree-website", checkout: path.join(dir, "code", "storytree-website") }]);
  assert.deepEqual(boxProjects({ home: dir, env: { AGENT_POOL_CONFIG: path.join(dir, "none.json") } }), [{ name: "storytree" }]);
});

test("1.9 · the normal manager brief deterministically reads attempt journals from the owner's home: an unsurfaced failure is a Concern and a surfaced unresolved one is Standing, each with run, session and diagnostic, while resolved and successful attempts are absent", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-attempts-"));
  const home = path.join(dir, "home");
  const prepDir = path.join(home, "storytree-lanes", "question-prep");
  mkdirSync(prepDir, { recursive: true });
  const attempt = (run: string, state: "failed" | "succeeded", marker: "current" | "standing" | "resolved" | "success") => {
    const at = (extension: string) => path.join(prepDir, `${run}.${extension}`);
    const files = { brief: at("brief.md"), log: at("log"), err: at("err"), session: at("session"), report: at("md"), exit: at("exit"), ended: at("ended"), pid: at("pid") };
    const outcome = { state, at: "2026-12-04T09:31:00.000Z", code: state === "failed" ? 0 : 0, reason: state === "failed" ? `run ${run} exited 0 without its report` : `run ${run} wrote its report`, sessionId: `session-${marker}`, diagnostic: `diagnostic-${marker}`, questions: [`question-${marker}`], files };
    return {
      file: at("questions.json"),
      journal: {
        questions: [`question-${marker}`],
        startedAt: "2026-12-04T09:30:00.000Z",
        unit: `question-${run}`,
        files,
        launch: { state: "succeeded", at: "2026-12-04T09:30:00.000Z" },
        outcome,
        ...(marker === "current" || marker === "success" ? {} : { recordedAt: "2026-12-04T09:31:01.000Z" }),
        ...(marker === "standing" || marker === "resolved" ? { surfacedQuestions: [`question-${marker}`], surfacedAt: "2026-12-04T09:31:02.000Z" } : {}),
        ...(marker === "resolved" || marker === "success" ? { resolvedAt: "2026-12-04T09:32:00.000Z" } : {}),
      },
    };
  };
  const attempts = [
    attempt("prep-current", "failed", "current"),
    attempt("prep-standing", "failed", "standing"),
    attempt("prep-resolved", "failed", "resolved"),
    attempt("prep-succeeded", "succeeded", "success"),
  ];
  for (const { file, journal } of attempts) writeFileSync(file, JSON.stringify(journal));

  const { code, files } = startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: fakeRunLane(dir, 0), repoDir: dir, env: process.env, now, home });
  assert.equal(code, 0);
  const brief = readFileSync(files.brief, "utf8");
  const concernsAt = brief.indexOf("Concerns");
  const standingAt = brief.indexOf("Standing", concernsAt + 1);
  assert.ok(concernsAt >= 0, "the manager brief has its existing Concerns section");
  assert.ok(standingAt > concernsAt, "the manager brief has its existing Standing section after Concerns");
  const concerns = brief.slice(concernsAt, standingAt);
  const standing = brief.slice(standingAt);
  for (const text of ["prep-current", "session-current", "diagnostic-current"]) assert.ok(concerns.includes(text), `Concerns names ${text}`);
  assert.equal(concerns.includes("prep-standing"), false, "an already surfaced failure is not a new Concern");
  for (const text of ["prep-standing", "session-standing", "diagnostic-standing"]) assert.ok(standing.includes(text), `Standing names ${text}`);
  assert.equal(standing.includes("prep-current"), false, "an unsurfaced failure is not already Standing");
  for (const absent of ["prep-resolved", "session-resolved", "diagnostic-resolved", "prep-succeeded", "session-success", "diagnostic-success"]) assert.equal(brief.includes(absent), false, `${absent} is no longer an unresolved failure`);
});

test("1.9 · a malformed attempt journal is skipped without crashing or hiding a later valid journal's Concern in the manager brief", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-malformed-attempt-"));
  const home = path.join(dir, "home");
  const prepDir = path.join(home, "storytree-lanes", "question-prep");
  mkdirSync(prepDir, { recursive: true });
  writeFileSync(path.join(prepDir, "prep-a-malformed.questions.json"), "{ not valid JSON");
  writeFileSync(path.join(prepDir, "prep-valid.questions.json"), JSON.stringify({
    questions: ["question-valid"],
    outcome: {
      state: "failed",
      reason: "run prep-valid exited 0 without its report",
      sessionId: "session-valid",
      diagnostic: "diagnostic-valid",
      questions: ["question-valid"],
    },
  }));

  const { code, files } = startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: fakeRunLane(dir, 0), repoDir: dir, env: process.env, now, home });
  assert.equal(code, 0);
  const brief = readFileSync(files.brief, "utf8");
  assert.match(brief, /QUESTION PREP ATTEMPTS[\s\S]*Concerns:[\s\S]*prep-valid[\s\S]*session-valid[\s\S]*diagnostic-valid[\s\S]*question-valid/);
  assert.doesNotMatch(brief, /prep-a-malformed/);
});

test("1.9 · a failed attempt without reason, session or diagnostic uses the exact fallback text in its manager-brief Concern", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-attempt-fallbacks-"));
  const home = path.join(dir, "home");
  const prepDir = path.join(home, "storytree-lanes", "question-prep");
  mkdirSync(prepDir, { recursive: true });
  writeFileSync(path.join(prepDir, "prep-missing-evidence.questions.json"), JSON.stringify({ questions: ["question-missing"], outcome: { state: "failed" } }));

  const { code, files } = startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: fakeRunLane(dir, 0), repoDir: dir, env: process.env, now, home });
  assert.equal(code, 0);
  const brief = readFileSync(files.brief, "utf8");
  assert.ok(brief.includes("- prep-missing-evidence: question prep failed; session unavailable; diagnostic unavailable; questions question-missing"), brief);
});

test("1.9 · no failed attempts adds no QUESTION PREP ATTEMPTS, Concerns or Standing section to the manager brief", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-no-attempt-failures-"));
  const home = path.join(dir, "home");
  mkdirSync(path.join(home, "storytree-lanes", "question-prep"), { recursive: true });

  const { code, files } = startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: fakeRunLane(dir, 0), repoDir: dir, env: process.env, now, home });
  assert.equal(code, 0);
  const brief = readFileSync(files.brief, "utf8");
  assert.match(brief, /You are the SESSION MANAGER\./);
  assert.doesNotMatch(brief, /QUESTION PREP ATTEMPTS|Concerns:|Standing:/);
});

test("1.10 · the scheduled run starts run-lane.sh as a session manager run (`--manager`), so it takes no engine slot", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const lanes = path.join(dir, "storytree-lanes");
  assert.deepEqual(manager.managerRunLane(lanes), ["bash", path.join(lanes, "run-lane.sh"), "--manager"]);
  const script = path.join(dir, "run-lane.sh");
  writeFileSync(script, `printf '%s\\n' "$@" > "${path.join(dir, "called").replace(/\\/g, "/")}"\n`);
  const { files } = startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: ["sh", script, ...manager.managerRunLane(lanes).slice(2)], repoDir: dir, env: process.env, now });
  assert.deepEqual(readFileSync(path.join(dir, "called"), "utf8").trim().split("\n"), ["--manager", files.brief, files.log, files.err]);
});

const foreground = /run_in_background\W{0,6}false/;
const sentencesOf = (text: string) => text.split(/(?<=[.;:])\s+/);

test("1.11 · the manager's brief drives every subagent and command to its end inside the run's turn: each started with run_in_background false, none left running when the turn ends, and a subagent that fails is recorded failed with the run's paragraph still written", () => {
  const skill = readFileSync(fileURLToPath(new URL("../SKILL.md", import.meta.url)), "utf8");
  const brief = manager.managerBrief(skill, now);
  const subagents = /SUBAGENTS[^\n]*/.exec(brief)?.[0] ?? "";
  assert.ok(subagents, "the brief has its SUBAGENTS paragraph");
  assert.match(subagents, foreground, "the SUBAGENTS paragraph says subagents start with run_in_background false");
  const spawning = /RUN WHAT IS DUE[^\n]*/.exec(brief)?.[0] ?? "";
  assert.ok(spawning, "the brief has its RUN WHAT IS DUE duty");
  assert.match(spawning, foreground, "the RUN WHAT IS DUE duty says the process subagents start with run_in_background false");
  const sentences = sentencesOf(brief);
  assert.ok(sentences.some((one) => /\bturn\b/.test(one) && /\bend(s|ing)?\b/.test(one) && /\brunning\b/.test(one) && /\b(not|never)\b/.test(one)), "the brief says the turn must not end while anything is running");
  assert.ok(sentences.some((one) => /\bfail(s|ed)?\b/.test(one) && /\bparagraph\b/.test(one) && /\b(still|even)\b/.test(one)), "the brief says the paragraph is still written when a subagent fails");
});

test("1.14 · the manager's brief opens with its core role, keeping the factory running, and treats an expired event wait that is still held as a factory fault to put right or route, never as an overdue item for the owner", () => {
  const skill = readFileSync(fileURLToPath(new URL("../SKILL.md", import.meta.url)), "utf8");
  const brief = manager.managerBrief(skill, now);
  const opening = brief.split(/\n\s*\n/)[1] ?? "";
  assert.match(opening, /\bkeep(s|ing)? the factory running\b/i, `the first paragraph after the heading names the core role: ${opening.slice(0, 200)}`);
  const clauses = brief.split(/(?<=[.;])\s+|\n/);
  const pastCheckBack = clauses.filter((one) => /\bevent wait/i.test(one) && /check-back/i.test(one));
  assert.ok(pastCheckBack.some((one) => /\bfactory\b/i.test(one) && /\b(put right|rout(e|ed|es))\b/i.test(one)), "the brief says an event wait past its check-back day is the factory's fault to put right or route");
  const toOwner = [...brief.matchAll(/event wait[^\n.]*?check-back[^\n.]*?"OWNER:"/gi)].map((one) => one[0]).filter((span) => !/\b(never|not)\b/i.test(span));
  assert.deepEqual(toOwner, [], "no sentence logs an event wait past its check-back day under OWNER:");
});

test("1.17 · the manager's brief has its health duty triage, in the run that finds it, every red on the health worklist that no open increment covers: investigate its cause, tell the owner by FYI what it found, and either name it a one-off with the evidence or park the work on the arc that owns it, or a fresh bounded arc when none does", () => {
  const skill = readFileSync(fileURLToPath(new URL("../SKILL.md", import.meta.url)), "utf8");
  const brief = manager.managerBrief(skill, now);
  const health = /YOU OWN HEALTH[^\n]*/.exec(brief)?.[0] ?? "";
  assert.ok(health, "the brief has its YOU OWN HEALTH duty");
  const duty = sentencesOf(health);
  const triage = duty.filter((one) => /\btriage/i.test(one) && /\bred\b/i.test(one) && /\bno open increment\b/i.test(one));
  assert.ok(triage.some((one) => /\b(this|the same|that) run\b|\bin the run\b|\bnot (left )?(for|to) (a )?later\b/i.test(one)), `the duty says to triage an uncovered red in the run that finds it: ${triage.join(" | ")}`);
  assert.match(health, /\binvestigat[^.]*\bcause\b/i, "the duty says to investigate the red's cause");
  assert.ok(duty.some((one) => /\bFYI\b/.test(one) && /\b(found|finding|learned)\b/i.test(one) && /\bcontract\b/i.test(one)), "the duty says to tell the owner by FYI, about the contract, what it found");
  assert.ok(duty.some((one) => /\bone-off\b/i.test(one) && /\bevidence\b/i.test(one)), "the duty says a one-off is named as such with the evidence");
  assert.ok(duty.some((one) => /\bpark/i.test(one) && /\barc that owns it\b/i.test(one) && /\b(fresh|new)\b[^.]*\bbounded arc\b/i.test(one)), "the duty says to park the work on the owning arc, or a fresh bounded arc when none does");
});

test("1.12 · the run's engine waits up to an hour for background work it left (CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS), inside the service's bound, unless the environment already sets that ceiling", { skip: process.platform === "win32" && "platform:posix: the stand-in run-lane.sh is run by /bin/sh" },  () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const script = path.join(dir, "run-lane.sh");
  const seen = path.join(dir, "ceiling");
  writeFileSync(script, `printf '%s' "$CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS" > "${seen.replace(/\\/g, "/")}"\n`);
  const base = { PATH: process.env.PATH };
  startRun({ instructions, runsDir: path.join(dir, "default"), runLane: ["/bin/sh", script], repoDir: dir, env: base, now });
  assert.equal(readFileSync(seen, "utf8"), "3600000");
  startRun({ instructions, runsDir: path.join(dir, "set"), runLane: ["/bin/sh", script], repoDir: dir, env: { ...base, CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "120000" }, now });
  assert.equal(readFileSync(seen, "utf8"), "120000");
});

test("1.13 · a run that ends without adding its paragraph to overnight-log.md gets one from the launcher, naming the run's start, its exit code and its log and error files; a run that wrote its own gets none", { skip: process.platform === "win32" && "platform:posix: the stand-in run-lane.sh is run by /bin/sh" },  () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
  const overnightLog = path.join(dir, "overnight-log.md");
  const earlier = "# Overnight log\n\nAn earlier run's paragraph.\n";
  writeFileSync(overnightLog, earlier);
  const silent = path.join(dir, "silent.sh");
  writeFileSync(silent, "exit 42\n");
  const first = startRun({ instructions, runsDir: path.join(dir, "silent"), runLane: ["/bin/sh", silent], repoDir: dir, env: process.env, now, overnightLog } as Parameters<typeof startRun>[0]);
  assert.equal(first.code, 42);
  const after = readFileSync(overnightLog, "utf8");
  assert.ok(after.startsWith(earlier), "the earlier paragraphs are kept");
  const added = after.slice(earlier.length).trim();
  assert.notEqual(added, "", "the launcher added a paragraph");
  assert.equal(added.includes("\n\n"), false, "it added one paragraph");
  assert.ok(added.includes(now.toISOString()), added);
  assert.match(added, /\b42\b/);
  assert.ok(added.includes(first.files.log), added);
  assert.ok(added.includes(first.files.err), added);

  const own = "The run's own paragraph.\n";
  const writes = path.join(dir, "writes.sh");
  writeFileSync(writes, `printf '\\n%s' "${own.trim()}" >> "${overnightLog.replace(/\\/g, "/")}"\nprintf '\\n' >> "${overnightLog.replace(/\\/g, "/")}"\nexit 0\n`);
  const before = readFileSync(overnightLog, "utf8");
  startRun({ instructions, runsDir: path.join(dir, "writes"), runLane: ["/bin/sh", writes], repoDir: dir, env: process.env, now: new Date(now.getTime() + 21_600_000), overnightLog } as Parameters<typeof startRun>[0]);
  assert.equal(readFileSync(overnightLog, "utf8"), `${before}\n${own}`);
});

test("1.13 · the launcher's paragraph follows the earlier text after exactly one blank line, whether the log ends in one newline, a blank line, no newline, is empty or is missing", { skip: process.platform === "win32" && "platform:posix: the stand-in run-lane.sh is run by /bin/sh" },  () => {
  const cases: ReadonlyArray<readonly [string, string | null, string]> = [
    ["one newline", "# Log\n\nEarlier.\n", "# Log\n\nEarlier.\n\n"],
    ["a blank line", "# Log\n\nEarlier.\n\n", "# Log\n\nEarlier.\n\n"],
    ["no newline", "# Log\n\nEarlier.", "# Log\n\nEarlier.\n\n"],
    ["empty", "", ""],
    ["missing", null, ""],
  ];
  for (const [name, earlier, lead] of cases) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-"));
    const overnightLog = path.join(dir, "overnight-log.md");
    if (earlier !== null) writeFileSync(overnightLog, earlier);
    const silent = path.join(dir, "silent.sh");
    writeFileSync(silent, "exit 7\n");
    const ran = startRun({ instructions, runsDir: path.join(dir, "runs"), runLane: ["/bin/sh", silent], repoDir: dir, env: process.env, now, overnightLog } as Parameters<typeof startRun>[0]);
    const paragraph = `(Session manager on the Mint box, ${now.toISOString()}, written by its launcher) The run ended with exit 7 without writing its paragraph; its log is ${ran.files.log} and its error output ${ran.files.err}.\n`;
    assert.equal(readFileSync(overnightLog, "utf8"), `${lead}${paragraph}`, name);
  }
});
