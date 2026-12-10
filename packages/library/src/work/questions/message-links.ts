import type { SchemaRecord } from "../../records/index.js";

const MESSAGE = /^(?:fyi_|question_|voice\.note_|feedback_)[0-9a-f]{12}$/;
const NOTE = /^(?:voice\.note_|feedback_)[0-9a-f]{12}$/;
const IN_PROJECT = /^(?:fyi|question)_/;

export interface MessageLinks {
  readonly replaces?: readonly string[] | undefined;
  readonly answers?: string | undefined;
}

export async function checkMessageLinks(records: { get(id: string): Promise<SchemaRecord | null> }, { replaces = [], answers }: MessageLinks): Promise<void> {
  const refuse = (id: string, why: string): never => {
    throw new RangeError(`${JSON.stringify(id)} ${why}; nothing was written`);
  };
  for (const id of replaces) {
    if (!MESSAGE.test(id)) refuse(id, "is no message's id (an FYI, question, voice note or feedback note)");
    if (IN_PROJECT.test(id) && (await records.get(id)) === null) refuse(id, "is no FYI or question in this project");
  }
  if (answers !== undefined && !NOTE.test(answers)) refuse(answers, "is no note's id (a voice note or feedback note)");
}
