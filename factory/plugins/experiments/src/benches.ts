import { lstat, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";

const MANIFEST = "BENCH.json";
const DAY = 86_400_000;
const GRACE_DAYS = 30;

export interface SweptBench {
  readonly folder: string;
  readonly study: string;
  readonly closed?: string;
  readonly due?: string;
  readonly bytes: number;
  readonly names: readonly string[];
}

export interface BenchSweep {
  readonly benches: readonly SweptBench[];
  readonly refused: readonly { readonly folder: string; readonly reason: string }[];
  readonly unmarked: readonly { readonly folder: string; readonly bytes: number }[];
}

export interface SweepOptions {
  readonly under: readonly string[];
  readonly now: Date;
  readonly apply: boolean;
  readonly closedOn: (study: string) => Promise<string | undefined>;
  readonly listOver?: number;
}

function plainName(name: unknown): name is string {
  return typeof name === "string"
    && name !== "" && name !== "." && name !== ".." && name !== MANIFEST
    && !name.includes("/") && !name.includes("\\") && !name.includes("\0")
    && path.basename(name) === name;
}

type Manifest = { readonly study: string; readonly names: readonly string[] } | { readonly refusal: string };

async function readManifest(folder: string): Promise<Manifest | undefined> {
  const file = path.join(folder, MANIFEST);
  let found;
  try {
    found = await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return { refusal: `${MANIFEST} cannot be read: ${(error as Error).message}` };
  }
  if (!found.isFile()) return { refusal: `${MANIFEST} is not a plain file` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    return { refusal: `${MANIFEST} is not valid JSON: ${(error as Error).message}` };
  }
  const { study, bench } = (typeof parsed === "object" && parsed !== null ? parsed : {}) as { study?: unknown; bench?: unknown };
  if (typeof study !== "string" || study === "") return { refusal: `${MANIFEST} names no study` };
  if (!Array.isArray(bench)) return { refusal: `${MANIFEST} lists no bench names` };
  for (const name of bench) {
    if (!plainName(name)) return { refusal: `${MANIFEST} lists ${JSON.stringify(name)}, which is not one plain name directly in the folder` };
  }
  return { study, names: [...new Set(bench as string[])] };
}

async function weigh(target: string): Promise<number> {
  const found = await lstat(target);
  if (!found.isDirectory()) return found.size;
  let total = 0;
  for (const entry of await readdir(target)) total += await weigh(path.join(target, entry));
  return total;
}

async function existing(folder: string, names: readonly string[]): Promise<string[]> {
  const present: string[] = [];
  for (const name of names) {
    try {
      await lstat(path.join(folder, name));
      present.push(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return present;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export async function sweepBenches({ under, now, apply, closedOn, listOver = 2 ** 30 }: SweepOptions): Promise<BenchSweep> {
  const benches: SweptBench[] = [];
  const refused: { folder: string; reason: string }[] = [];
  const unmarked: { folder: string; bytes: number }[] = [];
  for (const root of under) {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const folder = path.join(root, entry.name);
      const manifest = await readManifest(folder);
      if (manifest === undefined) {
        const bytes = await weigh(folder);
        if (bytes > listOver) unmarked.push({ folder, bytes });
        continue;
      }
      if ("refusal" in manifest) {
        refused.push({ folder, reason: manifest.refusal });
        continue;
      }
      const present = await existing(folder, manifest.names);
      const bytes = (await Promise.all(present.map((name) => weigh(path.join(folder, name))))).reduce((sum, size) => sum + size, 0);
      const closed = await closedOn(manifest.study);
      const closedMs = closed === undefined ? Number.NaN : Date.parse(closed.slice(0, 10));
      if (Number.isNaN(closedMs)) {
        benches.push({ folder, study: manifest.study, bytes, names: [] });
        continue;
      }
      const dueMs = closedMs + GRACE_DAYS * DAY;
      const due = now.getTime() >= dueMs;
      if (due && apply) {
        for (const name of present) await rm(path.join(folder, name), { recursive: true, force: true });
      }
      benches.push({ folder, study: manifest.study, closed: dayOf(closedMs), due: dayOf(dueMs), bytes, names: due ? present : [] });
    }
  }
  return { benches, refused, unmarked };
}
