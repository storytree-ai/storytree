import { libraryNamed, type Reachable } from "../../verbs/named-library.js";

export type Reach<L> = { readonly project: string; readonly opened: L; readonly unopened?: undefined } | { readonly project: string; readonly opened?: undefined; readonly unopened: string };

export interface EveryReachable<L> extends Reachable<L> {
  reachAll(): Promise<readonly Reach<L>[]>;
}

export const PROJECTS_INPUT = {
  kind: "text",
  many: true,
  optional: true,
  describe: "Search these projects' libraries instead of this folder's (its factory's, or projects it builds), each result under its project; all for every one",
} as const;

export async function librariesNamed<L extends EveryReachable<L>>(library: L, projects: readonly string[] = []): Promise<Reach<L>[]> {
  if (projects.length === 0) return [{ project: library.name, opened: library }];
  const reached: Reach<L>[] = [];
  for (const project of new Set(projects)) {
    if (project === "all") reached.push({ project: library.name, opened: library }, ...(await library.reachAll()));
    else reached.push({ project, opened: await libraryNamed(library, project) });
  }
  return reached.filter((each, index) => reached.findIndex((other) => other.project === each.project) === index);
}

export function unopenedSaid(project: string, why: string): string {
  return `project ${project}: not read: it could not be opened from this computer: ${why}`;
}
