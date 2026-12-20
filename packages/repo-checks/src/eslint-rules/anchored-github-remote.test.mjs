import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["anchored-github-remote"];
const RULE = "storytree/anchored-github-remote";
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
const SOURCE = "packages/ci-health/src/read-ci/remote.mjs";
const refused = (text, line = 1, filename = SOURCE) => ({ code: text, filename, errors: [{ messageId: "unanchored", line }] });
const passes = (text, filename = SOURCE) => ({ code: text, filename });

const PRE_1856 = String.raw`export const repositoryOf = (repo) => /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(repo);`;
const GITHUB_REMOTE = String.raw`const GITHUB_REMOTE = /^(?:git@github\.com(?:-[\w.-]+)?:|ssh:\/\/git@github\.com(?:-[\w.-]+)?\/|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;`;

test("8.57 · storytree/anchored-github-remote refuses, in a non-test source file under packages/ or apps/, a regex literal or a new RegExp of a string literal whose pattern holds github\\.com outside a lookaround and does not start with ^, naming escape_0d4a104be820, to anchor the host at the start and to test against the shared remotes table; an anchored pattern, github\\.com only inside a lookaround, a pattern without github\\.com and a test file pass", () => {
  const message = rule?.meta?.messages?.unanchored ?? "";
  assert.match(message, /escape_0d4a104be820/);
  assert.match(message, /\^/, "names the ^ anchor");
  assert.match(message, /\bstart\b/, "says to anchor the host at the start");
  assert.match(message, /\bhost\b/, "names the host");
  assert.match(message, /@storytree\/project-and-caller\/testing\/github-remotes/, "names the shared remotes table");

  lint({
    valid: [
      passes(GITHUB_REMOTE),
      passes(String.raw`export const isOwn = (remote) => /^(?:https:\/\/github\.com\/|git@github\.com(?:-[\w.-]+)?:)storytree-ai\/storytree(?:\.git)?$/.test(remote);`),
      passes(String.raw`export const anchored = (remote) => new RegExp("^git@github\\.com(?:-[\\w.-]+)?:([\\w.-]+)\\/([\\w.-]+?)(?:\\.git)?$").exec(remote);`),
      passes(String.raw`export const REDACTION = /(?<![A-Za-z0-9._%+-])(?!git@github\.com)[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;`),
      passes(String.raw`export const notEmail = new RegExp("(?<!x@)[a-z]+(?!git@github\\.com)");`),
      passes(String.raw`export const said = (line) => /gitlab\.com/.test(line);`),
      passes(String.raw`export const said = (line) => /^foo$/.test(line);`),
      passes(String.raw`export const url = "https://github.com/storytree-ai/storytree";`),
      passes(String.raw`export const dynamic = (pattern) => new RegExp(pattern).test("x");`),
      passes(String.raw`export const lookahead = (line) => /(?!github\.com)\w+/.test(line);`),
      passes(String.raw`export const parenClass = (line) => /(?![)]github\.com)x/.test(line);`),
      passes(String.raw`export const longClass = (line) => /(?=[ab)]github\.com)x/.test(line);`),
      passes(String.raw`export const escapedBracket = (line) => /(?=[\]]github\.com)x/.test(line);`),
      passes(PRE_1856, "packages/ci-health/src/read-ci/remote.test.mjs"),
      passes(PRE_1856, "scripts/x.mjs"),
      passes(PRE_1856, "docs/packages/x.mjs"),
    ],
    invalid: [
      refused(PRE_1856),
      refused(String.raw`export const mentions = (repo) => /github\.com/.test(repo);`),
      refused(String.raw`export const remote = () => new RegExp("github\\.com(?:-[\\w.-]+)?[:/]+([\\w.-]+)\\/([\\w.-]+?)(?:\\.git)?\\/?$");`),
      refused(String.raw`export const ssh = (remote) => /git@github\.com:([^/]+)\/(.+)$/.exec(remote);`),
      refused(["export const pick = (remote) => {", String.raw`  const match = /github\.com[:/]([^/]+)\/([^/]+)$/.exec(remote);`, "  return match;", "};"].join("\n"), 2),
      refused(PRE_1856, 1, "apps/desktop/src/remote.mjs"),
      refused(String.raw`export const classOpens = (line) => /[(?!]github\.com/.test(line);`),
      refused(String.raw`export const classParens = (line) => /[)(]github\.com/.test(line);`),
      refused(String.raw`export const openParenClass = (line) => /(?=[(])github\.com/.test(line);`),
      refused(String.raw`export const longOpenClass = (line) => /(?=[ab(])github\.com/.test(line);`),
      refused(String.raw`export const escapedBracketClass = (line) => /(?=[\]])github\.com/.test(line);`),
    ],
  });

  lint({
    valid: [passes(String.raw`export const repositoryOf = (remote: string) => /^git@github\.com(?:-[\w.-]+)?:([\w.-]+)\/([\w.-]+)$/.exec(remote);`, "packages/ci-health/src/read-ci/remote.ts")],
    invalid: [refused(String.raw`export const repositoryOf = (remote: string) => /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(remote);`, 1, "packages/ci-health/src/read-ci/remote.ts")],
  }, "ts");
});

const aliasBlind = (text, line = 1, filename = SOURCE) => ({ code: text, filename, errors: [{ messageId: "aliasBlind", line }] });
const lookalike = (text, line = 1, filename = SOURCE) => ({ code: text, filename, errors: [{ messageId: "lookalike", line }] });

test("8.58 · storytree/anchored-github-remote refuses an anchored GitHub-remote pattern that is alias-blind or reads a lookalike host", () => {
  for (const messageId of ["aliasBlind", "lookalike"]) {
    const message = rule?.meta?.messages?.[messageId] ?? "";
    assert.match(message, /escape_0d4a104be820/, `${messageId} names the escape`);
    assert.match(message, /@storytree\/project-and-caller\/testing\/github-remotes/, `${messageId} names the shared remotes table`);
  }

  lint({
    valid: [
      passes(String.raw`export const SSH_PUSH = /^git@github\.com(-[\w.-]+)?:storytree-ai\/storytree(\.git)?$/;`),
      passes(GITHUB_REMOTE),
      passes(String.raw`export const httpsOnly = (remote) => /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote);`),
      passes(String.raw`export const PULL = /^(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/|([\w.-]+\/[\w.-]+)#|#)?([1-9]\d*)\/?$/;`),
      passes(String.raw`export const blind = (remote) => /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(remote);`, "packages/ci-health/src/read-ci/remote.test.mjs"),
    ],
    invalid: [
      aliasBlind(String.raw`const GITHUB_ORIGIN = /^(?:(?:https?|ssh):\/\/(?:[^\s@/]+@)?|[^\s@/:]+@)github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/;`, 1, "packages/code-measures/src/read.ts"),
      aliasBlind(String.raw`export const ssh = (remote) => /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(remote);`),
      aliasBlind(String.raw`export const ssh = (remote) => /^ssh:\/\/git@github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(remote);`),
      aliasBlind(String.raw`export const isOwn = (remote) => /^(?:https:\/\/github\.com\/|git@github\.com:)storytree-ai\/storytree(?:\.git)?$/.test(remote);`),
      aliasBlind(String.raw`export const anchored = (remote) => new RegExp("^git@github\\.com:([\\w.-]+)\\/([\\w.-]+?)(?:\\.git)?$").exec(remote);`),
      lookalike(String.raw`export const isOwn = (remote) => /^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[^:/]*[:/])storytree-ai\/storytree/.test(remote);`),
      lookalike(String.raw`export const https = (remote) => /^https:\/\/github\.com[^/]*\/([\w.-]+)\/([\w.-]+)$/.exec(remote);`),
      refused(PRE_1856),
    ],
  });

  lint({
    valid: [passes(String.raw`export const repositoryOf = (remote: string) => /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)$/.exec(remote);`, "packages/ci-health/src/read-ci/remote.ts")],
    invalid: [aliasBlind(String.raw`export const repositoryOf = (remote: string) => /^git@github\.com:([\w.-]+)\/([\w.-]+)$/.exec(remote);`, 1, "packages/ci-health/src/read-ci/remote.ts")],
  }, "ts");
});
