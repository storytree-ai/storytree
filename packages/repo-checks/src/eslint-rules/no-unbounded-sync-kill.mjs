import { commandAt } from "@storytree/session-management/leading-words";

import { literal, methodOf, unchained } from "./nodes.mjs";

const SYNCHRONOUS = new Set(["execFileSync", "execSync", "spawnSync"]);
const KILL = /^(?:taskkill(?:\.exe)?|kill|pkill)$/;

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

function unbounded(call, constants) {
  const list = call.arguments[1];
  const words = [
    ...(resolved(call.arguments[0], constants) ?? "").split(/\s+/),
    ...(list?.type === "ArrayExpression" ? list.elements.map((element) => commandOf(element) ?? "") : []),
  ];
  const { at, wrappers } = commandAt(words);
  const [program = "", ...args] = words.slice(at);
  const name = program.replace(/^.*[\\/]/, "");
  return !wrappers.includes("timeout") && (KILL.test(name) || (name === "systemctl" && args.includes("stop")));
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
