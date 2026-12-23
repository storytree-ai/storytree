import { inWorkspace } from "@storytree/base-dev-loop/test-scope";

import { regexOf, repoFile } from "./nodes.mjs";

const TEST_FILE = /\.test\.[^/]+$/;
const HOST = /github\\\.com/;
const LOOKAROUND = /^\(\?<?[=!]/;

function outsideLookarounds(source) {
  let out = "";
  let depth = 0;
  let inClass = false;
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") {
      if (depth === 0) out += source.slice(at, at + 2);
      at++;
      continue;
    }
    if (inClass) {
      inClass = char !== "]";
    } else if (char === "[") {
      inClass = true;
    } else if (depth > 0 && char === "(") {
      depth++;
      continue;
    } else if (char === "(" && LOOKAROUND.test(source.slice(at))) {
      depth = 1;
      continue;
    } else if (char === ")" && depth > 0) {
      depth--;
      continue;
    }
    if (depth === 0) out += char;
  }
  return out;
}

const PATHS = ["acme/shop", "acme/shop.git", "storytree-ai/storytree", "storytree-ai/storytree.git"];
const SSH_FORMS = [(host, path) => `git@${host}:${path}`, (host, path) => `ssh://git@${host}/${path}`];
const ALL_FORMS = [...SSH_FORMS, (host, path) => `https://${host}/${path}`];

function readsGithub(regex) {
  return regex !== undefined && HOST.test(outsideLookarounds(regex.source));
}

function unanchored(node) {
  const regex = regexOf(node);
  return readsGithub(regex) && !regex.source.startsWith("^");
}

function compiled({ source, flags }) {
  try {
    return new RegExp(source, flags.replace(/[gy]/g, ""));
  } catch {
    return undefined;
  }
}

function anchoredFault(node) {
  const regex = regexOf(node);
  if (!readsGithub(regex) || !regex.source.startsWith("^")) return undefined;
  const pattern = compiled(regex);
  if (pattern === undefined) return undefined;
  const reads = (host, form, path) => pattern.test(form(host, path));
  const alsoReads = (forms, host, answer) => PATHS.some((path) => forms.some((form) => reads("github.com", form, path) && reads(host, form, path) === answer));
  if (alsoReads(SSH_FORMS, "github.com-storytree", false)) return "aliasBlind";
  if (alsoReads(ALL_FORMS, "github.com.evil.example", true)) return "lookalike";
  return undefined;
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      aliasBlind: "tests for a GitHub remote with an anchored pattern that reads git@github.com:<owner>/<repo> but not the same remote through an SSH host alias " +
        "(git@github.com-<alias>:<owner>/<repo>), so a checkout cloned through an alias is refused (escape_0d4a104be820): let the host take an optional -<alias> suffix, " +
        "and test the pattern against the shared remotes table (@storytree/project-and-caller/testing/github-remotes)",
      lookalike: "tests for a GitHub remote with an anchored pattern that also reads a lookalike host such as github.com.evil.example (escape_0d4a104be820): " +
        "end the host at its name or at an -<alias> suffix, and test the pattern against the shared remotes table (@storytree/project-and-caller/testing/github-remotes)",
      unanchored: "tests for a GitHub remote with a pattern not anchored at its start, so a URL that merely holds github.com in its path or user part " +
        "matches too (escape_0d4a104be820): anchor the host at the start with ^, and test the pattern against the shared remotes table " +
        "(@storytree/project-and-caller/testing/github-remotes)",
    },
  },
  create(context) {
    const file = repoFile(context);
    if (!inWorkspace(file) || TEST_FILE.test(file)) return {};
    const check = (node) => {
      const messageId = unanchored(node) ? "unanchored" : anchoredFault(node);
      if (messageId !== undefined) context.report({ node, messageId });
    };
    return { Literal: check, NewExpression: check, CallExpression: check };
  },
};
