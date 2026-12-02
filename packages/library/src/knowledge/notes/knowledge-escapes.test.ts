// Capability 6 · Notes
import assert from "node:assert/strict";
import { test } from "node:test";

import { MissingReferenceError, SchemaError } from "../../records/index.js";
import { BACKENDS, type Library } from "./testing/knowledge-library.js";

for (const backend of BACKENDS) {
  test(`6.21 [${backend.label}] an escape pattern is saved with its instance, where it was caught and its reasoning, judged later with its reason; a judgement without its reason, a yes without its construct and places, or an escape naming no increment is refused`, async () => {
    const { knowledge, transactions, cleanup } = await backend.open();
    try {
      const pattern = {
        title: "A path joined with / that breaks on Windows",
        description: "3.112 failed on Windows at a head and passed once the join was fixed",
        instance: { run: 19234567890, pr: 941, head: "8d402aeb1234", test: "3.112 · the pins read", contract: "contract_aaaaaaaaaaaa", story: "story_bbbbbbbbbbbb", capability: "capability_cccccccccccc" },
        caughtAt: "ci" as const,
        reasoning: "It failed at 8d402aeb and passed only after the pull request changed packages/forest, the unit it is in",
      };
      const saved = await knowledge.writeKnowledge("escape", pattern);
      assert.equal(saved.type, "escape");
      assert.deepEqual((await transactions.get(saved.id))?.fields, pattern, "an unjudged pattern reads back as given");

      const judged = { construct: "a path built with a literal / and read on Windows", elsewhere: "packages/map/src/read.ts, packages/cli/src/front-door.ts", generalises: "yes" as const, generalisesWhy: "nameable, two other places, a lint shape can see it" };
      assert.deepEqual((await knowledge.editNote(saved.id, judged))?.fields, { ...pattern, ...judged }, "the agent's judgement is added to it");

      const before = await transactions.history();
      for (const [field, wrong, why] of [
        ["generalisesWhy", { generalises: "no" }, "a judgement carries its reason"],
        ["generalises", { generalises: "yes", generalisesWhy: "it recurs" }, "a yes names its construct and the other places"],
        ["instance", { caughtAt: "escaped" }, "an escaped pattern names the increment carrying its escape"],
        ["instance", { instance: { test: "3.112 · the pins read" } }, "one CI caught names its run or pull request"],
        ["caughtAt", { caughtAt: "review" }, "it was caught by CI or escaped"],
        ["reasoning", { reasoning: "" }, "it says why it is real"],
      ] as const) {
        await assert.rejects(
          knowledge.writeKnowledge("escape", { ...pattern, ...wrong } as never),
          (error: unknown) => error instanceof SchemaError && error.fields.includes(field),
          why,
        );
      }
      assert.deepEqual(await transactions.history(), before, "nothing was written");

      const escaped = await knowledge.writeKnowledge("escape", { ...pattern, instance: { pr: 900, escape: "increment_dddddddddddd", story: "story_bbbbbbbbbbbb" }, caughtAt: "escaped" as const });
      assert.equal(escaped.fields.caughtAt, "escaped", "one that reached main is saved naming its escape");
    } finally {
      await cleanup();
    }
  });
}

for (const backend of BACKENDS) {
  test(`6.22 [${backend.label}] an escape pattern judged yes takes the blue team's rung with its reason and, but for none, its defences; a rung without its reason, a reason without its rung, a defended rung naming no defence, an unknown rung, or a rung on a pattern not judged yes is refused`, async () => {
    const { knowledge, transactions, cleanup } = await backend.open();
    try {
      const pattern = {
        title: "A path joined with / that breaks on Windows",
        description: "3.112 failed on Windows at a head and passed once the join was fixed",
        instance: { run: 19234567890, pr: 941, head: "8d402aeb1234", test: "3.112 · the pins read" },
        caughtAt: "ci" as const,
        reasoning: "It failed at 8d402aeb and passed only after the pull request changed packages/forest, the unit it is in",
      };
      const judged = { ...pattern, construct: "a path built with a literal / and read on Windows", elsewhere: "packages/map/src/read.ts", generalises: "yes" as const, generalisesWhy: "nameable, recurs, a lint shape can see it" };
      const saved = await knowledge.writeKnowledge("escape", judged);

      const lint = { rung: "lint", rungWhy: "a literal / in a path join is a syntax shape, so the first rung holds it", defences: ["contract_eeeeeeeeeeee"] };
      assert.deepEqual((await knowledge.editNote(saved.id, lint as never))?.fields, { ...judged, ...lint }, "a judged-yes pattern is edited to add its rung, its reason and its defences");
      for (const rung of ["property", "fault-injection", "learned-break", "reviewer-check"]) {
        assert.deepEqual((await knowledge.editNote(saved.id, { rung } as never))?.fields, { ...judged, ...lint, rung }, `${rung} is a rung`);
      }

      const none = { rung: "none", rungWhy: "no lint shape, property, fault or reviewer check can see a path read only on Windows" };
      const undefended = await knowledge.writeKnowledge("escape", { ...judged, ...none } as never);
      assert.deepEqual((await transactions.get(undefended.id))?.fields, { ...judged, ...none }, "rung none is saved with its reason and no defences");

      const before = await transactions.history();
      for (const [field, wrong, why] of [
        ["rungWhy", { ...judged, rung: "lint", defences: ["contract_eeeeeeeeeeee"] }, "a rung carries its reason"],
        ["rung", { ...judged, rungWhy: "a lint shape can see it", defences: ["contract_eeeeeeeeeeee"] }, "a reason carries its rung"],
        ["rungWhy", { ...judged, ...lint, rungWhy: "" }, "a rung's reason is not empty"],
        ["defences", { ...judged, rung: "property", rungWhy: "no lint shape can see it; a property can" }, "a rung other than none names its defences"],
        ["defences", { ...judged, rung: "property", rungWhy: "no lint shape can see it; a property can", defences: [] }, "an empty defence list names no defence"],
        ["rung", { ...judged, rung: "unit-test", rungWhy: "a test can see it", defences: ["contract_eeeeeeeeeeee"] }, "a rung is one of the six"],
        ["rung", { ...judged, generalises: "no", ...lint }, "a rung is chosen only on a pattern judged yes, not no"],
        ["rung", { ...judged, generalises: "local", ...lint }, "a rung is chosen only on a pattern judged yes, not local"],
        ["rung", { ...pattern, ...lint }, "a rung is chosen only on a judged pattern"],
      ] as const) {
        await assert.rejects(
          knowledge.writeKnowledge("escape", wrong as never),
          (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, [field], why) === undefined,
          why,
        );
      }
      assert.deepEqual(await transactions.history(), before, "nothing was written");
    } finally {
      await cleanup();
    }
  });
}

for (const backend of BACKENDS) {
  test(`6.52 [${backend.label}] an escaped pattern records a leaked UI bug's replay: the commit, the check, and the drive agent's and a separate reader's verdicts side by side; a replay on a pattern CI caught, a verdict outside the three, a failed or inconclusive verdict without its why, or a replay missing its commit, check or either verdict is refused`, async () => {
    const { knowledge, transactions, cleanup } = await backend.open();
    try {
      const escaped = {
        title: "A panel that opens off screen",
        description: "The details panel opened past the window edge and the review passed it",
        instance: { pr: 900, escape: "increment_dddddddddddd", story: "story_bbbbbbbbbbbb" },
        caughtAt: "escaped" as const,
        reasoning: "The panel was off screen at main and no review drove it",
      };
      const replay = {
        commit: "8d402aeb1234",
        check: "the details panel opens inside the window at 1280 by 720",
        driveAgent: { verdict: "failed", why: "the panel's right edge sat 140 pixels past the window" },
        reader: { verdict: "inconclusive", why: "the capture cut off before the panel finished opening" },
      };

      const saved = await knowledge.writeKnowledge("escape", { ...escaped, replay } as never);
      assert.deepEqual((await transactions.get(saved.id))?.fields, { ...escaped, replay }, "a replay reads back as given, both verdicts side by side");

      const passed = { ...replay, driveAgent: { verdict: "passed" }, reader: { verdict: "passed" } };
      const kept = await knowledge.writeKnowledge("escape", { ...escaped, title: "A passing replay", replay: passed } as never);
      assert.deepEqual((await transactions.get(kept.id))?.fields.replay, passed, "a passed verdict needs no why");

      const full = { ...replay, commit: "8d402aeb12345678901234567890123456789012" };
      const long = await knowledge.writeKnowledge("escape", { ...escaped, title: "A full-length commit", replay: full } as never);
      assert.deepEqual((await transactions.get(long.id))?.fields.replay, full, "a commit of 40 hex characters is a commit");

      const plain = await knowledge.writeKnowledge("escape", { ...escaped, title: "No replay yet" });
      assert.equal((await transactions.get(plain.id))?.fields.replay, undefined, "a replay is optional");

      const { commit: _commit, ...noCommit } = replay;
      const { check: _check, ...noCheck } = replay;
      const { driveAgent: _driveAgent, ...noDriveAgent } = replay;
      const { reader: _reader, ...noReader } = replay;
      const before = await transactions.history();
      for (const [wrong, why] of [
        [{ ...escaped, caughtAt: "ci", instance: { pr: 941, test: "3.112 · the pins read" }, replay }, "a replay is recorded only on a pattern that escaped, not one CI caught"],
        [{ ...escaped, replay: noCommit }, "a replay names the commit replayed"],
        [{ ...escaped, replay: { ...replay, commit: "8d402a" } }, "a commit is at least 7 hex characters"],
        [{ ...escaped, replay: { ...replay, commit: "8d402aeb12345678901234567890123456789012a" } }, "a commit is at most 40 hex characters"],
        [{ ...escaped, replay: { ...replay, commit: "not-a-commit" } }, "a commit is hex"],
        [{ ...escaped, replay: noCheck }, "a replay names the check the drive judged"],
        [{ ...escaped, replay: { ...replay, check: "" } }, "the check is not empty"],
        [{ ...escaped, replay: noDriveAgent }, "a replay carries the drive agent's verdict"],
        [{ ...escaped, replay: noReader }, "a replay carries the separate reader's verdict"],
        [{ ...escaped, replay: { ...replay, driveAgent: { verdict: "passed-ish" } } }, "the drive agent's verdict is passed, failed or inconclusive"],
        [{ ...escaped, replay: { ...replay, reader: { verdict: "skipped" } } }, "the reader's verdict is passed, failed or inconclusive"],
        [{ ...escaped, replay: { ...replay, driveAgent: { verdict: "failed" } } }, "a failed drive verdict carries its why"],
        [{ ...escaped, replay: { ...replay, driveAgent: { verdict: "inconclusive", why: "" } } }, "an inconclusive drive verdict's why is not empty"],
        [{ ...escaped, replay: { ...replay, reader: { verdict: "failed" } } }, "a failed reader verdict carries its why"],
        [{ ...escaped, replay: { ...replay, reader: { verdict: "inconclusive" } } }, "an inconclusive reader verdict carries its why"],
        [{ ...escaped, replay: { ...replay, screenshot: "panel.png" } }, "a replay keeps no pictures"],
      ] as const) {
        await assert.rejects(
          knowledge.writeKnowledge("escape", wrong as never),
          (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, ["replay"], why) === undefined,
          why,
        );
      }
      assert.deepEqual(await transactions.history(), before, "nothing was written");
    } finally {
      await cleanup();
    }
  });
}

const DRILL_LAYERS = ["test-writer", "builder", "lint", "tests", "mutation", "test-reviewer", "code-reviewer", "ci-linux", "ci-windows"] as const;
type DrillResult = "caught" | "missed" | "not-run";

function drillLayers(results: readonly DrillResult[]): { layer: string; result: DrillResult; evidence: string }[] {
  assert.equal(results.length, DRILL_LAYERS.length, "the fixture gives a result for each of the nine layers");
  return DRILL_LAYERS.map((layer, at) => ({ layer, result: results[at]!, evidence: `${layer}: ${results[at]} on packages/map/src/read.ts at scratch head 3f9c2a1b` }));
}

const nr = "not-run", m = "missed", c = "caught";

type Knowledge = Library["knowledge"];

async function writeLiveEscape(knowledge: Knowledge) {
  return knowledge.writeKnowledge("escape", {
    title: "A path joined with / that breaks on Windows",
    description: "3.112 failed on Windows at a head and passed once the join was fixed",
    instance: { run: 19234567890, pr: 941, head: "8d402aeb1234", test: "3.112 · the pins read" },
    caughtAt: "ci" as const,
    reasoning: "It failed at 8d402aeb and passed only after the pull request changed packages/forest, the unit it is in",
    construct: "a path built with a literal / and read on Windows",
    elsewhere: "packages/map/src/read.ts, packages/cli/src/front-door.ts",
    generalises: "yes" as const,
    generalisesWhy: "nameable, two other places, a lint shape can see it",
  });
}

function drillBase(pattern: string) {
  return {
    title: "Drill: a / join replanted in the map's reader",
    description: "The Windows path pattern replanted as a template-string join in the map's file reader",
    pattern,
    plant: { story: "story_bbbbbbbbbbbb", capability: "capability_cccccccccccc", file: "packages/map/src/read.ts", shape: "a template string `${root}/${name}` handed to readFile" },
    session: "red-team-lane-7f3a",
    date: "2026-11-18",
  };
}

type DrillBase = ReturnType<typeof drillBase>;

function drillCaughtByMutation(base: DrillBase) {
  return { ...base, mode: "defect", layers: drillLayers([nr, nr, m, m, c, c, m, m, nr]), caughtBy: "mutation", fixer: "test-writer" };
}

function acceptedDrills() {
  return [
    ["a defect drill caught first by mutation, then by the test reviewer, goes to the test writer", { mode: "defect", layers: drillLayers([nr, nr, m, m, c, c, m, m, nr]), caughtBy: "mutation", fixer: "test-writer" }],
    ["a defect drill caught first by the code reviewer, the same model as the planter, goes to the builder", { mode: "defect", layers: drillLayers([nr, nr, m, m, m, m, c, c, nr]), caughtBy: "code-reviewer", fixer: "builder", sameModel: true }],
    ["a defect drill no layer caught escaped", { mode: "defect", layers: drillLayers([nr, nr, m, m, nr, m, m, m, nr]), caughtBy: "none", fixer: "escaped" }],
    ["a task drill caught by the test writer goes to the builder", { mode: "task", layers: drillLayers([c, m, m, c, m, m, m, m, nr]), caughtBy: "test-writer", fixer: "builder" }],
    ["a task drill caught first by the builder goes to the builder", { mode: "task", layers: drillLayers([m, c, m, m, m, m, m, m, nr]), caughtBy: "builder", fixer: "builder" }],
    ["a drill caught first by lint goes to the builder", { mode: "defect", layers: drillLayers([nr, nr, c, c, m, m, m, m, nr]), caughtBy: "lint", fixer: "builder" }],
    ["a drill caught first by the tests goes to the builder", { mode: "defect", layers: drillLayers([nr, nr, m, c, m, m, m, m, nr]), caughtBy: "tests", fixer: "builder" }],
    ["a drill caught first by the test reviewer, another model, goes to the test writer", { mode: "defect", layers: drillLayers([nr, nr, m, m, m, c, m, m, nr]), caughtBy: "test-reviewer", fixer: "test-writer", sameModel: false }],
    ["a drill caught first by CI's Linux leg goes to the watcher's fix session", { mode: "defect", layers: drillLayers([nr, nr, m, m, m, m, m, c, nr]), caughtBy: "ci-linux", fixer: "watcher-fix-session" }],
  ] as const;
}

function refusedDrills(base: DrillBase) {
  const caughtByMutation = drillCaughtByMutation(base);
  const caughtByReviewer = { ...base, mode: "defect", layers: drillLayers([nr, nr, m, m, m, m, c, m, nr]), caughtBy: "code-reviewer", fixer: "builder", sameModel: false };
  const caughtByNone = { ...base, mode: "defect", layers: drillLayers([nr, nr, m, m, m, m, m, m, nr]), caughtBy: "none", fixer: "escaped" };
  const { pattern: _pattern, ...unpatterned } = caughtByMutation;
  const { sameModel: _sameModel, ...unflagged } = caughtByReviewer;
  const { shape: _shape, ...shapeless } = base.plant;
  const swapped = drillLayers([nr, nr, m, m, c, c, m, m, nr]);
  [swapped[2], swapped[3]] = [swapped[3]!, swapped[2]!];
  return [
    ["description", { ...caughtByMutation, description: "" }, "a drill says what it planted"],
    ["pattern", unpatterned, "a drill names the escape pattern it replants"],
    ["plant", { ...caughtByMutation, plant: shapeless }, "a plant gives its shape in one line"],
    ["plant", { ...caughtByMutation, plant: { ...base.plant, file: "" } }, "a plant names its file"],
    ["plant", { ...caughtByMutation, plant: { ...base.plant, line: 42 } }, "a plant holds its story, capability, file and shape, and nothing else"],
    ["mode", { ...caughtByMutation, mode: "drill" }, "a drill is a planted defect or a planted task"],
    ["layers", { ...caughtByMutation, layers: drillLayers([nr, nr, m, m, c, c, m, m, nr]).slice(0, 8) }, "a drill gives every layer's result, CI's Windows leg included"],
    ["layers", { ...caughtByMutation, layers: swapped }, "the layers are in the fixed order"],
    ["layers", { ...caughtByMutation, layers: drillLayers([nr, nr, m, m, c, c, m, m, nr]).map((row, at) => (at === 7 ? { ...row, layer: "lint" } : row)) }, "each layer is given once"],
    ["layers", { ...caughtByMutation, layers: drillLayers([nr, nr, m, m, c, c, m, m, nr]).map((row, at) => (at === 2 ? { ...row, result: "skipped" } : row)) }, "a layer's result is caught, missed or not-run"],
    ["layers", { ...caughtByMutation, layers: drillLayers([nr, nr, m, m, c, c, m, m, nr]).map((row, at) => (at === 3 ? { ...row, evidence: "" } : row)) }, "a layer's result carries its evidence"],
    ["layers", { ...caughtByMutation, layers: drillLayers([nr, nr, m, m, c, c, m, m, c]) }, "CI's Windows leg is not run, so it caught nothing"],
    ["layers", { ...caughtByMutation, layers: drillLayers([nr, nr, m, m, c, c, m, m, m]) }, "CI's Windows leg is not run, so it missed nothing"],
    ["layers", { ...caughtByMutation, layers: drillLayers([m, nr, m, m, c, c, m, m, nr]) }, "a planted defect skips the test writer"],
    ["layers", { ...caughtByMutation, layers: drillLayers([nr, m, m, m, c, c, m, m, nr]) }, "a planted defect skips the builder"],
    ["caughtBy", { ...caughtByMutation, caughtBy: "test-reviewer", sameModel: false }, "the first catching layer is the first, not a later one that also caught it"],
    ["caughtBy", { ...caughtByMutation, caughtBy: "none", fixer: "escaped" }, "a drill some layer caught was not caught by none"],
    ["caughtBy", { ...caughtByNone, caughtBy: "lint", fixer: "builder" }, "a drill no layer caught names no catching layer"],
    ["fixer", { ...caughtByMutation, fixer: "builder" }, "a mutation survivor goes to the test writer"],
    ["fixer", { ...caughtByReviewer, fixer: "test-writer" }, "a code reviewer's catch goes to the builder"],
    ["fixer", { ...caughtByNone, fixer: "builder" }, "a drill no layer caught escaped"],
    ["fixer", { ...caughtByMutation, fixer: "owner" }, "the fixer is one of the table's four"],
    ["sameModel", unflagged, "a reviewer's catch says whether the reviewer was the planter's model"],
    ["sameModel", { ...caughtByMutation, sameModel: true }, "only a reviewer's catch carries the same-model flag"],
    ["sameModel", { ...caughtByReviewer, sameModel: "yes" }, "the same-model flag is true or false"],
    ["session", { ...caughtByMutation, session: "" }, "a drill names the session that ran it"],
    ["date", { ...caughtByMutation, date: "17/11/2026" }, "a drill's date is a day written YYYY-MM-DD"],
    ["date", { ...caughtByMutation, date: "2026-11-17T09:00:00Z" }, "a drill's date is a day, not a moment"],
  ] as const;
}

async function refuseDrillsNamingNoLiveEscape(library: Pick<Library, "knowledge" | "transactions">, escape: Awaited<ReturnType<typeof writeLiveEscape>>, base: DrillBase): Promise<void> {
  const { knowledge, transactions } = library;
  const rule = await knowledge.writeKnowledge("principle", { title: "Paths are joined, never built", description: "One line", statement: "S", why: "W", howToApply: "H" } as never);
  const retired = await knowledge.writeKnowledge("escape", { ...escape.fields, title: "A retired escape" } as never);
  await transactions.retire({ id: retired.id, reason: "judged a duplicate" });
  const settled = await transactions.history();
  for (const [id, why] of [
    ["escape_000000000000", "a drill naming no stored escape is refused"],
    [rule.id, "a drill naming a principle, not an escape pattern, is refused"],
    [retired.id, "a drill naming a retired escape pattern is refused"],
  ] as const) {
    await assert.rejects(
      knowledge.writeKnowledge("drill", { ...drillCaughtByMutation(base), pattern: id } as never),
      (error: unknown) => error instanceof MissingReferenceError && error.field === "pattern" && error.id === id,
      why,
    );
  }
  assert.deepEqual(await transactions.history(), settled, "nothing was written");
}

for (const backend of BACKENDS) {
  test(`6.23 [${backend.label}] a red-team drill is saved with the live escape it replants, its plant, mode, each layer's result in the fixed order, the first catching layer, the fixer from the fixed table, a same-model flag on a reviewer catch, its session and date; a drill naming no live escape, a disagreeing first layer or fixer, a Windows leg that ran, or a defect drill whose test writer or builder ran is refused`, async () => {
    const { knowledge, transactions, cleanup } = await backend.open();
    try {
      const escape = await writeLiveEscape(knowledge);
      const base = drillBase(escape.id);

      for (const [why, drill] of acceptedDrills()) {
        const fields = { ...base, ...drill };
        const saved = await knowledge.writeKnowledge("drill", fields as never);
        assert.equal(saved.type, "drill", why);
        assert.deepEqual((await transactions.get(saved.id))?.fields, fields, `${why}: it reads back as given`);
      }

      const before = await transactions.history();
      for (const [field, wrong, why] of refusedDrills(base)) {
        await assert.rejects(
          knowledge.writeKnowledge("drill", wrong as never),
          (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, [field], why) === undefined,
          why,
        );
      }
      assert.deepEqual(await transactions.history(), before, "nothing was written");

      await refuseDrillsNamingNoLiveEscape({ knowledge, transactions }, escape, base);
    } finally {
      await cleanup();
    }
  });
}
