import { TEST_FILE } from "./assertions.mjs";

const VIEW = /\bpg_stat_activity\b/i;
const JOINED = /\bpg_locks\b/i;
const NARROWED = /\bpg_blocking_pids\b|\bapplication_name\b|\bpid\s*(?:=\s*(?:\$|any\b|\d)|in\b)/i;

const BACKEND = /\bbackend_type\b/i;
const BOUND = /\b(?:datname|usename)\s*=\s*\$(\d+)/gi;

function fixedString(element) {
  return element.type === "Literal" ? typeof element.value === "string" : element.type === "TemplateLiteral" && element.expressions.length === 0;
}

function bound(node, where) {
  const { parent } = node;
  if (parent?.type !== "CallExpression" || parent.arguments[0] !== node || parent.arguments[1]?.type !== "ArrayExpression") return false;
  const values = parent.arguments[1].elements;
  return [...where.matchAll(BOUND)].some(([, n]) => values[n - 1] && !fixedString(values[n - 1]));
}

function unscoped(text, node) {
  if (!VIEW.test(text) || JOINED.test(text)) return false;
  const [, ...rest] = text.split(/\bwhere\b/i);
  const where = rest.join(" ");
  return !NARROWED.test(where) && !(BACKEND.test(where) && bound(node, where));
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      unscoped: "reads pg_stat_activity in a test without narrowing to the test's own connections, so a parallel test's same statement, another test file's connection to a shared database or a background worker matches it (escape_2aa8fe44730d): narrow the WHERE by its pids, pg_blocking_pids of its holder or its application_name; backend_type = 'client backend' narrows only beside datname or usename = $n bound to the test's own database or role",
    },
  },
  create(context) {
    if (!TEST_FILE.test(context.filename)) return {};
    return {
      Literal(node) {
        if (typeof node.value === "string" && unscoped(node.value, node)) context.report({ node, messageId: "unscoped" });
      },
      TemplateLiteral(node) {
        if (unscoped(node.quasis.map((quasi) => quasi.value.cooked ?? "").join("$"), node)) context.report({ node, messageId: "unscoped" });
      },
    };
  },
};
