export const CAPABILITY_JSON = "capability.json";

const folderOf = (file: string): string => {
  const at = file.lastIndexOf("/");
  return at < 0 ? "." : at === 0 ? "/" : file.slice(0, at);
};
const nameOf = (file: string): string => file.slice(file.lastIndexOf("/") + 1);
const within = (folder: string, name: string): string => (folder === "." ? name : folder === "/" ? `/${name}` : `${folder}/${name}`);
const below = (folder: string, file: string): string => (folder === "." ? file : file.slice(folder === "/" ? 1 : folder.length + 1));

export type CapabilityJson = { readonly capability?: string; readonly exceptions: Readonly<Record<string, string>> };

export type Home = { readonly title: string; readonly declaredIn: string };

export const isCapabilityJson = (file: string): boolean => nameOf(file.replaceAll("\\", "/")) === CAPABILITY_JSON;

export function capabilityJsonFrom(text: string): CapabilityJson | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const { capability, exceptions } = parsed as { capability?: unknown; exceptions?: unknown };
  const listed = typeof exceptions === "object" && exceptions !== null && !Array.isArray(exceptions)
    ? Object.fromEntries(Object.entries(exceptions).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    : {};
  return { ...(typeof capability === "string" ? { capability } : {}), exceptions: listed };
}

export function declarationsIn(files: readonly { readonly path: string; readonly text: string }[]): Map<string, CapabilityJson> {
  const declarations = new Map<string, CapabilityJson>();
  for (const file of files) {
    if (!isCapabilityJson(file.path)) continue;
    const declared = capabilityJsonFrom(file.text);
    if (declared !== undefined) declarations.set(folderOf(file.path), declared);
  }
  return declarations;
}

export function foldersAbove(file: string): string[] {
  const folders: string[] = [];
  for (let folder = folderOf(file); ; folder = folderOf(folder)) {
    folders.push(folder);
    if (nameOf(folder) === "src" || folder === folderOf(folder)) return folders;
  }
}

export function homeOf(file: string, declarationAt: (folder: string) => CapabilityJson | undefined): Home | undefined {
  let described: Home | undefined;
  let inherited: Home | undefined;
  for (const folder of foldersAbove(file)) {
    const declared = declarationAt(folder);
    if (declared === undefined) continue;
    const declaredIn = within(folder, CAPABILITY_JSON);
    const key = below(folder, file);
    if (Object.hasOwn(declared.exceptions, key)) return { title: declared.exceptions[key]!, declaredIn };
    const moduleKey = key.replace(/\.d\.(m?)ts$/, ".$1js");
    if (described === undefined && Object.hasOwn(declared.exceptions, moduleKey)) described = { title: declared.exceptions[moduleKey]!, declaredIn };
    if (inherited === undefined && declared.capability !== undefined) inherited = { title: declared.capability, declaredIn };
  }
  return described ?? inherited;
}

export const titleNumber = (title: string): number | undefined => {
  const match = /^\s*(\d+)\s*·/.exec(title);
  return match === null ? undefined : Number(match[1]);
};

const bareTitle = (title: string): string => title.replace(/^\s*\d+\s*·\s*/, "").toLowerCase();

export const sameTitle = (declared: string, own: string): boolean => bareTitle(declared).startsWith(bareTitle(own));
