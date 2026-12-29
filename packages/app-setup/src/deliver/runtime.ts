import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";

import { renameIntoPlace } from "@storytree/file-replacement";
import type { Architecture } from "./payload.js";

export interface Runtime {
  readonly url: string;
  readonly sha256: string;
  readonly entry?: string;
  readonly executableSha256?: string;
}

export const NODE_VERSION = "24.24.0";
const hashes: Record<Architecture, string> = {
  x64: "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e",
  arm64: "d195496fd982b3eb399836039a4e94a110c887aa500d33ac3e4c0a4f347de096",
};
export function windowsRuntime(arch: Architecture): Runtime {
  return { url: `https://nodejs.org/dist/v${NODE_VERSION}/win-${arch}/node.exe`, sha256: hashes[arch] };
}

export function macRuntime(arch: Architecture): Runtime & { entry: string; executableSha256: string } {
  if (arch !== "arm64") throw new Error("storytree on macOS supports Apple Silicon (arm64) only");
  const name = `node-v${NODE_VERSION}-darwin-arm64`;
  return {
    url: `https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.gz`,
    sha256: "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
    entry: `${name}/bin/node`,
    executableSha256: "83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37",
  };
}

export function linuxRuntime(arch: Architecture): Runtime & { entry: string; executableSha256: string } {
  if (arch !== "x64") throw new Error("storytree on Linux supports x64 only");
  const name = `node-v${NODE_VERSION}-linux-x64`;
  return {
    url: `https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.gz`,
    sha256: "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
    entry: `${name}/bin/node`,
    executableSha256: "33a44002e9325102d5c6b62ded489d780fa5de598991538bc3c83187718ce48f",
  };
}

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function stageRuntime(file: string, runtime: Runtime, download: typeof fetch = fetch, pause: (ms: number) => Promise<unknown> = sleep): Promise<void> {
  const expected = runtime.entry === undefined ? runtime.sha256 : runtime.executableSha256;
  if (expected === undefined) throw new Error("An archived Node runtime needs its executable's pinned hash");
  if (existsSync(file) && hash(readFileSync(file)) === expected) return;
  const downloaded = await downloadRuntime(runtime.url, download, pause);
  if (hash(downloaded) !== runtime.sha256) throw new Error("Node runtime checksum mismatch; the previous payload was kept");
  const bytes = runtime.entry === undefined ? downloaded : tarEntry(gunzipSync(downloaded), runtime.entry);
  if (hash(bytes) !== expected) throw new Error("Node runtime executable checksum mismatch; the previous payload was kept");
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.download`;
  try {
    writeFileSync(temp, bytes);
    chmodSync(temp, 0o755);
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

function tarEntry(tar: Buffer, wanted: string): Buffer {
  const text = (start: number, length: number) => tar.toString("utf8", start, start + length).split("\0", 1)[0]!;
  let longName: string | undefined;
  for (let offset = 0; offset + 512 <= tar.length;) {
    if (tar.subarray(offset, offset + 512).every((byte) => byte === 0)) break;
    const size = parseInt(text(offset + 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(tar[offset + 156] ?? 0);
    const prefix = text(offset + 345, 155);
    const name = longName ?? (prefix ? `${prefix}/${text(offset, 100)}` : text(offset, 100));
    const body = tar.subarray(offset + 512, offset + 512 + size);
    longName = undefined;
    if (type === "x") longName = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString("utf8"))?.[1];
    else if (type === "L") longName = body.toString("utf8").split("\0", 1)[0]!;
    else if ((type === "0" || type === "\0") && name.replace(/^\.\//, "") === wanted) return Buffer.from(body);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`Node runtime archive has no ${wanted}`);
}
