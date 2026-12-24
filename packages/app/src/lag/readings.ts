import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { renameIntoPlace } from "@storytree/file-replacement";

import type { LagReading } from "./bridge.js";

export type KeptReading = LagReading & { at: string; version: string };

export const KEEP = { ageMs: 30 * 86_400_000, bytes: 5 * 1024 * 1024 };

export const storytreeHome = (): string => process.env.STORYTREE_HOME || path.join(homedir(), ".storytree", "0.3");

export const lagFile = (home: string): string => path.join(home, "lag-readings.jsonl");

function parse(line: string): KeptReading | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isReading(value) && typeof (value as KeptReading).at === "string" && typeof (value as KeptReading).version === "string" ? value as KeptReading : undefined;
  } catch {
    return undefined;
  }
}

const ms = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;

export function isReading(value: unknown): value is LagReading {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.name === "string" && r.name.length > 0 && r.name.length <= 100 && ms(r.response) && ms(r.longFrames) && ms(r.longestFrame) && ms(r.settled)
    && typeof r.progress === "boolean" && (r.size === undefined || ms(r.size)) && (r.frames === undefined || isTurnFrames(r.frames))
    && (r.start === undefined || isStartStages(r.start)) && (r.freeze === undefined || isFreeze(r.freeze));
}

function isFreeze(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const f = value as Record<string, unknown>;
  if (f.side === "main") return f.kind === "stall" || f.kind === "unresponsive";
  return f.side === "page" && typeof f.surface === "string" && (f.input === undefined || isFreezeInput(f.input));
}

function isFreezeInput(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const i = value as Record<string, unknown>;
  return (i.kind === "pointerdown" || i.kind === "keydown") && ms(i.ago);
}

function isStartStages(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Record<string, unknown>;
  return typeof s.kept === "boolean" && ["appReady", "libraryOpen", "windowReady"].every((key) => ms(s[key]));
}

function isTurnFrames(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const f = value as Record<string, unknown>;
  return ["p50", "p95", "max", "over"].every((key) => typeof f[key] === "number" && Number.isFinite(f[key]) && (f[key] as number) >= 0);
}

export function readReadings(home: string): KeptReading[] {
  const file = lagFile(home);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").flatMap((line) => parse(line) ?? []);
}

async function oldest(file: string): Promise<number | undefined> {
  const handle = await open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(1024), 0, 1024, 0);
    const at = parse(buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0]!)?.at;
    return at === undefined ? undefined : Date.parse(at);
  } finally {
    await handle.close();
  }
}

async function lastCharacter(file: string): Promise<string | undefined> {
  const size = (await stat(file)).size;
  if (size === 0) return undefined;
  const handle = await open(file, "r");
  try {
    const { buffer } = await handle.read(Buffer.alloc(1), 0, 1, size - 1);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

async function prune(file: string, keep: typeof KEEP, now: number): Promise<void> {
  const lines = (await readFile(file, "utf8")).split("\n").filter((line) => {
    const reading = parse(line);
    return reading !== undefined && Date.parse(reading.at) >= now - keep.ageMs;
  });
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines.reverse()) {
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > keep.bytes) break;
    kept.unshift(line);
  }
  const next = `${file}.next`;
  await writeFile(next, kept.map((line) => `${line}\n`).join(""));
  await renameIntoPlace(next, file);
}

export async function appendReadings(home: string, readings: readonly LagReading[], options: { version: string; now: number; keep?: typeof KEEP }): Promise<void> {
  if (readings.length === 0) return;
  const file = lagFile(home);
  const keep = options.keep ?? KEEP;
  await mkdir(home, { recursive: true });
  const at = new Date(options.now).toISOString();
  const lines = readings.map((reading) => JSON.stringify({ at, version: options.version, ...reading })).join("\n") + "\n";
  const torn = existsSync(file) && !["\n", undefined].includes(await lastCharacter(file));
  await appendFile(file, torn ? `\n${lines}` : lines);
  const first = await oldest(file);
  if ((await stat(file)).size > keep.bytes || first === undefined || first < options.now - keep.ageMs) await prune(file, keep, options.now);
}
