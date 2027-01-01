import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { driftOf, expectedFiles, judgeDrift, orphanSources, overBudget, ownView, readRoles, REGION_END, REGION_START, rolesChangedSince, ROLE_DIRS, SKILL_DIRS, sourcesOf } from "./guidance.mjs";
import { reach } from "./reach.mjs";

export function checkoutRoot(folder = process.cwd()) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return folder;
  }
}

function baseOf(git) {
  const merging = (() => {
    try {
      git("rev-parse", "-q", "--verify", "MERGE_HEAD");
      return ["MERGE_HEAD"];
    } catch {
      return [];
    }
  })();
  return git("merge-base", "origin/main", "HEAD", ...merging).trim();
}

function changedSince(git, base) {
  return [git("diff", "--name-only", "--no-renames", "-z", base), git("ls-files", "--others", "--exclude-standard", "-z")].join("").split("\0").filter(Boolean);
}

export async function guidanceFor(root, requested = false) {
  if (requested) return { run: true, reason: "--guidance declares a role or note change in the library" };
  try {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const base = baseOf(git);
    const files = changedSince(git, base);
    const role = files.find((file) => file === "AGENTS.md" || [...Object.keys(ROLE_DIRS), ...SKILL_DIRS].some((dir) => file.startsWith(`${dir}/`)));
    if (role) return { run: true, reason: `${role} changed` };
    if (files.includes("CLAUDE.md")) {
      const before = generatedRegion(git("show", `${base}:CLAUDE.md`));
      const after = generatedRegion(readFileSync(path.join(root, "CLAUDE.md"), "utf8"));
      if (before !== after) return { run: true, reason: "CLAUDE.md's generated role changed" };
    }
    return { run: false, reason: "no role or note change detected; use --guidance for library-only edits" };
  } catch {
    return { run: true, reason: "guidance changes could not be read; checking conservatively" };
  }
}

function generatedRegion(text) {
  text = lf(text);
  const start = text.indexOf(REGION_START);
  const end = text.indexOf(REGION_END, start);
  if (start === -1 || end === -1) throw new Error("missing generated guidance markers");
  return text.slice(start, end + REGION_END.length);
}

async function main(root, check, withLibrary) {
  const read = await withLibrary(async (library, { activityLog }) => {
    const predecessors = await claimedSessions(root, activityLog);
    const landed = await mergedSessions(root, activityLog);
    const roles = await ownRoles(root, library, await readRoles(library), predecessors, landed);
    const expected = expectedFiles(roles, readFileSync(path.join(root, "CLAUDE.md"), "utf8"));
    const judge = await judgeAgainst(root, library, roles, expected, predecessors, landed);
    return { expected, judge };
  }, check ? "pnpm check:guidance" : "pnpm build:guidance");
  if (read === undefined) return 1;
  return syncGuidance(read.expected, { root, check, judge: read.judge });
}

function forkOf(git) {
  const base = baseOf(git);
  const created = (() => {
    try {
      return git("reflog", "show", "--date=unix", "--format=%gd", `refs/heads/${git("symbolic-ref", "--short", "HEAD").trim()}`).trim().split("\n").at(-1)?.match(/@\{(\d+)\}$/)?.[1];
    } catch {
      return undefined;
    }
  })();
  const times = [Date.parse(git("show", "-s", "--format=%cI", base).trim()), ...(created === undefined ? [] : [Number(created) * 1000])];
  return { base, since: new Date(Math.min(...times)).toISOString() };
}

export async function incrementSessions(branch, log, project) {
  const hex = branch.match(/^(?:claude|codex)\/increment-([0-9a-f]{12})(?:-|$)/)?.[1];
  const sessions = new Map();
  if (hex === undefined) return sessions;
  for (const { session, at } of await log.lines(project, { kinds: ["claimed"], where: { increment: `increment_${hex}` } })) {
    const time = new Date(at).toISOString();
    const key = `session:${session}`;
    if (!sessions.has(key) || time < sessions.get(key)) sessions.set(key, time);
  }
  return sessions;
}

export async function claimedSessions(root, open) {
  try {
    const branch = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const { project = "storytree" } = JSON.parse(readFileSync(path.join(root, ".storytree", "project.json"), "utf8"));
    const log = await open?.();
    return log === undefined ? new Map() : await incrementSessions(branch, log, project);
  } catch {
    return new Map();
  }
}

export async function landedSessions(git, base, since, log, project) {
  const merged = new Map();
  for (const line of String(git("log", "--merges", `--since=${since}`, "--format=%cI%x09%s", base)).split("\n")) {
    const [committed, subject = ""] = line.split("\t");
    const hex = subject.match(/\b(?:claude|codex)\/increment-([0-9a-f]{12})(?![0-9a-f])/)?.[1];
    if (hex === undefined) continue;
    const time = new Date(committed).toISOString();
    if (time < since) continue;
    const increment = `increment_${hex}`;
    if (!merged.has(increment) || time > merged.get(increment)) merged.set(increment, time);
  }
  const sessions = new Map();
  for (const [increment, time] of merged) {
    for (const { session } of await log.lines(project, { kinds: ["claimed"], where: { increment } })) {
      const key = `session:${session}`;
      if (!sessions.has(key) || time > sessions.get(key)) sessions.set(key, time);
    }
  }
  return sessions;
}

export async function mergedSessions(root, open) {
  try {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const { base, since } = forkOf(git);
    const { project = "storytree" } = JSON.parse(readFileSync(path.join(root, ".storytree", "project.json"), "utf8"));
    const log = await open?.();
    return log === undefined ? new Map() : await landedSessions(git, base, since, log, project);
  } catch {
    return new Map();
  }
}

export async function ownRoles(root, library, roles, predecessors = new Map(), landed = new Map()) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  let base;
  let since;
  try {
    ({ base, since } = forkOf(git));
  } catch {
    return roles;
  }
  const claudeMd = readFileSync(path.join(root, "CLAUDE.md"), "utf8");
  const baseFiles = new Map();
  for (const file of expectedFiles(roles, claudeMd).keys()) {
    try {
      baseFiles.set(file, git("show", `${base}:${file}`));
    } catch {
    }
  }
  return ownView(roles, await rolesChangedSince(library, since), { me: await actorOf(root), since, baseFiles, predecessors, landed });
}

export async function judgeAgainst(root, library, roles, expected, predecessors = new Map(), landed = new Map()) {
  const drifted = driftOf(expected, diskAt(root));
  const branch = await branchReading(root, expected, drifted);
  const orphaned = drifted.some(({ problem }) => problem === "orphan") && branch.since !== undefined;
  const sources = new Map([...sourcesOf(roles), ...(orphaned ? orphanSources(drifted, await rolesChangedSince(library, branch.since)) : [])]);
  const writes = new Map();
  for (const id of new Set(drifted.flatMap(({ file }) => sources.get(file) ?? []))) writes.set(id, await library.history({ id }));
  const me = await actorOf(root);
  return (drift) => judgeDrift(drift, { sources, writes, me, predecessors, landed, roles, expected, ...branch });
}

async function branchReading(root, expected, drifted) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    const { base, since } = forkOf(git);
    const branchChanged = new Set(changedSince(git, base).filter((file) => file !== "CLAUDE.md" || generatedRegion(git("show", `${base}:CLAUDE.md`)) !== generatedRegion(readFileSync(path.join(root, file), "utf8"))));
    const onMain = new Set();
    for (const [file, content] of expected) {
      try {
        if (lf(git("show", `origin/main:${file}`)) === lf(content)) onMain.add(file);
      } catch {
      }
    }
    const wroteAt = new Map();
    for (const { file } of drifted.filter(({ file }) => branchChanged.has(file))) {
      const at = git("status", "--porcelain", "--", file).trim() !== "" ? statSync(path.join(root, file), { throwIfNoEntry: false })?.mtime : git("log", "-1", "--format=%cI", `${base}..HEAD`, "--", file).trim();
      if (at) wroteAt.set(file, new Date(at).toISOString());
    }
    const textOf = (file, content) => (content === undefined ? undefined : file === "CLAUDE.md" ? generatedRegion(content) : lf(content));
    const textAt = (commit, file) => {
      try {
        return textOf(file, git("show", `${commit}:${file}`));
      } catch {
        return undefined;
      }
    };
    const before = git("merge-base", "origin/main", "HEAD").trim();
    const replaced = new Set(drifted.map(({ file }) => file).filter((file) => branchChanged.has(file) && textAt(before, file) !== textAt(base, file) && [textAt("HEAD", file), textAt(before, file)].includes(textOf(file, diskAt(root).read(file)))));
    return { since, branchChanged, onMain, wroteAt, replaced };
  } catch {
    return { branchChanged: undefined, onMain: new Set() };
  }
}

async function actorOf(root) {
  const { SESSION_ENV, WATCHED_HARNESSES } = await reach(root, "@storytree/project-and-caller/caller", ["@storytree/base-dev-loop"]);
  for (const harness of WATCHED_HARNESSES) {
    const session = harness.shellSession === undefined ? undefined : process.env[harness.shellSession]?.trim();
    if (session) return `session:${session}`;
  }
  const named = process.env[SESSION_ENV]?.trim();
  if (named) return `session:${named}`;
  try {
    return `person:${userInfo().username}`;
  } catch {
    return `person:${process.env.USER ?? process.env.USERNAME ?? "unknown"}`;
  }
}

const lf = (text) => text.replace(/\r\n/g, "\n");

export function syncGuidance(expected, { root, check, judge = (drift) => ({ own: drift, others: [] }), log = (line) => console.log(line), error = (line) => console.error(line) }) {
  const drift = driftOf(expected, diskAt(root));
  const { own, others } = judge(drift);
  if (!check) {
    for (const { file, problem } of own) {
      if (problem === "orphan") {
        rmSync(path.join(root, file));
        if (file.endsWith("/SKILL.md") && readdirSync(path.dirname(path.join(root, file))).length === 0) rmSync(path.dirname(path.join(root, file)), { recursive: true });
      }
      else {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), expected.get(file));
      }
      log(`${problem === "orphan" ? "removed" : "wrote"} ${file}`);
    }
    if (others.length > 0) {
      log(`Left as committed: another editor's library edit, not yet on origin/main, lands with that editor's pull request:\n${others.map(({ file, problem, editor }) => `  ${problem}: ${file}, last edited by ${editor.actor} at ${editor.at} (${editor.id})`).join("\n")}`);
    }
    if (drift.length === 0) log("the guidance already matches the library");
  } else {
    if (own.length > 0) {
      error(`The committed guidance has drifted from the library:\n${own.map(({ file, problem, why }) => `  ${problem}: ${file}${why === undefined ? "" : ` (${why})`}`).join("\n")}`);
      error("Run `pnpm build:guidance` and commit what it changes.");
    }
    if (others.length > 0) {
      log(`Not this branch's drift: another editor's library edit, not yet on origin/main, lands with that editor's pull request:\n${others.map(({ file, problem, editor }) => `  ${problem}: ${file}, last edited by ${editor.actor} at ${editor.at} (${editor.id})`).join("\n")}`);
    }
    if (drift.length === 0) log("the guidance matches the library");
  }

  const over = overBudget(expected);
  for (const { file, bytes, budget } of over) error(`over budget: ${file} is ${bytes} bytes; its budget is ${budget}`);
  return (check && own.length > 0) || over.length > 0 ? 1 : 0;
}

const diskAt = (root) => ({
  read(file) {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return undefined;
    }
  },
  list(dir) {
    if (SKILL_DIRS.includes(dir)) {
      try {
        return readdirSync(path.join(root, dir))
          .map((name) => `${dir}/${name}/SKILL.md`)
          .filter((file) => existsSync(path.join(root, file)));
      } catch {
        return [];
      }
    }
    if (!(dir in ROLE_DIRS)) return [];
    try {
      return readdirSync(path.join(root, dir)).map((name) => `${dir}/${name}`);
    } catch {
      return [];
    }
  },
});

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = checkoutRoot();
  if (process.argv.includes("--when")) {
    console.log(JSON.stringify(await guidanceFor(root, process.argv.includes("--guidance"))));
  } else {
    const { stopStartedLibrary, withLibrary } = await reach(root, "@storytree/repo-checks/library-reach");
    process.once("SIGINT", () => {
      console.error("\nguidance: interrupted");
      void stopStartedLibrary().finally(() => process.exit(130));
    });
    await main(root, process.argv.includes("--check"), withLibrary).then(
      (code) => {
        process.exitCode = code;
      },
      (error) => {
        console.error(`\nguidance: ${error.stack ?? error.message}`);
        process.exitCode = 1;
      },
    );
  }
}
