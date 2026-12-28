import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const UPLOADER_KEY = path.join(homedir(), ".storytree", "evidence", "uploader.json");

const GCLOUD = existsSync(path.join(homedir(), "google-cloud-sdk", "bin", "gcloud")) ? path.join(homedir(), "google-cloud-sdk", "bin", "gcloud") : "gcloud";

function gcloudRun(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CLOUDSDK_CORE_DISABLE_PROMPTS: "1" } });
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (errors += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(output) : reject(new Error(`gcloud ${args.slice(2, 4).join(" ")} failed (${code}): ${errors.trim().split("\n").at(-1) ?? ""}`))));
  });
}

export function evidenceBucket({ key = UPLOADER_KEY, gcloud = GCLOUD, run = gcloudRun } = {}) {
  let project;
  const named = () => {
    if (project !== undefined) return project;
    if (!existsSync(key)) throw new Error(`No uploader key at ${key}: the evidence bucket's key lives on the Mint box (infra/evidence-bucket's README, step 2)`);
    const id = JSON.parse(readFileSync(key, "utf8")).project_id;
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(String(id))) throw new Error(`The uploader key at ${key} names no cloud project`);
    return (project = id);
  };
  const storage = (...args) => run(gcloud, [`--credential-file-override=${key}`, "--quiet", "storage", ...args]);
  const address = (name) => `gs://${named()}-evidence/${name}`;
  return {
    check: () => void named(),
    address,
    link: (name) => `https://storage.cloud.google.com/${named()}-evidence/${name}`,
    upload: (file, name) => storage("cp", file, address(name)),
    async folders() {
      const listed = await storage("ls", address(""));
      return listed.split("\n").map((line) => /\/([^/]+)\/$/.exec(line.trim())?.[1]).filter((pr) => pr !== undefined);
    },
    remove: (pr) => storage("rm", "--recursive", address(`${pr}/`)),
  };
}

const PR = /^\d+$/;
const INCREMENT = /^increment_[0-9a-f]{12}$/;

function folderOf(pr, increment) {
  if (pr !== undefined && increment !== undefined) throw new Error("Give --pr <n> or --increment <id>, not both: the evidence is filed under one");
  if (increment !== undefined) {
    if (!INCREMENT.test(String(increment))) throw new Error(`Give the increment's id (--increment increment_<12 hex>), not ${JSON.stringify(increment)}: the evidence is filed under it`);
    return { folder: String(increment), named: String(increment), linked: "its verdicts' notes" };
  }
  if (pr === undefined) throw new Error("Give --pr <n> or --increment <id> (a landing with no pull request): the evidence is filed under it");
  const number = String(pr).replace(/^#/, "");
  if (!PR.test(number)) throw new Error(`Give the pull request's number (--pr <n>), not ${JSON.stringify(pr)}: the evidence is filed under it`);
  return { folder: number, named: `#${number}`, linked: "the pull request body" };
}

export async function uploadEvidence({ pr, increment, files, under, readme, bucket = evidenceBucket() }) {
  const { folder, named, linked } = folderOf(pr, increment);
  if (files.length === 0) throw new Error("Give the evidence files to upload");
  const names = new Map();
  for (const file of files) {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`${file} is not a file`);
    const name = path.basename(file);
    if (names.has(name)) throw new Error(`${names.get(name)} and ${file} are both ${name}: upload them in two runs with different --under folders`);
    names.set(name, file);
  }
  bucket.check();
  const prefix = [folder, ...(under ? String(under).split(/[\\/]+/).filter(Boolean) : [])].join("/");
  const links = [];
  for (const [name, file] of names) {
    await bucket.upload(file, `${prefix}/${name}`);
    links.push({ name, url: bucket.link(`${prefix}/${name}`) });
  }
  if (readme !== undefined) {
    const text = existsSync(readme) ? readFileSync(readme, "utf8") : `# ${path.basename(path.dirname(readme))}\n`;
    const listed = [...names.keys()].map((name) => `\`${prefix}/${name}\``).join(", ");
    writeFileSync(readme, `${text.trimEnd()}\n\nIn the evidence bucket for ${named}, linked from ${linked} (ADR-1234; deleted after 90 days or when its arc closes): ${listed}.\n`);
  }
  return { links, folder, named };
}

const prOf = (ref) => /^#?(\d+)$/.exec(String(ref ?? "").trim())?.[1];

export async function bucketSweepPlan(bucket, arcs, { branchOf = () => undefined, incrementOfBranch = () => undefined, pullRequestOf = () => undefined } = {}) {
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
  for (const pr of (await bucket.folders()).sort((a, b) => Number(a) - Number(b) || (a < b ? -1 : 1))) {
    const own = INCREMENT.test(pr);
    let branch = own ? undefined : branchOf(pr);
    if (!own && branch === undefined) {
      const asked = await pullRequestOf(pr);
      if (asked?.state === "OPEN") {
        keep.push({ pr, why: `#${pr} is open` });
        continue;
      }
      if (asked?.state !== "CLOSED" && asked?.state !== "MERGED") {
        keep.push({ pr, why: `#${pr}'s state could not be read` });
        continue;
      }
      branch = asked.branch;
    }
    const ids = (own ? [pr] : [...new Set([branch === undefined ? undefined : incrementOfBranch(branch), ...(byPr.get(pr) ?? [])])]).filter((id) => id !== undefined && arcOf.has(id));
    if (ids.length === 0) {
      keep.push({ pr, why: `no increment is known for ${own ? pr : `#${pr}`}` });
      continue;
    }
    const views = [...new Set(ids.map((id) => arcOf.get(id)))];
    const open = views.filter((view) => view.state !== "closed");
    if (open.length > 0) {
      keep.push({ pr, why: open.map((view) => `${view.arc.id} is ${view.state}`).join(", ") });
      continue;
    }
    const folder = bucket.address(`${pr}/`).replace(/^gs:\/\//, "");
    const namer = naming.find((one) => one.text.includes(folder));
    if (namer !== undefined) {
      keep.push({ pr, why: `${namer.id} names it` });
      continue;
    }
    go.push({ pr, arcs: views.map((view) => view.arc.id).sort() });
  }
  return { go, keep };
}

export async function applyBucketSweep(bucket, plan) {
  for (const { pr } of plan.go) await bucket.remove(pr);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const value = (name) => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args.splice(at, 2)[1];
  };
  const pr = value("pr");
  const increment = value("increment");
  const under = value("under");
  const readme = value("readme");
  try {
    const { links, named } = await uploadEvidence({ pr, increment, files: args.map((file) => path.resolve(file)), under, readme: readme === undefined ? undefined : path.resolve(readme) });
    console.log(`Uploaded ${links.length} evidence file${links.length === 1 ? "" : "s"} for ${named}${readme === undefined ? "" : `, linked from ${readme}`}. For ${increment === undefined ? "the pull request body" : "its verdicts' notes (the acceptance run's evidence)"}:`);
    for (const { name, url } of links) console.log(`- [${name}](${url})`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
