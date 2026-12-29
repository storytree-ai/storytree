import { isTestCode } from "@storytree/session-management";
import { workRecords } from "@storytree/work-records";

export const REVIEW_LEDGER = "storytree-quality";

const SLICES = ["code", "test"];

export function touchedSlices(files) {
  const tests = files.some((file) => isTestCode(file));
  const code = files.some((file) => !isTestCode(file));
  return SLICES.filter((slice) => (slice === "test" ? tests : code));
}

export async function handedContracts(library, increment) {
  const own = new Set((await library.get(increment))?.fields.links ?? []);
  const handed = new Set();
  for (const other of await workRecords(library).listIncrements()) {
    if (other.id === increment || other.fields.status === "closed") continue;
    const links = other.fields.links ?? [];
    if (!links.includes(increment) && !own.has(other.id)) continue;
    for (const link of links) if (!own.has(link)) handed.add(link);
  }
  return handed;
}

function sliceOf(change) {
  return change.endsWith("/code") ? "code" : change.endsWith("/test") ? "test" : change.endsWith("/plan") ? "plan" : "whole";
}

export async function reviewVerdict(ledger, { project, increment, touched, handed }) {
  const changes = [increment, `${increment}/code`, `${increment}/test`, `${increment}/plan`];
  const { rows: hits } = await ledger.query(
    "SELECT id, change, check_id, file, line, found FROM quality_hits WHERE project = $1 AND change = ANY($2) AND (answer IS NULL OR (answer = 'rejected' AND NOT accepted)) ORDER BY id",
    [project, changes],
  );
  const standing = hits
    .filter(({ check_id: check, found }) => check !== "covering-test" || !handed.has(/^contract (\S+) /.exec(found)?.[1]))
    .map(({ id, change, check_id: check, file, line, found }) => ({ id, slice: sliceOf(change), check, file, line, found }));
  const { rows: taken } = await ledger.query(
    "SELECT DISTINCT change FROM quality_briefs WHERE project = $1 AND change = ANY($2) AND taken_at IS NOT NULL",
    [project, changes],
  );
  const reviewed = new Set(taken.map(({ change }) => change));
  const unreviewed = touched.filter((slice) => !reviewed.has(increment) && !reviewed.has(`${increment}/${slice}`));
  return { standing, unreviewed };
}

export function reviewProblems(increment, { standing, unreviewed }) {
  return [
    ...standing.map(({ id, slice, check, file, line, found }) => `finding ${id} stands in ${increment}'s ${slice} review (${check}, ${file}:${line}): ${found}`),
    ...unreviewed.map((slice) => `${increment}'s ${slice} slice changed but no review of it was taken: run \`storytree quality brief ${increment} --slice ${slice}\` and take its review`),
  ];
}
