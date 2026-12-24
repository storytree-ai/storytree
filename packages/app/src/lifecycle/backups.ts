import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, createReadStream, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, rmSync, writeSync } from "node:fs";
import path from "node:path";

import { renameIntoPlace } from "@storytree/file-replacement";
import type { ProjectSnapshot, SnapshotPage, Storytree } from "@storytree/library";

export const BACKUP_EVERY_MS = 24 * 60 * 60 * 1000;
export const BACKUPS_KEPT = 14;

const SNAPSHOT_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/;
const PARTIAL_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json\.partial$/;
const SOONEST_MS = 60 * 1000;

export interface BackUpOptions {
  readonly storytree: Pick<Storytree, "snapshotPages">;
  readonly projects: readonly string[];
  readonly dir: string;
  readonly now?: Date;
  readonly keep?: number;
  readonly stringify?: (value: unknown) => string;
}

export async function backUp({ storytree, projects, dir, now = new Date(), keep = BACKUPS_KEPT, stringify = JSON.stringify }: BackUpOptions): Promise<string[]> {
  repairBackupPermissions(dir);
  const name = `${now.toISOString().replace(/[:.]/g, "-")}.json`;
  const written: string[] = [];
  for (const project of projects) {
    const pages = storytree.snapshotPages(project)[Symbol.asyncIterator]();
    try {
      const first = await pages.next();
      const folder = path.join(dir, project);
      privateDirectories([dir, folder]);
      for (const stale of readdirSync(folder).filter((entry) => PARTIAL_FILE.test(entry))) rmSync(path.join(folder, stale));
      const file = path.join(folder, name);
      if (process.platform === "win32") windowsPermissions([{ file: `${file}.partial`, kind: "create" }]);
      await writeSnapshot(`${file}.partial`, first, pages, stringify);
      await renameIntoPlace(`${file}.partial`, file);
      written.push(file);
      const snapshots = readdirSync(folder).filter((entry) => SNAPSHOT_FILE.test(entry)).sort();
      for (const old of snapshots.slice(0, Math.max(0, snapshots.length - keep))) rmSync(path.join(folder, old));
    } finally {
      await pages.return?.();
    }
  }
  return written;
}

function privateDirectories(dirs: string[]): void {
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error(`Backup folder is not a directory: ${dir}`);
    if (process.platform !== "win32") chmodSync(dir, 0o700);
  }
  if (process.platform === "win32") windowsPermissions(dirs.map(file => ({ file, kind: "directory" })));
}

function repairBackupPermissions(dir: string): void {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat === undefined) return;
  if (!stat.isDirectory()) throw new Error(`Backup folder is not a directory: ${dir}`);
  const entries: WindowsPermission[] = [];
  const repair = (entry: WindowsPermission): void => {
    if (process.platform === "win32") entries.push(entry);
    else chmodSync(entry.file, entry.kind === "directory" ? 0o700 : 0o600);
  };
  repair({ file: dir, kind: "directory" });
  for (const project of readdirSync(dir, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const folder = path.join(dir, project.name);
    repair({ file: folder, kind: "directory" });
    for (const file of readdirSync(folder, { withFileTypes: true })) {
      if (file.isFile() && (SNAPSHOT_FILE.test(file.name) || PARTIAL_FILE.test(file.name))) {
        repair({ file: path.join(folder, file.name), kind: "file" });
      }
    }
  }
  if (process.platform === "win32") windowsPermissions(entries);
}

type WindowsPermission = { file: string; kind: "directory" | "file" | "create" };

function windowsPermissions(entries: WindowsPermission[]): void {
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$entries = ConvertFrom-Json ([Console]::In.ReadToEnd())
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
# SetAccessControl/SetNamedSecurityInfo propagate removal of inherited rules into unrelated files.
# This supported legacy API changes only the named object (including its protected-DACL flag).
# https://learn.microsoft.com/windows/win32/api/securitybaseapi/nf-securitybaseapi-setfilesecurityw
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class BackupPermissions {
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool SetFileSecurityW(string name, uint information, byte[] descriptor);
  public static void Set(string name, byte[] descriptor) {
    // OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION
    if (!SetFileSecurityW(name, 0x80000005, descriptor)) throw new Win32Exception(Marshal.GetLastWin32Error());
  }
}
'@
foreach ($entry in $entries) {
  $acl = if ($entry.kind -eq 'directory') { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
  $acl.SetOwner($owner)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($owner, 'FullControl', 'Allow'))
  if ($entry.kind -eq 'create') {
    $stream = [IO.FileStream]::new($entry.file, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $acl)
    $stream.Dispose()
  } else {
    [BackupPermissions]::Set($entry.file, $acl.GetSecurityDescriptorBinaryForm())
  }
}`;
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PSMODULEPATH") delete env[key];
  execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { input: JSON.stringify(entries), env, windowsHide: true, timeout: 120_000, stdio: ["pipe", "pipe", "pipe"] });
}

const WRITE_CHUNK = 1 << 20;

async function writeSnapshot(partial: string, first: IteratorResult<SnapshotPage>, pages: AsyncIterator<SnapshotPage>, stringify: (value: unknown) => string): Promise<void> {
  const fd = openSync(partial, process.platform === "win32" ? "r+" : "wx", 0o600);
  try {
    let pending = "";
    const put = (text: string): void => {
      pending += text;
      if (pending.length >= WRITE_CHUNK) { writeSync(fd, pending); pending = ""; }
    };
    const flush = (): void => {
      if (pending.length > 0) { writeSync(fd, pending); pending = ""; }
    };
    const sections = ["records", "history", "healthRuns", "functionDescriptions", "media"] as const;
    let at = 0;
    let rows = 0;
    const enter = (key: (typeof sections)[number]): void => {
      const target = sections.indexOf(key);
      for (let next = at + 1; next <= target; next++) {
        if (next !== target && next !== 1) continue;
        put(rows === 0 ? "" : "\n");
        put(`],"${sections[next]}":[\n`);
        rows = 0;
      }
      at = Math.max(at, target);
    };
    for (let next = first; !next.done; next = await pages.next()) {
      const page = next.value;
      if ("head" in page) {
        put(`${stringify(page.head).slice(0, -1)}${Object.keys(page.head).length === 0 ? "" : ","}"records":[\n`);
      } else {
        const key = "records" in page ? "records" : "history" in page ? "history" : "healthRuns" in page ? "healthRuns" : "functionDescriptions" in page ? "functionDescriptions" : "media";
        enter(key);
        for (const item of (page as unknown as Record<string, readonly unknown[]>)[key]!) put(`${rows++ === 0 ? "" : ",\n"}${stringify(item)}`);
      }
      flush();
    }
    enter("history");
    put(rows === 0 ? "" : "\n");
    put("]}\n");
    flush();
  } finally {
    closeSync(fd);
  }
}

async function* linesOf(file: string): AsyncGenerator<string> {
  const trim = (line: string): string => (line.endsWith("\r") ? line.slice(0, -1) : line);
  let pieces: string[] = [];
  for await (const chunk of createReadStream(file, "utf8") as AsyncIterable<string>) {
    let start = 0;
    for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
      pieces.push(chunk.slice(start, end));
      yield trim(pieces.join(""));
      pieces = [];
      start = end + 1;
    }
    if (start < chunk.length) pieces.push(chunk.slice(start));
  }
  yield trim(pieces.join(""));
}

export async function readBackup(file: string): Promise<ProjectSnapshot> {
  let snapshot: ProjectSnapshot | undefined;
  let list: "records" | "history" | "healthRuns" | "functionDescriptions" | "media" | undefined;
  for await (const line of linesOf(file)) {
    if (snapshot === undefined) {
      if (!line.endsWith(`"records":[`)) return JSON.parse(line) as ProjectSnapshot;
      snapshot = { ...JSON.parse(`${line.slice(0, -`"records":[`.length).replace(/,$/, "")}}`), records: [], history: [] } as ProjectSnapshot;
      list = "records";
    } else if (line === `],"history":[`) list = "history";
    else if (line === `],"healthRuns":[`) [list, snapshot.healthRuns] = ["healthRuns", []];
    else if (line === `],"functionDescriptions":[`) [list, snapshot.functionDescriptions] = ["functionDescriptions", []];
    else if (line === `],"media":[`) [list, snapshot.media] = ["media", []];
    else if (line === "]}") list = undefined;
    else if (list !== undefined) snapshot[list]!.push(JSON.parse(line.endsWith(",") ? line.slice(0, -1) : line));
    else if (line !== "") throw new Error(`Not a snapshot file: ${file}`);
  }
  if (snapshot === undefined || list !== undefined) throw new Error(`Snapshot file is not whole: ${file}`);
  return snapshot;
}

export function newestSnapshot(dir: string, project: string): Date | undefined {
  const folder = path.join(dir, project);
  let entries: string[];
  try { entries = readdirSync(folder); } catch { return undefined; }
  for (const entry of entries.filter((name) => SNAPSHOT_FILE.test(name)).sort().reverse()) {
    if (!whole(path.join(folder, entry))) continue;
    const [day, time] = entry.slice(0, -".json".length).split("T") as [string, string];
    const [h, m, s, ms] = time.slice(0, -1).split("-");
    return new Date(`${day}T${h}:${m}:${s}.${ms}Z`);
  }
  return undefined;
}

function whole(file: string): boolean {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    if (size < 2) return false;
    const end = Buffer.alloc(2);
    readSync(fd, end, 0, 2, size - 2);
    return end.toString() === "}\n";
  } finally {
    closeSync(fd);
  }
}

export function keepBackups(options: {
  storytree: Pick<Storytree, "listProjects" | "snapshotPages">;
  dir: string;
  log: (message: string) => void;
}) {
  let taking = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const arm = (wait: number): void => {
    if (stopped) return;
    timer = setInterval(() => void take(), Math.max(SOONEST_MS, wait));
    timer.unref();
  };
  const take = async (): Promise<void> => {
    if (taking || stopped) return;
    taking = true;
    clearInterval(timer);
    let wait = BACKUP_EVERY_MS;
    try {
      repairBackupPermissions(options.dir);
      const projects = await options.storytree.listProjects();
      const now = Date.now();
      const due = projects.filter((project) => (newestSnapshot(options.dir, project)?.getTime() ?? -Infinity) + BACKUP_EVERY_MS <= now);
      if (due.length > 0) {
        const written = await backUp({ ...options, projects: due });
        options.log(`backups: ${written.length} project snapshot${written.length === 1 ? "" : "s"} in ${options.dir}`);
      }
      const marks = projects.map((project) => (newestSnapshot(options.dir, project)?.getTime() ?? -Infinity) + BACKUP_EVERY_MS);
      if (marks.length > 0) wait = Math.min(...marks) - Date.now();
    } catch (error) {
      options.log(`backups: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      taking = false;
      arm(wait);
    }
  };
  void take();
  return {
    canRestart: () => !taking,
    stop: () => { stopped = true; clearInterval(timer); },
  };
}
