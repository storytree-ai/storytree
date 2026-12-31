import { FUNCTIONS, some, TEST_FILE } from "./assertions.mjs";
import { bare, literal, methodOf, repoFile } from "./nodes.mjs";

const SOURCE_ROOTS = /^(?:packages|apps|factory)\//;
const LIST_CALLBACKS = new Set(["every", "filter", "find", "findIndex", "findLast", "findLastIndex", "flatMap", "forEach", "map", "reduce", "reduceRight", "some"]);
const EQUALITY = new Map([["===", true], ["==", true], ["!==", false], ["!=", false]]);

function isConclusion(node) {
  const value = bare(node);
  if (value?.type === "LogicalExpression") return isConclusion(value.left) || isConclusion(value.right);
  if (value?.type === "MemberExpression") return (value.computed ? literal(value.property) : value.property.name) === "conclusion";
  return value?.type === "Identifier" && value.name === "conclusion";
}

function negated(node, until) {
  let odd = false;
  for (let at = node.parent; at !== until; at = at.parent) if (at.type === "UnaryExpression" && at.operator === "!") odd = !odd;
  return odd;
}

function comparison(node, callback) {
  if (node.type !== "BinaryExpression" || !EQUALITY.has(node.operator)) return undefined;
  const { left, right } = node;
  const word = (isConclusion(left) ? literal(right) : isConclusion(right) ? literal(left) : undefined)?.toLowerCase();
  return word === undefined ? undefined : { word, equal: EQUALITY.get(node.operator) !== negated(node, callback) };
}

function excuses(method, callback) {
  const tests = (found) => some(callback, false, found);
  const compares = (equal, ...words) => tests((node) => {
    const made = comparison(node, callback);
    return made?.equal === equal && words.includes(made.word);
  });
  if (method === "every" && compares(true, "cancelled", "timed_out")) return true;
  const hasConclusion = (node) => node.type === "CallExpression" && methodOf(node) === "has" && node.arguments.some(isConclusion);
  return (tests(hasConclusion) || compares(false, "success")) && compares(false, "cancelled");
}

function outermost(callback) {
  let outer = callback;
  for (let at = callback.parent; at; at = at.parent) if (FUNCTIONS.has(at.type)) outer = at;
  return outer;
}

const namesFollowers = (node) => node.type === "Identifier" && node.name === "FOLLOWERS";

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      followers: "This excuses cancelled or timed-out CI jobs but still counts a job that only reports on the others, so a run whose other jobs were only cancelled reads as red (escape_f4f637f6a978): leave out the jobs FOLLOWERS names (packages/agent-pool/src/release-watch.mjs)",
    },
  },
  create(context) {
    const file = repoFile(context);
    if (!SOURCE_ROOTS.test(file) || TEST_FILE.test(file)) return {};
    return {
      CallExpression(node) {
        const method = methodOf(node);
        if (!LIST_CALLBACKS.has(method)) return;
        for (const callback of node.arguments) {
          if (FUNCTIONS.has(callback.type) && excuses(method, callback) && !some(outermost(callback), true, namesFollowers)) context.report({ node: callback, messageId: "followers" });
        }
      },
    };
  },
};
