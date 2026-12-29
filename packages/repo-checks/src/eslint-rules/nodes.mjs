import path from "node:path";

export function repoFile(context) {
  const file = path.relative(context.cwd, context.filename).split(path.sep).join("/");
  const batch = context.settings?.storytree?.batch;
  return batch ? batch[file.slice(0, file.indexOf("/"))] : file;
}

export const unchained = (node) => node?.type === "ChainExpression" ? node.expression : node;

export const WRAPPERS = new Set(["ChainExpression", "TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression", "TSTypeAssertion"]);

export function bare(node) {
  while (WRAPPERS.has(node?.type)) node = node.expression;
  return node;
}

export function variableOf(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
  return undefined;
}

function calleeName(node) {
  const callee = unchained(node);
  if (callee.type === "Identifier") return callee.name;
  return callee.type === "MemberExpression" && !callee.computed ? callee.property.name : "";
}

export function gitArgumentLists(call) {
  const args = call.arguments;
  if (literal(args[0]) === "git") return args.slice(1).filter((arg) => arg.type === "ArrayExpression").map((arg) => arg.elements);
  if (!/git/i.test(calleeName(call.callee))) return [];
  const lists = [args];
  for (const arg of args) {
    if (arg.type === "ArrayExpression") lists.push(arg.elements);
    if (arg.type === "ConditionalExpression") for (const branch of [arg.consequent, arg.alternate]) if (branch.type === "ArrayExpression") lists.push(branch.elements);
  }
  return lists;
}

export function children(node) {
  const out = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent" || value === null || typeof value !== "object") continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child !== null && typeof child === "object" && typeof child.type === "string") out.push(child);
    }
  }
  return out;
}

export function readsCmdline(node) {
  if (node.type === "Literal" && typeof node.value === "string" && node.value.includes("cmdline")) return true;
  if (node.type === "TemplateElement" && node.value.cooked?.includes("cmdline")) return true;
  return children(node).some(readsCmdline);
}

export function literal(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return undefined;
}

export function regexOf(node) {
  if (node?.type === "Literal" && node.regex) return { source: node.regex.pattern, flags: node.regex.flags };
  if ((node?.type === "NewExpression" || node?.type === "CallExpression") && node.callee.type === "Identifier" && node.callee.name === "RegExp") {
    const [source, flags] = node.arguments.map(literal);
    if (source === undefined) return undefined;
    return { source, flags: node.arguments.length > 1 ? flags ?? "" : "" };
  }
  return undefined;
}

export function methodOf(call) {
  const callee = unchained(call.callee);
  if (callee?.type !== "MemberExpression") return undefined;
  return callee.computed ? literal(callee.property) : callee.property.name;
}

export const isReplace = (call) => {
  const method = methodOf(call);
  return method === "replace" || method === "replaceAll";
};

export const shownRegex = ({ source, flags }) => `/${source}/${flags}`;

export const shorten = (shown) => shown.length > 40 ? `${shown.slice(0, 37)}...` : shown;

const CLASS_ESCAPES = /^[dDwWsSbBpPkcxuv0-9]$/;

export function characters(source) {
  const inner = /^\((?:\?:)?(.*)\)$/s.exec(source)?.[1] ?? source;
  if (/^\\.$/s.test(inner)) return inner[1] === "\\" ? "matches" : CLASS_ESCAPES.test(inner[1]) ? undefined : "misses";
  if (/^[^\\[\](){}|.*+?^$]$/.test(inner)) return "misses";
  const [, negated, body] = /^\[(\^?)(.+)\]$/s.exec(inner) ?? [];
  if (body === undefined) return undefined;
  const chars = [];
  let matches = false;
  for (let at = 0; at < body.length; at++) {
    if (body[at] === "]") return undefined;
    if (body[at] !== "\\") chars.push(body[at]);
    else if (/[WDS]/.test(body[++at] ?? "")) matches = true;
    else chars.push(/[dws]/.test(body[at]) ? undefined : body[at]);
  }
  matches ||= chars.includes("\\") || chars.some((char, at) => chars[at + 1] === "-" && char !== undefined && chars[at + 2] !== undefined && char <= "\\" && "\\" <= chars[at + 2]);
  return matches !== (negated === "^") ? "matches" : "misses";
}

export function escapedBy(node) {
  const regex = regexOf(node);
  if (regex !== undefined) return { regex: true, shown: shownRegex(regex), backslash: characters(regex.source) };
  const text = literal(node);
  if (text?.length !== 1) return undefined;
  return { regex: false, shown: JSON.stringify(text), backslash: text === "\\" ? "matches" : "misses" };
}

function escapesBackslashFirst(node) {
  for (let call = unchained(node); call?.type === "CallExpression"; call = unchained(unchained(call.callee).object)) {
    if (!isReplace(call)) return false;
    if (literal(call.arguments[1])?.startsWith("\\") && escapedBy(call.arguments[0])?.backslash === "matches") return true;
  }
  return false;
}

export function partialEscape(call) {
  if (!isReplace(call)) return undefined;
  const [pattern, replacement] = call.arguments;
  const escaped = escapedBy(pattern);
  if (escaped === undefined || !literal(replacement)?.startsWith("\\") || escaped.backslash !== "misses") return undefined;
  return escapesBackslashFirst(unchained(call.callee).object) ? undefined : escaped;
}

const ATOM_ESCAPE = /^\\(?:[pP]\{[^}]*\}|k<[^>]*>|u\{[^}]*\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|c[A-Za-z]|.)/s;
export const QUANTIFIER = /^(?:[*+?]|\{(\d+)(?:,(\d*))?\})\??/;
export const GROUP = /^\((?:\?:|\?<(?![=!])[^>]+>|(?!\?))(.*)\)$/s;

export function atomEnd(source, at) {
  const char = source[at];
  if (char === "\\") return at + ATOM_ESCAPE.exec(source.slice(at))[0].length;
  if (char === "[") {
    let end = at + 1 + (source[at + 1] === "^" ? 1 : 0);
    while (end < source.length && source[end] !== "]") end += source[end] === "\\" ? 2 : 1;
    return end + 1;
  }
  if (char !== "(") return at + 1;
  let depth = 0;
  for (let end = at; end < source.length; end++) {
    if (source[end] === "\\") end++;
    else if (source[end] === "[") end = atomEnd(source, end) - 1;
    else if (source[end] === "(") depth++;
    else if (source[end] === ")" && --depth === 0) return end + 1;
  }
  return source.length;
}

export function piecesOf(source) {
  const pieces = [];
  for (let at = 0; at < source.length; ) {
    const end = atomEnd(source, at);
    const quantifier = QUANTIFIER.exec(source.slice(end))?.[0] ?? "";
    pieces.push({ atom: source.slice(at, end), quantifier });
    at = end + quantifier.length;
  }
  return pieces;
}

export function repeats(quantifier) {
  const [, least, most] = QUANTIFIER.exec(quantifier) ?? [];
  if (quantifier === "" || quantifier[0] === "?") return false;
  if (quantifier[0] !== "{") return true;
  return most === undefined ? Number(least) > 1 : most === "" || Number(most) > 1;
}

export const compile = (source, flags) => {
  try {
    return new RegExp(source, flags);
  } catch {
    return undefined;
  }
};
