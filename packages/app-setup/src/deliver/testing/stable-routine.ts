import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const harness = fileURLToPath(new URL("../../../testing/stable-acceptance/harness/", import.meta.url));
export const skip = process.platform === "win32" && "platform:posix: the routine runs under bash on the Mint box, which Windows CI does not provide";
export const NONE = "No build newer than stable's 0.3.1482 is fit to pin yet.";
export const UNAPPROVED = `/home/u/runner names storytree project "storytree", but it is not approved as "storytree"'s checkout on this machine, so storytree opens nothing and records nothing here.`;
export const UPGRADED = "UPGRADE: PASS (0.3.1482 upgraded to 0.3.2164: library, settings and agent connection carried over)\n";
export const CANDIDATE = { text: "Stable candidate: storytree 0.3.2164 (stable is 0.3.1482).\n  Published 30 hours ago.\n\nPin it with: storytree release pin 0.3.2164\n\n# notes" };

const runnerPlugin = fileURLToPath(new URL("../../../../../factory/plugins/micks-agent-runner", import.meta.url));
export const HARNESS_AT = "packages/app-setup/testing/stable-acceptance/harness";

export function harnessIn(checkout: string): string {
  const dir = path.join(checkout, HARNESS_AT);
  mkdirSync(dir, { recursive: true });
  mkdirSync(path.join(checkout, "factory", "plugins"), { recursive: true });
  symlinkSync(runnerPlugin, path.join(checkout, "factory", "plugins", "micks-agent-runner"), "junction");
  return dir;
}

export function ownEnv(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of ["AGENT_POOL_CONFIG", "LANES_DIR", "STABLE_ACCEPTANCE_HOST", "STABLE_ACCEPTANCE_TOKEN_FILE", "CLAUDE_CODE_OAUTH_TOKEN"]) delete env[name];
  return { ...env, ...extra };
}

export function configureLanes(home: string, lanes: string): void {
  mkdirSync(path.join(home, ".storytree"), { recursive: true });
  writeFileSync(path.join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes }));
}

export interface Routine { root: string; home: string; calls: string[]; runs: string[]; previous: string[]; outs: string[] }

export function routine(candidates: { text: string; status?: number }[], { runLog = "", runStatus = 1, filing = 0, evidence = {} as Record<string, string>, lanes = "" } = {}): Routine {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-stable-routine-"));
  const repo = path.join(root, "repo"), home = path.join(root, "home"), stub = path.join(root, "stub"), bin = path.join(root, "bin");
  for (const dir of [repo, home, stub, bin]) mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q", repo]);
  const here = harnessIn(repo);
  for (const file of ["fortnight.sh", "cost.mjs"]) copyFileSync(path.join(harness, file), path.join(here, file));
  if (lanes) configureLanes(home, lanes);
  candidates.forEach((one, i) => {
    writeFileSync(path.join(stub, `candidate-${i + 1}`), one.text + "\n");
    writeFileSync(path.join(stub, `candidate-${i + 1}.status`), String(one.status ?? 0));
  });
  writeFileSync(path.join(stub, "run.log"), runLog);
  for (const [name, text] of Object.entries(evidence)) {
    mkdirSync(path.dirname(path.join(stub, "evidence", name)), { recursive: true });
    writeFileSync(path.join(stub, "evidence", name), text);
  }
  const script = (file: string, body: string) => { writeFileSync(file, `#!/bin/bash\n${body}\n`); chmodSync(file, 0o755); };
  script(path.join(bin, "pnpm"), `echo "$*" >> "${stub}/calls"
case "$*" in
  *"release candidate"*) n=$(( $(cat "${stub}/n" 2>/dev/null || echo 0) + 1 )); echo $n > "${stub}/n"
    f="${stub}/candidate-$n"; [[ -f $f ]] || f="${stub}/candidate-${candidates.length}"; cat "$f"; exit $(cat "$f.status") ;;
  *"friction new"*)
    case "$*" in
      *"--project storytree"*|*"--project=storytree"*) [[ ${filing} -eq 0 ]] || echo "friction refused: the library did not answer" >&2; echo "filed"; exit ${filing} ;;
      *) echo "A write names where it goes (ADR-1348 D3): give project, or the arc or increment it is on." >&2; exit 2 ;;
    esac ;;
esac`);
  script(path.join(here, "run.sh"), `echo "$1" >> "${stub}/runs"; echo "$2" >> "${stub}/outs"; echo "$STABLE_ACCEPTANCE_PREVIOUS" >> "${stub}/previous"; mkdir -p "$2"; cp "${stub}/run.log" "$2/run.log"; [[ ! -d "${stub}/evidence" ]] || cp -r "${stub}/evidence/." "$2/"; exit ${runStatus}`);
  const env = ownEnv({ HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` });
  const result = spawnSync("bash", [path.join(here, "fortnight.sh"), "--now"], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const lines = (file: string) => existsSync(path.join(stub, file)) ? readFileSync(path.join(stub, file), "utf8").trim().split("\n") : [];
  return { root, home, calls: lines("calls"), runs: lines("runs"), previous: lines("previous"), outs: lines("outs") };
}

export interface Box { root: string; main: string; lane: string; home: string; runner: string; env: NodeJS.ProcessEnv }

export function box(): Box {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-stable-install-")));
  const origin = path.join(root, "origin.git"), main = path.join(root, "main"), lane = path.join(root, "lane"), home = path.join(root, "home"), bin = path.join(root, "bin");
  for (const dir of [home, bin, path.join(home, "storytree-lanes", "stable-acceptance")]) mkdirSync(dir, { recursive: true });
  const env = ownEnv({ HOME: home, USER: "mint", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` });
  const git = (cwd: string, ...args: string[]) => { const x = spawnSync("git", args, { cwd, encoding: "utf8", env }); assert.equal(x.status, 0, x.stderr); };
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", "--", origin, main);
  copyFileSync(path.join(harness, "install-timer.sh"), path.join(harnessIn(main), "install-timer.sh"));
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "harness");
  git(main, "push", "-q", "origin", "HEAD:main");
  git(main, "worktree", "add", "-q", "-b", "lane", lane);
  const script = (name: string, body: string) => { writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
  script("loginctl", "echo Linger=yes");
  script("systemctl", "exit 0");
  script("pnpm", "exit 0");
  return { root, main, lane, home, runner: path.join(home, "storytree-lanes", "stable-acceptance", "runner"), env };
}
