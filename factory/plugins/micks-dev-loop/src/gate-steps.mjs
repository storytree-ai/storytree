import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const node = (script, ...args) => ({ command: process.execPath, args: ["--import", tsx, path.join(here, script), ...args], shell: false });

export function asked(script, root, ...flags) {
  const { command, args } = node(script, "--when", ...flags);
  const run = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  try {
    const decision = JSON.parse(run.stdout.trim().split("\n").at(-1));
    if (typeof decision?.run === "boolean") return decision;
  } catch {}
  return { run: true, reason: `${script} could not say whether it applies (${(run.stderr || run.error?.message || `exit ${run.status}`).trim().split(/\r?\n/)[0]}); checking conservatively` };
}

export const gateSteps = [
  { name: "check:guidance", when: ({ root, guidance }) => asked("build-guidance.mjs", root, ...(guidance ? ["--guidance"] : [])), command: () => node("build-guidance.mjs", "--check") },
  { name: "check:plan-edges", command: () => node("plan-edges.mjs") },
  { name: "check:guidance-refs", when: ({ root }) => asked("guidance-refs.mjs", root), command: () => node("guidance-refs.mjs") },
  { name: "check:owner-applies", when: ({ root }) => asked("owner-applies.mjs", root), command: () => node("owner-applies.mjs") },
  { name: "check:graduated", when: ({ root }) => asked("graduated-gate.mjs", root), command: () => node("graduated-gate.mjs") },
  { name: "check:factory-types", when: ({ root }) => asked("factory-types.mjs", root), command: () => node("factory-types.mjs") },
  { name: "check:library-api-contract", when: ({ root }) => asked("library-api-contract.mjs", root), command: () => node("library-api-contract.mjs") },
  { name: "check:factory-tests", when: ({ root }) => asked("factory-tests.mjs", root), command: () => node("factory-tests.mjs") },
];

export const GATE_CHECK_FAMILIES = [
  {
    name: "gate-checks",
    summary: "one of the checks this plugin adds to storytree's gate, run alone in this checkout",
    order: 101,
    verbs: [
      {
        command: { family: "gate-checks", name: "plan-edges", summary: "say whether a capability depends on another story's against the code's package direction, failing for stories this branch changes" },
        tool: { absent: "a gate check is run at the command line" },
        inputs: {},
        callerless: true,
        async act(_input, place) {
          const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: place.folder, encoding: "utf8" });
          if (top.status !== 0) throw new Error(`${place.folder} is in no git checkout, so there is nothing to check: run it in a storytree checkout`);
          const { command, args } = node("plan-edges.mjs");
          const run = spawnSync(command, args, { cwd: top.stdout.trim(), encoding: "utf8" });
          const said = [run.stdout, run.stderr].map((text) => text?.trim()).filter(Boolean).join("\n");
          if (run.status !== 0) throw new Error(said || `plan-edges.mjs exited ${run.status ?? run.signal}`);
          return { text: said };
        },
      },
    ],
  },
];
