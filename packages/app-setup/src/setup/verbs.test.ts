import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { VerbRefusal, type DoorWords, type Verb } from "@storytree/library/verbs";
import { removeTemp } from "@storytree/test-waits";

import { SETUP_FAMILIES, type SetupVerbContext } from "../door/verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("8.10 · the app setup declares doctor, setup, project, import and pipeline at their places, each run without a caller but import and pipeline wire; setup install | remove runs the installed setup script, and any other word is a misuse", async (t) => {
  assert.deepEqual(SETUP_FAMILIES.map((family) => [family.name, family.order]), [["doctor", 8], ["setup", 20], ["project", 21], ["import", 22], ["pipeline", 23]]);
  const verbs = SETUP_FAMILIES.flatMap((family) => [...(family.bare === undefined ? [] : [family.bare]), ...family.verbs]);
  assert.deepEqual(verbs.filter((one) => !one.callerless).map((one) => "name" in one.command && one.command.name), ["import", "wire"]);

  const dir = mkdtempSync(path.join(tmpdir(), "setup-verbs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "storytree-setup.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));");
  const setup = SETUP_FAMILIES.find((family) => family.name === "setup")!.bare! as Verb<never, SetupVerbContext>;
  const context: SetupVerbContext = { folder: dir, script: path.join(dir, "storytree.mjs") };
  for (const action of ["install", "remove"]) assert.deepEqual(JSON.parse((await setup.act({ action } as never, context, WORDS)).text), [action]);
  for (const action of [undefined, "both"]) {
    await assert.rejects(setup.act({ action } as never, context, WORDS), (error: unknown) => error instanceof VerbRefusal && error.misuse);
  }
  await assert.rejects(setup.act({ action: "install" } as never, { folder: dir }, WORDS), /runs from an installed storytree/);
});

function standIn(t: { after: (fn: () => void | Promise<void>) => void }, source: string): { setup: Verb<never, SetupVerbContext>; context: SetupVerbContext } {
  const dir = mkdtempSync(path.join(tmpdir(), "setup-verbs-"));
  t.after(() => removeTemp(dir));
  writeFileSync(path.join(dir, "storytree-setup.mjs"), source);
  const setup = SETUP_FAMILIES.find((family) => family.name === "setup")!.bare! as Verb<never, SetupVerbContext>;
  return { setup, context: { folder: dir, script: path.join(dir, "storytree.mjs") } };
}

async function refusalOf(run: Promise<unknown>): Promise<string> {
  let message = "";
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof VerbRefusal, `expected a VerbRefusal, got ${String(error)}`);
    message = error.message;
    return true;
  });
  return message;
}

for (const action of ["install", "remove"]) {
  test(`8.49 · a failed setup ${action} refusal names the exit status 3, a run time and what the script printed`, async (t) => {
    const { setup, context } = standIn(t, 'console.log("printed-out"); console.error("printed-err"); process.exit(3);');
    const message = await refusalOf(setup.act({ action } as never, context, WORDS));
    assert.match(message, /printed-out/);
    assert.match(message, /printed-err/);
    assert.match(message, /(?:exit|status)[^\n]*\b3\b/i);
    assert.match(message, /\b\d+(?:\.\d+)? ?(?:ms|s|seconds|milliseconds)\b/);
  });
}

test("8.49 · a setup script killed by a signal is refused naming SIGTERM, that it had no exit status, a run time and what it printed", { skip: process.platform === "win32" ? "platform:win32: Windows has no POSIX signals" : false }, async (t) => {
  const { setup, context } = standIn(t, 'console.log("before-kill"); process.kill(process.pid, "SIGTERM"); setTimeout(() => {}, 60000);');
  const message = await refusalOf(setup.act({ action: "install" } as never, context, WORDS));
  assert.match(message, /before-kill/);
  assert.match(message, /SIGTERM/);
  assert.match(message, /\b(?:no|without)\b[^\n]*\b(?:exit|status)\b|\bnone\b/i);
  assert.match(message, /\b\d+(?:\.\d+)? ?(?:ms|s|seconds|milliseconds)\b/);
});

test("8.49 · a setup script that cannot be started is refused naming its spawn error, that it had no exit status and a run time", async (t) => {
  const { setup, context } = standIn(t, "");
  const real = process.execPath;
  process.execPath = path.join(path.dirname(context.script!), "no-such-node");
  let message: string;
  try {
    message = await refusalOf(setup.act({ action: "remove" } as never, context, WORDS));
  } finally {
    process.execPath = real;
  }
  assert.match(message, /ENOENT/);
  assert.match(message, /\b(?:no|without)\b[^\n]*\b(?:exit|status)\b|\bnone\b/i);
  assert.match(message, /\b\d+(?:\.\d+)? ?(?:ms|s|seconds|milliseconds)\b/);
});

test("8.49 · a successful setup run returns exactly what the script printed to standard output, with no status or time added", async (t) => {
  const { setup, context } = standIn(t, 'process.stdout.write("line one\\nline two\\n"); console.error("noise");');
  for (const action of ["install", "remove"]) {
    assert.equal((await setup.act({ action } as never, context, WORDS)).text, "line one\nline two\n");
  }
});
