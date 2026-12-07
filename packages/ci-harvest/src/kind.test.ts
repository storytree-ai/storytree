// Capability 2 · Escape pattern record
import assert from "node:assert/strict";
import { test } from "node:test";

import { pluginSchema, SchemaError, useStoryKinds, type Library } from "@storytree/library";
import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "@storytree/library/commands";
import { withLibrary } from "@storytree/library/testing/pg";
import { mounted, type DoorWords, type Verb, type VerbInputs } from "@storytree/library/verbs";

import { escapeKinds, escapesOf } from "./kind.js";

useStoryKinds(escapeKinds);

const replayOf = (record: { fields: object } | null | undefined): unknown => (record?.fields as { replay?: unknown } | undefined)?.replay;

const WORDS: DoorWords = { door: "tool", say: (step) => step.tool ?? `storytree ${step.command}` };

const pattern = {
  title: "A path joined with / that breaks on Windows",
  description: "3.112 failed on Windows at a head and passed once the join was fixed",
  instance: { run: 19234567890, pr: 941, head: "8d402aeb1234", test: "3.112 · the pins read" },
  caughtAt: "ci" as const,
  reasoning: "It failed at 8d402aeb and passed only after the pull request changed packages/forest, the unit it is in",
};

test("2.1 · the library itself defines no escape kind: its schema carries none, and the kind is the one CI harvest hands, titled Escape pattern", () => {
  const core = pluginSchema([]);
  assert.equal(Object.hasOwn(core.versions, "escape"), false, "no escape version in the library's own schema");
  assert.equal(Object.hasOwn(core.schemas, "escape"), false, "no escape schema in the library's own schema");
  assert.deepEqual(escapeKinds.map(({ kind, version, note }) => [kind, version, note?.name]), [["escape", 1, "Escape pattern"]]);
  assert.equal(Object.hasOwn(escapeKinds[0]?.note ?? {}, "namedBy"), false, "escape's note declares no namedBy: a drill's pattern is the drill kind's own reference");
});

test("2.1 · an escape pattern is saved with its instance, where it was caught and its reasoning, judged later with its reason; a judgement without its reason, a yes without its construct and places, or an escape naming no increment is refused", async () => {
  await withLibrary(async (library) => {
    const full = { ...pattern, instance: { ...pattern.instance, contract: "contract_aaaaaaaaaaaa", story: "story_bbbbbbbbbbbb", capability: "capability_cccccccccccc" } };
    const saved = await library.writeKnowledge("escape" as never, full as never) as { id: string; type: string };
    assert.equal(saved.type, "escape");
    assert.deepEqual((await library.get(saved.id))?.fields, full, "an unjudged pattern reads back as given");

    const judged = { construct: "a path built with a literal / and read on Windows", elsewhere: "packages/map/src/read.ts, packages/cli/src/front-door.ts", generalises: "yes" as const, generalisesWhy: "nameable, two other places, a lint shape can see it" };
    assert.deepEqual((await library.editNote(saved.id, judged as never))?.fields, { ...full, ...judged }, "the agent's judgement is added to it");

    const before = await library.history();
    for (const [field, wrong, why] of [
      ["generalisesWhy", { generalises: "no" }, "a judgement carries its reason"],
      ["generalises", { generalises: "yes", generalisesWhy: "it recurs" }, "a yes names its construct and the other places"],
      ["instance", { caughtAt: "escaped" }, "an escaped pattern names the increment carrying its escape"],
      ["instance", { instance: { test: "3.112 · the pins read" } }, "one CI caught names its run or pull request"],
      ["caughtAt", { caughtAt: "review" }, "it was caught by CI or escaped"],
      ["reasoning", { reasoning: "" }, "it says why it is real"],
    ] as const) {
      await assert.rejects(
        library.writeKnowledge("escape" as never, { ...full, ...wrong } as never),
        (error: unknown) => error instanceof SchemaError && error.fields.includes(field),
        why,
      );
    }
    assert.deepEqual(await library.history(), before, "nothing was written");

    const escaped = await library.writeKnowledge("escape" as never, { ...full, instance: { pr: 900, escape: "increment_dddddddddddd", story: "story_bbbbbbbbbbbb" }, caughtAt: "escaped" } as never) as { fields: { caughtAt?: string } };
    assert.equal(escaped.fields.caughtAt, "escaped", "one that reached main is saved naming its escape");
  });
});

test("2.1 · an escape pattern is written through write_note and through library new with its instance given as JSON, found by search_notes narrowed to escape, opened by its name Escape pattern, and listed by escapesOf, a retired one and any other kind left out", async () => {
  await withLibrary(async (library: Library) => {
    const tools = NOTE_TOOLS.map((one) => mounted(one.tool) ? one.tool.name : undefined);
    const toolOf = (name: string): Verb<VerbInputs, NoteToolContext> => NOTE_TOOLS[tools.indexOf(name)]!;
    const create = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
    const context: NoteToolContext = {
      library, project: library.name, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
      claims: async () => [],
      notesRead: async () => [],
      recordReads: async () => {},
      presenterOf: async () => undefined,
    };
    const noPlace = { limit: undefined, title: undefined, text: undefined, term: undefined, meaning: undefined, front_cover_of: undefined };

    assert.deepEqual(await escapesOf(library), [], "no escape pattern yet");
    const written = await toolOf("write_note").act({ kind: "escape", fields: pattern, links: [], ...noPlace }, context, WORDS);
    const writtenId = (written.data as { id: string }).id;
    assert.deepEqual(await library.get(writtenId).then((record) => [record?.type, record?.fields]), ["escape", pattern], "an escape pattern is written through the door as given");

    const made = await create.act({ "<kind>": "escape", "<fields>": { ...pattern, title: "A retry counted as a pass", instance: JSON.stringify({ run: 8, test: "2.2 · retries" }) } }, { ...context, testedNumbers: async () => ({ tested: [], untested: [] }) } as LibraryVerbContext, WORDS);
    assert.match(made.text, /^Wrote escape escape_[0-9a-f]{12}\./, "and through library new");
    const madeId = /escape_[0-9a-f]{12}/.exec(made.text)![0];
    assert.deepEqual(((await library.get(madeId))?.fields as { instance?: unknown } | undefined)?.instance, { run: 8, test: "2.2 · retries" }, "its instance read as the object it was given as");

    await library.writeKnowledge("principle", { title: "A retry counted as a pass is a lie", description: "One line", statement: "S", why: "W", howToApply: "H" } as never);
    const found = await toolOf("search_notes").act({ query: "retry counted as a pass", limit: undefined, history: false, kinds: ["escape"], projects: undefined }, context, WORDS);
    assert.match(found.text, /A retry counted as a pass\b/, "a search narrows to escape patterns");
    assert.doesNotMatch(found.text, /is a lie/, "and finds no other kind there");

    const opened = await toolOf("open").act({ id: writtenId }, context, WORDS);
    assert.match(opened.text, /^Escape pattern "A path joined with \/ that breaks on Windows"/, "open names it by its name");

    const retired = await library.writeKnowledge("escape" as never, { ...pattern, title: "A retired pattern" } as never) as { id: string };
    await library.retire(retired.id, "judged a duplicate");
    assert.deepEqual((await escapesOf(library)).map(({ id }) => id).sort(), [writtenId, madeId].sort(), "every live escape pattern, of no other kind");
  });
});

test("2.2 · an escape pattern judged yes takes the blue team's rung with its reason and, but for none, its defences; a rung without its reason, a reason without its rung, a defended rung naming no defence, an unknown rung, or a rung on a pattern not judged yes is refused", async () => {
  await withLibrary(async (library) => {
    const judged = { ...pattern, construct: "a path built with a literal / and read on Windows", elsewhere: "packages/map/src/read.ts", generalises: "yes" as const, generalisesWhy: "nameable, recurs, a lint shape can see it" };
    const saved = await library.writeKnowledge("escape" as never, judged as never) as { id: string };

    const lint = { rung: "lint", rungWhy: "a literal / in a path join is a syntax shape, so the first rung holds it", defences: ["contract_eeeeeeeeeeee"] };
    assert.deepEqual((await library.editNote(saved.id, lint as never))?.fields, { ...judged, ...lint }, "a judged-yes pattern is edited to add its rung, its reason and its defences");
    for (const rung of ["property", "fault-injection", "learned-break", "reviewer-check"]) {
      assert.deepEqual((await library.editNote(saved.id, { rung } as never))?.fields, { ...judged, ...lint, rung }, `${rung} is a rung`);
    }

    const none = { rung: "none", rungWhy: "no lint shape, property, fault or reviewer check can see a path read only on Windows" };
    const undefended = await library.writeKnowledge("escape" as never, { ...judged, ...none } as never) as { id: string };
    assert.deepEqual((await library.get(undefended.id))?.fields, { ...judged, ...none }, "rung none is saved with its reason and no defences");

    const before = await library.history();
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
        library.writeKnowledge("escape" as never, wrong as never),
        (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, [field], why) === undefined,
        why,
      );
    }
    assert.deepEqual(await library.history(), before, "nothing was written");
  });
});

test("2.3 · an escaped pattern records a leaked UI bug's replay: the commit, the check, and the drive agent's and a separate reader's verdicts side by side; a replay on a pattern CI caught, a verdict outside the three, a failed or inconclusive verdict without its why, or a replay missing its commit, check or either verdict is refused", async () => {
  await withLibrary(async (library) => {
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

    const saved = await library.writeKnowledge("escape" as never, { ...escaped, replay } as never) as { id: string };
    assert.deepEqual((await library.get(saved.id))?.fields, { ...escaped, replay }, "a replay reads back as given, both verdicts side by side");

    const passed = { ...replay, driveAgent: { verdict: "passed" }, reader: { verdict: "passed" } };
    const kept = await library.writeKnowledge("escape" as never, { ...escaped, title: "A passing replay", replay: passed } as never) as { id: string };
    assert.deepEqual(replayOf(await library.get(kept.id)), passed, "a passed verdict needs no why");

    const full = { ...replay, commit: "8d402aeb12345678901234567890123456789012" };
    const long = await library.writeKnowledge("escape" as never, { ...escaped, title: "A full-length commit", replay: full } as never) as { id: string };
    assert.deepEqual(replayOf(await library.get(long.id)), full, "a commit of 40 hex characters is a commit");

    const plain = await library.writeKnowledge("escape" as never, { ...escaped, title: "No replay yet" } as never) as { id: string };
    assert.equal(replayOf(await library.get(plain.id)), undefined, "a replay is optional");

    const { commit: _commit, ...noCommit } = replay;
    const { check: _check, ...noCheck } = replay;
    const { driveAgent: _driveAgent, ...noDriveAgent } = replay;
    const { reader: _reader, ...noReader } = replay;
    const before = await library.history();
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
        library.writeKnowledge("escape" as never, wrong as never),
        (error: unknown) => error instanceof SchemaError && assert.deepEqual(error.fields, ["replay"], why) === undefined,
        why,
      );
    }
    assert.deepEqual(await library.history(), before, "nothing was written");
  });
});
