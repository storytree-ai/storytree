import path from "node:path";

import type { PrepRun } from "./question-prep.js";

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

export function prepUnitCommand(run: PrepRun, env: { readonly home: string; readonly path: string; readonly repoDir: string; readonly runLane: string }): string[] {
  const script = [
    `echo $$ > ${quoted(run.files.pid)}`,
    `bash ${quoted(env.runLane)} ${quoted(run.files.brief)} ${quoted(run.files.log)} ${quoted(run.files.err)}`,
    "status=$?",
    `echo $status > ${quoted(run.files.exit)}`,
    `echo $status > ${quoted(run.files.ended)}`,
    "exit $status",
  ].join("; ");
  const forUnit = script.replaceAll("$", () => "$$").replaceAll("%", () => "%%");
  const localBin = path.posix.join(env.home, ".local", "bin");
  const entries = env.path.split(":").filter((entry) => entry !== "");
  const unitPath = (entries.includes(localBin) ? entries : [...entries, localBin]).join(":");
  return [
    "systemd-run",
    "--user",
    "--collect",
    `--unit=${run.unit ?? `question-${run.name}`}`,
    `--setenv=PATH=${unitPath}`,
    `--setenv=HOME=${env.home}`,
    `--working-directory=${env.repoDir}`,
    "bash",
    "-c",
    forUnit,
  ];
}
