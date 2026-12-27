import { argsOf, escapeRegExp, loopEnd, mask } from "./scan.js";

const PLAYWRIGHT = /(?<![\w$.])import\s[^;]*?from\s*(["'])(?:playwright|playwright-core|@playwright\/test)\1/g;
const LAUNCH_HERE = /(?<![\w$.])(?:chromium|firefox|webkit)\s*\.\s*(?:launch|launchServer|launchPersistentContext)\s*\(/;
const LAUNCH = /(?<![\w$.])(?:chromium|firefox|webkit)\s*\.\s*(?:launch|launchServer|launchPersistentContext)\s*\(/g;

export interface ImportedModule {
  readonly spec: string;
  readonly text: string;
}

export function unboundedBrowserLaunches(text: string, imported: readonly ImportedModule[]): number[] {
  const code = mask(text);
  const lineAt = (index: number) => text.slice(0, index).split("\n").length;
  const launches = importsPlaywright(text) ? [...code.matchAll(LAUNCH)].map((head) => lineAt(head.index)) : [];
  for (const [local, spec] of importedNames(text)) {
    if (!imported.some((module) => module.spec === spec && launchingExports(module.text).has(local.imported))) continue;
    for (const call of code.matchAll(new RegExp(`(?<![\\w$.])${escapeRegExp(local.name)}\\s*\\(`, "g"))) launches.push(lineAt(call.index));
  }
  if (launches.length === 0 || [text, ...imported.map((module) => module.text)].some(forcesExit)) return [];
  return [...new Set(launches)].sort((a, b) => a - b);
}

export function relativeImports(text: string): string[] {
  const code = mask(text);
  return [...text.matchAll(/(?<![\w$.])(?:import|export)\s[^;]*?from\s*(["'])(\.{1,2}\/[^"']*)\1/g)].filter((head) => code.startsWith(head[0].slice(0, 6), head.index)).map((head) => head[2]!);
}

function forcesExit(text: string): boolean {
  const code = mask(text);
  return [...code.matchAll(/(?<![\w$.])setTimeout\s*\(/g)].some((head) => {
    const first = argsOf(code, head.index + head[0].length - 1)?.args[0];
    return first !== undefined && /(?<![\w$.])process\s*\.\s*exit\s*\(/.test(code.slice(...first));
  });
}

function importsPlaywright(text: string): boolean {
  const code = mask(text);
  return [...text.matchAll(PLAYWRIGHT)].some((head) => code.startsWith("import", head.index));
}

function importedNames(text: string): [{ imported: string; name: string }, string][] {
  const code = mask(text);
  const found: [{ imported: string; name: string }, string][] = [];
  for (const head of text.matchAll(/(?<![\w$.])import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*(["'])(\.{1,2}\/[^"']*)\2/g)) {
    if (!code.startsWith("import", head.index)) continue;
    for (const entry of head[1]!.split(",")) {
      const named = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(entry);
      if (named !== null && named[1] !== "type") found.push([{ imported: named[1]!, name: named[2] ?? named[1]! }, head[3]!]);
    }
  }
  return found;
}

function launchingExports(text: string): Set<string> {
  if (!importsPlaywright(text)) return new Set();
  const code = mask(text);
  const bodies = new Map<string, string>();
  const exported = new Set<string>();
  for (const head of code.matchAll(/(?<![\w$.])(export\s+)?(?:(?:async\s+)?function\s*(?:\*\s*)?([\w$]+)|const\s+([\w$]+)\s*=(?=\s*(?:async\b|function\b|\(|[\w$]+\s*=>)))/g)) {
    const name = (head[2] ?? head[3])!;
    bodies.set(name, code.slice(head.index, loopEnd(code, head.index + head[0].length)));
    if (head[1] !== undefined) exported.add(name);
  }
  const launching = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, body] of bodies) {
      if (launching.has(name) || !(LAUNCH_HERE.test(body) || [...launching].some((callee) => callsFunction(body, callee)))) continue;
      launching.add(name);
      grew = true;
    }
  }
  return new Set([...exported].filter((name) => launching.has(name)));
}

function callsFunction(code: string, name: string): boolean {
  return new RegExp(`(?<![\\w$.])${escapeRegExp(name)}\\s*\\(`).test(code);
}
