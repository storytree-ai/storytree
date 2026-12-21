import { TEST_FILE } from "./assertions.mjs";

const VIEW = /\bpg_stat_activity\b/i;
const JOINED = /\bpg_locks\b/i;
const NARROWED = /\bpg_blocking_pids\b|\bapplication_name\b|\bbackend_type\b|\bpid\s*(?:=\s*(?:\$|any\b|\d)|in\b)/i;

function unscoped(text) {
  if (!VIEW.test(text) || JOINED.test(text)) return false;
  const [, ...rest] = text.split(/\bwhere\b/i);
  return !NARROWED.test(rest.join(" "));
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      unscoped: "reads pg_stat_activity in a test without narrowing to the test's own connections, so a parallel test's same statement or a background worker matches it (escape_2aa8fe44730d): narrow the WHERE by its pids, pg_blocking_pids of its holder, its application_name, or backend_type = 'client backend'",
    },
  },
  create(context) {
    if (!TEST_FILE.test(context.filename)) return {};
    return {
      Literal(node) {
        if (typeof node.value === "string" && unscoped(node.value)) context.report({ node, messageId: "unscoped" });
      },
      TemplateLiteral(node) {
        if (unscoped(node.quasis.map((quasi) => quasi.value.cooked ?? "").join("$"))) context.report({ node, messageId: "unscoped" });
      },
    };
  },
};
