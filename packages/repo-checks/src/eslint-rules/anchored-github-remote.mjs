import { regexOf, repoFile } from "./nodes.mjs";

const SCOPE = /^(?:packages|apps)\//;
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

function unanchored(node) {
  const regex = regexOf(node);
  return regex !== undefined && !regex.source.startsWith("^") && HOST.test(outsideLookarounds(regex.source));
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      unanchored: "tests for a GitHub remote with a pattern not anchored at its start, so a URL that merely holds github.com in its path or user part " +
        "matches too (escape_0d4a104be820): anchor the host at the start with ^, and test the pattern against the shared remotes table " +
        "(@storytree/project-and-caller/testing/github-remotes)",
    },
  },
  create(context) {
    const file = repoFile(context);
    if (!SCOPE.test(file) || TEST_FILE.test(file)) return {};
    const check = (node) => {
      if (unanchored(node)) context.report({ node, messageId: "unanchored" });
    };
    return { Literal: check, NewExpression: check, CallExpression: check };
  },
};
