import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const RECORD_FOLDER = "storytree-session-start";
const RECORD_KEEP_MS = 24 * 60 * 60 * 1000;

export function recordOutcome({ root, session, outcome }) {
  if (typeof session !== "string" || session === "" || /[\\/]/.test(session) || session.startsWith(".")) return;
  const found = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", RECORD_FOLDER], { cwd: root, encoding: "utf8", timeout: 5_000, windowsHide: true });
  const folder = found.status === 0 ? found.stdout.trim() : "";
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  const now = Date.now();
  for (const name of readdirSync(folder)) {
    const file = path.join(folder, name);
    try {
      if (now - statSync(file).mtimeMs > RECORD_KEEP_MS) rmSync(file, { force: true });
    } catch {
    }
  }
  writeFileSync(path.join(folder, `${session}.json`), JSON.stringify(outcome));
}

export function sessionOf(text) {
  try {
    const id = JSON.parse(text)?.session_id;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

export function outcomeOf({ install, node, joined, loaded }) {
  const errors = [install, node, joined?.why, loaded?.message].filter(Boolean);
  const outcome = { ok: errors.length === 0 && loaded?.ok !== false };
  if (errors.length > 0) outcome.error = errors.join("\n");
  if (joined?.ok && joined.done) outcome.library = { reachable: true };
  else if (joined?.ok === false) outcome.library = { reachable: false, error: joined.why };
  return outcome;
}

export function recordSession({ root, stdin, install, node, joined, loaded }) {
  try {
    if (stdin.isTTY) return;
    recordOutcome({ root, session: sessionOf(stdin.read()), outcome: outcomeOf({ install, node, joined, loaded }) });
  } catch {
  }
}
