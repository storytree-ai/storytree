import { children, literal, unchained } from "./nodes.mjs";

const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);
const LOCK_WORDS = new Set(["lock", "locked", "mutex"]);

function words(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).map((word) => word.toLowerCase());
}

function nameOf(fn) {
  const holder = fn.parent;
  if (holder?.type === "Property" && holder.value === fn) return holder.computed ? undefined : holder.key.type === "Identifier" ? holder.key.name : literal(holder.key);
  if (holder?.type === "VariableDeclarator" && holder.init === fn && holder.id.type === "Identifier") return holder.id.name;
  if (holder?.type === "AssignmentExpression" && holder.right === fn) {
    if (holder.left.type === "Identifier") return holder.left.name;
    if (holder.left.type === "MemberExpression" && !holder.left.computed) return holder.left.property.name;
  }
  return undefined;
}

function parameterNames(fn) {
  return new Set(fn.params.map((param) => param.type === "AssignmentPattern" ? param.left : param).filter((param) => param.type === "Identifier").map((param) => param.name));
}

function collect(node, found) {
  if (FUNCTIONS.has(node.type)) return;
  if (node.type === "AwaitExpression") found.awaits.push(node);
  if (node.type === "CallExpression") found.calls.push(node);
  children(node).forEach((child) => collect(child, found));
}

const startOf = (node) => node.range[0];
const endOf = (node) => node.range[1];

function isThen(call) {
  const callee = unchained(call.callee);
  return callee?.type === "MemberExpression" && !callee.computed && callee.property.name === "then";
}

function excludes(fn) {
  const params = parameterNames(fn);
  const found = { awaits: [], calls: [] };
  collect(fn.body, found);
  const first = found.calls.filter((call) => call.callee.type === "Identifier" && params.has(call.callee.name)).sort((a, b) => startOf(a) - startOf(b))[0];
  if (first === undefined) return true;
  return found.awaits.some((node) => endOf(node) <= startOf(first)) || found.calls.some((call) => isThen(call) && endOf(call) <= startOf(first));
}

function check(context, fn) {
  const name = nameOf(fn);
  if (name === undefined || !words(name).some((word) => LOCK_WORDS.has(word))) return;
  if (!excludes(fn)) context.report({ node: fn, messageId: "lock" });
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      lock: "a lock stand-in that calls its function without waiting on an earlier caller never makes a second caller wait, so concurrent callers interleave whenever a step under it awaits (escape_a68ab6d46f4a): chain each caller on the previous one, or run one caller at a time",
    },
  },
  create(context) {
    return {
      FunctionExpression: (node) => check(context, node),
      ArrowFunctionExpression: (node) => check(context, node),
    };
  },
};
