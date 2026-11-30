// Capability 8 · Code survey
import path from "node:path";

export const CAPABILITY_JSON = "capability.json";

export type CapabilityJson = { readonly capability?: string; readonly exceptions: Readonly<Record<string, string>> };

export type Home = { readonly title: string; readonly declaredIn: string };

export const isCapabilityJson = (file: string): boolean => path.posix.basename(file.replaceAll("\\", "/")) === CAPABILITY_JSON;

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
    if (declared !== undefined) declarations.set(path.posix.dirname(file.path), declared);
  }
  return declarations;
}

export function foldersAbove(file: string): string[] {
  const folders: string[] = [];
  for (let folder = path.posix.dirname(file); ; folder = path.posix.dirname(folder)) {
    folders.push(folder);
    if (path.posix.basename(folder) === "src" || folder === path.posix.dirname(folder)) return folders;
  }
}

export function homeOf(file: string, declarationAt: (folder: string) => CapabilityJson | undefined): Home | undefined {
  let inherited: Home | undefined;
  for (const folder of foldersAbove(file)) {
    const declared = declarationAt(folder);
    if (declared === undefined) continue;
    const declaredIn = path.posix.join(folder, CAPABILITY_JSON);
    const key = path.posix.relative(folder, file);
    if (Object.hasOwn(declared.exceptions, key)) return { title: declared.exceptions[key]!, declaredIn };
    if (inherited === undefined && declared.capability !== undefined) inherited = { title: declared.capability, declaredIn };
  }
  return inherited;
}

export const titleNumber = (title: string): number | undefined => {
  const match = /^\s*(\d+)\s*·/.exec(title);
  return match === null ? undefined : Number(match[1]);
};

const bareTitle = (title: string): string => title.replace(/^\s*\d+\s*·\s*/, "").toLowerCase();

export const sameTitle = (declared: string, own: string): boolean => bareTitle(declared).startsWith(bareTitle(own));
