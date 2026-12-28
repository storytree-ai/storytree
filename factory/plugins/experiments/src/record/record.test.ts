import assert from "node:assert/strict";
import { test } from "node:test";

import { mounted, VerbRefusal, type DoorWords, type VerbContext } from "@storytree/library/verbs";

import { withLibrary } from "../testing/pg.js";
import { EXPERIMENT_FAMILIES } from "./verbs.js";

const TWIN_BUILD = {
  title: "Twin build of nextjs-vite-rewrite",
  description: "Does the Map help agents on a long multi-agent build?",
  arms: [
    { name: "map-reads-on", description: "The factory as it runs" },
    { name: "map-reads-off", description: "The factory with Map reads denied", denies: { tools: ["focus"], commands: ["storytree map"] } },
  ],
  hypotheses: ["Lanes with Map reads spend fewer tokens before their first edit"],
  measures: ["Share of the 370 tests passing after each merge"],
  criteria: { helps: "The on arm's pass share rises faster", noHelp: "The curves stay within 5 points", inconclusive: "Either arm stops before 20 merges" },
  budget: "The owner's subscription",
  stopRules: ["Stop an arm when its pass share has not risen for 10 merges"],
};

test("4.1 · Freezing an experiment stamps the time once, after which only its outcome may be changed", async () => {
  await withLibrary(async (library) => {
    const [family] = EXPERIMENT_FAMILIES;
    const freeze = family!.verbs.find((one) => mounted(one.command) && one.command.name === "freeze")!;
    const writer = { actor: "session:s" };
    const context: VerbContext = { library, project: "storytree", session: "s", folder: process.cwd(), writer };
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const experiment = await library.writeKnowledge("experiment", TWIN_BUILD);

    const before = Date.now();
    const answer = await freeze.act({ experiment: experiment.id }, context, words);
    const stamp = ((await library.get(experiment.id))?.fields as { frozen?: string }).frozen;
    assert.ok(stamp !== undefined && Date.parse(stamp) >= before - 1000 && Date.parse(stamp) <= Date.now(), `freezing stamps the time now: ${stamp}`);
    assert.match(answer.text, new RegExp(`Froze experiment ${experiment.id} at ${stamp}`));

    await assert.rejects(freeze.act({ experiment: experiment.id }, context, words), (error: unknown) => error instanceof VerbRefusal && error.message.includes(`already frozen at ${stamp}`), "a second freeze is refused, keeping the first time");
    assert.equal(((await library.get(experiment.id))?.fields as { frozen?: string }).frozen, stamp, "the stamp is the first freeze's");

    const principle = await library.writeKnowledge("principle", { title: "Small", description: "Small", statement: "Small", why: "Small", howToApply: "Small" });
    for (const id of [principle.id, "experiment_000000000000"]) {
      await assert.rejects(freeze.act({ experiment: id }, context, words), (error: unknown) => error instanceof VerbRefusal && error.message.includes(id), `${id} is no experiment to freeze`);
    }

    await assert.rejects(
      library.editNote(experiment.id, { hypotheses: ["Lanes with Map reads finish sooner"] }, writer),
      (error: unknown) => error instanceof RangeError && error.message.includes(`experiment ${experiment.id} was frozen at ${stamp}: only its outcome may be added, not "hypotheses"`),
      "a frozen record refuses a change to a hypothesis",
    );
    assert.deepEqual(((await library.get(experiment.id))?.fields as { hypotheses: string[] }).hypotheses, TWIN_BUILD.hypotheses, "the refused change left the hypotheses as written");

    await library.editNote(experiment.id, { outcome: "The on arm's pass share rose faster: the Map helped" }, writer);
    assert.equal(((await library.get(experiment.id))?.fields as { outcome?: string }).outcome, "The on arm's pass share rose faster: the Map helped", "an outcome is accepted once frozen");
    await library.editNote(experiment.id, { outcome: "Amended: the curves stayed within 5 points" }, writer);
    assert.equal(((await library.get(experiment.id))?.fields as { outcome?: string }).outcome, "Amended: the curves stayed within 5 points", "an outcome may be amended");
    assert.equal(((await library.get(experiment.id))?.fields as { frozen?: string }).frozen, stamp, "adding an outcome leaves the frozen time");
  });
});
