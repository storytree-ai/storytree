import type { Library, WriteOptions } from "@storytree/library";
import { packageFolders } from "@storytree/map/package-of";
import { workRecords } from "@storytree/work-records";

import { countingName, type PlanTree } from "../verdicts/verdicts.js";

type FlakeSeen = Parameters<ReturnType<typeof workRecords<Library>>["investigateFlake"]>[0];

export type FlakyTest = Omit<FlakeSeen, "story" | "of" | "contract"> & { readonly unit?: string };

export function placeOf(tree: PlanTree, { unit }: Pick<FlakyTest, "unit">, test: string): Pick<FlakeSeen, "story" | "of" | "contract"> {
  const folder = unit === undefined ? undefined : unit.replace(/^\.\/|\/$/g, "");
  const story = folder === undefined ? undefined : tree.stories.find((one) => packageFolders(one).includes(folder)
    || (one.mapped?.folders ?? []).some((mapped) => mapped.replace(/^\.\/?|\/$/g, "") === folder));
  if (story === undefined) return { of: folder ?? "unplaced" };
  const number = countingName(test.split(" › "))?.number ?? /(?:^|\s)(\d+\.\d+)(?:\s|$)/.exec(test)?.[1];
  const contract = number === undefined ? undefined
    : [...story.capabilities, ...(story.edges ?? [])].flatMap((part) => part.contracts).find(({ title }) => title.startsWith(`${number} · `));
  return { story: story.id, ...(contract === undefined ? {} : { contract: contract.id }) };
}

export async function investigateFlakyTest(library: Library, { unit, ...flake }: FlakyTest, write: WriteOptions = {}): Promise<string | undefined> {
  return workRecords(library).investigateFlake({ ...flake, ...placeOf(await library.projectTree(), { ...(unit === undefined ? {} : { unit }) }, flake.test) }, write);
}
