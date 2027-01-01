import type { ClosingStep, Library, SchemaRecord } from "@storytree/library";

export { checkMessageLinks, leaveReplaced } from "@storytree/library/message-links";
export { prepCurrent } from "@storytree/library/prep-mark";

const WORK_METHODS = [
  "addIncrement", "advanceIncrement", "returnIncrement", "closeIncrement", "correctIncrementClosure", "moveIncrement", "editIncrement", "pendChange", "pendChanges", "pendNew", "stalePending", "applyPending", "dropPending", "trimPending", "settleClosedPending", "openListing",
  "createArc", "editArc", "arcsFor", "parkArc", "unparkArc", "arcView", "arcViews", "boardArcs", "closedArcs", "arcMessages",
  "addWait", "removeWait", "waitHolds", "addWaitFor", "removeWaitFor", "waitsFor", "holds", "tellUntold", "investigateFlake",
  "raiseQuestion", "settleQuestion", "questions", "heldOnQuestion", "checkQuestion", "renewQuestion", "editQuestion", "linkNamedEvidence", "moveQuestion", "lapsedQuestions", "retireQuestion",
  "predictQuestion", "questionPrediction", "scoreQuestion", "prepQuestion", "questionDeviation", "retireQuestionByRule", "questionsRetiredByRule",
  "recordFyi", "unheardFyis", "fyisWith", "offeredFyis", "heldBackFyis", "nameFyiReason", "unplacedFyis", "fyisTouching", "markFyisHeard", "markFyisUnheard", "placeFyis",
  "overtakenBy", "workSurvey",
] as const satisfies readonly (keyof Library)[];

const LISTS = { listArcs: "arc", listIncrements: "increment", listQuestions: "question", listPredictions: "prediction", listFyis: "fyi" } as const;

type Lists = { readonly [Name in keyof typeof LISTS]: () => Promise<SchemaRecord<(typeof LISTS)[Name]>[]> };

type FrontDoor<Held> = Pick<Held, keyof Held & (typeof WORK_METHODS)[number]> & (Held extends Pick<Library, "list"> ? Lists : unknown);

type Handed = Record<string, ((...args: unknown[]) => unknown) | undefined>;

const doors = new WeakMap<object, object>();

export function workRecords<Held extends object>(library: Held): FrontDoor<Held> {
  let door = doors.get(library);
  if (door === undefined) doors.set(library, (door = frontDoorOf(library as Handed)));
  return door as FrontDoor<Held>;
}

function frontDoorOf(library: Handed): object {
  const offers = (name: string): boolean => name in library;
  return Object.fromEntries([
    ...WORK_METHODS.filter(offers).map((name) => [name, (...args: unknown[]) => library[name]!(...args)] as const),
    ...(offers("list") ? Object.entries(LISTS).map(([name, kind]) => [name, () => library["list"]!(kind)] as const) : []),
  ]);
}

export function isArc<Read extends { readonly type: string }>(record: Read | null | undefined): record is Read & SchemaRecord<"arc"> {
  return record?.type === "arc";
}

export function isIncrement<Read extends { readonly type: string }>(record: Read | null | undefined): record is Read & SchemaRecord<"increment"> {
  return record?.type === "increment";
}

export function isQuestion<Read extends { readonly type: string }>(record: Read | null | undefined): record is Read & SchemaRecord<"question"> {
  return record?.type === "question";
}

export function closingStep(step: Omit<ClosingStep, "step">): ClosingStep {
  return { step: "increment closed", ...step };
}
