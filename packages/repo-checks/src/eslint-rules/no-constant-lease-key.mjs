import { FUNCTIONS, some, TEST_FILE } from "./assertions.mjs";
import { literal, methodOf } from "./nodes.mjs";

const TAKES = new Set(["takeLease", "holdLease"]);
const RELEASES = new Set(["release", "releaseLease", "expireLease"]);
const HOOKS = new Set(["after", "afterEach"]);
const WRAPPERS = new Set(["ChainExpression", "TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression", "TSTypeAssertion"]);
const SUITE = /\b(?:describe|suite)\b/;
const DELETE = /\bdelete\s+from\s+lease_tickets\b/i;

function bare(node) {
  while (WRAPPERS.has(node?.type)) node = node.expression;
  return node;
}

function nameOf(call) {
  const callee = bare(call.callee);
  return callee.type === "Identifier" ? callee.name : methodOf({ callee });
}

const isPropertyName = (node) => node.parent.type === "MemberExpression"
  ? node.parent.property === node && !node.parent.computed
  : node.parent.type === "Property" && node.parent.key === node && !node.parent.shorthand;

function suiteOf(node, sourceCode) {
  let parent = node.parent;
  while (parent && !(parent.type === "CallExpression" && SUITE.test(sourceCode.getText(parent.callee)))) parent = parent.parent;
  return parent;
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      constant: "takes a lease on the shared lease database under a constant key and nothing releases it when the test fails, so one failed run leaves the key held and every later run on the same Postgres waits for it (escape_01ff787a356f): give the lease a per-run key (randomBytes or uniqueProjectName), or release it in a finally or t.after",
    },
  },
  create(context) {
    if (!TEST_FILE.test(context.filename)) return {};
    const { sourceCode } = context;
    const calls = [];

    function variableOf(identifier) {
      for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const found = scope.set.get(identifier.name);
        if (found) return found;
      }
      return undefined;
    }

    function constant(node, seen = new Set()) {
      const value = bare(node);
      if (value?.type === "Identifier") {
        const variable = variableOf(value);
        const definition = variable?.defs[0];
        if (definition?.parent?.kind !== "const" || definition.node.id.type !== "Identifier" || !definition.node.init || seen.has(variable)) return undefined;
        return constant(definition.node.init, new Set(seen).add(variable));
      }
      if (value?.type !== "TemplateLiteral") return literal(value);
      const parts = value.expressions.map((part) => constant(part, seen));
      return parts.includes(undefined) ? undefined : value.quasis.map((quasi, index) => quasi.value.cooked + (parts[index] ?? "")).join("");
    }

    const sqlOf = (node) => node.type === "TemplateLiteral" ? node.quasis.map((quasi) => quasi.value.cooked).join("$") : constant(node);
    const releases = (call) => RELEASES.has(nameOf(call)) || call.arguments.some((argument) => DELETE.test(sqlOf(argument) ?? ""));

    function testOf(node) {
      let outermost;
      for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
        if (FUNCTIONS.has(child.type) && !(parent.type === "CallExpression" && SUITE.test(sourceCode.getText(parent.callee)))) outermost = child;
      }
      return outermost;
    }

    function runsOnFailure(call, take, test) {
      let inFinally = false;
      for (let child = call, parent = call.parent; parent; child = parent, parent = parent.parent) {
        inFinally ||= parent.type === "TryStatement" && parent.finalizer === child;
        if (FUNCTIONS.has(child.type) && parent.type === "CallExpression" && HOOKS.has(nameOf(parent))) {
          const own = testOf(parent);
          const suite = suiteOf(parent, sourceCode);
          return own ? own === test : !suite || (suite.range[0] <= take.range[0] && take.range[1] <= suite.range[1]);
        }
      }
      return inFinally && testOf(call) === test;
    }

    function leaseOf(take) {
      let node = take;
      while (node.parent.type === "AwaitExpression" || WRAPPERS.has(node.parent.type)) node = node.parent;
      const { parent } = node;
      const target = parent.type === "VariableDeclarator" ? parent.id : parent.type === "AssignmentExpression" ? parent.left : undefined;
      return target?.type === "Identifier" ? variableOf(target) : undefined;
    }

    function names(call, lease, key) {
      const [start, end] = call.range;
      if (lease?.references.some(({ identifier }) => identifier.range[0] >= start && identifier.range[1] <= end)) return true;
      return some(call, true, (node) => {
        const text = isPropertyName(node) ? undefined : constant(node);
        return text === key || (text?.includes(`'${key}'`) ?? false);
      });
    }

    return {
      CallExpression(node) {
        calls.push(node);
      },
      "Program:exit"() {
        const cleanups = calls.filter(releases);
        for (const take of calls) {
          if (!TAKES.has(nameOf(take))) continue;
          const options = bare(take.arguments[0]);
          const property = options?.type === "ObjectExpression" && options.properties.findLast((entry) => entry.type === "Property" && !entry.computed && (entry.key.name ?? entry.key.value) === "key");
          const key = property ? constant(property.value) : undefined;
          if (key === undefined) continue;
          const test = testOf(take);
          const lease = leaseOf(take);
          if (!cleanups.some((call) => runsOnFailure(call, take, test) && names(call, lease, key))) context.report({ node: take, messageId: "constant" });
        }
      },
    };
  },
};
