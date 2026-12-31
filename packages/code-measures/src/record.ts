import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Library } from "@storytree/library";
import { packageFolders, packagesOf } from "@storytree/map/package-of";
import { workRecords } from "@storytree/work-records";

import type { MutationPart, Sampled } from "./measures.js";

import { pairMeasures, pairingText, type MeasureReader, type MeasureRecord } from "./pair.js";
import { commitOf, readStoryMeasures } from "./read.js";
import { writeReadings, type MeasureReadingRow, type MeasureReadingsDb } from "./readings.js";
import { inversionNote, proposalOf, scorecardGroundAt, storyScorecardOf, type Scorecard } from "./scorecard.js";
import { kindOf } from "./source.js";

type Stories = Parameters<typeof readStoryMeasures>[0]["stories"];

const run = promisify(execFile);

export const SIBLING_CYCLES = "measure_95b08bc74a9e";

type RecordLibrary = Pick<Library, "projectTree"> & Pick<ReturnType<typeof workRecords<Library>>, "createArc" | "addIncrement" | "editIncrement" | "arcView">;

type Cards = ReadonlyMap<string, { readonly title: string; readonly card: Scorecard; readonly folders: readonly string[] }>;

export interface MachineLoad {
  readonly load: number;
  readonly cpus: number;
}

export async function recordMeasures({ folder, project, machine, stories, records, readers, db, plan, library, server, load = defaultLoad }: {
  readonly folder: string;
  readonly project: string;
  readonly machine: string;
  readonly stories: Stories;
  readonly records: readonly MeasureRecord[];
  readonly readers: readonly MeasureReader[];
  readonly db: MeasureReadingsDb;
  readonly plan: () => Promise<unknown>;
  readonly library?: RecordLibrary;
  readonly server?: unknown;
  readonly load?: () => MachineLoad;
}): Promise<string> {
  const pairings = pairMeasures(records, readers);
  const pairedIds = new Set(pairings.flatMap(({ paired }) => paired));
  const pairedRecords = records.filter(({ id }) => pairedIds.has(id));
  const unpaired = pairings.filter(({ unpaired: none }) => none.length > 0).map((pairing) => ({ ...pairing, paired: [] }));
  const titles = new Map<string, string>([...stories, ...records.map(({ id, fields }) => ({ id, title: String(fields["title"] ?? id) }))].map(({ id, title }) => [id, title]));

  const commit = await commitOf(folder, undefined);
  const short = commit.slice(0, 12);
  const lines = [
    await recordBase({ folder, project, machine, stories, records: pairedRecords, readers, db, commit, short, library }),
    await recordDedicated({ folder, project, machine, records: pairedRecords, readers, db, commit, short, plan, server, load }),
    unpaired.length === 0 ? undefined : pairingText(unpaired, titles),
  ];
  return lines.filter((line) => line !== undefined).join("\n");
}

const s = (n: number) => (n === 1 ? "" : "s");

const sampledOnly = (readers: readonly MeasureReader[], id: string): boolean => {
  const reader = readers.find(({ measure }) => measure === id);
  return reader?.sample !== undefined && reader.read === undefined;
};

const defaultLoad = (): MachineLoad => ({ load: loadavg()[0]!, cpus: availableParallelism() });

export async function recordSampled({ folder, project, machine, stories, records, readers, db, parts, load = defaultLoad }: {
  readonly folder: string;
  readonly project: string;
  readonly machine: string;
  readonly stories: Stories;
  readonly records: readonly MeasureRecord[];
  readonly readers: readonly MeasureReader[];
  readonly db: MeasureReadingsDb;
  readonly parts: readonly MutationPart[];
  readonly load?: () => MachineLoad;
}): Promise<string> {
  const paired = new Set(pairMeasures(records, readers).flatMap(({ paired: ids }) => ids));
  const sampled = records.filter(({ id, fields }) => paired.has(id) && fields["base"] === true && fields["machine"] === machine && sampledOnly(readers, id));
  const commit = await commitOf(folder, undefined);
  const short = commit.slice(0, 12);
  const head = (await run("git", ["rev-parse", "HEAD"], { cwd: folder })).stdout.trim();
  if (head !== commit) return `Recorded nothing sampled: HEAD ${head.slice(0, 12)} is not origin/main ${short}, and sampled measures are read only with origin/main checked out.`;
  const { rows: [last] } = await db.query<{ recorded: boolean | null; at: Date | null; recent: boolean | null }>(
    `SELECT bool_or(commit = $4) AS recorded, max(read_at) AS at, max(read_at) > now() - interval '7 days' AS recent
      FROM measure_readings WHERE project = $1 AND machine = $2 AND measure = ANY($3)`,
    [project, machine, sampled.map(({ id }) => id), commit],
  );
  if (last?.recorded === true) return `Recorded nothing sampled: ${machine} already read them at origin/main ${short}.`;
  if (last?.recent === true) return `Recorded nothing sampled: ${machine} last read them at ${last.at?.toISOString()}, less than a week ago, and reads them at most once a week.`;
  const machineLoad = load();
  if (machineLoad.load >= machineLoad.cpus) {
    return `Recorded nothing sampled: ${machine} is busy, its load ${Number(machineLoad.load.toFixed(2))} on ${machineLoad.cpus} CPUs at or over its CPU count; the next run tries again.`;
  }
  if (!parts.some((part) => part.storyMutation !== undefined)) return "Recorded nothing sampled: no part offers storyMutation, so no story's mutation score can be read.";

  const committed = new Date((await run("git", ["show", "-s", "--format=%cI", commit], { cwd: folder })).stdout.trim()).toISOString();
  const present = stories.map((story) => ({ id: story.id, title: story.title, packages: packagesOf(story), folders: packageFolders(story) })).filter(({ folders }) => folders.some((dir) => existsSync(path.join(folder, dir))));
  const readAt = new Date().toISOString();
  const rows: MeasureReadingRow[] = [];
  for (const { id, fields } of sampled) {
    const sample = readers.find(({ measure }) => measure === id)!.sample!;
    for (const story of present) {
      const answer = (await sample({ folder, commit, tree: undefined, project, server: undefined, story, parts })) as Sampled | undefined;
      if (answer === undefined) continue;
      rows.push({
        project, story: story.id, measure: id, version: Number(fields["version"]), value: answer.value, unit: String(fields["unit"]),
        commit, committed, machine, runs: answer.runs, spread: answer.spread, readAt,
      });
    }
  }
  await writeReadings(db, rows);
  return `Recorded ${rows.length} reading${s(rows.length)} of ${sampled.length} sampled base measure${s(sampled.length)} read on ${machine}, for ${present.length} stor${present.length === 1 ? "y" : "ies"} at origin/main ${short}.`;
}

async function treeRowsOf({ folder, project, machine, tree, readers, library, commit, short, committed, readAt }: {
  readonly folder: string;
  readonly project: string;
  readonly machine: string;
  readonly tree: readonly MeasureRecord[];
  readonly readers: readonly MeasureReader[];
  readonly library: RecordLibrary | undefined;
  readonly commit: string;
  readonly short: string;
  readonly committed: string;
  readonly readAt: string;
}): Promise<{ rows: MeasureReadingRow[]; cards: Cards; unread?: string }> {
  if (tree.length === 0) return { rows: [], cards: new Map() };
  const head = (await run("git", ["rev-parse", "HEAD"], { cwd: folder })).stdout.trim();
  if (head !== commit) return { rows: [], cards: new Map(), unread: `Tree readings not read: HEAD ${head.slice(0, 12)} is not origin/main ${short}, and each story's tree is read from the checked-out files.` };
  if (library === undefined) return { rows: [], cards: new Map(), unread: "Tree readings not read: no library was given to read each story's plan tree from." };
  const ground = await scorecardGroundAt({ folder, library });
  const rows: MeasureReadingRow[] = [];
  const cards = new Map<string, { title: string; card: Scorecard; folders: string[] }>();
  for (const story of ground.plan.stories) {
    const card = await storyScorecardOf(ground, story);
    if (card.readings.unplaced.length === 0 && proposalOf(ground, story).nodes.every(({ files }) => !files?.length)) continue;
    cards.set(story.id, { title: story.title, card, folders: packageFolders(story) });
    for (const { id, fields } of tree) {
      const value = readers.find(({ measure }) => measure === id)!.tree!(card);
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      rows.push({
        project, story: story.id, measure: id, version: Number(fields["version"]), value, unit: String(fields["unit"]),
        commit, committed, machine, runs: Number(fields["runs"]), spread: null, readAt,
      });
    }
  }
  return { rows, cards };
}

const shapeArcOf = (story: string): string => `arc_${createHash("sha256").update(`shape\n${story}`).digest("hex").slice(0, 12)}`;

function loopReading({ title, card }: { readonly title: string; readonly card: Scorecard }, from: number, to: number, short: string): string {
  const titles = new Map(card.nodes.map(({ id, title: named }) => [id, named]));
  const named = (id: string | null): string => (id === null ? "the top level" : titles.get(id) ?? id);
  return [
    `- ${title} at origin/main ${short}: sibling loops rose from ${from} to ${to}.`,
    ...card.readings.cycles.map(({ parent, members }) => `  Loop under ${named(parent)}: ${members.map(named).join(", ")}.`),
    ...card.readings.inversions.map(({ parent, from: cut, to: into, ...said }) => `  Inverted edge, under ${named(parent)}: ${named(cut)} → ${named(into)}; ${inversionNote(said)}.`),
  ].join("\n");
}

async function heldNoSource(folder: string, commit: string, folders: readonly string[]): Promise<boolean> {
  try {
    const { stdout } = await run("git", ["ls-tree", "-r", "-z", "--full-tree", "--name-only", commit, "--", ...folders], { cwd: folder, maxBuffer: 64 * 1024 * 1024 });
    return !stdout.split("\0").some((file) => kindOf({ path: file, text: "" }) === "source");
  } catch {
    return false;
  }
}

async function queueLoopRises({ folder, project, machine, rows, cards, db, library, short }: {
  readonly folder: string;
  readonly project: string;
  readonly machine: string;
  readonly rows: readonly MeasureReadingRow[];
  readonly cards: Cards;
  readonly db: MeasureReadingsDb;
  readonly library: RecordLibrary | undefined;
  readonly short: string;
}): Promise<string | undefined> {
  const loops = rows.filter(({ measure }) => measure === SIBLING_CYCLES);
  if (loops.length === 0 || library === undefined) return undefined;
  const work = workRecords(library);
  const queued: string[] = [];
  for (const { story, value, version } of loops) {
    const { rows: [last] } = await db.query<{ value: number; commit: string }>(
      `SELECT value, commit FROM measure_readings WHERE project = $1 AND story = $2 AND measure = $3 AND version = $4 AND machine = $5 ORDER BY read_at DESC LIMIT 1`,
      [project, story, SIBLING_CYCLES, version, machine],
    );
    const found = cards.get(story);
    if (last === undefined || value <= last.value || found === undefined) continue;
    if (last.value === 0 && await heldNoSource(folder, last.commit, found.folders)) continue;
    const reading = loopReading(found, last.value, value, short);
    const arc = shapeArcOf(story);
    let view = await work.arcView(arc);
    if (view === null) {
      try {
        await work.createArc({
          title: `${found.title}'s shape is kept free of new sibling loops`,
          intent: `Each rise in ${found.title}'s sibling-loop reading on a machine queues one increment here for a lane to judge; a later rise while it is open adds its reading to that increment.`,
          endState: "Every increment on it is closed: landed, or withdrawn with a reason.",
          stories: [story],
        }, { id: arc, onlyIfNew: true });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        view = await work.arcView(arc);
      }
    }
    const open = view?.increments.find(({ fields }) => fields.status !== "closed");
    if (open !== undefined) {
      await work.editIncrement(open.id, (stored) => ({ body: `${stored.body}\n${reading}` }));
      queued.push(`added the new reading to ${open.id} (${found.title})`);
      continue;
    }
    const added = await work.addIncrement({
      arc,
      title: `Judge the new sibling loop in ${found.title}`,
      objective: `Judge the rise in ${found.title}'s sibling-loop reading, and cut the edge it names when the loop should go.`,
      body: [
        `Queued by the daily measure recording: ${found.title}'s sibling-loop reading rose from its last one on ${machine}.`,
        "",
        "What to do: a lane judges it. Never refactor a loop that stood before this rise. A fix that swaps a live part goes back to the owner (ADR-1413 D2, ADR-1354 D4).",
        "",
        "Readings:",
        reading,
      ].join("\n"),
      noneNeeded: "The lane judges the rise and may change no code, or only code it finds by judging, so no capability can be predicted when it is queued.",
    });
    queued.push(`queued ${added.id} (${found.title})`);
  }
  return queued.length === 0
    ? `Queued no increment: no story's sibling-loop reading rose from its last one on ${machine}.`
    : `Queued for rising sibling loops: ${queued.join("; ")}.`;
}

async function recordBase({ folder, project, machine, stories, records, readers, db, commit, short, library }: {
  readonly folder: string;
  readonly project: string;
  readonly machine: string;
  readonly stories: Stories;
  readonly records: readonly MeasureRecord[];
  readonly readers: readonly MeasureReader[];
  readonly db: MeasureReadingsDb;
  readonly commit: string;
  readonly short: string;
  readonly library: RecordLibrary | undefined;
}): Promise<string> {
  const { rows: [last] } = await db.query<{ recorded: boolean | null; at: Date | null; recent: boolean | null }>(
    `SELECT bool_or(commit = $3) AS recorded, max(recorded_at) AS at, max(recorded_at) > now() - interval '1 day' AS recent
      FROM measure_recordings WHERE project = $1 AND machine = $2`,
    [project, machine, commit],
  );
  if (last?.recorded === true) return `Recorded nothing: ${machine} already recorded origin/main at ${short}.`;
  if (last?.recent === true) return `Recorded nothing: ${machine} last recorded at ${last.at?.toISOString()}, less than a day ago, and records at most once a day.`;

  const base = records.filter(({ id, fields }) => fields["base"] === true && fields["machine"] === machine && !sampledOnly(readers, id));
  const treeRead = (id: string) => readers.find(({ measure }) => measure === id)?.tree !== undefined;
  const plain = base.filter(({ id }) => !treeRead(id));
  const reading = await readStoryMeasures({ folder, commit, stories });
  const readAt = new Date().toISOString();
  const { rows, cards, unread } = await treeRowsOf({ folder, project, machine, tree: base.filter(({ id }) => treeRead(id)), readers, library, commit, short, committed: reading.committed, readAt });
  for (const { id, fields } of plain) {
    const reader = readers.find(({ measure }) => measure === id);
    if (reader?.read === undefined) throw new Error(`${reader?.package ?? "no package"} declares a reader of ${id} with no read`);
    for (const story of reading.stories) {
      const value = reader.read(story);
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      const detail = reader.detail?.(story);
      rows.push({
        project, story: story.id, measure: id, version: Number(fields["version"]), value, unit: String(fields["unit"]),
        commit, committed: reading.committed, machine, runs: Number(fields["runs"]), spread: null, readAt,
        ...(detail === undefined ? {} : { detail }),
      });
    }
  }
  const queued = await queueLoopRises({ folder, project, machine, rows, cards, db, library, short });
  await writeReadings(db, rows);
  await db.query(
    `INSERT INTO measure_recordings (project, machine, commit, recorded_at) VALUES ($1, $2, $3, now())
      ON CONFLICT (project, machine, commit) DO UPDATE SET recorded_at = EXCLUDED.recorded_at`,
    [project, machine, commit],
  );
  const recorded = `Recorded ${rows.length} reading${s(rows.length)} of ${base.length} base measure${s(base.length)} read on ${machine}, for ${reading.stories.length} stor${reading.stories.length === 1 ? "y" : "ies"} at origin/main ${short} (${reading.committed.slice(0, 10)}).`;
  return [recorded, unread, queued].filter((line) => line !== undefined).join("\n");
}

async function recordDedicated({ folder, project, machine, records, readers, db, commit, short, plan, server, load }: {
  readonly folder: string;
  readonly project: string;
  readonly machine: string;
  readonly records: readonly MeasureRecord[];
  readonly readers: readonly MeasureReader[];
  readonly db: MeasureReadingsDb;
  readonly commit: string;
  readonly short: string;
  readonly plan: () => Promise<unknown>;
  readonly server: unknown;
  readonly load: () => MachineLoad;
}): Promise<string | undefined> {
  const routines = new Map<string, string[]>();
  const dedicated = records.filter(({ id, fields }) => {
    if (fields["base"] === true || fields["machine"] !== machine) return false;
    const by = readers.find(({ measure }) => measure === id)?.recordedBy;
    if (by === undefined) return true;
    routines.set(by, [...(routines.get(by) ?? []), `${String(fields["title"] ?? id)} (${id})`]);
    return false;
  });
  const left = [...routines].map(([by, named]) => `; recorded by ${by}, so not read here, for ${named.join(", ")}`).join("");
  if (dedicated.length === 0) return routines.size === 0 ? undefined : `Recorded nothing dedicated on ${machine}${left}.`;
  const answer = await readDedicated({ folder, project, machine, dedicated, readers, db, commit, short, plan, server, load });
  return `${answer}${left}.`;
}

async function readDedicated({ folder, project, machine, dedicated, readers, db, commit, short, plan, server, load }: {
  readonly folder: string;
  readonly project: string;
  readonly machine: string;
  readonly dedicated: readonly MeasureRecord[];
  readonly readers: readonly MeasureReader[];
  readonly db: MeasureReadingsDb;
  readonly commit: string;
  readonly short: string;
  readonly plan: () => Promise<unknown>;
  readonly server: unknown;
  readonly load: () => MachineLoad;
}): Promise<string> {
  const { rows: [last] } = await db.query<{ recorded: boolean | null; at: Date | null; recent: boolean | null }>(
    `SELECT bool_or(commit = $4) AS recorded, max(read_at) AS at, max(read_at) > now() - interval '1 day' AS recent
      FROM measure_readings WHERE project = $1 AND machine = $2 AND measure = ANY($3)`,
    [project, machine, dedicated.map(({ id }) => id), commit],
  );
  if (last?.recorded === true) return `Recorded nothing dedicated: ${machine} already read them at origin/main ${short}`;
  if (last?.recent === true) return `Recorded nothing dedicated: ${machine} last read them at ${last.at?.toISOString()}, less than a day ago, and reads them at most once a day`;
  const machineLoad = load();
  if (machineLoad.load >= machineLoad.cpus) {
    return `Recorded nothing dedicated: ${machine} is busy, its load ${Number(machineLoad.load.toFixed(2))} on ${machineLoad.cpus} CPUs at or over its CPU count; the next run tries again`;
  }

  const sampled = dedicated.map((record) => ({ record, sample: readers.find(({ measure }) => measure === record.id)?.sample }));
  const unsampled = sampled.filter(({ sample }) => sample === undefined).map(({ record: { id, fields } }) => `${String(fields["title"] ?? id)} (${id})`);
  const rows: MeasureReadingRow[] = [];
  const unread: string[] = [];
  if (unsampled.length < sampled.length) {
    const tree = await plan();
    const committed = new Date((await run("git", ["show", "-s", "--format=%cI", commit], { cwd: folder })).stdout.trim()).toISOString();
    const readAt = new Date().toISOString();
    for (const { record: { id, fields }, sample } of sampled) {
      if (sample === undefined) continue;
      const answer = (await sample({ folder, commit, tree, project, server })) as { value: number; runs: number; spread: number } | undefined;
      if (answer === undefined) {
        unread.push(`${String(fields["title"] ?? id)} (${id})`);
        continue;
      }
      const { value, runs, spread } = answer;
      rows.push({
        project, story: String(fields["story"]), measure: id, version: Number(fields["version"]), value, unit: String(fields["unit"]),
        commit, committed, machine, runs, spread, readAt,
      });
    }
    await writeReadings(db, rows);
  }
  const named = unsampled.length === 0 ? "" : `; no sample, so nothing recorded, for ${unsampled.join(", ")}`;
  const none = unread.length === 0 ? "" : `; no reading at this head, so nothing recorded, for ${unread.join(", ")}`;
  return `Recorded ${rows.length} reading${s(rows.length)} of ${dedicated.length} dedicated measure${s(dedicated.length)} read on ${machine} at origin/main ${short}${named}${none}`;
}
