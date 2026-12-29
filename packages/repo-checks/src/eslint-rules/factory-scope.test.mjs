import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const lines = (...each) => each.join("\n");

const BREACHES = {
  "anchored-github-remote": {
    extension: "mjs",
    line: 1,
    text: String.raw`export const repositoryOf = (repo) => /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(repo);`,
  },
  "remote-cache-domain": {
    extension: "ts",
    line: 3,
    text: lines(
      `import type { DatabaseSync } from "node:sqlite";`,
      `import pg from "pg";`,
      `export const open = (db: DatabaseSync, pool: pg.Pool) => db.exec("CREATE TABLE IF NOT EXISTS embedding_v1 (model TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (model, key))");`,
    ),
  },
  "poll-says-outage-once": {
    extension: "ts",
    line: 5,
    text: lines(
      "export function keepCheckingReleases(updater: { check(): Promise<string> }, log: { error(error: unknown): void }) {",
      "  const check = async (): Promise<void> => {",
      "    try {",
      "      await updater.check();",
      "    } catch (error) { log.error(error); }",
      "  };",
      "  setInterval(() => void check(), 180_000);",
      "}",
    ),
  },
  "no-sentence-readback": {
    extension: "mjs",
    line: 2,
    text: lines(
      "export const said = (carried) => (carried === 1 ? \"\" : ` It carries ${carried} still-red verdicts.`);",
      String.raw`export const count = (text) => /It carries (\d+) still-red verdicts/.exec(folded.fields.what);`,
    ),
  },
  "posix-commands": {
    extension: "mjs",
    line: 2,
    text: lines(`import { execFileSync } from "node:child_process";`, `export const scan = () => execFileSync("ps", ["-A"]);`),
  },
  "anchored-process-match": {
    extension: "mjs",
    line: 1,
    text: String.raw`export const loopRunning = (rows) => rows.some((row) => /launch-pool\.sh run\b/.test(row.args));`,
  },
  "one-form-command-line": {
    extension: "mjs",
    line: 1,
    text: "export const alive = (tree, file) => tree.some((row) => row.commandLine?.includes(file) === true);",
  },
  "no-en-dash-only-range": {
    extension: "mjs",
    line: 1,
    text: String.raw`export const range = /(\d+\.\d+)–(\d+\.\d+)/;`,
  },
  "no-lost-list-entry": {
    extension: "mjs",
    line: 1,
    text: String.raw`export const list = /^\d+\.\d+(?:, \d+\.\d+)*/;`,
  },
};

for (const [name, { extension, line, text }] of Object.entries(BREACHES)) {
  test(`8.64 · storytree/${name} reports its breach in a file under factory/plugins/ as under packages/, and none in that plugin's test file or under docs/`, () => {
    const files = [`packages/x/src/case.${extension}`, `factory/plugins/voice/src/case.${extension}`, `factory/plugins/voice/src/case.test.${extension}`, `docs/factory/plugins/voice/src/case.${extension}`];
    const hits = oxlint.ruleHits(files.map((file) => ({ file, text })))
      .map((each) => each.filter(({ rule }) => rule === `storytree/${name}`).map((hit) => hit.line));
    assert.deepEqual(Object.fromEntries(files.map((file, at) => [file, hits[at]])), { [files[0]]: [line], [files[1]]: [line], [files[2]]: [], [files[3]]: [] });
  });
}
