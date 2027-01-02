import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export type Architecture = "x64" | "arm64";
export interface InstalledTools {
  readonly dir: string;
  readonly app: string;
  readonly node: string;
  readonly mcp: string;
  readonly hook: string;
  readonly setup: string;
  readonly cli: string;
  readonly deliver: string;
}

const scripts = ["storytree-mcp.mjs", "storytree-hook.mjs", "storytree-setup.mjs", "storytree.mjs", "storytree-deliver.mjs"];
const launcher = "storytree-launcher.exe";
const digest = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

export function toolPaths(installDir: string): InstalledTools {
  const root = path.resolve(installDir);
  return toolsIn(path.join(root, "resources", "agent-tools"), path.join(root, "storytree-0.3.exe"));
}

export function writePayloadManifest(dir: string, arch: Architecture, nodeVersion: string): void {
  for (const file of ["node.exe", launcher, ...scripts]) {
    if (!existsSync(path.join(dir, file))) throw new Error(`Missing payload file: ${file}`);
  }
  const files: Record<string, string> = {};
  function visit(relative: string): void {
    for (const entry of readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (name === "payload.json") continue;
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) files[name] = digest(path.join(dir, name));
      else throw new Error(`Unsupported payload file: ${name}`);
    }
  }
  visit("");
  writeFileSync(path.join(dir, "payload.json"), JSON.stringify({ schema: 1, arch, nodeVersion, files }, null, 2) + "\n");
}

export function verifyPayload(installDir: string, arch: Architecture): InstalledTools {
  const tools = toolPaths(installDir);
  verifyTools(tools.dir, arch);
  if (!existsSync(tools.app)) throw new Error(`Missing app executable: ${tools.app}`);
  return tools;
}

function verifyTools(dir: string, arch: Architecture): void {
  const payload = JSON.parse(readFileSync(path.join(dir, "payload.json"), "utf8")) as {
    schema?: unknown; arch?: unknown; nodeVersion?: unknown; files?: Record<string, unknown>;
  };
  if (payload.schema !== 1 || typeof payload.nodeVersion !== "string" || !/^24\./.test(payload.nodeVersion) || !payload.files) throw new Error("Unsupported tool payload");
  if (payload.arch !== arch) throw new Error(`Tool runtime architecture ${String(payload.arch)} does not match ${arch}`);
  for (const file of ["node.exe", launcher, ...scripts]) {
    if (!(file in payload.files)) throw new Error(`Missing payload entry: ${file}`);
  }
  for (const [file, expected] of Object.entries(payload.files)) {
    if (!/^[\w@./-]+$/.test(file) || file.split("/").some((part) => part === ".." || part === "") || path.isAbsolute(file)) throw new Error(`Unsafe payload path: ${file}`);
    if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected) || digest(path.join(dir, file)) !== expected) throw new Error(`Damaged payload file: ${file}`);
  }
}

function toolsIn(dir: string, app: string): InstalledTools {
  return {
    dir, app, node: path.join(dir, "node.exe"),
    mcp: path.join(dir, scripts[0]!), hook: path.join(dir, scripts[1]!), setup: path.join(dir, scripts[2]!),
    cli: path.join(dir, scripts[3]!), deliver: path.join(dir, scripts[4]!),
  };
}

export interface Moving {
  rename?(from: string, to: string): void;
  pause?(ms: number): Promise<void>;
}

async function moveFolder(from: string, to: string, placed: () => boolean, { rename = renameSync, pause = sleep }: Moving): Promise<void> {
  for (let waits = 0; !placed(); waits++) {
    try { return rename(from, to); } catch (error) {
      const held = ["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code!);
      if (!held || waits === 240) {
        if (placed()) return;
        throw error;
      }
      await pause(250);
    }
  }
}

export async function stageTools(installDir: string, home: string, arch: Architecture, moving: Moving = {}): Promise<InstalledTools> {
  const installed = verifyPayload(installDir, arch);
  const build = createHash("sha256").update(readFileSync(path.join(installed.dir, "payload.json"))).digest("hex").slice(0, 16);
  const dir = path.join(home, "app-tools", build);
  const whole = (): boolean => {
    try { verifyTools(dir, arch); return true; } catch { return false; }
  };
  if (!whole()) {
    const next = `${dir}.next-${process.pid}`;
    rmSync(next, { recursive: true, force: true });
    mkdirSync(path.dirname(dir), { recursive: true });
    cpSync(installed.dir, next, { recursive: true });
    try {
      if (existsSync(dir)) {
        const old = `${dir}.old-${process.pid}`;
        await moveFolder(dir, old, whole, moving);
        rmSync(old, { recursive: true, force: true });
      }
      await moveFolder(next, dir, whole, moving);
    } finally { rmSync(next, { recursive: true, force: true }); }
    verifyTools(dir, arch);
  }
  return toolsIn(dir, installed.app);
}

export function clearOlderTools(home: string, keep: string, remove: (file: string) => void = (file) => rmSync(file, { force: true }), named: (name: string) => boolean = () => false): void {
  const root = path.join(home, "app-tools");
  let names: string[];
  try { names = readdirSync(root); } catch { return; }
  for (const name of names) {
    const dir = path.join(root, name);
    if (dir === keep || /\.next-\d+$/.test(name) || named(name)) continue;
    try {
      remove(path.join(dir, "node.exe"));
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}
