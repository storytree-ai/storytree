import { FUNCTIONS, TEST_FILE } from "./assertions.mjs";
import { bare, children, methodOf, repoFile, unchained, variableOf } from "./nodes.mjs";

const EDIT = /^edit(?:[A-Z]\w*)?$/;
const TAKES_STORED = /^edit(?:Increment|Arc|Question)$/;
const LIST_METHODS = new Set(["filter", "flatMap", "map", "reverse", "slice", "sort", "toReversed", "toSorted"]);
const GROWS = new Set(["add", "push", "unshift"]);
const FALLBACKS = new Set(["??", "||"]);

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

function loopedOver(variable) {
  const definition = variable?.defs[0];
  const loop = definition?.type === "Variable" ? definition.node.parent.parent : undefined;
  return loop?.type === "ForOfStatement" ? loop.right : undefined;
}

function keyOf(binding) {
  const property = binding.parent.type === "AssignmentPattern" ? binding.parent.parent : binding.parent;
  return property.type === "Property" ? property.key.name : undefined;
}

const fillsOf = (variable) => variable?.references.flatMap(({ identifier: id }) => id.parent.object === id && GROWS.has(id.parent.property.name) && id.parent.parent.callee === id.parent ? id.parent.parent.arguments : []) ?? [];

function startingEntries(source) {
  const value = bare(source);
  const start = value?.type === "NewExpression" ? bare(value.arguments[0]) : value;
  if (start?.type === "ArrayExpression") return start.elements.filter(Boolean);
  return start ? [{ type: "SpreadElement", argument: start }] : [];
}

const picks = (pattern, field) => pattern.properties.some((property) => property.type === "RestElement" || property.key.name === field);

function* returned(node) {
  if (node.type === "ReturnStatement") yield node.argument;
  else if (!FUNCTIONS.has(node.type)) for (const child of children(node)) yield* returned(child);
}

const results = (fn) => fn.body.type === "BlockStatement" ? [...returned(fn.body)] : [fn.body];

function readsGiven(sourceCode, fn, field) {
  const [param] = fn.params;
  const given = param?.left ?? param;
  if (given?.type === "ObjectPattern") return picks(given, field);
  if (given?.type !== "Identifier") return false;
  return variableOf(sourceCode, given).references.some(({ identifier }) => {
    let id = identifier;
    while (FALLBACKS.has(id.parent.operator)) id = id.parent;
    const { parent } = id;
    if (parent.left === id) return false;
    if (parent.type === "VariableDeclarator" && parent.id.type === "ObjectPattern") return picks(parent.id, field);
    return parent.type !== "MemberExpression" || parent.object !== id || parent.computed || parent.property.name === field;
  });
}

function follower(sourceCode) {
  function unseen(id, seen) {
    const variable = variableOf(sourceCode, id);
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
      for (const from of [source, ...fillsOf(variable)]) yield* reach(from, field, seen);
    }
    for (const child of children(node)) yield* reach(child, field, seen);
  }

  const reads = (node, field) => [...reach(node, field, new Set())];

  function taken(part, field) {
    const lists = new Set();
    const items = new Set();
    const either = (...nodes) => nodes.some(from);
    const one = (node) => node.type === "SpreadElement" ? from(node.argument) : item(node);

    function from(node) {
      const value = bare(node);
      switch (value?.type) {
        case "AwaitExpression":
        case "SpreadElement": return from(value.argument);
        case "MemberExpression": return value.property.name === field || from(value.object);
        case "ConditionalExpression": return either(value.consequent, value.alternate);
        case "LogicalExpression": return FALLBACKS.has(value.operator) ? either(value.left, value.right) : from(value.right);
        case "ArrayExpression": return value.elements.some((element) => element && one(element));
        case "NewExpression": return either(...value.arguments);
        case "CallExpression": return LIST_METHODS.has(methodOf(value)) && methodOf(value) !== "flatMap" ? from(value.callee) : either(value.callee, ...value.arguments);
        case "Identifier": {
          const variable = unseen(value, lists);
          const source = sourceOf(variable);
          return (source && keyOf(variable.defs[0].name) === field) || from(source) || fillsOf(variable).some(one);
        }
        default: return FUNCTIONS.has(value?.type) && either(...results(value));
      }
    }

    function item(node) {
      const variable = node.type === "Identifier" && isReference(node) ? unseen(node, items) : undefined;
      const list = loopedOver(variable);
      if (list) return from(list);
      const source = sourceOf(variable);
      return (source ? [source] : children(node)).some(item);
    }

    return one(part);
  }

  function* record(read) {
    const seen = new Set();
    for (let node = read; node;) {
      yield node;
      const from = bare(node);
      if (from.type === "Identifier") node = sourceOf(unseen(from, seen));
      else node = from.type === "MemberExpression" ? from.object : undefined;
    }
  }

  return { unseen, reads, taken, record };
}

function tracer(sourceCode) {
  const { unseen, reads, taken, record } = follower(sourceCode);

  function extended(node, field, seen) {
    const list = bare(node);
    const either = (...nodes) => nodes.some((one) => extended(one, field, seen));
    if (list?.type === "Identifier") {
      const variable = unseen(list, seen);
      const source = sourceOf(variable);
      const added = fillsOf(variable);
      const keyed = source && keyOf(variable.defs[0].name) === field;
      const parts = [...(keyed ? [] : startingEntries(source)), ...added];
      const fromRead = (part) => taken(part, field);
      return (added.length > 0 && (keyed || parts.some(fromRead)) && !parts.every(fromRead))
        || either(source, ...added.filter((one) => one.type === "SpreadElement").map((one) => one.argument));
    }
    if (list?.type === "ConditionalExpression") return either(list.consequent, list.alternate);
    if (list?.type === "NewExpression") return either(...list.arguments);
    if (list?.type === "CallExpression") {
      const method = methodOf(list);
      const object = bare(unchained(list.callee).object);
      if (method === "add") return either(object) || (object.type === "NewExpression" && reads(object, field).length > 0);
      if (method === "from" && object.name === "Array") return either(list.arguments[0]);
      return LIST_METHODS.has(method) && either(object);
    }
    if (list?.type !== "ArrayExpression") return false;
    return list.elements.some((element) => element?.type === "SpreadElement"
      && (either(element.argument) || (list.elements.length > 1 && reads(element.argument, field).length > 0)));
  }

  function* entries(node, seen) {
    const object = bare(node);
    if (object?.type === "ConditionalExpression") for (const branch of [object.consequent, object.alternate]) yield* entries(branch, seen);
    if (object?.type === "LogicalExpression") yield* entries(object.right, seen);
    if (FUNCTIONS.has(object?.type)) {
      for (const result of results(object)) {
        for (const [field, value] of entries(result, seen)) if (!readsGiven(sourceCode, object, field)) yield [field, value, "ignored"];
      }
    }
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
    const uses = variableOf(sourceCode, fn.id).references.map(({ identifier }) => identifier).filter((id) => !within(id, fn));
    return uses.length > 0 && uses.every((id) => id.parent.callee === id && inOneWrite(id, [], new Set([...seen, fn])));
  }

  function inOneWrite(node, read, seen) {
    for (let fn = enclosing(node); fn; fn = enclosing(fn)) if (read.every((one) => within(one, fn)) && oneWrite(fn, seen)) return true;
    return false;
  }

  function lost(call) {
    const [, fields, options] = call.arguments;
    const checked = (field) => [...entries(options, new Set())].some(([key, value]) => key === "checkCurrent" && reads(value, field).length > 0);
    const found = new Map();
    for (const [field, value, ignored] of entries(fields, new Set())) {
      if (extended(value, field, new Set()) && !inOneWrite(call, reads(value, field).flatMap((read) => [...record(read)]), new Set()) && !checked(field)) found.set(field, ignored);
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
      ignored: `${LOST}build it from the stored fields the function is given, (stored) => ({ {{field}}: [...(stored.{{field}} ?? []), ...] }), not from the read outside it`,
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
        for (const [field, ignored] of lost(node)) context.report({ node, messageId: ignored ?? messageId, data: { method, field } });
      },
    };
  },
};
