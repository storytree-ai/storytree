import type { CapabilityWord } from "@storytree/forest-world/scene";
import type { StorySurvey } from "@storytree/library";

export type Explored = { readonly id: string; readonly title: string; readonly description?: string; readonly status: CapabilityWord; readonly parkedOn?: readonly unknown[]; readonly covers?: readonly string[] };

type Member = Explored & { readonly lines: number };

export type TopPart = { readonly id: string; readonly folder: string; readonly members: readonly Member[]; readonly within?: Readonly<Record<string, string>>; readonly root?: string; readonly loose?: readonly Member[] };

const TOP = "top:";

export const topId = (story: string, folder: string): string => `${TOP}${story}:${folder}`;

export const topCapability = (story: string, id: string): string => {
  const prefix = topId(story, "");
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
};

export const isTopPart = (id: string | undefined): boolean => id?.startsWith(TOP) === true;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function topParts(story: string, capabilities: readonly Explored[], survey: StorySurvey | undefined): TopPart[] {
  const files = survey?.files ?? [];
  const linesOf = (capability: string) => files.filter((file) => file.capability === capability).reduce((sum, file) => sum + file.lines, 0);
  const drawn = capabilities.flatMap((capability) => {
    const first = [...capability.covers ?? []].sort(byText)[0];
    const lines = linesOf(capability.id);
    return first === undefined || lines === 0 ? [] : [{ capability: { ...capability, lines }, path: first.split("/").filter((step) => step !== "" && step !== ".") }];
  });
  if (drawn.length < 2) return [];
  let shared = 0;
  while (drawn.every(({ path }) => path.length > shared + 1 && path[shared] === drawn[0]!.path[shared])) shared++;
  const byFolder = new Map<string, TopPart["members"][number][]>();
  for (const { capability, path } of drawn) {
    if (path.length <= shared + 1) continue;
    const folder = path[shared]!;
    byFolder.set(folder, [...byFolder.get(folder) ?? [], capability]);
  }
  return [...byFolder].filter(([, members]) => members.length >= 2).sort(([a], [b]) => byText(a, b))
    .map(([folder, members]) => ({ id: topId(story, folder), folder, members }));
}

export const insideOf = (top: TopPart): string[] => [...top.members.map(({ id }) => id), ...Object.keys(top.within ?? {})];

export function plannedTops(story: string, capabilities: readonly (Explored & { readonly parent?: string })[], survey: StorySurvey | undefined): TopPart[] {
  const files = survey?.files ?? [];
  const known = new Set(capabilities.map(({ id }) => id));
  const kids = new Map<string, (typeof capabilities)[number][]>();
  for (const capability of capabilities) if (capability.parent !== undefined && known.has(capability.parent)) kids.set(capability.parent, [...kids.get(capability.parent) ?? [], capability]);
  const subtree = (capability: (typeof capabilities)[number]): (typeof capabilities)[number][] => [capability, ...(kids.get(capability.id) ?? []).flatMap(subtree)];
  const own = (id: string) => Math.max(1, files.filter((file) => file.capability === id).reduce((sum, file) => sum + file.lines, 0));
  return capabilities.flatMap((root) => {
    const children = kids.get(root.id);
    if (children === undefined || (root.parent !== undefined && known.has(root.parent))) return [];
    const share = (capability: (typeof capabilities)[number]) => {
      const all = subtree(capability);
      const { status, parked } = rolledWord(all.map((each) => ({ ...each, lines: 0 })));
      const { parkedOn, ...rest } = capability;
      return { ...rest, status, lines: all.reduce((sum, { id }) => sum + own(id), 0), ...(parked === undefined ? {} : { parkedOn: parkedOn ?? [] }) };
    };
    const within = Object.fromEntries(children.flatMap((child) => subtree(child).slice(1).map(({ id }) => [id, child.id] as const)));
    const loose = files.filter((file) => file.capability === root.id).sort((a, b) => byText(a.path, b.path))
      .map(({ path, lines }): Member => ({ id: path, title: path.slice(path.lastIndexOf("/") + 1), status: root.status, ...(root.parkedOn === undefined ? {} : { parkedOn: root.parkedOn }), lines }));
    return [{ id: topId(story, root.id), folder: root.title, members: [{ ...root, lines: own(root.id) }, ...children.map(share)], within, root: root.id, loose }];
  });
}

export function rolledWord(members: TopPart["members"]): { status: CapabilityWord; parked?: true } {
  const live = members.filter(({ parkedOn }) => parkedOn === undefined);
  if (live.length === 0) return { status: "proposed", parked: true };
  if (live.some(({ status }) => status === "unhealthy")) return { status: "unhealthy" };
  if (live.some(({ status }) => status === "proposed")) return { status: "proposed" };
  if (live.some(({ status }) => status === "untested")) return { status: "untested" };
  return { status: "healthy" };
}
