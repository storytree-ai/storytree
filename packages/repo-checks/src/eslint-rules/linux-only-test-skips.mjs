import { TEST_FILE } from "./assertions.mjs";
import { children, unchained } from "./nodes.mjs";

const TESTS = new Set(["test", "it"]);
const HELPER = "withFakeSystemdRun";
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression"]);

const callsHelper = (node) => {
  if (node.type === "CallExpression") {
    const callee = unchained(node.callee);
    if (callee.type === "Identifier" && callee.name === HELPER) return true;
  }
  return children(node).some(callsHelper);
};

const skips = (options) => options.properties.some((property) => property.type === "SpreadElement" || property.key?.name === "skip" || property.key?.value === "skip");

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      unskipped: "drives the Linux-only systemd-run shim (withFakeSystemdRun) with no skip in the test's options, so on a Windows runner its spawn throws ENOENT (escape_0b7456908214): give the test the platform skip its neighbours carry, { skip: NOT_WINDOWS }",
    },
  },
  create(context) {
    if (!TEST_FILE.test(context.filename)) return {};
    return {
      CallExpression(node) {
        const callee = unchained(node.callee);
        if (callee.type !== "Identifier" || !TESTS.has(callee.name)) return;
        const body = node.arguments.find((arg) => FUNCTIONS.has(arg.type));
        if (body === undefined || !callsHelper(body)) return;
        const options = node.arguments.find((arg) => arg.type === "ObjectExpression");
        if (options !== undefined && skips(options)) return;
        context.report({ node, messageId: "unskipped" });
      },
    };
  },
};
