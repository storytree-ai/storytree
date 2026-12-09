import { children, literal, unchained } from "./nodes.mjs";

const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);
const LOCK_WORDS = new Set(["lock", "locked", "mutex"]);
const CHAIN_METHODS = new Set(["then", "catch", "finally"]);
const THEN_METHODS = new Set(["then"]);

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
  if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.init !== null) found.locals.set(node.id.name, node.init);
  children(node).forEach((child) => collect(child, found));
}

function collectWrites(node, writes) {
  if (node.type === "AssignmentExpression" || node.type === "UpdateExpression") {
    let target = unchained(node.type === "AssignmentExpression" ? node.left : node.argument);
    while (target?.type === "MemberExpression") target = unchained(target.object);
    if (target?.type === "Identifier") writes.add(target.name);
  }
  children(node).forEach((child) => collectWrites(child, writes));
}

const startOf = (node) => node.range[0];
const endOf = (node) => node.range[1];

function methodReceiver(call, methods) {
  const callee = unchained(call.callee);
  return callee?.type === "MemberExpression" && !callee.computed && methods.has(callee.property.name) ? callee.object : undefined;
}

function isThen(call) {
  return methodReceiver(call, THEN_METHODS) !== undefined;
}

function perCaller(node, params, found, writes, seen = new Set()) {
  node = unchained(node);
  if (node?.type === "MemberExpression") return perCaller(node.object, params, found, writes, seen);
  if (node?.type === "CallExpression") {
    const receiver = methodReceiver(node, CHAIN_METHODS);
    return receiver === undefined || perCaller(receiver, params, found, writes, seen);
  }
  if (node?.type === "NewExpression") return true;
  if (node?.type !== "Identifier") return false;
  if (params.has(node.name)) return true;
  if (found.locals.has(node.name)) {
    if (seen.has(node.name)) return false;
    seen.add(node.name);
    return perCaller(found.locals.get(node.name), params, found, writes, seen);
  }
  return writes.has(node.name);
}

function excludes(fn) {
  const params = parameterNames(fn);
  const found = { awaits: [], calls: [], locals: new Map() };
  collect(fn.body, found);
  const writes = new Set();
  collectWrites(fn.body, writes);
  const first = found.calls.filter((call) => call.callee.type === "Identifier" && params.has(call.callee.name)).sort((a, b) => startOf(a) - startOf(b))[0];
  if (first === undefined) return true;
  return found.awaits.some((node) => endOf(node) <= startOf(first) && perCaller(node.argument, params, found, writes))
    || found.calls.some((call) => isThen(call) && endOf(call) <= startOf(first) && perCaller(methodReceiver(call, THEN_METHODS), params, found, writes));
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
