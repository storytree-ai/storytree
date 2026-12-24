import { FUNCTIONS, TEST_FILE } from "./assertions.mjs";
import { children, methodOf, repoFile, unchained } from "./nodes.mjs";

const EDIT = /^edit(?:[A-Z]\w*)?$/;
const TAKES_STORED = /^edit(?:Increment|Arc|Question)$/;
const TYPED = new Set(["TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression"]);
const LIST_METHODS = new Set(["filter", "flatMap", "map", "reverse", "slice", "sort", "toReversed", "toSorted"]);

function bare(node) {
  const inner = unchained(node);
  return TYPED.has(inner?.type) ? bare(inner.expression) : inner;
}

const isReference = (id) => id.parent.computed || (id.parent.property !== id && id.parent.key !== id);

const within = (node, outer) => node.range[0] >= outer.range[0] && node.range[1] <= outer.range[1];

function enclosing(node) {
  for (let parent = node.parent; parent; parent = parent.parent) if (FUNCTIONS.has(parent.type)) return parent;
  return undefined;
}

function sourceOf(variable) {
  const definition = variable?.defs[0];
  return definition?.type === "Variable" ? definition.node.init ?? definition.node.parent.parent.right : undefined;
}

function keyOf(binding) {
  const property = binding.parent.type === "AssignmentPattern" ? binding.parent.parent : binding.parent;
  return property.type === "Property" ? property.key.name : undefined;
}

function follower(sourceCode) {
  function variableOf(id) {
    for (let scope = sourceCode.getScope(id); scope; scope = scope.upper) {
      const variable = scope.set.get(id.name);
      if (variable) return variable;
    }
    return undefined;
  }

  function unseen(id, seen) {
    const variable = variableOf(id);
    if (seen.has(variable)) return undefined;
    seen.add(variable);
    return variable;
  }

  function* reach(node, field, seen) {
    if (node.type === "MemberExpression" && node.property.name === field) yield node;
    const variable = node.type === "Identifier" && isReference(node) ? unseen(node, seen) : undefined;
    const source = sourceOf(variable);
    if (source) {
      if (keyOf(variable.defs[0].name) === field) yield source;
      yield* reach(source, field, seen);
    }
    for (const child of children(node)) yield* reach(child, field, seen);
  }

  const reads = (node, field) => [...reach(node, field, new Set())];

  function* record(read) {
    const seen = new Set();
    for (let node = read; node;) {
      yield node;
      const from = bare(node);
      if (from.type === "Identifier") node = sourceOf(unseen(from, seen));
      else node = from.type === "MemberExpression" ? from.object : undefined;
    }
  }

  return { variableOf, unseen, reads, record };
}

function tracer(sourceCode) {
  const { variableOf, unseen, reads, record } = follower(sourceCode);

  function extended(node, field, seen) {
    const list = bare(node);
    const either = (...nodes) => nodes.some((one) => extended(one, field, seen));
    if (list?.type === "Identifier") return either(sourceOf(unseen(list, seen)));
    if (list?.type === "ConditionalExpression") return either(list.consequent, list.alternate);
    if (list?.type === "NewExpression") return either(...list.arguments);
    if (list?.type === "CallExpression") return LIST_METHODS.has(methodOf(list)) && either(unchained(list.callee).object);
    if (list?.type !== "ArrayExpression") return false;
    return list.elements.some((element) => element?.type === "SpreadElement"
      && (either(element.argument) || (list.elements.length > 1 && reads(element.argument, field).length > 0)));
  }

  function* entries(node, seen) {
    const object = bare(node);
    if (object?.type === "ConditionalExpression") for (const branch of [object.consequent, object.alternate]) yield* entries(branch, seen);
    if (object?.type === "LogicalExpression") yield* entries(object.right, seen);
    if (object?.type === "ObjectExpression") {
      for (const property of object.properties) {
        if (property.type === "SpreadElement") yield* entries(property.argument, seen);
        else yield [property.key.name ?? property.key.value, property.value];
      }
    }
    if (object?.type !== "Identifier") return;
    const variable = unseen(object, seen);
    yield* entries(sourceOf(variable), seen);
    for (const { identifier } of variable?.references ?? []) {
      const member = identifier.parent;
      if (member.type === "MemberExpression" && member.object === identifier && member.parent.type === "AssignmentExpression" && member.parent.left === member) yield [member.property.name, member.parent.right];
    }
  }

  function oneWrite(fn, seen) {
    if (fn.parent.type === "CallExpression" && methodOf(fn.parent) === "inOneWrite") return true;
    if (fn.type !== "FunctionDeclaration" || fn.parent.type.startsWith("Export") || seen.has(fn)) return false;
    const uses = variableOf(fn.id).references.map(({ identifier }) => identifier).filter((id) => !within(id, fn));
    return uses.length > 0 && uses.every((id) => id.parent.callee === id && inOneWrite(id, [], new Set([...seen, fn])));
  }

  function inOneWrite(node, read, seen) {
    for (let fn = enclosing(node); fn; fn = enclosing(fn)) if (read.every((one) => within(one, fn)) && oneWrite(fn, seen)) return true;
    return false;
  }

  function lost(call) {
    const [, fields, options] = call.arguments;
    const checked = (field) => [...entries(options, new Set())].some(([key, value]) => key === "checkCurrent" && reads(value, field).length > 0);
    const found = new Set();
    for (const [field, value] of entries(fields, new Set())) {
      if (extended(value, field, new Set()) && !inOneWrite(call, reads(value, field).flatMap((read) => [...record(read)]), new Set()) && !checked(field)) found.add(field);
    }
    return found;
  }

  return lost;
}

const LOST = "{{method}} writes back the whole list {{field}} built from an earlier read, so another writer's entry added in between is lost (escape_138a45787e59): ";

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      stored: `${LOST}give {{method}} a function of the stored fields, (stored) => ({ {{field}}: [...] }), which runs inside the write`,
      oneWrite: `${LOST}read the record and edit it inside one inOneWrite`,
    },
  },
  create(context) {
    if (TEST_FILE.test(repoFile(context))) return {};
    const lost = tracer(context.sourceCode);
    return {
      CallExpression(node) {
        const method = methodOf(node);
        if (!EDIT.test(method)) return;
        const messageId = TAKES_STORED.test(method) ? "stored" : "oneWrite";
        for (const field of lost(node)) context.report({ node, messageId, data: { method, field } });
      },
    };
  },
};
