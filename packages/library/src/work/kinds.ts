import type { ReadingKind, WriteOptions } from "../records/index.js";
import { overtakenSaid } from "./in-flight/overtaken-said.js";
import type { OvertakingMethods } from "./in-flight/overtaking.js";
import type { VerbInputs } from "../verbs/verb.js";
import type { WorkInFlight } from "./in-flight/work-in-flight.js";
import { openQuestion } from "./questions/open-question.js";

declare module "../records/rules/story-kinds.js" {
  interface RankedRecordKinds {
    arc: true;
    increment: true;
  }
  interface PhraseRecordKinds {
    question: true;
  }
}

export const WORK_PLACE_INPUTS = {
  arc: { kind: "text", optional: true, describe: "The arc this write is about: it lands in the library holding that arc" },
  increment: { kind: "text", optional: true, describe: "The increment this write is about: it lands in the library holding that increment" },
} as const satisfies VerbInputs;

const adding = (to: string) => (stored: { readonly links?: readonly string[] | undefined }): { links: string[] } => ({ links: [...new Set([...(stored.links ?? []), to])] });

const RESEARCH = { kinds: ["research"], refusal: "an arc or increment links only research" } as const;

export const WORK_KINDS: readonly ReadingKind[] = [
  {
    kind: "arc",
    reading: {
      search: { ranked: true, field: "intent" },
      closes: {
        by: "members",
        says: "closed",
        members: { kind: "increment", field: "arc" },
        open: { kind: "question", field: "arc", value: "open" },
        date: "outcome.date",
        parked: { flag: "parked", until: "parkedUntil" },
      },
      linksTo: { ...RESEARCH, write: (library: WorkInFlight, id: string, to: string, writer?: WriteOptions) => library.editArc(id, adding(to), writer) },
      place: { noun: "arc" },
      open: { refused: (id) => `${id} is an arc: open a story, a capability, a contract, a question or an artifact.` },
    },
  },
  {
    kind: "increment",
    reading: {
      search: { ranked: true, field: "objective" },
      state: { field: "status", settled: ["closed"], readsAs: { ready: "proposal" } },
      closes: { by: "settled", says: "closed", mark: ["outcome.disposition", "outcome.date"] },
      linksTo: { ...RESEARCH, write: (library: WorkInFlight, id: string, to: string, writer?: WriteOptions) => library.editIncrement(id, adding(to), writer) },
      pointsAt: ["remedies"],
      place: { noun: "increment" },
      open: { refused: (id, projectFlag) => `${id} is an increment: read it with \`storytree library read ${id}${projectFlag}\`.` },
      naming: "capabilities",
      holding: async (library: WorkInFlight) => (await library.holds()).heldOn,
      readWith: async (library: OvertakingMethods, ids: readonly string[]) => new Map([...(await library.overtakenBy(ids))].map(([id, overtakings]) => [id, overtakings.map(overtakenSaid)])),
    },
  },
  {
    kind: "question",
    reading: {
      search: { ranked: false, field: "statement" },
      state: { field: "lifecycle", settled: ["settled"] },
      linksTo: { refusal: "a question links the evidence it cites", write: (library: WorkInFlight, id: string, to: string, writer?: WriteOptions) => library.editQuestion(id, adding(to), writer) },
      pointsAt: ["settledBy"],
      curated: { lapsed: (library: WorkInFlight, now?: Date) => library.lapsedQuestions(now) },
      open: { read: openQuestion },
    },
  },
  { kind: "prediction", reading: {} },
  { kind: "fyi", reading: { closes: { by: "replaced", says: "replaced", kinds: ["fyi", "question"], field: "replaces" } } },
];
