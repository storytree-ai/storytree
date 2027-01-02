import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { Library, Storytree } from "@storytree/library";

export interface PoolProject {
  readonly name: string;
  readonly checkout?: string;
}

export interface NamedLibrary {
  readonly project: string;
  readonly library: Library;
}

export const homeDir = (): string => process.env.HOME ?? os.homedir();

function expanded(checkout: string, home: string): string {
  if (checkout === "~") return home;
  return checkout.startsWith("~/") ? path.join(home, checkout.slice(2)) : checkout;
}

export async function poolProjects(home: string = homeDir()): Promise<PoolProject[]> {
  const file = process.env.AGENT_POOL_CONFIG ?? path.join(home, ".storytree", "agent-pool.json");
  let record: { readonly projects?: unknown };
  try {
    record = JSON.parse(await readFile(file, "utf8")) as { readonly projects?: unknown };
  } catch {
    return [];
  }
  if (!Array.isArray(record.projects)) return [];
  return (record.projects as readonly { readonly name?: unknown; readonly checkout?: unknown }[]).flatMap((one) =>
    typeof one.name === "string" ? [{ name: one.name, ...(typeof one.checkout === "string" ? { checkout: expanded(one.checkout, home) } : {}) }] : [],
  );
}

export interface PoolCloud {
  readonly trigger: string;
  readonly token: string;
  readonly cap: number;
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const recordOf = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

export async function poolCloud(home: string = homeDir()): Promise<PoolCloud | undefined> {
  const pool = await readJson(process.env.AGENT_POOL_CONFIG ?? path.join(home, ".storytree", "agent-pool.json"));
  const cloud = recordOf(pool?.cloud);
  if (cloud.enabled !== true || recordOf(recordOf(pool?.engines).claude).active !== true) return undefined;
  const secrets = await readJson(path.join(home, ".storytree", "secrets.json"));
  const trigger = typeof cloud.trigger === "string" && cloud.trigger !== "" ? cloud.trigger : secrets?.CLOUD_TRIGGER_ID;
  const token = secrets?.CLOUD_TRIGGER_TOKEN;
  if (typeof trigger !== "string" || trigger === "" || typeof token !== "string" || token === "") return undefined;
  return { trigger, token, cap: typeof cloud.cap === "number" ? cloud.cap : 2 };
}

export async function poolLanes(home: string = homeDir()): Promise<string> {
  if (process.env.LANES_DIR) return process.env.LANES_DIR;
  const named = process.env.AGENT_POOL_CONFIG;
  const file = named || path.join(home, ".storytree", "agent-pool.json");
  const pool = await readJson(file);
  const unnamed = named || existsSync(file) ? "~/.storytree/agent-pool" : "~/storytree-lanes";
  return expanded(typeof pool?.lanes === "string" ? pool.lanes : unnamed, home);
}

export async function poolMachineUser(home: string = homeDir()): Promise<string | undefined> {
  const pool = await readJson(process.env.AGENT_POOL_CONFIG || path.join(home, ".storytree", "agent-pool.json"));
  return typeof pool?.machineUser === "string" && pool.machineUser !== "" ? pool.machineUser : undefined;
}

export async function liveCloudLanes(home: string = homeDir()): Promise<number> {
  const ledger = await readJson(path.join(await poolLanes(home), "pool-cloud.json"));
  return Array.isArray(ledger?.lanes) ? (ledger.lanes as readonly { readonly state?: unknown }[]).filter((lane) => lane?.state === "live").length : 0;
}

export async function withNamedLibraries<T>(server: Storytree | undefined, own: string, body: (others: readonly NamedLibrary[]) => Promise<T>): Promise<T> {
  const named = server === undefined ? [] : (await poolProjects()).map(({ name }) => name).filter((name) => name !== own);
  const held = server === undefined || named.length === 0 ? [] : await server.listProjects();
  const opened: NamedLibrary[] = [];
  try {
    for (const project of named.filter((name) => held.includes(name))) {
      const library = await server!.openProject(project, { create: false }).catch(() => undefined);
      if (library !== undefined) opened.push({ project, library });
    }
    return await body(opened);
  } finally {
    await Promise.all(opened.map(({ library }) => library.close()));
  }
}
