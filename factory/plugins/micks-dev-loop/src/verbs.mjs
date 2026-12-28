import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

export function runScript(script, folder, ...args) {
  const run = spawnSync(process.execPath, ["--import", tsx, path.join(here, script), ...args], { cwd: folder, encoding: "utf8" });
  const said = [run.stdout, run.stderr, run.error?.message].filter((text) => text?.trim()).map((text) => text.trim()).join("\n");
  return { ok: run.status === 0, said: said || `${script} exited ${run.status ?? run.signal}` };
}

const guidanceVerb = (name, summary, args) => ({
  command: { family: "guidance", name, summary },
  tool: { absent: "the guidance is built and checked at the command line, then committed" },
  inputs: {},
  callerless: true,
  async act(_input, place) {
    const { ok, said } = runScript("build-guidance.mjs", place.folder, ...args);
    if (!ok) throw new Error(said);
    return { text: said };
  },
});

export const GUIDANCE_FAMILIES = [
  {
    name: "guidance",
    summary: "this storytree checkout's agent guidance, generated from the library's agent roles",
    order: 95,
    verbs: [
      guidanceVerb("build", "write CLAUDE.md's generated region, AGENTS.md, the role files and the skills from the library", []),
      guidanceVerb("check", "say whether the committed guidance has drifted from the library by this branch's doing, writing nothing", ["--check"]),
    ],
  },
];

const libraryVerb = (name, summary, script, inputs, args) => ({
  command: { family: "library-tools", name, summary },
  tool: { absent: "storytree's own library is exported, restored and recorded into at the command line" },
  inputs,
  callerless: true,
  async act(input, place) {
    const { ok, said } = runScript(script, place.folder, ...args(input));
    if (!ok) throw new Error(said);
    return { text: said };
  },
});

const project = { kind: "text", optional: true, describe: "the project, when not the one the snapshot or storytree's own names" };
const dryRun = { kind: "switch", describe: "say what it would write, and write nothing" };
const flag = (name, on) => (on ? [`--${name}`] : []);
const named = (name, value) => (value === undefined ? [] : [`--${name}`, value]);

export const LIBRARY_TOOLS_FAMILIES = [
  {
    name: "library-tools",
    summary: "storytree's own library: export it as files, restore a snapshot, record an acceptance run, fold story text",
    order: 96,
    verbs: [
      libraryVerb("export", "print the project storytree as read-only story and decision files into library-export/", "export-library.mjs", {}, () => []),
      libraryVerb(
        "restore",
        "restore a project snapshot the app took into the library the library setting names",
        "restore-library.mjs",
        { snapshot: { kind: "text", word: 0, optional: true, describe: "the snapshot file" }, project },
        ({ snapshot, project }) => [...(snapshot === undefined ? [] : [snapshot]), ...named("project", project)],
      ),
      libraryVerb(
        "record-acceptance",
        "write an acceptance run's verdicts to the verified health of its story's contracts",
        "record-acceptance.mjs",
        { observations: { kind: "text", word: 0, optional: true, describe: "the harness's observations file" }, "dry-run": dryRun },
        ({ observations, "dry-run": dry }) => [...(observations === undefined ? [] : [observations]), ...flag("dry-run", dry)],
      ),
      libraryVerb(
        "fold",
        "fold each story-text definition into its story's or capability's text, and retire it (ADR-1050 D1)",
        "fold-story-text.mjs",
        { project, "dry-run": dryRun },
        ({ project, "dry-run": dry }) => [...named("project", project), ...flag("dry-run", dry)],
      ),
    ],
  },
];

export function runLive(script, folder, ...args) {
  const run = spawnSync(process.execPath, ["--import", tsx, path.join(here, script), ...args], { cwd: folder, stdio: "inherit" });
  if (run.error) throw run.error;
  return run.status ?? run.signal;
}

export function refuseStaleFactory(folder, args, warn = (line) => console.error(line)) {
  if (args.some((word) => word === "--analyze" || word === "--help" || word === "-h")) return;
  const git = (...words) => execFileSync("git", words, { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  let root;
  let behind;
  try {
    root = git("rev-parse", "--show-toplevel");
    git("fetch", "-q", "origin", "main");
    behind = Number(git("rev-list", "--count", "HEAD..origin/main"));
  } catch (error) {
    warn(`pnpm lag:desktop: could not tell whether the factory checkout ${root ?? folder} is behind origin/main (${error.message.split("\n")[0]}); measuring with it as it is`);
    return;
  }
  if (behind > 0) {
    throw new Error(`pnpm lag:desktop measures with the factory's plugin code, but the factory checkout ${root} is ${behind} commit${behind === 1 ? "" : "s"} behind origin/main, so it would run code main has since changed. Bring it to main (git -C "${root}" merge --ff-only origin/main, then pnpm install there) and run again.`);
  }
}

const lagVerb = (name, summary, script, command, fresh = () => {}) => ({
  command: { family: "lag-instruments", name, summary, usage: `lag-instruments ${name} [-- <${command}'s flags>]` },
  tool: { absent: "the lag instruments are run at the command line, and print as they measure" },
  inputs: { args: { kind: "text", word: 0, many: true, optional: true, verbatim: true, describe: `${command}'s own flags, after --` } },
  callerless: true,
  async act({ args = [] }, place) {
    fresh(args);
    const ended = runLive(script, place.folder, ...args);
    if (ended !== 0) throw new Error(`${command} exited ${ended}`);
    return { text: "" };
  },
});

export const LAG_FAMILIES = [
  {
    name: "lag-instruments",
    summary: "the instruments that measure the desktop app's lag, by hand and on the Mint box after merges; never a gate",
    order: 97,
    verbs: [
      lagVerb("reads", "time the page's reads over a seeded library with latency added to every query", "read-latency.mjs", "pnpm lag:reads"),
      lagVerb("desktop", "perform the catalogue's named actions on the desktop app or page and print each against its budget", "desktop-lag.mjs", "pnpm lag:desktop", (args) => refuseStaleFactory(here, args)),
      lagVerb("box", "the Mint box's lag runs after merges: their status, a window started now, a tick, a re-baseline, or its timer's install", "lag-box.mjs", "pnpm lag:box"),
      lagVerb("tailscale", "the Mint box's bytes per Tailscale peer: a UTC day's reading, a sample, or its timer's install", "tailscale-bytes.mjs", "tailscale-bytes.mjs"),
    ],
  },
];

const carryVerb = (name, summary, script) => ({
  baseSet: "process_761459dc626c · Flipping repository",
  command: { family: "repo-carry", name, summary, usage: `repo-carry ${name} [-- <${script}'s words>]` },
  tool: { absent: "the repository is carried to a new one at the command line, by the runbook's steps" },
  inputs: { args: { kind: "text", word: 0, many: true, optional: true, verbatim: true, describe: `${script}'s own words, after --` } },
  callerless: true,
  async act({ args = [] }, place) {
    const ended = runLive(script, place.folder, ...args);
    if (ended !== 0) throw new Error(`${script} exited ${ended}`);
    return { text: "" };
  },
});

export const REPO_CARRY_FAMILIES = [
  {
    name: "repo-carry",
    summary: "carry storytree's repository to a new one: its settings, its releases and a starting commit with no history",
    order: 98,
    verbs: [
      carryVerb("settings", "export the repository's settings to a file, or diff and apply one to another repository (export|apply|create)", "repo-carry.mjs"),
      carryVerb("releases", "copy the alpha and stable releases byte for byte, checking every asset's hash (fetch|publish)", "release-copy.mjs"),
      carryVerb("starting-tree", "build a ref's tree as one commit with no parent, outside the checkout, and leak-scan it", "starting-tree.mjs"),
    ],
  },
];

export const EVIDENCE_FAMILIES = [
  {
    name: "evidence",
    summary: "storytree's evidence: upload it to the evidence bucket, and sweep what main and the bucket hold once its arcs close",
    order: 99,
    verbs: [
      {
        command: { family: "evidence", name: "sweep", summary: "list the evidence on main that can leave it and what stays, and why; --apply deletes it, links kept by commit" },
        tool: { absent: "the evidence is swept at the command line, and the deletion landed by a pull request" },
        inputs: { apply: { kind: "switch", describe: "delete what can go, repoint its links at its last copy and stage it, ready to commit" } },
        callerless: true,
        async act({ apply }, place) {
          const { ok, said } = runScript("evidence-sweep.mjs", place.folder, ...flag("apply", apply));
          if (!ok) throw new Error(said);
          return { text: said };
        },
      },
      {
        command: { family: "evidence", name: "upload", summary: "upload evidence files to the evidence bucket under their pull request, or their increment when it lands with no pull request, and print their links (ADR-1234)", usage: "evidence upload --pr <n>|--increment <id> [--under <folder>] [--readme <file>] <file…>" },
        tool: { absent: "evidence is uploaded at the command line, on the Mint box, where the uploader's key is" },
        inputs: {
          files: { kind: "text", word: 0, many: true, describe: "the evidence files" },
          pr: { kind: "text", optional: true, describe: "the pull request the evidence proves" },
          increment: { kind: "text", optional: true, describe: "the increment the evidence proves, when it lands with no pull request" },
          under: { kind: "text", optional: true, describe: "a folder under the pull request's or increment's, for files that would share a name" },
          readme: { kind: "text", optional: true, describe: "the evidence folder's README, which gains a line linking each file" },
        },
        callerless: true,
        async act({ files = [], pr, increment, under, readme }, place) {
          const { ok, said } = runScript("evidence-bucket.mjs", place.folder, ...named("pr", pr), ...named("increment", increment), ...named("under", under), ...named("readme", readme), ...files);
          if (!ok) throw new Error(said);
          return { text: said };
        },
      },
    ],
  },
];

export const COVERAGE_FAMILIES = [
  {
    name: "coverage",
    summary: "storytree's measured coverage maps, rewritten from its numbered tests, and its test ratio; never a gate",
    order: 100,
    verbs: [
      {
        command: { family: "coverage", name: "survey", summary: "run each package's numbered tests under coverage and write the survey-coverage.json the code survey reads", usage: "coverage survey [-- <package> …]" },
        tool: { absent: "the coverage maps are rewritten at the command line, then committed" },
        inputs: { packages: { kind: "text", word: 0, many: true, optional: true, verbatim: true, describe: "the packages to survey (<name> or packages/<name>, folders under packages/), after --; every one when none" } },
        callerless: true,
        async act({ packages = [] }, place) {
          const ended = runLive("survey-coverage.mjs", place.folder, ...packages);
          if (ended !== 0) throw new Error(`survey-coverage.mjs exited ${ended}`);
          return { text: "" };
        },
      },
      {
        command: { family: "coverage", name: "ratio", summary: "print the lines of test code for each line of implementation, per package and overall" },
        tool: { absent: "the test ratio is a report read at the command line" },
        inputs: {},
        callerless: true,
        async act(_input, place) {
          const { ok, said } = runScript("test-ratio.mjs", place.folder);
          if (!ok) throw new Error(said);
          return { text: said };
        },
      },
    ],
  },
];
