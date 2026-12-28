import { reach } from "./reach.mjs";

export const ACCEPTED_BY = "acceptance run";

const OBSERVED = ["pass", "fail", "not-observed"];

export function readObservations(text) {
  const run = JSON.parse(text);
  for (const field of ["story", "commit", "evidence"]) {
    if (typeof run[field] !== "string" || run[field].trim() === "") throw new Error(`the observations have no ${field}: an acceptance verdict is written with its story, commit and evidence path`);
  }
  if (!Array.isArray(run.checks)) throw new Error("the observations have no checks");
  for (const check of run.checks) {
    if (typeof check.contract !== "string" || typeof check.name !== "string") throw new Error(`a check has no contract number or name: ${JSON.stringify(check)}`);
    if (!OBSERVED.includes(check.observed)) {
      throw new Error(`check "${check.name}" (${check.contract}) is observed as ${JSON.stringify(check.observed)}; a harness observes pass, fail or not-observed`);
    }
    if (check.read !== undefined && !(Array.isArray(check.read?.opened) && check.read.opened.every((picture) => typeof picture === "string"))) {
      throw new Error(`check "${check.name}" (${check.contract}) is a drive's check with no list of the pictures its drive agent judged it from: give read.opened, each picture it judged it from`);
    }
  }
  return run;
}

export function mintAcceptance({ contracts, checks }) {
  const verdicts = new Map();
  const seen = checks.map((check) => (check.read !== undefined && check.read.opened.length === 0 ? { ...check, observed: "not-observed", name: `${check.name}: its drive agent judged it from no picture` } : check));
  for (const number of contracts) {
    const own = seen.filter((check) => check.contract === number);
    const counts = {
      passed: own.filter(({ observed }) => observed === "pass").length,
      failed: own.filter(({ observed }) => observed === "fail").length,
      skipped: own.filter(({ observed }) => observed === "not-observed").length,
      total: own.length,
    };
    const tally = `${counts.passed}/${counts.total} checks passed`;
    if (counts.failed > 0) verdicts.set(number, { number, state: "failing", ...counts, note: tally });
    else if (counts.total === 0) verdicts.set(number, { number, state: "not-checked", ...counts, reason: "no checks" });
    else if (counts.skipped > 0) {
      const unseen = own.filter(({ observed }) => observed === "not-observed").map(({ name }) => name);
      verdicts.set(number, { number, state: "not-checked", ...counts, reason: `${counts.skipped} of ${counts.total} checks not observed (${unseen.join("; ")})` });
    } else verdicts.set(number, { number, state: "passing", ...counts, note: tally });
  }
  return verdicts;
}

export async function recordAcceptance(library, contractIds, verdicts, { commit, evidence, note }) {
  const said = note === undefined || note.trim() === "" ? "" : `, ${note.trim()}`;
  const withEvidence = new Map(
    [...verdicts].map(([number, verdict]) => [number, verdict.note === undefined ? verdict : { ...verdict, note: `${verdict.note}${said}, evidence ${evidence}` }]),
  );
  const { recordHealth } = await reach(process.cwd(), "@storytree/ci-health", ["@storytree/repo-checks/library-server"]);
  return recordHealth(library, contractIds, withEvidence, { by: ACCEPTED_BY, source: "local", commit });
}

export function reportedStates(text) {
  if (text === undefined) return undefined;
  if (/^No history for /m.test(text)) return [];
  const writes = [];
  let seq;
  for (const line of text.replace(/\r/g, "").split("\n")) {
    const entry = /^\s+(\d+)\s+\S+\s+(?:created|updated|retired)\b/.exec(line);
    if (entry) {
      if (seq !== undefined) return undefined;
      seq = Number(entry[1]);
      continue;
    }
    const fields = /^\s+fields: (\{.*\})\s*$/.exec(line);
    if (fields && seq !== undefined) {
      writes.push({ seq, state: JSON.parse(fields[1]).state });
      seq = undefined;
    }
  }
  if (seq !== undefined || writes.length === 0) return undefined;
  return writes.sort((a, b) => a.seq - b.seq).map(({ state }) => state);
}

export function wentRedThenGreen(states) {
  const red = states?.indexOf("failing") ?? -1;
  return red >= 0 && states.slice(red).includes("passing");
}
