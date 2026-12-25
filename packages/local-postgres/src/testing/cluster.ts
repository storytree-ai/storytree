import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lchownSync, lstatSync, mkdtempSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { removeTemp } from "@storytree/test-waits";

import pg from "pg";

import { ensureCluster, findBinaries, start, type LocalPostgres } from "../index.js";
import { serverAccount } from "../server.js";

export const root = mkdtempSync(path.join(tmpdir(), "storytree-local-postgres-"));
export const exe = (tool: string): string => (process.platform === "win32" ? `${tool}.exe` : tool);
export const toolAccount = serverAccount();

const servers = new Set<LocalPostgres>();

export function keepForCleanUp(server: LocalPostgres): void {
  servers.add(server);
}

export async function removeRoot(): Promise<void> {
  for (const server of servers) await server.stop().catch(() => {});
  for (const entry of readdirSync(root)) {
    const dataDir = path.join(root, entry);
    if (existsSync(path.join(dataDir, "PG_VERSION")) && serverRunning(dataDir)) pgCtl(["-D", dataDir, "-m", "immediate", "-w", "stop"]);
  }
  await removeTemp(root, 2_000);
}

export async function freshCluster(name: string): Promise<string> {
  const template = path.join(root, "template");
  await ensureCluster(template);
  const dataDir = path.join(root, name);
  cpSync(template, dataDir, { recursive: true });
  keepOwner(template, dataDir);
  chmodSync(dataDir, 0o700);
  cpSync(`${template}.auth`, `${dataDir}.auth`, { recursive: true });
  chmodSync(`${dataDir}.auth`, 0o700);
  chmodSync(path.join(`${dataDir}.auth`, "installation.json"), 0o600);
  return dataDir;
}

export async function started(options: Parameters<typeof start>[0]): Promise<LocalPostgres> {
  const server = await start(options);
  keepForCleanUp(server);
  return server;
}

export async function stopped(server: LocalPostgres): Promise<void> {
  await server.stop();
  servers.delete(server);
}

export async function query(url: string, sql: string): Promise<unknown[]> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

export function pgCtl(args: string[]): number {
  return tool("pg_ctl", args);
}

export function tool(name: string, args: string[]): number {
  const result = spawnSync(path.join(findBinaries(), exe(name)), args, {
    stdio: "ignore",
    ...(toolAccount === undefined ? {} : { uid: toolAccount.uid, gid: toolAccount.gid }),
  });
  return result.status ?? 1;
}

function keepOwner(from: string, to: string): void {
  if (process.platform === "win32") return;
  const source = lstatSync(from);
  const copy = lstatSync(to);
  if (copy.uid !== source.uid || copy.gid !== source.gid) lchownSync(to, source.uid, source.gid);
  if (source.isDirectory()) for (const entry of readdirSync(from)) keepOwner(path.join(from, entry), path.join(to, entry));
}

export function occupy(): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

export function serverRunning(dataDir: string): boolean {
  return pgCtl(["-D", dataDir, "status"]) === 0;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}
