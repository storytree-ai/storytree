import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, createReadStream, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, rmSync, writeSync } from "node:fs";
import path from "node:path";

import { renameIntoPlace } from "@storytree/file-replacement";

import type { ProjectSnapshot, SnapshotPage } from "../open/snapshot.js";
import type { Storytree } from "../open/storytree.js";

export const BACKUPS_KEPT = 14;

const SNAPSHOT_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/;
const PARTIAL_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json\.partial$/;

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
      refuseTaken(file);
      if (process.platform === "win32") windowsPermissions([{ file: `${file}.partial`, kind: "create" }]);
      await writeSnapshot(`${file}.partial`, first, pages, stringify);
      refuseTaken(file, `${file}.partial`);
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

function alreadyExists(file: string): Error {
  return Object.assign(new Error(`The snapshot already exists: ${file}`), { code: "EEXIST" });
}

function refuseTaken(file: string, partial?: string): void {
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return;
  if (partial !== undefined) rmSync(partial);
  throw alreadyExists(file);
}

function privateDirectories(dirs: string[]): void {
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error(`Backup folder is not a directory: ${dir}`);
    if (process.platform !== "win32") chmodSync(dir, 0o700);
  }
  if (process.platform === "win32") windowsPermissions(dirs.map(file => ({ file, kind: "directory" })));
}

export function repairBackupPermissions(dir: string): void {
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
  const script = `Import-Module ($PSHOME + '\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1')
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$entries = ConvertFrom-Json ([Console]::In.ReadToEnd())
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
# SetAccessControl/SetNamedSecurityInfo propagate removal of inherited rules into unrelated files.
# This supported legacy API changes only the named object (including its protected-DACL flag).
# https://learn.microsoft.com/windows/win32/api/securitybaseapi/nf-securitybaseapi-setfilesecurityw
# Bound in memory: Add-Type would start csc.exe, whose cold compile has run past 30 s on a loaded Windows CI runner.
$type = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('BackupPermissions'), [Reflection.Emit.AssemblyBuilderAccess]::Run).DefineDynamicModule('BackupPermissions').DefineType('BackupPermissions', 'Public, Class')
$method = $type.DefineMethod('SetFileSecurityW', 'Public, Static, PinvokeImpl', [bool], [Type[]]@([string], [uint32], [byte[]]))
$dllImport = [Runtime.InteropServices.DllImportAttribute]
$fields = [Reflection.FieldInfo[]]@($dllImport.GetField('SetLastError'), $dllImport.GetField('CharSet'), $dllImport.GetField('EntryPoint'))
$method.SetCustomAttribute([Reflection.Emit.CustomAttributeBuilder]::new($dllImport.GetConstructor([Type[]]@([string])), [object[]]@('advapi32.dll'), $fields, [object[]]@($true, [Runtime.InteropServices.CharSet]::Unicode, 'SetFileSecurityW')))
$native = $type.CreateType()
foreach ($entry in $entries) {
  $acl = if ($entry.kind -eq 'directory') { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
  $acl.SetOwner($owner)
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($owner, 'FullControl', 'Allow'))
  if ($entry.kind -eq 'create') {
    try {
      $stream = [IO.FileStream]::new($entry.file, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $acl)
      $stream.Dispose()
    } catch {
      $code = $_.Exception.GetBaseException().HResult -band 0xffff
      if ($code -eq 80 -or $code -eq 183) { exit 73 } # ERROR_FILE_EXISTS / ERROR_ALREADY_EXISTS
      throw
    }
  } else {
    # OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION (0x80000005)
    if (-not $native::SetFileSecurityW($entry.file, [uint32]2147483653, $acl.GetSecurityDescriptorBinaryForm())) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
  }
}`;
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PSMODULEPATH") delete env[key];
  try {
    execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { input: JSON.stringify(entries), env, windowsHide: true, timeout: 120_000, stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    if ((error as { status?: number }).status !== 73) throw error;
    throw alreadyExists(entries.find(({ kind }) => kind === "create")!.file);
  }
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
