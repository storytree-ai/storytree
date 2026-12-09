import { children, literal, unchained } from "./nodes.mjs";

const TARGETS = new Set(["execFileSync", "execSync", "spawnSync", "writeFileSync", "writeSync"]);
const WHOLE = new Set(["deepEqual", "deepStrictEqual", "equal", "strictEqual"]);
const WRAPPERS = new Set(["TSAsExpression", "TSTypeAssertion", "TSSatisfiesExpression", "TSNonNullExpression", "ParenthesizedExpression"]);
const READS = new Set(["filter", "join", "map", "slice"]);
const LIST_READS = new Set([...READS, "reduce"]);
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression"]);

function unwrapped(node) {
  let current = unchained(node);
  while (current && WRAPPERS.has(current.type)) current = current.expression;
  return current;
}

function peeled(node, reads = READS) {
  let current = unwrapped(node);
  while (current?.type === "CallExpression") {
    const callee = unchained(current.callee);
    if (callee?.type !== "MemberExpression" || callee.computed || !reads.has(callee.property.name)) break;
    current = unwrapped(callee.object);
  }
  return current;
}

function pathOf(node) {
  const current = unwrapped(node);
  if (current?.type === "Identifier") return current.name;
  if (current?.type !== "MemberExpression" || current.computed) return undefined;
  const object = pathOf(current.object);
  return object === undefined ? undefined : `${object}.${current.property.name}`;
}

function isMockMethod(node) {
  const callee = unchained(node.callee);
  if (callee?.type !== "MemberExpression" || callee.computed || callee.property.name !== "method") return false;
  const holder = unchained(callee.object);
  return holder?.type === "Identifier" ? holder.name === "mock" : holder?.type === "MemberExpression" && !holder.computed && holder.property.name === "mock";
}

function returnsOrThrows(node) {
  if (node.type === "ReturnStatement" || node.type === "ThrowStatement") return true;
  return node.type === "BlockStatement" && node.body.some(returnsOrThrows);
}

function recordsBeforeGuard(fn) {
  const names = [];
  if (fn.body?.type !== "BlockStatement") return names;
  for (const statement of fn.body.body) {
    if (statement.type === "IfStatement" && returnsOrThrows(statement.consequent)) break;
    const call = statement.type === "ExpressionStatement" ? unchained(statement.expression) : undefined;
    const callee = call?.type === "CallExpression" ? unchained(call.callee) : undefined;
    if (callee?.type === "MemberExpression" && !callee.computed && callee.property.name === "push") {
      const name = pathOf(callee.object);
      if (name !== undefined) names.push(name);
    }
  }
  return names;
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      whole: "mocks a shared module function process-wide and asserts the whole list it records on every call, so any other caller in the process lands in it (escape_268e1e92f415): record only the command or file under test and pass every other call to the original",
    },
  },
  create(context) {
    return {
      Program(program) {
        const mocks = [];
        const bound = new Map();
        const functions = new Map();
        const asserted = [];
        const walk = (node) => {
          if (node.type === "CallExpression") {
            if (isMockMethod(node) && TARGETS.has(literal(node.arguments[1]))) mocks.push(node);
            const callee = unchained(node.callee);
            if (callee?.type === "MemberExpression" && !callee.computed && callee.object.type === "Identifier" && callee.object.name === "assert" && WHOLE.has(callee.property.name) && node.arguments.length > 0) asserted.push(node.arguments[0]);
          }
          if (node.type === "AssignmentExpression" && node.operator === "=") {
            const target = unchained(node.left);
            if (target?.type === "MemberExpression" && !target.computed && TARGETS.has(target.property.name)) mocks.push(node);
          }
          if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.init) {
            const init = unwrapped(node.init);
            if (FUNCTIONS.has(init?.type)) functions.set(node.id.name, init);
            else if (init?.type === "CallExpression") bound.set(init, node.id.name);
          }
          if (node.type === "FunctionDeclaration" && node.id) functions.set(node.id.name, node);
          children(node).forEach(walk);
        };
        walk(program);

        const wholeNames = new Set();
        const mockRecordNames = new Set();
        for (const argument of asserted) {
          const current = unwrapped(argument);
          const length = current?.type === "MemberExpression" && !current.computed && current.property.name === "length" ? pathOf(current.object) : undefined;
          const callName = current?.type === "CallExpression" && current.arguments.length === 0 ? pathOf(current.callee) : undefined;
          for (const name of [pathOf(peeled(argument, LIST_READS)), length, callName]) {
            if (name === undefined) continue;
            wholeNames.add(name);
            if (name.includes(".") && !name.includes(".mock.")) wholeNames.add(`.${name.slice(name.lastIndexOf(".") + 1)}`);
          }
          for (const name of [pathOf(peeled(argument)), length, callName]) {
            if (name !== undefined) mockRecordNames.add(name);
          }
        }

        for (const mock of mocks) {
          const replacement = unwrapped(mock.type === "AssignmentExpression" ? mock.right : mock.arguments[2]);
          const fn = replacement?.type === "Identifier" ? functions.get(replacement.name) : replacement;
          const lists = fn && (FUNCTIONS.has(fn.type) || fn.type === "FunctionDeclaration") ? recordsBeforeGuard(fn) : [];
          const own = mock.type === "AssignmentExpression" ? undefined : bound.get(mock);
          const record = own === undefined ? false : [`${own}.mock.calls`, `${own}.mock.calls.length`, `${own}.mock.callCount`].some((name) => mockRecordNames.has(name));
          if (record || lists.some((name) => wholeNames.has(name) || wholeNames.has(`.${name.slice(name.lastIndexOf(".") + 1)}`))) context.report({ node: mock, messageId: "whole" });
        }
      },
    };
  },
};
