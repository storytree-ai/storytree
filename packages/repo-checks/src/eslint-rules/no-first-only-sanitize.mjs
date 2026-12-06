import { isReplace, literal, methodOf, regexOf, shorten, shownRegex, unchained } from "./nodes.mjs";

const LOOPS = new Set(["WhileStatement", "DoWhileStatement", "ForStatement", "ForOfStatement", "ForInStatement"]);
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const METACHARACTERS = new Set(["'", '"', "\\", "&", "<", ">", "\n", "\r", "\t", "*", "|", "{", "}", "[", "]", "%", "$"]);
const PATHS = new Set(["..", "/..", "../", "/../"]);
const LONE_REMOVALS = new Set(["\n", "%", "$"]);
const PARTNERS = { "[": "]", "]": "[", "{": "}", "}": "{", "(": ")", ")": "(", '"': '"', "'": "'" };
const URL_ESCAPE = /^(?:%[0-9A-Fa-f]{2})+$/;
const CONTROLS = { n: "\n", r: "\r", t: "\t" };
const CLASS_ESCAPE = /^[dDwWsSbBpPkcxuv0-9]$/;
const ANCHORED = /^\^|(?<!\\)(?:\\\\)*\$$/;

function literalText(source, syntax) {
  let text = "";
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (char !== "\\") {
      if (syntax.includes(char)) return undefined;
      text += char;
      continue;
    }
    const next = source[++at];
    if (next === undefined || CLASS_ESCAPE.test(next)) return undefined;
    text += CONTROLS[next] ?? next;
  }
  return text;
}

function classTexts(part) {
  const body = /^\[((?:\\.|[^\]\\])*)\]$/s.exec(part)?.[1];
  if (body === undefined) return undefined;
  const texts = (body.match(/\\.|[^\\]/gs) ?? []).map((token) => literalText(token, "^-["));
  return texts.includes(undefined) ? undefined : texts;
}

function regexTexts(source) {
  const inner = /^\((?:\?:)?(.*)\)$/s.exec(source)?.[1] ?? source;
  const texts = [];
  for (const part of inner.split(/(?<!\\)\|/)) {
    const found = classTexts(part) ?? [literalText(part, "^$.*+?()[]{}|")];
    if (found.includes(undefined)) return [];
    texts.push(...found);
  }
  return texts;
}

function textsOf(node) {
  const text = literal(node);
  if (text !== undefined) return [text];
  const regex = regexOf(node);
  return regex === undefined ? [] : regexTexts(regex.source);
}

function firstOnly(node) {
  const text = literal(node);
  if (text !== undefined) return { texts: [text], shown: JSON.stringify(text) };
  const regex = regexOf(node);
  if (regex === undefined || regex.flags.includes("g") || ANCHORED.test(regex.source)) return undefined;
  return { texts: regexTexts(regex.source), shown: shownRegex(regex) };
}

function neighbours(call) {
  const found = [];
  const receiver = unchained(unchained(call.callee).object);
  if (receiver?.type === "CallExpression" && isReplace(receiver)) found.push(receiver);
  const member = call.parent;
  const outer = member?.parent;
  if (member?.type === "MemberExpression" && member.object === call && outer?.type === "CallExpression" && unchained(outer.callee) === member && isReplace(outer)) found.push(outer);
  return found;
}

function inLoop(ancestors) {
  for (const ancestor of ancestors.toReversed()) {
    if (LOOPS.has(ancestor.type)) return true;
    if (FUNCTIONS.has(ancestor.type)) return false;
  }
  return false;
}

const sanitising = (text) => METACHARACTERS.has(text) || PATHS.has(text) || URL_ESCAPE.test(text);

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      firstOnly: "replaces only the first {{shown}} (CodeQL's js/incomplete-sanitization): every later one is left in the text; " +
        "use replaceAll, or a regex with the /g flag, when every occurrence is meant",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (methodOf(node) !== "replace") return;
        const [pattern, replacement] = node.arguments;
        const found = firstOnly(pattern);
        if (found === undefined) return;
        if (!found.texts.some(sanitising) && !URL_ESCAPE.test(literal(replacement) ?? "")) return;
        const near = neighbours(node);
        const unwrap = found.texts.some((text) => near.some((other) => textsOf(other.arguments[0]).includes(PARTNERS[text])));
        const lone = literal(replacement) === "" && found.texts.length === 1 && LONE_REMOVALS.has(found.texts[0]) && near.length === 0;
        if (unwrap || lone || inLoop(context.sourceCode.getAncestors(node))) return;
        context.report({ node, messageId: "firstOnly", data: { shown: shorten(found.shown) } });
      },
    };
  },
};
