import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { buildFolder, captureOutput, outputFolder } from "./index.js";

const checkout = path.resolve(import.meta.dirname, "../../../..");

test("4.1 · a retaken capture names the evidence upload for its pictures, never a commit, as a check run names --retake", t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-retake-"));
  t.after(() => removeTemp(folder));
  const said: string[] = [];
  t.mock.method(console, "error", (line: string) => { said.push(line); });
  assert.equal(captureOutput(folder, { argv: ["node", "capture.mjs", "--retake"], tmp: folder }), folder);
  assert.match(said.join("\n"), /pnpm evidence:upload --pr <n>/, "a retake says its pictures go up with the evidence upload");
  said.length = 0;
  captureOutput(folder, { argv: ["node", "capture.mjs"], tmp: folder });
  assert.match(said.join("\n"), /--retake/, "a check run says how to retake");
  assert.match(said.join("\n"), /pnpm evidence:upload --pr <n>/, "and that a retake's pictures are uploaded");
});

test("4.1 · an evidence capture's build folder is the evidence folder's own place under the checkout's ignored .evidence-builds folder, outside every package", () => {
  const folder = path.join(checkout, "packages", "forest", "evidence", "sessions-list");
  const built = buildFolder(folder, "production");
  assert.equal(built, path.join(checkout, ".evidence-builds", "packages", "forest", "evidence", "sessions-list", "production"));
  assert.equal(buildFolder(folder), path.join(checkout, ".evidence-builds", "packages", "forest", "evidence", "sessions-list"));
  assert.equal(buildFolder(folder, "view", "after"), path.join(checkout, ".evidence-builds", "packages", "forest", "evidence", "sessions-list", "view", "after"));
  assert.ok(path.relative(path.join(checkout, "packages"), built).startsWith(".."), "the build folder is outside every package");
  execFileSync("git", ["check-ignore", "-q", built], { cwd: checkout });
  assert.notEqual(buildFolder(path.join(checkout, "packages", "forest", "evidence", "a")), buildFolder(path.join(checkout, "packages", "forest-world", "evidence", "a")), "two evidence folders get two build folders");
});

test("4.2 · a capture run to check it starts its scratch folder empty, and keeps what it takes for the rest of the run", t => {
  const tmp = mkdtempSync(path.join(tmpdir(), "storytree-scratch-"));
  t.after(() => removeTemp(tmp));
  t.mock.method(console, "error", () => {});
  const run = { argv: ["node", "capture.mjs"], tmp };
  const folder = path.join(checkout, "packages", "forest", "evidence", "panel-picked-on-island");
  const scratch = outputFolder(folder, run);
  mkdirSync(path.join(scratch, "older"), { recursive: true });
  writeFileSync(path.join(scratch, "a-shot-no-longer-taken.png"), "stale");
  writeFileSync(path.join(scratch, "older", "measurements.json"), "stale");
  assert.equal(captureOutput(folder, run), scratch);
  assert.deepEqual(readdirSync(scratch), [], "an older run's pictures are gone before this run takes any");
  writeFileSync(path.join(scratch, "this-run.png"), "taken");
  captureOutput(folder, run);
  assert.deepEqual(readdirSync(scratch), ["this-run.png"], "a later call in the same run keeps what the run took");
});

test("4.2 · a capture run named by a prefix or label clears only its own scratch files, so side-by-side runs keep each other's", t => {
  const tmp = mkdtempSync(path.join(tmpdir(), "storytree-scratch-"));
  t.after(() => removeTemp(tmp));
  t.mock.method(console, "error", () => {});
  const run = { argv: ["node", "capture.mjs"], tmp, name: "before" };
  const folder = path.join(checkout, "packages", "forest", "evidence", "tunnel-depth");
  const scratch = outputFolder(folder, run);
  mkdirSync(scratch, { recursive: true });
  for (const file of ["before-tunnel-1.png", "before-measurements.json", "measurements-before.json", "after-tunnel-1.png", "after-measurements.json", "measurements-after.json"]) writeFileSync(path.join(scratch, file), "earlier");
  captureOutput(folder, run);
  assert.deepEqual(readdirSync(scratch).sort(), ["after-measurements.json", "after-tunnel-1.png", "measurements-after.json"], "the other run's pictures stay, this run's older ones go");
});

test("4.2 · a retake never empties the evidence folder it writes into", t => {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-retake-"));
  t.after(() => removeTemp(folder));
  t.mock.method(console, "error", () => {});
  writeFileSync(path.join(folder, "README.md"), "kept");
  captureOutput(folder, { argv: ["node", "capture.mjs", "--retake"], tmp: folder });
  assert.deepEqual(readdirSync(folder), ["README.md"]);
});

test("4.3 · a capture run to check it writes to a scratch folder, and re-takes into its own folder only when named", () => {
  const folder = path.join(checkout, "packages", "forest", "evidence", "sessions-list");
  const scratch = outputFolder(folder, { argv: ["node", "capture.mjs"], tmp: "/scratch" });
  assert.notEqual(scratch, folder);
  assert.ok(scratch.startsWith(path.join("/scratch", "")), scratch);
  assert.notEqual(outputFolder(path.join(checkout, "packages", "forest", "evidence", "wisps"), { argv: [], tmp: "/scratch" }), scratch, "two evidence folders get two scratch folders");
  assert.equal(outputFolder(folder, { argv: ["node", "capture.mjs", "--retake"], tmp: "/scratch" }), folder);
});
