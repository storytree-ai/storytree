import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import type { Library } from "@storytree/library";
import { PACKAGE_ROOTS } from "@storytree/map/package-of";
import { readNodeTwins } from "@storytree/map/twins";

import { checks as liveChecks } from "../checks/checks.js";
import { stillAsked } from "../graduation/graduation.js";
import { incrementOf } from "../ledger/ledger.js";
import { saveBrief, type BriefSource } from "./review-brief.js";
import { boundRefusal, earlierHits, landedWaits, panelState, toJudge, unansweredRefusal, unverifiedIn } from "./loop.js";
import { briefedContract, byTitle, leftOutRules, linkedFields, listCapabilities, namedContracts } from "./review-contracts.js";
import { PLAN_CHECKS, PLAN_PACKAGE, rulesCheck } from "./review-returns.js";
import type { Brief, PlanRecord } from "./review-types.js";
import { wordLines, wordsLive } from "./review-words.js";

interface IncrementFields {
  readonly arc: string;
  readonly title: string;
  readonly objective: string;
  readonly body: string;
  readonly status?: string;
  readonly rules?: string;
  readonly leavesOut?: string[];
  readonly noneNeeded?: string;
  readonly links?: string[];
  readonly waits?: { on: string; reason: string }[];
  readonly waitsFor?: { releaser: string; note: string }[];
}

const titleOf = (record: Awaited<ReturnType<Library["get"]>>): string | undefined => (record?.fields as { title?: string } | undefined)?.title;

const NAMED_FOLDER = new RegExp(`(?:${PACKAGE_ROOTS.join("|")})/[\\w.-]+(?=/)`, "g");

function touchedNodes(folder: string, stories: ReadonlySet<string>, body: string): string[] {
  if (folder === "") return [];
  const present = PACKAGE_ROOTS.flatMap((root) => (existsSync(join(folder, root)) ? readdirSync(join(folder, root)).map((node) => `${root}/${node}`) : []));
  const owned = present.filter((node) => {
    try {
      return stories.has((JSON.parse(readFileSync(join(folder, node, "package.json"), "utf8")) as { story?: string }).story ?? "");
    } catch {
      return false;
    }
  });
  const named = [...body.matchAll(NAMED_FOLDER)].map((match) => match[0]).filter((node) => existsSync(join(folder, node)));
  return [...new Set([...owned, ...named])].sort();
}

export async function issuePlanBrief(source: BriefSource, library: Library, change: string, folder: string): Promise<Brief> {
  const project = library.name;
  const id = incrementOf(change);
  const record = await library.get(id);
  if (record === null || record.type !== "increment") throw new Error(`${id} is not an increment in project "${project}": a plan is reviewed by its increment.`);
  const fields = record.fields as IncrementFields;
  if (fields.status === "closed") throw new Error(`${id} is closed: a plan is reviewed while its increment is open, so no plan brief is issued.`);
  const { faults } = wordLines(fields.body);
  if (wordsLive(source.now()) && faults.length > 0) throw new Error(`The plan of ${id} is not briefed: its "His words to drive" section must be a list of his quoted lines, each with every place it applies indented under it:\n${faults.map((fault) => `  ${fault}`).join("\n")}`);

  const rows = await source.reviewsTaken(project, change);
  const earlier = await earlierHits(source.pool, project, change);
  const standing = earlier.filter((hit) => hit.answer === "unanswered" || (hit.answer === "rejected" && !hit.accepted));
  const unanswered = unansweredRefusal(change, standing, rows.at(-1)?.iteration);
  if (unanswered !== undefined) throw new Error(unanswered);
  const rounds = { counted: rows.map(({ iteration }) => iteration), outside: [] };
  const refused = boundRefusal({ change, arc: fields.arc, branch: false, taken: rows.length, rounds, standing, unmet: [], failed: [], diffs: [], ...panelState(rows) });
  const grant = refused === undefined ? undefined : rows.at(-1)?.granted ?? undefined;
  if (refused !== undefined && grant === undefined) throw new Error(refused);

  const arc = (await library.get(fields.arc))?.fields as { title: string; endState: string; rules?: string };
  const listedFields = await linkedFields(library, record.fields) as { capabilities?: string[] };
  const named = await namedContracts(library, listedFields);
  const listed = await listCapabilities(library, listedFields.capabilities ?? []);
  const order = new Map(listed.map(({ id: capabilityId }, index) => [capabilityId, index]));
  const contracts = named
    .filter(({ change: pending }) => pending === undefined || !("retire" in pending))
    .map(briefedContract)
    .sort((a, b) => order.get(a.capability)! - order.get(b.capability)! || byTitle(a, b));

  const numbered = await Promise.all([...new Set([...fields.body.matchAll(/ADR-(\d+)/g)].map((match) => Number(match[1])))].map(async (number) => (await library.decisionNumbered(number))?.id));
  const decisions = (await Promise.all([...new Set([...numbered, ...(fields.links ?? [])])].map(async (decisionId) => (decisionId === undefined ? null : library.get(decisionId)))))
    .flatMap((decision) => (decision?.type === "decision" && decision.fields.status === "accepted" ? [{ id: decision.id, number: decision.fields.number!, title: decision.fields.title, text: decision.fields.text }] : []));
  const waits = await Promise.all((fields.waits ?? []).map(async ({ on, reason }) => {
    const title = titleOf(await library.get(on));
    return { on, ...(title === undefined ? {} : { title }), reason };
  }));
  const held = new Set(waits.map(({ on }) => on));
  const landed = await Promise.all((await landedWaits(library, id)).filter((wait) => !held.has(wait.id)).map(async (wait) => {
    const title = titleOf(await library.get(wait.id));
    return { id: wait.id, ...(title === undefined ? {} : { title }) };
  }));
  const planned: PlanRecord = {
    increment: {
      id, title: fields.title, objective: fields.objective, body: fields.body,
      ...(fields.noneNeeded === undefined ? {} : { noneNeeded: fields.noneNeeded }),
      waits, landed, waitsFor: (fields.waitsFor ?? []).map(({ releaser, note }) => ({ releaser, note })),
    },
    arc: { id: fields.arc, title: arc.title, endState: arc.endState },
    decisions,
    twins: await Promise.all(touchedNodes(folder, new Set(listed.map(({ story }) => story.id)), fields.body).map(async (node) => ({ node: posix.basename(node), pairs: await readNodeTwins(library, join(folder, node), posix.basename(node)) }))),
  };
  const last = rows.at(-1);
  const unverified = last === undefined ? [] : unverifiedIn(last.taken, last.brief);
  const rules = { ...(arc.rules === undefined ? {} : { arc: arc.rules }), ...(fields.rules === undefined ? {} : { increment: fields.rules }), ...(await leftOutRules(library, fields.leavesOut ?? [], "plan")) };

  const brief: Brief = {
    project, change, iteration: rows.length + 1, diff: "", slice: "plan", pass: "full",
    ...(Object.keys(rules).length === 0 ? {} : { rules }),
    packages: [PLAN_PACKAGE], capabilities: listed, contracts, planned,
    checks: [
      ...PLAN_CHECKS.map(({ id: checkId, title, question }) => ({ id: checkId, title, question })),
      ...rulesCheck(rules, "plan"),
      ...stillAsked(await liveChecks(library))
        .filter(({ projects, slice }) => (projects === undefined || projects.includes(project)) && slice === "plan")
        .map(({ id: checkId, title, question, graduated }) => ({ id: checkId, title, question, ...(graduated === undefined ? {} : { graduated }) })),
    ],
    ...(rows.length === 0 ? {} : { rounds }),
    ...(grant === undefined ? {} : { grant }),
    ...(unverified.length === 0 ? {} : { unverified }),
    earlier, judge: toJudge(earlier),
  };
  await saveBrief(source.pool, brief);
  return brief;
}
