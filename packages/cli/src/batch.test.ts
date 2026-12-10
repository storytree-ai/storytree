import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { assertExitCode, BuiltCommand, inWorld, storytree, type World } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

interface Answer {
  readonly id: string | null;
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

async function batch(world: World, lines: readonly string[]): Promise<Answer[]> {
  const ran = await storytree(command.script, ["batch"], { cwd: world.folder, home: world.home, input: lines.map((line) => `${line}\n`).join("") });
  assertExitCode(ran, 0, "storytree batch once its input closed");
  return ran.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Answer);
}

test("1.57 · each request line is answered by one line with the exit code, stdout and stderr the command gives run alone", async () => {
  await inWorld(command, async (world) => {
    await (await world.library()).defineTerm({ term: "Mailer", meaning: "Sends the sign-up email" });
    const found = ["library", "search", "Mailer"];
    const unknown = ["questoin", "list"];
    const aloneFound = await world.run(found);
    const aloneUnknown = await world.run(unknown);
    assert.equal(aloneFound.code, 0, aloneFound.stderr);
    assert.equal(aloneUnknown.code, 2, aloneUnknown.stderr);

    const answers = await batch(world, [JSON.stringify({ id: "a", argv: found }), JSON.stringify({ id: "b", argv: unknown })]);

    assert.equal(answers.length, 2, JSON.stringify(answers));
    const byId = new Map(answers.map((answer) => [answer.id, answer]));
    assert.deepEqual(byId.get("a"), { id: "a", code: aloneFound.code, out: aloneFound.stdout, err: aloneFound.stderr });
    assert.deepEqual(byId.get("b"), { id: "b", code: aloneUnknown.code, out: aloneUnknown.stdout, err: aloneUnknown.stderr });
  });
});

test("1.57 · a line that is not a request is answered with code 2 and the problem, keeping its id when it has one", async () => {
  await inWorld(command, async (world) => {
    const answers = await batch(world, [
      "this is not json",
      JSON.stringify({ id: "no-argv" }),
      JSON.stringify({ id: "bad-argv", argv: "library search" }),
      JSON.stringify({ argv: ["library", "search", "x"] }),
    ]);

    assert.equal(answers.length, 4, JSON.stringify(answers));
    const [notJson, noArgv, badArgv, noId] = answers;
    assert.deepEqual({ ...notJson, err: undefined }, { id: null, code: 2, out: "", err: undefined });
    assert.notEqual(notJson!.err, "");
    assert.deepEqual({ ...noArgv, err: undefined }, { id: "no-argv", code: 2, out: "", err: undefined });
    assert.match(noArgv!.err, /argv/);
    assert.deepEqual({ ...badArgv, err: undefined }, { id: "bad-argv", code: 2, out: "", err: undefined });
    assert.match(badArgv!.err, /argv/);
    assert.equal(noId!.id, null);
    assert.equal(noId!.code, 2);
    assert.match(noId!.err, /id/);
  });
});

test("1.57 · a nested batch is refused with code 2 saying so, and the requests beside it still run", async () => {
  await inWorld(command, async (world) => {
    const unknown = ["questoin", "list"];
    const alone = await world.run(unknown);

    const answers = await batch(world, [JSON.stringify({ id: "inner", argv: ["batch"] }), JSON.stringify({ id: "beside", argv: unknown })]);

    assert.equal(answers.length, 2, JSON.stringify(answers));
    const byId = new Map(answers.map((answer) => [answer.id, answer]));
    const refused = byId.get("inner")!;
    assert.equal(refused.code, 2);
    assert.equal(refused.out, "");
    assert.match(refused.err, /batch/);
    assert.deepEqual(byId.get("beside"), { id: "beside", code: alone.code, out: alone.stdout, err: alone.stderr });
  });
});

test("1.57 · it ends with exit 0 and no answer when its input closes with no request", async () => {
  await inWorld(command, async (world) => {
    const answers = await batch(world, []);

    assert.deepEqual(answers, []);
  });
});
