import type { Library } from "@storytree/library";
import { inProject } from "@storytree/library/verbs";

import { runGit } from "../activity/git.js";
import { land, type ClaimContext } from "./claims.js";
import { capabilityNode, holderOf, titleOf } from "./refusals.js";

export interface Landing<Call> {
  unplaced(capability: string, call: Call): Promise<readonly string[]>;
  untested(capability: string, call: Call): Promise<{ readonly titles: readonly string[]; readonly seen: boolean; readonly unreadable?: { readonly languages: readonly string[]; readonly reads: readonly string[] } }>;
  next(capability: string, call: Call): Promise<readonly string[]>;
}

export interface LandingReply {
  readonly text: string;
  readonly data?: Record<string, unknown>;
  readonly refused?: boolean;
}

const listed = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

const GITHUB_REMOTE = /^(?:git@github\.com(?:-[\w.-]+)?:|ssh:\/\/git@github\.com(?:-[\w.-]+)?\/|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

export function remoteLandsByPullRequest(remote: string): boolean {
  return GITHUB_REMOTE.test(remote.trim());
}

export function landsByPullRequest(folder: string): boolean {
  try {
    return remoteLandsByPullRequest(runGit(["remote", "get-url", "origin"], { cwd: folder }));
  } catch {
    return false;
  }
}

export async function landingReply<Call>(landing: Landing<Call> | undefined, call: Call, context: ClaimContext, library: Library, capability: string): Promise<LandingReply> {
  const unplaced = (await landing?.unplaced(capability, call)) ?? [];
  if (unplaced.length > 0) {
    return {
      text: [`${await titleOf(library, capability)} is not landed: its story's package has ${unplaced.length === 1 ? "a source file" : `${unplaced.length} source files`} no numbered test reaches (ADR-0911 D4). Place each, then land again; your claim stays.`, ...unplaced.map((problem) => `- ${problem}`)].join("\n"),
      refused: true,
      data: { landed: false, unplaced },
    };
  }
  const { titles, seen, unreadable } = (await landing?.untested(capability, call).catch(() => undefined)) ?? { titles: [], seen: true };
  const untested = seen ? titles : [];
  const unchecked = seen ? [] : titles;
  const answer = await land(context, capability);
  if (answer.ok) {
    const next = (await landing?.next(capability, call)) ?? [];
    const gaps = untested.length === 0 ? [] : [
      `No numbered test in its story's package proves ${untested.length === 1 ? "this planned contract" : `these ${untested.length} planned contracts`}: write each one's test ("N.M · …"), or retire the contract if it is no longer wanted.`,
      ...untested.map((title) => `- ${title}`),
    ];
    const unseen = unchecked.length === 0 ? [] : unreadable !== undefined ? [
      `storytree cannot read this project's code: it is in ${listed(unreadable.languages)}, and the map reads ${listed(unreadable.reads)}, so ${unchecked.length === 1 ? "this planned contract was" : `these ${unchecked.length} planned contracts were`} not checked against its tests.`,
      ...unchecked.map((title) => `- ${title}`),
    ] : [
      `This checkout cannot see the tests of its story: it holds no package of that story's (no code here yet, or a story imported from a folder of its own), so ${unchecked.length === 1 ? "this planned contract was" : `these ${unchecked.length} planned contracts were`} not checked against them.`,
      ...unchecked.map((title) => `- ${title}`),
    ];
    const proposed = (await capabilityNode(library, capability))?.status === "proposed";
    const unbuilt = proposed ? [`Its card still reads proposed ("not built yet"): once you consider it built, call mark_built with capability ${capability}.`] : [];
    return {
      text: [`Landed ${await titleOf(library, capability)}. Your claim on it has ended.`, ...gaps, ...unseen, ...unbuilt, ...next.map((line) => `Next: ${line}`)].join("\n"),
      data: { landed: true, ...(proposed ? { proposed } : {}), ...(untested.length === 0 ? {} : { untested }), ...(unchecked.length === 0 ? {} : { unchecked }), ...(unchecked.length === 0 || unreadable === undefined ? {} : { unreadable: unreadable.languages }), ...(next.length === 0 ? {} : { next }) },
    };
  }
  return answer.refused === "held"
    ? { text: `${await titleOf(library, capability)} is held by ${holderOf(answer.holder)}; only its holder lands it.`, refused: true }
    : { text: `There is no capability ${capability}${inProject(library.name)}.`, refused: true };
}
