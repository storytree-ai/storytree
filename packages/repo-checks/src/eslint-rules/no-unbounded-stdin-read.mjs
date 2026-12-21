import { FUNCTIONS, TEST_FILE } from "./assertions.mjs";
import { literal, methodOf, repoFile, unchained } from "./nodes.mjs";

const LISTENERS = new Set(["on", "once"]);

function ownerOf(node) {
  for (let parent = node.parent; parent; parent = parent.parent) if (FUNCTIONS.has(parent.type)) return parent;
  return undefined;
}

function isProcessStdin(node) {
  const member = unchained(node);
  return member?.type === "MemberExpression" && !member.computed && member.property.name === "stdin" && member.object.type === "Identifier" && member.object.name === "process";
}

function readsDescriptorZero(node) {
  if (node?.type === "Literal" && node.value === 0) return true;
  if (literal(node) === "/dev/stdin") return true;
  const member = unchained(node);
  return member?.type === "MemberExpression" && !member.computed && member.property.name === "fd" && isProcessStdin(member.object);
}

function synchronousRead(call) {
  const callee = unchained(call.callee);
  const name = callee?.type === "Identifier" ? callee.name : methodOf(call);
  return name === "readFileSync" && readsDescriptorZero(call.arguments[0]);
}

function endListener(call) {
  const callee = unchained(call.callee);
  return LISTENERS.has(methodOf(call)) && isProcessStdin(callee.object) && literal(call.arguments[0]) === "end";
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      unbounded: "reads stdin to end-of-file with no time limit, so a parent that leaves the pipe open and writes nothing hangs this script (escape_273c0c3028d5): read it asynchronously and end the read with a setTimeout that destroys stdin, as provision-worktree.mjs's collectStdin does",
    },
  },
  create(context) {
    if (TEST_FILE.test(repoFile(context))) return {};
    const reads = [];
    const bounded = new Set();
    return {
      CallExpression(node) {
        const callee = unchained(node.callee);
        if (callee?.type === "Identifier" && callee.name === "setTimeout") bounded.add(ownerOf(node));
        if (synchronousRead(node)) context.report({ node, messageId: "unbounded" });
        else if (endListener(node)) reads.push(node);
      },
      ForOfStatement(node) {
        if (node.await && isProcessStdin(node.right)) reads.push(node);
      },
      "Program:exit"() {
        for (const node of reads) if (!bounded.has(ownerOf(node))) context.report({ node, messageId: "unbounded" });
      },
    };
  },
};
