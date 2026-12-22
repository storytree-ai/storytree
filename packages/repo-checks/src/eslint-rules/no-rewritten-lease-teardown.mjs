import { TEST_FILE } from "./assertions.mjs";

const UPDATE = /\bupdate\s+lease_tickets\s+set\b([\s\S]*)/i;
const DELETE = /\bdelete\s+from\s+lease_tickets\b/i;
const ASSIGNED = /(?:^|,)\s*(\w+)\s*=/g;
const HOLDERS = new Set(["key", "session", "machine", "pid", "reason"]);
const NAMED = /\b(?:ticket|key|session|machine|pid|reason)\b/gi;

function setColumns(text) {
  const [assignments] = text.match(UPDATE)[1].split(/\bwhere\b/i);
  return [...assignments.matchAll(ASSIGNED)].map((match) => match[1].toLowerCase());
}

function deletedBy(text) {
  if (!DELETE.test(text)) return null;
  const [, ...rest] = text.split(/\bwhere\b/i);
  return new Set((rest.join(" ").match(NAMED) ?? []).map((name) => name.toLowerCase()));
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      rewritten: "rewrites a lease ticket's holder column in a test while no teardown in this file deletes that row by something the rewrite left alone, so the row outlives the test on the shared lease database and a rerun on the same Postgres finds its own leftover holding the key (escape_01ff787a356f): delete the rewritten row by its ticket in a finally",
    },
  },
  create(context) {
    if (!TEST_FILE.test(context.filename)) return {};
    const updates = [];
    const deletes = [];
    const visit = (node, text) => {
      if (UPDATE.test(text)) updates.push({ node, columns: setColumns(text) });
      const named = deletedBy(text);
      if (named !== null) deletes.push(named);
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") visit(node, node.value);
      },
      TemplateLiteral(node) {
        visit(node, node.quasis.map((quasi) => quasi.value.cooked ?? "").join("$"));
      },
      "Program:exit"() {
        const set = new Set(updates.flatMap(({ columns }) => columns));
        const survives = deletes.some((named) => named.size > 0 && ![...named].some((name) => set.has(name)));
        if (survives) return;
        for (const { node, columns } of updates) {
          if (columns.some((column) => HOLDERS.has(column))) context.report({ node, messageId: "rewritten" });
        }
      },
    };
  },
};
