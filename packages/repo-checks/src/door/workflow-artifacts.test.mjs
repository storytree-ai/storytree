import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const WORKFLOWS = new URL("../../../../.github/workflows/", import.meta.url);

function textOf(file) {
  return readFileSync(new URL(file, WORKFLOWS), "utf8");
}

function blockAt(lines, at) {
  const indent = lines[at].match(/^\s*/)[0].length;
  let end = at + 1;
  while (end < lines.length && (lines[end].trim() === "" || lines[end].match(/^\s*/)[0].length > indent)) end += 1;
  return lines.slice(at, end).join("\n");
}

function stepsOf(file) {
  const lines = textOf(file).split("\n");
  const steps = [];
  for (let at = 0; at < lines.length; at += 1) {
    if (/^\s*- (?:if|name|run|uses):/.test(lines[at])) steps.push(blockAt(lines, at));
  }
  return steps;
}

function field(step, key) {
  return step.match(new RegExp(`^\\s*(?:- )?${key}: (.+)$`, "m"))?.[1];
}

const uploads = readdirSync(WORKFLOWS).sort().flatMap((file) => stepsOf(file)
  .filter((step) => /^[ \t]*(?:- )?uses: actions\/upload-artifact@/m.test(step))
  .map((step) => ({ file, name: step.match(/^[ \t]+name: (.+)$/m)?.[1], retention: Number(field(step, "retention-days")), condition: field(step, "if") })));

test("13.7 · diagnostic, acceptance and update evidence uploads retain one day, and every main timing-history upload two", () => {
  const oneDay = [
    ["ci.yml", "windows-test-evidence-${{ github.run_attempt }}-shard-${{ matrix.shard }}"],
    ["ci.yml", "test-postgres-log-${{ runner.os }}-${{ github.run_attempt }}${{ matrix.shard && format('-shard-{0}', matrix.shard) || '' }}"],
    ["macos-nightly.yml", "macos-test-evidence-${{ github.run_attempt }}"],
    ["mac-acceptance.yml", "mac-acceptance"],
    ["linux-acceptance.yml", "linux-acceptance"],
    ["windows-update-over-tools.yml", "windows-update-over-tools-${{ matrix.runner }}-${{ matrix.session }}"],
    ["release-package.yml", "windows-update-over-tools-${{ matrix.runner }}-${{ matrix.session }}"],
  ];
  assert.deepEqual(oneDay.map(([file, name]) => uploads.filter((upload) => upload.file === file && upload.name === name).map(({ retention }) => retention)), oneDay.map(() => [1]));

  const timingName = "test-timings-history-${{ runner.os }}${{ matrix.shard && format('-shard-{0}', matrix.shard) || '' }}";
  assert.deepEqual(uploads.filter(({ name }) => name?.startsWith("test-timings-history-")).map(({ file, name, retention }) => ({ file, name, retention })), [
    { file: "ci.yml", name: timingName, retention: 2 },
    { file: "ci.yml", name: timingName, retention: 2 },
    { file: "macos-nightly.yml", name: "test-timings-history-${{ runner.os }}", retention: 2 },
  ]);

});
