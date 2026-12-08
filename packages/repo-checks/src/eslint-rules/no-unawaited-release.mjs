import { some, TEST_FILE } from "./assertions.mjs";
import { repoFile, unchained } from "./nodes.mjs";

const RELEASES = new Set(["release", "unlock", "close", "stop", "dispose"]);

function releaseCall(node, awaited) {
  const callee = unchained(node.callee);
  return callee?.type === "Identifier" && RELEASES.has(callee.name) && awaited.has(callee.name);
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

function cleanup(call, awaited) {
  if (call.parent?.type !== "ExpressionStatement") return false;
  for (let child = call, parent = call.parent; parent; child = parent, parent = parent.parent) {
    if (parent.type === "TryStatement" && parent.finalizer === child) return releaseCall(call, awaited);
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
    const awaited = new Set();
    return {
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier" || !RELEASES.has(node.id.name) || !node.init) return;
        if (node.init.type === "AwaitExpression" || some(node.init, false, (child) => child.type === "AwaitExpression")) awaited.add(node.id.name);
      },
      CallExpression(node) {
        if (cleanup(node, awaited)) context.report({ node, messageId: "release" });
      },
    };
  },
};
