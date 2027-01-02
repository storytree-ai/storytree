import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { releaseSource, versionAt } from "../../packages/app/src/updates/release-source.ts";
import { INSTALL_COMMAND } from "./delivery-assets.mjs";
import { missingAssets, uploads } from "./release-assets.mjs";

const repository = "storytree-ai/storytree";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).trim();
const output = (key, value) => appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);

function onMain(sha) {
  git("merge-base", "--is-ancestor", sha, "origin/main");
}

function complete(names, version) {
  const missing = missingAssets(names, version);
  if (missing.length > 0) throw new Error(`Missing release assets: ${missing.join(", ")}`);
}

function built(version) {
  const files = readdirSync("apps/desktop/release").filter(uploads);
  complete(files, version);
  return files;
}

function againstPublished(version) {
  const result = spawnSync("gh", ["api", `repos/${repository}/releases/latest`], { encoding: "utf8" });
  if (result.status !== 0) {
    if (result.stderr.includes("HTTP 404")) return "newer";
    throw new Error(result.stderr || "Could not read the latest release");
  }
  const latest = JSON.parse(result.stdout).tag_name;
  if (!/^v\d+\.\d+\.\d+$/.test(latest)) throw new Error(`Unrecognised release version: ${latest}`);
  const order = version.localeCompare(latest.slice(1), "en", { numeric: true });
  return order > 0 ? "newer" : order === 0 ? "latest" : "older";
}

if (process.env.STORYTREE_REHEARSAL === "true" && ["source", "draft", "upload", "publish"].includes(process.argv[2])) {
  throw new Error(`A rehearsal never runs ${process.argv[2]}: it builds and checks, and publishes nothing`);
}

if (process.argv[2] === "source") {
  const run = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).workflow_run;
  const sha = releaseSource(run);
  if (sha === undefined) {
    console.log("No successful CI run on main to release.");
  } else {
    onMain(sha);
    const version = versionAt(git, sha);
    if (againstPublished(version) === "newer") {
      output("sha", sha);
      output("version", version);
    } else console.log(`${version} was already published or superseded.`);
  }
} else if (["draft", "upload", "publish"].includes(process.argv[2])) {
  const sha = process.env.RELEASE_SHA;
  const version = process.env.STORYTREE_RELEASE_VERSION;
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Missing verified release identity");
  onMain(sha);
  const standing = againstPublished(version);
  const tag = `v${version}`;
  if (standing === "latest") console.log(`${tag} is already published: a late build waits for the next version.`);
  else if (standing === "newer") {
    const existing = spawnSync("gh", ["release", "view", tag, "--repo", repository, "--json", "isDraft,targetCommitish,assets"], { encoding: "utf8" });
    const release = existing.status === 0 ? JSON.parse(existing.stdout) : undefined;
    if (release !== undefined && (!release.isDraft || release.targetCommitish !== sha)) throw new Error("Release identity already belongs to another publication");
    if (process.argv[2] === "draft") {
      if (release === undefined) gh("release", "create", tag, "--repo", repository, "--target", sha, "--draft", "--title", `storytree ${version}`, "--notes", notes(INSTALL_COMMAND.trim(), sha));
    } else if (release === undefined) {
      throw new Error(`No draft release ${tag} to ${process.argv[2]}`);
    } else if (process.argv[2] === "upload") {
      const dir = "apps/desktop/release";
      gh("release", "upload", tag, ...built(version).map((file) => path.join(dir, file)), "--repo", repository, "--clobber");
    } else {
      complete(release.assets.map((asset) => asset.name), version);
      gh("release", "edit", tag, "--repo", repository, "--draft=false", "--latest");
    }
  } else console.log(`${version} was already published or superseded.`);
} else if (process.argv[2] === "rehearse") {
  const version = process.env.STORYTREE_RELEASE_VERSION || JSON.parse(readFileSync("apps/desktop/package.json", "utf8")).version;
  built(version);
  console.log(`Rehearsal: the complete Windows set for ${version} was built; nothing was drafted, uploaded or published.`);
} else throw new Error("Use source, draft, upload, publish or rehearse");

function notes(command, sha) {
  return [
    "## Install",
    "",
    "Needs Windows (x64 or arm64) and Claude Code or Codex, installed and signed in. In PowerShell, run:",
    "",
    "```powershell",
    command,
    "```",
    "",
    "It installs the app and opens it; Help → First-run guide in the app connects your agent.",
    "",
    `Windows installers, one per architecture (\`windows-x64-setup.exe\` for most PCs, \`windows-arm64-setup.exe\` for ARM PCs such as Snapdragon laptops; the one-liner picks for you), built from verified merged main ${sha}. First-user delivery follows only the owner's stable pin; it is unavailable until the first pin.`,
    "",
    "If a Windows update stays on **Installing, please wait...** and never finishes, [these steps](https://github.com/storytree-ai/storytree/blob/main/INSTALL.md#if-a-windows-update-never-finishes) get it unstuck.",
    "",
    "Alpha installations follow every published build. To install alpha explicitly, use the command in install-storytree-alpha.txt. Existing installations retain their channel.",
  ].join("\n");
}
