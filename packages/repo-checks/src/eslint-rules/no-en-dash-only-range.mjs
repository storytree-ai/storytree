import { inWorkspace } from "@storytree/base-dev-loop/test-scope";

import { TEST_FILE } from "./assertions.mjs";
import { literal, methodOf, regexOf, repoFile } from "./nodes.mjs";

const EDGES_AND_SPACES = /\((?:\?(?::|<\w+>))?|(?:\)|\\s| )[*+?]*(?:\{\d+(?:,\d*)?\})?/g;
const SEPARATORS = /(?:\\d|\[0-9\])[*+?]*(?:\{\d+(?:,\d*)?\})?(–|\[[^[\]–]*–[^[\]]*\])(?=\\d|\[0-9\])/g;

const dashesOf = (node) => regexOf(node)?.source.replaceAll("\\u2013", "–");

const enDashOnlyRange = (source) => [...source.replace(EDGES_AND_SPACES, "").matchAll(SEPARATORS)].some(([, dash]) => !dash.includes("-"));

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      enDashOnly: "reads a range by the en dash alone, so one written with a hyphen drops what is read, without a word (escape_bc692af5ec5b): take either dash, [–-]",
    },
  },
  create(context) {
    const file = repoFile(context);
    if (!inWorkspace(file) || TEST_FILE.test(file)) return {};
    const report = (node) => context.report({ node, messageId: "enDashOnly" });
    const check = (node) => {
      const source = dashesOf(node);
      if (source !== undefined && enDashOnlyRange(source)) report(node);
    };
    return {
      Literal: check,
      NewExpression: check,
      CallExpression(node) {
        check(node);
        const [separator] = node.arguments;
        if (methodOf(node) === "split" && (literal(separator) ?? dashesOf(separator)) === "–") report(node);
      },
    };
  },
};
