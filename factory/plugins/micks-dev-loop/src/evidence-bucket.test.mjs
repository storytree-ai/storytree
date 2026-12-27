import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { leakCounts } from "@storytree/repo-checks/leak-scan";

import { removeTemp } from "./testing.mjs";
import { applyBucketSweep, bucketSweepPlan, evidenceBucket, uploadEvidence } from "./evidence-bucket.mjs";

function folder(t) {
  const root = mkdtempSync(path.join(tmpdir(), "evidence-bucket-"));
  t.after(() => removeTemp(root));
  return root;
}

function standIn(listed = []) {
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    return args.includes("ls") ? listed.join("\n") + "\n" : "";
  };
  return { calls, run };
}

function key(root, project = "demo-project-1") {
  const file = path.join(root, "uploader.json");
  writeFileSync(file, JSON.stringify({ type: "service_account", project_id: project }));
  return file;
}

test("10.5 · an evidence file is uploaded under its pull request with the uploader's key, and its path in the bucket goes into the evidence folder's README", async (t) => {
  const root = folder(t);
  const gcloud = standIn();
  const bucket = evidenceBucket({ key: key(root), gcloud: "gcloud", run: gcloud.run });
  mkdirSync(path.join(root, "shots"));
  writeFileSync(path.join(root, "shots", "after.png"), "after");
  writeFileSync(path.join(root, "shots", "clip.webm"), "clip");
  const readme = path.join(root, "evidence", "README.md");
  mkdirSync(path.dirname(readme));
  writeFileSync(readme, "# The look\n");

  const { links } = await uploadEvidence({ pr: "412", files: [path.join(root, "shots", "after.png"), path.join(root, "shots", "clip.webm")], under: "rail", readme, bucket });

  const override = `--credential-file-override=${path.join(root, "uploader.json")}`;
  assert.deepEqual(gcloud.calls, [
    ["gcloud", override, "--quiet", "storage", "cp", path.join(root, "shots", "after.png"), "gs://demo-project-1-evidence/412/rail/after.png"],
    ["gcloud", override, "--quiet", "storage", "cp", path.join(root, "shots", "clip.webm"), "gs://demo-project-1-evidence/412/rail/clip.webm"],
  ]);
  assert.deepEqual(links, [
    { name: "after.png", url: "https://storage.cloud.google.com/demo-project-1-evidence/412/rail/after.png" },
    { name: "clip.webm", url: "https://storage.cloud.google.com/demo-project-1-evidence/412/rail/clip.webm" },
  ]);
  const text = readFileSync(readme, "utf8");
  assert.ok(text.startsWith("# The look\n"), text);
  assert.ok(text.includes("`412/rail/after.png`") && text.includes("`412/rail/clip.webm`"), text);
  assert.ok(!text.includes("demo-project-1"), text);

  const fresh = path.join(root, "stills", "README.md");
  mkdirSync(path.dirname(fresh));
  await uploadEvidence({ pr: "#413", files: [path.join(root, "shots", "after.png")], readme: fresh, bucket });
  assert.equal(gcloud.calls.at(-1).at(-1), "gs://demo-project-1-evidence/413/after.png");
  assert.equal(readFileSync(fresh, "utf8"), "# stills\n\nIn the evidence bucket for #413, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `413/after.png`.\n");
});

test("10.5 · a landing with no pull request uploads its evidence under its increment, and the README names it by that path", async (t) => {
  const root = folder(t);
  const gcloud = standIn();
  const bucket = evidenceBucket({ key: key(root), gcloud: "gcloud", run: gcloud.run });
  writeFileSync(path.join(root, "after.png"), "after");
  const readme = path.join(root, "README.md");

  const { links } = await uploadEvidence({ increment: "increment_ef9a5b099b1d", files: [path.join(root, "after.png")], under: "drive", readme, bucket });

  assert.equal(gcloud.calls.at(-1).at(-1), "gs://demo-project-1-evidence/increment_ef9a5b099b1d/drive/after.png");
  assert.deepEqual(links, [{ name: "after.png", url: "https://storage.cloud.google.com/demo-project-1-evidence/increment_ef9a5b099b1d/drive/after.png" }]);
  assert.match(readFileSync(readme, "utf8"), /for increment_ef9a5b099b1d, linked from its verdicts' notes .*`increment_ef9a5b099b1d\/drive\/after\.png`/);
});

test("10.5 · the README lines an upload writes hold nothing storytree's check:leaks counts, under a project id shaped like storytree's", async (t) => {
  const root = folder(t);
  const project = ["storytree", "123456"].join("-");
  const bucket = evidenceBucket({ key: key(root, project), gcloud: "gcloud", run: standIn().run });
  writeFileSync(path.join(root, "after.png"), "after");
  const readme = path.join(root, "README.md");
  writeFileSync(readme, "# The look\n");

  const { links } = await uploadEvidence({ pr: "421", files: [path.join(root, "after.png")], under: "before", readme, bucket });

  assert.equal(links[0].url, `https://storage.cloud.google.com/${project}-evidence/421/before/after.png`);
  assert.deepEqual(leakCounts(readFileSync(readme, "utf8"), []), {});
});

test("10.5 · the upload's command line uploads through the box's gcloud and prints the pull request body's lines, and a gcloud that fails is refused with its last error line", { skip: process.platform === "win32" && "platform:posix: a stand-in gcloud is a shell script" }, (t) => {
  const home = folder(t);
  mkdirSync(path.join(home, ".storytree", "evidence"), { recursive: true });
  writeFileSync(path.join(home, ".storytree", "evidence", "uploader.json"), JSON.stringify({ project_id: "demo-project-1" }));
  mkdirSync(path.join(home, "google-cloud-sdk", "bin"), { recursive: true });
  const log = path.join(home, "gcloud.log");
  const gcloud = path.join(home, "google-cloud-sdk", "bin", "gcloud");
  writeFileSync(gcloud, `#!/bin/sh\necho "$@" >> '${log}'\ncase "$*" in *refused*) echo "WARNING: retrying" >&2; echo "ERROR: 403 denied" >&2; exit 3;; esac\n`);
  chmodSync(gcloud, 0o755);
  writeFileSync(path.join(home, "after.png"), "after");
  writeFileSync(path.join(home, "refused.png"), "refused");
  const script = fileURLToPath(new URL("./evidence-bucket.mjs", import.meta.url));
  const upload = (...words) => spawnSync(process.execPath, [script, ...words], { cwd: home, encoding: "utf8", env: { ...process.env, HOME: home } });

  const done = upload("--", "--pr", "9", "after.png");
  assert.equal(done.status, 0, done.stderr);
  assert.match(readFileSync(log, "utf8"), new RegExp(`--credential-file-override=\\S*uploader\\.json --quiet storage cp \\S*after\\.png gs://demo-project-1-evidence/9/after\\.png`));
  assert.match(done.stdout, /^- \[after\.png\]\(https:\/\/storage\.cloud\.google\.com\/demo-project-1-evidence\/9\/after\.png\)$/m);

  const keyed = upload("--increment", "increment_ef9a5b099b1d", "after.png");
  assert.equal(keyed.status, 0, keyed.stderr);
  assert.match(keyed.stdout, /for increment_ef9a5b099b1d\. For its verdicts' notes/);
  assert.match(keyed.stdout, /^- \[after\.png\]\(https:\/\/storage\.cloud\.google\.com\/demo-project-1-evidence\/increment_ef9a5b099b1d\/after\.png\)$/m);

  const refused = upload("--pr", "9", "refused.png");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /gcloud storage cp failed \(3\): ERROR: 403 denied/);
});

test("10.6 · an upload is refused before anything is sent when the key is missing, it names neither or both of a pull request and an increment, the pull request is no number, the increment no increment's id, or two files share a name", async (t) => {
  const root = folder(t);
  writeFileSync(path.join(root, "a.png"), "a");
  mkdirSync(path.join(root, "other"));
  writeFileSync(path.join(root, "other", "a.png"), "a");
  const gcloud = standIn();
  const missing = evidenceBucket({ key: path.join(root, "absent.json"), run: gcloud.run });
  await assert.rejects(uploadEvidence({ pr: "7", files: [path.join(root, "a.png")], bucket: missing }), /absent\.json/);
  const bucket = evidenceBucket({ key: key(root), run: gcloud.run });
  await assert.rejects(uploadEvidence({ pr: "seven", files: [path.join(root, "a.png")], bucket }), /pull request's number/);
  await assert.rejects(uploadEvidence({ pr: "7", files: [path.join(root, "a.png"), path.join(root, "other", "a.png")], bucket }), /a\.png/);
  await assert.rejects(uploadEvidence({ pr: "7", files: [path.join(root, "gone.png")], bucket }), /gone\.png/);
  await assert.rejects(uploadEvidence({ pr: "7", files: [], bucket }), /Give the evidence files/);
  await assert.rejects(uploadEvidence({ files: [path.join(root, "a.png")], bucket }), /--pr <n> or --increment <id>/);
  await assert.rejects(uploadEvidence({ pr: "7", increment: "increment_ef9a5b099b1d", files: [path.join(root, "a.png")], bucket }), /not both/);
  await assert.rejects(uploadEvidence({ increment: "ef9a5b099b1d", files: [path.join(root, "a.png")], bucket }), /increment's id/);
  const nameless = evidenceBucket({ key: key(root, "Not A Project"), run: gcloud.run });
  await assert.rejects(uploadEvidence({ pr: "7", files: [path.join(root, "a.png")], bucket: nameless }), /names no cloud project/);
  assert.deepEqual(gcloud.calls, []);
});

const increment = (id, fields = {}) => ({ id, fields: { title: id, ...fields } });

test("10.7 · the arc-close sweep deletes a pull request's folder from the bucket once every arc it was made for has closed, and keeps one an open arc or an active increment still needs", async (t) => {
  const root = folder(t);
  const arcs = [
    { arc: { id: "arc_closed" }, state: "closed", increments: [
      increment("increment_aaaaaaaaaaaa", { status: "closed", outcome: { disposition: "landed", pr: "21" } }),
      increment("increment_cccccccccccc", { status: "closed", outcome: { disposition: "landed", pr: "#23" } }),
    ] },
    { arc: { id: "arc_live" }, state: "active", increments: [
      increment("increment_bbbbbbbbbbbb", { status: "closed", outcome: { disposition: "landed", pr: "22" } }),
      increment("increment_dddddddddddd", { status: "proposal", body: "Compare against demo-project-1-evidence/23/after.png." }),
    ] },
  ];
  const branches = new Map([["24", "claude/increment-aaaaaaaaaaaa-2"], ["25", "feature/x"]]);
  const prefixes = ["gs://demo-project-1-evidence/0/", "gs://demo-project-1-evidence/24/", "gs://demo-project-1-evidence/21/", "gs://demo-project-1-evidence/22/", "gs://demo-project-1-evidence/23/", "gs://demo-project-1-evidence/25/"];
  const gcloud = standIn(prefixes);
  const bucket = evidenceBucket({ key: key(root), gcloud: "gcloud", run: gcloud.run });
  const branchOf = (pr) => branches.get(pr);
  const incrementOfBranch = (branch) => /^claude\/increment-([0-9a-f]{12})-/.exec(branch) ? `increment_${/increment-([0-9a-f]{12})/.exec(branch)[1]}` : undefined;

  const pullRequestOf = (pr) => ({ state: "MERGED" });
  const plan = await bucketSweepPlan(bucket, arcs, { branchOf, incrementOfBranch, pullRequestOf });
  assert.deepEqual(plan.go.map((one) => one.pr), ["21", "24"], "in pull-request order, whatever order the bucket lists them in");
  assert.deepEqual(plan.go[0].arcs, ["arc_closed"]);
  const kept = Object.fromEntries(plan.keep.map((one) => [one.pr, one.why]));
  assert.match(kept["22"], /arc_live is active/);
  assert.match(kept["23"], /increment_dddddddddddd names it/);
  assert.match(kept["25"], /no increment is known/);
  assert.match(kept["0"], /no increment is known/);

  await applyBucketSweep(bucket, plan);
  const override = `--credential-file-override=${path.join(root, "uploader.json")}`;
  assert.deepEqual(gcloud.calls.slice(1), [
    ["gcloud", override, "--quiet", "storage", "rm", "--recursive", "gs://demo-project-1-evidence/21/"],
    ["gcloud", override, "--quiet", "storage", "rm", "--recursive", "gs://demo-project-1-evidence/24/"],
  ]);
});

test("10.7 · the sweep keeps an open pull request's folder, and one whose state GitHub cannot say, even when every arc the library maps it to has closed", async (t) => {
  const root = folder(t);
  const arcs = [
    { arc: { id: "arc_closed" }, state: "closed", increments: [
      increment("increment_aaaaaaaaaaaa", { status: "closed", outcome: { disposition: "landed", pr: "447" } }),
      increment("increment_cccccccccccc", { status: "closed", outcome: { disposition: "landed", pr: "448" } }),
      increment("increment_eeeeeeeeeeee", { status: "closed", outcome: { disposition: "landed", pr: "449" } }),
      increment("increment_ffffffffffff", { status: "closed", outcome: { disposition: "landed", pr: "450" } }),
    ] },
    { arc: { id: "arc_live" }, state: "active", increments: [increment("increment_bbbbbbbbbbbb", { status: "proposal" })] },
  ];
  const gcloud = standIn(["447", "448", "449", "450"].map((pr) => `gs://demo-project-1-evidence/${pr}/`));
  const bucket = evidenceBucket({ key: key(root), gcloud: "gcloud", run: gcloud.run });
  const incrementOfBranch = (branch) => /^claude\/increment-([0-9a-f]{12})-/.exec(branch) ? `increment_${/increment-([0-9a-f]{12})/.exec(branch)[1]}` : undefined;
  const github = { "447": { state: "OPEN", branch: "feature/y" }, "448": { state: "CLOSED", branch: "feature/z" }, "450": { state: "CLOSED", branch: "claude/increment-bbbbbbbbbbbb-1" } };
  const asked = [];
  const pullRequestOf = (pr) => (asked.push(pr), github[pr]);

  const plan = await bucketSweepPlan(bucket, arcs, { branchOf: () => undefined, incrementOfBranch, pullRequestOf });
  assert.deepEqual(plan.go.map((one) => one.pr), ["448"]);
  const kept = Object.fromEntries(plan.keep.map((one) => [one.pr, one.why]));
  assert.match(kept["447"], /#447 is open/);
  assert.match(kept["449"], /#449's state could not be read/);
  assert.match(kept["450"], /arc_live is active/);

  asked.length = 0;
  const merged = await bucketSweepPlan(bucket, arcs, { branchOf: (pr) => (pr === "447" ? "feature/y" : undefined), incrementOfBranch, pullRequestOf });
  assert.ok(!asked.includes("447"));
  assert.ok(merged.go.some((one) => one.pr === "447"));
});

test("10.7 · an increment's folder in the bucket is swept by its own increment's arc, with no GitHub call", async (t) => {
  const root = folder(t);
  const arcs = [
    { arc: { id: "arc_closed" }, state: "closed", increments: [increment("increment_aaaaaaaaaaaa", { status: "closed", outcome: { disposition: "landed" } })] },
    { arc: { id: "arc_live" }, state: "active", increments: [increment("increment_bbbbbbbbbbbb", { status: "closed", outcome: { disposition: "landed" } })] },
  ];
  const gcloud = standIn(["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"].map((hex) => `gs://demo-project-1-evidence/increment_${hex}/`));
  const bucket = evidenceBucket({ key: key(root), gcloud: "gcloud", run: gcloud.run });
  const asked = [];

  const plan = await bucketSweepPlan(bucket, arcs, { pullRequestOf: (pr) => (asked.push(pr), { state: "MERGED" }) });

  assert.deepEqual(plan.go, [{ pr: "increment_aaaaaaaaaaaa", arcs: ["arc_closed"] }]);
  const kept = Object.fromEntries(plan.keep.map((one) => [one.pr, one.why]));
  assert.match(kept.increment_bbbbbbbbbbbb, /arc_live is active/);
  assert.match(kept.increment_cccccccccccc, /no increment is known/);
  assert.deepEqual(asked, []);
});
