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
