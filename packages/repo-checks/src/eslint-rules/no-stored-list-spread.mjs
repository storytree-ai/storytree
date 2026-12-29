import { FUNCTIONS, TEST_FILE } from "./assertions.mjs";
import { bare, methodOf, repoFile, unchained, variableOf } from "./nodes.mjs";

const ITEM_TYPES = new Set(["Line", "Change"]);
const HOLDER_TYPES = new Set(["News", "Changes", "LinesSince", "LinesStart", "LogReading"]);
const READS = new Set(["lines", "sessionLines", "linesSince", "linesStart", "changesSince", "since"]);
const LIST_METHODS = new Set(["concat", "entries", "filter", "flat", "flatMap", "keys", "map", "reverse", "slice", "sort", "toReversed", "toSorted", "values"]);
const FILLS = new Set(["push", "unshift"]);

function valueOf(node) {
  const inner = bare(node);
  return inner?.type === "AwaitExpression" ? valueOf(inner.argument) : inner;
}

const typeName = (type) => type?.typeName?.name;

function isItemList(type) {
  if (type?.type === "TSTypeAnnotation" || type?.type === "TSTypeOperator") return isItemList(type.typeAnnotation);
  if (type?.type === "TSUnionType") return type.types.some(isItemList);
  if (type?.type === "TSArrayType") return ITEM_TYPES.has(typeName(type.elementType));
  return (typeName(type) === "Array" || typeName(type) === "ReadonlyArray") && ITEM_TYPES.has(typeName(type.typeArguments?.params[0]));
}

function isHolderType(type) {
  if (type?.type === "TSTypeAnnotation") return isHolderType(type.typeAnnotation);
  if (type?.type === "TSUnionType" || type?.type === "TSIntersectionType") return type.types.some(isHolderType);
  return HOLDER_TYPES.has(typeName(type));
}

const isRead = (call) => READS.has(methodOf(call));

const keepsTheList = (call) => LIST_METHODS.has(methodOf(call)) && !(methodOf(call) === "slice" && call.arguments.length === 2);

const initialiser = (definition) => definition.type === "Variable" && definition.name === definition.node.id ? definition.node.init : undefined;

function propertyOf(binding) {
  const property = binding.parent.type === "AssignmentPattern" ? binding.parent.parent : binding.parent;
  return property.type === "Property" ? property : undefined;
}

function tracer(sourceCode) {
  const filledLists = new Set();
  const filledFields = new Set();

  function unseen(identifier, seen) {
    const variable = variableOf(sourceCode, identifier);
    if (seen.has(variable)) return undefined;
    seen.add(variable);
    return variable;
  }

  function isHolder(node, seen = new Set()) {
    const holder = valueOf(node);
    if (holder?.type === "MemberExpression") return isHolder(holder.object, seen);
    if (holder?.type === "CallExpression") return isRead(holder);
    if (holder?.type !== "Identifier") return false;
    const definition = unseen(holder, seen)?.defs[0];
    return definition !== undefined && (isHolderType(definition.name.typeAnnotation) || isHolder(initialiser(definition), seen));
  }

  function isStoredName(identifier, seen) {
    const variable = unseen(identifier, seen);
    const definition = variable?.defs[0];
    if (!definition) return false;
    if (filledLists.has(variable)) return true;
    if (definition.type === "Parameter" && isItemList(definition.name.typeAnnotation)) return true;
    const property = propertyOf(definition.name);
    if (!property) return isStored(initialiser(definition), seen);
    return (!property.computed && filledFields.has(property.key.name)) || isHolderType(property.parent.typeAnnotation) || (definition.type === "Variable" && isHolder(definition.node.init));
  }

  function isStored(node, seen = new Set()) {
    const list = valueOf(node);
    const either = (...nodes) => nodes.some((one) => isStored(one, seen));
    if (list?.type === "Identifier") return isStoredName(list, seen);
    if (list?.type === "MemberExpression") return (!list.computed && filledFields.has(list.property.name)) || isHolder(list.object);
    if (list?.type === "CallExpression") return isRead(list) || (keepsTheList(list) && either(unchained(list.callee).object));
    if (list?.type === "ConditionalExpression") return either(list.consequent, list.alternate);
    if (list?.type === "LogicalExpression") return either(list.left, list.right);
    return list?.type === "ArrayExpression" && list.elements.some((element) => element?.type === "SpreadElement" && either(element.argument));
  }

  function storedLoopAround(node) {
    for (let parent = node.parent; parent && !FUNCTIONS.has(parent.type); parent = parent.parent) {
      if (parent.type === "ForOfStatement" && isStored(parent.right)) return parent;
    }
    return undefined;
  }

  function fill(call) {
    const loop = storedLoopAround(call);
    if (!loop) return;
    const list = bare(unchained(call.callee).object);
    if (list.type === "MemberExpression" && !list.computed) filledFields.add(list.property.name);
    if (list.type !== "Identifier") return;
    const variable = variableOf(sourceCode, list);
    if (variable && variable.scope.block.range[0] <= loop.range[0]) filledLists.add(variable);
  }

  function fillFrom(calls) {
    const fills = calls.filter((call) => FILLS.has(methodOf(call)));
    const filled = () => filledLists.size + filledFields.size;
    for (let before = -1; before !== filled();) {
      before = filled();
      fills.forEach(fill);
    }
  }

  return { fillFrom, isStored };
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      spread: "This call spreads a list read from stored data as its arguments, so past about 125,000 items it overflows the stack (escape_d03847c62d91): loop over the list, or reduce it, instead",
    },
  },
  create(context) {
    if (TEST_FILE.test(repoFile(context))) return {};
    const { fillFrom, isStored } = tracer(context.sourceCode);
    const calls = [];
    const spreadsStored = (argument) => argument.type === "SpreadElement" && isStored(argument.argument);
    return {
      CallExpression(node) {
        calls.push(node);
      },
      "Program:exit"() {
        fillFrom(calls);
        for (const node of calls) if (node.arguments.some(spreadsStored)) context.report({ node, messageId: "spread" });
      },
    };
  },
};
