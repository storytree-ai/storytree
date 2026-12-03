import { handedNoteKind, handedNoteKinds } from "../../records/index.js";
import type { KnowledgeKind } from "../schema.js";

export const ARTIFACT_KINDS: { readonly [K in KnowledgeKind]: { readonly name: string } } = {
  principle: { name: "Principle" },
  guardrail: { name: "Guardrail" },
  pattern: { name: "Pattern" },
  process: { name: "Process" },
  agent: { name: "Agent role" },
  techstack: { name: "Tech stack" },
  check: { name: "Quality control check" },
  research: { name: "Research" },
  experiment: { name: "Experiment" },
  escape: { name: "Escape pattern" },
  drill: { name: "Red-team drill" },
};

export const WRITTEN_KINDS: readonly KnowledgeKind[] = Object.keys(ARTIFACT_KINDS) as KnowledgeKind[];

export function handedNoteNames(): readonly string[] {
  return handedNoteKinds().map(({ kind }) => kind);
}

export function knowledgeKinds(): readonly string[] {
  return [...(Object.keys(ARTIFACT_KINDS) as KnowledgeKind[]), ...handedNoteNames()];
}

export function writtenKinds(): readonly string[] {
  return [...WRITTEN_KINDS, ...handedNoteKinds().filter(({ note }) => note.captured === undefined).map(({ kind }) => kind)];
}

const CORE: Readonly<Record<string, { readonly name: string }>> = ARTIFACT_KINDS;

export function artifactName(kind: string): string {
  return Object.hasOwn(CORE, kind) ? CORE[kind]!.name : handedNoteKinds().find((one) => one.kind === kind)?.note.name ?? kind;
}

export function capturedOf(kind: string): { readonly command: string; readonly tool: string } | undefined {
  return handedNoteKind(kind)?.note.captured;
}

export function capturedKinds(): readonly { readonly kind: string; readonly command: string; readonly tool: string }[] {
  return handedNoteKinds().flatMap(({ kind, note }) => (note.captured === undefined ? [] : [{ kind, ...note.captured }]));
}

export function historyKinds(): readonly string[] {
  return handedNoteKinds().filter(({ note }) => note.history === true).map(({ kind }) => kind);
}

export function stateOf(record: { readonly type: string; readonly fields: unknown }): string | undefined {
  const field = handedNoteKind(record.type)?.note.state?.field;
  const value = field === undefined ? undefined : (record.fields as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
}
