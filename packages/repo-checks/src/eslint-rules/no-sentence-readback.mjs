import { inWorkspace } from "@storytree/base-dev-loop/test-scope";

import { literal, methodOf, regexOf, repoFile, unchained } from "./nodes.mjs";

const TEST_FILE = /\.test\.[^/]+$/;
const READS = new Set(["exec", "match", "matchAll"]);
const QUANTIFIERS = new Set(["*", "+", "?", "{"]);
const BOUNDED = /^\{\d+(?:,\d*)?\}/;
const WORD = /[A-Za-z]{3,}/;
const PROSE = new Set(["note", "what", "body"]);

function tokens(source) {
  const out = [];
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") {
      const next = source[++at] ?? "";
      out.push(/[A-Za-z0-9]/.test(next) ? { syntax: true } : { text: next });
    } else if (char === "[") {
      while (at < source.length - 1 && source[++at] !== "]") if (source[at] === "\\") at++;
      out.push({ syntax: true });
    } else if (char === "(") {
      const named = source[at + 1] === "?" && source[at + 2] === "<" && !/[=!]/.test(source[at + 3] ?? "");
      out.push({ open: source[at + 1] !== "?" || named });
    } else if (char === ")") {
      out.push({ close: true });
    } else if (char === "{" && BOUNDED.test(source.slice(at))) {
      at += BOUNDED.exec(source.slice(at))[0].length - 1;
      out.push({ quantifier: true });
    } else if (QUANTIFIERS.has(char)) {
      out.push({ quantifier: true });
    } else if ("|^$.".includes(char)) {
      out.push({ syntax: true });
    } else {
      out.push({ text: char });
    }
  }
  out.forEach((token, at) => {
    if (token.quantifier && out[at - 1]?.text !== undefined) out[at - 1] = { syntax: true };
  });
  return out;
}

function run(list, from, step) {
  let text = "";
  for (let at = from; list[at]?.text !== undefined; at += step) text = step > 0 ? text + list[at].text : list[at].text + text;
  return text;
}

function groupContexts(source) {
  const list = tokens(source);
  const open = [];
  const found = [];
  list.forEach((token, at) => {
    if (token.open !== undefined) open.push({ at, capturing: token.open });
    if (token.close && open.length > 0) {
      const group = open.pop();
      if (group.capturing) found.push({ before: run(list, group.at - 1, -1), after: run(list, at + 1, 1) });
    }
  });
  return found.filter(({ before, after }) => (before !== "" || after !== "") && (WORD.test(before) || WORD.test(after)));
}

function templateContexts(node, into) {
  node.expressions.forEach((_, at) => into.push({ before: node.quasis[at].value.cooked ?? "", after: node.quasis[at + 1].value.cooked ?? "" }));
}

const propertyOf = (member) => (member.computed ? literal(member.property) : member.property.name);

function proseField(subject) {
  let node = unchained(subject);
  while (node?.type === "LogicalExpression" && node.operator === "??") node = unchained(node.left);
  if (node?.type === "Identifier") return PROSE.has(node.name);
  if (node?.type !== "MemberExpression") return false;
  if (!node.computed && PROSE.has(node.property.name)) return true;
  const owner = unchained(node.object);
  return owner?.type === "MemberExpression" && propertyOf(owner) === "fields";
}

const writtenBy = (templates, { before, after }) => templates.some((template) => template.before.endsWith(before) && template.after.startsWith(after));

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      readback: "reads a value back out of text the code wrote: a capturing group's text around it is the text around an interpolation of a template in this file " +
        "(escape_015925541a87): keep the value as a field of the record instead of reading it back out of the text the code wrote",
    },
  },
  create(context) {
    const file = repoFile(context);
    if (!inWorkspace(file) || TEST_FILE.test(file)) return {};
    const templates = [];
    const bound = new Map();
    const reads = [];
    return {
      TemplateLiteral(node) {
        templateContexts(node, templates);
      },
      VariableDeclarator(node) {
        if (node.parent?.kind === "const" && node.id.type === "Identifier" && node.init) bound.set(node.id.name, node.init);
      },
      CallExpression(node) {
        if (READS.has(methodOf(node))) reads.push(node);
      },
      "Program:exit"() {
        const resolve = (node) => regexOf(node) ?? (node?.type === "Identifier" ? regexOf(bound.get(node.name)) : undefined);
        for (const call of reads) {
          const execs = methodOf(call) === "exec";
          const callee = unchained(call.callee);
          const regex = resolve(execs ? callee.object : call.arguments[0]);
          if (regex !== undefined && proseField(execs ? call.arguments[0] : callee.object) && groupContexts(regex.source).some((group) => writtenBy(templates, group))) context.report({ node: call, messageId: "readback" });
        }
      },
    };
  },
};
