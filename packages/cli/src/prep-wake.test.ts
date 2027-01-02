import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { leasesPool } from "@storytree/leases";
import { connect } from "@storytree/library";
import { SESSION_ENV, WATCHED_HARNESSES, type WatchedHarness } from "@storytree/project-and-caller/caller";
import { testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { PREP_FAMILIES } from "@storytree/arc-surface/question-prep/verbs";
import { removeTemp } from "@storytree/test-waits";

import { parseArgs } from "./door/args.js";
import type { Context } from "./door/door.js";
import { family } from "./door/mount.js";

const prepWake = family(PREP_FAMILIES[0] as Parameters<typeof family>[0]).verbs.find((one) => one.name === "prep-wake")!;

const OPEN_QUESTIONS = ["question_000000000001", "question_000000000002"].map((id) => ({ id, fields: { lifecycle: "open" } }));

async function withListener(work: (listener: Context) => Promise<void>): Promise<void> {
  const server = await connect({ url: testServerUrl() });
  try {
    const caller = { library: { name: "p", list: async (kind: string) => (kind === "question" ? OPEN_QUESTIONS : []) }, project: "p", session: "listener", folder: "/work", log: { lines: async () => [] }, server } as unknown as Awaited<ReturnType<Context["activityContext"]>>;
    const listener = { cwd: "/work", out: () => {}, activityContext: async () => caller } as unknown as Context;
    await work(listener);
  } finally {
    try {
      const db = await leasesPool(server);
      await db.query("DELETE FROM lease_tickets WHERE key = ANY($1)", [OPEN_QUESTIONS.map(({ id }) => `question-prep:${id}`)]);
    } finally {
      await server.close();
    }
  }
}

async function fromTheListener<T>(work: () => Promise<T>): Promise<T> {
  const names = [...(WATCHED_HARNESSES as readonly WatchedHarness[]).flatMap((harness) => harness.shellSession === undefined ? [] : [harness.shellSession]), SESSION_ENV];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  try {
    return await work();
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

async function withFakeSystemdRun(work: (argv: () => Promise<string[]>) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "prep-wake-fake-"));
  const bin = path.join(root, "bin");
  await mkdir(bin);
  await mkdir(path.join(root, "storytree-lanes"));
  await writeFile(path.join(root, "storytree-lanes", "run-lane.sh"), "#!/bin/sh\n");
  await writeFile(path.join(bin, "systemd-run"), `#!/bin/sh\nprintf '%s\\n' "$@" >> "${root}/argv"\nexit 0\n`);
  await chmod(path.join(bin, "systemd-run"), 0o755);
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, AGENT_POOL_CONFIG: process.env.AGENT_POOL_CONFIG, LANES_DIR: process.env.LANES_DIR };
  delete process.env.AGENT_POOL_CONFIG;
  delete process.env.LANES_DIR;
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH ?? ""}`;
  process.env.HOME = root;
  try {
    await work(() => readFile(path.join(root, "argv"), "utf8").then((text) => text.split("\n").slice(0, -1), () => []));
  } finally {
    if (saved.PATH === undefined) delete process.env.PATH;
    else process.env.PATH = saved.PATH;
    if (saved.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = saved.HOME;
    if (saved.AGENT_POOL_CONFIG === undefined) delete process.env.AGENT_POOL_CONFIG;
    else process.env.AGENT_POOL_CONFIG = saved.AGENT_POOL_CONFIG;
    if (saved.LANES_DIR === undefined) delete process.env.LANES_DIR;
    else process.env.LANES_DIR = saved.LANES_DIR;
    await removeTemp(root);
  }
}

test("arc-surface 6.1 · the voice listener, which has no agent session in its environment, runs `schedule prep-wake <ids> --held <why>` and is not refused: it starts one prep attempt for each id, each brief naming only its own, and its line names the reason", { skip: process.platform === "win32" ? "platform:win32: the prep launcher runs a shell script as systemd-run on the Mint box" : false }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "prep-wake-listener-"));
  try {
    await withListener(async (listener) => {
      await withFakeSystemdRun(async (argv) => {
        const ids = ["question_000000000001", "question_000000000002"];
        const woke = await fromTheListener(() => prepWake.act(parseArgs([...ids, "--held", "voice run 7 holds the box", "--dir", dir], [], "/work"), listener));

        assert.ok(woke.text.includes("voice run 7 holds the box"), woke.text);
        assert.deepEqual((await readdir(dir)).includes("pending.json") ? JSON.parse(await readFile(path.join(dir, "pending.json"), "utf8")) : [], [], "nothing is left pending");
        const runs = (await readdir(dir)).filter((file) => file.endsWith(".questions.json")).sort().map((file) => file.replace(/\.questions\.json$/, ""));
        assert.equal(runs.length, 2, "one attempt for each id");
        assert.match(runs[0]!, /^prep-\d{4}-\d\d-\d\d-\d\d-1$/);
        assert.match(runs[1]!, /^prep-\d{4}-\d\d-\d\d-\d\d-2$/);
        const blocks = (await argv()).reduce<string[][]>((all, line) => {
          if (line === "--user") all.push([]);
          all.at(-1)!.push(line);
          return all;
        }, []);
        assert.equal(blocks.length, 2, "systemd-run ran once for each attempt");
        for (const [at, run] of runs.entries()) {
          const journal = JSON.parse(await readFile(path.join(dir, `${run}.questions.json`), "utf8")) as { unit?: string; questions?: string[] };
          assert.deepEqual(journal.questions, [ids[at]]);
          assert.match(journal.unit ?? "", new RegExp(`^question-${run}-[0-9a-f]{8}$`));
          assert.match(woke.text, new RegExp(`question prep: started .*${run} for ${ids[at]}`), woke.text);
          assert.deepEqual(blocks[at]!.slice(0, 3), ["--user", "--collect", `--unit=${journal.unit}`], "its own unit, in the order the attempts started");
          assert.ok(blocks[at]!.at(-1)!.includes(path.join(dir, `${run}.brief.md`)), "the script hands the lane the run's brief");
          const brief = await readFile(path.join(dir, `${run}.brief.md`), "utf8");
          assert.ok(brief.includes(ids[at]!), `the brief names ${ids[at]}`);
          assert.equal(brief.includes(ids[1 - at]!), false, "the brief names no other question");
        }
      });
    });
  } finally {
    await removeTemp(dir);
  }
});

test("arc-surface 6.1 · the voice listener's end-mark wake, `schedule prep-wake` with no ids and no agent session in its environment, is not refused: with nothing raised, pending or running it says there is nothing to start and starts nothing", { skip: process.platform === "win32" ? "platform:win32: the prep launcher runs a shell script as systemd-run on the Mint box" : false }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "prep-wake-listener-"));
  try {
    await withListener(async (listener) => {
      await withFakeSystemdRun(async (argv) => {
        const woke = await fromTheListener(() => prepWake.act(parseArgs(["--dir", dir], [], "/work"), listener));

        assert.equal(woke.text, "question prep: nothing to start.");
        assert.deepEqual(await readdir(dir), [], "no run was started and nothing is pending");
        assert.deepEqual(await argv(), [], "systemd-run was not run");
      });
    });
  } finally {
    await removeTemp(dir);
  }
});
