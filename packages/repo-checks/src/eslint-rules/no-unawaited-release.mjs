import { unchained } from "./nodes.mjs";

const RELEASES = new Set(["release", "unlock", "close", "stop", "dispose"]);

function releaseCall(node) {
  const callee = unchained(node.callee);
  if (callee?.type === "Identifier") return RELEASES.has(callee.name);
  return callee?.type === "MemberExpression" && !callee.computed && RELEASES.has(callee.property.name);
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

function cleanup(call) {
  if (call.parent?.type !== "ExpressionStatement") return false;
  for (let child = call, parent = call.parent; parent; child = parent, parent = parent.parent) {
    if (parent.type === "TryStatement" && parent.finalizer === child) return releaseCall(call);
    if (parent.type === "ForOfStatement" && parent.body === child && releaseList(parent.right)) return true;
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
    return {
      CallExpression(node) {
        if (cleanup(node)) context.report({ node, messageId: "release" });
      },
    };
  },
};
