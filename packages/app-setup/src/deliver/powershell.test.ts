import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { runPowerShell } from "./powershell.js";

const LOAD_UTILITY = "Import-Module ($PSHOME + '\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1')";

interface Call { readonly file: string; readonly args: readonly string[]; readonly options: Record<string, unknown> }

function recording(answer: unknown = "ran") {
  const calls: Call[] = [];
  const exec = (file: string, args: readonly string[], options: Record<string, unknown>) => { calls.push({ file, args, options }); return answer; };
  return { calls, exec };
}

test("1.8/2.8/3.6 the one PowerShell runner starts Windows PowerShell by its full path under SystemRoot, with no profile and no prompt, handing it, as a UTF-16 little-endian base64 encoded command, one line loading Microsoft.PowerShell.Utility by its full path under $PSHOME and then the script unchanged", (t) => {
  const kept = process.env.SystemRoot;
  t.after(() => { if (kept === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = kept; });
  process.env.SystemRoot = "/windows";
  const script = "$ErrorActionPreference='Stop'\nWrite-Output 'héllo ✓'";
  const { calls, exec } = recording("the script's output");
  const env = { SystemRoot: "/windows", PATH: "/bin" };
  assert.equal(runPowerShell(script, { timeoutMs: 1000, env }, exec), "the script's output");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.file, path.join("/windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
  assert.deepEqual(calls[0]!.args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
  assert.equal(calls[0]!.args.length, 4);
  assert.equal(Buffer.from(calls[0]!.args[3]!, "base64").toString("utf16le"), `${LOAD_UTILITY}\n${script}`);
});

test("1.8/3.6 on Windows, a script given to the PowerShell runner can call ConvertFrom-Json when no module folder can be searched, because Microsoft.PowerShell.Utility is already loaded", {
  skip: process.platform !== "win32" && "platform:win32: Windows PowerShell and its module search are Windows' own",
  timeout: 240_000,
}, () => {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$env:PSModulePath = $env:SystemRoot + '\\storytree-holds-no-module'",
    `[Console]::Out.Write((ConvertFrom-Json '{"name":"parsed"}').name)`,
  ].join("\n");
  assert.equal(runPowerShell(script, { timeoutMs: 180_000 }), "parsed");
});

test("1.8/2.8/3.6 the PowerShell runner removes PSModulePath from the environment it hands PowerShell, whatever its case, keeps every other variable, and leaves the caller's environment as it was", () => {
  const { calls, exec } = recording();
  const env = { SystemRoot: "/windows", PATH: "/bin", PSModulePath: "C:\\pwsh7\\Modules", psmodulepath: "lower", PsModulePath: "mixed", STORYTREE_USER_PATH: "C:\\x" };
  runPowerShell("1", { timeoutMs: 1000, env }, exec);
  assert.deepEqual(calls[0]!.options.env, { SystemRoot: "/windows", PATH: "/bin", STORYTREE_USER_PATH: "C:\\x" });
  assert.equal(env.PSModulePath, "C:\\pwsh7\\Modules");
});

test("1.8/2.8/3.6 the PowerShell runner takes the process environment when none is given, still without PSModulePath", (t) => {
  const kept = { PSModulePath: process.env.PSModulePath, SystemRoot: process.env.SystemRoot };
  t.after(() => { for (const [name, value] of Object.entries(kept)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
  process.env.PSModulePath = "C:\\pwsh7\\Modules";
  process.env.SystemRoot = "/windows";
  const { calls, exec } = recording();
  runPowerShell("1", { timeoutMs: 1000 }, exec);
  const env = calls[0]!.options.env as Record<string, string>;
  assert.equal(Object.keys(env).some((name) => name.toUpperCase() === "PSMODULEPATH"), false);
  assert.equal(env.SystemRoot, "/windows");
  assert.equal(calls[0]!.file, path.join("/windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
});

test("1.8/2.8/3.6 the PowerShell runner passes the caller's timeout and input on, hides the window, and answers what the process printed", () => {
  const { calls, exec } = recording("printed");
  const env = { SystemRoot: "/windows" };
  assert.equal(runPowerShell("1", { timeoutMs: 30_000, input: "file\tC:\\a", env }, exec), "printed");
  runPowerShell("1", { timeoutMs: 180_000, env }, exec);
  assert.equal(calls[0]!.options.timeout, 30_000);
  assert.equal(calls[1]!.options.timeout, 180_000);
  assert.equal(calls[0]!.options.input, "file\tC:\\a");
  assert.equal(calls[1]!.options.input, undefined);
  assert.equal(calls[0]!.options.windowsHide, true);
});

test("1.8/2.8/3.6 a failure of the PowerShell process reaches the caller as it was thrown, its exit status intact", () => {
  const failure = Object.assign(new Error("exit 73"), { status: 73 });
  const exec = () => { throw failure; };
  assert.throws(() => runPowerShell("1", { timeoutMs: 1000, env: { SystemRoot: "/windows" } }, exec), (error) => error === failure);
});
