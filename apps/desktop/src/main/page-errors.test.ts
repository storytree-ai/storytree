import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { appLog } from "./app-log.js";
import { parseArgs } from "./args.js";
import * as pageErrors from "./page-errors.js";
import { logPageErrors, type PageContents } from "./page-errors.js";

function entries(file: string): string[] {
  return readFileSync(file, "utf8").split(/^\d{4}-\d\d-\d\dT\S+Z /m).slice(1).map(entry => entry.replace(/\n$/, ""));
}

test("9.1 the page's console errors and its renderer going away reach app.log with where they came from; its ordinary logging does not", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "page-errors-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "app.log");
  const heard = new Map<string, (...args: never[]) => void>();
  const contents = { on: (event: string, listener: (...args: never[]) => void) => { heard.set(event, listener); } } as unknown as PageContents;
  const log = appLog(file);
  logPageErrors(contents, line => log.write(line));
  const message = heard.get("console-message") as (details: { level: string; message: string; sourceId: string; lineNumber: number }) => void;
  message({ level: "info", message: "drawn", sourceId: "file:///app/renderer.js", lineNumber: 3 });
  message({ level: "warning", message: "slow", sourceId: "file:///app/renderer.js", lineNumber: 4 });
  message({ level: "error", message: "storytree sessions list: reading the arcs failed: Error: connection reset", sourceId: "file:///app/renderer.js", lineNumber: 812 });
  (heard.get("render-process-gone") as (event: unknown, details: { reason: string; exitCode: number }) => void)({}, { reason: "oom", exitCode: 9 });
  assert.deepEqual(entries(file), [
    "page error (file:///app/renderer.js:812): storytree sessions list: reading the arcs failed: Error: connection reset",
    "page's renderer gone: oom (exit code 9)",
  ]);
});

test("9.9 · a smoke run, a start check or page check, and a start on a home named by STORYTREE_HOME do not record window errors; any other start does", () => {
  const records = (argv: string[], home: string | undefined) => {
    const { smoke, startCheck, pageCheck } = parseArgs(argv);
    return pageErrors.recordsPageErrors({ smoke, startCheck, pageCheck, home });
  };
  const starts: [string[], string | undefined, boolean][] = [
    [[], undefined, true],
    [[], "", true],
    [["--background"], undefined, true],
    [["--project", "storytree"], undefined, true],
    [["--smoke"], undefined, false],
    [["--start-check"], undefined, false],
    [["--page-check"], undefined, false],
    [["--page-check", "--start-check"], undefined, false],
    [[], "/tmp/storytree-capture-home", false],
    [["--background"], "C:\\Users\\starting user\\home", false],
    [["--smoke"], "/tmp/storytree-smoke-home", false],
  ];
  assert.deepEqual(
    starts.map(([argv, home]) => [argv, home, records(argv, home)]),
    starts,
  );
});
