import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { judgeAgainst, ownRoles, syncGuidance } from "./build-guidance.mjs";
import { BUDGETS, driftOf, expectedFiles, judgeDrift, orphanSources, overBudget, ownView, readRoles, REGION_END, REGION_START, rolesChangedSince, sourcesOf } from "./guidance.mjs";
import { reach } from "./reach.mjs";
import { removeTemp, storytree } from "./testing.mjs";
import { runScript } from "./verbs.mjs";

const { connect } = await reach(storytree, "@storytree/library");
const { dropTestDatabases } = await reach(storytree, "@storytree/local-postgres/testing");

const CLAUDE_MD = ["# storytree 0.3", "", "Written by hand.", "", `${REGION_START} -->`, "old", REGION_END, "", "After."].join("\n");

async function withRoles(body) {
  await withLibrary(async (library) => {
    const reading = await library.writeKnowledge("principle", {
      title: "Red before green",
      description: "Every contract fails before it passes",
      statement: "Write the test first",
      why: "A test never seen failing proves nothing",
      howToApply: "Run it red, then make it green",
    });
    const refuse = await library.writeKnowledge("guardrail", {
      title: "Never squash a merge",
      description: "Keep the red commit",
      statement: "Merge commits only",
      rule: "No squash merges",
      enforcedBy: "review",
      failureMode: "The red commit is lost",
    });
    const role = (title, extra = {}) =>
      library.writeKnowledge("agent", {
        title,
        description: `${title}, the role`,
        oneLine: `The ${title} does its one job`,
        role: `Role of ${title}`,
        outcome: `Outcome of ${title}`,
        context: [reading.id],
        tools: "Read, Edit",
        workflow: `Workflow of ${title}`,
        ...extra,
      });
    await role("Session orchestrator", { antiPatterns: [refuse.id], escalation: "Ask the owner" });
    await role("Story author", { model: "opus", effort: "xhigh", allowedTools: ["Read", "Grep", "mcp__storytree__search_notes"], skills: ["plan-work", "escalate"], omitClaudeMd: true });
    await body(await readRoles(library), library);
  });
}

test("4.1 the session-orchestrator role is CLAUDE.md's region and AGENTS.md; every other role is a Claude Code and a Codex role file", async () => {
  await withRoles(async (roles) => {
    const files = expectedFiles(roles, CLAUDE_MD);
    assert.deepEqual([...files.keys()].sort(), [".claude/agents/story-author.md", ".codex/agents/story-author.toml", "AGENTS.md", "CLAUDE.md"]);

    const claude = files.get("CLAUDE.md");
    assert.ok(claude.startsWith("# storytree 0.3\n\nWritten by hand.\n"), "the hand-written part is kept");
    assert.ok(claude.endsWith(`${REGION_END}\n\nAfter.`), "and so is what follows the region");
    assert.ok(!claude.includes("\nold\n"), "the region's old text is replaced");
    const region = claude.slice(claude.indexOf(REGION_START), claude.indexOf(REGION_END));
    for (const text of ["The Session orchestrator does its one job", "Role of Session orchestrator", "Outcome of Session orchestrator", "Workflow of Session orchestrator", "Ask the owner", "Red before green", "Never squash a merge"]) {
      assert.ok(region.includes(text), `the region holds "${text}"`);
    }
    assert.ok(files.get("AGENTS.md").includes(region.slice(region.indexOf("\n") + 1).trim()), "AGENTS.md carries the same digest");
    assert.ok(!region.includes("Story author"), "other roles are not in the region");

    const md = files.get(".claude/agents/story-author.md");
    assert.match(md, /^---\nname: story-author\ndescription: "The Story author does its one job"\nmodel: opus\neffort: xhigh\ntools: Read, Grep, mcp__storytree__search_notes\nskills: plan-work, escalate\nomitClaudeMd: true\n---\n/);
    for (const text of ["Role of Story author", "Workflow of Story author", "Read, Edit", "Red before green"]) assert.ok(md.includes(text), `the role file holds "${text}"`);

    const toml = files.get(".codex/agents/story-author.toml");
    assert.match(toml, /^name = "story-author"\ndescription = "The Story author does its one job"\nmodel_reasoning_effort = "xhigh"\ndeveloper_instructions = """\n/);
    assert.ok(toml.includes("Workflow of Story author"));
    assert.ok(!/^tools\b/m.test(toml.split('developer_instructions = """')[0]), "the Codex file carries no tools line");
    assert.ok(!/skills|omitClaudeMd/.test(toml.split('developer_instructions = """')[0]), "the Codex file carries neither skills nor omitClaudeMd");

    const bare = {
      ...roles,
      others: roles.others.map((role) => {
        const { allowedTools, skills, omitClaudeMd, ...fields } = role.fields;
        return { ...role, fields };
      }),
    };
    const plain = expectedFiles(bare, CLAUDE_MD).get(".claude/agents/story-author.md");
    assert.match(plain, /^---\nname: story-author\ndescription: "The Story author does its one job"\nmodel: opus\neffort: xhigh\n---\n/, "a role without allowed tools, skills or omitClaudeMd gets none of their lines");

    const off = {
      ...roles,
      others: roles.others.map((role) => ({ ...role, fields: { ...role.fields, omitClaudeMd: false } })),
    };
    const kept = expectedFiles(off, CLAUDE_MD).get(".claude/agents/story-author.md");
    assert.match(kept, /^---\nname: story-author\ndescription: "The Story author does its one job"\nmodel: opus\neffort: xhigh\ntools: Read, Grep, mcp__storytree__search_notes\nskills: plan-work, escalate\n---\n/, "omitClaudeMd false writes no omitClaudeMd line");
  });
});

test("4.1 with no session-orchestrator role, the region and AGENTS.md say so plainly", async () => {
  await withLibrary(async (library) => {
    const files = expectedFiles(await readRoles(library), CLAUDE_MD);
    assert.deepEqual([...files.keys()].sort(), ["AGENTS.md", "CLAUDE.md"]);
    for (const name of ["CLAUDE.md", "AGENTS.md"]) {
      assert.match(files.get(name), /The library holds no `session-orchestrator` agent role yet/, name);
    }
  });
});

test("4.2 the drift check names a stale region, missing and stale files and an orphan, and ignores line endings", () => {
  const expected = new Map([
    ["CLAUDE.md", CLAUDE_MD],
    ["AGENTS.md", "agents\n"],
    [".claude/agents/a.md", "a\n"],
    [".codex/agents/a.toml", "a\n"],
  ]);
  const onDisk = new Map([
    ["CLAUDE.md", CLAUDE_MD.replace(/\n/g, "\r\n")],
    ["AGENTS.md", "agents\r\n"],
    [".claude/agents/a.md", "a\n"],
    [".codex/agents/a.toml", "a\n"],
  ]);
  const disk = (files) => ({ read: (file) => files.get(file), list: (dir) => [...files.keys()].filter((file) => file.startsWith(`${dir}/`)) });
  assert.deepEqual(driftOf(expected, disk(onDisk)), [], "a tree just built has no drift, whatever its line endings");

  const drifted = new Map(onDisk);
  drifted.set("CLAUDE.md", CLAUDE_MD.replace("\nold\n", "\nedited by hand\n"));
  drifted.delete("AGENTS.md");
  drifted.set(".claude/agents/a.md", "changed\n");
  drifted.set(".codex/agents/gone.toml", "left behind\n");
  assert.deepEqual(driftOf(expected, disk(drifted)), [
    { file: "CLAUDE.md", problem: "stale" },
    { file: "AGENTS.md", problem: "missing" },
    { file: ".claude/agents/a.md", problem: "stale" },
    { file: ".codex/agents/gone.toml", problem: "orphan" },
  ]);
});

test("4.2 the check writes nothing and fails on drift; the build writes stale and missing files and removes an orphan role and skill, after which the check passes", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "guidance-sync-"));
  t.after(() => removeTemp(root));
  const put = (file, text) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  put("CLAUDE.md", CLAUDE_MD);
  put(".claude/agents/a.md", "stale\n");
  put(".codex/agents/gone.toml", "left behind\n");
  put(".claude/skills/old/SKILL.md", "an old skill\n");
  const expected = new Map([["CLAUDE.md", CLAUDE_MD], ["AGENTS.md", "agents\n"], [".claude/agents/a.md", "a\n"]]);
  const said = [];
  const io = { log: (line) => said.push(line), error: (line) => said.push(line) };

  assert.equal(syncGuidance(expected, { root, check: true, ...io }), 1);
  assert.match(said.join("\n"), /missing: AGENTS\.md[\s\S]*stale: \.claude\/agents\/a\.md[\s\S]*orphan: \.codex\/agents\/gone\.toml/);
  assert.equal(existsSync(path.join(root, "AGENTS.md")), false, "the check writes nothing");

  assert.equal(syncGuidance(expected, { root, check: false, ...io }), 0);
  assert.equal(readFileSync(path.join(root, "AGENTS.md"), "utf8"), "agents\n");
  assert.equal(readFileSync(path.join(root, ".claude/agents/a.md"), "utf8"), "a\n");
  assert.equal(existsSync(path.join(root, ".codex/agents/gone.toml")), false);
  assert.equal(existsSync(path.join(root, ".claude/skills/old")), false, "an orphan skill's emptied folder goes too");
  assert.equal(syncGuidance(expected, { root, check: true, ...io }), 0);
});

test("4.3 a build over a size budget fails, naming the file", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "guidance-sync-"));
  t.after(() => removeTemp(root));
  const said = [];
  const big = "x".repeat(BUDGETS["AGENTS.md"] + 1);
  assert.equal(syncGuidance(new Map([["AGENTS.md", big]]), { root, check: false, log: () => {}, error: (line) => said.push(line) }), 1);
  assert.deepEqual(said, [`over budget: AGENTS.md is ${big.length} bytes; its budget is ${BUDGETS["AGENTS.md"]}`]);
});

test("4.3 a file over its size budget is named with its size and its budget", () => {
  const files = new Map([
    ["CLAUDE.md", "x".repeat(BUDGETS["CLAUDE.md"] + 1)],
    ["AGENTS.md", "x".repeat(BUDGETS["AGENTS.md"])],
    [".claude/agents/big.md", "é".repeat(BUDGETS.role)],
  ]);
  assert.deepEqual(overBudget(files), [
    { file: "CLAUDE.md", bytes: BUDGETS["CLAUDE.md"] + 1, budget: BUDGETS["CLAUDE.md"] },
    { file: ".claude/agents/big.md", bytes: BUDGETS.role * 2, budget: BUDGETS.role },
  ], "bytes are counted, not characters, and a file at its budget is within it");
});

test("4.3 · AGENTS.md of 40,000 bytes is within budget and one of 40,001 bytes is named over it with its budget of 40000", (t) => {
  assert.deepEqual(overBudget(new Map([["AGENTS.md", "x".repeat(40_000)]])), []);
  assert.deepEqual(overBudget(new Map([["AGENTS.md", "x".repeat(40_001)]])), [
    { file: "AGENTS.md", bytes: 40_001, budget: 40_000 },
  ]);
  const root = mkdtempSync(path.join(tmpdir(), "guidance-sync-"));
  t.after(() => removeTemp(root));
  const said = [];
  const files = new Map([["AGENTS.md", "x".repeat(40_001)]]);
  assert.equal(syncGuidance(files, { root, check: false, log: () => {}, error: (line) => said.push(line) }), 1);
  assert.deepEqual(said, ["over budget: AGENTS.md is 40001 bytes; its budget is 40000"]);
});

test("4.4 a process note marked as a skill is written out as a Claude Code and a Codex skill, and drift-checked", async () => {
  await withLibrary(async (library) => {
    const reading = await library.writeKnowledge("principle", {
      title: "Register follows audience",
      description: "Write for who reads it",
      statement: "Lead with the answer",
      why: "The owner reads cold",
      howToApply: "Answer first",
    });
    const term = await library.defineTerm({ term: "Standing delegation", meaning: "What a session may decide alone" });
    const process = (title, extra = {}) =>
      library.writeKnowledge("process", {
        title,
        description: `${title}: use when he says "grill me"`,
        statement: `Statement of ${title}`,
        trigger: `Trigger of ${title}`,
        steps: `1. Steps of ${title}`,
        surfaces: `Surfaces of ${title}`,
        failureModes: `Failure modes of ${title}`,
        ...extra,
      });
    await process("Question round", { skill: "grill-me", links: [reading.id, term.id], verification: "Verification of Question round" });
    await process("Merge ceremony");
    const files = expectedFiles(await readRoles(library), CLAUDE_MD);
    assert.deepEqual([...files.keys()].filter((file) => file.includes("skills/")).sort(), [".agents/skills/grill-me/SKILL.md", ".claude/skills/grill-me/SKILL.md"], "only the note marked as a skill is written, for each harness");

    const skill = files.get(".claude/skills/grill-me/SKILL.md");
    assert.equal(files.get(".agents/skills/grill-me/SKILL.md"), skill, "Codex reads the same file");
    assert.match(skill, /^---\nname: grill-me\ndescription: "Question round: use when he says \\"grill me\\""\n---\n/);
    for (const text of ["Statement of Question round", "Trigger of Question round", "1. Steps of Question round", "Surfaces of Question round", "Failure modes of Question round", "Verification of Question round", "Register follows audience", "Standing delegation"]) {
      assert.ok(skill.includes(text), `the skill holds "${text}"`);
    }

    const disk = (onDisk) => ({ read: (file) => onDisk.get(file), list: (dir) => [...onDisk.keys()].filter((file) => file.startsWith(`${dir}/`)) });
    const drifted = new Map(files);
    drifted.set(".claude/skills/grill-me/SKILL.md", `${skill}edited by hand\n`);
    drifted.set(".agents/skills/gone/SKILL.md", "left behind\n");
    assert.deepEqual(driftOf(files, disk(drifted)), [
      { file: ".claude/skills/grill-me/SKILL.md", problem: "stale" },
      { file: ".agents/skills/gone/SKILL.md", problem: "orphan" },
    ]);
  });
});

test("4.6 a skill carries a linked pattern whole where its steps say {{include <id>}}, so editing the pattern and rebuilding changes the skill", () => {
  const pattern = (approach) => ({ id: "pattern_5ab3b3241c67", type: "pattern", fields: { title: "Briefing the owner", description: "d", statement: "Brief him one way.", problem: "They drifted.", approach, tradeoffs: "Voice saves notes." } });
  const skill = { id: "process_1", type: "process", fields: { title: "Grill", description: "Grill him", statement: "s", trigger: "t", steps: "Before.\n\n{{include pattern_5ab3b3241c67}}\n\n1. After.", surfaces: "u", failureModes: "f", skill: "grill-me", links: ["pattern_5ab3b3241c67"] } };
  const built = (note) => expectedFiles({ root: undefined, others: [], skills: [skill], titles: new Map([[note.id, note.fields.title]]), notes: new Map([[note.id, note]]) }, CLAUDE_MD).get(".claude/skills/grill-me/SKILL.md");

  const before = built(pattern("1. OPENING. Open with his actions."));
  assert.ok(!before.includes("{{include"), "the marker is replaced");
  for (const text of ["Brief him one way.", "1. OPENING. Open with his actions.", "Voice saves notes."]) assert.ok(before.includes(text), `the skill holds "${text}"`);
  assert.ok(before.indexOf("Before.") < before.indexOf("Brief him one way.") && before.indexOf("Voice saves notes.") < before.indexOf("1. After."), "in the marker's place");
  const after = built(pattern("1. OPENING. Open with his actions, then wait."));
  assert.ok(after.includes("Open with his actions, then wait.") && after !== before, "an edited pattern rebuilds a different skill");

  const unlinked = { ...skill, fields: { ...skill.fields, links: [] } };
  assert.throws(() => expectedFiles({ root: undefined, others: [], skills: [unlinked], titles: new Map(), notes: new Map([["pattern_5ab3b3241c67", pattern("a")]]) }, CLAUDE_MD), /includes pattern_5ab3b3241c67, which it does not link/);
  const principle = { id: "pattern_5ab3b3241c67", type: "principle", fields: { title: "Not a pattern" } };
  assert.throws(() => expectedFiles({ root: undefined, others: [], skills: [skill], titles: new Map([[principle.id, "Not a pattern"]]), notes: new Map([[principle.id, principle]]) }, CLAUDE_MD), /includes pattern_5ab3b3241c67, which is not a live pattern/);
});

test("4.4 a skill whose description is over 1,024 characters is refused, since Codex would not load it", () => {
  const skill = { id: "process_1", fields: { title: "Long", description: "x".repeat(1025), statement: "s", trigger: "t", steps: "1.", surfaces: "u", failureModes: "f", skill: "long" } };
  assert.throws(() => expectedFiles({ root: undefined, others: [], skills: [skill], titles: new Map() }, CLAUDE_MD), /"long".*1,025 characters.*1,024/);
});

test("4.2 a CLAUDE.md without the region's markers is refused, naming them", () => {
  const roles = { root: undefined, others: [], titles: new Map() };
  assert.throws(() => expectedFiles(roles, "# no region here\n"), (error) => error.message.includes(REGION_START) && error.message.includes(REGION_END));
});

test("4.5 the drift check fails a branch only on its own drift; another editor's unlanded edit is named with its editor and fails nothing", async (t) => {
  await withRoles(async (roles) => {
    const sources = sourcesOf(roles);
    const role = roles.others[0];
    assert.deepEqual(sources.get(".claude/agents/story-author.md"), [role.id, ...role.fields.context], "a role file stands on its role and the notes it links");
    assert.deepEqual(sources.get("CLAUDE.md"), [roles.root.id, ...roles.root.fields.context, ...roles.root.fields.antiPatterns]);

    const drift = [
      { file: ".claude/agents/story-author.md", problem: "stale" },
      { file: "AGENTS.md", problem: "stale" },
      { file: ".codex/agents/gone.toml", problem: "orphan" },
    ];
    const sibling = { actor: "session:sibling", at: "2026-10-12T10:00:00.000Z" };
    const mine = { actor: "session:me", at: "2026-10-12T09:00:00.000Z" };
    const writes = new Map([[role.id, [sibling]], [roles.root.id, [sibling]]]);
    const base = { sources, writes, me: "session:me", since: "2026-10-12T00:00:00.000Z", branchChanged: new Set(), onMain: new Set() };

    const judged = judgeDrift(drift, base);
    assert.deepEqual(judged.own.map(({ file }) => file), [".codex/agents/gone.toml"], "an orphan, whose role is gone, stays the branch's");
    assert.deepEqual(judged.others.map(({ file, editor }) => [file, editor.actor, editor.id]), [
      [".claude/agents/story-author.md", "session:sibling", role.id],
      ["AGENTS.md", "session:sibling", roles.root.id],
    ], "drift only a sibling's library edit explains is named with its editor");

    const own = (overrides) => judgeDrift(drift.slice(0, 1), { ...base, ...overrides }).own.map(({ why }) => why);
    assert.equal(own({ branchChanged: new Set([".claude/agents/story-author.md"]) }).length, 1, "a file the branch changes is its own");
    assert.equal(own({ writes: new Map([[role.id, [mine, sibling]]]) }).length, 1, "a role this session edited is its own, whoever wrote last");
    assert.equal(own({ writes: new Map([[role.id, [{ ...mine, at: "2026-10-11T00:00:00.000Z" }, sibling]]]) }).length, 0, "an edit of this session's before the branch forked is not");
    assert.match(own({ onMain: new Set([".claude/agents/story-author.md"]) })[0], /origin\/main/, "an edit already on main is the branch's to merge");
    assert.equal(own({ branchChanged: undefined }).length, 1, "when git cannot say what the branch changed, all drift is its own");

    const root = mkdtempSync(path.join(tmpdir(), "guidance-judge-"));
    t.after(() => removeTemp(root));
    writeFileSync(path.join(root, "AGENTS.md"), "old\n");
    const said = [];
    const io = { log: (line) => said.push(line), error: (line) => said.push(line) };
    const expected = new Map([["AGENTS.md", "new\n"]]);
    const judge = (found) => judgeDrift(found, base);
    assert.equal(syncGuidance(expected, { root, check: true, judge, ...io }), 0, "the check passes on a sibling's drift alone");
    assert.match(said.join("\n"), /AGENTS\.md.*session:sibling/, "and names its editor");
    assert.equal(syncGuidance(expected, { root, check: true, judge: (found) => judgeDrift(found, { ...base, writes: new Map([[roles.root.id, [mine]]]) }), ...io }), 1, "and fails on its own");
  });
});

test("4.5 a file the branch changes is another editor's drift when only that editor wrote its notes after the branch last wrote it", async () => {
  await withRoles(async (roles) => {
    const file = ".claude/agents/story-author.md";
    const role = roles.others[0];
    const drift = [{ file, problem: "stale" }];
    const built = "2026-10-12T09:30:00.000Z";
    const mine = { actor: "session:me", at: "2026-10-12T09:00:00.000Z" };
    const sibling = { actor: "session:sibling", at: "2026-10-12T10:00:00.000Z" };
    const base = { sources: sourcesOf(roles), me: "session:me", since: "2026-10-12T00:00:00.000Z", branchChanged: new Set([file]), onMain: new Set(), wroteAt: new Map([[file, built]]) };

    const judged = judgeDrift(drift, { ...base, writes: new Map([[role.id, [mine, sibling]]]) });
    assert.deepEqual(judged.own, [], "this session's edit was built in; only the sibling's later edit drifts it");
    assert.deepEqual(judged.others.map(({ file, editor }) => [file, editor.actor]), [[file, "session:sibling"]], "named with the sibling");

    const own = (overrides) => judgeDrift(drift, { ...base, writes: new Map([[role.id, [mine, sibling]]]), ...overrides }).own.length;
    assert.equal(own({ writes: new Map([[role.id, [mine, sibling, { actor: "session:me", at: "2026-10-12T10:30:00.000Z" }]]]) }), 1, "an edit of this session's after the build is its own, whoever else wrote");
    assert.equal(own({ writes: new Map([[role.id, [mine]]]) }), 1, "with no later write to explain it, the branch's file drifted by its own hand");
    assert.equal(own({ wroteAt: new Map() }), 1, "when it cannot be told when the branch wrote the file, the drift is its own");
  });
});

test("4.5 a role file another editor's rename or retirement left behind is named with that editor and fails nothing", async () => {
  await withLibrary(async (library) => {
    const reading = await library.writeKnowledge("principle", { title: "Red first", description: "d", statement: "s", why: "w", howToApply: "h" });
    const role = (title) =>
      library.writeKnowledge("agent", { title, description: `${title}, the role`, oneLine: `The ${title}`, role: "r", outcome: "o", context: [reading.id], tools: "Read", workflow: "w" });
    const renamed = await role("Story author");
    const retired = await role("Explorer");
    const kept = await role("Change reviewer");
    const skill = await library.writeKnowledge("process", { title: "Question round", description: "d", statement: "s", trigger: "t", steps: "1. s", surfaces: "u", failureModes: "f", skill: "grill-me" });
    const since = new Date().toISOString();
    await library.editNote(renamed.id, { title: "Plan author" }, { actor: "session:sibling" });
    await library.editNote(skill.id, { skill: "question-round" }, { actor: "session:sibling" });
    await library.retire(retired.id, "merged into another role", { actor: "session:sibling" });
    await library.editNote(kept.id, { oneLine: "Reviews a change" }, { actor: "session:sibling" });
    const entries = await rolesChangedSince(library, since);

    const drift = [
      { file: ".claude/agents/story-author.md", problem: "orphan" },
      { file: ".codex/agents/explorer.toml", problem: "orphan" },
      { file: ".agents/skills/grill-me/SKILL.md", problem: "orphan" },
      { file: ".claude/agents/hand-made.md", problem: "orphan" },
    ];
    const found = orphanSources(drift, entries);
    assert.deepEqual([...found.entries()], [
      [".claude/agents/story-author.md", [renamed.id]],
      [".codex/agents/explorer.toml", [retired.id]],
      [".agents/skills/grill-me/SKILL.md", [skill.id]],
    ], "each orphan is traced to the role whose rename or retirement left it; a file no role ever made has none");

    const roles = await readRoles(library);
    const sources = new Map([...sourcesOf(roles), ...found]);
    const writes = new Map([renamed.id, retired.id, skill.id].map((id) => [id, entries.filter((entry) => entry.recordId === id)]));
    const judged = judgeDrift(drift, { sources, writes, me: "session:me", since, branchChanged: new Set(), onMain: new Set() });
    assert.deepEqual(judged.others.map(({ file, editor }) => [file, editor.actor]), [
      [".claude/agents/story-author.md", "session:sibling"],
      [".codex/agents/explorer.toml", "session:sibling"],
      [".agents/skills/grill-me/SKILL.md", "session:sibling"],
    ], "the sibling's renames and retirement fail nothing on an unrelated branch");
    assert.deepEqual(judged.own.map(({ file }) => file), [".claude/agents/hand-made.md"], "a role file no role made stays the branch's");
  });
});

test("4.5 an unrelated branch's check passes while another session's role edits are unlanded, read from its git history and the library", async (t) => {
  await withLibrary(async (library) => {
    const reading = await library.writeKnowledge("principle", { title: "Red first", description: "d", statement: "s", why: "w", howToApply: "h" });
    const role = (title, extra = {}) =>
      library.writeKnowledge("agent", { title, description: `${title}, the role`, oneLine: `The ${title}`, role: "r", outcome: "o", context: [reading.id], tools: "Read", workflow: "w", ...extra });
    const orchestrator = await role("Session orchestrator");
    const author = await role("Story author");
    const explorer = await role("Explorer");
    const reviewer = await role("Change reviewer");

    const root = mkdtempSync(path.join(tmpdir(), "guidance-branch-"));
    t.after(() => removeTemp(root));
    const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    const git = (date, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    git(ago(0), "init", "-q", "-b", "main");
    for (const [file, text] of expectedFiles(await readRoles(library), CLAUDE_MD)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    git(ago(0), "add", "-A");
    git(ago(120), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
    git(ago(0), "update-ref", "refs/remotes/origin/main", "HEAD");
    git(ago(0), "switch", "-q", "-c", "branch");
    writeFileSync(path.join(root, "AGENTS.md"), `${readFileSync(path.join(root, "AGENTS.md"), "utf8")}built by the branch\n`);
    git(ago(60), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "the branch's build");
    const reviewerFile = path.join(root, ".claude/agents/change-reviewer.md");
    writeFileSync(reviewerFile, `${readFileSync(reviewerFile, "utf8")}built, not committed\n`);
    utimesSync(reviewerFile, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));

    await library.editNote(orchestrator.id, { workflow: "the sibling's workflow" }, { actor: "session:sibling" });
    await library.editNote(reviewer.id, { workflow: "the sibling's review" }, { actor: "session:sibling" });
    await library.editNote(author.id, { title: "Plan author" }, { actor: "session:sibling" });
    await library.retire(explorer.id, "merged into another role", { actor: "session:sibling" });

    const roles = await readRoles(library);
    const expected = expectedFiles(roles, readFileSync(path.join(root, "CLAUDE.md"), "utf8"));
    const said = [];
    const io = { log: (line) => said.push(line), error: (line) => said.push(line) };
    const judge = await judgeAgainst(root, library, roles, expected);
    assert.equal(syncGuidance(expected, { root, check: true, judge, ...io }), 0, `the check passes on the sibling's drift alone:\n${said.join("\n")}`);
    for (const file of ["AGENTS.md", ".claude/agents/change-reviewer.md", ".claude/agents/story-author.md", ".codex/agents/explorer.toml", ".claude/agents/plan-author.md"]) {
      assert.match(said.join("\n"), new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, last edited by session:sibling`), `${file} is named with the sibling`);
    }
  });
});

test("4.8 the build writes only the branch's own drift; another editor's unlanded edit is left as committed and named with that editor", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "guidance-build-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, ".claude/agents"), { recursive: true });
  writeFileSync(path.join(root, "AGENTS.md"), "old\n");
  writeFileSync(path.join(root, ".claude/agents/grill-me.md"), "committed\n");
  const expected = new Map([["AGENTS.md", "new\n"], [".claude/agents/grill-me.md", "the sibling's unlanded text\n"]]);
  const editor = { id: "agent_1", actor: "session:sibling", at: "2026-10-12T10:00:00.000Z" };
  const judge = (drift) => ({
    own: drift.filter(({ file }) => file === "AGENTS.md").map((item) => ({ ...item, why: "session:me edited a note it is made from" })),
    others: drift.filter(({ file }) => file !== "AGENTS.md").map((item) => ({ ...item, editor })),
  });
  const said = [];
  assert.equal(syncGuidance(expected, { root, check: false, judge, log: (line) => said.push(line), error: (line) => said.push(line) }), 0);
  assert.equal(readFileSync(path.join(root, "AGENTS.md"), "utf8"), "new\n", "the branch's own drift is written");
  assert.equal(readFileSync(path.join(root, ".claude/agents/grill-me.md"), "utf8"), "committed\n", "the sibling's is left as committed");
  assert.match(said.join("\n"), /grill-me\.md.*session:sibling/, "and named with its editor");
});

async function storyAuthor(library) {
  const reading = await library.writeKnowledge("principle", { title: "Red first", description: "d", statement: "s", why: "w", howToApply: "h" });
  return library.writeKnowledge("agent", {
    title: "Story author",
    description: "Story author, the role",
    oneLine: "The Story author",
    role: "Role of Story author",
    outcome: "Outcome of Story author",
    context: [reading.id],
    tools: "Read",
    workflow: "Step one. Step two. Step three.",
  });
}

const PRINCIPLES = ["principle_a", "principle_b", "principle_c", "principle_r", "principle_s"];
const AUTHOR = {
  title: "Story author",
  description: "Story author, the role",
  oneLine: "The Story author",
  role: "Role of Story author",
  outcome: "Outcome of Story author",
  context: ["principle_a"],
  rules: ["principle_r"],
  tools: "Read",
  workflow: "Step one. Step two. Step three.",
};
const GRILL = { title: "Question round", description: "Grill him", statement: "Statement of the round", trigger: "Trigger of the round", steps: "1. Ask.", surfaces: "u", failureModes: "f", skill: "grill-me" };

function rolesAt(author = AUTHOR, grill = GRILL) {
  const notes = [
    ...PRINCIPLES.map((id) => ({ id, type: "principle", fields: { title: `Principle ${id.slice(-1).toUpperCase()}` } })),
    { id: "agent_author", type: "agent", fields: author },
    { id: "process_grill", type: "process", fields: grill },
  ];
  return { root: undefined, others: [notes.at(-2)], skills: [notes.at(-1)], titles: new Map(notes.map(({ id, fields }) => [id, fields.title])), notes: new Map(notes.map((note) => [note.id, note])) };
}

const historyOf = (recordId, type, versions, seq = 1) => versions.map(([actor, at, fields], index) => ({ recordId, seq: seq + index, type, actor, at, record: { fields } }));

const SINCE = "2026-10-12T10:00:00.000Z";
const BASE_FILES = expectedFiles(rolesAt(), CLAUDE_MD);
const authorOf = (view) => view.others.find(({ id }) => id === "agent_author").fields;

test("4.9 a role this session and another both edited is viewed with only this session's edits, replayed onto the note as the branch's base file was built from it", () => {
  const sibling = { ...AUTHOR, workflow: "Step one, the sibling's. Step two. Step three." };
  const siblingAgain = { ...sibling, role: "Role, the sibling's." };
  const mine = { ...siblingAgain, workflow: "Step one, the sibling's. Step two. Step three, mine.", outcome: "Outcome, mine." };
  const entries = historyOf("agent_author", "agent", [
    ["session:landed", "2026-10-12T08:00:00.000Z", AUTHOR],
    ["session:sibling", "2026-10-12T09:00:00.000Z", sibling],
    ["session:sibling", "2026-10-12T11:00:00.000Z", siblingAgain],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
  ]);

  const own = authorOf(ownView(rolesAt(mine), entries, { me: "session:me", since: SINCE, baseFiles: BASE_FILES }));
  assert.equal(own.workflow, "Step one. Step two. Step three, mine.", "this session's stretch is replayed onto the text the base file was built from; the sibling's is not");
  assert.equal(own.role, "Role of Story author", "a field only the sibling changed stays as the base file was built from it");
  assert.equal(own.outcome, "Outcome, mine.", "a field only this session changed takes its value");

  const atFork = authorOf(ownView(rolesAt(mine), entries, { me: "session:me", since: SINCE, baseFiles: new Map() }));
  assert.equal(atFork.workflow, "Step one, the sibling's. Step two. Step three, mine.", "with no base file built from any version, the note as it stood at the fork is the baseline");
  assert.equal(atFork.role, "Role of Story author", "and the sibling's edit since the fork is still left out");
});

test("4.9 an edit of this session's that changes the same text as another session's unlanded edit is refused, naming that session and the role", () => {
  const sibling = { ...AUTHOR, workflow: "Step one. Step two, the sibling's. Step three." };
  const mine = { ...AUTHOR, workflow: "Step one. Step two, mine. Step three." };
  const entries = historyOf("agent_author", "agent", [
    ["session:landed", "2026-10-12T08:00:00.000Z", AUTHOR],
    ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
  ]);
  assert.throws(() => ownView(rolesAt(mine), entries, { me: "session:me", since: SINCE, baseFiles: BASE_FILES }), (error) => /session:sibling/.test(error.message) && /Story author/.test(error.message));
});

test("4.9 a list of linked notes keeps only this session's additions and removals, even of the whole list", () => {
  const sibling = { ...AUTHOR, context: ["principle_a", "principle_b"], rules: ["principle_r", "principle_s"] };
  const { rules, ...withoutRules } = sibling;
  const mine = { ...withoutRules, context: ["principle_a", "principle_b", "principle_c"] };
  const entries = historyOf("agent_author", "agent", [
    ["session:landed", "2026-10-12T08:00:00.000Z", AUTHOR],
    ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
  ]);
  const own = authorOf(ownView(rolesAt(mine), entries, { me: "session:me", since: SINCE, baseFiles: BASE_FILES }));
  assert.deepEqual(own.context, ["principle_a", "principle_c"], "this session's added note joins the base list; the sibling's does not");
  assert.deepEqual(own.rules ?? [], [], "this session's removal of the whole list drops the base's note, and the sibling's addition stays out");
});

test("4.9 a skill this session and another both edited is viewed with only this session's edit", () => {
  const sibling = { ...GRILL, trigger: "Trigger, the sibling's." };
  const mine = { ...sibling, statement: "Statement, mine." };
  const entries = historyOf("process_grill", "process", [
    ["session:landed", "2026-10-12T08:00:00.000Z", GRILL],
    ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
  ]);
  const view = ownView(rolesAt(AUTHOR, mine), entries, { me: "session:me", since: SINCE, baseFiles: BASE_FILES });
  const own = view.skills.find(({ id }) => id === "process_grill").fields;
  assert.equal(own.statement, "Statement, mine.", "this session's edit is kept");
  assert.equal(own.trigger, "Trigger of the round", "the sibling's is not");
});

const skillFilesOf = (files) => [...files.keys()].filter((file) => file.includes("skills/")).sort();

test("4.12 a process note whose baseline holds no skill, which another session's unlanded edit then made one, makes no skill file in this session's view", () => {
  const plain = Object.fromEntries(Object.entries(GRILL).filter(([key]) => key !== "skill"));
  const sibling = { ...plain, skill: "grill-me" };
  const mine = { ...sibling, steps: "1. Ask. 2. Listen." };
  const entries = historyOf("process_grill", "process", [
    ["session:landed", "2026-10-12T08:00:00.000Z", plain],
    ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
  ]);
  const view = ownView(rolesAt(AUTHOR, mine), entries, { me: "session:me", since: SINCE, baseFiles: new Map() });
  assert.deepEqual(skillFilesOf(expectedFiles(view, CLAUDE_MD)), []);
});

test("4.12 a process note whose baseline holds a skill keeps both its skill files under that name, with this session's edit", () => {
  const sibling = { ...GRILL, trigger: "Trigger, the sibling's." };
  const mine = { ...sibling, steps: "1. Ask. 2. Listen." };
  const entries = historyOf("process_grill", "process", [
    ["session:landed", "2026-10-12T08:00:00.000Z", GRILL],
    ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
  ]);
  const files = expectedFiles(ownView(rolesAt(AUTHOR, mine), entries, { me: "session:me", since: SINCE, baseFiles: BASE_FILES }), CLAUDE_MD);
  assert.deepEqual(skillFilesOf(files), [".agents/skills/grill-me/SKILL.md", ".claude/skills/grill-me/SKILL.md"]);
  assert.match(files.get(".claude/skills/grill-me/SKILL.md"), /1\. Ask\. 2\. Listen\./);
  assert.doesNotMatch(files.get(".claude/skills/grill-me/SKILL.md"), /the sibling's/);
});

const plainGrill = Object.fromEntries(Object.entries(GRILL).filter(([key]) => key !== "skill"));

function landedHistory() {
  const mine = { ...plainGrill, steps: "1. Ask. 2. Listen." };
  const merged = { ...mine, skill: "grill-me" };
  const entries = historyOf("process_grill", "process", [
    ["session:early", "2026-10-12T08:00:00.000Z", plainGrill],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
    ["session:merged", "2026-10-12T12:30:00.000Z", merged],
  ]);
  return { entries, merged };
}

test("4.13 another session's edit that landed on the base after this session's edit is kept with it: the note holds both and names its skill files with this session's steps", () => {
  const { entries, merged } = landedHistory();
  const landed = new Map([["session:merged", "2026-10-12T14:00:00.000Z"]]);
  const view = ownView(rolesAt(AUTHOR, merged), entries, { me: "session:me", since: SINCE, baseFiles: new Map(), landed });
  const files = expectedFiles(view, CLAUDE_MD);
  assert.deepEqual(skillFilesOf(files), [".agents/skills/grill-me/SKILL.md", ".claude/skills/grill-me/SKILL.md"]);
  for (const file of skillFilesOf(files)) assert.match(files.get(file), /1\. Ask\. 2\. Listen\./);
});

test("4.13 another session's edit written after the time it landed up to, or by a session not named landed, stays unlanded and leaves out the skill files", () => {
  const { entries, merged } = landedHistory();
  const contexts = [
    { landed: new Map([["session:merged", "2026-10-12T12:00:00.000Z"]]) },
    { landed: new Map([["session:other", "2026-10-12T14:00:00.000Z"]]) },
    { landed: new Map() },
  ];
  for (const extra of contexts) {
    const view = ownView(rolesAt(AUTHOR, merged), entries, { me: "session:me", since: SINCE, baseFiles: new Map(), ...extra });
    assert.deepEqual(skillFilesOf(expectedFiles(view, CLAUDE_MD)), []);
  }
});

const MERGED_AT = { one: "2026-12-12T09:00:00", two: "2026-12-14T15:30:00", old: "2026-12-05T10:00:00" };

function mergeRepo(t) {
  const root = mkdtempSync(path.join(tmpdir(), "guidance-landed-"));
  t.after(() => removeTemp(root));
  const run = (env, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  run({}, "init", "-q", "-b", "main");
  run({}, "commit", "-q", "--allow-empty", "-m", "start");
  const merge = (branch, at, subject) => {
    run({}, "checkout", "-q", "-b", branch, "main");
    run({}, "commit", "-q", "--allow-empty", "-m", `work on ${branch}`);
    run({}, "checkout", "-q", "main");
    run({ GIT_COMMITTER_DATE: `${at}Z`, GIT_AUTHOR_DATE: `${at}Z` }, "merge", "-q", "--no-ff", "-m", subject, branch);
  };
  const git = (...args) => run({}, ...args);
  return { root, git, merge };
}

test("4.13 the sessions that claimed the increments whose branches were merged into the base since a time are named by the time of the latest such merge, read from git and the log's claims", async (t) => {
  const { landedSessions } = await import("./build-guidance.mjs");
  assert.equal(typeof landedSessions, "function");
  const { git, merge } = mergeRepo(t);
  merge("claude/increment-aaaaaaaaaaa3-111111", MERGED_AT.old, "Merge pull request #2001 from storytree-ai/claude/increment-aaaaaaaaaaa3-111111");
  merge("feature/other", "2026-12-11T00:00:00", "Merge branch 'feature/other'");
  merge("claude/increment-aaaaaaaaaaa1-222222", MERGED_AT.one, "Merge pull request #2009 from storytree-ai/claude/increment-aaaaaaaaaaa1-222222");
  merge("codex/increment-aaaaaaaaaaa2-333333", MERGED_AT.two, "Merge pull request #2010 from storytree-ai/codex/increment-aaaaaaaaaaa2-333333");

  const claims = {
    increment_aaaaaaaaaaa1: [{ session: "a", at: "2026-12-01T00:00:00.000Z" }],
    increment_aaaaaaaaaaa2: [{ session: "a", at: "2026-12-02T00:00:00.000Z" }, { session: "b", at: "2026-12-03T00:00:00.000Z" }],
    increment_aaaaaaaaaaa3: [{ session: "old", at: "2026-12-01T00:00:00.000Z" }],
  };
  const asked = [];
  const log = {
    async lines(project, filter) {
      asked.push([project, filter.kinds, filter.where.increment]);
      return claims[filter.where.increment] ?? [];
    },
  };

  const found = await landedSessions((...args) => git(...args), "main", "2026-12-10T00:00:00.000Z", log, "demo");
  assert.deepEqual([...found].sort(), [["session:a", "2026-12-14T15:30:00.000Z"], ["session:b", "2026-12-14T15:30:00.000Z"]]);
  assert.deepEqual(asked.map(([project, kinds]) => [project, kinds]).filter((_, index) => index === 0), [["demo", ["claimed"]]]);
  assert.deepEqual(asked.map(([, , increment]) => increment).sort(), ["increment_aaaaaaaaaaa1", "increment_aaaaaaaaaaa2"]);
});

test("4.9 an edit inserting text that repeats what is next to it is placed once, where it was made", () => {
  const sibling = { ...AUTHOR, workflow: "Step one, the sibling's. Step two. Step three." };
  const mine = { ...AUTHOR, workflow: "Step one, the sibling's. Step two. Step two. Step three." };
  const entries = historyOf("agent_author", "agent", [
    ["session:landed", "2026-10-12T08:00:00.000Z", AUTHOR],
    ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
  ]);
  const own = authorOf(ownView(rolesAt(mine), entries, { me: "session:me", since: SINCE, baseFiles: BASE_FILES }));
  assert.equal(own.workflow, "Step one. Step two. Step two. Step three.");
});

test("4.9 an edit appending a sentence at the end of a field another session also edited is placed whole, its closing full stop kept", () => {
  const sibling = { ...AUTHOR, workflow: "Step one, the sibling's. Step two. Step three." };
  const mine = { ...AUTHOR, workflow: "Step one, the sibling's. Step two. Step three. Step four." };
  const entries = historyOf("agent_author", "agent", [
    ["session:landed", "2026-10-12T08:00:00.000Z", AUTHOR],
    ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
  ]);
  const own = authorOf(ownView(rolesAt(mine), entries, { me: "session:me", since: SINCE, baseFiles: BASE_FILES }));
  assert.equal(own.workflow, "Step one. Step two. Step three. Step four.");
});

test("4.9 one write of this session's made of several separate cuts, with another session's unlanded edit of a different sentence between two of them, keeps every cut and none of the other's text; a cut into the other's sentence is still refused", () => {
  const sentences = Array.from({ length: 60 }, (_, i) => `Sentence ${i + 1} of the workflow says what step ${i + 1} does and why it matters to the lane.`);
  const replaced = (changes) => sentences.flatMap((text, i) => (i in changes ? (changes[i] === null ? [] : [changes[i]]) : [text])).join(" ");
  const landed = { ...AUTHOR, workflow: sentences.join(" ") };
  const siblingSentence = { 29: "Sentence 30, rewritten by the sibling." };
  const myCuts = { 3: "Sentence 4, cut short.", 44: null, 51: "Sentence 52 of the workflow says what step 52 does, mine." };
  const sibling = { ...landed, workflow: replaced(siblingSentence) };
  const mine = { ...sibling, workflow: replaced({ ...siblingSentence, ...myCuts }) };
  const history = (my) =>
    historyOf("agent_author", "agent", [
      ["session:landed", "2026-10-12T08:00:00.000Z", landed],
      ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
      ["session:me", "2026-10-12T12:00:00.000Z", my],
    ]);
  const context = { me: "session:me", since: SINCE, baseFiles: expectedFiles(rolesAt(landed), CLAUDE_MD) };

  const own = authorOf(ownView(rolesAt(mine), history(mine), context));
  assert.equal(own.workflow, replaced(myCuts));

  const intoTheSibling = { ...sibling, workflow: replaced({ ...myCuts, 29: "Sentence 30, rewritten by the sibling and then by me." }) };
  assert.throws(() => ownView(rolesAt(intoTheSibling), history(intoTheSibling), context), (error) => /session:sibling/.test(error.message) && /Story author/.test(error.message));
});

test("4.10 an edit made by an earlier session that claimed the branch's increment is replayed as this session's own from its claim, and one made before it is another session's", () => {
  const earlierEdit = { ...AUTHOR, workflow: "Step one, earlier's. Step two. Step three." };
  const siblingEdit = { ...earlierEdit, role: "Role, the sibling's." };
  const mine = { ...siblingEdit, outcome: "Outcome, mine." };
  const entries = historyOf("agent_author", "agent", [
    ["session:landed", "2026-10-12T08:00:00.000Z", AUTHOR],
    ["session:earlier", "2026-10-12T09:00:00.000Z", earlierEdit],
    ["session:sibling", "2026-10-12T11:00:00.000Z", siblingEdit],
    ["session:me", "2026-10-12T12:00:00.000Z", mine],
  ]);
  const context = (claimed) => ({ me: "session:me", since: SINCE, baseFiles: BASE_FILES, predecessors: new Map([["session:earlier", claimed]]) });

  const own = authorOf(ownView(rolesAt(mine), entries, context("2026-10-12T08:30:00.000Z")));
  assert.equal(own.workflow, "Step one, earlier's. Step two. Step three.", "the earlier session's edit, made after it claimed the increment, is kept though it predates the fork");
  assert.equal(own.role, "Role of Story author", "the sibling's edit between is left out");
  assert.equal(own.outcome, "Outcome, mine.", "and this session's own edit is kept");

  const beforeClaim = authorOf(ownView(rolesAt(mine), entries, context("2026-10-12T09:30:00.000Z")));
  assert.equal(beforeClaim.workflow, "Step one. Step two. Step three.", "an edit by that session before it claimed the increment is still another session's");

  const withoutMine = authorOf(ownView(rolesAt(siblingEdit), entries.slice(0, 3), context("2026-10-12T08:30:00.000Z")));
  assert.equal(withoutMine.workflow, "Step one, earlier's. Step two. Step three.", "with no edit of this session's, the earlier session's edit is still replayed");
  assert.equal(withoutMine.role, "Role of Story author", "without the sibling's");
});

test("4.10 drift explained by a note an earlier session wrote after claiming the branch's increment is the branch's own, though the write predates the fork; a write before its claim is another editor's", () => {
  const file = ".claude/agents/story-author.md";
  const drift = [{ file, problem: "stale" }];
  const sources = new Map([[file, ["agent_author"]]]);
  const earlier = { actor: "session:earlier", at: "2026-10-12T09:00:00.000Z" };
  const sibling = { actor: "session:sibling", at: "2026-10-12T10:30:00.000Z" };
  const base = { sources, writes: new Map([["agent_author", [earlier]]]), me: "session:me", since: SINCE, branchChanged: new Set(), onMain: new Set() };
  const claimedAt = (at) => new Map([["session:earlier", at]]);

  const judged = judgeDrift(drift, { ...base, predecessors: claimedAt("2026-10-12T08:30:00.000Z") });
  assert.deepEqual(judged.others, []);
  assert.deepEqual(judged.own.map(({ file, why }) => [file, why]), [[file, "session:earlier edited a note it is made from"]]);

  const before = judgeDrift(drift, { ...base, predecessors: claimedAt("2026-10-12T09:30:00.000Z") });
  assert.deepEqual(before.own, []);
  assert.deepEqual(before.others.map(({ editor }) => editor.actor), ["session:earlier"]);

  const changed = { ...base, writes: new Map([["agent_author", [earlier, sibling]]]), branchChanged: new Set([file]), predecessors: claimedAt("2026-10-12T08:30:00.000Z") };
  assert.equal(judgeDrift(drift, { ...changed, wroteAt: new Map([[file, "2026-10-12T08:45:00.000Z"]]) }).own.length, 1, "a file the branch changes is its own when the earlier session wrote after the branch last wrote it");
  assert.equal(judgeDrift(drift, { ...changed, wroteAt: new Map([[file, "2026-10-12T09:15:00.000Z"]]) }).others.length, 1, "and not when only the sibling wrote after it");
});

test("4.13 · a skill file whose only rendering write is a landed session's, after this branch's own write that rendered no change to it, is the branch's own drift; an unlanded or later write leaves it another editor's", () => {
  const file = ".claude/skills/grill-me/SKILL.md";
  const { entries, merged } = landedHistory();
  const roles = rolesAt(AUTHOR, merged);
  const expected = expectedFiles(roles, CLAUDE_MD);
  const base = { sources: new Map([[file, ["process_grill"]]]), writes: new Map([["process_grill", entries]]), me: "session:me", since: SINCE, branchChanged: new Set(), onMain: new Set(), roles, expected };
  const judge = (extra) => judgeDrift([{ file, problem: "stale" }], { ...base, ...extra });
  const named = (judged) => ({ own: judged.own.map((item) => item.file), others: judged.others.map((item) => [item.file, item.editor.actor]) });

  assert.deepEqual(named(judge({})), { own: [], others: [[file, "session:merged"]] }, "with no landed session the landed session's write is another editor's");
  for (const at of ["2026-10-12T12:30:00.000Z", "2026-10-12T14:00:00.000Z"]) {
    assert.deepEqual(named(judge({ landed: new Map([["session:merged", at]]) })), { own: [file], others: [] }, `landed at ${at}, the file is the branch's own`);
  }
  for (const landed of [new Map([["session:merged", "2026-10-12T12:29:59.999Z"]]), new Map([["session:other", "2026-10-12T14:00:00.000Z"]]), new Map()]) {
    assert.deepEqual(named(judge({ landed })), { own: [], others: [[file, "session:merged"]] }, "a write after the time its session landed up to, or by a session not named landed, stays another editor's");
  }
});

test("4.10 the sessions that claimed a branch's increment are named by the time each first claimed it, read from the log's claimed lines for that increment", async () => {
  const { incrementSessions } = await import("./build-guidance.mjs");
  assert.equal(typeof incrementSessions, "function");
  const asked = [];
  const log = {
    async lines(project, filter) {
      asked.push([project, filter]);
      return [
        { session: "earlier", at: new Date("2026-12-01T13:30:00.000Z") },
        { session: "earlier", at: "2026-12-01T12:58:00.000Z" },
        { session: "first", at: new Date("2026-11-30T09:00:00.000Z") },
      ];
    },
  };

  for (const branch of ["claude/increment-e16fbf60ae56-9af778", "codex/increment-e16fbf60ae56-9af778"]) {
    const found = await incrementSessions(branch, log, "storytree");
    assert.deepEqual([...found], [["session:earlier", "2026-12-01T12:58:00.000Z"], ["session:first", "2026-11-30T09:00:00.000Z"]]);
  }
  assert.deepEqual(asked[0], ["storytree", { kinds: ["claimed"], where: { increment: "increment_e16fbf60ae56" } }]);

  asked.length = 0;
  assert.deepEqual([...(await incrementSessions("main", log, "storytree"))], []);
  assert.deepEqual(asked, [], "a branch naming no increment reads nothing");
});

const claimedSessionsOf = async () => {
  const { claimedSessions } = await import("./build-guidance.mjs");
  assert.equal(typeof claimedSessions, "function");
  return claimedSessions;
};

function claimRepo(t, branch, project) {
  const root = mkdtempSync(path.join(tmpdir(), "guidance-claims-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", branch);
  if (project !== undefined) {
    mkdirSync(path.join(root, ".storytree"));
    writeFileSync(path.join(root, ".storytree", "project.json"), typeof project === "string" ? project : JSON.stringify(project));
  }
  return { root, git };
}

function claimOpener(lines) {
  const calls = { opened: 0, asked: [] };
  const open = async () => {
    calls.opened += 1;
    return {
      async lines(project, filter) {
        calls.asked.push([project, filter]);
        return lines(project, filter);
      },
    };
  };
  return { calls, open };
}

test("4.10 the sessions that claimed the checkout's branch's increment are read from the project its .storytree/project.json names, storytree's own when it names none", async (t) => {
  const claimedSessions = await claimedSessionsOf();
  const claims = () => [{ session: "earlier", at: "2026-12-01T12:58:00.000Z" }];

  const named = claimRepo(t, "claude/increment-0123456789ab-x", { project: "demo" });
  const first = claimOpener(claims);
  assert.deepEqual([...(await claimedSessions(named.root, first.open))], [["session:earlier", "2026-12-01T12:58:00.000Z"]]);
  assert.deepEqual(first.calls.asked, [["demo", { kinds: ["claimed"], where: { increment: "increment_0123456789ab" } }]]);

  const unnamed = claimRepo(t, "codex/increment-0123456789ab-x", {});
  const second = claimOpener(claims);
  assert.deepEqual([...(await claimedSessions(unnamed.root, second.open))], [["session:earlier", "2026-12-01T12:58:00.000Z"]]);
  assert.deepEqual(second.calls.asked.map(([project]) => project), ["storytree"]);
});

test("4.10 with no log to open, or one that will not open, or no project file, or a branch naming no increment, or a detached HEAD, no session is named and nothing is asked", async (t) => {
  const claimedSessions = await claimedSessionsOf();
  const claims = () => [{ session: "earlier", at: "2026-12-01T12:58:00.000Z" }];
  const none = async (root, open) => assert.deepEqual([...(await claimedSessions(root, open))], []);

  const ready = claimRepo(t, "claude/increment-0123456789ab-x", { project: "demo" });
  await none(ready.root, async () => undefined);
  await none(ready.root, async () => {
    throw new Error("the log would not open");
  });

  const missing = claimRepo(t, "claude/increment-0123456789ab-x");
  const noFile = claimOpener(claims);
  await none(missing.root, noFile.open);
  assert.deepEqual(noFile.calls.asked, []);

  const plain = claimRepo(t, "main", { project: "demo" });
  const onMain = claimOpener(claims);
  await none(plain.root, onMain.open);
  assert.deepEqual(onMain.calls.asked, []);

  const detached = claimRepo(t, "claude/increment-0123456789ab-x", { project: "demo" });
  detached.git("commit", "--allow-empty", "-qm", "x");
  detached.git("checkout", "-q", "--detach");
  const loose = claimOpener(claims);
  await none(detached.root, loose.open);
  assert.deepEqual(loose.calls.asked, []);
});

test("4.10 when reading the claims fails, no session is named", async (t) => {
  const claimedSessions = await claimedSessionsOf();
  const repo = claimRepo(t, "claude/increment-0123456789ab-x", { project: "demo" });
  const failing = claimOpener(() => {
    throw new Error("the log would not read");
  });
  assert.deepEqual([...(await claimedSessions(repo.root, failing.open))], []);
  assert.equal(failing.calls.opened, 1);
});

const mergedSessionsOf = async () => {
  const { mergedSessions } = await import("./build-guidance.mjs");
  assert.equal(typeof mergedSessions, "function");
  return mergedSessions;
};

function forkedRepo(t, project) {
  const root = mkdtempSync(path.join(tmpdir(), "guidance-merged-"));
  t.after(() => removeTemp(root));
  const git = (at, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: `${at}Z`, GIT_COMMITTER_DATE: `${at}Z` } });
  const merge = (branch, at, subject) => {
    git(at, "checkout", "-q", "-b", branch, "main");
    git(at, "commit", "-q", "--allow-empty", "-m", `work on ${branch}`);
    git(at, "checkout", "-q", "main");
    git(at, "merge", "-q", "--no-ff", "-m", subject, branch);
  };
  git("2026-12-01T00:00:00", "init", "-q", "-b", "main");
  git("2026-12-01T00:00:00", "commit", "-q", "--allow-empty", "-m", "start");
  if (project !== undefined) {
    mkdirSync(path.join(root, ".storytree"));
    writeFileSync(path.join(root, ".storytree", "project.json"), JSON.stringify(project));
  }
  const fork = () => {
    git("2026-12-10T00:00:00", "branch", "claude/increment-0123456789ab-x", "main");
    git("2026-12-20T00:00:00", "update-ref", "refs/remotes/origin/main", "main");
    git("2026-12-20T00:00:00", "checkout", "-q", "claude/increment-0123456789ab-x");
    git("2026-12-20T00:00:00", "merge", "-q", "--ff-only", "origin/main");
  };
  return { root, git, merge, fork };
}

test("4.13 the sessions that claimed an increment merged into the checkout's branch's base since it forked are read from the log opened by open, in the project .storytree/project.json names, storytree's own when it names none, and named by the time of the merge", async (t) => {
  const mergedSessions = await mergedSessionsOf();
  const claims = (project, filter) => {
    const claimed = { increment_aaaaaaaaaaa1: [{ session: "a", at: "2026-12-01T00:00:00.000Z" }], increment_aaaaaaaaaaa3: [{ session: "old", at: "2026-12-01T00:00:00.000Z" }] };
    return claimed[filter.where.increment] ?? [];
  };

  for (const [project, named] of [[{ project: "demo" }, "demo"], [{}, "storytree"]]) {
    const repo = forkedRepo(t, project);
    repo.merge("claude/increment-aaaaaaaaaaa3-111111", "2026-12-05T10:00:00", "Merge pull request #2001 from storytree-ai/claude/increment-aaaaaaaaaaa3-111111");
    repo.merge("claude/increment-aaaaaaaaaaa1-222222", "2026-12-12T09:00:00", "Merge pull request #2009 from storytree-ai/claude/increment-aaaaaaaaaaa1-222222");
    repo.fork();
    const opener = claimOpener(claims);
    assert.deepEqual([...(await mergedSessions(repo.root, opener.open))], [["session:a", "2026-12-12T09:00:00.000Z"]]);
    assert.deepEqual(opener.calls.asked, [[named, { kinds: ["claimed"], where: { increment: "increment_aaaaaaaaaaa1" } }]]);
  }
});

test("4.13 with no log to open, or one that will not open or read, or no project file, no session is named", async (t) => {
  const mergedSessions = await mergedSessionsOf();
  const claims = () => [{ session: "a", at: "2026-12-01T00:00:00.000Z" }];
  const none = async (root, open) => assert.deepEqual([...(await mergedSessions(root, open))], []);
  const ready = () => {
    const repo = forkedRepo(t, { project: "demo" });
    repo.merge("claude/increment-aaaaaaaaaaa1-222222", "2026-12-12T09:00:00", "Merge pull request #2009 from storytree-ai/claude/increment-aaaaaaaaaaa1-222222");
    repo.fork();
    return repo;
  };

  const repo = ready();
  const sound = claimOpener(claims);
  assert.equal((await mergedSessions(repo.root, sound.open)).size, 1, "the repository names a session when its log opens");
  await none(repo.root, undefined);
  await none(repo.root, async () => undefined);
  await none(repo.root, async () => {
    throw new Error("the log would not open");
  });
  const failing = claimOpener(() => {
    throw new Error("the log would not read");
  });
  await none(repo.root, failing.open);

  const missing = forkedRepo(t);
  missing.merge("claude/increment-aaaaaaaaaaa1-222222", "2026-12-12T09:00:00", "Merge pull request #2009 from storytree-ai/claude/increment-aaaaaaaaaaa1-222222");
  missing.fork();
  const noFile = claimOpener(claims);
  await none(missing.root, noFile.open);
  assert.deepEqual(noFile.calls.asked, []);
});

test("4.13 when git cannot read the checkout's fork, no session is named and nothing is asked", async (t) => {
  const mergedSessions = await mergedSessionsOf();
  const claims = () => [{ session: "a", at: "2026-12-01T00:00:00.000Z" }];

  const noOrigin = forkedRepo(t, { project: "demo" });
  noOrigin.merge("claude/increment-aaaaaaaaaaa1-222222", "2026-12-12T09:00:00", "Merge pull request #2009 from storytree-ai/claude/increment-aaaaaaaaaaa1-222222");
  const first = claimOpener(claims);
  assert.deepEqual([...(await mergedSessions(noOrigin.root, first.open))], []);
  assert.deepEqual(first.calls.asked, []);

  const plain = mkdtempSync(path.join(tmpdir(), "guidance-merged-plain-"));
  t.after(() => removeTemp(plain));
  mkdirSync(path.join(plain, ".storytree"));
  writeFileSync(path.join(plain, ".storytree", "project.json"), JSON.stringify({ project: "demo" }));
  const second = claimOpener(claims);
  assert.deepEqual([...(await mergedSessions(plain, second.open))], []);
  assert.deepEqual(second.calls.asked, []);
});

test("4.8 the build writes a role file drifted only by an earlier session's edit, made after it claimed the branch's increment and before the branch forked, which without that claim it leaves as committed", async (t) => {
  const env = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "STORYTREE_SESSION_ID"];
  const saved = Object.fromEntries(env.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const name of env) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });
  for (const name of env) delete process.env[name];
  process.env.STORYTREE_SESSION_ID = "me";

  await withLibrary(async (library) => {
    const role = await storyAuthor(library);

    const root = mkdtempSync(path.join(tmpdir(), "guidance-claimed-"));
    t.after(() => removeTemp(root));
    const ahead = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();
    const git = (date, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    git(ahead(0), "init", "-q", "-b", "main");
    for (const [file, text] of expectedFiles(await readRoles(library), CLAUDE_MD)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    git(ahead(0), "add", "-A");
    git(ahead(3600), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
    git(ahead(3600), "update-ref", "refs/remotes/origin/main", "HEAD");
    git(ahead(3600), "switch", "-q", "-c", "branch");

    const claimedAt = new Date(Date.now() - 60_000).toISOString();
    await library.editNote(role.id, { workflow: "Step one, earlier's. Step two. Step three." }, { actor: "session:earlier" });

    const file = ".claude/agents/story-author.md";
    const committed = readFileSync(path.join(root, file), "utf8");
    const said = [];
    const io = { log: (line) => said.push(line), error: (line) => said.push(line) };
    const build = async (predecessors, check = false) => {
      const roles = await readRoles(library);
      const expected = expectedFiles(roles, readFileSync(path.join(root, "CLAUDE.md"), "utf8"));
      return syncGuidance(expected, { root, check, judge: await judgeAgainst(root, library, roles, expected, predecessors), ...io });
    };

    assert.equal(await build(new Map()), 0, said.join("\n"));
    assert.equal(readFileSync(path.join(root, file), "utf8"), committed, "with no claim, the earlier session's edit is another editor's and left as committed");
    assert.match(said.join("\n"), /session:earlier/);

    const predecessors = new Map([["session:earlier", claimedAt]]);
    assert.equal(await build(predecessors), 0, said.join("\n"));
    const built = readFileSync(path.join(root, file), "utf8");
    assert.ok(built.includes("Step one, earlier's. Step two. Step three."), `the role file holds the earlier session's edit:\n${built}`);
    assert.equal(await build(predecessors, true), 0, `the check passes on the build:\n${said.join("\n")}`);
  });
});

function useHome(t, settings) {
  const home = mkdtempSync(path.join(tmpdir(), "guidance-home-"));
  t.after(() => removeTemp(home));
  const env = [["STORYTREE_HOME", home]];
  if (settings !== undefined) {
    const address = new URL(process.env.STORYTREE_TEST_PG_URL);
    const password = decodeURIComponent(address.password);
    address.password = "";
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: address.href } }));
    env.push(["PGPASSWORD", password]);
  }
  for (const [name, value] of env) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }
}

test("4.10 a claimed line appended to the activity log withLibrary hands its check is read back by claimedSessions through that same log as a session's claim, and the build module no longer opens a second connection of its own", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const mod = await import("./build-guidance.mjs");
  assert.equal(mod.openClaimLog, undefined, "the build opens no log of its own: withLibrary hands it one");
  useHome(t, "postgres");
  const { withLibrary: withStorytreeLibrary } = await reach(storytree, "@storytree/repo-checks/library-reach");
  const { forgetProjectActivity } = await reach(storytree, "@storytree/session-management");
  const project = `t-${randomBytes(4).toString("hex")}`;
  const owner = await connect({ url });
  t.after(async () => {
    await forgetProjectActivity(owner, project);
    await dropTestDatabases([`storytree_${project}`]);
    await owner.close();
  });
  await (await owner.openProject(project)).close();

  const repo = claimRepo(t, "claude/increment-0123456789ab-x", { project });
  const claims = await withStorytreeLibrary(async (library, { activityLog }) => {
    await (await activityLog()).append(project, { folder: storytree, session: "earlier", harness: "claude-code", source: "tool", kind: "claimed", increment: "increment_0123456789ab", reason: "driving it" });
    return mod.claimedSessions(repo.root, activityLog);
  }, "pnpm build:guidance", project);
  assert.deepEqual([...claims.keys()], ["session:earlier"]);
});

test("4.10 the build run as a script reads the earlier session's claim from the activity log of the library it reaches, so it writes the role file that session drifted after claiming the branch's increment", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const env = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID"];
  const saved = Object.fromEntries([...env, "STORYTREE_SESSION_ID"].map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of env) delete process.env[name];
  process.env.STORYTREE_SESSION_ID = "me";
  useHome(t, "postgres");
  const experiment = `t-${randomBytes(4).toString("hex")}`;
  const project = `x-${experiment}-map-off`;
  const settingsFile = path.join(process.env.STORYTREE_HOME, "settings.json");
  const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
  writeFileSync(settingsFile, JSON.stringify({ ...settings, experiment: { name: experiment, arm: "map-off" } }));
  const { openActivityLog, forgetProjectActivity } = await reach(storytree, "@storytree/session-management");

  const owner = await connect({ url });
  t.after(async () => {
    await forgetProjectActivity(owner, project);
    await dropTestDatabases([`storytree_${project}`]);
    await owner.close();
  });
  const library = await owner.openProject(project);
  t.after(() => library.close());
  const role = await storyAuthor(library);

  const root = mkdtempSync(path.join(tmpdir(), "guidance-script-"));
  t.after(() => removeTemp(root));
  const ahead = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();
  const git = (date, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  git(ahead(0), "init", "-q", "-b", "main");
  for (const [file, text] of expectedFiles(await readRoles(library), CLAUDE_MD)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  mkdirSync(path.join(root, ".storytree"));
  writeFileSync(path.join(root, ".storytree", "project.json"), JSON.stringify({ project }));
  git(ahead(0), "add", "-A");
  git(ahead(3600), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  git(ahead(3600), "update-ref", "refs/remotes/origin/main", "HEAD");
  git(ahead(3600), "switch", "-q", "-c", "claude/increment-0123456789ab-x");

  const log = await openActivityLog(owner);
  t.after(() => log.close());
  await log.append(project, { folder: root, session: "earlier", harness: "claude-code", source: "tool", kind: "claimed", increment: "increment_0123456789ab", reason: "driving it" }, { at: new Date(Date.now() - 60_000).toISOString() });
  await library.editNote(role.id, { workflow: "Step one, earlier's. Step two. Step three." }, { actor: "session:earlier" });

  const file = ".claude/agents/story-author.md";
  const committed = readFileSync(path.join(root, file), "utf8");
  const run = runScript("build-guidance.mjs", root);
  assert.ok(run.ok, run.said);
  const built = readFileSync(path.join(root, file), "utf8");
  assert.notEqual(built, committed);
  assert.ok(built.includes("Step one, earlier's. Step two. Step three."), `the role file holds the earlier session's edit:\n${built}`);
});

test("4.5 after the branch fast-forwards to a newer origin/main, this session's role edit made since the branch was created is still its own: the build writes it without the other session's, and the check then passes", async (t) => {
  const env = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "STORYTREE_SESSION_ID"];
  const saved = Object.fromEntries(env.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const name of env) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });
  for (const name of env) delete process.env[name];
  process.env.STORYTREE_SESSION_ID = "me";

  await withLibrary(async (library) => {
    const role = await storyAuthor(library);

    const root = mkdtempSync(path.join(tmpdir(), "guidance-ff-"));
    t.after(() => removeTemp(root));
    const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    const git = (date, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    const commit = (date, message) => git(date, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message);
    git(ago(0), "init", "-q", "-b", "main");
    for (const [file, text] of expectedFiles(await readRoles(library), CLAUDE_MD)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    git(ago(0), "add", "-A");
    commit(ago(3600), "base");
    git(ago(0), "update-ref", "refs/remotes/origin/main", "HEAD");
    git(ago(1800), "switch", "-q", "-c", "branch");

    await library.editNote(role.id, { workflow: "Step one, the sibling's. Step two. Step three." }, { actor: "session:sibling" });
    await library.editNote(role.id, { workflow: "Step one, the sibling's. Step two. Step three, mine." }, { actor: "session:me" });
    const editedAt = Math.max(...(await library.history({ id: role.id })).map(({ at }) => Date.parse(at)));
    const newer = new Date(Math.ceil(editedAt / 1000) * 1000 + 60_000).toISOString();

    git(newer, "switch", "-q", "main");
    writeFileSync(path.join(root, "README.md"), "another pull request's change\n");
    git(newer, "add", "README.md");
    commit(newer, "newer main");
    git(newer, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(newer, "switch", "-q", "branch");
    git(newer, "merge", "-q", "--ff-only", "origin/main");
    assert.equal(git(newer, "rev-parse", "HEAD"), git(newer, "rev-parse", "origin/main"), "the branch has fast-forwarded to the newer origin/main");

    const said = [];
    const io = { log: (line) => said.push(line), error: (line) => said.push(line) };
    const run = async (check) => {
      const roles = await ownRoles(root, library, await readRoles(library));
      const expected = expectedFiles(roles, readFileSync(path.join(root, "CLAUDE.md"), "utf8"));
      return syncGuidance(expected, { root, check, judge: await judgeAgainst(root, library, roles, expected), ...io });
    };
    const file = ".claude/agents/story-author.md";
    assert.equal(await run(false), 0, said.join("\n"));
    const built = readFileSync(path.join(root, file), "utf8");
    assert.ok(built.includes("Step one. Step two. Step three, mine."), `the role file holds this session's edit:\n${built}\n${said.join("\n")}`);
    assert.ok(!built.includes("the sibling's"), "and not the sibling's unlanded one");
    assert.equal(await run(true), 0, `the check passes on the build:\n${said.join("\n")}`);
  });
});

test("4.11 · this branch's linked-note edit that renders no change leaves CLAUDE.md and AGENTS.md to the sibling's drift", async (t) => {
  const env = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "STORYTREE_SESSION_ID"];
  const saved = Object.fromEntries(env.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const name of env) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });
  for (const name of env) delete process.env[name];
  process.env.STORYTREE_SESSION_ID = "me";

  await withRoles(async (baselineRoles, library) => {
    const role = baselineRoles.root;
    const reading = role.fields.context[0];
    const root = mkdtempSync(path.join(tmpdir(), "guidance-non-rendered-"));
    t.after(() => removeTemp(root));
    const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    const git = (date, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    git(ago(0), "init", "-q", "-b", "main");
    for (const [file, text] of expectedFiles(baselineRoles, CLAUDE_MD)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    git(ago(0), "add", "-A");
    git(ago(3600), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
    git(ago(0), "update-ref", "refs/remotes/origin/main", "HEAD");
    git(ago(0), "switch", "-q", "-c", "branch");

    const files = ["CLAUDE.md", "AGENTS.md"];
    const committed = new Map(files.map((file) => [file, readFileSync(path.join(root, file))]));
    await library.editNote(role.id, { workflow: "Workflow of Session orchestrator, rewritten by the sibling." }, { actor: "session:sibling" });
    await library.editNote(reading, { statement: "This non-rendered body was edited by this branch." }, { actor: "session:me" });

    const run = async (check) => {
      const said = [];
      const io = { log: (line) => said.push(line), error: (line) => said.push(line) };
      const roles = await ownRoles(root, library, await readRoles(library));
      const expected = expectedFiles(roles, readFileSync(path.join(root, "CLAUDE.md"), "utf8"));
      const code = syncGuidance(expected, { root, check, judge: await judgeAgainst(root, library, roles, expected), ...io });
      return { code, said: said.join("\n") };
    };

    const checked = await run(true);
    assert.equal(checked.code, 0, checked.said);
    assert.match(checked.said, /Not this branch's drift: another editor's library edit, not yet on origin\/main/);
    for (const file of files) assert.match(checked.said, new RegExp(`stale: ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, last edited by session:sibling`), `${file} is named as the sibling's unlanded drift:\n${checked.said}`);

    const built = await run(false);
    assert.equal(built.code, 0, built.said);
    for (const file of files) assert.ok(readFileSync(path.join(root, file)).equals(committed.get(file)), `${file} stays byte-identical to the committed baseline`);

    const rechecked = await run(true);
    assert.equal(rechecked.code, 0, rechecked.said);
  });
});

test("4.11 · without an expected CLAUDE.md, the empty-region fallback ignores a non-rendered note edit and keeps a role edit", () => {
  const file = ".claude/agents/story-author.md";
  const roles = rolesAt();
  const expected = new Map([[file, expectedFiles(roles, CLAUDE_MD).get(file)]]);
  const sibling = { ...AUTHOR, workflow: "Step one, the sibling's. Step two. Step three." };
  const writes = new Map([
    ["agent_author", historyOf("agent_author", "agent", [
      ["session:landed", "2026-10-12T09:00:00.000Z", AUTHOR],
      ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
    ])],
    ["principle_a", historyOf("principle_a", "principle", [
      ["session:landed", "2026-10-12T09:00:00.000Z", { title: "Principle A" }],
      ["session:me", "2026-10-12T12:00:00.000Z", { title: "Principle A", statement: "A body no role file renders." }],
    ])],
  ]);

  const judged = judgeDrift([{ file, problem: "stale" }], { sources: sourcesOf(roles), writes, me: "session:me", since: SINCE, branchChanged: new Set(), onMain: new Set(), roles, expected });
  assert.deepEqual(judged.own, []);
  assert.deepEqual(judged.others.map(({ file, editor }) => [file, editor.actor, editor.id]), [[file, "session:sibling", "agent_author"]]);
});

test("4.11 · a source edit whose before and after rendering cannot be compared stays named as the sibling's drift", () => {
  const file = ".claude/agents/story-author.md";
  const roles = rolesAt();
  const expected = new Map([["CLAUDE.md", "# no generated region\n"], [file, "committed\n"]]);
  const sibling = { ...AUTHOR, workflow: "Step one, the sibling's. Step two. Step three." };
  const writes = new Map([["agent_author", historyOf("agent_author", "agent", [
    ["session:landed", "2026-10-12T09:00:00.000Z", AUTHOR],
    ["session:sibling", "2026-10-12T11:00:00.000Z", sibling],
  ])]]);

  const judged = judgeDrift([{ file, problem: "stale" }], { sources: sourcesOf(roles), writes, me: "session:me", since: SINCE, branchChanged: new Set(), onMain: new Set(), roles, expected });
  assert.deepEqual(judged.own, []);
  assert.deepEqual(judged.others.map(({ file, editor }) => [file, editor.actor, editor.id]), [[file, "session:sibling", "agent_author"]]);
});

test("4.9 in a folder git cannot read, the roles are as the library holds them", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "guidance-no-git-"));
  t.after(() => removeTemp(root));
  writeFileSync(path.join(root, "CLAUDE.md"), CLAUDE_MD);
  const roles = rolesAt();
  const library = { history: async () => assert.fail("the library's history is not read when git cannot say when the branch forked") };
  assert.equal(await ownRoles(root, library, roles), roles);
});

test("4.9 the build writes a role two sessions edited with only this branch's edit, and the check then passes, read from git and the library", async (t) => {
  const env = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "STORYTREE_SESSION_ID"];
  const saved = Object.fromEntries(env.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const name of env) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });
  for (const name of env) delete process.env[name];
  process.env.STORYTREE_SESSION_ID = "me";

  await withLibrary(async (library) => {
    const role = await storyAuthor(library);

    const root = mkdtempSync(path.join(tmpdir(), "guidance-own-"));
    t.after(() => removeTemp(root));
    const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    const git = (date, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    git(ago(0), "init", "-q", "-b", "main");
    for (const [file, text] of expectedFiles(await readRoles(library), CLAUDE_MD)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    git(ago(0), "add", "-A");
    git(ago(3600), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
    git(ago(0), "update-ref", "refs/remotes/origin/main", "HEAD");
    git(ago(0), "switch", "-q", "-c", "branch");

    await library.editNote(role.id, { workflow: "Step one, the sibling's. Step two. Step three." }, { actor: "session:sibling" });
    await library.editNote(role.id, { workflow: "Step one, the sibling's. Step two. Step three, mine." }, { actor: "session:me" });

    const said = [];
    const io = { log: (line) => said.push(line), error: (line) => said.push(line) };
    const run = async (check) => {
      const roles = await ownRoles(root, library, await readRoles(library));
      const expected = expectedFiles(roles, readFileSync(path.join(root, "CLAUDE.md"), "utf8"));
      return syncGuidance(expected, { root, check, judge: await judgeAgainst(root, library, roles, expected), ...io });
    };
    const file = ".claude/agents/story-author.md";
    assert.equal(await run(false), 0, said.join("\n"));
    const built = readFileSync(path.join(root, file), "utf8");
    assert.ok(built.includes("Step one. Step two. Step three, mine."), `the role file holds this branch's edit:\n${built}`);
    assert.ok(!built.includes("the sibling's"), "and not the sibling's unlanded one");
    assert.equal(await run(true), 0, `the check passes on the build:\n${said.join("\n")}`);
  });
});

test("4.9 · the build writes a skill's files with only this session's edit when another edited a different field before the branch forked, unlanded, and this session also edited a role that links the skill; the check then passes", async (t) => {
  const env = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "STORYTREE_SESSION_ID"];
  const saved = Object.fromEntries(env.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const name of env) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });
  for (const name of env) delete process.env[name];
  process.env.STORYTREE_SESSION_ID = "me";

  await withLibrary(async (library) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() - 3_600_000 });
    const skill = await library.writeKnowledge("process", { title: "Question round", description: "d", statement: "s", trigger: "Trigger of the round.", steps: "1. Ask.", surfaces: "u", failureModes: "f", skill: "grill-me" });
    const role = await storyAuthor(library);
    await library.editNote(role.id, { context: [...role.fields.context, skill.id] }, { read: { context: role.fields.context } });

    const root = mkdtempSync(path.join(tmpdir(), "guidance-linked-skill-"));
    t.after(() => removeTemp(root));
    const git = (date, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    const base = expectedFiles(await readRoles(library), CLAUDE_MD);
    t.mock.timers.tick(1_800_000);
    await library.editNote(skill.id, { trigger: "Trigger of the round, the sibling's." }, { actor: "session:sibling" });
    t.mock.timers.reset();

    const forked = new Date(Date.now() - 900_000).toISOString();
    git(forked, "init", "-q", "-b", "main");
    for (const [file, text] of base) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    git(forked, "add", "-A");
    git(forked, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
    git(forked, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(forked, "switch", "-q", "-c", "branch");

    await library.editNote(skill.id, { steps: "1. Ask, mine." }, { actor: "session:me" });
    await library.editNote(role.id, { workflow: "Step one. Step two. Step three, mine." }, { actor: "session:me" });

    const said = [];
    const io = { log: (line) => said.push(line), error: (line) => said.push(line) };
    const run = async (check) => {
      const roles = await ownRoles(root, library, await readRoles(library));
      const expected = expectedFiles(roles, readFileSync(path.join(root, "CLAUDE.md"), "utf8"));
      return syncGuidance(expected, { root, check, judge: await judgeAgainst(root, library, roles, expected), ...io });
    };
    assert.equal(await run(false), 0, said.join("\n"));
    for (const file of [".claude/skills/grill-me/SKILL.md", ".agents/skills/grill-me/SKILL.md"]) {
      assert.equal(readFileSync(path.join(root, file), "utf8"), base.get(file).replace("1. Ask.", "1. Ask, mine."), `${file} holds only this session's edit:\n${said.join("\n")}`);
    }
    assert.equal(await run(true), 0, `the check passes on the build:\n${said.join("\n")}`);
  });
});

const SIBLINGS_LANDED = "Step one, the sibling's. Step two. Step three.";
const MINE = "Outcome of Story author, mine";
const ROLE_FILES = [".claude/agents/story-author.md", ".codex/agents/story-author.toml"];

function asSessionMe(t) {
  const env = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID"];
  const saved = Object.fromEntries([...env, "STORYTREE_SESSION_ID"].map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of env) delete process.env[name];
  process.env.STORYTREE_SESSION_ID = "me";
  useHome(t, "postgres");
  const experiment = `t-${randomBytes(4).toString("hex")}`;
  const settingsFile = path.join(process.env.STORYTREE_HOME, "settings.json");
  const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
  writeFileSync(settingsFile, JSON.stringify({ ...settings, experiment: { name: experiment, arm: "map-off" } }));
  return experiment;
}

async function midMerge(t, { ownEdit }) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const experiment = asSessionMe(t);
  const project = `x-${experiment}-map-off`;
  const { openActivityLog, forgetProjectActivity } = await reach(storytree, "@storytree/session-management");

  const owner = await connect({ url });
  let library;
  let log;
  t.after(async () => {
    await log?.close();
    await library?.close();
    await forgetProjectActivity(owner, project);
    await dropTestDatabases([`storytree_${project}`]);
    await owner.close();
  });
  library = await owner.openProject(project);
  log = await openActivityLog(owner);
  const role = await storyAuthor(library);

  const root = mkdtempSync(path.join(tmpdir(), "guidance-mid-merge-"));
  t.after(() => removeTemp(root));
  const ahead = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();
  const git = (date, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  const commit = (date, message) => {
    git(date, "add", "-A");
    git(date, "commit", "-qm", message);
  };

  git(ahead(-3600), "init", "-q", "-b", "main");
  const base = expectedFiles(await readRoles(library), CLAUDE_MD);
  for (const [file, text] of base) write(file, text);
  write(".storytree/project.json", JSON.stringify({ project }));
  commit(ahead(-3600), "base");
  git(ahead(0), "update-ref", "refs/remotes/origin/main", "HEAD");
  git(ahead(0), "switch", "-q", "-c", "claude/increment-0123456789ab-x");

  await library.editNote(role.id, { workflow: SIBLINGS_LANDED }, { actor: "session:sibling" });
  const sibling = "claude/increment-aaaaaaaaaaa1-222222";
  git(ahead(0), "switch", "-q", "-c", sibling, "main");
  for (const [file, text] of expectedFiles(await readRoles(library), CLAUDE_MD)) write(file, text);
  commit(ahead(0), "the sibling's build");
  git(ahead(0), "switch", "-q", "main");
  git(ahead(60), "merge", "-q", "--no-ff", "-m", `Merge pull request #2009 from storytree-ai/${sibling}`, sibling);
  git(ahead(60), "update-ref", "refs/remotes/origin/main", "HEAD");
  await log.append(project, { folder: root, session: "sibling", harness: "claude-code", source: "tool", kind: "claimed", increment: "increment_aaaaaaaaaaa1", reason: "driving it" });
  git(ahead(0), "switch", "-q", "claude/increment-0123456789ab-x");

  const before = new Map(ROLE_FILES.map((file) => [file, ownEdit ? base.get(file).replace("Outcome of Story author", MINE) : base.get(file)]));
  if (ownEdit) {
    await library.editNote(role.id, { outcome: MINE }, { actor: "session:me" });
    for (const [file, text] of before) write(file, text);
  } else write("README.md", "the branch's own work\n");
  commit(ahead(2), "the branch's work");

  const merge = () => {
    git(ahead(0), "merge", "-q", "--no-commit", "--no-ff", "origin/main");
    git(ahead(0), "rev-parse", "-q", "--verify", "MERGE_HEAD");
  };
  const putBack = (texts = before) => {
    const written = new Date(Date.now() + 5_000);
    for (const [file, text] of texts) {
      write(file, text);
      utimesSync(path.join(root, file), written, written);
    }
  };
  const thirdEdits = async () => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 10_000 });
    await library.editNote(role.id, { role: "Role of Story author, the third's" }, { actor: "session:third" });
    t.mock.timers.reset();
  };
  const stageOurs = () => {
    git(ahead(0), "checkout", "HEAD", "--", ...ROLE_FILES);
    assert.equal(git(ahead(0), "status", "--porcelain", "--", ...ROLE_FILES), "", "git status is empty for the role files");
  };
  const atOldBase = new Map(ROLE_FILES.map((file) => [file, base.get(file)]));
  return { root, atOldBase, merge, putBack, stageOurs, thirdEdits };
}

function assertCheckFails(root) {
  const check = runScript("build-guidance.mjs", root, "--check");
  assert.equal(check.ok, false, `the check fails files holding the text main replaced:\n${check.said}`);
  for (const file of ROLE_FILES) assert.ok(check.said.includes(`stale: ${file} (`), `${file} is this branch's own drift:\n${check.said}`);
}

test("4.14 · with a merge of origin/main uncommitted, the build keeps another session's role edit landed on main beside this branch's own edit of the same role, and the check then passes", async (t) => {
  const { root, merge } = await midMerge(t, { ownEdit: true });
  merge();
  const build = runScript("build-guidance.mjs", root);
  assert.ok(build.ok, build.said);
  for (const file of ROLE_FILES) {
    const built = readFileSync(path.join(root, file), "utf8");
    assert.ok(built.includes(SIBLINGS_LANDED), `${file} keeps the edit landed on main:\n${built}\n${build.said}`);
    assert.ok(built.includes(MINE), `${file} keeps this branch's own edit:\n${built}`);
  }
  const check = runScript("build-guidance.mjs", root, "--check");
  assert.ok(check.ok, check.said);
});

test("4.14 · with a merge of origin/main uncommitted, the check fails role files put back to this branch's own text from before the merge, which lacks the edit landed on main", async (t) => {
  const { root, merge, putBack } = await midMerge(t, { ownEdit: true });
  merge();
  putBack();
  assertCheckFails(root);
});

test("4.14 · with a merge of origin/main uncommitted, the check fails role files put back word for word to their text from before the merge, although a third session's unlanded edit is to the same role", async (t) => {
  const { root, merge, putBack, thirdEdits } = await midMerge(t, { ownEdit: false });
  await thirdEdits();
  merge();
  putBack();
  assertCheckFails(root);
});

test("4.14 · with a merge of origin/main uncommitted, the check fails role files resolved to this branch's own committed text and staged, which lacks the edit landed on main, although a third session has since made an unlanded edit to the same role", async (t) => {
  const { root, merge, stageOurs, thirdEdits } = await midMerge(t, { ownEdit: true });
  merge();
  stageOurs();
  await thirdEdits();
  assertCheckFails(root);
});

test("4.14 · with a merge of origin/main uncommitted, the check fails role files put back to their text at the old merge base, before this branch's own committed edit, although a third session has since made an unlanded edit to the same role", async (t) => {
  const { root, atOldBase, merge, putBack, thirdEdits } = await midMerge(t, { ownEdit: true });
  merge();
  putBack(atOldBase);
  await thirdEdits();
  assertCheckFails(root);
});

async function withLibrary(body) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const server = await connect({ url });
  try {
    const library = await server.openProject(name);
    try {
      await body(library);
    } finally {
      await library.close();
    }
  } finally {
    await server.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
}
