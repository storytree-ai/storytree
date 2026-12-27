import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { Brief } from "../review/review.js";
import { wordsOf } from "./reworded.js";
import type { Weakening } from "./weakening.js";

const CONTRACT_NUMBER = /^\d+\.\d+(?![\d.])/;

export interface LibraryAmendment {
  readonly contract: string;
  readonly record: string;
  readonly story: string;
  readonly retired: boolean;
}

export interface Amendment {
  readonly plan: string;
  readonly folder: string;
  readonly contract: string;
  readonly retired: boolean;
  readonly line: number;
  readonly record?: string;
  readonly dependents?: readonly string[];
  readonly was?: string;
  readonly now?: string;
}

function contractsOf(text: string | undefined): Map<string, { title: string; says: string }> | undefined {
  const contracts = new Map<string, { title: string; says: string }>();
  if (text === undefined) return contracts;
  let plan: unknown;
  try {
    plan = JSON.parse(text);
  } catch {
    return undefined;
  }
  const capabilities = (plan as { capabilities?: unknown } | null)?.capabilities;
  for (const capability of Array.isArray(capabilities) ? capabilities : []) {
    const listed = (capability as { contracts?: unknown } | null)?.contracts;
    for (const { title, description, proof } of (Array.isArray(listed) ? listed : []) as { title?: unknown; description?: unknown; proof?: unknown }[]) {
      const number = typeof title === "string" ? CONTRACT_NUMBER.exec(title)?.[0] : undefined;
      if (number !== undefined) contracts.set(number, { title: title as string, says: JSON.stringify([title, description, proof]) });
    }
  }
  return contracts;
}

export function amendmentsOf(plan: string, before: string, after: string | undefined): Amendment[] {
  const old = contractsOf(before);
  const now = contractsOf(after);
  if (old === undefined || now === undefined) return [];
  return [...old].flatMap(([contract, { says }]) => {
    const kept = now.get(contract);
    if (kept?.says === says) return [];
    const line = kept === undefined ? 1 : after!.split("\n").findIndex((one) => one.includes(JSON.stringify(kept.title))) + 1 || 1;
    return [{ plan, folder: path.posix.dirname(plan), contract, retired: kept === undefined, line, was: says, ...(kept === undefined ? {} : { now: kept.says }) }];
  });
}

export function libraryAmendments(brief: Brief): LibraryAmendment[] {
  const storyOf = new Map((brief.capabilities ?? []).map(({ id, story }) => [id, story.id]));
  const amendment = (record: string, title: string, capability: string | undefined, retired: boolean): LibraryAmendment[] => {
    const contract = CONTRACT_NUMBER.exec(title)?.[0];
    const story = capability === undefined ? undefined : storyOf.get(capability);
    return contract === undefined || story === undefined ? [] : [{ contract, record, story, retired }];
  };
  return [
    ...brief.contracts.filter(({ pending, plugin }) => pending === true && plugin === undefined).flatMap(({ id, title, capability }) => amendment(id, title, capability, false)),
    ...(brief.retired ?? []).flatMap(({ id, title, capability }) => amendment(id, title, capability, true)),
  ];
}

function standInOf(root: string, folder: string, part: string): { story: unknown; held: ReadonlyMap<string, unknown> | undefined } {
  const read = (file: string): string | undefined => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return undefined;
    }
  };
  let story: unknown;
  try {
    story = (JSON.parse(read(`storytree/packages/${part}/package.json`)!) as { story?: unknown }).story;
  } catch {
    story = undefined;
  }
  return { story, held: contractsOf(read(`${folder}/plan.json`)) };
}

export function libraryAmendmentsIn(root: string, amended: readonly LibraryAmendment[]): Amendment[] {
  if (amended.length === 0) return [];
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    .split("\n").filter((file) => path.posix.basename(file) === "package.json" && !file.split("/").includes("node_modules"));
  const packages = [...new Set(files)].flatMap((file) => {
    try {
      const { story, name, dependencies, devDependencies, storytree } = JSON.parse(readFileSync(path.join(root, file), "utf8")) as { story?: unknown; name?: unknown; dependencies?: object; devDependencies?: object; storytree?: { for?: unknown } };
      const part = story === undefined ? storytree?.for : undefined;
      const stoodFor = typeof part === "string" ? standInOf(root, path.posix.dirname(file), part) : { story, held: undefined };
      return [{ file, ...stoodFor, name, depends: new Set([...Object.keys(dependencies ?? {}), ...Object.keys(devDependencies ?? {})]) }];
    } catch {
      return [];
    }
  });
  return packages.flatMap(({ file, story, held }) => amended.filter((one) => one.story === story && !held?.has(one.contract)).map(({ contract, record, retired }): Amendment => {
    const names = packages.filter((one) => one.story === story && typeof one.name === "string").map(({ name }) => name as string);
    const dependents = packages.filter(({ depends }) => names.some((name) => depends.has(name))).map((one) => path.posix.dirname(one.file));
    return { plan: file, folder: path.posix.dirname(file), contract, retired, line: 1, record, dependents };
  }));
}

const bare = (title: string): string => title.replace(/^(?:[a-z][a-z0-9-]*\s+)?\d+\.\d+(?![\d.])\s*·?\s*/, "").trim();

const prose = (list: readonly string[]): string => list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;

type Failed = ReadonlyMap<Weakening, readonly { title: string; contract?: string }[]>;
type Titles = Map<Amendment, { readonly tests: Map<string, string[]>; readonly sources: Weakening[] }>;

const replayed = "its origin/main version fails on the change's code";

const within = (folder: string, file: string): boolean => folder === "." || file.startsWith(`${folder}/`);

const amendmentOf = (amendments: readonly Amendment[], file: string, contract: string | undefined, replay = false): Amendment | undefined => contract === undefined ? undefined
  : amendments.find((one) => one.contract === contract && (within(one.folder, file) || (replay && one.record !== undefined && (one.dependents ?? []).some((folder) => within(folder, file)))));

function rewordedUnder(amendments: readonly Amendment[], { file, reworded }: Weakening): Amendment | undefined {
  if (reworded === undefined) return undefined;
  return amendments.find(({ folder, was, now }) => {
    if (was === undefined || now === undefined || !(folder === "." || file.startsWith(`${folder}/`))) return false;
    const old = new Set(wordsOf(was));
    const next = new Set(wordsOf(now));
    return reworded.lost.every((word) => old.has(word)) && reworded.added.every((word) => next.has(word)) && (reworded.lost.some((word) => !next.has(word)) || reworded.added.some((word) => !old.has(word)));
  });
}

const reshapedUnder = (amendments: readonly Amendment[], { reshaped, contract, file }: Weakening): Amendment | undefined => reshaped === undefined || contract === undefined ? undefined
  : amendments.find((one) => one.contract === contract && one.record !== undefined && (within(one.folder, file) || (one.dependents ?? []).some((folder) => within(folder, file))));

function fold(titles: Titles, amendment: Amendment, title: string, what: string, source: Weakening): void {
  const folded = titles.get(amendment) ?? { tests: new Map<string, string[]>(), sources: [] };
  const said = folded.tests.get(title) ?? [];
  if (!said.includes(what)) said.push(what);
  folded.tests.set(title, said);
  if (!folded.sources.includes(source)) folded.sources.push(source);
  titles.set(amendment, folded);
}

const saying = (one: Weakening): string => one.reshaped !== undefined ? `\`${one.reshaped.was}\` is re-pinned to \`${one.reshaped.now}\``
  : one.what.replace(`numbered test "${one.test}" `, "").replace(`test "${one.test}" `, "").replace(`"${one.test}" `, "");

function foldTrimmed(kept: Weakening[], amendments: readonly Amendment[], failed: Failed, deleted: ReadonlySet<string>, anchor: Amendment, titles: Titles): { kept: Weakening[]; named: ReadonlySet<string>; merged: boolean } {
  const named = new Set<string>();
  const trimmed = new Map<Weakening, string[]>();
  for (const one of kept) {
    const names = failed.has(one) ? undefined : one.names;
    if (names === undefined) continue;
    const gone = names.lost.filter((name) => deleted.has(name));
    const folds = one.kind === "re-pinned" ? gone.length > 0 && gone.length === names.lost.length && names.added.length === 0
      : (one.kind === "removed" || one.kind === "loosened") && gone.length > 0;
    if (folds) trimmed.set(one, gone);
  }
  const trimmedTitles = (file: string, title: string, contract: string | undefined): string[] => {
    const same = [...trimmed.keys()].filter((one) => one.file === file && (one.test === title || bare(one.test) === bare(title)));
    if (same.length > 0) return same.map(({ test }) => test);
    if (contract === undefined) return [];
    const under = kept.filter((one) => !failed.has(one) && one.file === file && one.contract === contract);
    return under.length > 0 && under.every((one) => trimmed.has(one)) ? under.map(({ test }) => test) : [];
  };
  const replays = new Map<Weakening, { under: Amendment | undefined; title: string; folded: string[] }[]>();
  for (const one of kept) {
    const failing = failed.get(one);
    if (failing === undefined || failing.length === 0) continue;
    const tests = failing.map(({ title, contract }) => ({ under: amendmentOf(amendments, one.file, contract), title, folded: trimmedTitles(one.file, title, contract) }));
    if (tests.every(({ under, folded }) => under !== undefined || folded.length > 0) && tests.some(({ folded }) => folded.length > 0)) replays.set(one, tests);
  }
  if (trimmed.size === 0 && replays.size === 0) return { kept, named, merged: false };
  for (const [one, gone] of trimmed) {
    fold(titles, anchor, one.test, saying(one), one);
    for (const name of gone) named.add(name);
  }
  for (const [source, tests] of replays) {
    for (const { under, title, folded } of tests) {
      if (folded.length > 0) folded.forEach((one) => fold(titles, anchor, one, replayed, source));
      else fold(titles, under!, title, replayed, source);
    }
  }
  return { kept: kept.filter((one) => !trimmed.has(one) && !replays.has(one)), named, merged: true };
}

export function foldAmended(weakenings: readonly Weakening[], amendments: readonly Amendment[], failed: Failed, deleted?: ReadonlySet<string>): Weakening[] {
  const titles: Titles = new Map();
  let kept = weakenings.filter((one) => {
    const failing = failed.get(one);
    if (failing === undefined) {
      const amendment = amendmentOf(amendments, one.file, one.contract) ?? rewordedUnder(amendments, one) ?? reshapedUnder(amendments, one);
      if (amendment !== undefined) fold(titles, amendment, one.test, saying(one), one);
      return amendment === undefined;
    }
    const under = failing.map(({ contract }) => amendmentOf(amendments, one.file, contract, true));
    if (under.length === 0 || under.some((amendment) => amendment === undefined || amendment.plan !== under[0]!.plan)) return true;
    failing.forEach(({ title }, at) => fold(titles, under[at]!, title, replayed, one));
    return false;
  });
  const anchor = amendments.find(({ retired }) => retired);
  let named: ReadonlySet<string> = new Set();
  let merged = false;
  if (anchor !== undefined && deleted !== undefined && deleted.size > 0) {
    ({ kept, named, merged } = foldTrimmed(kept, amendments, failed, deleted, anchor, titles));
  }
  const retired = [...new Set(amendments.filter((one) => one.retired).map(({ contract }) => contract))];
  return [
    ...kept,
    ...[...titles].map(([amendment, { tests, sources }]): Weakening => {
      const { plan, contract, line, record } = amendment;
      const names = merged && amendment === anchor && named.size > 0 ? [...named].sort() : undefined;
      const folding = merged && amendment === anchor && retired.length > 1;
      const where = record === undefined ? plan : "the library";
      const head = folding ? `contracts ${prose(retired)} are retired from ${where}, and the change weakens the tests under them`
        : `contract ${contract}${record === undefined ? "" : ` (${record})`} is ${amendment.retired ? "retired from" : "amended in"} ${where}, and the change weakens the tests under it`;
      return {
        file: plan, line, kind: "amended", test: contract, contract,
        what: `${head}: ${[...tests].map(([title, said]) => `"${title}" (${(said.includes(replayed) ? said.filter((what) => !what.startsWith("is deleted")) : said).join("; ")})`).join(", ")}${names === undefined ? "" : `; the change deletes the names ${names.map((name) => `\`${name}\``).join(", ")}`}`,
        folds: sources.map(({ file, kind, what, quotes }) => ({ file, kind, what, ...(quotes === undefined ? {} : { quotes }) })),
      };
    }),
  ].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
