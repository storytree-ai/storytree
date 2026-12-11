import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";
import { connect, type Library, type Storytree } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";

import * as codeMeasures from "../index.js";

export interface ReadingsDb {
  query(text: string, values?: unknown[]): Promise<{ rows: object[] }>;
}

export interface ReadingsSeam {
  measureReadingsPool(server: Pick<Storytree, "ownDatabase">): Promise<ReadingsDb>;
  measureSeries(db: ReadingsDb, of: { project: string; story: string; measure: string; version: number }): Promise<{ story: string; measure: string; version: number; value: number; unit: string; commit: string; committed: string; machine: string; runs: number; detail?: string }[]>;
}

export const seam = codeMeasures as unknown as ReadingsSeam;
export const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

export interface Repository {
  readonly folder: string;
  git(...args: string[]): string;
  commitAsOrigin(when: string): string;
  write(file: string, text: string): void;
}

export function repository(t: TestContext): Repository {
  const folder = mkdtempSync(path.join(tmpdir(), "code-measures-record-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8" }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), text);
  };
  const commitAsOrigin = (when: string) => {
    git("add", "-A");
    execFileSync("git", ["-c", "user.name=Measures test", "-c", "user.email=measures@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", `at ${when}`], {
      cwd: folder,
      env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
    });
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", "https://example.test/fixture.git");
  write("package.json", '{ "name": "fixture", "private": true }\n');
  write(".gitignore", "packages/alpha-tools/src/*.mjs\n");
  write("pnpm-workspace.yaml", 'packages:\n  - "packages/*"\n');
  write("packages/alpha-tools/src/a.ts", "export function a(x: number): number {\n  if (x > 0) return x;\n  return -x;\n}\n");
  write("packages/beta-kit/package.json", '{ "name": "@ws/beta-kit" }\n');
  write("packages/beta-kit/src/b.ts", "export const b = 1;\nexport const c = 2;\n");
  return { folder, git, commitAsOrigin, write };
}

export function measure(title: string, story: string, machine: string, base: boolean): Record<string, unknown> {
  return { title, description: `${title}, for the record test`, story, ...(base ? { base: true } : {}), reads: title.toLowerCase(), unit: "lines", better: "lower", howRead: "from the story's measures", machine, runs: 1, version: 1 };
}

export async function refusal(promise: Promise<unknown>): Promise<VerbRefusal> {
  const error = await promise.then(() => assert.fail("refused"), (thrown: unknown) => thrown);
  assert.ok(error instanceof VerbRefusal, `refused as the verb's own no: ${String(error)}`);
  return error;
}

export function declareSamplers(repo: Repository, story: string, file: string, asked: string, readers: readonly { measure: string; member: string }[], version = 1): void {
  const manifest = { name: "@ws/alpha-tools", story, exports: { ".": "./src/a.ts", "./measures": `./src/${file}` }, storytree: { measures: [{ from: "./measures", export: "READERS" }] } };
  repo.write("packages/alpha-tools/package.json", `${JSON.stringify(manifest, null, 2)}\n`);
  const listed = readers.map(({ measure: id, member }) => `  { measure: ${JSON.stringify(id)}, version: ${version}, ${member} },`);
  repo.write(`packages/alpha-tools/src/${file}`, `const asked = (globalThis[${JSON.stringify(asked)}] ??= []);\nexport const READERS = [\n${listed.join("\n")}\n];\n`);
}

export function sampler(id: string, answer: { value: number; runs: number; spread: number }): { measure: string; member: string } {
  return { measure: id, member: `async sample({ folder, commit, tree }) { asked.push({ measure: ${JSON.stringify(id)}, folder, commit, tree }); return ${JSON.stringify(answer)}; }` };
}

export async function project(t: TestContext): Promise<{ storytree: Storytree; library: Library }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  return { storytree, library: await storytree.openProject(name) };
}
