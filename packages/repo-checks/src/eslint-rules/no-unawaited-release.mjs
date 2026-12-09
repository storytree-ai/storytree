import { FUNCTIONS, some, TEST_FILE } from "./assertions.mjs";
import { repoFile, unchained } from "./nodes.mjs";

const RELEASES = new Set(["release", "unlock", "close", "stop", "dispose"]);
const LEXICAL = new Set(["BlockStatement", "ForStatement", "ForInStatement", "ForOfStatement", "SwitchStatement", "Program"]);

function ownerFunction(node) {
  for (let parent = node.parent; parent; parent = parent.parent) if (FUNCTIONS.has(parent.type)) return parent;
  return undefined;
}

const awaiting = (init) => init?.type === "AwaitExpression" || (init != null && some(init, false, (child) => child.type === "AwaitExpression"));

function bindPattern(pattern, scope, fn, acquisition, at, bindings) {
  if (!pattern || !scope) return;
  if (pattern.type === "Identifier") {
    if (!RELEASES.has(pattern.name)) return;
    bindings.push({ name: pattern.name, scope, fn, awaited: awaiting(acquisition), at });
    return;
  }
  if (pattern.type === "RestElement") return bindPattern(pattern.argument, scope, fn, acquisition, at, bindings);
  if (pattern.type === "AssignmentPattern") return bindPattern(pattern.left, scope, fn, acquisition, at, bindings);
  if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements) bindPattern(element, scope, fn, acquisition, at, bindings);
  }
  if (pattern.type === "ObjectPattern") {
    for (const property of pattern.properties) bindPattern(property.type === "Property" ? property.value : property, scope, fn, acquisition, at, bindings);
  }
}

function variableScope(declaration, fn) {
  if (declaration.kind === "var" && fn) return fn;
  for (let parent = declaration.parent; parent; parent = parent.parent) {
    if (declaration.kind === "var" ? parent.type === "Program" : LEXICAL.has(parent.type)) return parent;
  }
  return undefined;
}

function bindingInForce(name, node, bindings) {
  const fn = ownerFunction(node);
  let found;
  for (const binding of bindings) {
    if (binding.name !== name || binding.fn !== fn) continue;
    const [start, end] = binding.scope.range;
    if (start > node.range[0] || end < node.range[1]) continue;
    const [foundStart, foundEnd] = found?.scope.range ?? [];
    const sameScope = start === foundStart && end === foundEnd;
    const earlier = binding.at < node.range[0];
    if (found === undefined || start > foundStart || (start === foundStart && (end < foundEnd || (sameScope && (earlier === found.at < node.range[0] ? binding.at > found.at : earlier))))) found = binding;
  }
  return found;
}

function releaseCall(node, bindings) {
  const callee = unchained(node.callee);
  if (callee?.type !== "Identifier" || !RELEASES.has(callee.name)) return false;
  return bindingInForce(callee.name, node, bindings)?.awaited === true;
}

function releaseList(node) {
  const list = unchained(node);
  if (list?.type === "Identifier") return list.name === "releases";
  if (list?.type !== "CallExpression") return false;
  const reverse = unchained(list.callee);
  if (reverse?.type !== "MemberExpression" || reverse.computed || reverse.property.name !== "reverse") return false;
  const splice = unchained(reverse.object);
  if (splice?.type !== "CallExpression") return false;
  const callee = unchained(splice.callee);
  return callee?.type === "MemberExpression" && !callee.computed && callee.property.name === "splice" && unchained(callee.object)?.name === "releases";
}

function releaseLoop(call, loop) {
  const callee = unchained(call.callee);
  const left = loop.left.type === "VariableDeclaration" ? loop.left.declarations[0]?.id : loop.left;
  return callee?.type === "Identifier" && left?.type === "Identifier" && callee.name === left.name && releaseList(loop.right);
}

function cleanup(call, bindings) {
  if (call.parent?.type !== "ExpressionStatement") return false;
  for (let child = call, parent = call.parent; parent; child = parent, parent = parent.parent) {
    if (parent.type === "TryStatement" && parent.finalizer === child) return releaseCall(call, bindings);
    if (parent.type === "ForOfStatement" && parent.body === child && releaseLoop(call, parent)) return true;
  }
  return false;
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      release: "an asynchronous release called without await lets the work finish while the resource is still held (escape_60677c3729bd): await or return it",
    },
  },
  create(context) {
    if (TEST_FILE.test(repoFile(context))) return {};
    const bindings = [];
    const calls = [];
    const parameters = (node) => {
      for (const parameter of node.params) bindPattern(parameter, node, node, null, parameter.range[0], bindings);
    };
    return {
      FunctionDeclaration: parameters,
      FunctionExpression: parameters,
      ArrowFunctionExpression: parameters,
      CatchClause(node) {
        bindPattern(node.param, node, ownerFunction(node), null, node.param?.range[0] ?? node.range[0], bindings);
      },
      VariableDeclarator(node) {
        const fn = ownerFunction(node);
        const scope = variableScope(node.parent, fn);
        if (node.parent.kind === "var" && node.init === null && bindings.some((binding) => binding.scope === scope && binding.fn === fn && binding.name === node.id.name)) return;
        bindPattern(node.id, scope, fn, node.init, node.range[0], bindings);
      },
      AssignmentExpression(node) {
        if (node.operator !== "=" || node.left.type !== "Identifier" || !RELEASES.has(node.left.name)) return;
        const declared = bindingInForce(node.left.name, node, bindings);
        if (declared) bindings.push({ name: node.left.name, scope: declared.scope, fn: declared.fn, awaited: awaiting(node.right), at: node.range[0] });
      },
      CallExpression(node) {
        calls.push(node);
      },
      "Program:exit"() {
        for (const call of calls) if (cleanup(call, bindings)) context.report({ node: call, messageId: "release" });
      },
    };
  },
};
