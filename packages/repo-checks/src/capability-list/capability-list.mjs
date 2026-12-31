import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { WORKSPACE_ROOTS } from "@storytree/base-dev-loop/test-scope";
import { readClaims } from "@storytree/session-management";
import { workRecords } from "@storytree/work-records";

import { activityLogOf, withLibrary } from "./library-reach.mjs";
import { REVIEW_LEDGER, handedContracts, reviewProblems, reviewVerdict, touchedSlices } from "./review-standing.mjs";
import { parseManifest } from "../lint/workspace-manifest.mjs";

export function incrementOfBranch(branch) {
  const named = /(?:^|[/_-])increment[-_]([0-9a-f]{12})(?![0-9a-f])/i.exec(branch ?? "");
  return named === null ? undefined : `increment_${named[1].toLowerCase()}`;
}

export function incrementOf(branch, env = process.env) {
  const named = incrementOfBranch(branch);
  if (named !== undefined) return named;
  try {
    const { pull_request: pullRequest } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const body = pullRequest?.body ?? "";
    const id = /^ *increment: (increment_[0-9a-f]{12})(?![0-9a-f])/im.exec(body) ?? /\b(increment_[0-9a-f]{12})(?![0-9a-f])/i.exec(body);
    return id?.[1].toLowerCase();
  } catch {
    return undefined;
  }
}

function eventOf(env) {
  try {
    return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  } catch {
    return {};
  }
}

export function dependabots(env = process.env) {
  return eventOf(env).pull_request?.user?.login === "dependabot[bot]";
}

export function incrementOfMergeGroup(env = process.env) {
  const message = eventOf(env).merge_group?.head_commit?.message ?? "";
  const named = /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(message.split("\n")[0]);
  return named === null ? undefined : incrementOfBranch(named[1]);
}

export function unnamedVerdict(decision, env = process.env) {
  if (env.GITHUB_EVENT_NAME !== "pull_request") return { fail: false, reason: decision.reason };
  if (dependabots(env)) return { fail: false, reason: `${decision.reason}: Dependabot's pull requests are exempt` };
  return { fail: true, reason: `${decision.reason}: every pull request must name its increment, on its branch (claude/increment-<12 hex>-…) or in its body, on a line reading Increment: increment_<12 hex>` };
}

export function currentBranch(root, env = process.env) {
  if (env.GITHUB_HEAD_REF) return env.GITHUB_HEAD_REF;
  return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export async function claimedIncrement(library, branch, env = process.env) {
  if (env.GITHUB_ACTIONS === "true" || [undefined, "HEAD", "main", "master"].includes(branch)) return undefined;
  const log = await activityLogOf(library);
  if (log === undefined) return undefined;
  const claims = await readClaims(log, library.name);
  return claims.find((claim) => claim.branch === branch && claim.increment !== undefined)?.increment;
}

export async function branchIncrement(library, branch, env = process.env) {
  return incrementOf(branch, env) ?? claimedIncrement(library, branch, env);
}

export async function branchTree(library, branch, env = process.env) {
  return library.projectTree({ pendingOf: await branchIncrement(library, branch, env) });
}

export function staleProblems(increment, stale) {
  return stale.map(({ record, type, base, moved }) =>
    `${increment}'s pending change to ${type} ${record} was read at history entry ${base}, but entry ${moved.seq} (${moved.action} ${moved.at}${moved.actor === undefined ? "" : ` by ${moved.actor}`}) has changed it since: read it again and write the change again (ADR-0966 D5)`);
}

export function capabilityListFor(root, env = process.env) {
  try {
    const branch = currentBranch(root, env);
    const increment = incrementOf(branch, env);
    if (increment === undefined) return { run: false, reason: `branch ${branch} names no increment` };
    return { run: true, reason: incrementOfBranch(branch) === undefined ? `${branch}'s pull request body names ${increment}` : `${branch} is ${increment}'s` };
  } catch {
    return { run: false, reason: "Git cannot say which branch this is" };
  }
}

export async function capabilitiesOf(root, files, tree, options = {}) {
  const { capabilitiesOfFiles, isCapabilityJson } = await import("@storytree/map/code-survey");
  const owners = await capabilitiesOfFiles(root, files, tree, options);
  return new Map([...owners].map(([file, { capability, also = [] }]) => [file, isCapabilityJson(file) ? [capability, ...also] : capability]));
}

const titleNumber = (title) => {
  const match = /^\s*(\d+)\s*·/.exec(title);
  return match === null ? undefined : Number(match[1]);
};

const bareTitle = (title) => title.replace(/^\s*\d+\s*·\s*/, "").toLowerCase();

export async function staleTitles(root, files, tree, options = {}) {
  const { capabilityJsonFrom, isCapabilityJson } = await import("@storytree/map/code-survey");
  const { packageFolders } = await import("@storytree/map/package-of");
  const { readText = (file) => readFileSync(path.join(root, file), "utf8"), alsoOwned } = options;
  const stale = [];
  for (const raw of files) {
    const file = raw.replaceAll("\\", "/");
    if (!isCapabilityJson(file)) continue;
    const story = tree.stories.find((each) => each.mapped === undefined && packageFolders(each, alsoOwned).some((folder) => file.startsWith(`${folder}/`)));
    if (story === undefined) continue;
    let declared;
    try {
      declared = capabilityJsonFrom(readText(file) ?? "");
    } catch {
      continue;
    }
    if (declared === undefined) continue;
    const titles = [...(declared.capability === undefined ? [] : [declared.capability]), ...Object.values(declared.exceptions)];
    for (const title of titles) {
      const own = story.capabilities.find((each) => titleNumber(each.title) === titleNumber(title));
      if (own !== undefined && !bareTitle(title).startsWith(bareTitle(own.title))) stale.push({ file, title, library: own.title });
    }
  }
  return stale;
}

export function unlistedCapabilities(owners, listed, tree) {
  const titles = new Map(tree.stories.flatMap((story) => story.capabilities.map(({ id, title }) => [id, `${story.title} ${title}`])));
  const unlisted = new Map();
  for (const [file, held] of owners) {
    for (const capability of [held].flat()) {
      if (listed.includes(capability)) continue;
      unlisted.set(capability, [...(unlisted.get(capability) ?? []), file]);
    }
  }
  return [...unlisted].map(([capability, files]) => ({ capability, title: titles.get(capability) ?? capability, files }));
}

export async function branchVerdict(library, root, branch, changed, options = {}, env = process.env) {
  const increment = await branchIncrement(library, branch, env);
  const record = await library.get(increment);
  if (record === null || record.type !== "increment") return { missing: true };
  const tree = await branchTree(library, branch, env);
  const owners = await capabilitiesOf(root, changed, tree, options);
  const stale = staleProblems(increment, (await workRecords(library).stalePending(increment)) ?? []);
  return { unlisted: unlistedCapabilities(owners, record.fields.capabilities ?? [], tree), checked: owners.size, stale, staleTitles: await staleTitles(root, changed, tree, options) };
}

const MANIFEST = new RegExp(`^(?:${WORKSPACE_ROOTS.join("|")})/[^/]+/package\\.json$`);

function workspacePackages(root, rev) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const listed = rev === undefined
    ? git("ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...WORKSPACE_ROOTS)
    : git("ls-tree", "-r", "--name-only", "-z", rev, "--", ...WORKSPACE_ROOTS);
  const names = new Set();
  for (const file of listed.split("\0").filter((each) => MANIFEST.test(each))) {
    const { name } = parseManifest(file, rev === undefined ? readFileSync(path.join(root, file), "utf8") : git("show", `${rev}:${file}`));
    if (typeof name === "string") names.add(name);
  }
  return names;
}

function movedFiles(root, mergeBase) {
  const listed = execFileSync("git", ["diff", "-M40%", "--name-status", "--diff-filter=R", "-z", mergeBase], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).split("\0");
  const moved = new Map();
  for (let at = 0; at + 2 < listed.length; at += 3) moved.set(listed[at + 2], listed[at + 1]);
  return moved;
}

export function importRewritesOnly(root, files, base = "origin/main") {
  const mergeBase = execFileSync("git", ["merge-base", base, "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const before = workspacePackages(root, mergeBase);
  const after = workspacePackages(root);
  const gone = [...before].filter((name) => !after.has(name));
  const born = [...after].filter((name) => !before.has(name));
  const escape = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const specifier = gone.length === 0 || born.length === 0 ? undefined : new RegExp(`(["'\`])(?:${[...gone, ...born].map(escape).join("|")})(?=[/"'\`])`, "g");
  const moved = movedFiles(root, mergeBase);
  const unextended = (file) => file.replace(/\.[cm]?[jt]sx?$/, "");
  const followed = new Map([...moved].map(([now, was]) => [unextended(was), unextended(now)]));
  const normalised = (text, file, follow) => {
    const named = specifier === undefined ? text : text.replace(specifier, "$1\0renamed");
    return named.replace(/(["'`])(\.{1,2}\/[^"'`\n]*)\1/g, (_, quote, relative) => {
      const full = path.posix.join(path.posix.dirname(file), relative);
      const target = unextended(full);
      return `${quote}\0${follow ? followed.get(target) ?? target : target}${full.slice(target.length)}${quote}`;
    });
  };
  const rewrites = new Set();
  for (const file of files) {
    const origin = moved.get(file) ?? file;
    let was, now;
    try {
      was = execFileSync("git", ["show", `${mergeBase}:${origin}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      now = readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    if (was !== now && normalised(was, origin, true) === normalised(now, file, false)) rewrites.add(file);
  }
  return rewrites;
}

export function textReader(root) {
  let base;
  return (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      base ??= execFileSync("git", ["merge-base", "origin/main", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      return execFileSync("git", ["show", `${base}:${file}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    }
  };
}

export function baseReader(root) {
  let base;
  return (file) => {
    try {
      base ??= execFileSync("git", ["merge-base", "origin/main", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      return execFileSync("git", ["show", `${base}:${file}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      return undefined;
    }
  };
}

async function reviewOf(library, ownDatabase, increment, touched) {
  const verdict = await reviewVerdict(await ownDatabase(REVIEW_LEDGER), { project: library.name, increment, touched, handed: await handedContracts(library, increment) });
  return reviewProblems(increment, verdict);
}

function reviewLines(increment, problems) {
  if (problems.length === 0) return { out: [`${increment} has no review finding standing`], err: [], code: 0 };
  return { out: [], err: [`${increment}'s review does not stand clear:\n${problems.map((problem) => `  ${problem}`).join("\n")}`], code: 1 };
}

const COMMAND = "node --import tsx packages/repo-checks/src/door/capability-list.mjs";

const DEADLINE_MS = 60_000;

export const STALLED = Symbol("stalled");

async function beforeDeadline(ms, work) {
  let timer;
  const deadline = new Promise((resolve) => (timer = setTimeout(resolve, ms, STALLED)));
  try {
    return await Promise.race([work(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function reachTwice(ms, read) {
  const first = await beforeDeadline(ms, read);
  if (first !== STALLED) return { answer: first };
  return { answer: await beforeDeadline(ms, read), stalled: true };
}

export async function endStalled(code, { stop, exit }) {
  await beforeDeadline(3_000, () => stop().catch(() => {}));
  exit(code);
}

export function stalledAnswer(out) {
  return { code: 1, stalled: true, out, err: ["The library stopped answering and could not be reached, so this branch was not judged."] };
}

export const deadlineOf = (env) => Number(env.STORYTREE_CAPABILITY_LIST_DEADLINE_MS) || DEADLINE_MS;

export async function branchDecision({ root, env, reach }) {
  const decision = capabilityListFor(root, env);
  if (decision.run || env.GITHUB_ACTIONS === "true") return decision;
  const unasked = { run: false, reason: `${decision.reason}, and the library could not be asked which increment's claim is on it` };
  let branch, asked;
  try {
    branch = currentBranch(root, env);
  } catch {
    return decision;
  }
  try {
    asked = await beforeDeadline(deadlineOf(env), () => reach(async (library) => ({ increment: await claimedIncrement(library, branch, env) }), COMMAND));
  } catch {
    return unasked;
  }
  if (asked === STALLED) return { ...unasked, stalled: true };
  if (asked === undefined) return unasked;
  const { increment } = asked;
  if (increment === undefined) return { run: false, reason: `${decision.reason}, and no claim is held on it` };
  return { run: true, reason: `${increment}'s claim is on ${branch}`, increment };
}

export async function checkBranch({ root, env, reach, changedFiles, options }) {
  const inCi = env.GITHUB_ACTIONS === "true";
  const queued = inCi ? incrementOfMergeGroup(env) : undefined;
  const deadline = deadlineOf(env);
  if (queued !== undefined) {
    const { answer: problems, stalled } = await reachTwice(deadline, () => reach((library, { ownDatabase }) => reviewOf(library, ownDatabase, queued, []), COMMAND));
    const notChecked = "not checked: the capability list is checked on the pull request, not in the merge queue";
    if (problems === STALLED) return stalledAnswer([notChecked]);
    if (problems === undefined) return { code: 1, out: [notChecked], err: [], ...(stalled && { stalled }) };
    const review = reviewLines(queued, problems);
    return { ...review, out: [notChecked, ...review.out], ...(stalled && { stalled }) };
  }
  const decision = await branchDecision({ root, env, reach });
  if (!decision.run) {
    const unnamed = inCi ? unnamedVerdict(decision, env) : { fail: false, reason: decision.reason };
    if (unnamed.fail) return { code: 1, out: [], err: [unnamed.reason] };
    return { code: 0, out: [`not checked: ${unnamed.reason}`], err: [], ...(decision.stalled && { stalled: true }) };
  }
  const branch = currentBranch(root, env);
  const increment = decision.increment ?? incrementOf(branch, env);
  const touched = changedFiles(root);
  const rewrites = importRewritesOnly(root, touched);
  const changed = touched.filter((file) => !rewrites.has(file));
  const out = [];
  const err = [];
  let code = 0;
  if (rewrites.size > 0) out.push(`${rewrites.size} file${rewrites.size === 1 ? "" : "s"} only rewrite an import to follow a package or file this branch renames or moves, so change no capability`);
  const { answer: verdict, stalled } = await reachTwice(deadline, () => reach(async (library, { ownDatabase }) => {
    const found = await branchVerdict(library, root, branch, changed, options, env);
    if (found.missing || !inCi) return found;
    return { ...found, review: await reviewOf(library, ownDatabase, increment, touchedSlices(changed)) };
  }, COMMAND));
  if (verdict === STALLED) return stalledAnswer(out);
  if (verdict === undefined) return { code: 1, out, err, ...(stalled && { stalled }) };
  if (verdict.missing) return { code: 1, out, err: [`This branch names ${increment}, which is not an increment in the library.`], ...(stalled && { stalled }) };
  if (verdict.stale.length > 0) {
    err.push(`This branch's pending plan changes were written against records that have changed since:\n${verdict.stale.map((problem) => `  ${problem}`).join("\n")}`);
    code = 1;
  }
  if (verdict.unlisted.length > 0) {
    const lines = verdict.unlisted.map(({ capability, title, files }) => `  ${title} (${capability}): ${files.join(", ")}`);
    err.push(`This branch changes capabilities ${increment} does not list:\n${lines.join("\n")}\nAdd each to its capabilities list if the increment changes it (\`storytree arc increment edit ${increment} --capabilities …\`, or the edit_plan tool), or take the change out of this branch (ADR-1528 D6).`);
    code = 1;
  } else out.push(`every capability this branch changes (${verdict.checked} file${verdict.checked === 1 ? "" : "s"} placed) is on ${increment}'s list`);
  if (verdict.staleTitles.length > 0) {
    const lines = verdict.staleTitles.map(({ file, title, library: held }) => `  ${file}: "${title}" is the library's "${held}"`);
    err.push(`This branch changes capability.json titles the library does not hold:\n${lines.join("\n")}\nWrite each title as the library holds it.`);
    code = 1;
  }
  if (verdict.review === undefined) out.push(`not checked: ${increment}'s review standing is checked in CI`);
  else {
    const review = reviewLines(increment, verdict.review);
    out.push(...review.out);
    err.push(...review.err);
    if (review.code === 1) code = 1;
  }
  return { code, out, err, ...(stalled && { stalled }) };
}
