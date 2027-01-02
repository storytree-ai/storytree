import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { mounted, type DoorWords, type VerbContext } from "@storytree/library/verbs";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { workRecords } from "@storytree/work-records";

import { withLibrary } from "./testing/pg.js";
import { EXPERIMENT_FAMILIES } from "./record/verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const daysAfter = (day: string, days: number): string => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

test("9.2 · Experiments declares `experiment bench sweep`, a dry run unless given --apply: it prints each bench's folder, study, close date, due date and size and what it would delete, deleting nothing", async () => {
  const [family] = EXPERIMENT_FAMILIES;
  assert.deepEqual(family!.families!.map((one) => one.name).sort(), ["arm", "bench"], "bench stands beside arm");
  const benchFamily = family!.families!.find((one) => one.name === "bench")!;
  const sweepVerb = benchFamily.verbs.find((one) => mounted(one.command) && one.command.name === "sweep")!;
  assert.deepEqual(benchFamily.verbs.map((one) => (one.command as { name: string }).name), ["sweep"]);
  assert.equal((sweepVerb.command as { family: string }).family, "experiment bench");
  assert.equal(sweepVerb.inputs.apply?.kind, "switch", "--apply is a switch");

  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, AGENT_POOL_CONFIG: process.env.AGENT_POOL_CONFIG, LANES_DIR: process.env.LANES_DIR };
  await withTempDir(async (home) => {
    await withLibrary(async (library) => {
      const arc = await workRecords(library).createArc({ title: "Study", intent: "Run a study", endState: "It closed" });
      const study = (title: string, date: string) =>
        workRecords(library).addIncrement({ arc: arc.id, title, objective: "Run it", body: "Run it.", outcome: { disposition: "landed", pr: "#1", date } });
      const due = await study("Due study", daysAgo(31));
      const fresh = await study("Fresh study", daysAgo(5));
      const lanes = path.join(home, "storytree-lanes");
      const experiments = path.join(home, "storytree-experiments");
      const dueFolder = path.join(lanes, "due-bench");
      const freshFolder = path.join(experiments, "fresh-bench");
      for (const [folder, one, names] of [[dueFolder, due.id, ["clone.bin", "agent.log"]], [freshFolder, fresh.id, ["fresh-clone.bin"]]] as const) {
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, "BENCH.json"), JSON.stringify({ study: one, bench: names }));
        await writeFile(path.join(folder, "design.md"), "");
      }
      await writeFile(path.join(dueFolder, "clone.bin"), Buffer.alloc(1000));
      await writeFile(path.join(dueFolder, "agent.log"), Buffer.alloc(234));
      await writeFile(path.join(freshFolder, "fresh-clone.bin"), Buffer.alloc(77));
      const context: VerbContext = { library, project: "storytree", session: "s", folder: home };
      process.env.HOME = home;
      process.env.USERPROFILE = home;
      delete process.env.AGENT_POOL_CONFIG;
      delete process.env.LANES_DIR;
      try {
        const answer = await sweepVerb.act({ apply: false }, context, WORDS);

        assert.deepEqual(await readdir(dueFolder).then((names) => names.sort()), ["BENCH.json", "agent.log", "clone.bin", "design.md"], "a dry run deletes nothing");
        assert.deepEqual(await readdir(freshFolder).then((names) => names.sort()), ["BENCH.json", "design.md", "fresh-clone.bin"]);
        for (const shown of [dueFolder, due.id, daysAgo(31), daysAfter(daysAgo(31), 30), "1234", "clone.bin", "agent.log", freshFolder, fresh.id, daysAgo(5), daysAfter(daysAgo(5), 30), "77"]) {
          assert.ok(answer.text.includes(shown), `the answer names ${shown}: ${answer.text}`);
        }
        assert.ok(!answer.text.includes("fresh-clone.bin"), `a bench not yet due would delete nothing: ${answer.text}`);
        assert.ok(!answer.text.includes("design.md"), "an unlisted name is not in what would go");
      } finally {
        for (const [name, value] of Object.entries(before)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    });
  });
});

test("9.2 · `experiment bench sweep --apply` deletes what is due and its answer says deleted, and a bench whose study is not closed is answered as not closed and keeps its names", async () => {
  const [family] = EXPERIMENT_FAMILIES;
  const sweepVerb = family!.families!.find((one) => one.name === "bench")!.verbs[0]!;
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, AGENT_POOL_CONFIG: process.env.AGENT_POOL_CONFIG, LANES_DIR: process.env.LANES_DIR };
  await withTempDir(async (home) => {
    await withLibrary(async (library) => {
      const arc = await workRecords(library).createArc({ title: "Study", intent: "Run a study", endState: "It closed" });
      const due = await workRecords(library).addIncrement({ arc: arc.id, title: "Due study", objective: "Run it", body: "Run it.", outcome: { disposition: "landed", pr: "#1", date: daysAgo(31) } });
      const open = await workRecords(library).addIncrement({ arc: arc.id, title: "Open study", objective: "Run it", body: "Run it." });
      const dueFolder = path.join(home, "storytree-lanes", "due-bench");
      const openFolder = path.join(home, "storytree-experiments", "open-bench");
      for (const [folder, study, name, bytes] of [[dueFolder, due.id, "clone.bin", 4], [openFolder, open.id, "kept.bin", 3]] as const) {
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, "BENCH.json"), JSON.stringify({ study, bench: [name] }));
        await writeFile(path.join(folder, name), Buffer.alloc(bytes));
      }
      const context: VerbContext = { library, project: "storytree", session: "s", folder: home };
      process.env.HOME = home;
      process.env.USERPROFILE = home;
      delete process.env.AGENT_POOL_CONFIG;
      delete process.env.LANES_DIR;
      try {
        assert.equal(homedir(), home, "the sweep only ever sees the temporary home");
        const answer = await sweepVerb.act({ apply: true }, context, WORDS);

        assert.equal(answer.text, [
          "Swept study benches.",
          `${dueFolder}: study ${due.id}, closed ${daysAgo(31)}, due ${daysAfter(daysAgo(31), 30)}, 4 bytes: deleted clone.bin`,
          `${openFolder}: study ${open.id}, not closed, 3 bytes: nothing yet`,
        ].join("\n"));
        assert.deepEqual(await readdir(dueFolder), ["BENCH.json"]);
        assert.deepEqual(await readdir(openFolder).then((names) => names.sort()), ["BENCH.json", "kept.bin"]);
      } finally {
        for (const [name, value] of Object.entries(before)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    });
  });
});

test("9.4 · `experiment bench sweep` looks for benches in the lanes folder the pool configuration names (`lanes`), ~/.storytree/agent-pool when it names none, ~/storytree-lanes with no configuration file, beside ~/storytree-experiments", async () => {
  const [family] = EXPERIMENT_FAMILIES;
  const sweepVerb = family!.families!.find((one) => one.name === "bench")!.verbs[0]!;
  const names = ["HOME", "USERPROFILE", "AGENT_POOL_CONFIG", "LANES_DIR"] as const;
  const before = names.map((name) => [name, process.env[name]] as const);
  await withTempDir(async (home) => {
    await withLibrary(async (library) => {
      const arc = await workRecords(library).createArc({ title: "Study", intent: "Run a study", endState: "It closed" });
      const due = await workRecords(library).addIncrement({ arc: arc.id, title: "Due study", objective: "Run it", body: "Run it.", outcome: { disposition: "landed", pr: "#1", date: daysAgo(31) } });
      const [configured, unnamed, usual, experiments] = ["pool-elsewhere", path.join(".storytree", "agent-pool"), "storytree-lanes", "storytree-experiments"].map((under) => path.join(home, under, "bench"));
      for (const folder of [configured!, unnamed!, usual!, experiments!]) {
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, "BENCH.json"), JSON.stringify({ study: due.id, bench: ["clone.bin"] }));
        await writeFile(path.join(folder, "clone.bin"), Buffer.alloc(4));
      }
      const context: VerbContext = { library, project: "storytree", session: "s", folder: home };
      const listed = (folder: string) => `${folder}: study ${due.id}, closed ${daysAgo(31)}, due ${daysAfter(daysAgo(31), 30)}, 4 bytes: would delete clone.bin`;
      const answered = async () => (await sweepVerb.act({ apply: false }, context, WORDS)).text;
      for (const name of names) delete process.env[name];
      process.env.HOME = home;
      process.env.USERPROFILE = home;
      try {
        assert.equal(await answered(), ["Dry run, nothing deleted: add --apply to delete.", listed(usual!), listed(experiments!)].join("\n"));
        const config = path.join(home, ".storytree", "agent-pool.json");
        await writeFile(config, JSON.stringify({ lanes: "~/pool-elsewhere" }));
        assert.equal(await answered(), ["Dry run, nothing deleted: add --apply to delete.", listed(configured!), listed(experiments!)].join("\n"));
        await writeFile(config, JSON.stringify({ machine: "box" }));
        assert.equal(await answered(), ["Dry run, nothing deleted: add --apply to delete.", listed(unnamed!), listed(experiments!)].join("\n"));
      } finally {
        for (const [name, value] of before) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    });
  });
});

const SERVICE = fileURLToPath(new URL("../box/bench-sweep.service", import.meta.url));
const RUNNER_PLUGIN = fileURLToPath(new URL("../../micks-agent-runner", import.meta.url));

function runUnit(unit: string, home: string, searchPath: string): string {
  const entries = readFileSync(unit, "utf8").split("\n").filter((line) => !line.startsWith("#") && line.includes("=")).map((line) => {
    const at = line.indexOf("=");
    return [line.slice(0, at), line.slice(at + 1).replace(/%%|%h/g, (specifier) => (specifier === "%%" ? "%" : home))] as const;
  });
  const all = (key: string) => entries.filter(([name]) => name === key).map(([, value]) => value);
  const env: Record<string, string> = { HOME: home, PATH: searchPath, ...Object.fromEntries(all("Environment").map((one) => [one.slice(0, one.indexOf("=")), one.slice(one.indexOf("=") + 1)])) };
  const words = (line: string) => [...line.matchAll(/'([^']*)'|"((?:\\.|[^"\\])*)"|(\S+)/g)].map((found) => found[1] ?? found[2]?.replace(/\\(.)/g, "$1") ?? found[3]!);
  const expand = (word: string) => (/^\$[A-Za-z_]\w*$/.test(word) ? (env[word.slice(1)] ?? "").split(/\s+/).filter(Boolean) : [word.replace(/\$\$|\$\{(\w+)\}/g, (_, name: string | undefined) => (name === undefined ? "$" : (env[name] ?? "")))]);
  let said = "";
  for (const line of [...all("ExecStartPre"), ...all("ExecStart")]) {
    const prefix = /^[-@:+!]*/.exec(line)![0];
    const [command = "", ...args] = words(line.slice(prefix.length)).flatMap(expand);
    const opened = ["StandardOutput", "StandardError"].map((stream) => {
      const file = all(stream).at(-1)?.replace(/^(append|file|truncate):/, "");
      return file?.startsWith("/") ? openSync(file, "a") : ("pipe" as const);
    });
    try {
      const ran = spawnSync(command, args, { cwd: all("WorkingDirectory").at(-1)?.replace(/^-/, "") ?? home, env, encoding: "utf8", stdio: ["ignore", ...opened], timeout: 60_000 });
      said += `${ran.stdout ?? ""}${ran.stderr ?? ""}`;
      if (!prefix.includes("-")) assert.equal(ran.status, 0, `${line}\n${said}`);
    } finally {
      for (const one of opened) if (one !== "pipe") closeSync(one);
    }
  }
  return said;
}

test("9.4 · box/bench-sweep.service appends the sweep's output and errors to sweep/bench-sweep.log in the lanes folder the pool configuration names, ~/storytree-lanes with no configuration", { skip: process.platform !== "linux" && "platform:linux: the unit is the Mint box's systemd service" }, async () => {
  for (const configured of [true, false]) {
    await withTempDir(async (home) => {
      const bin = path.join(home, "bin");
      const checkout = path.join(home, "code", "storytree03");
      mkdirSync(bin);
      mkdirSync(path.join(checkout, "factory", "plugins"), { recursive: true });
      symlinkSync(RUNNER_PLUGIN, path.join(checkout, "factory", "plugins", "micks-agent-runner"));
      writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\necho "pnpm $*"\necho "sweep warning" >&2\n`);
      chmodSync(path.join(bin, "pnpm"), 0o755);
      if (configured) {
        mkdirSync(path.join(home, ".storytree"));
        writeFileSync(path.join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/pool-elsewhere" }));
      }
      const logIn = (folder: string) => path.join(home, folder, "sweep", "bench-sweep.log");
      for (const folder of ["pool-elsewhere", "storytree-lanes"]) {
        mkdirSync(path.dirname(logIn(folder)), { recursive: true });
        writeFileSync(logIn(folder), "an earlier sweep\n");
      }

      const said = runUnit(SERVICE, home, [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(":"));

      const appended = "an earlier sweep\npnpm -s storytree experiment bench sweep --apply\nsweep warning\n";
      const [to, not] = configured ? ["pool-elsewhere", "storytree-lanes"] : ["storytree-lanes", "pool-elsewhere"];
      assert.equal(readFileSync(logIn(to), "utf8"), appended, `the log in ~/${to}; the unit said: ${said}`);
      assert.equal(readFileSync(logIn(not), "utf8"), "an earlier sweep\n", `nothing is added in ~/${not}`);
    });
  }
});
