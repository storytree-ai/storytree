import { FUNCTIONS, some, TEST_FILE } from "./assertions.mjs";
import { repoFile, unchained } from "./nodes.mjs";

const RELEASES = new Set(["release", "unlock", "close", "stop", "dispose"]);
const LEXICAL = new Set(["BlockStatement", "ForStatement", "ForInStatement", "ForOfStatement", "SwitchStatement", "Program"]);

function ownerFunction(node) {
  for (let parent = node.parent; parent; parent = parent.parent) if (FUNCTIONS.has(parent.type)) return parent;
  return undefined;
}

function bindPattern(pattern, scope, fn, acquisition, at, bindings) {
  if (!pattern || !scope) return;
  if (pattern.type === "Identifier") {
    if (!RELEASES.has(pattern.name)) return;
    const awaited = acquisition?.type === "AwaitExpression" || (acquisition != null && some(acquisition, false, (child) => child.type === "AwaitExpression"));
    bindings.push({ name: pattern.name, scope, fn, awaited, at });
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

function releaseCall(node, bindings) {
  const callee = unchained(node.callee);
  if (callee?.type !== "Identifier" || !RELEASES.has(callee.name)) return false;
  const fn = ownerFunction(node);
  let found;
  for (const binding of bindings) {
    if (binding.name !== callee.name || binding.fn !== fn) continue;
    const [start, end] = binding.scope.range;
    if (start > node.range[0] || end < node.range[1]) continue;
    if (found === undefined || start > found.scope.range[0] || (start === found.scope.range[0] && (end < found.scope.range[1] || (end === found.scope.range[1] && binding.at > found.at)))) found = binding;
  }
  return found?.awaited === true;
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
      CallExpression(node) {
        calls.push(node);
      },
      "Program:exit"() {
        for (const call of calls) if (cleanup(call, bindings)) context.report({ node: call, messageId: "release" });
      },
    };
  },
};
