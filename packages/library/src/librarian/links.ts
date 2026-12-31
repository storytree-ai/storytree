import type { Note, Related } from "../knowledge/index.js";
import { declaredKind, handedNoteKind, inProject, type SchemaRecord, type WriteOptions } from "../records/index.js";

import { allNotes, LibrarianRefusal, noteOf, referencesOf, typesOf, type Reference, type LibrarianLibrary } from "./notes.js";

export async function link(library: LibrarianLibrary, from: string, to: string, writer?: WriteOptions, why?: string): Promise<Note | SchemaRecord> {
  const record = await library.get(from);
  const linking = record === null ? undefined : declaredKind(record.type)?.reading?.linksTo;
  if (record !== null && linking !== undefined) {
    if (linking.kinds !== undefined) {
      const target = await library.get(to);
      if (target === null) throw new LibrarianRefusal(`there is no live record ${to}${inProject(library.name)}`);
      if (!linking.kinds.includes(target.type)) throw new LibrarianRefusal(`${linking.refusal}; ${to} is a ${target.type}`);
    }
    if (((record.fields as { readonly links?: readonly string[] }).links ?? []).includes(to)) return record;
    const linked = await linking.write(library, from, to, writer);
    if (linked === null) throw new LibrarianRefusal(`there is no live ${record.type} ${from}${inProject(library.name)}`);
    return linked;
  }
  const note = await noteOf(library, from);
  const target = await noteOf(library, to);
  const unlinked = handedNoteKind(note.type)?.note.unlinked;
  if (unlinked !== undefined) throw new LibrarianRefusal(`${unlinked} rests on nothing: a record of this kind carries no links`);
  if (note.type === "definition" && target.type !== "decision") {
    throw new LibrarianRefusal(`a definition rests only on a decision, the one that created its term; ${to} is a ${target.type}`);
  }
  if ((note.fields.links ?? []).includes(to)) return note;
  return library.inOneWrite(async () => {
    const stored = (await library.get(from)) as Note | null;
    if (stored?.fields.links?.includes(to) === true) return stored;
    const linked = await library.editNote(from, { links: [...(stored?.fields.links ?? []), to], ...(why === undefined ? {} : { justifications: { [to]: why } }) }, writer);
    if (linked === null) throw new LibrarianRefusal(`there is no live note ${from}${inProject(library.name)}`);
    return linked;
  }, writer);
}

export async function unrestedDecisions(library: LibrarianLibrary, read: Promise<readonly Note[]> | readonly Note[] = allNotes(library)): Promise<SchemaRecord<"decision">[]> {
  const notes = await read;
  const restedOn = new Set(notes.flatMap((note) => note.fields.links ?? []));
  const accepted = new Set((await library.decisions()).filter(({ status }) => status === "accepted").map(({ record }) => record.id));
  return notes.filter((note): note is SchemaRecord<"decision"> =>
    note.type === "decision" && note.fields.frontCoverOf === undefined && note.fields.wholeProject !== true && !restedOn.has(note.id) && accepted.has(note.id));
}

export async function unfiledDecisions(library: LibrarianLibrary, cursor: number, read: Promise<readonly Note[]> | readonly Note[] = allNotes(library)): Promise<SchemaRecord<"decision">[]> {
  const notes = await read;
  const written = new Set((await library.history({ since: cursor, types: ["decision"] })).map((change) => change.recordId));
  const accepted = new Set((await library.decisions()).filter(({ status }) => status === "accepted").map(({ record }) => record.id));
  return notes.filter((note): note is SchemaRecord<"decision"> =>
    note.type === "decision" && note.fields.frontCoverOf === undefined && note.fields.wholeProject !== true && written.has(note.id) && accepted.has(note.id));
}

export async function relatedUnlinked(library: LibrarianLibrary, cursor: number, read: Promise<readonly Note[]> | readonly Note[] = allNotes(library)): Promise<Related[]> {
  const notes = await read;
  const written = new Set((await library.history({ since: cursor, types: typesOf(notes) })).map((change) => change.recordId));
  return library.relatedEach(notes.filter((note) => written.has(note.id)).map((note) => note.id), { unlinked: true });
}

export type BrokenEdge = Reference;

export async function brokenEdges(library: LibrarianLibrary, read: Promise<readonly Note[]> | readonly Note[] = allNotes(library)): Promise<BrokenEdge[]> {
  const notes = await read;
  const live = new Set(notes.map((note) => note.id));
  const covers = notes.flatMap(frontCoverOf);
  const shelves = covers.length === 0 ? [] : [...(await library.list("story")), ...(await library.list("capability"))];
  const plan = new Set(shelves.map((node) => node.id));
  return [
    ...notes.flatMap(referencesOf).filter((reference) => !live.has(reference.to)),
    ...covers.filter((cover) => !plan.has(cover.to)),
  ];
}

function frontCoverOf(note: Note): BrokenEdge[] {
  return note.type === "decision" ? (note.fields.frontCoverOf ?? []).map((to) => ({ from: note.id, field: "frontCoverOf", to })) : [];
}
