import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { removeTemp, retryStep } from "@storytree/test-waits";

const harness = fileURLToPath(new URL("../../testing/stable-acceptance/harness/", import.meta.url));
const skip = process.platform === "win32" && "platform:posix: the routine runs under bash on the Mint box, which Windows CI does not provide";
const NONE = "No build newer than stable's 0.3.1482 is fit to pin yet.";
const UNAPPROVED = `/home/u/runner names storytree project "storytree", but it is not approved as "storytree"'s checkout on this machine, so storytree opens nothing and records nothing here.`;
const UPGRADED = "UPGRADE: PASS (0.3.1482 upgraded to 0.3.2164: library, settings and agent connection carried over)\n";
const CANDIDATE = { text: "Stable candidate: storytree 0.3.2164 (stable is 0.3.1482).\n  Published 30 hours ago.\n\nPin it with: storytree release pin 0.3.2164\n\n# notes" };

interface Routine { root: string; home: string; calls: string[]; runs: string[]; previous: string[] }

function routine(candidates: { text: string; status?: number }[], { runLog = "", runStatus = 1, filing = 0, evidence = {} as Record<string, string> } = {}): Routine {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-routine-"));
  const repo = path.join(root, "repo"), home = path.join(root, "home"), stub = path.join(root, "stub"), bin = path.join(root, "bin");
  for (const dir of [repo, home, stub, bin]) mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q", repo]);
  for (const file of ["fortnight.sh", "cost.mjs"]) copyFileSync(path.join(harness, file), path.join(repo, file));
  candidates.forEach((one, i) => {
    writeFileSync(path.join(stub, `candidate-${i + 1}`), one.text + "\n");
    writeFileSync(path.join(stub, `candidate-${i + 1}.status`), String(one.status ?? 0));
  });
  writeFileSync(path.join(stub, "run.log"), runLog);
  for (const [name, text] of Object.entries(evidence)) {
    mkdirSync(path.dirname(path.join(stub, "evidence", name)), { recursive: true });
    writeFileSync(path.join(stub, "evidence", name), text);
  }
  const script = (file: string, body: string) => { writeFileSync(file, `#!/bin/bash\n${body}\n`); chmodSync(file, 0o755); };
  script(path.join(bin, "pnpm"), `echo "$*" >> "${stub}/calls"
case "$*" in
  *"release candidate"*) n=$(( $(cat "${stub}/n" 2>/dev/null || echo 0) + 1 )); echo $n > "${stub}/n"
    f="${stub}/candidate-$n"; [[ -f $f ]] || f="${stub}/candidate-${candidates.length}"; cat "$f"; exit $(cat "$f.status") ;;
  *"friction new"*)
    case "$*" in
      *"--project storytree"*|*"--project=storytree"*) [[ ${filing} -eq 0 ]] || echo "friction refused: the library did not answer" >&2; echo "filed"; exit ${filing} ;;
      *) echo "A write names where it goes (ADR-1348 D3): give project, or the arc or increment it is on." >&2; exit 2 ;;
    esac ;;
esac`);
  script(path.join(repo, "run.sh"), `echo "$1" >> "${stub}/runs"; echo "$STABLE_ACCEPTANCE_PREVIOUS" >> "${stub}/previous"; mkdir -p "$2"; cp "${stub}/run.log" "$2/run.log"; [[ ! -d "${stub}/evidence" ]] || cp -r "${stub}/evidence/." "$2/"; exit ${runStatus}`);
  const env = { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
  const result = spawnSync("bash", [path.join(repo, "fortnight.sh"), "--now"], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const lines = (file: string) => existsSync(path.join(stub, file)) ? readFileSync(path.join(stub, file), "utf8").trim().split("\n") : [];
  return { root, home, calls: lines("calls"), runs: lines("runs"), previous: lines("previous") };
}

const lastRun = (r: Routine) => existsSync(path.join(r.home, "storytree-lanes", "stable-acceptance", "last-run"));
const filed = (r: Routine) => r.calls.filter((call) => call.includes("friction new"));
const asked = (r: Routine) => r.calls.filter((call) => call.includes("release candidate")).length;
const fileOf = (call: string, flag: string) => readFileSync(new RegExp(`--${flag} @(\\S+)`).exec(call)![1]!, "utf8");
const done = (r: Routine) => removeTemp(r.root);
const routineLog = (r: Routine) => readFileSync(path.join(r.home, "storytree-lanes", "stable-acceptance", "routine.log"), "utf8");

test("1.17 the stable routine approves its own clone as storytree's checkout when `release candidate` refuses it as unapproved, and asks again", { skip }, async () => {
  const r = routine([{ text: UNAPPROVED, status: 1 }, { text: NONE }]);
  try {
    const join = r.calls.findIndex((call) => call.includes("doctor --join storytree"));
    assert.ok(join > 0, r.calls.join("\n"));
    assert.equal(asked(r), 2, "asked again after the join");
    assert.deepEqual(filed(r), [], "an answer of no candidate files nothing");
    assert.equal(lastRun(r), false, "no run happened, so the fortnight is not counted");
  } finally { await done(r); }
});

test("1.17 the stable routine files a friction when `release candidate` refuses for another reason, and does not count the fortnight", { skip }, async () => {
  const r = routine([{ text: "the library at mint:5432 does not answer", status: 1 }]);
  try {
    assert.equal(filed(r).length, 1, r.calls.join("\n"));
    assert.match(fileOf(filed(r)[0]!, "evidence"), /the library at mint:5432 does not answer/);
    assert.doesNotMatch(fileOf(filed(r)[0]!, "title"), /regression/);
    assert.deepEqual(r.runs, []);
    assert.equal(lastRun(r), false);
  } finally { await done(r); }
});

test("1.17 a run that ends with no verdict from its judge files a friction about the harness, not a regression in the build, and tries no other candidate", { skip }, async () => {
  const r = routine([CANDIDATE, { text: "Stable candidate: storytree 0.3.2163 (stable is 0.3.1482)." }], { runLog: "VERDICT: FAIL: the judge gave no verdict  (judge ?, $0.00, 0 s)\n" });
  try {
    assert.deepEqual(r.runs, ["0.3.2164"], "one run only");
    assert.equal(filed(r).length, 1, r.calls.join("\n"));
    assert.doesNotMatch(fileOf(filed(r)[0]!, "title"), /regression/);
    assert.match(fileOf(filed(r)[0]!, "title"), /0\.3\.2164/);
    assert.equal(lastRun(r), false, "a run the harness could not judge is tried again at the next timer");
  } finally { await done(r); }
});

test("1.17 a judge's HARNESS verdict, every failed criterion the run's own, files a friction about the harness, not a regression, and does not count the fortnight", { skip }, async () => {
  const r = routine([CANDIDATE, { text: NONE }], { runLog: "VERDICT: HARNESS: 3, 4 (the run's evidence steps ran outside the project the user built)\n" });
  try {
    assert.deepEqual(r.runs, ["0.3.2164"], "one run only");
    assert.equal(filed(r).length, 1, r.calls.join("\n"));
    assert.doesNotMatch(fileOf(filed(r)[0]!, "title") + fileOf(filed(r)[0]!, "statement"), /regress/i);
    assert.match(fileOf(filed(r)[0]!, "statement"), /evidence steps ran outside/);
    assert.equal(lastRun(r), false);
  } finally { await done(r); }
});

test("1.17 a build the judge failed files a regression friction linking a note the library accepts, counts the fortnight, and asks for the next candidate", { skip }, async () => {
  const r = routine([CANDIDATE, { text: NONE }], { runLog: "VERDICT: FAIL: criterion 3, no test passed\n" + UPGRADED });
  try {
    assert.equal(filed(r).length, 1, r.calls.join("\n"));
    assert.match(fileOf(filed(r)[0]!, "title"), /a regression in 0\.3\.2164/);
    assert.match(filed(r)[0]!, /--links process_[0-9a-f]{12}(\s|$)/, "links the Moving stable process note, not an arc");
    assert.equal(asked(r), 2);
    assert.equal(lastRun(r), true);
  } finally { await done(r); }
});

test("1.17 when a build's regression friction cannot be filed, the routine stops rather than run the same build again", { skip }, async () => {
  const r = routine([CANDIDATE], { runLog: "VERDICT: FAIL: criterion 3, no test passed\n" + UPGRADED, filing: 1 });
  try {
    assert.deepEqual(r.runs, ["0.3.2164"]);
  } finally { await done(r); }
});

test("1.17 when the friction about a refusal cannot be filed, routine.log says so, naming the friction's title", { skip }, async () => {
  const r = routine([{ text: "the library at mint:5432 does not answer", status: 1 }], { filing: 1 });
  try {
    const log = readFileSync(path.join(r.home, "storytree-lanes", "stable-acceptance", "routine.log"), "utf8");
    assert.ok(log.split("\n").some((line) => /not filed/.test(line) && line.includes("The stable routine could not ask for a candidate")), log);
  } finally { await done(r); }
});

test("1.17 the friction for a refused `release candidate` names `--project storytree`, so the library accepts it and routine.log reports no unfiled friction", { skip }, async () => {
  const r = routine([{ text: "the library at mint:5432 does not answer", status: 1 }]);
  try {
    assert.equal(filed(r).length, 1, r.calls.join("\n"));
    assert.match(filed(r)[0]!, /--project storytree(\s|$)/);
    assert.doesNotMatch(routineLog(r), /not filed/);
  } finally { await done(r); }
});

test("1.17 the friction for a run with no verdict names `--project storytree`, so routine.log reports no unfiled friction", { skip }, async () => {
  const r = routine([CANDIDATE, { text: NONE }], { runLog: "VERDICT: FAIL: the judge gave no verdict  (judge ?, $0.00, 0 s)\n" });
  try {
    assert.equal(filed(r).length, 1, r.calls.join("\n"));
    assert.match(filed(r)[0]!, /--project storytree(\s|$)/);
    assert.doesNotMatch(routineLog(r), /not filed/);
  } finally { await done(r); }
});

test("1.17 the regression friction for a failed build names `--project storytree`, so the routine counts the fortnight, asks for the next candidate and does not stop unfiled", { skip }, async () => {
  const r = routine([CANDIDATE, { text: NONE }], { runLog: "VERDICT: FAIL: criterion 3, no test passed\n" + UPGRADED });
  try {
    assert.match(filed(r)[0]!, /--project storytree(\s|$)/, r.calls.join("\n"));
    assert.doesNotMatch(routineLog(r), /not filed/);
    assert.equal(asked(r), 2, "the next candidate is asked for: " + r.calls.join("\n"));
    assert.equal(lastRun(r), true);
  } finally { await done(r); }
});

test("1.17 when the friction about a refusal is refused, routine.log holds the reason the friction command gave", { skip }, async () => {
  const r = routine([{ text: "the library at mint:5432 does not answer", status: 1 }], { filing: 1 });
  try {
    assert.match(routineLog(r), /friction refused: the library did not answer/);
  } finally { await done(r); }
});

interface Box { root: string; main: string; lane: string; home: string; runner: string; env: NodeJS.ProcessEnv }

function box(): Box {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-stable-install-")));
  const origin = path.join(root, "origin.git"), main = path.join(root, "main"), lane = path.join(root, "lane"), home = path.join(root, "home"), bin = path.join(root, "bin");
  for (const dir of [home, bin, path.join(home, "storytree-lanes", "stable-acceptance")]) mkdirSync(dir, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USER: "mint", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
  const git = (cwd: string, ...args: string[]) => { const x = spawnSync("git", args, { cwd, encoding: "utf8", env }); assert.equal(x.status, 0, x.stderr); };
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", "--", origin, main);
  mkdirSync(path.join(main, "harness"));
  copyFileSync(path.join(harness, "install-timer.sh"), path.join(main, "harness", "install-timer.sh"));
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "harness");
  git(main, "push", "-q", "origin", "HEAD:main");
  git(main, "worktree", "add", "-q", "-b", "lane", lane);
  const script = (name: string, body: string) => { writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
  script("loginctl", "echo Linger=yes");
  script("systemctl", "exit 0");
  script("pnpm", "exit 0");
  return { root, main, lane, home, runner: path.join(home, "storytree-lanes", "stable-acceptance", "runner"), env };
}

function lockedWorktreeOf(b: Box): { common: string; locked: boolean; detached: boolean } {
  const common = spawnSync("git", ["-C", b.runner, "rev-parse", "--git-common-dir"], { encoding: "utf8", env: b.env });
  assert.equal(common.status, 0, `the runner is not a git checkout: ${common.stderr}`);
  const listed = spawnSync("git", ["-C", b.main, "worktree", "list", "--porcelain"], { encoding: "utf8", env: b.env }).stdout;
  const entry = listed.split("\n\n").find((one) => one.startsWith(`worktree ${b.runner}\n`)) ?? "";
  return { common: realpathSync(path.resolve(b.runner, common.stdout.trim())), locked: /^locked/m.test(entry), detached: /^detached$/m.test(entry) };
}

test("1.17 install-timer.sh run from a lane worktree makes the runner a locked, detached linked worktree of the main checkout, replacing a plain clone there", { skip }, async () => {
  const b = box();
  try {
    const cloned = spawnSync("git", ["clone", "-q", "--", path.join(b.root, "origin.git"), b.runner], { encoding: "utf8", env: b.env });
    assert.equal(cloned.status, 0, cloned.stderr);
    const ran = spawnSync("bash", [path.join(b.lane, "harness", "install-timer.sh")], { encoding: "utf8", env: b.env });
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    assert.deepEqual(lockedWorktreeOf(b), { common: path.join(b.main, ".git"), locked: true, detached: true });
  } finally { await removeTemp(b.root); }
});

test("1.17 the stable service's pre-start steps make the runner again, as a locked worktree of the main checkout, when it is missing", { skip }, async () => {
  const b = box();
  try {
    const unit = spawnSync("bash", [path.join(b.lane, "harness", "install-timer.sh"), "--dry-run"], { encoding: "utf8", env: b.env });
    assert.equal(unit.status, 0, unit.stdout + unit.stderr);
    const steps = unit.stdout.split("\n").filter((line) => line.startsWith("ExecStartPre=")).map((line) => line.replace(/^ExecStartPre=-?/, ""));
    assert.ok(steps.length > 0, unit.stdout);
    for (const step of steps) {
      const x = spawnSync("sh", ["-c", step], { cwd: b.root, encoding: "utf8", env: b.env });
      assert.equal(x.status, 0, `${step}\n${x.stdout}${x.stderr}`);
    }
    assert.deepEqual(lockedWorktreeOf(b), { common: path.join(b.main, ".git"), locked: true, detached: true });
  } finally { await removeTemp(b.root); }
});

function dryRunPath(b: Box, searchPath: string): string {
  const unit = spawnSync("/bin/bash", [path.join(b.lane, "harness", "install-timer.sh"), "--dry-run"], { encoding: "utf8", env: { ...b.env, PATH: searchPath } });
  assert.equal(unit.status, 0, unit.stdout + unit.stderr);
  const line = unit.stdout.split("\n").find((one) => one.startsWith("Environment=PATH="));
  assert.ok(line, unit.stdout);
  return line.slice("Environment=PATH=".length);
}

test("1.17 install-timer.sh's service puts the folder of the `gh` the installing shell finds first on its PATH, so the timer reads GitHub as that shell does", { skip }, async () => {
  const b = box();
  try {
    const ghDir = path.join(b.root, "gh-wrapper");
    mkdirSync(ghDir);
    writeFileSync(path.join(ghDir, "gh"), "#!/bin/bash\nexit 0\n");
    chmodSync(path.join(ghDir, "gh"), 0o755);
    const searchPath = `${ghDir}${path.delimiter}${b.env.PATH}`;
    const nodeDir = path.dirname(spawnSync("/bin/sh", ["-c", "command -v node"], { encoding: "utf8", env: { ...b.env, PATH: searchPath } }).stdout.trim());
    const entries = dryRunPath(b, searchPath).split(":");
    assert.equal(entries[0], ghDir);
    assert.ok(entries.includes(nodeDir), `node's folder stays on the service's PATH: ${entries.join(":")}`);
  } finally { await removeTemp(b.root); }
});

test("1.17 install-timer.sh's service keeps node's folder first on its PATH when the installing shell finds no `gh`", { skip }, async () => {
  const b = box();
  try {
    const tools = path.join(b.root, "tools");
    mkdirSync(tools);
    for (const name of ["git", "node", "dirname"]) symlinkSync(spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim(), path.join(tools, name));
    const searchPath = `${path.join(b.root, "bin")}${path.delimiter}${tools}`;
    assert.notEqual(spawnSync("/bin/sh", ["-c", "command -v gh"], { env: { PATH: searchPath } }).status, 0, "no gh on the installing shell's PATH");
    assert.equal(dryRunPath(b, searchPath), `${tools}:${b.home}/.local/bin:/usr/local/bin:/usr/bin:/bin`);
  } finally { await removeTemp(b.root); }
});

test("1.17 a passed build raises its pin question on the arc open for it", { skip }, async () => {
  const r = routine([CANDIDATE], { runLog: "VERDICT: PASS\n" + UPGRADED, runStatus: 0 });
  try {
    const questions = r.calls.filter((call) => call.includes("question new"));
    assert.equal(questions.length, 1, r.calls.join("\n"));
    assert.match(questions[0]!, /--arc arc_e75e343c4afe /);
    assert.equal(lastRun(r), true);
  } finally { await done(r); }
});

test("1.23 a build the judge passed whose upgrade from the previous stable failed a carry-over check raises no pin question, files a regression friction naming the failed check, and counts the fortnight", { skip }, async () => {
  for (const runStatus of [1, 0]) {
    const r = routine([CANDIDATE, { text: NONE }], { runLog: "VERDICT: PASS\nUPGRADE: FAIL: settings: idle-after reads 30m (default)\n", runStatus });
    try {
      assert.deepEqual(r.calls.filter((call) => call.includes("question new")), [], `run.sh exit ${runStatus}: ` + r.calls.join("\n"));
      assert.equal(filed(r).length, 1, r.calls.join("\n"));
      assert.match(fileOf(filed(r)[0]!, "title"), /a regression in 0\.3\.2164/);
      assert.match(fileOf(filed(r)[0]!, "statement"), /VERDICT: PASS/);
      assert.match(fileOf(filed(r)[0]!, "statement"), /UPGRADE: FAIL: settings: idle-after reads 30m \(default\)/);
      assert.equal(asked(r), 2);
      assert.equal(lastRun(r), true);
    } finally { await done(r); }
  }
});

test("1.23 a build that passed the judge and the upgrade check raises its pin question naming that the previous stable upgraded to it, with the upgrade's line in the context", { skip }, async () => {
  const r = routine([CANDIDATE], { runLog: "VERDICT: PASS\n" + UPGRADED, runStatus: 0 });
  try {
    const questions = r.calls.filter((call) => call.includes("question new"));
    assert.equal(questions.length, 1, r.calls.join("\n"));
    assert.deepEqual(filed(r), []);
    assert.match(fileOf(questions[0]!, "statement"), /0\.3\.1482[^.]*upgraded to 0\.3\.2164/);
    assert.ok(fileOf(questions[0]!, "context").includes(UPGRADED.trim()), fileOf(questions[0]!, "context"));
  } finally { await done(r); }
});

test("1.23 an upgrade check the run could not make, or a run that wrote none, files a friction about the harness, not a regression, raises no pin question, tries no other build and does not count the fortnight", { skip }, async () => {
  const lines = { "UPGRADE: HARNESS: the previous stable 0.3.1482 did not install or seed (seeded: no (storytree not found))\n": /did not install or seed/, "": /UPGRADE/ };
  for (const [upgrade, said] of Object.entries(lines)) {
    const r = routine([CANDIDATE, { text: NONE }], { runLog: "VERDICT: PASS\n" + upgrade, runStatus: upgrade ? 1 : 0 });
    try {
      assert.deepEqual(r.runs, ["0.3.2164"], "one run only");
      assert.deepEqual(r.calls.filter((call) => call.includes("question new")), []);
      assert.equal(filed(r).length, 1, r.calls.join("\n"));
      const title = fileOf(filed(r)[0]!, "title"), statement = fileOf(filed(r)[0]!, "statement");
      assert.doesNotMatch(title + statement, /regress/i);
      assert.match(title, /0\.3\.2164/);
      assert.match(statement, said);
      assert.equal(lastRun(r), false);
    } finally { await done(r); }
  }
});

test("1.23 the routine hands the acceptance run the pinned build it measured the candidate against as the previous stable", { skip }, async () => {
  const r = routine([CANDIDATE], { runLog: "VERDICT: PASS\n" + UPGRADED, runStatus: 0 });
  try {
    assert.deepEqual(r.previous, ["0.3.1482"]);
  } finally { await done(r); }
});

const INSTALL_TRANSCRIPT = "\uFEFFinstalling storytree 0.3.2164\r\ninstall exit: 0; seconds: 84\r\n";
const SETUP_TEXT = "\uFEFFsetup exit: 0; seconds: 37\r\n";
const logLineOf = (r: Routine) => routineLog(r).split("\n").find((line) => line.includes("0.3.2164: VERDICT: PASS")) ?? "";

test("1.24 a passed run whose evidence holds the install's and the update's step lines gives a routine.log line and a pin question's context that each name both seconds", { skip }, async () => {
  const r = routine([CANDIDATE], { runLog: "VERDICT: PASS\n" + UPGRADED, runStatus: 0, evidence: { "ev/install.transcript.txt": INSTALL_TRANSCRIPT, "upgrade/upgrade.txt": SETUP_TEXT } });
  try {
    const questions = r.calls.filter((call) => call.includes("question new"));
    assert.equal(questions.length, 1, r.calls.join("\n"));
    for (const text of [logLineOf(r), fileOf(questions[0]!, "context")]) {
      assert.match(text, /install[^;]*\b84\b/, text);
      assert.match(text, /update[^;]*\b37\b/, text);
    }
  } finally { await done(r); }
});

test("1.24 a passed run whose evidence holds no setup line says in its routine.log line and its pin question's context that the update was not timed, and still names the install's seconds", { skip }, async () => {
  const r = routine([CANDIDATE], { runLog: "VERDICT: PASS\n" + UPGRADED, runStatus: 0, evidence: { "ev/install.transcript.txt": INSTALL_TRANSCRIPT, "upgrade/upgrade.txt": "download failed\r\n" } });
  try {
    const questions = r.calls.filter((call) => call.includes("question new"));
    assert.equal(questions.length, 1, r.calls.join("\n"));
    for (const text of [logLineOf(r), fileOf(questions[0]!, "context")]) {
      assert.match(text, /install[^;]*\b84\b/, text);
      assert.match(text, /update[^;]*not timed/, text);
      assert.doesNotMatch(text, /update[^;\d]*\d+ seconds/, text);
    }
  } finally { await done(r); }
});

test("1.17 the judge signs in with the routine's long-lived token, its whitespace stripped, needing no sign-in on the box", { skip }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-judge-"));
  try {
    const bin = path.join(root, "bin"), out = path.join(root, "out"), here = path.join(root, "harness");
    for (const dir of [bin, out, here]) mkdirSync(dir);
    copyFileSync(path.join(harness, "judge.sh"), path.join(here, "judge.sh"));
    writeFileSync(path.join(here, "criteria.md"), "judge it\n");
    const token = path.join(root, "token");
    writeFileSync(token, "sk-ant-oat01-abc\n  def\n");
    writeFileSync(path.join(bin, "claude"), `#!/bin/bash\nprintf '{"result":"VERDICT: PASS","token":"%s"}' "$CLAUDE_CODE_OAUTH_TOKEN"\n`);
    chmodSync(path.join(bin, "claude"), 0o755);
    const { CLAUDE_CODE_OAUTH_TOKEN: _, ...rest } = process.env;
    const result = spawnSync("bash", [path.join(here, "judge.sh"), out], { encoding: "utf8", env: { ...rest, STABLE_ACCEPTANCE_TOKEN_FILE: token, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(JSON.parse(readFileSync(path.join(out, "judge.json"), "utf8")).token, "sk-ant-oat01-abcdef");
  } finally { await removeTemp(root); }
});

test("1.17 the judge runs on claude-sonnet-5-6 when STABLE_ACCEPTANCE_JUDGE_MODEL is unset, and on the model it names when set", { skip }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-judge-model-"));
  try {
    const bin = path.join(root, "bin"), here = path.join(root, "harness");
    for (const dir of [bin, here]) mkdirSync(dir);
    copyFileSync(path.join(harness, "judge.sh"), path.join(here, "judge.sh"));
    writeFileSync(path.join(here, "criteria.md"), "judge it\n");
    writeFileSync(path.join(bin, "claude"), `#!/bin/bash\nwhile [[ $# -gt 0 ]]; do [[ $1 == --model ]] && m=$2; shift; done\nprintf '{"result":"VERDICT: PASS","model":"%s"}' "$m"\n`);
    chmodSync(path.join(bin, "claude"), 0o755);
    const { STABLE_ACCEPTANCE_JUDGE_MODEL: _, ...rest } = process.env;
    const modelOf = (name: string, extra: Record<string, string>) => {
      const out = path.join(root, name);
      mkdirSync(out);
      const result = spawnSync("bash", [path.join(here, "judge.sh"), out], { encoding: "utf8", env: { ...rest, ...extra, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` } });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return JSON.parse(readFileSync(path.join(out, "judge.json"), "utf8")).model;
    };
    assert.equal(modelOf("default", {}), "claude-sonnet-5-6");
    assert.equal(modelOf("named", { STABLE_ACCEPTANCE_JUDGE_MODEL: "claude-haiku-4-5" }), "claude-haiku-4-5");
  } finally { await removeTemp(root); }
});

test("1.17 a run whose acceptance user's Claude Code is not signed in files a friction about the run's precondition, not a regression in the build, and does not count the fortnight", { skip }, async () => {
  const r = routine([CANDIDATE, { text: NONE }], { runLog: "PRECONDITION: the run user's Claude Code is not signed in: Invalid API key\n", runStatus: 4 });
  try {
    assert.deepEqual(r.runs, ["0.3.2164"], "one run only");
    assert.equal(filed(r).length, 1, r.calls.join("\n"));
    assert.doesNotMatch(fileOf(filed(r)[0]!, "title"), /regression/);
    assert.match(fileOf(filed(r)[0]!, "statement"), /not signed in: Invalid API key/);
    assert.equal(lastRun(r), false);
  } finally { await done(r); }
});

function acceptance(signin: string, phases: string[], seed: Record<string, string> = {}, answers: Record<string, string> = {}, extraEnv: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-run-"));
  const here = path.join(root, "harness"), bin = path.join(root, "bin"), out = path.join(root, "out");
  for (const dir of [here, path.join(here, "steps"), bin]) mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q", here]);
  for (const file of ["run.sh", "user.ps1", "state.ps1", ...readdirSync(path.join(harness, "steps")).map((name) => `steps/${name}`)]) copyFileSync(path.join(harness, file), path.join(here, file));
  mkdirSync(path.join(root, "answers"));
  for (const [step, text] of Object.entries({ "signin.ps1": signin, ...answers })) writeFileSync(path.join(root, "answers", step), text + "\n");
  mkdirSync(out, { recursive: true });
  for (const [file, text] of Object.entries(seed)) writeFileSync(path.join(out, file), text);
  writeFileSync(path.join(here, "judge.sh"), `echo judged >> "${root}/calls"; echo "VERDICT: PASS" | tee -a "$1/run.log"`);
  const token = path.join(root, "token");
  writeFileSync(token, "sk-ant-oat01-abc\n");
  const script = (name: string, body: string) => { writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
  script("ssh", `echo "ssh $*" >> "${root}/calls"; for f in "${root}"/answers/*; do [[ "$*" == *"$(basename "$f")"* ]] && cat "$f"; done; exit 0`);
  script("scp", `echo "scp $*" >> "${root}/calls"; case "$2" in *cdp-steps.txt) sed 's/^/  cdp /' "$2" >> "${root}/calls" ;; esac; exit 0`);
  script("curl", "echo STORYTREE_ACCEPTANCE_VERSION");
  script("pnpm", `echo "pnpm $*" >> "${root}/calls"; exit 0`);
  const env = { ...process.env, STABLE_ACCEPTANCE_HOST: "laptop", STABLE_ACCEPTANCE_TOKEN_FILE: token, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, ...extraEnv };
  const result = spawnSync("bash", [path.join(here, "run.sh"), "0.3.2167", out, ...phases], { encoding: "utf8", env });
  const calls = readFileSync(path.join(root, "calls"), "utf8").trim().split("\n");
  return { root, out, status: result.status, calls, log: readFileSync(path.join(out, "run.log"), "utf8") };
}

test("1.17 the acceptance run checks its user's Claude Code sign-in before it installs the build: signed out, it notes the precondition, removes the user and judges nothing", { skip }, async () => {
  const r = acceptance("signed in: no (Invalid API key)", ["before", "user", "prepare", "signin", "install", "judge"]);
  try {
    assert.equal(r.status, 4, r.log);
    assert.match(r.log, /^PRECONDITION: the run user's Claude Code is not signed in: \(Invalid API key\)$/m);
    assert.ok(r.calls.some((call) => call.includes("user.ps1 remove")), "the user is removed: " + r.calls.join("\n"));
    assert.ok(!r.calls.some((call) => call.includes("install.ps1")), "the build is not installed");
    assert.ok(!r.calls.includes("judged"), "the run is not judged");
    assert.doesNotMatch(r.log, /^VERDICT:/m);
  } finally { await removeTemp(r.root); }
});

test("1.17 an acceptance user whose Claude Code is signed in goes on to install the build", { skip }, async () => {
  const r = acceptance("signed in: yes", ["before", "user", "prepare", "signin", "install"]);
  try {
    assert.equal(r.status, 0, r.log);
    assert.ok(r.calls.some((call) => call.includes("install.ps1")), r.calls.join("\n"));
    assert.doesNotMatch(r.log, /PRECONDITION/);
  } finally { await removeTemp(r.root); }
});

test("1.17 the acceptance run sweeps a stopped run's leftover users before it notes the laptop's state, so their removal is not read as this run's change", { skip }, async () => {
  const r = acceptance("", ["before"]);
  try {
    assert.equal(r.status, 0, r.log);
    const at = (pattern: RegExp) => r.calls.findIndex((call) => pattern.test(call));
    const swept = at(/^ssh .*user\.ps1 sweep/), noted = at(/^ssh .*st-acc\\state\.ps1/);
    assert.ok(swept >= 0 && noted > swept, "the sweep comes before the state is noted: " + r.calls.join("\n"));
  } finally { await removeTemp(r.root); }
});

test("1.17 the acceptance run reads the user's feedback and test command from a reply that sets them in markdown bold, and runs its evidence in the folder the user's turns built", { skip }, async () => {
  const reply = "Done.\n\n**FEEDBACK TITLE:** Setup was smooth\n**FEEDBACK:** The doctor said I was signed out.\n**TEST COMMAND:** `npm test`";
  const r = acceptance("", ["feedback", "verify"], {
    "turn-1.summary.json": JSON.stringify({ project: "D:\\work\\tip-calculator", reply: "built" }),
    "turn-2.summary.json": JSON.stringify({ reply }),
  });
  try {
    assert.equal(r.status, 0, r.log);
    const said = (file: string) => readFileSync(path.join(r.out, "steps", file), "utf8").trim();
    assert.equal(said("feedback-title.txt"), "Setup was smooth");
    assert.equal(said("feedback-body.txt"), "The doctor said I was signed out.");
    assert.equal(said("test-command.txt"), "npm test");
    assert.equal(said("project.txt"), "D:\\work\\tip-calculator");
    assert.ok(r.calls.some((call) => /scp .*project\.txt/.test(call)), "the found folder goes to the laptop: " + r.calls.join("\n"));
  } finally { await removeTemp(r.root); }
});

test("1.17 the acceptance run's user connects Claude Code and adds its project in the app's first-open setup, as the installer now leaves them to, before its first turn", { skip }, async () => {
  const r = acceptance("", ["setup"]);
  try {
    assert.equal(r.status, 0, r.log);
    const at = (pattern: RegExp) => r.calls.findIndex((call) => pattern.test(call));
    const connect = at(/^ {2}cdp mouse:Connect Claude Code$/), added = at(/^ssh .*user\.ps1 step .*project\.ps1/);
    assert.ok(connect >= 0, "the app's Connect Claude Code is pressed: " + r.calls.join("\n"));
    assert.ok(added > connect, "the project is added once Claude Code is connected: " + r.calls.join("\n"));
    assert.ok(r.calls.slice(added).some((call) => /^ {2}cdp shot:/.test(call)), "the app is pictured with the project added: " + r.calls.join("\n"));
  } finally { await removeTemp(r.root); }
});

const UPGRADER = "st-u2167-12011200";
const upgrading = { "upgrade-user": UPGRADER + "\n", previous: "0.3.1482\n" };
const upgradeLines = (r: { log: string }) => r.log.split("\n").filter((line) => line.startsWith("UPGRADE:"));
const stepsFor = (calls: string[], user: string) => calls.filter((call) => call.startsWith("ssh ") && call.includes(`user.ps1 step ${user} `));

test("1.23 the acceptance run's upgrade check ends a failed carry-over as one UPGRADE: FAIL line holding the check's reason, and the run exits non-zero", { skip }, async () => {
  const r = acceptance("", ["upgrade-check"], upgrading, { "upgrade-check.ps1": "carried over: no (settings: idle-after reads 30m (default))" });
  try {
    assert.deepEqual(upgradeLines(r), ["UPGRADE: FAIL: settings: idle-after reads 30m (default)"], r.log);
    assert.notEqual(r.status, 0, r.log);
  } finally { await removeTemp(r.root); }
});

test("1.23 the acceptance run's upgrade check ends a carried-over upgrade as one UPGRADE: PASS line naming the previous stable and the candidate, and the run exits zero", { skip }, async () => {
  const r = acceptance("", ["upgrade-check"], upgrading, { "upgrade-check.ps1": "library: yes\nsettings: yes\nagent: yes\ncarried over: yes" });
  try {
    assert.deepEqual(upgradeLines(r), ["UPGRADE: PASS (0.3.1482 upgraded to 0.3.2167: library, settings and agent connection carried over)"], r.log);
    assert.equal(r.status, 0, r.log);
  } finally { await removeTemp(r.root); }
});

test("1.23 a candidate whose setup does not upgrade the previous stable ends the run's upgrade check as UPGRADE: FAIL with the setup's reason, and sends no carry-over check", { skip }, async () => {
  const r = acceptance("", ["upgrade", "upgrade-check"], upgrading, { "upgrade.ps1": "upgraded: no (setup exit 5)", "upgrade-check.ps1": "carried over: yes" });
  try {
    assert.deepEqual(upgradeLines(r), ["UPGRADE: FAIL: setup exit 5"], r.log);
    assert.notEqual(r.status, 0, r.log);
    assert.ok(!r.calls.some((call) => call.includes("upgrade-check.ps1") && call.startsWith("ssh")), r.calls.join("\n"));
  } finally { await removeTemp(r.root); }
});

test("1.23 a previous stable that did not seed ends the run's upgrade check as UPGRADE: HARNESS, and the upgrade and carry-over steps are never sent", { skip }, async () => {
  const r = acceptance("", ["upgrade-seed", "upgrade", "upgrade-check"], upgrading, { "upgrade-seed.ps1": "seeded: no (storytree doctor --set-up failed)", "upgrade.ps1": "upgraded: yes", "upgrade-check.ps1": "carried over: yes" });
  try {
    const lines = upgradeLines(r);
    assert.equal(lines.length, 1, r.log);
    assert.match(lines[0]!, /^UPGRADE: HARNESS: .*storytree doctor --set-up failed/);
    assert.notEqual(r.status, 0, r.log);
    assert.ok(stepsFor(r.calls, UPGRADER).some((call) => call.includes("upgrade-seed.ps1")), "the seed was sent: " + r.calls.join("\n"));
    assert.ok(!r.calls.some((call) => /^ssh .*upgrade(-check)?\.ps1/.test(call)), "no later step is sent: " + r.calls.join("\n"));
  } finally { await removeTemp(r.root); }
});

test("1.23 a run with no previous stable named ends its upgrade check as UPGRADE: HARNESS and installs nothing for it", { skip }, async () => {
  const r = acceptance("", ["upgrade-user", "upgrade-prepare", "upgrade-install", "upgrade-seed", "upgrade", "upgrade-check"]);
  try {
    const lines = upgradeLines(r);
    assert.equal(lines.length, 1, r.log);
    assert.match(lines[0]!, /^UPGRADE: HARNESS: /);
    assert.ok(!r.calls.some((call) => /^ssh .*(install|upgrade|upgrade-seed|upgrade-check)\.ps1/.test(call)), r.calls.join("\n"));
  } finally { await removeTemp(r.root); }
});

test("1.23 the acceptance run installs the previous stable named by its environment for a user of its own, keeps the name for a repair, and fetches that user's evidence apart from the run's", { skip }, async () => {
  const r = acceptance("", ["upgrade-user", "upgrade-install"], {}, {}, { STABLE_ACCEPTANCE_PREVIOUS: "0.3.1482" });
  try {
    assert.equal(readFileSync(path.join(r.out, "previous"), "utf8").trim(), "0.3.1482");
    const who = readFileSync(path.join(r.out, "upgrade-user"), "utf8").trim();
    assert.match(who, /^st-u2167-\d{8}$/);
    assert.notEqual(who, readFileSync(path.join(r.out, "user"), "utf8").trim());
    assert.ok(r.calls.some((call) => call.startsWith("ssh ") && call.includes(`user.ps1 create ${who}`)), r.calls.join("\n"));
    const installs = stepsFor(r.calls, who).filter((call) => call.includes("install.ps1"));
    assert.equal(installs.length, 1, r.calls.join("\n"));
    const sent = readFileSync(path.join(r.out, "steps", "install.ps1"), "utf8");
    assert.match(sent, /STORYTREE_ACCEPTANCE_VERSION = '0\.3\.1482'/);
    assert.doesNotMatch(sent, /0\.3\.2167/);
    assert.ok(r.calls.some((call) => call.startsWith("scp ") && call.includes(`${who}/ev/`) && call.endsWith(`${r.out}/upgrade/`)), r.calls.join("\n"));
    assert.ok(!r.calls.some((call) => call.startsWith("scp ") && call.endsWith(`${r.out}/ev/`)), "the main run's evidence folder is untouched: " + r.calls.join("\n"));
  } finally { await removeTemp(r.root); }
});

test("1.23 the acceptance run reads the previous stable back from its folder when no environment names it", { skip }, async () => {
  const r = acceptance("", ["upgrade-install"], upgrading);
  try {
    assert.match(readFileSync(path.join(r.out, "steps", "install.ps1"), "utf8"), /STORYTREE_ACCEPTANCE_VERSION = '0\.3\.1482'/);
  } finally { await removeTemp(r.root); }
});

test("1.23 the previous stable's user connects Claude Code with the app's Connect button before its library is seeded, as a user of its own", { skip }, async () => {
  const r = acceptance("", ["upgrade-seed"], upgrading, { "upgrade-seed.ps1": "seeded: yes" });
  try {
    const at = (pattern: RegExp) => r.calls.findIndex((call) => pattern.test(call));
    const opened = at(/^ssh .*user\.ps1 step st-u2167-12011200 .*app\.ps1/), connect = at(/^ {2}cdp mouse:Connect Claude Code$/), seeded = at(/^ssh .*user\.ps1 step st-u2167-12011200 .*upgrade-seed\.ps1/);
    assert.ok(opened >= 0 && connect > opened, "the app is opened, then Connect Claude Code pressed: " + r.calls.join("\n"));
    assert.ok(seeded > connect, "the library is seeded once Claude Code is connected: " + r.calls.join("\n"));
    assert.ok(stepsFor(r.calls, UPGRADER).length >= 3, "the app is opened, driven and seeded as the upgrade user: " + r.calls.join("\n"));
    assert.deepEqual(upgradeLines(r), []);
  } finally { await removeTemp(r.root); }
});

test("1.23 the acceptance run's default phases check the upgrade, as a user of its own, before the main user's install, and end zero when it carried over", { skip }, async () => {
  const r = acceptance("signed in: yes", [], {}, { "upgrade-seed.ps1": "seeded: yes", "upgrade.ps1": "upgraded: yes (app 0.3.2167)", "upgrade-check.ps1": "carried over: yes" }, { STABLE_ACCEPTANCE_PREVIOUS: "0.3.1482" });
  try {
    const phases = [...r.log.matchAll(/^\[[^\]]*\] phase (\S+)$/gm)].map((m) => m[1]);
    assert.deepEqual(phases.slice(0, 15), ["before", "upgrade-user", "upgrade-prepare", "upgrade-install", "upgrade-seed", "upgrade", "upgrade-check", "upgrade-after", "user", "prepare", "signin", "install", "app", "setup", "turn1"]);
    assert.equal(upgradeLines(r).length, 1, r.log);
    assert.match(upgradeLines(r)[0]!, /^UPGRADE: PASS/);
    assert.equal(r.status, 0, r.log);
    const upgraders = r.calls.filter((call) => /user\.ps1 (create|remove) st-u2167-/.test(call));
    assert.equal(upgraders.length, 2, "the upgrade user is made and removed: " + r.calls.join("\n"));
  } finally { await removeTemp(r.root); }
});

test("1.23 what the run fetches from each user's evidence folder is scrubbed where it landed: the upgrade user's in upgrade/, the main user's in ev/", { skip }, async () => {
  const r = acceptance("", ["upgrade-install", "install"], upgrading);
  try {
    const scrubbed = r.calls.filter((call) => call.startsWith("pnpm ") && call.includes("scrub:evidence")).map((call) => call.split(" ").pop());
    assert.deepEqual(scrubbed, [`${r.out}/upgrade`, `${r.out}/ev`], r.calls.join("\n"));
  } finally { await removeTemp(r.root); }
});

const powershell = process.platform === "win32" ? "powershell.exe" : spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0 ? "pwsh" : undefined;

interface VerifyRun { stdout: string; stderr: string }

async function runVerify(t: TestContext, root: string, profile: string, local: string): Promise<VerifyRun> {
  return retryStep({ diagnostic: (message) => t.diagnostic(message), ...(t.filePath === undefined ? {} : { filePath: t.filePath }) }, "verify.ps1 under PowerShell", () => {
    const result = spawnSync(powershell!, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "verify.ps1")], { encoding: "utf8", env: { ...process.env, USERPROFILE: profile, LOCALAPPDATA: local } });
    if (existsSync(path.join(root, "ev", "project.txt"))) return result;
    const exited = result.status === 0 && result.signal === null && result.error === undefined;
    throw Object.assign(new Error(`verify.ps1 wrote no ev/project.txt: status ${result.status}, signal ${result.signal}, spawn error ${result.error?.message ?? "none"}\n${result.stdout}${result.stderr}`), { retryable: !exited });
  }, { retryable: (error) => (error as { retryable?: boolean }).retryable === true });
}

test("1.17 the run's evidence step enters the project its user's turns built when the scrubbed transcript names it under <home>, the user's own profile folder", { skip: powershell === undefined && "other: PowerShell is not installed here; Windows CI runs it under Windows PowerShell" }, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-verify-"));
  try {
    const profile = path.join(root, "profile"), local = path.join(root, "local");
    for (const dir of [path.join(root, "ev"), path.join(profile, "tipjar"), local]) mkdirSync(dir, { recursive: true });
    copyFileSync(path.join(harness, "steps", "verify.ps1"), path.join(root, "verify.ps1"));
    writeFileSync(path.join(root, "project.txt"), `<home>${path.sep}tipjar\n`);
    writeFileSync(path.join(root, "test-command.txt"), "echo ok\n");
    const result = await runVerify(t, root, profile, local);
    assert.equal(readFileSync(path.join(root, "ev", "project.txt"), "utf8").trim(), `project: ${path.join(profile, "tipjar")}`, result.stdout + result.stderr);
    assert.ok(existsSync(path.join(root, "ev", "tests.txt")), "the tests are run in the project: " + result.stdout + result.stderr);
  } finally { await removeTemp(root); }
});

test("1.17 the run's evidence step keeps the project it set up when the transcript's folder only holds it, as a stray write elsewhere in the profile makes it <home>", { skip: powershell === undefined && "other: PowerShell is not installed here; Windows CI runs it under Windows PowerShell" }, async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-verify-"));
  try {
    const profile = path.join(root, "profile"), local = path.join(root, "local");
    for (const dir of [path.join(root, "ev"), path.join(profile, "tipjar"), local]) mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(profile, "tipjar", "tip.js"), "");
    writeFileSync(path.join(profile, "notes.txt"), "");
    copyFileSync(path.join(harness, "steps", "verify.ps1"), path.join(root, "verify.ps1"));
    writeFileSync(path.join(root, "project.txt"), "<home>\n");
    writeFileSync(path.join(root, "test-command.txt"), "echo ok\n");
    const result = await runVerify(t, root, profile, local);
    assert.equal(readFileSync(path.join(root, "ev", "project.txt"), "utf8").trim(), `project: ${path.join(profile, "tipjar")}`, result.stdout + result.stderr);
    const files = readFileSync(path.join(root, "ev", "project-files.txt"), "utf8");
    assert.match(files, /tip\.js/, "the project's files are listed from the set-up folder: " + files);
    assert.doesNotMatch(files, /notes\.txt/, "the profile's other files are not the project's: " + files);
  } finally { await removeTemp(root); }
});

test("1.17 a turn's summary names the project folder its writes went to, wherever the turn itself ran, its own settings' folder and the temp folder aside", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-sum-"));
  try {
    const write = (file_path: string) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path } }] } });
    const lines = [
      { type: "system", subtype: "init", cwd: "C:\\Windows\\System32" },
      write("D:\\work\\tip-calculator\\index.html"),
      write("D:\\work\\tip-calculator\\tests\\tip.test.js"),
      write("D:\\work\\.claude\\settings.json"),
      write("D:\\Users\\u\\AppData\\Local\\Temp\\storytree-check-2b7a7426"),
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "D:\\work\\tip-calculator\\app.js" } }] } },
      { type: "result", subtype: "success", duration_ms: 1000, result: "done", usage: {} },
    ];
    writeFileSync(path.join(root, "turn-1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\r\n"));
    const result = spawnSync(process.execPath, [path.join(harness, "sum.mjs"), path.join(root, "turn-1.jsonl")], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).project, "D:\\work\\tip-calculator");
  } finally { await removeTemp(root); }
});
