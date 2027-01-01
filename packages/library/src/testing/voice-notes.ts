import { connect } from "../project/index.js";
import type { Transactions } from "../records/index.js";
import { testServerUrl } from "./pg.js";

export type NoteKind = "question" | "change" | "instruction" | "answer" | "decision" | "idea";

export async function keepVoiceNotes(transactions: Transactions, notes: Readonly<Record<string, NoteKind>>): Promise<void> {
  for (const [id, kind] of Object.entries(notes)) {
    await transactions.save({ id, type: "voice.note", version: 1, fields: { kind, session: "voice-test", text: `A note of kind ${kind}` } });
  }
}

export async function keepVoiceNotesIn(project: string, notes: Readonly<Record<string, NoteKind>>): Promise<void> {
  const storytree = await connect({ url: testServerUrl() });
  try {
    await keepVoiceNotes((await storytree.openProject(project)).transactions, notes);
  } finally {
    await storytree.close();
  }
}
