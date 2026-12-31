import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { applyBucketSweep, bucketSweepPlan, evidenceBucket, UPLOADER_KEY } from "./evidence-bucket.mjs";
import { checkoutOf, reach } from "./reach.mjs";
import { workRecords } from "@storytree/work-records";

const { incrementOfBranch } = await reach(checkoutOf(), "@storytree/repo-checks/capability-list");

export function isEvidence(file) {
  return /(^|\/)evidence\/(.+\/)?[^/]+\.(webm|json\.gz|png)$/.test(file) && path.posix.basename(file) !== "seed.json.gz";
}

export const INPUTS = [];

const EVIDENCE = "evidence";
const SOURCES = ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs", `:(exclude,glob)**/${EVIDENCE}/**`];

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

const lines = (text) => text.split("\n").filter((line) => line !== "");

function pullRequestsOf(root, file, head) {
  const found = new Map();
  for (const commit of lines(git(root, ["log", "--format=%H", head, "--", file]))) {
    const merges = lines(git(root, ["log", "--ancestry-path", "--merges", "--format=%s", `${commit}..${head}`]))
      .map((subject) => /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(subject))
      .filter((merge) => merge !== null);
    const merged = merges.at(-1);
    if (merged !== undefined) found.set(merged[1], { pr: merged[1], branch: merged[2] });
  }
  return [...found.values()];
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function readerOf(root, head, file) {
  const name = path.posix.basename(file);
  const folder = path.posix.basename(path.posix.dirname(file));
  let hits;
  try {
    hits = lines(git(root, ["grep", "-l", "-F", "-e", name, head, "--", ...SOURCES]));
  } catch (error) {
    if (error.status === 1) return undefined;
    throw error;
  }
  const named = new RegExp(`(?:(?:^|[^\\w.-])${escaped(folder)}/|["'\`])${escaped(name)}(?![\\w.-])`);
  return hits.map((hit) => hit.slice(head.length + 1)).sort().find((source) => named.test(git(root, ["show", `${head}:${source}`])));
}

const prOf = (ref) => /^#?(\d+)$/.exec(String(ref ?? "").trim())?.[1];

export function sweepPlan(root, arcs, { head = "HEAD", inputs = INPUTS } = {}) {
  const tracked = lines(git(root, ["ls-tree", "-r", "--name-only", head]));
  const arcOf = new Map();
  const byPr = new Map();
  const naming = [];
  for (const view of arcs) {
    for (const increment of view.increments) {
      arcOf.set(increment.id, view);
      const pr = prOf(increment.fields.outcome?.pr);
      if (pr !== undefined) byPr.set(pr, [...(byPr.get(pr) ?? []), increment.id]);
      if (view.state !== "closed" && increment.fields.status !== "closed") {
        const { title, objective, body } = increment.fields;
        naming.push({ id: increment.id, text: [title, objective, body].filter((part) => typeof part === "string").join("\n") });
      }
    }
  }
  const go = [];
  const keep = [];
  for (const file of tracked.filter(isEvidence).sort()) {
    if (inputs.some((folder) => file.startsWith(folder))) {
      keep.push({ file, why: "an input a script reads (ADR-1127 D2)" });
      continue;
    }
    const reader = readerOf(root, head, file);
    if (reader !== undefined) {
      keep.push({ file, why: `${reader} reads it` });
      continue;
    }
    const prs = pullRequestsOf(root, file, head);
    if (prs.length === 0) {
      keep.push({ file, why: "no pull request merged it, so no arc can be read" });
      continue;
    }
    const increments = new Set();
    const unmapped = [];
    for (const { pr, branch } of prs) {
      const ids = [incrementOfBranch(branch), ...(byPr.get(pr) ?? [])].filter((id) => id !== undefined && arcOf.has(id));
      if (ids.length === 0) unmapped.push(`#${pr}`);
      for (const id of ids) increments.add(id);
    }
    if (unmapped.length > 0) {
      keep.push({ file, why: `no increment is known for ${unmapped.join(", ")}` });
      continue;
    }
    const views = [...new Set([...increments].map((id) => arcOf.get(id)))];
    const open = views.filter((view) => view.state !== "closed");
    if (open.length > 0) {
      keep.push({ file, why: open.map((view) => `${view.arc.id} is ${view.state}`).join(", ") });
      continue;
    }
    const namer = naming.find((one) => one.text.includes(file) || one.text.includes(path.posix.dirname(file)));
    if (namer !== undefined) {
      keep.push({ file, why: `${namer.id} names it` });
      continue;
    }
    go.push({ file, arcs: views.map((view) => view.arc.id).sort(), prs: prs.map((one) => one.pr) });
  }
  return { go, keep };
}

function linked(markdown, target) {
  if (/^[a-z][a-z0-9+.-]*:|^[#/]/i.test(target)) return undefined;
  let [bare] = target.split(/[?#]/);
  try {
    bare = decodeURI(bare);
  } catch {
    return undefined;
  }
  return path.posix.normalize(path.posix.join(path.posix.dirname(markdown), bare));
}

export function applySweep(root, plan, { commit, date, repository }) {
  const gone = new Set(plan.go.map((one) => one.file));
  const link = (file) => `${repository}/blob/${commit}/${file}`;
  const repointed = [];
  for (const markdown of lines(git(root, ["ls-files", "--", "*.md"]))) {
    if (!existsSync(path.join(root, markdown))) continue;
    const text = readFileSync(path.join(root, markdown), "utf8");
    const next = text.replace(/(!?)\[([^\]]*)(?:\](?:\(([^()\s]+)((?:\s+"[^"]*")?)\))?)?/g, (whole, bang, label, target, title) => {
      if (target === undefined) return whole;
      const file = linked(markdown, target);
      if (file === undefined || !gone.has(file)) return whole;
      return `${bang}[${label}](${repository}/${bang === "!" ? "raw" : "blob"}/${commit}/${file}${title})`;
    });
    if (next !== text) {
      writeFileSync(path.join(root, markdown), next);
      repointed.push(markdown);
    }
  }
  if (repointed.length > 0) git(root, ["add", "--", ...repointed]);
  const byFolder = new Map();
  for (const { file } of plan.go) byFolder.set(path.posix.dirname(file), [...(byFolder.get(path.posix.dirname(file)) ?? []), file]);
  for (const [folder, files] of byFolder) {
    const readme = path.posix.join(folder, "README.md");
    const text = existsSync(path.join(root, readme)) ? readFileSync(path.join(root, readme), "utf8") : `# ${path.posix.basename(folder)}\n`;
    const listed = files.map((file) => `[${path.posix.basename(file)}](${link(file)})`).join(", ");
    writeFileSync(path.join(root, readme), `${text.trimEnd()}\n\nRemoved from \`main\` on ${date}, its arc closed (ADR-1123): ${listed}. Each link is its last copy, kept in git history.\n`);
    git(root, ["rm", "-q", "--", ...files]);
    git(root, ["add", "--", readme]);
  }
}

export function mergedBranches(root, head = "HEAD") {
  const branches = new Map();
  for (const subject of lines(git(root, ["log", "--merges", "--first-parent", "--format=%s", head]))) {
    const merged = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(subject);
    if (merged !== null && !branches.has(merged[1])) branches.set(merged[1], merged[2]);
  }
  return branches;
}

const ghRun = (root, args) => execFileSync("gh", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function pullRequestOf(root, pr, gh) {
  try {
    const { state, headRefName } = JSON.parse(gh(root, ["pr", "view", pr, "--json", "state,headRefName", "-R", repositoryOf(root)]));
    return { state, branch: headRefName };
  } catch {
    return undefined;
  }
}

const GITHUB_REMOTE = /^(?:git@github\.com(?:-[\w.-]+)?:|ssh:\/\/git@github\.com(?:-[\w.-]+)?\/|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

export function githubAddressOf(url) {
  const found = GITHUB_REMOTE.exec(String(url).trim());
  return found === null ? undefined : `https://github.com/${found[1]}/${found[2]}`;
}

export function repositoryOf(root) {
  const url = git(root, ["remote", "get-url", "origin"]).trim();
  const address = githubAddressOf(url);
  if (address === undefined) throw new Error(`not a GitHub repository URL: ${url}`);
  return address;
}

export async function sweepBucket(root, arcs, { apply = false, key = UPLOADER_KEY, bucket = evidenceBucket({ key }), log = console.log, gh = ghRun } = {}) {
  if (!existsSync(key)) {
    log(`The evidence bucket was not swept: no uploader key at ${key} (it lives on the Mint box).`);
    return;
  }
  const branches = mergedBranches(root);
  const swept = await bucketSweepPlan(bucket, arcs, { branchOf: (pr) => branches.get(pr), incrementOfBranch, pullRequestOf: (pr) => pullRequestOf(root, pr, gh) });
  for (const { pr, why } of swept.keep) log(`keep  ${bucket.address(`${pr}/`)}  (${why})`);
  for (const { pr, arcs: closed } of swept.go) log(`go    ${bucket.address(`${pr}/`)}  (${closed.join(", ")} closed)`);
  log(`${swept.go.length} pull-request or increment folder${swept.go.length === 1 ? "" : "s"} can leave the evidence bucket, ${swept.keep.length} stay.`);
  if (apply && swept.go.length > 0) {
    await applyBucketSweep(bucket, swept);
    log("Deleted them from the evidence bucket.");
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  const apply = process.argv.includes("--apply");
  const { withLibrary } = await reach(checkoutOf(), "@storytree/repo-checks/library-reach");
  const arcs = await withLibrary((library) => workRecords(library).arcViews(), "pnpm evidence:sweep");
  if (arcs === undefined) process.exit(1);
  const plan = sweepPlan(root, arcs);
  for (const { file, why } of plan.keep) console.log(`keep  ${file}  (${why})`);
  for (const { file, arcs: closed, prs } of plan.go) console.log(`go    ${file}  (${closed.join(", ")} closed; ${prs.map((pr) => `#${pr}`).join(" ")})`);
  console.log(`${plan.go.length} evidence file${plan.go.length === 1 ? "" : "s"} can leave main, ${plan.keep.length} stay.`);
  if (apply && plan.go.length > 0) {
    const commit = git(root, ["rev-parse", "HEAD"]).trim();
    applySweep(root, plan, { commit, date: new Date().toISOString().slice(0, 10), repository: repositoryOf(root) });
    console.log(`Deleted and staged them, each linked from its folder's README at ${commit.slice(0, 8)}: commit and open a pull request.`);
  }
  await sweepBucket(root, arcs, { apply });
}
