import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { removeTemp } from "@storytree/test-waits";
import { test } from "node:test";

// @ts-expect-error: a plain .mjs packaging script, outside the typed source
import * as assets from "../release-assets.mjs";

const windows = (version: string): string[] => [
  ...["x64", "arm64"].flatMap((arch) => [`storytree-0.3-${version}-windows-${arch}-setup.exe`, `storytree-0.3-${version}-windows-${arch}-setup.exe.blockmap`]), "latest.yml",
  "install-storytree.ps1", "install-storytree.txt", "install-storytree-alpha.txt", "storytree-delivery.json",
];
const macAndLinux = (version: string) => [
  `storytree-0.3-${version}-mac-arm64.zip`, `storytree-0.3-${version}-mac-arm64.zip.blockmap`, "latest-mac.yml",
  "install-storytree.sh", "install-storytree-mac.txt", "install-storytree-mac-alpha.txt", "storytree-delivery-mac.json",
  `storytree-0.3-${version}-linux-x86_64.AppImage`, "latest-linux.yml", "storytree-delivery-linux.json",
];

test("4.6 a release's required set is the Windows assets alone, and each one missing from a set is named, another version's installers included", () => {
  assert.deepEqual([...assets.required("0.3.700")].sort(), windows("0.3.700").sort());
  assert.deepEqual(assets.missingAssets(windows("0.3.700"), "0.3.700"), []);
  for (const name of windows("0.3.700")) {
    assert.deepEqual(assets.missingAssets(windows("0.3.700").filter((each) => each !== name), "0.3.700"), [name]);
  }
  assert.deepEqual([...assets.missingAssets(windows("0.3.699"), "0.3.700")].sort(), windows("0.3.700").filter((name) => name.includes("0.3.700")).sort());
});

test("4.6 the release uploads only its own Windows assets: never a Mac or Linux file, nor build scratch", () => {
  const built = [...windows("0.3.700"), ...macAndLinux("0.3.700"), "storytree-0.3-0.3.700-portable-arm64.exe", "builder-debug.yml", "builder-effective-config.yaml", "win-unpacked", "mac-arm64", "linux-unpacked"];
  assert.deepEqual(built.filter((name) => assets.uploads(name)).sort(), [...windows("0.3.700"), "storytree-0.3-0.3.700-portable-arm64.exe"].sort());
});

test("4.6 the release workflow's script loads under plain Node, so a source it imports cannot fail only after the merge", () => {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("../release.mjs", import.meta.url))], { encoding: "utf8", env });
  assert.match(run.stderr, /Use source, draft, upload, publish\b/);
});

test("4.6 a release run started by a CI run that did not succeed takes a group of its own, so it never replaces a green commit's waiting release", () => {
  const workflow = readFileSync(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
  const expression = /^concurrency:\n  group: \$\{\{ (.+) \}\}$/m.exec(workflow)?.[1];
  assert.ok(expression, "release.yml's concurrency group is an expression of the CI run's conclusion");
  const format = (template: string, ...values: unknown[]) => template.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]));
  const groupFor = (conclusion: string, runId: number) =>
    new Function("github", "format", `return ${expression};`)({ event: { workflow_run: { conclusion } }, run_id: runId }, format) as string;
  assert.equal(groupFor("success", 1), groupFor("success", 2));
  for (const conclusion of ["failure", "cancelled"]) {
    assert.notEqual(groupFor(conclusion, 3), groupFor("success", 3));
    assert.notEqual(groupFor(conclusion, 3), groupFor(conclusion, 4));
  }
});

function releaseRepository(root: string) {
  const script = fileURLToPath(new URL("../release.mjs", import.meta.url));
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "release");
  const sha = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", sha);
  const log = path.join(root, "gh.log");
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "gh"), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  "api repos/storytree-ai/storytree/releases/latest") echo "{\\"tag_name\\":\\"$LATEST\\"}" ;;
  "release view"*"--json body"*) echo "notes" ;;
  "release view"*) cat "${root}/release.json" ;;
  "release download"*|"release upload"*|"release edit"*) ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const draft = (names: readonly string[]) => writeFileSync(path.join(root, "release.json"), JSON.stringify({ isDraft: true, targetCommitish: sha, assets: names.map((name) => ({ name })) }));
  const run = (step: string, latest = "v0.3.699") => {
    writeFileSync(log, "");
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, LATEST: latest, RELEASE_SHA: sha,
      STORYTREE_RELEASE_VERSION: "0.3.700", GITHUB_OUTPUT: path.join(root, "output") };
    delete env.NODE_OPTIONS;
    delete env.STORYTREE_REHEARSAL;
    const result = spawnSync(process.execPath, [script, step], { cwd: repo, encoding: "utf8", env });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, writes: readFileSync(log, "utf8").split("\n").filter((call) => /^release (upload|edit|create|delete)/.test(call)) };
  };
  return { repo, draft, run };
}

const posixGh = { skip: process.platform === "win32" && "platform:posix: GitHub's command line is stood in for by a shell script" };

test("4.6 publishing a draft that holds the whole Windows set makes it public and latest as its one write, uploading nothing; a published release takes no later upload", posixGh, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-publish-once-"));
  try {
    const release = releaseRepository(root);
    release.draft(windows("0.3.700"));
    const published = release.run("publish");
    assert.equal(published.status, 0, published.stderr);
    assert.deepEqual(published.writes, ["release edit v0.3.700 --repo storytree-ai/storytree --draft=false --latest"]);
    for (const step of ["upload", "publish"]) {
      const late = release.run(step, "v0.3.700");
      assert.equal(late.status, 0, late.stderr);
      assert.deepEqual(late.writes, [], step);
      assert.match(late.stdout, /v0\.3\.700 is already published: a late build waits for the next version/, step);
    }
  } finally {
    await removeTemp(root);
  }
});

test("4.6 publishing refuses a draft missing any one Windows asset, naming it, and writes nothing", posixGh, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-publish-incomplete-"));
  try {
    const release = releaseRepository(root);
    for (const name of windows("0.3.700")) {
      release.draft([...windows("0.3.700").filter((each) => each !== name), ...macAndLinux("0.3.700")]);
      const refused = release.run("publish");
      assert.notEqual(refused.status, 0, name);
      assert.ok(refused.stderr.includes(name), `the refusal names ${name}: ${refused.stderr}`);
      assert.deepEqual(refused.writes, [], name);
    }
  } finally {
    await removeTemp(root);
  }
});

test("4.6 the upload puts exactly the built Windows assets into the draft, no Mac or Linux file among them, and refuses a build missing one, naming it", posixGh, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-upload-"));
  try {
    const release = releaseRepository(root);
    release.draft([]);
    const built = path.join(release.repo, "apps", "desktop", "release");
    mkdirSync(built, { recursive: true });
    for (const name of [...windows("0.3.700"), ...macAndLinux("0.3.700"), "builder-debug.yml"]) writeFileSync(path.join(built, name), "");
    const uploaded = release.run("upload");
    assert.equal(uploaded.status, 0, uploaded.stderr);
    assert.equal(uploaded.writes.length, 1, uploaded.writes.join("\n"));
    const words = uploaded.writes[0]!.split(" ");
    assert.deepEqual(words.slice(0, 3), ["release", "upload", "v0.3.700"]);
    assert.deepEqual(words.slice(-3), ["--repo", "storytree-ai/storytree", "--clobber"]);
    assert.deepEqual(words.slice(3, -3).map((file) => path.basename(file)).sort(), windows("0.3.700").sort());
    rmSync(path.join(built, "latest.yml"));
    const refused = release.run("upload");
    assert.notEqual(refused.status, 0);
    assert.ok(refused.stderr.includes("latest.yml"), refused.stderr);
    assert.deepEqual(refused.writes, []);
  } finally {
    await removeTemp(root);
  }
});

test("4.22 the installer build asks electron-builder for the Windows installers alone, with publishing off, then writes the Windows delivery assets beside them", async () => {
  const build = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-dist-")));
  try {
    const desktop = fileURLToPath(new URL("..", import.meta.url));
    for (const name of ["dist.mjs", "download-failure.mjs", "started-directly.mjs"]) cpSync(path.join(desktop, name), path.join(build, name));
    const record = (entry: string) => `appendFileSync(new URL("./asked.jsonl", ${entry}), JSON.stringify(asked) + "\\n");`;
    const standIns = {
      "package.json": JSON.stringify({ type: "module", version: "0.3.700" }),
      "tools.mjs": "export async function stageTools() {}",
      "delivery-assets.mjs": `import { appendFileSync } from "node:fs";\nexport const deliveryAssets = (dir, version) => { const asked = { deliveryAssets: [dir, version] }; ${record("import.meta.url")} };`,
      "node_modules/electron-builder/package.json": JSON.stringify({ type: "module", exports: "./index.js" }),
      "node_modules/electron-builder/index.js": `import { appendFileSync } from "node:fs";\nexport const build = async (options) => { const asked = { build: options }; ${record('new URL("../../", import.meta.url)')} };`,
    };
    mkdirSync(path.join(build, "node_modules", "electron-builder"), { recursive: true });
    for (const [name, text] of Object.entries(standIns)) writeFileSync(path.join(build, name), text);
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NODE_OPTIONS;
    delete env.STORYTREE_RELEASE_VERSION;
    const run = spawnSync(process.execPath, ["dist.mjs"], { cwd: build, encoding: "utf8", env });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(readFileSync(path.join(build, "asked.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)), [
      { build: { win: [], publish: "never" } },
      { deliveryAssets: [path.join(build, "release"), "0.3.700"] },
    ]);
  } finally {
    await removeTemp(build);
  }
});

test("4.44 every release page links the steps out of a Windows update that never finishes", {
  skip: process.platform === "win32" && "platform:posix: GitHub's command line is stood in for by a shell script",
}, async () => {
  const script = fileURLToPath(new URL("../release.mjs", import.meta.url));
  const root = mkdtempSync(path.join(tmpdir(), "storytree-notes-"));
  try {
    const repo = path.join(root, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8" }).stdout.trim();
    git("init", "-q");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "release");
    const sha = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/main", sha);
    const notes = path.join(root, "notes.md");
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "gh"), `#!/bin/sh
case "$1 $2" in
  "api repos/storytree-ai/storytree/releases/latest") echo "HTTP 404" >&2; exit 1 ;;
  "release view") exit 1 ;;
  "release create") while [ "$1" != "--notes" ]; do shift; done; printf '%s' "$2" > "${notes}" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, RELEASE_SHA: sha, STORYTREE_RELEASE_VERSION: "0.3.700" };
    delete env.NODE_OPTIONS;
    delete env.STORYTREE_REHEARSAL;
    const run = spawnSync(process.execPath, [script, "draft"], { cwd: repo, encoding: "utf8", env });
    assert.equal(run.status, 0, run.stderr);
    assert.match(readFileSync(notes, "utf8"), /\(https:\/\/github\.com\/storytree-ai\/storytree\/blob\/main\/INSTALL\.md#if-a-windows-update-never-finishes\)/);
  } finally {
    await removeTemp(root);
  }
});

test("4.22 a release rehearsal never drafts, uploads or publishes, and checks only that the complete Windows asset set was built, naming what is missing", () => {
  const script = fileURLToPath(new URL("../release.mjs", import.meta.url));
  const version = "0.3.700";
  const cwd = mkdtempSync(path.join(tmpdir(), "storytree-rehearsal-"));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, STORYTREE_REHEARSAL: "true", STORYTREE_RELEASE_VERSION: version, GH_TOKEN: "" };
    delete env.NODE_OPTIONS;
    delete env.GITHUB_EVENT_PATH;
    delete env.RELEASE_SHA;
    const run = (step: string) => spawnSync(process.execPath, [script, step], { cwd, encoding: "utf8", env });
    for (const step of ["source", "draft", "upload", "publish"]) {
      const refused = run(step);
      assert.notEqual(refused.status, 0, step);
      assert.match(refused.stderr, new RegExp(`A rehearsal never runs ${step}`), step);
    }
    const release = path.join(cwd, "apps", "desktop", "release");
    mkdirSync(release, { recursive: true });
    const [first, ...rest] = windows(version);
    assert.ok(first);
    for (const name of rest) writeFileSync(path.join(release, name), "");
    const incomplete = run("rehearse");
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, new RegExp(first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    writeFileSync(path.join(release, first), "");
    const complete = run("rehearse");
    assert.equal(complete.status, 0, complete.stderr);
    assert.match(complete.stdout, /nothing was drafted, uploaded or published/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
