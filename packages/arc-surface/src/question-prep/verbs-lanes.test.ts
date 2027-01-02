import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { commandInput } from "@storytree/library/command-input";
import { VerbRefusal } from "@storytree/library/verbs";

import { NOT_WINDOWS, RECORD_ARGV, WORDS, journalsOf, prepWake, raiseOpen, withFakeSystemctl, withFakeSystemdRun, withRunner } from "./testing/wake-door.js";

async function put(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

async function withConfiguration(file: string, lanes: string, named: boolean, body: () => Promise<void>): Promise<void> {
  await put(file, JSON.stringify({ lanes }));
  if (named) process.env.AGENT_POOL_CONFIG = file;
  try {
    await body();
  } finally {
    delete process.env.AGENT_POOL_CONFIG;
  }
}

test("6.14 · `schedule prep-wake` starts run-lane.sh from, and journals the attempt in, the lanes folder the pool configuration names (~/.storytree/agent-pool.json, or the file AGENT_POOL_CONFIG names), ~/storytree-lanes with no configuration", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const [own, named, none] = await raiseOpen(library, "Provider", "Region", "Plan");
    const cases = [
      { question: own, name: "~/.storytree/agent-pool.json", folder: "pool-elsewhere", file: (home: string) => path.join(home, ".storytree", "agent-pool.json"), lanes: () => "~/pool-elsewhere", byEnv: false },
      { question: named, name: "AGENT_POOL_CONFIG", folder: "pool-named", file: (home: string) => path.join(home, "named.json"), lanes: (home: string) => path.join(home, "pool-named"), byEnv: true },
      { question: none, name: "no configuration", folder: "storytree-lanes", file: undefined, lanes: () => "", byEnv: false },
    ];
    for (const one of cases) {
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        await withFakeSystemctl(box.home);
        const lanes = path.join(box.home, one.folder);
        await put(path.join(lanes, "run-lane.sh"), "#!/bin/sh\n");
        const wake = async () => {
          const typed = commandInput(prepWake, { word: (at) => [one.question][at], flag: () => undefined, flags: () => [], has: () => false, names: () => [] });
          await prepWake.act(typed, context, WORDS);
          const prep = path.join(lanes, "question-prep");
          assert.deepEqual((await journalsOf(prep).catch(() => [])).map(({ questions }) => questions), [[one.question]], `${one.name}: the attempt is journalled in ${prep}`);
          const script = (await box.argv()).at(-1) ?? "";
          assert.ok(script.includes(`bash '${path.join(lanes, "run-lane.sh")}' `), `${one.name}: ${script}`);
        };
        if (one.file === undefined) await wake();
        else await withConfiguration(one.file(box.home), one.lanes(box.home), one.byEnv, wake);
      });
    }
  });
});

test("6.14 · with the pool configuration naming a lanes folder that holds no run-lane.sh, `schedule prep-wake` refuses naming that folder's run-lane.sh, starting nothing, even with one in ~/storytree-lanes", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const [question] = await raiseOpen(library, "Provider");
    await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
      await withFakeSystemctl(box.home);
      const runLane = path.join(box.home, "pool-elsewhere", "run-lane.sh");
      await withConfiguration(path.join(box.home, ".storytree", "agent-pool.json"), "~/pool-elsewhere", false, async () => {
        await assert.rejects(
          async () => prepWake.act({ questions: [question] }, context, WORDS),
          (error: unknown) => {
            assert.ok(error instanceof VerbRefusal, String(error));
            assert.ok(error.message.includes(`(${runLane})`), error.message);
            return true;
          },
        );
      });
      assert.deepEqual(await box.argv(), [], "systemd-run is not run");
    });
  });
});

test("6.15 · off the box, the ssh command `schedule prep-wake`'s refusal prints signs in as the `machineUser` that ~/.storytree/agent-pool.json, or the file AGENT_POOL_CONFIG names, names, and as ssh's own user with no configuration, none named or an empty one", { skip: NOT_WINDOWS }, async () => {
  await withRunner(async (context, library) => {
    const [question] = await raiseOpen(library, "Provider");
    const cases = [
      { name: "~/.storytree/agent-pool.json names it", config: { machineUser: "pool-user" }, byEnv: false, host: "pool-user@mint" },
      { name: "AGENT_POOL_CONFIG names the file", config: { machineUser: "named-user" }, byEnv: true, host: "named-user@mint" },
      { name: "no configuration", config: undefined, byEnv: false, host: "mint" },
      { name: "none named", config: {}, byEnv: false, host: "mint" },
      { name: "an empty one", config: { machineUser: "" }, byEnv: false, host: "mint" },
    ];
    for (const one of cases) {
      await withFakeSystemdRun(`${RECORD_ARGV}\nexit 0`, async (box) => {
        const file = one.byEnv ? path.join(box.home, "named.json") : path.join(box.home, ".storytree", "agent-pool.json");
        if (one.config !== undefined) await put(file, JSON.stringify(one.config));
        if (one.byEnv) process.env.AGENT_POOL_CONFIG = file;
        await assert.rejects(
          async () => prepWake.act({ questions: [question] }, context, WORDS),
          (error: unknown) => {
            assert.ok(error instanceof VerbRefusal, String(error));
            const command = `ssh ${one.host} 'cd ~/code/storytree03 && pnpm -s storytree schedule prep-wake ${question}'`;
            assert.ok(error.message.endsWith(`: ${command}`), `${one.name}: ${error.message}`);
            return true;
          },
        );
        assert.deepEqual(await box.argv(), [], "systemd-run is not run");
      }, false);
    }
  });
});
