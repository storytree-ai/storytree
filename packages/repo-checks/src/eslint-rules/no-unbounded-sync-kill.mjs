import { literal, methodOf, unchained } from "./nodes.mjs";

const SYNCHRONOUS = new Set(["execFileSync", "execSync", "spawnSync"]);
const KILL = /^(?:taskkill(?:\.exe)?|kill|pkill)(?:\s|$)/;

function commandOf(node) {
  if (node?.type === "TemplateLiteral") return node.quasis[0].value.cooked;
  return literal(node);
}

function calleeName(call) {
  const callee = unchained(call.callee);
  return callee?.type === "Identifier" ? callee.name : methodOf(call);
}

function hasTimeout(call) {
  return call.arguments.some((argument) => argument.type === "ObjectExpression" && argument.properties.some((property) =>
    property.type === "Property" && (property.computed ? literal(property.key) : property.key.name ?? literal(property.key)) === "timeout"));
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      unbounded: "runs a synchronous kill command without a timeout, which can block a forced-exit timer indefinitely (escape_495a23bd47db): add timeout: 3_000 to the call's options",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!SYNCHRONOUS.has(calleeName(node)) || !KILL.test(commandOf(node.arguments[0]) ?? "") || hasTimeout(node)) return;
        context.report({ node, messageId: "unbounded" });
      },
    };
  },
};
