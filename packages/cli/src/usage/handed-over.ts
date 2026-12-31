import type { Library } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

import { BARS, type Candidate } from "./learn.js";
import type { LearnerWorld } from "./learner.js";

type Increment = Awaited<ReturnType<ReturnType<typeof workRecords<Library>>["listIncrements"]>>[number];

const DAY_MS = 24 * 60 * 60 * 1000;

export function reviewTitle(group: string): string {
  return `Review the unused verbs in ${group}`;
}

function questionTitle(group: string): string {
  return `Cut, keep or merge the unused verbs in ${group}?`;
}

export function namesOf({ command, tool }: Candidate): string[] {
  return [command, tool].filter((name) => name !== undefined);
}

function namedIn(statement: string): ReadonlySet<string> {
  return new Set(statement.replace(/\.$/, "").split(/\? |; /).flatMap((part) => part.replace(/ \(.*$/, "").split(" / ")));
}

function stillCovers({ fields }: Increment, days: number, now: Date): boolean {
  if (fields.status !== "closed") return true;
  const closingDay = Date.parse(fields.outcome!.date.slice(0, 10));
  return now.getTime() < closingDay + (days + 1) * DAY_MS;
}

export async function handedOver(world: LearnerWorld): Promise<(group: string, verbs: readonly Candidate[]) => Candidate[]> {
  const view = await workRecords(world.library).arcView(world.arcs.cuts);
  const increments = view?.increments ?? [];
  const questions = view?.questions ?? [];
  return (group, verbs) => {
    const asked = questions.filter(({ fields }) => fields.title === questionTitle(group)).map(({ fields }) => namedIn(fields.statement));
    const reviews = increments.filter(({ fields }) => fields.title === reviewTitle(group));
    return verbs.filter((verb) => {
      const names = namesOf(verb);
      if (asked.some((named) => names.some((name) => named.has(name)))) return false;
      return !reviews.some((review) => names.some((name) => review.fields.objective.includes(`\`${name}\``)) && stillCovers(review, verb.days ?? BARS.days, world.now));
    });
  };
}
