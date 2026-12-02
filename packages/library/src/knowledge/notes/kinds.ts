import { handedNoteKinds } from "../../records/index.js";
import type { KnowledgeKind } from "../schema.js";

export const ARTIFACT_KINDS: { readonly [K in KnowledgeKind]: { readonly name: string; readonly captured?: { readonly command: string; readonly tool: string } } } = {
  principle: { name: "Principle" },
  guardrail: { name: "Guardrail" },
  pattern: { name: "Pattern" },
  process: { name: "Process" },
  agent: { name: "Agent role" },
  friction: { name: "Friction", captured: { command: "storytree friction new", tool: "record_friction" } },
  resteer: { name: "Re-steer", captured: { command: "storytree resteer new", tool: "record_resteer" } },
  techstack: { name: "Tech stack" },
  check: { name: "Quality control check" },
  research: { name: "Research" },
  experiment: { name: "Experiment" },
  escape: { name: "Escape pattern" },
  drill: { name: "Red-team drill" },
};

export const WRITTEN_KINDS: readonly KnowledgeKind[] = (Object.keys(ARTIFACT_KINDS) as KnowledgeKind[]).filter((kind) => ARTIFACT_KINDS[kind].captured === undefined);

export function handedNoteNames(): readonly string[] {
  return handedNoteKinds().map(({ kind }) => kind);
}

export function knowledgeKinds(): readonly string[] {
  return [...(Object.keys(ARTIFACT_KINDS) as KnowledgeKind[]), ...handedNoteNames()];
}

export function writtenKinds(): readonly string[] {
  return [...WRITTEN_KINDS, ...handedNoteNames()];
}

const CORE: Readonly<Record<string, { readonly name: string; readonly captured?: { readonly command: string; readonly tool: string } }>> = ARTIFACT_KINDS;

export function artifactName(kind: string): string {
  return Object.hasOwn(CORE, kind) ? CORE[kind]!.name : handedNoteKinds().find((one) => one.kind === kind)?.note.name ?? kind;
}

export function capturedOf(kind: string): { readonly command: string; readonly tool: string } | undefined {
  return Object.hasOwn(CORE, kind) ? CORE[kind]!.captured : undefined;
}
