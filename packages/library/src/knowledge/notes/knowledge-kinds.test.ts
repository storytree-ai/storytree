import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { useStoryKinds } from "../../index.js";
import { MissingReferenceError, SchemaError } from "../../records/index.js";
import { slip, slipFields } from "../../testing/slip-kind.js";
import { type KnowledgeKind } from "../index.js";
import { BACKENDS } from "./testing/knowledge-library.js";
import { withLibrary } from "../../testing/with-library.js";

function fullKinds(noteId: string): Record<string, Record<string, unknown>> {
  const head = { title: "A title", description: "One line" };
  return {
    principle: { ...head, statement: "Prefer the smallest change", why: "Big ones hide bugs", howToApply: "Ask what can be left out" },
    pattern: { ...head, statement: "Twin every store", problem: "Tests need a database", approach: "Run one suite on both" },
    guardrail: { ...head, statement: "Never erase", rule: "Writes append history", enforcedBy: "The transactions layer", failureMode: "Lost records" },
    techstack: { ...head, statement: "Postgres", whatItIs: "The database", whyThis: "It is everywhere" },
    process: { ...head, statement: "Land a change", trigger: "A branch is green", steps: "1. Open a PR", surfaces: "`gh pr create`", failureModes: "Unreviewed merges" },
    agent: { ...head, oneLine: "Writes the red test", role: "Test writer", outcome: "A failing test", context: [noteId], tools: "The editor", workflow: "Read, write, run" },
  };
}

const REQUIRED: Record<string, readonly string[]> = {
  principle: ["title", "description", "statement", "why", "howToApply"],
  pattern: ["title", "description", "statement", "problem", "approach"],
  guardrail: ["title", "description", "statement", "rule", "enforcedBy", "failureMode"],
  techstack: ["title", "description", "statement", "whatItIs", "whyThis"],
  process: ["title", "description", "statement", "trigger", "steps", "surfaces", "failureModes"],
  agent: ["title", "description", "oneLine", "role", "outcome", "context", "tools", "workflow"],
};

for (const backend of BACKENDS) describe(backend.label, () => {
  test("33.2 each of the six kinds is saved with its required fields, and refused, naming the field, without one", () => withLibrary(backend, async ({ knowledge, transactions }) => {
    const reading = await knowledge.defineTerm({ term: "Delivery", meaning: "Read the story first" });
    const kinds = fullKinds(reading.id);
    assert.deepEqual(Object.keys(kinds).sort(), Object.keys(REQUIRED).sort());

    for (const [kind, fields] of Object.entries(kinds)) {
      const saved = await knowledge.writeKnowledge(kind as KnowledgeKind, fields as never);
      assert.equal(saved.type, kind);
      assert.deepEqual(saved.fields, fields, `${kind} is stored as given`);
      assert.deepEqual((await transactions.get(saved.id))?.fields, fields, `${kind} reads back`);

      for (const field of REQUIRED[kind]!) {
        const { [field]: _left, ...without } = fields;
        const before = await transactions.history();
        await assert.rejects(
          knowledge.writeKnowledge(kind as KnowledgeKind, without as never),
          (error: unknown) => error instanceof SchemaError && error.fields.includes(field) && error.message.includes(`"${field}"`),
          `${kind} without ${field} is refused, naming it`,
        );
        assert.deepEqual(await transactions.history(), before, `${kind} without ${field}: nothing written`);
      }
    }
  }));

  test("33.5 an agent role's allowed-tools list is saved and edited as given, removed when unset, and refused when empty or not a list of non-empty names", () => withLibrary(backend, async ({ knowledge, transactions }) => {
    const reading = await knowledge.defineTerm({ term: "Delivery", meaning: "Read the story first" });
    const agent = fullKinds(reading.id).agent!;
    const tools = ["Read", "Grep", "mcp__storytree__search_notes"];

    const saved = await knowledge.writeKnowledge("agent", { ...agent, allowedTools: tools } as never);
    assert.deepEqual(saved.fields.allowedTools, tools, "saved as given");
    assert.deepEqual((await transactions.get(saved.id))?.fields.allowedTools, tools, "reads back as given");

    const edited = await knowledge.editNote(saved.id, { allowedTools: ["Glob", "Bash"] } as never, { read: { allowedTools: tools } });
    assert.deepEqual((edited?.fields as Record<string, unknown> | undefined)?.allowedTools, ["Glob", "Bash"], "edited as given");

    const removed = await knowledge.editNote(saved.id, { allowedTools: undefined } as never, { read: { allowedTools: ["Glob", "Bash"] } });
    assert.equal("allowedTools" in (removed?.fields ?? {}), false, "removed when unset");
    assert.equal("allowedTools" in ((await transactions.get(saved.id))?.fields ?? {}), false, "stays removed on reading back");

    const before = await transactions.history();
    for (const [wrong, why] of [
      [[], "an empty list"],
      ["Read", "a name that is not in a list"],
      [["Read", ""], "an empty name"],
      [[1], "a name that is not text"],
    ] as const) {
      await assert.rejects(
        knowledge.writeKnowledge("agent", { ...agent, allowedTools: wrong } as never),
        (error: unknown) => error instanceof SchemaError && error.fields.includes("allowedTools"),
        `a new role with ${why} is refused, naming the field`,
      );
      await assert.rejects(
        knowledge.editNote(saved.id, { allowedTools: wrong } as never),
        (error: unknown) => error instanceof SchemaError && error.fields.includes("allowedTools"),
        `an edit to ${why} is refused, naming the field`,
      );
    }
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("33.6 an agent role's skills list and omit-CLAUDE.md flag are saved and edited as given, removed when unset, and refused when the list is empty or not a list of non-empty names or the flag is not true or false", () => withLibrary(backend, async ({ knowledge, transactions }) => {
    const reading = await knowledge.defineTerm({ term: "Delivery", meaning: "Read the story first" });
    const agent = fullKinds(reading.id).agent!;
    const skills = ["drive-and-capture-the-map", "plan-work"];

    const saved = await knowledge.writeKnowledge("agent", { ...agent, skills, omitClaudeMd: true } as never);
    assert.deepEqual(saved.fields.skills, skills, "skills saved as given");
    assert.equal(saved.fields.omitClaudeMd, true, "the flag is saved as given");
    const read = (await transactions.get(saved.id))?.fields;
    assert.deepEqual(read?.skills, skills, "skills read back as given");
    assert.equal(read?.omitClaudeMd, true, "the flag reads back as given");

    const edited = (await knowledge.editNote(saved.id, { skills: ["escalate"], omitClaudeMd: false } as never, { read: { skills } }))?.fields as Record<string, unknown> | undefined;
    assert.deepEqual(edited?.skills, ["escalate"], "skills edited as given");
    assert.equal(edited?.omitClaudeMd, false, "a flag edited to false stays false");

    const removed = await knowledge.editNote(saved.id, { skills: undefined, omitClaudeMd: undefined } as never, { read: { skills: ["escalate"] } });
    const stored = (await transactions.get(saved.id))?.fields ?? {};
    assert.equal("skills" in (removed?.fields ?? {}), false, "skills removed when unset");
    assert.equal("omitClaudeMd" in (removed?.fields ?? {}), false, "the flag removed when unset");
    assert.equal("skills" in stored, false, "skills stay removed on reading back");
    assert.equal("omitClaudeMd" in stored, false, "the flag stays removed on reading back");

    const before = await transactions.history();
    for (const [field, wrong, why] of [
      ["skills", [], "an empty list"],
      ["skills", "plan-work", "a name that is not in a list"],
      ["skills", ["plan-work", ""], "an empty name"],
      ["skills", [1], "a name that is not text"],
      ["omitClaudeMd", "true", "text instead of true or false"],
      ["omitClaudeMd", 1, "a number instead of true or false"],
      ["omitClaudeMd", null, "null instead of true or false"],
    ] as const) {
      await assert.rejects(
        knowledge.writeKnowledge("agent", { ...agent, [field]: wrong } as never),
        (error: unknown) => error instanceof SchemaError && error.fields.includes(field),
        `a new role with ${field} as ${why} is refused, naming the field`,
      );
      await assert.rejects(
        knowledge.editNote(saved.id, { [field]: wrong } as never),
        (error: unknown) => error instanceof SchemaError && error.fields.includes(field),
        `an edit of ${field} to ${why} is refused, naming the field`,
      );
    }
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("6.12 a quality control check is saved with its question, the principles or guardrails it enforces and what graduated, each part with the day its trial started or it was struck and the arc a leak parks on, and refused without its question or enforcing none or anything else", () => withLibrary(backend, async ({ knowledge, transactions }) => {
    const { principle, guardrail } = fullKinds("unused");
    const rule = await knowledge.writeKnowledge("principle", principle as never);
    const guard = await knowledge.writeKnowledge("guardrail", guardrail as never);
    const term = await knowledge.defineTerm({ term: "Tautology", meaning: "True by construction" });
    const check = {
      title: "Tautological expected value",
      description: "An expected value computed the way the code computes it",
      question: "Is any expected value computed the way the code computes it?",
      howToAnswer: "Yes when an assertion's expected side repeats the code's formula",
      enforces: [rule.id, guard.id],
      graduated: [
        { part: "A constant asserted equal to itself", enforcedBy: "a Guardrails check" },
        { part: "A variable asserted equal to itself", enforcedBy: "a Guardrails check", trial: "2026-11-01", struck: "2026-11-20", arc: "arc_graduation" },
      ],
    };

    const saved = await knowledge.writeKnowledge("check", check);
    assert.equal(saved.type, "check");
    assert.deepEqual((await transactions.get(saved.id))?.fields, check, "a check reads back as given");
    assert.deepEqual((await knowledge.search("formula")).map(({ id }) => id), [saved.id], "a check is found by a word of how to answer it");

    const before = await transactions.history();
    for (const field of ["title", "description", "question", "enforces"] as const) {
      const { [field]: _left, ...without } = check;
      await assert.rejects(
        knowledge.writeKnowledge("check", without as never),
        (error: unknown) => error instanceof SchemaError && error.fields.includes(field),
        `a check without ${field} is refused, naming it`,
      );
    }
    await assert.rejects(
      knowledge.writeKnowledge("check", { ...check, enforces: [] }),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("enforces"),
      "a check enforcing nothing is refused",
    );
    await assert.rejects(
      knowledge.writeKnowledge("check", { ...check, graduated: [{ part: "All of it" }] } as never),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("graduated"),
      "a graduated part says where it is now enforced",
    );
    await assert.rejects(
      knowledge.writeKnowledge("check", { ...check, graduated: [{ part: "All of it", enforcedBy: "a Guardrails check", trial: "last week" }] }),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("graduated"),
      "a graduated part's trial starts on a day",
    );
    await assert.rejects(
      knowledge.writeKnowledge("check", { ...check, enforces: [term.id] }),
      (error: unknown) => error instanceof MissingReferenceError && error.message.includes(term.id),
      "a check enforcing a definition, not a principle or guardrail, is refused",
    );
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("6.15 a research note is saved with its title, description, the day the research was done and its findings, and refused without its findings or day, or with a day that is not one", () => withLibrary(backend, async ({ knowledge, transactions }) => {
    const research = {
      title: "Product-analytics services",
      description: "Hosted analytics services compared",
      researched: "2026-10-02",
      findings: "PostHog self-hosts; Plausible counts pages without cookies",
    };

    const saved = await knowledge.writeKnowledge("research", research);
    assert.equal(saved.type, "research");
    assert.deepEqual((await transactions.get(saved.id))?.fields, research, "a research note reads back as given");
    assert.deepEqual((await knowledge.search("cookies")).map(({ id }) => id), [saved.id], "a research note is found by a word of its findings");

    const before = await transactions.history();
    for (const field of ["title", "description", "researched", "findings"] as const) {
      const { [field]: _left, ...without } = research;
      await assert.rejects(
        knowledge.writeKnowledge("research", without as never),
        (error: unknown) => error instanceof SchemaError && error.fields.includes(field),
        `a research note without ${field} is refused, naming it`,
      );
    }
    await assert.rejects(
      knowledge.writeKnowledge("research", { ...research, researched: "2 October" }),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("researched"),
      "the day the research was done is a real day",
    );
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("6.16 an artifact refiled as another kind keeps its id, creation date and links, reads as the new kind, and its history keeps what it was; fields that do not fit the new kind, a kind marked captured, or an id that is no live artifact are refused with nothing written", () => withLibrary(backend, async ({ knowledge, transactions }) => {
    const cited = await knowledge.defineTerm({ term: "Standing delegation", meaning: "A lane acts without asking" });
    const term = await knowledge.defineTerm({ term: "OpenSpec: dated research (2026-10-10)", meaning: "OpenSpec keeps specs beside code", links: [cited.id] });
    const research = { title: "OpenSpec", description: "OpenSpec looked at", researched: "2026-10-10", findings: "OpenSpec keeps specs beside code", links: [cited.id] };

    const before = await transactions.history();
    await assert.rejects(
      knowledge.refile(term.id, "research", { ...research, researched: "someday" }, { read: { links: [cited.id] } }),
      (error: unknown) => error instanceof SchemaError && error.fields.includes("researched"),
      "fields that do not fit the new kind are refused",
    );
    const undo = useStoryKinds([slip]);
    try {
      await assert.rejects(knowledge.refile(term.id, "slip" as never, { ...slipFields("Seed refused"), state: "open" } as never), (error: unknown) => error instanceof RangeError && /^refile writes [^"]+, not "slip"$/.test(error.message) && !/\bslip\b[^"]*, not "slip"$/.test(error.message), "nothing is refiled as a kind marked captured, which has its own capture rules");
    } finally {
      undo();
    }
    await assert.rejects(knowledge.refile(term.id, "research", { ...research, links: ["definition_000000000000"] }), MissingReferenceError, "its links name live artifacts");
    assert.equal(await knowledge.refile("definition_000000000000", "research", research), null, "an id that is no live artifact refiles nothing");
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    const refiled = await knowledge.refile(term.id, "research", research, { read: { links: [cited.id] } });
    assert.equal(refiled?.id, term.id);
    assert.equal(refiled?.type, "research");
    assert.equal(refiled?.createdAt, term.createdAt, "it keeps its creation date");
    const stored = await transactions.get(term.id);
    assert.deepEqual([stored?.type, stored?.fields], ["research", research], "it reads as the new kind, with only the new kind's fields");
    assert.deepEqual((await knowledge.definitions()).map(({ id }) => id), [cited.id], "it is no longer a definition");
    assert.deepEqual((await knowledge.relatedNotes(cited.id)).map(({ id }) => id), [term.id], "it still links where it did");
    const written = (await transactions.history({ id: term.id })).map(({ record }) => record.type);
    assert.deepEqual(written, ["definition", "research"], "its history keeps what it was");
  }));
});

for (const backend of BACKENDS) {
  test(`6.17 [${backend.label}] an experiment record is saved with its arms, hypotheses, measures, criteria, budget and stop rules; once frozen, only an outcome may be added`, async () => {
    const { knowledge, transactions, cleanup } = await backend.open();
    try {
      const experiment = {
        title: "Twin build of nextjs-vite-rewrite",
        description: "Does the Map help agents on a long multi-agent build?",
        arms: [
          { name: "map-reads-on", description: "The factory as it runs" },
          { name: "map-reads-off", description: "The factory with Map reads denied", denies: { tools: ["focus"], commands: ["storytree map"] } },
        ],
        hypotheses: ["Lanes with Map reads spend fewer tokens before their first edit"],
        measures: ["Share of the 370 tests passing after each merge", "Tokens per landed increment"],
        criteria: { helps: "The on arm's pass share rises faster", noHelp: "The curves stay within 5 points", inconclusive: "Either arm stops before 20 merges" },
        budget: "The owner's subscription; tokens are measured, not capped",
        stopRules: ["Stop an arm when its pass share has not risen for 10 merges", "Stop at 14 days of wall clock"],
      };

      const saved = await knowledge.writeKnowledge("experiment", experiment);
      assert.equal(saved.type, "experiment");
      assert.deepEqual((await transactions.get(saved.id))?.fields, experiment, "an experiment reads back as given");
      assert.deepEqual((await knowledge.search("wall clock")).map(({ id }) => id), [saved.id], "an experiment is found by a word of its stop rules");

      const before = await transactions.history();
      for (const field of ["title", "description", "arms", "hypotheses", "measures", "criteria", "budget", "stopRules"] as const) {
        const { [field]: _left, ...without } = experiment;
        await assert.rejects(
          knowledge.writeKnowledge("experiment", without as never),
          (error: unknown) => error instanceof SchemaError && error.fields.includes(field),
          `an experiment without ${field} is refused, naming it`,
        );
      }
      for (const [field, wrong, why] of [
        ["arms", { arms: [experiment.arms[0]] }, "an experiment compares at least two arms"],
        ["arms", { arms: [experiment.arms[0], experiment.arms[0]] }, "no two arms share a name"],
        ["hypotheses", { hypotheses: [] }, "an experiment states a hypothesis"],
        ["criteria", { criteria: { helps: "Rises faster", noHelp: "Flat" } }, "it says what counts as inconclusive"],
        ["outcome", { outcome: "The Map helped" }, "an outcome waits for the freeze"],
        ["frozen", { frozen: "next week" }, "a freeze is a time"],
      ] as const) {
        await assert.rejects(
          knowledge.writeKnowledge("experiment", { ...experiment, ...wrong } as never),
          (error: unknown) => error instanceof SchemaError && error.fields.includes(field),
          why,
        );
      }
      assert.deepEqual(await transactions.history(), before, "nothing was written");

      assert.equal((await knowledge.editNote(saved.id, { budget: "Two weeks of the subscription" }))?.type, "experiment", "an unfrozen experiment is edited as any artifact");
      const frozen = "2026-10-17T03:00:00.000Z";
      await knowledge.editNote(saved.id, { frozen });

      const atFreeze = await transactions.history();
      for (const edit of [
        { hypotheses: ["Lanes with Map reads finish sooner"] },
        { criteria: { ...experiment.criteria, helps: "Anything better" } },
        { arms: [...experiment.arms].reverse() },
        { stopRules: ["Never stop"] },
        { title: "A different experiment" },
        { frozen: "2026-10-18T03:00:00.000Z" },
        { frozen: undefined },
      ]) {
        await assert.rejects(knowledge.editNote(saved.id, edit as never), /frozen/, `a frozen experiment refuses ${JSON.stringify(edit)}`);
      }
      await assert.rejects(
        knowledge.refile(saved.id, "research", { title: "A note", description: "One line", researched: "2026-10-17", findings: "None" }),
        /frozen/,
        "a frozen experiment is not refiled out of its freeze",
      );
      assert.deepEqual(await transactions.history(), atFreeze, "nothing was written");

      await knowledge.editNote(saved.id, { outcome: "Inconclusive: the off arm stopped at 12 merges" });
      assert.deepEqual(
        (await transactions.get(saved.id))?.fields,
        { ...experiment, budget: "Two weeks of the subscription", frozen, outcome: "Inconclusive: the off arm stopped at 12 merges" },
        "the reading adds its outcome to the frozen record",
      );
    } finally {
      await cleanup();
    }
  });
}
