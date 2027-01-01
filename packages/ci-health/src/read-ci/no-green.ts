import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { contractHealth } from "@storytree/contract-health";
import type { Library } from "@storytree/library";
import { workRecords } from "@storytree/work-records";
import type { GitHub } from "./read-ci.js";

export type Plan = Awaited<ReturnType<ReturnType<typeof contractHealth<Library>>["projectTree"]>>;

export type Looked = {
  name: string;
  identity: string;
  repository: string;
  read: number | undefined;
  failure: string | undefined;
  threw: boolean;
  opened: () => boolean;
  library: () => Promise<Library>;
  plan: () => Promise<Plan>;
};

type Kept = number | "reported";

const A_DAY_MS = 24 * 60 * 60 * 1000;
const RUNS_LOOKED_AT = 20;

export function plannedContracts(plan: Plan) {
  return plan.stories.flatMap(({ capabilities, edges = [] }) => [...capabilities, ...edges].flatMap(({ contracts }) => contracts));
}

function hasGreenPart(plan: Plan): boolean {
  return plan.stories.some(({ capabilities }) => capabilities.some(({ status }) => status === "healthy"));
}

async function oldGreenRun(github: GitHub, repository: string, now: Date): Promise<string | undefined> {
  const branch: string = (await github.json(`repos/${repository}`)).default_branch;
  const cutoff = now.getTime() - A_DAY_MS;
  const created = `<=${new Date(cutoff).toISOString().replace(/\.\d+Z$/, "Z")}`;
  const query = new URLSearchParams({ branch, event: "push", status: "success", created, per_page: String(RUNS_LOOKED_AT) });
  let runs: { updated_at: string; html_url: string }[];
  try {
    runs = (await github.json(`repos/${repository}/actions/workflows/storytree.yml/runs?${query}`)).workflow_runs ?? [];
  } catch (error) {
    if (/\bHTTP 404\b/.test(error instanceof Error ? error.message : String(error))) return;
    throw error;
  }
  return runs.find(({ updated_at }) => Date.parse(updated_at) <= cutoff)?.html_url;
}

function wording(name: string, plan: Plan, read: boolean, failure: string | undefined): { title: string; what: string } {
  const verdicts = plannedContracts(plan).map(({ health }) => health.verified);
  const passing = verdicts.filter(({ state }) => state === "passing").length;
  const failing = verdicts.filter(({ state }) => state === "failing").length;
  const counts = `Planned contracts: ${verdicts.length}, of which ${passing} passing, ${failing} failing and ${verdicts.length - passing - failing} with no verdict.`;
  const seen = `A main run of its CI passed more than a day ago, yet no part of ${name} is green.`;
  if (!read) return {
    title: `${name}: its CI was not read, so nothing shows green`,
    what: `${seen} No run has been read into its plan. ${counts} Check next that the project-ci service can reach this repository and that its checkout can fetch the tested commit. The last try said: ${failure?.trim() ?? "nothing"}`,
  };
  if (!verdicts.some(({ state, skip }) => state !== "not-checked" || skip !== undefined)) return {
    title: `${name}: no test matched its planned contracts`,
    what: `${seen} The run was read, but none of the planned contracts has a verdict from a test. ${counts} Check next that each test's title carries its contract's number and that the CI log prints each test's result.`,
  };
  return {
    title: `${name}: no part of it is finished`,
    what: `${seen} Its tests matched planned contracts, but every part still has a contract that is not passing. ${counts} Check next which contracts of one part fail or lack a test, and finish that part first.`,
  };
}

export async function noGreenReports({ state, github, now }: { state: string; github: GitHub; now: () => Date }): Promise<(looked: Looked) => Promise<void>> {
  const { dir, name: stem, ext } = path.parse(state);
  const file = path.join(dir, `${stem}-green${ext}`);
  const kept = new Map<string, Kept>(await readFile(file, "utf8").then((text) => Object.entries<Kept>(JSON.parse(text))).catch(() => []));

  const keep = async (identity: string, mark: Kept | undefined): Promise<void> => {
    if (kept.get(identity) === mark) return;
    if (mark === undefined) kept.delete(identity);
    else kept.set(identity, mark);
    await writeFile(file, JSON.stringify(Object.fromEntries(kept)));
  };

  const dueRun = async ({ identity, repository, read, opened, plan }: Looked): Promise<string | undefined> => {
    const mark = kept.get(identity);
    if (read !== undefined && mark === read) return;
    if (opened() || mark === "reported") {
      if (hasGreenPart(await plan())) {
        await keep(identity, read);
        return;
      }
      if (mark === "reported") return;
    }
    const run = await oldGreenRun(github, repository, now());
    if (run === undefined) return;
    const found = await plan();
    if (hasGreenPart(found)) {
      await keep(identity, read);
      return;
    }
    return plannedContracts(found).length === 0 ? undefined : run;
  };

  return async (looked) => {
    const run = await dueRun(looked).catch((error: unknown) => {
      if (!looked.threw) throw error;
      return undefined;
    });
    if (run === undefined) return;
    const said = wording(looked.name, await looked.plan(), looked.read !== undefined, looked.failure);
    await workRecords(await looked.library()).recordFyi({ ...said, about: run, by: "the project-ci reader", reason: "broken" });
    await keep(looked.identity, "reported");
  };
}
