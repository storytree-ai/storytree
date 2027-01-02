import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { renameIntoPlace } from "@storytree/file-replacement";
import type { Architecture } from "./payload.js";

export interface Runtime {
  readonly url: string;
  readonly sha256: string;
}

export const NODE_VERSION = "24.24.0";
const hashes: Record<Architecture, string> = {
  x64: "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e",
  arm64: "d195496fd982b3eb399836039a4e94a110c887aa500d33ac3e4c0a4f347de096",
};
export function windowsRuntime(arch: Architecture): Runtime {
  return { url: `https://nodejs.org/dist/v${NODE_VERSION}/win-${arch}/node.exe`, sha256: hashes[arch] };
}

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function stageRuntime(file: string, runtime: Runtime, download: typeof fetch = fetch, pause: (ms: number) => Promise<unknown> = sleep): Promise<void> {
  if (existsSync(file) && hash(readFileSync(file)) === runtime.sha256) return;
  const bytes = await downloadRuntime(runtime.url, download, pause);
  if (hash(bytes) !== runtime.sha256) throw new Error("Node runtime checksum mismatch; the previous payload was kept");
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.download`;
  try {
    writeFileSync(temp, bytes);
    await renameIntoPlace(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

async function downloadRuntime(url: string, download: typeof fetch, pause: (ms: number) => Promise<unknown>, waits = [2000, 4000, 6000]): Promise<Uint8Array> {
  let reason: string;
  let passing = true;
  try {
    const response = await download(url, { signal: AbortSignal.timeout(180_000) });
    if (response.ok) return new Uint8Array(await response.arrayBuffer());
    reason = `HTTP ${response.status}`;
    passing = response.status >= 500 || response.status === 408 || response.status === 429;
  } catch (error) {
    const cause = ((error as Error).cause ?? error) as NodeJS.ErrnoException;
    reason = cause.message || cause.code || String(cause);
  }
  const [wait, ...rest] = waits;
  if (!passing || wait === undefined) throw new Error(`Node runtime download from ${url} failed: ${reason}`);
  await pause(wait);
  return downloadRuntime(url, download, pause, rest);
}
