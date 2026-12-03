// Capability 8 · Storytree's own test and gate entries.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["git-end-of-options"];
const RULE = "storytree/git-end-of-options";
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const shaped = (messageId, data = {}) => new RegExp(`^${rule.meta.messages[messageId].split(/\{\{\s*(\w+)\s*\}\}/).map((part, at) => at % 2 === 0 ? escaped(part) : data[part] === undefined ? "[\\s\\S]+?" : escaped(String(data[part]))).join("")}$`);
const lint = ({ valid, invalid }, extension = "mjs") => {
  const cases = [...valid.map((entry) => ({ errors: [], ...(typeof entry === "string" ? { code: entry } : entry) })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code, filename = `packages/x/src/case.${extension}` }) => ({ file: filename, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, errors } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), errors.map(({ line }) => line), `case ${index}: ${code}`);
    hits.forEach((hit, at) => {
      const { messageId, data, message } = errors[at];
      assert.match(hit.message, message ?? shaped(messageId, data), `case ${index}: ${code}`);
    });
  });
};
const code = (line) => line.replaceAll("#", "$").replaceAll("'", "`");
const IMPORT = `import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";\n`;
const refused = (line, count = 1) => ({ code: IMPORT + code(line), errors: Array.from({ length: count }, () => ({ messageId: "unended", line: 2 })) });

test("8.17 · storytree/git-end-of-options refuses a git call passing an input-built argument after clone, fetch, pull, ls-remote or push with no -- before it (execFileSync, spawn, execFile, spawnSync with \"git\", a git(...) wrapper's ternary branches each, runGit(root, ...), a member callee ops.git([...]) or this.runGit(root, ...)), its message naming js/second-order-command-line-injection and to put \"--\" before the argument; -- or --end-of-options first, literals, a refspec or file:// template, an option's value, a spread or ternary of literal lists, a list with no remote subcommand, another tool's pull, a member callee whose name holds no git (ops.list) and a string pass", () => {
  assert.match(rule?.meta?.messages?.unended ?? "", /js\/second-order-command-line-injection/);
  assert.match(rule.meta.messages.unended, /put ["'`]?--["'`]? before/, "names the fix: put -- before the argument");

  lint({
    valid: [
      String.raw`export const cloned = (url: string, dir: string) => execFileSync("git", ["clone", "--depth", "1", "--", url, dir]);`,
      String.raw`export const fetched = (remote: string) => spawn("git", ["fetch", "--end-of-options", remote]);`,
      String.raw`export const synced = (git: (args: string[]) => string, cond: boolean, folder: string, factory: string) => git(cond ? ["-C", folder, "pull", "--ff-only", "--", factory, "main"] : ["clone", "--depth", "1", "--", factory, folder]);`,
      String.raw`export const heads = (runGit: (...args: string[]) => string, root: string, origin: string) => runGit(root, "ls-remote", "--", origin);`,
      String.raw`export const pushed = (args: string[]) => execFile("git", ["push", "--", ...args]);`,
      String.raw`export const literal = () => execFileSync("git", ["fetch", "--quiet", "origin", "main"]);`,
      String.raw`export const refspec = (main: string) => execFileSync("git", ["fetch", "origin", '+refs/heads/#{main}:refs/remotes/origin/#{main}']);`,
      String.raw`export const local = (x: string) => execFileSync("git", ["clone", 'file://#{x}']);`,
      String.raw`export const shallow = (n: string, url: string) => execFileSync("git", ["clone", "--depth", n, "--", url]);`,
      String.raw`export const branched = (branch: string, url: string) => execFileSync("git", ["clone", "--branch", branch, "--", url]);`,
      String.raw`export const quiet = (q: boolean) => execFileSync("git", ["fetch", ...(q ? ["--quiet"] : []), "origin"]);`,
      String.raw`export const either = (git: (args: string[]) => string, cond: boolean) => git(cond ? ["fetch", "origin"] : ["pull", "origin", "main"]);`,
      String.raw`export const parsed = (git: (args: string[]) => string, ref: string) => git(["rev-parse", ref]);`,
      String.raw`export const adr = (storytree: (args: string[]) => string, id: string) => storytree(["adr", "pull", id]);`,
      String.raw`export const fixture = 'execFileSync("git", ["clone", url, dir])';`,
      String.raw`export const listed = (ops: { list: (args: string[]) => string }, url: string) => ops.list(["clone", url]);`,
    ].map((line) => IMPORT + code(line)),
    invalid: [
      refused(String.raw`export const cloned = (url: string, dir: string) => execFileSync("git", ["clone", "--depth", "1", url, dir]);`),
      refused(String.raw`export const fetched = (remote: string) => spawn("git", ["fetch", remote]);`),
      refused(String.raw`export const synced = (git: (args: string[]) => string, cond: boolean, folder: string, factory: string) => git(cond ? ["-C", folder, "pull", "--ff-only", factory, "main"] : ["clone", "--depth", "1", factory, folder]);`, 2),
      refused(String.raw`export const heads = (runGit: (...args: string[]) => string, root: string, origin: string) => runGit(root, "ls-remote", origin);`),
      refused(String.raw`export const pushed = (args: string[]) => execFile("git", ["push", ...args]);`),
      refused(String.raw`export const pulled = (remote: string) => spawnSync("git", ["pull", '#{remote}', "main"]);`),
      refused(String.raw`export const viaOps = (ops: { git: (args: string[]) => string }, url: string) => ops.git(["clone", url]);`),
      refused(String.raw`export class Repo { runGit(...args: string[]) { return args; } sync(root: string, remote: string) { return this.runGit(root, "fetch", remote); } }`),
    ],
  }, "ts");

  lint({
    valid: [IMPORT + `export const cloned = (url, dir) => execFileSync("git", ["clone", "--", url, dir]);`],
    invalid: [refused(`export const cloned = (url, dir) => execFileSync("git", ["clone", url, dir]);`)],
  });
});
