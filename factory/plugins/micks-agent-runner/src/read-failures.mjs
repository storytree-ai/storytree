import { WORKSPACE_ROOTS } from "@storytree/base-dev-loop/test-scope";

import { FOLLOWERS } from "./release-watch.mjs";

export const redJob = (job) => job.steps > 0 && (job.conclusion === "failure" || job.conclusion === "timed_out") && !FOLLOWERS.has(job.name);

export function reachOf(files) {
  return new Set(files.map((file) => PACKAGE.exec(file.slice(0, file.lastIndexOf("/")))?.[1]).filter(Boolean));
}

const PACKAGE = new RegExp(`^((?:${WORKSPACE_ROOTS.join("|")})/[^/]+)`);

function between(line, opening, end) {
  const part = line.slice(Math.max(line.lastIndexOf("\r"), 0), end);
  const found = opening.exec(part);
  return found ? part.slice(found.index + found[0].length) || undefined : undefined;
}

const KILLED = "killed mid-test: ";
const ENTRY_END = /^(?:$|; killed mid-test: |, \d+ skipped|; [^;]*: its exit was waited on|; timed out at the per-test limit)/;

function listedKilled(row, name) {
  for (let at = row.indexOf(KILLED); at >= 0; at = row.indexOf(KILLED, at + 1)) {
    const named = row.indexOf(" › ", at) + 3;
    if (row.startsWith(name, named) && ENTRY_END.test(row.slice(named + name.length))) return true;
  }
  return false;
}

function failedTest(line) {
  const stamp = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
  const cells = line.split("\t");
  const printed = stamp.test(cells[2]?.trimStart()) ? cells.slice(2).join("\t") : line;
  const said = printed.trimStart().replace(stamp, "").trimStart();
  if (!said.startsWith("✖ ")) return undefined;
  const rest = said.slice(2).trimEnd();
  const open = rest.lastIndexOf(" (");
  if (open < 1 || !rest.endsWith("ms)") || !/^\d+(?:\.\d+)?$/.test(rest.slice(open + 2, -3))) return undefined;
  return rest.slice(0, open);
}

export function readFailures(runs, reach) {
  const units = new Set(), tests = new Set(), where = {};
  let outside = true;
  for (const job of runs.flatMap((one) => one.jobs).filter(redJob)) {
    const failed = new Set(), killed = new Map(), midTest = new Map(), found = [];
    let heading, raw, listed;
    for (const line of (job.log ?? "").split("\n")) {
      const ended = line.trimEnd();
      const head = ended.endsWith(" ===") ? between(ended, /\s=== /, ended.length - 4) : undefined;
      if (head) [raw, heading] = [head, PACKAGE.exec(head)?.[1]];
      const repeat = /\brepeat: \d+ new tests?, \d+ times each: (.+)$/.exec(line)?.[1];
      if (repeat) {
        raw = heading = undefined;
        listed = repeat.split("; ").map((entry) => [PACKAGE.exec(entry)?.[1], entry]);
      }
      const unit = /\sFAIL {4}(\S+)/.exec(line)?.[1];
      if (unit) {
        failed.add(unit);
        units.add(unit);
        if (PACKAGE.exec(unit)?.[1] !== unit || reach.has(unit)) outside = false;
        const files = line.split("; ").filter((part) => part.includes(": its last reported test ended"))
          .map((part) => part.slice(0, part.indexOf(": its last reported test ended")).split(" ").pop());
        if (files.length) killed.set(unit, files);
        if (line.includes(KILLED)) midTest.set(unit, line.trimEnd());
      }
      const test = failedTest(line);
      if (test) found.push([test, listed ? listed.find(([, entry]) => entry.endsWith(` › ${test}`))?.[0] : heading, raw, !!listed]);
    }
    if (!failed.size) outside = false;
    for (const [unit, files] of killed) for (const file of files) {
      tests.add(file);
      where[file] ??= unit;
    }
    const only = failed.size === 1 ? [...failed][0] : undefined;
    for (const [test, placed, file, repeated] of found) {
      const unit = placed ?? (repeated ? undefined : only);
      if ((killed.has(unit) || killed.has(file)) && !/\s/.test(test) && /[\\/]/.test(test)) continue;
      if (listedKilled(midTest.get(unit) ?? "", test)) continue;
      tests.add(test);
      if (unit) where[test] ??= unit;
    }
  }
  if (!units.size) outside = false;
  return { outside, units: [...units], tests: [...tests], where, runs: runs.map(({ id, attempt, repo }) => ({ id, attempt, repo })),
    key: runs.map((one) => `${one.id}:${one.attempt}`).join(",") };
}
