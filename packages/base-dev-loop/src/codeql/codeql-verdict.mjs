import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MAIN = "refs/heads/main";
const PAGE = 100;

export function failsCheck(alert) {
  const level = alert.rule?.security_severity_level;
  if (level !== undefined && level !== null) return level === "high" || level === "critical";
  return alert.rule?.severity === "error";
}

export function codeqlVerdict({ enabled, ref, onRef = [], onMain = [] }) {
  if (enabled !== "true") {
    return { red: false, alerts: [], reason: "CODEQL_ADVANCED_SETUP is not true: nothing was judged." };
  }
  if (ref === MAIN) {
    return { red: false, alerts: [], reason: "main is judged against itself: no new alert." };
  }
  const known = new Set(onMain.map((alert) => alert.number));
  const alerts = onRef
    .filter((alert) => failsCheck(alert) && !known.has(alert.number))
    .map((alert) => alert.number)
    .sort((a, b) => a - b);
  if (!alerts.length) {
    return { red: false, alerts, reason: "No CodeQL alert at high or above is open here and not on main." };
  }
  return {
    red: true,
    alerts,
    reason: `CodeQL alerts open here and not on main, at high or above: ${alerts.map((number) => `#${number}`).join(", ")}.`,
  };
}

export async function readAlerts(ref, { fetch = globalThis.fetch, token, api, repo }) {
  const alerts = [];
  for (let page = 1; ; page += 1) {
    const url = `${api}/repos/${repo}/code-scanning/alerts?ref=${encodeURIComponent(ref)}&state=open&tool_name=CodeQL&per_page=${PAGE}&page=${page}`;
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" } });
    if (!response.ok) throw new Error(`reading the CodeQL alerts on ${ref} failed: HTTP ${response.status}`);
    const batch = await response.json();
    alerts.push(...batch);
    if (batch.length < PAGE) return alerts;
  }
}

async function main([command, dir]) {
  const { CODEQL_ADVANCED_SETUP: enabled, CODEQL_REF: ref } = process.env;
  const judging = enabled === "true" && ref !== MAIN;
  if (command === "read") {
    if (!judging) return;
    const options = { token: process.env.GITHUB_TOKEN, api: process.env.GITHUB_API_URL, repo: process.env.GITHUB_REPOSITORY };
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "ref.json"), JSON.stringify(await readAlerts(ref, options)));
    await writeFile(join(dir, "main.json"), JSON.stringify(await readAlerts(MAIN, options)));
    return;
  }
  const read = async (name) => (judging ? JSON.parse(await readFile(join(dir, name), "utf8")) : []);
  const verdict = codeqlVerdict({ enabled, ref, onRef: await read("ref.json"), onMain: await read("main.json") });
  console.log(verdict.red ? `::error::${verdict.reason}` : verdict.reason);
  if (verdict.red) process.exitCode = 1;
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.log(`::error::${error.message}`);
    process.exitCode = 1;
  });
}
