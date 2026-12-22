import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Storytree } from "@storytree/library";
import { ask, type Answer } from "@storytree/session-management";
import { importsOf, machineOf, storytreeHome } from "@storytree/project-and-caller";
import { findProject } from "@storytree/project-and-caller/routing";

declare const STORYTREE_RELEASE: string | undefined;

export const SYSTEMS = { linux: "ubuntu-latest", macos: "macos-latest", windows: "windows-latest" } as const;
export type System = keyof typeof SYSTEMS;

export const WORKFLOW_FILE = ".github/workflows/storytree.yml";

export interface PipelineJob {
  readonly name: string;
  readonly needsHistory?: boolean;
  commands(ref: string, workspace: string): readonly string[];
}

const STAMPED = typeof STORYTREE_RELEASE === "string" ? (JSON.parse(STORYTREE_RELEASE) as { version: string; commit: string }) : undefined;

export function storytreeRef(release: { version: string; commit: string } | undefined = STAMPED): string {
  return release?.commit ?? "main";
}

const CHECKOUT = "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6.1.0";
const SETUP_NODE = "actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6.5.0";
const SETUP_PYTHON = "actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0 # v7.1.0";
const SETUP_UV = "astral-sh/setup-uv@68559e99cc807c1eb7e9238fd43a15bba460eec2 # v10.3.3";

const PYTHON_MANIFESTS = ["pyproject.toml", "setup.cfg", "setup.py"];

export type PythonSetup = "none" | "uv" | "poetry";
export function pythonSetupOf(folders: readonly string[]): PythonSetup {
  const has = (folder: string, file: string): boolean => existsSync(path.join(folder, file));
  const python = folders.filter((folder) => PYTHON_MANIFESTS.some((manifest) => has(folder, manifest)));
  if (python.length === 0) return "none";
  return python.some((folder) => has(folder, "poetry.lock")) ? "poetry" : "uv";
}

const INSTALL_POETRY = "pipx install poetry";

export function pythonCommands(python: PythonSetup): string[] {
  return python === "poetry" ? [INSTALL_POETRY] : [];
}

export function corepackCommands(folder: string): string[] {
  try {
    const { packageManager } = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8")) as { packageManager?: unknown };
    return typeof packageManager === "string" && packageManager.startsWith("pnpm@") ? ["corepack enable"] : [];
  } catch {
    return [];
  }
}

export function pytestWithoutSummary(test: string): boolean {
  return /\bpytest\b/.test(test) && !/(?:^|\s)-r[a-zA-Z]*A/.test(test);
}

export function githubRepository(folder: string): { owner: string; name: string } | undefined {
  let url: string;
  try {
    url = execFileSync("git", ["remote", "get-url", "origin"], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim();
  } catch {
    return undefined;
  }
  return repositoryOfRemote(url);
}

const GITHUB_REMOTE = /^(?:git@github\.com(?:-[\w.-]+)?:|ssh:\/\/git@github\.com(?:-[\w.-]+)?\/|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;
const SSH_GITHUB_REMOTE = /^(?:git@github\.com(?:-[\w.-]+)?:|ssh:\/\/git@github\.com(?:-[\w.-]+)?\/)(.+)$/;

export function repositoryOfRemote(url: string): { owner: string; name: string } | undefined {
  const match = GITHUB_REMOTE.exec(url.trim());
  return match === null ? undefined : { owner: match[1]!, name: match[2]! };
}

export type ImportFetch =
  | { readonly folder: string; readonly repository: string; readonly commit: string; readonly commands: readonly string[] }
  | { readonly folder: string; readonly unfetchable: string };

export async function importFetches({ storytree, project, folder, home = storytreeHome() }: { storytree: Storytree; project: string; folder: string; home?: string }): Promise<ImportFetch[]> {
  const imports = await importsOf(storytree, project, machineOf(home).id);
  if (imports.length === 0) return [];
  const top = checkoutTop(folder);
  return imports.map(({ folder: imported, repository, commit }) => {
    if (repository === undefined) return { folder: imported, unfetchable: "it was imported from a folder with no git remote, so it has no address CI can clone" };
    if (commit === undefined) return { folder: imported, unfetchable: "it was imported with no commit checked out, so there is no commit to fetch" };
    const place = path.relative(top, imported);
    if (path.isAbsolute(place)) return { folder: imported, unfetchable: "it is on another drive from this checkout, so it has no place beside CI's checkout" };
    const at = JSON.stringify(place.split(path.sep).join("/"));
    const url = cloneable(repository);
    return { folder: imported, repository: url, commit, commands: [`git clone --quiet --no-checkout ${url} ${at}`, `git -C ${at} checkout --quiet ${commit}`, ...installCommands(imported, at)] };
  });
}

function checkoutTop(folder: string): string {
  try {
    return path.resolve(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim());
  } catch {
    return folder;
  }
}

export function cloneable(repository: string): string {
  const ssh = repositoryOfRemote(repository) === undefined ? null : SSH_GITHUB_REMOTE.exec(repository.trim());
  return ssh === null ? repository : `https://github.com/${ssh[1]}`;
}

function installCommands(imported: string, at: string): string[] {
  const has = (file: string): boolean => existsSync(path.join(imported, file));
  if (has("pnpm-lock.yaml")) return ["corepack enable", `pnpm --dir ${at} install --frozen-lockfile`];
  if (has("yarn.lock")) return ["corepack enable", `yarn --cwd ${at} install --frozen-lockfile`];
  if (has("package-lock.json")) return [`npm ci --prefix ${at}`];
  if (has("uv.lock")) return [`uv sync --frozen --directory ${at}`];
  if (has("poetry.lock")) return [`poetry --directory ${at} install`];
  if (!has("package.json") && PYTHON_MANIFESTS.some(has)) return [`python -m pip install ${at}`];
  return [`npm install --prefix ${at}`];
}

function jobId(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

export function workflowFor({ install, test, systems, ref, fetches = [], jobs, python = "none", corepack = [] }: { install?: string | undefined; test: string; systems: readonly System[]; ref: string; fetches?: readonly string[]; jobs: readonly PipelineJob[]; python?: PythonSetup; corepack?: readonly string[] }): string {
  const runs = [...corepack, ...pythonCommands(python), ...fetches, ...(install === undefined ? [] : [install]), test].map((command) => `      - run: ${JSON.stringify(command)}`);
  const needed = ["test", ...jobs.map((job) => jobId(job.name))];
  return [
    "# storytree's pipeline (ADR-0911): the project's tests, and the checks storytree's parts contribute, on every pull request.",
    "# storytree provides this file through its agent's wire_pipeline: change the commands, never the checks.",
    "name: storytree",
    "on:",
    "  pull_request:",
    "  push:",
    "    branches: [main]",
    "  merge_group:",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  test:",
    "    strategy:",
    "      matrix:",
    `        os: [${systems.map((system) => SYSTEMS[system]).join(", ")}]`,
    "    runs-on: ${{ matrix.os }}",
    "    steps:",
    `      - uses: ${CHECKOUT}`,
    "        with:",
    "          persist-credentials: false",
    `      - uses: ${SETUP_NODE}`,
    "        with:",
    "          node-version: 24",
    ...(python === "none" ? [] : [`      - uses: ${SETUP_PYTHON}`, "        with:", '          python-version: "3.x"', `      - uses: ${SETUP_UV}`]),
    ...runs,
    ...jobs.flatMap((job) => [
      `  ${jobId(job.name)}:`,
      `    name: ${job.name}`,
      "    runs-on: ubuntu-latest",
      "    steps:",
      `      - uses: ${CHECKOUT}`,
      "        with:",
      "          persist-credentials: false",
      ...(job.needsHistory === true ? ["          fetch-depth: 0"] : []),
      `      - uses: ${SETUP_NODE}`,
      "        with:",
      "          node-version: 24",
      `      - name: ${job.name}`,
      "        run: |",
      ...job.commands(ref, "$GITHUB_WORKSPACE").map((line) => `          ${line}`),
    ]),
    "  verify:",
    `    needs: [${needed.join(", ")}]`,
    "    if: always()",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: |",
    ...needed.map((id) => `          test "\${{ needs.${id}.result }}" = success`),
    "",
  ].join("\n");
}

export function protectionCommand(repository: { owner: string; name: string }, systems: readonly System[], jobs: readonly PipelineJob[]): string {
  const body = { required_status_checks: { strict: true, contexts: [...systems.map((system) => `test (${SYSTEMS[system]})`), ...jobs.map((job) => job.name)] }, enforce_admins: false, required_pull_request_reviews: null, restrictions: null };
  return `gh api -X PUT repos/${repository.owner}/${repository.name}/branches/main/protection --input - <<'JSON'\n${JSON.stringify(body)}\nJSON`;
}

export function rulesetCommand(repository: { owner: string; name: string }, systems: readonly System[], jobs: readonly PipelineJob[]): string {
  const contexts = [...systems.map((system) => `test (${SYSTEMS[system]})`), ...jobs.map((job) => job.name), "verify"];
  const body = {
    name: "main merges through the merge queue",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
    rules: [
      { type: "merge_queue", parameters: { merge_method: "MERGE", max_entries_to_build: 5, min_entries_to_merge: 1, max_entries_to_merge: 5, min_entries_to_merge_wait_minutes: 0, grouping_strategy: "HEADGREEN", check_response_timeout_minutes: 45 } },
      { type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, do_not_enforce_on_create: false, required_status_checks: contexts.map((context) => ({ context })) } },
    ],
    bypass_actors: [],
  };
  return `gh api -X POST repos/${repository.owner}/${repository.name}/rulesets --input - <<'JSON'\n${JSON.stringify(body)}\nJSON`;
}

export type Protection = "allowed" | "refused by plan" | "unknown";
export type ProtectionReader = (folder: string, repository: { owner: string; name: string }) => Promise<Protection>;

const GH_WAIT_MS = 10_000;

export const protectionThrough = (command: string, prefix: readonly string[] = []): ProtectionReader => async (folder, repository) =>
  protectionFrom(await ask(command, [...prefix, "api", `repos/${repository.owner}/${repository.name}/branches/main/protection`], process.env, GH_WAIT_MS, { cwd: folder, shell: false }));

export const ghProtection: ProtectionReader = protectionThrough("gh");

function protectionFrom(answer: Answer): Protection {
  if (!answer.answered) return "unknown";
  if (answer.code === 0) return "allowed";
  let body: { message?: unknown; status?: unknown };
  try {
    body = JSON.parse(answer.out) as typeof body;
  } catch {
    return "unknown";
  }
  const message = typeof body.message === "string" ? body.message : "";
  if (String(body.status) === "403" && /upgrade to github pro|make this repository public/i.test(message)) return "refused by plan";
  if (String(body.status) === "404" && /branch not protected/i.test(message)) return "allowed";
  return "unknown";
}

export async function wirePipeline({ here, folder: named, storytree, project: caller, test, install, systems, readProtection, jobs }: { here: string; folder?: string | undefined; storytree: Storytree; project: string; test: string; install?: string | undefined; systems: readonly System[]; readProtection: ProtectionReader; jobs: readonly PipelineJob[] }): Promise<{ text: string; data: Record<string, unknown> }> {
  const folder = path.resolve(here, named ?? ".");
  const project = findProject(folder).project ?? caller;
  const ref = storytreeRef();
  const repository = githubRepository(folder);
  const imports = await importFetches({ storytree, project, folder });
  const fetches = imports.flatMap((imported) => ("commands" in imported ? imported.commands : []));
  const python = pythonSetupOf([folder, ...imports.flatMap((imported) => ("commands" in imported ? [imported.folder] : []))]);
  const corepack = corepackCommands(folder);
  const said = [...importsSaid(imports), ...(pytestWithoutSummary(test) ? [`Its test command runs pytest without -rA, so CI health cannot credit its numbered tests: it reads only pytest's -rA short summary, so call wire_pipeline again with -rA added to the pytest command.`] : [])];
  const checks = jobs.map((job) => job.name);
  if (repository === undefined) {
    const commands = [...corepack, ...pythonCommands(python), ...fetches, ...(install === undefined ? [] : [install]), test, ...jobs.flatMap((job) => job.commands(ref, "<this checkout>"))];
    const needs = [...(python === "none" ? [] : ["Python 3 and uv for the tests"]), ...(checks.length === 0 ? [] : [`Node 24 for ${checks.join(" and ")}, with a temporary folder in RUNNER_TEMP`])];
    return {
      text: [
        `This project is not on GitHub, so nothing was written. Add these commands to the pipeline you have, run on every change before it merges${needs.length === 0 ? "" : ` (${needs.join("; ")})`}:`,
        ...commands.map((command) => `  ${command}`),
        ...said,
        "Then propose to the user that their host merge only what this pipeline verified: it is a repository setting, theirs to approve.",
      ].join("\n"),
      data: { written: false, commands, imports, protection: { approved: false } },
    };
  }
  const file = path.join(folder, WORKFLOW_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, workflowFor({ install, test, systems, ref, fetches, jobs, python, corepack }));
  const wrote = [
    `Wrote storytree's workflow to ${WORKFLOW_FILE}: on every pull request, on push to main and on the merge queue's groups it runs \`${test}\` on ${systems.join(", ")}${checks.length === 0 ? "" : `, and ${checks.join(" and ")} from storytree's source at ${ref}`}. Commit it on a branch and open a pull request: its first run is the proof.`,
    ...said,
  ].join("\n");
  if ((await readProtection(folder, repository)) === "refused by plan") {
    return {
      text: [
        wrote,
        `This repository cannot have branch protection: GitHub refuses it on this repository's plan (HTTP 403, a private repository on a free account), so propose no protection command, and the merge queue is unavailable there too. Offer the user the honest alternative instead: merge only after every check passes (the tests${checks.map((check) => ` and ${check}`).join("")}), which you keep to by reading \`gh pr checks\` before every merge. Protection itself is the user's call: a paid GitHub plan, or making the repository public, after which call wire_pipeline again.`,
      ].join("\n"),
      data: { written: true, file: WORKFLOW_FILE, ref, imports, protection: { approved: false, available: false } },
    };
  }
  const command = rulesetCommand(repository, systems, jobs);
  const fallback = protectionCommand(repository, systems, jobs);
  return {
    text: [
      wrote,
      "Then propose a ruleset that routes main through a merge queue, so main takes only what CI verified on the queue's merge group. It is a repository setting: ask the user, and run this only if the user approves. Never run it yourself:",
      command,
      "GitHub refuses a ruleset with a merge queue on a private repository on a free plan. Where it refuses, propose classic branch protection instead, again only if the user approves and never run by you:",
      fallback,
      "Then propose turning on auto-merge, also a repository setting: ask the user, and run this only if the user approves. Never run it yourself. Agents then merge their pull requests with `gh pr merge --auto`, which waits for the protected checks:",
      `gh repo edit ${repository.owner}/${repository.name} --enable-auto-merge`,
    ].join("\n"),
    data: { written: true, file: WORKFLOW_FILE, ref, imports, protection: { approved: false, command, fallback } },
  };
}

function importsSaid(imports: readonly ImportFetch[]): string[] {
  const fetched = imports.filter((imported) => "commands" in imported);
  return [
    ...fetched.map(({ folder, repository, commit }) => `Before the tests it fetches ${folder}, which this project imports, from ${repository} at ${commit.slice(0, 7)}, beside the checkout where the folder sits, and installs its dependencies.`),
    ...(fetched.length === 0
      ? []
      : [
          "That commit stays until the user moves it: check out the commit wanted in the imported folder, call import_project on it again, then wire_pipeline again.",
          "If an imported repository is private, CI needs read access to it: propose that to the user (a deploy key or token in this repository's secrets), theirs to grant; never grant it yourself.",
        ]),
    ...imports.flatMap((imported) =>
      "unfetchable" in imported
        ? [`CI cannot fetch ${imported.folder}: ${imported.unfetchable}. Tests that stand on it will fail in CI until the user pushes it to a repository CI can read and you import it again from that checkout, then call wire_pipeline again; or the user brings that code into this project.`]
        : [],
    ),
  ];
}
