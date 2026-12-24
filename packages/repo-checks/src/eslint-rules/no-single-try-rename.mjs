import { FUNCTIONS, importsOf, some, TEST_FILE } from "./assertions.mjs";
import { literal, methodOf, repoFile, unchained } from "./nodes.mjs";

const MINT_BOX_ONLY = /^packages\/(?:agent-pool|arc-surface\/src\/question-prep)\//;
const FS = /^(?:node:)?fs(?:\/promises)?$/;
const RENAME = /^rename(?:Sync)?$/;
const WRITES = /^(?:write|mkdtemp|createWrite)/;
const OPENS = /^open(?:Sync)?$/;
const COPIES = /^(?:cp|copy)/;
const LEAVES_UNWRITTEN = /^(?:rename|read|stat|lstat|exists|access|realpath|rm|unlink|remove|delete|check|verify|validate|assert)/;

function nameOf(call) {
  const callee = unchained(call.callee);
  return callee.type === "Identifier" ? callee.name : methodOf(call) ?? "";
}

function renames(imports, call) {
  let callee = unchained(call.callee);
  if (callee.type === "Identifier") {
    const imported = imports.get(callee.name);
    return imported !== undefined && FS.test(imported.source) && RENAME.test(imported.name);
  }
  if (!RENAME.test(methodOf(call) ?? "")) return false;
  do callee = callee.object; while (callee.type === "MemberExpression" && callee.property.name === "promises");
  return callee.type === "Identifier" && FS.test(imports.get(callee.name)?.source ?? "");
}

function discarded(call) {
  let node = call;
  while (node.parent.type === "AwaitExpression" || node.parent.type === "ChainExpression") node = node.parent;
  return node.parent.type === "ExpressionStatement";
}

function writes(call) {
  const name = nameOf(call);
  if (WRITES.test(name)) return true;
  if (OPENS.test(name)) return /[wa+]/.test(literal(call.arguments[1]) ?? "");
  return discarded(call) && !LEAVES_UNWRITTEN.test(name);
}

function givenByAWrite(node, source, text) {
  const [target, value] = node.type === "VariableDeclarator" ? [node.id, node.init] : node.type === "AssignmentExpression" ? [node.left, node.right] : [];
  const call = unchained(value?.type === "AwaitExpression" ? value.argument : value);
  return call?.type === "CallExpression" && WRITES.test(nameOf(call)) && text(target) === source;
}

function handedToAWrite(node, source, text) {
  if (node.type !== "CallExpression") return false;
  const handed = COPIES.test(nameOf(node)) ? node.arguments.slice(1) : node.arguments;
  return handed.some((argument) => text(argument) === source) && writes(node);
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      once: "renames a path this function has just written or built with one try, which Windows refuses while a program holds a file open there (escape_531fb4bfe510): use await renameIntoPlace, or renameIntoPlaceSync where the caller cannot wait, from @storytree/file-replacement",
    },
  },
  create(context) {
    const file = repoFile(context);
    if (MINT_BOX_ONLY.test(file) || TEST_FILE.test(file)) return {};
    const { sourceCode } = context;
    let imports;

    function writtenBefore(rename) {
      let outermost = sourceCode.ast;
      for (let node = rename.parent; node; node = node.parent) if (FUNCTIONS.has(node.type)) outermost = node;
      const text = (node) => sourceCode.getText(node);
      const source = text(rename.arguments[0]);
      return some(outermost, true, (node) => node.range[0] < rename.range[0] && (givenByAWrite(node, source, text) || handedToAWrite(node, source, text)));
    }

    return {
      Program(node) {
        imports = importsOf(node);
      },
      CallExpression(node) {
        if (node.arguments.length > 0 && renames(imports, node) && writtenBefore(node)) context.report({ node, messageId: "once" });
      },
    };
  },
};
