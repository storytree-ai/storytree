import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { test } from "node:test";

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

  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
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
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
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
