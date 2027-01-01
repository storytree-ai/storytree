import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { leasesPool } from "@storytree/leases";
import { connect } from "@storytree/library";
import { locateLibrary } from "@storytree/project-and-caller";
import { poolLanes } from "@storytree/session-management/schedules/pool-record";
import { openLeaseCore, runManagerOnBox } from "../box-run.js";
import { boxProjects, managerRunLane } from "../run.js";
import { wakesDir } from "../wakes.mjs";

const home = os.homedir();
const lanes = await poolLanes(home);
const runsDir = path.join(lanes, "manager-runs");
const { lines, code } = await runManagerOnBox({
  instructions: readFileSync(fileURLToPath(new URL("../../SKILL.md", import.meta.url)), "utf8"),
  runsDir,
  lanesDir: lanes,
  runLane: managerRunLane(lanes),
  repoDir: path.join(home, "code", "storytree03"),
  env: process.env,
  now: new Date(),
  projects: boxProjects(),
  overnightLog: path.join(lanes, "overnight-log.md"),
  kind: process.argv.includes("--woken") ? "woken" : "scheduled",
  wakes: wakesDir(runsDir),
  say: (line) => console.error(line),
  open: () => openLeaseCore({ locate: () => locateLibrary({ home: process.env.STORYTREE_HOME || path.join(home, ".storytree", "0.3") }) as never, connect, leasesPool }),
});
for (const line of lines) console.log(line);
process.exitCode = code;
