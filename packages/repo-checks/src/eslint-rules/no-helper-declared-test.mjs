import { inWorkspace } from "@storytree/base-dev-loop/test-scope";

import { FUNCTIONS } from "./assertions.mjs";
import { repoFile, unchained, variableOf } from "./nodes.mjs";

const MODES = new Set(["only", "skip", "todo"]);
const TESTS = new Set(["test", "it"]);
const SUITES = new Set(["describe", "suite"]);

function calledOn(call) {
  const callee = unchained(call.callee);
  const moded = callee.type === "MemberExpression" && !callee.computed && MODES.has(callee.property.name);
  const target = moded ? callee.object : callee;
  return target.type === "Identifier" ? target : undefined;
}

const isSuiteCallback = (node) => node.parent.type === "CallExpression" && node.parent.arguments.includes(node) && SUITES.has(calledOn(node.parent)?.name);

function declaresForOthers(call) {
  for (let node = call.parent; node; node = node.parent) if (FUNCTIONS.has(node.type) && !isSuiteCallback(node)) return true;
  return false;
}

export default {
  meta: {
    type: "problem",
    messages: {
      helperDeclared: "declares a test inside a function that is not a describe() or suite() callback (ADR-1676): call test() directly with its whole title, and call shared set-up inside the test's body",
    },
  },
  create(context) {
    if (!inWorkspace(repoFile(context))) return {};
    return {
      CallExpression(node) {
        const target = calledOn(node);
        if (!TESTS.has(target?.name) || variableOf(context.sourceCode, target)?.defs[0]?.parent?.source?.value !== "node:test") return;
        if (declaresForOthers(node)) context.report({ node, messageId: "helperDeclared" });
      },
    };
  },
};
