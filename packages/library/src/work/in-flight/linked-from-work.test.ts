import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "../../door/commands/index.js";
import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function world(t: { after(fn: () => Promise<void>): void }) {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const toolOf = (name: string): Verb<VerbInputs, NoteToolContext> => NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === name)!;
  const base = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [] };
  const context: LibraryVerbContext = { ...base, testedNumbers: async () => ({ tested: [], untested: [] }) };
  const tools: NoteToolContext = { ...base, notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined };
  return { library, verbOf, toolOf, context, tools };
}

test("6.50 · library links, library read's \"Linked from:\" and the open tool's \"Linked from:\" list an increment and a question linking to a decision, each with no state", async (t) => {
  const { library, verbOf, toolOf, context, tools } = await world(t);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "D1. Queue. D2. Retry. D3. Bounce." });
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Queue the mail", objective: "Build it", body: "Red then green", links: [queue.id] });
  const question = await library.raiseQuestion({ arc: arc.id, title: "Which queue?", stakes: "Mail needs one.", statement: "Which?", context: "Two.", options: "Redis or Postgres.", links: [queue.id] });
  const linking = [increment, question];

  const listed = (await verbOf("links").act({ artifact: queue.id }, context, WORDS)).text;
  const listedLines = listed.split("\n");
  assert.equal(listedLines[0], `2 artifacts link to ${queue.id}:`, listed);
  for (const record of linking) assert.ok(listedLines.some((line) => line.startsWith(`  ${record.id}  [${record.type}]  `)), `library links lists the ${record.type}:\n${listed}`);

  const read = (await verbOf("read").act({ ids: [queue.id], linked: false, field: undefined }, context, WORDS)).text;
  const readLines = read.split("\n");
  assert.ok(readLines.includes("Linked from:"), `library read has a Linked from section:\n${read}`);
  const readFrom = readLines.slice(readLines.indexOf("Linked from:") + 1);
  for (const record of linking) assert.ok(readFrom.some((line) => line.startsWith(`  ${record.id}  [${record.type}]  `)), `library read lists the ${record.type} under Linked from:\n${read}`);

  const opened = await toolOf("open").act({ id: queue.id }, tools, WORDS);
  const openLines = opened.text.split("\n");
  assert.ok(openLines.includes("Linked from:"), `open has a Linked from section:\n${opened.text}`);
  const openFrom = openLines.slice(openLines.indexOf("Linked from:") + 1);
  for (const record of linking) assert.ok(openFrom.some((line) => line.includes(record.id)), `open lists the ${record.type} under Linked from:\n${opened.text}`);
  assert.deepEqual((opened.data as { linkedFrom: { id: string }[] }).linkedFrom.map(({ id }) => id).sort(), linking.map(({ id }) => id).sort());
  assert.ok(openFrom.some((line) => line.includes(`(${increment.id})`)), `and none of a kind that declares none:\n${opened.text}`);
  assert.deepEqual((opened.data as { linkedFrom: { id: string; state?: string }[] }).linkedFrom.map(({ id, state }) => [id, state]).sort(), linking.map(({ id }) => [id, undefined]).sort(), "and its data carries no state");
});

test("27.8 · linkingIn(id) returns the increment and the question whose stored links hold the id, whole and in id order", async (t) => {
  const { library: lib } = await world(t);
  const queue = await lib.recordDecision({ status: "accepted", title: "Mail by queue", text: "Send mail from a queue." });
  const arc = await lib.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await lib.addIncrement({ arc: arc.id, title: "Queue the mail", objective: "Build it", body: "Red then green", links: [queue.id] });
  const question = await lib.raiseQuestion({ arc: arc.id, title: "Which queue?", stakes: "Mail needs one.", statement: "Which?", context: "Two.", options: "Redis or Postgres.", links: [queue.id] });

  const expected = await Promise.all([increment.id, question.id].sort().map((id) => lib.get(id)));
  assert.deepEqual(await lib.linkingIn(queue.id), expected);
});
