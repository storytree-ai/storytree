import assert from "node:assert/strict";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { runNode, startNode } from "./index.js";

function variables(t: TestContext, values: Record<string, string>): void {
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
}

test("5.1 · a program that earns DEP0190, started with the caller's arguments, folder, environment and channels, leaves on stderr only what it wrote itself, though that environment holds NODE_NO_WARNINGS=0", async (t) => {
  variables(t, { START_NODE_OF_THIS_PROCESS: "not the caller's" });
  const env: NodeJS.ProcessEnv = { ...process.env, START_NODE_OF_THE_CALLER: "handed over", NODE_NO_WARNINGS: "0" };
  delete env["START_NODE_OF_THIS_PROCESS"];
  const folder = realpathSync.native(tmpdir());
  const program = `process.once("message", (word) => {
  process.stderr.write("its own, before\\n");
  require("node:child_process").spawnSync("exit", ["0"], { shell: true, stdio: "ignore" });
  process.stdout.write(JSON.stringify({ word, args: process.argv.slice(1), folder: process.cwd(), caller: process.env.START_NODE_OF_THE_CALLER, other: process.env.START_NODE_OF_THIS_PROCESS ?? null, quiet: process.env.NODE_NO_WARNINGS }));
  process.stderr.write("its own, after\\n");
  process.disconnect();
});`;

  const child = startNode(["-e", program, "--", "two words", '--flag="x"'], { cwd: folder, env, stdio: ["ignore", "pipe", "pipe", "ipc"], timeout: 60_000 });
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr?.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const closed = once(child, "close");
  child.send("sent over the channel");
  await closed;

  assert.equal(stderr, "its own, before\nits own, after\n");
  assert.deepEqual(JSON.parse(stdout), { word: "sent over the channel", args: ["two words", '--flag="x"'], folder, caller: "handed over", other: null, quiet: "1" });
});

test("5.1 · a program started with no environment given gets this process's, with NODE_NO_WARNINGS=1 in place of the 0 it holds", async (t) => {
  variables(t, { START_NODE_OF_THIS_PROCESS: "handed down", NODE_NO_WARNINGS: "0" });
  const child = startNode(["-e", "process.stdout.write(JSON.stringify([process.env.START_NODE_OF_THIS_PROCESS, process.env.NODE_NO_WARNINGS]))"], {});
  let stdout = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  await once(child, "close");

  assert.equal(stdout, '["handed down","1"]');
});

const READS_ALL = `const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  const input = Buffer.concat(chunks).toString("utf8");`;

test("5.2 · a program run to its end answers its exit code, no signal, and what it wrote to stdout and to stderr, its input being the text given", async () => {
  const answer = await runNode(["-e", `${READS_ALL}
  process.stdout.write("out: " + input);
  process.stderr.write("err: " + input);
  process.exitCode = 3;
});`], { input: "typed in\n" });

  assert.deepEqual(answer, { status: 3, signal: null, stdout: "out: typed in\n", stderr: "err: typed in\n" });
});

test("5.2 · a program run with no input reads an empty stdin that has ended", async () => {
  const answer = await runNode(["-e", `setTimeout(() => process.exit(9), 60_000).unref();
${READS_ALL}
  process.stdout.write(JSON.stringify(input));
});`]);

  assert.deepEqual(answer, { status: 0, signal: null, stdout: '""', stderr: "" });
});

test("5.2 · text far longer than one read, of two, three and four byte characters, arrives whole and unchanged on stdin, stdout and stderr", async () => {
  const input = "é€🌳".repeat(50_000);
  const answer = await runNode(["-e", `${READS_ALL}
  process.stdout.write(input);
  process.stderr.write(input);
});`], { input });

  assert.equal(answer.status, 0);
  assert.ok(answer.stdout === input, `stdout is not the input: ${answer.stdout.length} characters of ${input.length}`);
  assert.ok(answer.stderr === input, `stderr is not the input: ${answer.stderr.length} characters of ${input.length}`);
});

test("5.2 · the answer waits for the streams to close, holding what is written to them after the program itself has exited", async () => {
  const later = `const program = Number(process.argv[1]);
const looking = setInterval(() => {
  try {
    process.kill(program, 0);
  } catch {
    clearInterval(looking);
    process.stdout.write("late out");
    process.stderr.write("late err");
  }
}, 10);`;
  const answer = await runNode(["-e", `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(later)}, String(process.pid)], { detached: true, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] }).unref();`]);

  assert.deepEqual(answer, { status: 0, signal: null, stdout: "late out", stderr: "late err" });
});

test("5.2 · a program ended at the time limit its caller gives answers the signal that ended it and no exit code", async () => {
  const answer = await runNode(["-e", "setTimeout(() => {}, 60_000)"], { timeout: 500 });

  assert.deepEqual(answer, { status: null, signal: "SIGTERM", stdout: "", stderr: "" });
});

test("5.2 · a program that exits without reading an input larger than a pipe holds still answers its exit code", async () => {
  const answer = await runNode(["-e", 'process.stdout.write("done")'], { input: "x".repeat(8 * 1024 * 1024) });

  assert.deepEqual(answer, { status: 0, signal: null, stdout: "done", stderr: "" });
});

test("5.2 · a program that cannot be started, its folder not existing, is refused with the start's error", async () => {
  const nowhere = path.join(fileURLToPath(new URL("./", import.meta.url)), "no-such-folder");

  await assert.rejects(runNode(["-e", ""], { cwd: nowhere }), { code: "ENOENT" });
});
