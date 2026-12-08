import { literal, methodOf, unchained } from "./nodes.mjs";

const SYNCHRONOUS = new Set(["execFileSync", "execSync", "spawnSync"]);
const KILL = /^(?:taskkill(?:\.exe)?|kill|pkill)(?:\s|$)/;
const SYSTEMCTL = /^systemctl(?:\s|$)/;
const STOP_WORD = /\sstop(?:\s|$)/;

function commandOf(node) {
  if (node?.type === "TemplateLiteral") return node.quasis[0].value.cooked;
  return literal(node);
}

function joinedLast(node) {
  if (node?.type !== "CallExpression" || calleeName(node) !== "join") return undefined;
  return literal(node.arguments.at(-1));
}

function resolved(node, constants) {
  if (node?.type !== "Identifier") return commandOf(node);
  const init = constants.get(node.name);
  return joinedLast(init) ?? commandOf(init);
}

function stops(call, command) {
  if (!SYSTEMCTL.test(command)) return false;
  if (STOP_WORD.test(command)) return true;
  const list = call.arguments[1];
  return list?.type === "ArrayExpression" && list.elements.some((element) => literal(element) === "stop");
}

function unbounded(call, constants) {
  const command = (resolved(call.arguments[0], constants) ?? "").replace(/^\S*[\\/]/, "");
  return KILL.test(command) || stops(call, command);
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
    const constants = new Map();
    const calls = [];
    return {
      VariableDeclarator(node) {
        if (node.parent?.kind === "const" && node.id.type === "Identifier" && node.init) constants.set(node.id.name, node.init);
      },
      CallExpression(node) {
        if (SYNCHRONOUS.has(calleeName(node)) && !hasTimeout(node)) calls.push(node);
      },
      "Program:exit"() {
        for (const node of calls) if (unbounded(node, constants)) context.report({ node, messageId: "unbounded" });
      },
    };
  },
};
