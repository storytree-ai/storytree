import assert from "node:assert/strict";
import { test } from "node:test";

import { NOTE_TOOLS, type NoteToolContext } from "../../door/commands/index.js";
import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, type DoorWords } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("6.43 · The open tool reads a question with an Evidence line naming each record it links by title, after Holding, or as no longer live once retired, and none when it links nothing", async (t) => {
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
  const open = NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === "open")!;
  const context: NoteToolContext = {
    library, project, session: "lane", folder: process.cwd(), writer: { actor: "session:lane" },
    claims: async () => [],
    notesRead: async () => [],
    recordReads: async () => undefined,
    presenterOf: async () => undefined,
  };
  const arc = await library.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const research = await library.recordDecision({ status: "accepted", title: "Mailgun's API is the simplest", text: "Measured." });
  const ask = { arc: arc.id, title: "Which mailer?", stakes: "s", statement: "q", context: "c", options: "o" };
  const question = await library.raiseQuestion({ ...ask, links: [research.id] });
  const increment = await library.addIncrement({ arc: arc.id, title: "Email form", objective: "Build it", body: "Steps.", heldOn: [question.id] });

  const opened = await open.act({ id: question.id }, context, WORDS);
  assert.match(opened.text, new RegExp(`Holding: ${increment.id}\\nEvidence: Mailgun's API is the simplest \\[${research.id}\\]$`));
  const plain = await library.raiseQuestion(ask);
  assert.doesNotMatch((await open.act({ id: plain.id }, context, WORDS)).text, /Evidence/);
  await library.retire(research.id, "overtaken");
  assert.match((await open.act({ id: question.id }, context, WORDS)).text, new RegExp(`Evidence: ${research.id} \\(no longer live\\)$`), "a link whose record was retired says so");
});
