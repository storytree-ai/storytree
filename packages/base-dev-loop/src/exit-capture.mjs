import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

const LISTING_LIMIT_MS = 10_000;
const THREAD_GAP_MS = 2_000;

export function treeRows(table, pid) {
  const children = Map.groupBy(table, (row) => row.ppid);
  const found = table.filter((row) => row.pid === pid);
  const seen = new Set([pid]);
  const walk = (parent, parentCreatedMs) => {
    for (const row of children.get(parent) ?? []) {
      if (seen.has(row.pid)) continue;
      if (row.createdMs != null && row.createdMs < parentCreatedMs) continue;
      seen.add(row.pid);
      found.push(row);
      walk(row.pid, row.createdMs);
    }
  };
  walk(pid, found[0]?.createdMs);
  return found;
}

function powershellJson(script) {
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: LISTING_LIMIT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) return reject(error);
      try {
        resolve(JSON.parse(stdout.trim() || "[]"));
      } catch (parseError) {
        reject(parseError);
      }
    });
  });
}

export function windowsProcesses() {
  return powershellJson("ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; cpuMs = [math]::Round(([double]$_.KernelModeTime + [double]$_.UserModeTime) / 10000); createdMs = if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } else { $null }; commandLine = $_.CommandLine } })");
}

export function windowsThreads(pids) {
  const filter = pids.map((pid) => `ProcessHandle='${Number(pid)}'`).join(" OR ");
  if (filter === "") return Promise.resolve([]);
  return powershellJson(`ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Thread -Filter "${filter}" | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessHandle; tid = [int]$_.Handle; cpuMs = [double]$_.KernelModeTime + [double]$_.UserModeTime; waitReason = $_.ThreadWaitReason; state = $_.ThreadState } })`);
}

export async function captureExit({ child, root, readLines, exitHung, listProcesses, listThreads, limitMs, to }) {
  const saved = { tree: undefined, threads: [], step: "the process listing" };
  let written = false;
  const save = (extra) => {
    if (written) return;
    written = true;
    const lastEnded = new Map();
    for (const entry of readLines()) if (entry.event === "end" && entry.fullName !== undefined) lastEnded.set(entry.file, entry.fullName);
    const files = exitHung.map((file) => {
      const relative = path.relative(root, file).replaceAll("\\", "/");
      const alive = saved.tree?.some((row) => row.commandLine?.replaceAll("\\", "/").includes(relative) === true);
      return { file: relative, lastEnded: lastEnded.get(file), alive };
    });
    writeFileSync(to, JSON.stringify({ files, processes: saved.tree ?? [], threads: saved.threads, ...extra }));
  };
  const capture = async () => {
    saved.tree = treeRows(await listProcesses(), child.pid);
    const pids = saved.tree.map((row) => row.pid);
    for (const [index, pause] of [0, THREAD_GAP_MS].entries()) {
      saved.step = `the ${index === 0 ? "first" : "second"} thread listing`;
      await new Promise((done) => setTimeout(done, pause));
      const at = new Date().toISOString();
      saved.threads.push({ at, rows: await listThreads(pids) });
    }
    save({});
  };
  let timer;
  try {
    await Promise.race([capture(), new Promise((done) => (timer = setTimeout(() => {
      try {
        save({ cut: `cut at its ${limitMs} ms bound while waiting on ${saved.step}` });
      } catch {}
      done();
    }, limitMs)))]);
  } catch (error) {
    try {
      save({ error: error instanceof Error ? error.message : String(error) });
    } catch {}
  }
  clearTimeout(timer);
}
