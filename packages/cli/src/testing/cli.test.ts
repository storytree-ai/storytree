import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { assertExitCode, rerunOnConnectTimeout, type Ran } from "./cli.js";

const explained = "storytree isn't reachable: its database took longer than 10 seconds to answer, and this computer may be busy. Check that the storytree app is responding, then try again.\n";
const raw = "Connection terminated due to connection timeout\n";

function answered(code: number, stderr: string, stdout = ""): Ran {
  return { code, stderr, stdout, ms: 1 };
}

async function rerun(...answers: Ran[]) {
  const printed: string[] = [];
  let runs = 0;
  const context = { filePath: fileURLToPath(import.meta.url), diagnostic: (message: string) => void printed.push(message) };
  const answer = await rerunOnConnectTimeout(context, "the nest", async () => answers[Math.min(runs++, answers.length - 1)]!);
  return { answer, runs, printed };
}

test("a wrong built-command exit code reports both child streams and the command context", () => {
  const ran = { code: 1, stderr: "Cannot load installed command\n", stdout: "starting setup\n" };
  assert.throws(() => assertExitCode(ran, 2, "setup disconnect both"), (error: unknown) => {
    assert.ok(error instanceof assert.AssertionError);
    assert.equal(error.actual, 1);
    assert.equal(error.expected, 2);
    assert.match(error.message, /setup disconnect both/);
    assert.match(error.message, /stderr:\nCannot load installed command/);
    assert.match(error.message, /stdout:\nstarting setup/);
    return true;
  });
  assertExitCode({ ...ran, code: 2 }, 2);
});

test("a command refused on a database connect timeout, in either wording, is run again, its later answer returned and the storytree test retry marker printed", async () => {
  for (const [timeout, later] of [[explained, answered(0, "", "nested\n")], [raw, answered(1, "no such capability\n")]] as const) {
    const { answer, runs, printed } = await rerun(answered(1, timeout), later);
    assert.equal(answer, later, `${timeout}returned:\n${answer.stderr}`);
    assert.equal(runs, 2);
    assert.equal(printed.length, 1);
    assert.match(printed[0]!, /^storytree test retry · [^·]*cli\.test\.ts · the nest · retry 1 of 2 after \d+ ms · /);
    assert.ok(printed[0]!.endsWith(timeout.trimEnd()), printed[0]);
  }
});

test("a command's success, refusal or other failure is returned from its first run, run once, with no retry marker", async () => {
  const others = [
    answered(0, "", "nested\n"),
    answered(0, raw, "nested\n"),
    answered(1, "the parent's code has no folder with its own entry file\n"),
    answered(1, "the Git reads took longer than 8000 ms\n"),
    answered(1, "canceling statement due to statement timeout\n"),
    answered(1, "", explained),
  ];
  for (const other of others) {
    const { answer, runs, printed } = await rerun(other, answered(0, "", "a second run\n"));
    assert.equal(answer, other, `${other.stderr}${other.stdout}`);
    assert.equal(runs, 1, `${other.stderr}${other.stdout}`);
    assert.deepEqual(printed, []);
  }

  let runs = 0;
  const context = { filePath: undefined, diagnostic: () => assert.fail("no retry") };
  await assert.rejects(rerunOnConnectTimeout(context, "the nest", async () => {
    runs++;
    throw new Error("spawn node ENOENT");
  }), { message: "spawn node ENOENT" });
  assert.equal(runs, 1);
});

test("a command that times out on its connect every time is run three times and the caller is given the last run's answer with its stderr", async () => {
  const last = answered(1, explained, "third\n");
  const { answer, runs, printed } = await rerun(answered(1, explained, "first\n"), answered(1, raw, "second\n"), last, answered(0, "", "a fourth run\n"));
  assert.equal(runs, 3);
  assert.equal(answer, last, `${answer.stdout}${answer.stderr}`);
  assert.deepEqual(printed.map((line) => line.match(/retry \d of \d/)?.[0]), ["retry 1 of 2", "retry 2 of 2"]);
});
