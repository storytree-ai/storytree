import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { changedFiles } from "@storytree/base-dev-loop/test-scope";
import { contractHealth } from "@storytree/contract-health";
import type { HistoryEntry, Library, PluginPlan, PluginPlanHeld } from "@storytree/library";
import { capabilitiesOfFiles } from "@storytree/map/code-survey";
import { workRecords } from "@storytree/work-records";

import type { Slice } from "../checks/checks.js";
import { capabilityNumberOf, checkoutOf, pluginPlans, type planChanges } from "./review-git.js";
import { numberNamed } from "./review-touched.js";
import type { Brief, PluginRead, PluginReader, RecordEntry, WorktreeChange, Writer } from "./review-types.js";

type Increment = Awaited<ReturnType<ReturnType<typeof workRecords<Library>>["listIncrements"]>>[number];
export type PendingChange = NonNullable<Increment["fields"]["pending"]>[number];

const RANGES: readonly (readonly [RegExp, string])[] = [
  [/\bzoom/i, "zoomed out, the whole view in the window, and zoomed in close: the check holds as it zooms"],
  [/\b(turns?|turning|rotat\w*|re-?angl\w*)\b/i, "turned to a second angle: the check holds as it turns"],
  [/\bscroll/i, "scrolled to the end and back: the check holds as it scrolls"],
];

export function picturesFor(check: string): string[] {
  const clauses: string[] = [];
  let depth = 0;
  let clause = "";
  const text = check.replace(/^[\d.]+ · /, "");
  for (const [at, char] of [...text].entries()) {
    if (depth === 0 && char === "." && /^\s+[A-Z]/.test(text.slice(at + 1))) break;
    if (char === "(") depth += 1;
    if (depth === 0 && char === ";") { clauses.push(clause); clause = ""; continue; }
    if (depth === 0) clause += char;
    if (char === ")" && depth > 0) depth -= 1;
  }
  clauses.push(clause);
  const things = clauses.map((text) => text.replace(/(?<!\s)\s+([,.:;])/g, "$1").replace(/\s{2,}/g, " ").trim()).filter((text) => text !== "");
  return [
    ...things.map((text) => `one where a reader can tell: ${/^[A-Z](?![A-Z\d])/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text}`),
    ...RANGES.flatMap(([words, pictures]) => (words.test(check) ? [pictures] : [])),
  ];
}

export interface ClaimLines {
  lines(project: string, filter: { readonly kinds: readonly ["claimed"]; readonly where: Readonly<Record<string, string>> }): Promise<readonly { readonly session: string; readonly at: string }[]>;
}

export async function claimingWriters(log: ClaimLines, project: string, increment: string): Promise<Writer[]> {
  const first = new Map<string, string>();
  for (const { session, at } of await log.lines(project, { kinds: ["claimed"], where: { increment } })) if (!first.has(session) || at < first.get(session)!) first.set(session, at);
  return [...first].map(([session, from]) => ({ actor: `session:${session}`, from }));
}

export async function writtenEntries(library: Library, writers: readonly Writer[]): Promise<HistoryEntry[]> {
  return (await Promise.all(writers.map(({ actor, from }) => library.history({ actor, from })))).flat();
}

export function writtenRecords(entries: readonly HistoryEntry[], change: string, pending: readonly PendingChange[]): RecordEntry[] {
  const skipped = new Set([change, ...pending.map(({ record }) => record)]);
  const last = new Map<string, HistoryEntry>();
  for (const entry of entries) {
    if (entry.type === "health" || skipped.has(entry.recordId)) continue;
    const kept = last.get(entry.recordId);
    if (kept === undefined || kept.seq < entry.seq) last.set(entry.recordId, entry);
  }
  return [...last.values()].sort((a, b) => (a.recordId < b.recordId ? -1 : 1)).map((entry): RecordEntry => {
    const fields = entry.record.fields as Record<string, unknown>;
    const head = { record: entry.recordId, type: entry.type, title: typeof fields["title"] === "string" ? fields["title"] : entry.recordId };
    return entry.action === "retired" ? { ...head, action: "retired", reason: entry.reason ?? "no reason given" } : { ...head, action: entry.action, fields };
  });
}

export async function refuseUnlisted(library: Library, increment: string, { root, mark }: Pick<WorktreeChange, "root" | "mark">): Promise<void> {
  const listed = ((await library.get(increment))?.fields as { capabilities?: string[] } | undefined)?.capabilities ?? [];
  if (listed.length === 0 || root === undefined || mark === undefined) return;
  const { capabilitiesOf, importRewritesOnly, unlistedCapabilities } = await import("@storytree/repo-checks/capability-list");
  const readBase = (file: string): string | undefined => {
    try {
      return execFileSync("git", ["show", `${mark.from}:${file}`], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      return undefined;
    }
  };
  const readText = (file: string): string | undefined => {
    try {
      return readFileSync(join(root, file), "utf8");
    } catch {
      return readBase(file);
    }
  };
  const touched = changedFiles(root, mark.from);
  const rewrites = importRewritesOnly(root, touched, mark.from);
  const tree = await library.projectTree({ pendingOf: increment });
  const owners = await capabilitiesOf(root, touched.filter((file) => !rewrites.has(file)), tree, { readText, readBase });
  const unlisted = unlistedCapabilities(owners, listed, tree);
  if (unlisted.length === 0) return;
  const lines = unlisted.map(({ capability, title, files }) => `  ${title} (${capability}): ${files.join(", ")}`);
  const list = [...listed, ...unlisted.map(({ capability }) => capability)].join(",");
  throw new Error(`No brief was issued: this checkout's change edits capabilities ${increment} does not list:\n${lines.join("\n")}\nList each if the increment changes it (\`storytree arc increment edit ${increment} --capabilities ${list}\`, or the edit_plan tool), or take the change out of this branch.`);
}

export async function crossedFields(library: Library, fields: unknown, root: string, files: readonly string[]): Promise<unknown> {
  const owners = await capabilitiesOfFiles(root, files, await contractHealth(library).projectTree());
  const named = (fields as { capabilities?: string[] }).capabilities ?? [];
  return { ...(fields as object), capabilities: [...new Set([...named, ...[...owners.values()].map(({ capability }) => capability)])] };
}

export async function crossedPluginFields(library: Library, fields: unknown, reads: readonly { root: string; files: readonly string[] }[], edits: ReturnType<typeof planChanges>): Promise<unknown> {
  const named = (fields as { capabilities?: string[] }).capabilities ?? [];
  if (reads.length === 0) return fields;
  if (named.length > 0) return planFields(library, fields, named, edits);
  const tree = await contractHealth(library).projectTree();
  const crossed = new Set<string>();
  for (const { root, files } of reads) {
    for (const { capability } of (await capabilitiesOfFiles(root, files, tree)).values()) crossed.add(capability);
  }
  const plugged = new Set([...(await pluginCapabilities(library, { capabilities: [...crossed] })).keys()]);
  return plugged.size === 0 ? fields : { ...(fields as object), capabilities: [...plugged] };
}

async function planFields(library: Library, fields: unknown, named: readonly string[], changes: ReturnType<typeof planChanges>): Promise<unknown> {
  if (changes.length === 0) return fields;
  const plugins = new Map((await library.list("story")).map((story) => [story.id, (story.fields as { plugin?: string }).plugin]));
  const added = (await library.list("capability"))
    .filter(({ id, fields: { story, title } }) => !named.includes(id) && changes.some(({ plugin, numbers }) => plugins.get(story) === plugin && numbers.includes(capabilityNumberOf(title) ?? "")))
    .map(({ id }) => id);
  return added.length === 0 ? fields : { ...(fields as object), capabilities: [...named, ...added], addedByPlan: added };
}

export async function linkedFields(library: Library, fields: unknown): Promise<unknown> {
  const { capabilities = [], links = [] } = fields as { capabilities?: string[]; links?: string[] };
  const linked = (await Promise.all(links.map(async (id) => ((await library.get(id))?.type === "capability" ? [id] : [])))).flat();
  return linked.length === 0 ? fields : { ...(fields as object), capabilities: [...new Set([...capabilities, ...linked])] };
}

export async function plannedContracts(library: Library, increment: { readonly id: string; readonly fields: unknown }, entries: readonly HistoryEntry[]): Promise<Map<string, string>> {
  const { body = "", links = [] } = increment.fields as { body?: string; links?: string[] };
  const own = new Set(links);
  const created = new Set(entries.filter(({ action }) => action === "created").map(({ recordId }) => recordId));
  const elsewhere = new Set((await workRecords(library).listIncrements()).flatMap(({ id, fields }) => {
    const { status, links = [] } = fields as { status?: string; links?: string[] };
    return id === increment.id || status === "closed" ? [] : links;
  }));
  const named = (id: string, title: string) => {
    const number = contractNumberOf(title);
    return body.includes(id) || (number !== undefined && numberNamed(number).test(body));
  };
  return new Map((await library.list("contract"))
    .filter(({ id, fields }) => own.has(id) || (created.has(id) && !elsewhere.has(id) && named(id, (fields as { title: string }).title)))
    .map(({ id, fields }) => [id, (fields as { capability: string }).capability]));
}

export function plannedFields(fields: unknown, planned: ReadonlyMap<string, string>): unknown {
  const { capabilities = [], addedByPlan = [] } = fields as { capabilities?: string[]; addedByPlan?: string[] };
  const added = [...new Set(planned.values())].filter((id) => !capabilities.includes(id));
  return added.length === 0 ? fields : { ...(fields as object), capabilities: [...capabilities, ...added], addedByPlan: [...addedByPlan, ...added] };
}

export interface TitledRule {
  readonly id: string;
  readonly title: string;
}

export async function leftOutRules(library: Library, leavesOut: readonly string[], slice: Slice | undefined): Promise<Pick<NonNullable<Brief["rules"]>, "role" | "leftOut">> {
  if (leavesOut.length === 0) return {};
  const agents = (await library.list("agent")).map(({ fields }) => fields as { title: string; rules?: string[] });
  const titled = async (id: string): Promise<TitledRule> => ({ id, title: ((await library.get(id))?.fields as { title?: string } | undefined)?.title ?? "" });
  const reviewer = slice === undefined ? undefined : `${slice}-reviewer`;
  const role = agents.find((agent) => agent.title === reviewer);
  const leftOut = await Promise.all(leavesOut.map(async (id) => ({ ...(await titled(id)), from: agents.filter((agent) => (agent.rules ?? []).includes(id)).map((agent) => agent.title).sort() })));
  return {
    ...(role === undefined || reviewer === undefined ? {} : { role: { agent: reviewer, rules: await Promise.all((role.rules ?? []).filter((id) => !leavesOut.includes(id)).map(titled)) } }),
    leftOut,
  };
}

export const byTitle = (a: { id: string; title: string }, b: { id: string; title: string }): number => a.title.localeCompare(b.title, "en", { numeric: true }) || a.id.localeCompare(b.id);

export async function listCapabilities(library: Library, ids: Iterable<string>): Promise<NonNullable<Brief["capabilities"]>[number][]> {
  const titleOf = (record: Awaited<ReturnType<Library["get"]>>): string | undefined => (record?.fields as { title?: string } | undefined)?.title;
  const listed = await Promise.all([...new Set(ids)].map(async (id) => {
    const capability = await library.get(id);
    const storyId = (capability?.fields as { story?: string } | undefined)?.story ?? "";
    const story = storyId === "" ? null : await library.get(storyId);
    return { id, title: titleOf(capability) ?? id, story: { id: storyId, title: titleOf(story) ?? (storyId || "no story") } };
  }));
  return listed.sort((a, b) => byTitle(a.story, b.story) || byTitle(a, b));
}

export function briefedContract({ contract, change, fields }: Awaited<ReturnType<typeof namedContracts>>[number]): Brief["contracts"][number] & { capability: string } {
  return {
    id: contract.id, title: fields["title"] as string,
    ...(typeof fields["description"] === "string" ? { description: fields["description"] } : {}),
    ...(change === undefined ? {} : { pending: true as const }),
    capability: fields["capability"] as string,
  };
}

export async function namedContracts(library: Library, fields: unknown) {
  const { capabilities = [], pending = [] } = fields as { capabilities?: string[]; pending?: PendingChange[] };
  const listed = new Set(capabilities);
  const changes = new Map(pending.map((change) => [change.record, change]));
  return (await library.list("contract"))
    .map((contract) => ({ contract, change: changes.get(contract.id) }))
    .map(({ contract, change }) => ({ contract, change, fields: { ...contract.fields, ...(change !== undefined && "after" in change ? change.after : {}) } as Record<string, unknown> }))
    .filter(({ fields }) => listed.has(fields["capability"] as string));
}

export async function handedContracts(library: Library, change: string, fields: unknown): Promise<Map<string, string>> {
  const own = new Set((fields as { links?: string[] }).links ?? []);
  const handed = new Map<string, string>();
  for (const other of await workRecords(library).listIncrements()) {
    const { status, links = [] } = other.fields as { status?: string; links?: string[] };
    if (other.id === change || status === "closed" || !(links.includes(change) || own.has(other.id))) continue;
    for (const id of links) if (!own.has(id) && !handed.has(id)) handed.set(id, other.id);
  }
  return handed;
}

export async function pluginCapabilities(library: Library, fields: unknown): Promise<Map<string, { plugin: string; number?: string }>> {
  const found = new Map<string, { plugin: string; number?: string }>();
  for (const id of (fields as { capabilities?: string[] }).capabilities ?? []) {
    const capability = (await library.get(id))?.fields as { story?: string; title?: string } | undefined;
    const plugin = capability?.story === undefined ? undefined : ((await library.get(capability.story))?.fields as { plugin?: string } | undefined)?.plugin;
    const number = capabilityNumberOf(capability?.title ?? "");
    if (plugin !== undefined) found.set(id, { plugin, ...(number === undefined ? {} : { number }) });
  }
  return found;
}

export function factoryRead(plugins: readonly string[], reader: PluginReader | undefined, root: string | undefined, halves: readonly string[]): { brief?: NonNullable<Brief["factory"]>; diff?: string; plans: Map<string, PluginPlan>; held: Map<string, PluginPlanHeld> } | undefined {
  if (plugins.length === 0) return undefined;
  const checkouts = [root, ...halves].filter((folder) => folder !== undefined).map(checkoutOf);
  const standing = new Map(plugins.flatMap((plugin) => {
    const checkout = checkouts.find((folder) => existsSync(join(folder, "factory", "plugins", plugin, "package.json")));
    return checkout === undefined ? [] : [[plugin, pluginPlans(join(checkout, "factory"), plugin)] as const];
  }));
  const outside = plugins.filter((plugin) => !standing.has(plugin));
  const reads = outside.map((plugin) => [plugin, reader?.(plugin) ?? { unread: "no factory was read for this brief" }] as const);
  const gathered = [...standing, ...reads];
  const plans = new Map(gathered.flatMap(([plugin, read]) => ("plan" in read && read.plan !== undefined ? [[plugin, read.plan] as const] : [])));
  const held = new Map(gathered.flatMap(([plugin, read]) => ("held" in read && read.held !== undefined ? [[plugin, read.held] as const] : [])));
  if (outside.length === 0) return { plans, held };
  const unread = reads.find(([, read]) => "unread" in read);
  if (unread !== undefined) return { brief: { plugins: outside, unread: (unread[1] as { unread: string }).unread }, plans, held };
  const crossed = reads.find(([, read]) => "crossed" in read);
  if (crossed !== undefined) return { brief: { plugins: outside, crossed: (crossed[1] as { crossed: string }).crossed }, plans, held };
  const { folder, change } = reads[0]![1] as Extract<PluginRead, { folder: string }>;
  const own = checkouts.some((other) => sameFolder(other, folder));
  return { brief: { plugins: outside, folder, ...(own ? {} : { diff: change.diff, ...(change.mark === undefined ? {} : { mark: change.mark }) }) }, ...(own ? {} : { diff: change.diff }), plans, held };
}

function sameFolder(a: string, b: string): boolean {
  try {
    return realpathSync.native(a) === realpathSync.native(b);
  } catch {
    return a === b;
  }
}

export function pluginContracts(named: Awaited<ReturnType<typeof namedContracts>>, pluginOf: ReadonlyMap<string, { plugin: string; number?: string }>, plans: ReadonlyMap<string, PluginPlan>, heldPlans: ReadonlyMap<string, PluginPlanHeld> = new Map()) {
  const contracts: (Brief["contracts"][number] & { capability: string })[] = [];
  const retired: { id: string; title: string; reason: string }[] = [];
  const covered = new Set<string>();
  for (const [capability, { plugin, number }] of pluginOf) {
    const planned = number === undefined ? undefined : plans.get(plugin)?.capabilities.find(({ title }) => capabilityNumberOf(title) === number);
    if (planned === undefined) continue;
    const held = named.filter(({ contract }) => contract.fields.capability === capability);
    covered.add(capability);
    const byNumber = new Map(held.map((entry) => [contractNumberOf(entry.contract.fields.title), entry]));
    const kept = new Set<string>();
    for (const { title, description } of planned.contracts) {
      const own = contractNumberOf(title);
      const library = own === undefined ? undefined : byNumber.get(own);
      if (library !== undefined) kept.add(library.contract.id);
      contracts.push({ id: library?.contract.id ?? `${plugin}:${own ?? title}`, title, ...(description === undefined ? {} : { description }), capability, plugin });
    }
    const everHeld = heldPlans.get(plugin)?.contracts;
    for (const { contract } of held) {
      if (kept.has(contract.id)) continue;
      const number = contractNumberOf(contract.fields.title);
      if (everHeld !== undefined && number !== undefined && !everHeld.includes(number)) {
        const description = contract.fields["description"] as string | undefined;
        contracts.push({ id: contract.id, title: contract.fields.title, ...(description === undefined ? {} : { description }), capability, plugin });
        continue;
      }
      retired.push({ id: contract.id, title: contract.fields.title, reason: `${plugin}'s plan on the increment's branch no longer holds it` });
    }
  }
  return { contracts, retired, covered };
}

function contractNumberOf(title: string): string | undefined {
  return /^(\d+\.\d+)(?![\d.])/.exec(title)?.[1];
}
