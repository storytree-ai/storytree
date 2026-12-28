import path from "node:path";
import { fileURLToPath } from "node:url";

import { checks, onTrial } from "./code-review/checks/checks.ts";
import { graduatedChecks } from "./code-review/graduated/graduated.ts";
import { reach } from "./reach.mjs";

const FIX = {
  "self-equal-assertion": () => "compare the value with what the behaviour must give, written out, not with the same expression; an assertion of a thing against itself can never fail",
  "unkinded-skip": () => "lead the skip's reason with its kind (`owner: …`, `platform:win32: …`, or another lowercase kind and a colon), or remove the skip",
  "hand-written-wait": ({ helper }) => `use @storytree/test-waits' ${helper} instead of waiting by hand, or say in a comment on its line that the wait is the behaviour under test`,
  "unnumbered-test-title": () => "lead the test's title with the contract number of the behaviour it protects (`N.M ·`), so the test is reached by its story",
  "unlocked-role-drop": () => "take the lock first, in the order the database's writers take its tables (`LOCK TABLE …`), or run the drop through a helper that sets lock_timeout and retries, such as storytree's changeSharedTables",
  "unlistened-pg-client": () => "listen for the client's errors in the function that makes it (`client.on(\"error\", …)`), before or after its connect, so a server-side terminate while it is idle is no uncaught error that ends the process",
  "unbounded-browser-file": () => "bound the file's life with a forced exit after its last test (`setTimeout(() => process.exit(), 5000).unref();`, as forest's endChrome does), so a browser that outlives its close or kill cannot hold the process",
  "non-excluding-lock": () => "chain each caller on the previous one (`let tail = Promise.resolve(); lock: (fn) => { const run = tail.then(fn); tail = run.catch(() => {}); return run; }`), or run one caller at a time, so a second concurrent caller waits for the first instead of interleaving whenever a step under the lock awaits",
};

export function graduatedFor(root) {
  const report = graduatedChecks(root);
  return report.ran ? { run: true, reason: "the branch is checked against origin/main" } : { run: false, reason: report.reason };
}

export function judgedTrips(trips, live) {
  return trips.flatMap((trip) => {
    const parts = live.flatMap(({ id, graduated = [] }) => graduated.filter(({ enforcedBy }) => enforcedBy === trip.check).map((part) => ({ ...part, check: id })));
    if (parts.length === 0) return [];
    const past = parts.find((part) => !onTrial(part));
    const trial = parts.filter(onTrial).map(({ trial }) => trial).sort()[0];
    return [{ ...trip, part: past ?? parts.find(onTrial), fails: past !== undefined, trial }];
  });
}

export function tripLines(trip) {
  const { file, line, test, check, part, fails, trial } = trip;
  const verdict = fails ? "graduated past its trial, so it fails the gate" : `on trial since ${trial}, so it does not fail the gate`;
  return [`${file}:${line}${test === undefined ? "" : ` · test ${JSON.stringify(test)}`} · ${check} · ${verdict}`, `    part: ${part.part} (${part.check})`, `    fix: ${FIX[check]?.(trip) ?? "see the check's part above"}`].join("\n");
}

export async function checkGraduated(root, withChecks, { log = console.log, error = console.error } = {}) {
  const report = graduatedChecks(root);
  if (!report.ran) {
    error(`The graduated checks did not run: ${report.reason}`);
    return 1;
  }
  if (report.trips.length === 0) {
    log("no graduated check trips on this branch against origin/main");
    return 0;
  }
  const judged = await withChecks((live) => judgedTrips(report.trips, live));
  if (judged === undefined) {
    error(`The graduated checks tripped ${report.trips.length} time(s), and the library that says which parts are past their trial could not be read.`);
    return 1;
  }
  for (const trip of judged.filter(({ fails }) => !fails)) log(tripLines(trip));
  const failing = judged.filter(({ fails }) => fails);
  if (failing.length === 0) {
    log(`${judged.length} graduated check trip(s), each of a part on trial: printed, not failing`);
    return 0;
  }
  error(`${failing.length} graduated check trip(s) of a part past its trial:\n${failing.map(tripLines).join("\n")}`);
  return 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  if (process.argv.includes("--when")) console.log(JSON.stringify(graduatedFor(root)));
  else {
    const { withLibrary } = await reach(root, "@storytree/repo-checks/library-reach");
    process.exitCode = await checkGraduated(root, (read) => withLibrary(async (library) => read(await checks(library)), "pnpm gate"));
  }
}
