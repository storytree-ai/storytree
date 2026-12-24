import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";
import plugin from "./index.mjs";

const RULE = "storytree/no-unbounded-sync-kill";
const DIAGNOSTIC = "runs a synchronous kill command without a timeout, which can block a forced-exit timer indefinitely (escape_495a23bd47db): add timeout: 3_000 to the call's options";
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((code) => ({ code, errors: [] })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code }) => ({ file: "packages/x/src/case.mjs", text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, errors } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), errors.map(({ line }) => line), `case ${index}: ${code}`);
    hits.forEach((hit, at) => assert.equal(hit.message, errors[at].message, `case ${index}: ${code}`));
  });
};
const IMPORT = `import * as childProcess from "node:child_process";\nimport { exec, execFile, execFileSync, execSync, spawn, spawnSync } from "node:child_process";\n`;
const refused = (line) => ({ code: IMPORT + line, errors: [{ message: DIAGNOSTIC, line: 3 }] });

test("8.48 · storytree/no-unbounded-sync-kill refuses direct and member execFileSync, execSync and spawnSync of taskkill, taskkill.exe, kill and pkill without a timeout, including Playwright's shell taskkill, its message naming escape_495a23bd47db and the timeout fix; timeout-bearing, asynchronous, non-kill and kill-prefixed commands pass", () => {
  lint({
    valid: [
      `execFileSync("taskkill", ["/pid", "42", "/T", "/F"], { stdio: "ignore", timeout: 3_000 });`,
      `childProcess.execSync("kill 42", { timeout: 3_000 });`,
      `spawnSync("pkill", ["-f", "node"], { timeout: 3_000 });`,
      `execFile("taskkill", ["/pid", "42", "/T", "/F"]);`,
      `exec("kill 42");`,
      `childProcess.spawn("pkill", ["-f", "node"]);`,
      `execSync("echo taskkill 42");`,
      `execFileSync("taskkiller", ["42"]);`,
      `childProcess.execSync("killall node");`,
      `spawnSync("pkill2", ["node"]);`,
    ].map((line) => IMPORT + line),
    invalid: [
      refused(`execFileSync("taskkill.exe", ["/pid", "42", "/T", "/F"]);`),
      refused(`childProcess.execFileSync("taskkill", ["/pid", "42", "/T", "/F"], { stdio: "ignore" });`),
      refused(`execSync("kill 42");`),
      refused(`childProcess.execSync("pkill node", { shell: true });`),
      refused(`spawnSync("taskkill", ["/pid", "42", "/T", "/F"]);`),
      refused('childProcess.spawnSync(`taskkill /pid ${pid} /T /F`, { shell: true });'),
    ],
  });
});

const PATH_IMPORT = `import path from "node:path";\n`;
const refusedAt = (code, line) => ({ code: IMPORT + code, errors: [{ message: DIAGNOSTIC, line }] });

test("8.48 · storytree/no-unbounded-sync-kill refuses a timeout-less kill whose command is a same-file const (string or path join), a full-path taskkill.exe, or systemctl stop in array or shell form; the same with a timeout, systemctl is-active or a spread, an unbound identifier and a non-kill const pass", () => {
  lint({
    valid: [
      PATH_IMPORT + `const TASKKILL = path.win32.join(SystemRoot, "System32", "taskkill.exe");\nexecFileSync(TASKKILL, ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 3_000 });`,
      `const KILL = "pkill";\nspawnSync(KILL, ["-f", "node"], { timeout: 3_000 });`,
      `execFileSync("C:\\\\Windows\\\\System32\\\\taskkill.exe", ["/pid", "42"], { timeout: 3_000 });`,
      `execFileSync("systemctl", ["--user", "stop", unit], { timeout: 3_000 });`,
      "execSync(`systemctl --user stop ${unit}`, { timeout: 3_000 });",
      `execFileSync("systemctl", ["--user", "is-active", unit]);`,
      `execFileSync("systemctl", ["--user", ...args]);`,
      `execFileSync(cmd, ["42"]);`,
      `const GIT = "git";\nexecFileSync(GIT, ["status"]);`,
    ].map((code) => IMPORT + code),
    invalid: [
      refusedAt(PATH_IMPORT + `const TASKKILL = path.win32.join(SystemRoot, "System32", "taskkill.exe");\nexecFileSync(TASKKILL, ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });`, 5),
      refusedAt(`const KILL = "pkill";\nspawnSync(KILL, ["-f", "node"]);`, 4),
      refusedAt(`execFileSync("C:\\\\Windows\\\\System32\\\\taskkill.exe", ["/pid", "42", "/T", "/F"]);`, 3),
      refusedAt(`execFileSync("systemctl", ["--user", "stop", unit]);`, 3),
      refusedAt("execSync(`systemctl --user stop ${unit}`);", 3),
    ],
  });
});

test("8.48 · storytree/no-unbounded-sync-kill refuses a timeout-less kill or stop behind leading keywords and wrappers, in a shell string or a wrapper's literal argument array, and passes one behind timeout or with a timeout option, one only looked up or named as an argument, and a wrapper running another command", () => {
  lint({
    valid: [
      `execSync("timeout 5 kill 42");`,
      `execSync("sudo timeout 5 pkill node");`,
      `execFileSync("timeout", ["5", "pkill", "node"]);`,
      `execFileSync("sudo", ["timeout", "5", "kill", "42"]);`,
      `execFileSync("sudo", ["kill", "42"], { timeout: 3_000 });`,
      `execFileSync("sudo", ["git", "status"]);`,
      `execFileSync("env", ["A=1", "echo", "kill"]);`,
      `execSync("echo sudo kill 42");`,
      `execSync("command -v pkill");`,
      `execSync("sudo systemctl is-active app");`,
    ].map((line) => IMPORT + line),
    invalid: [
      refused(`execSync("sudo kill 42");`),
      refused(`execSync("if ! kill -0 42; then :; fi");`),
      refused(`childProcess.execSync("LANG=C nohup pkill node");`),
      refused(`execSync("sudo /bin/kill 42");`),
      refused('execSync(`sudo -u me kill ${pid}`);'),
      refused(`execSync("sudo systemctl stop app");`),
      refused(`execFileSync("sudo", ["pkill", "node"]);`),
      refused(`spawnSync("env", ["A=1", "taskkill", "/pid", "42"]);`),
      refused(`execFileSync("/usr/bin/sudo", ["-u", "me", "nice", "-n", "5", "kill", "42"]);`),
      refused(`execFileSync("sudo", ["systemctl", "stop", unit]);`),
    ],
  });
});
