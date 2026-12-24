import type { DeclaredCapabilities } from "../claims/edit-gate.js";

type Declaration = { capability?: string; exceptions?: Record<string, string> };

const declarationOf = (text: string | undefined): Declaration | undefined => {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as Declaration;
  } catch {
    return undefined;
  }
};

const entriesOf = (declaration: Declaration | undefined): Map<string, string> => new Map([...(declaration?.capability === undefined ? [] : [["", declaration.capability] as const]), ...Object.entries(declaration?.exceptions ?? {}).map(([key, title]) => [`exception:${key}`, title] as const)]);

export const declaredInTests: DeclaredCapabilities = async (_checkout, files, tree, readText, readBase?: (file: string) => string | undefined) => {
  const placed = new Map<string, string | readonly string[]>();
  for (const file of files) {
    const story = tree.stories.find(({ title, plugin }) => file.startsWith(`packages/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}/`) || (plugin !== undefined && (file.startsWith(`plugins/${plugin}/`) || file.startsWith(`factory/plugins/${plugin}/`))));
    if (story === undefined) continue;
    let text: string;
    try {
      text = readText(file);
    } catch {
      continue;
    }
    if (file.endsWith("/capability.json")) {
      const after = entriesOf(declarationOf(text));
      const before = readBase === undefined ? undefined : entriesOf(declarationOf(readBase(file)));
      const touched = before === undefined ? [...after.values()] : [...new Set([...before.keys(), ...after.keys()])].flatMap((key) => (before.get(key) === after.get(key) ? [] : [before.get(key), after.get(key)]));
      const ids = [...new Set(touched.flatMap((title) => story.capabilities.find((one) => one.title === title)?.id ?? []))];
      if (ids.length > 0) placed.set(file, ids);
      continue;
    }
    const number = /^\/\*\*[^\S\n]*\n\s*\*\s*Capability (\d+) ·/.exec(text)?.[1];
    const capability = story.capabilities.find(({ title }) => /^\s*(\d+)\s*·/.exec(title)?.[1] === number);
    if (number !== undefined && capability !== undefined) placed.set(file, capability.id);
  }
  return placed;
};
