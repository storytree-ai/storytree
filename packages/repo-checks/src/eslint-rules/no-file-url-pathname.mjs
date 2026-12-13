import { children, literal } from "./nodes.mjs";

function walk(node, visit) {
  visit(node);
  for (const child of children(node)) walk(child, visit);
}

const isImportMetaUrl = (node) => node?.type === "MemberExpression" && !node.computed && node.property.name === "url" &&
  node.object.type === "MetaProperty" && node.object.meta.name === "import" && node.object.property.name === "meta";

const isCallTo = (node, name) => node?.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === name;

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      filePathname: "reads .pathname of a file URL, which leaves a percent-encoded, drive-prefixed path that is wrong on Windows and for any folder name with a space or non-ASCII letter (escape_2ce6da2bac45): " +
        "convert the file URL with fileURLToPath",
    },
  },
  create(context) {
    return {
      "Program:exit"(program) {
        const bindings = new Map();
        const targets = new Set();
        const reads = [];
        const picks = [];
        walk(program, (node) => {
          if (node.type === "VariableDeclarator" && node.id.type === "Identifier") {
            const constant = node.parent?.kind === "const" && node.init;
            bindings.set(node.id.name, bindings.has(node.id.name) || !constant ? null : node.init);
          }
          if (node.type === "AssignmentExpression") targets.add(node.left);
          if (node.type === "MemberExpression" && !node.computed && node.property.name === "pathname") reads.push(node);
          if (node.type === "Property" && !node.computed && node.key.name === "pathname" && node.parent?.type === "ObjectPattern") {
            const holder = node.parent.parent;
            if (holder?.type === "VariableDeclarator" && holder.id === node.parent) picks.push([node, holder.init]);
            if (holder?.type === "AssignmentExpression" && holder.left === node.parent) picks.push([node, holder.right]);
          }
        });
        const fileUrl = (node, seen = new Set()) => {
          if (node === undefined || node === null) return false;
          if (node.type === "ChainExpression") return fileUrl(node.expression, seen);
          if (node.type === "TSAsExpression" || node.type === "TSNonNullExpression" || node.type === "TSSatisfiesExpression") return fileUrl(node.expression, seen);
          if (isImportMetaUrl(node) || isCallTo(node, "pathToFileURL")) return true;
          if (literal(node)?.startsWith("file:")) return true;
          if (node.type === "NewExpression" && node.callee.type === "Identifier" && node.callee.name === "URL") {
            const [first, base] = node.arguments;
            return fileUrl(node.arguments.length > 1 ? base : first, seen);
          }
          if (node.type === "Identifier" && !seen.has(node.name)) return fileUrl(bindings.get(node.name), new Set([...seen, node.name]));
          return false;
        };
        for (const read of reads) {
          if (targets.has(read) || !fileUrl(read.object)) continue;
          context.report({ node: read, messageId: "filePathname" });
        }
        for (const [pick, source] of picks) if (fileUrl(source)) context.report({ node: pick, messageId: "filePathname" });
      },
    };
  },
};
