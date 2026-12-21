import assert from "node:assert/strict";
import { test } from "node:test";

import { MemoryTransactions, SchemaRecords } from "../../records/index.js";
import { LIBRARY_SCHEMA } from "../../project/index.js";
import { renderNote } from "./embedding.js";

test("14.17 · a check's embedded text holds its question, never the ids of the principles it enforces", async () => {
  const records = new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA);
  const check = await records.create("check", {
    title: "Tests pin behaviour",
    description: "Each test protects a behaviour.",
    question: "Would the test fail if the behaviour were removed?",
    enforces: ["principle_0123456789ab"],
  });

  const text = renderNote(check);

  assert.match(text, /Would the test fail if the behaviour were removed\?/);
  assert.doesNotMatch(text, /principle_0123456789ab/);
});

test("33.5 · an agent role's embedded text holds its role, never the names of its allowed tools", async () => {
  const records = new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA);
  const role = await records.create("agent", {
    title: "Explorer",
    description: "Reads the repository.",
    oneLine: "Sweeps the repo for an answer",
    role: "Read-only search subagent",
    outcome: "A short digest",
    context: ["term_0123456789ab"],
    tools: "Read and grep",
    workflow: "Search, then digest",
    allowedTools: ["Read", "mcp__storytree__search_notes"],
  } as never);

  const text = renderNote(role);

  assert.match(text, /Read-only search subagent/);
  assert.doesNotMatch(text, /mcp__storytree__search_notes/);
});

test("33.6 · an agent role's embedded text holds its role, never the names of its skills or its omit-CLAUDE.md flag", async () => {
  const records = new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA);
  const role = await records.create("agent", {
    title: "Explorer",
    description: "Reads the repository.",
    oneLine: "Sweeps the repo for an answer",
    role: "Read-only search subagent",
    outcome: "A short digest",
    context: ["term_0123456789ab"],
    tools: "Read and grep",
    workflow: "Search, then digest",
    skills: ["drive-and-capture-the-map"],
    omitClaudeMd: true,
  } as never);

  const text = renderNote(role);

  assert.match(text, /Read-only search subagent/);
  assert.doesNotMatch(text, /drive-and-capture-the-map/);
  assert.doesNotMatch(text, /omitClaudeMd/);
});
