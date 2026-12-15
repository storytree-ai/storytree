import { regexOf, shorten } from "./nodes.mjs";

const ATOM_ESCAPE = /^\\(?:[pP]\{[^}]*\}|k<[^>]*>|u\{[^}]*\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|c[A-Za-z]|.)/s;
const QUANTIFIER = /^(?:[*+?]|\{(\d+)(?:,(\d*))?\})\??/;
const GROUP = /^\((?:\?:|\?<(?![=!])[^>]+>|(?!\?))(.*)\)$/s;
const TAIL_PROBES = ["", "\n", "\0", "!"];
const COPIES = 3;
const CONTROLS = { t: "\t", n: "\n", r: "\r", f: "\f", v: "\v" };
const POSITIVE_ESCAPE = /^\\[wds]$/;
const NEGATIVE_CLASS_ESCAPE = /^\\[WDS]$/;

function atomEnd(source, at) {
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

function atomsOf(source) {
  const atoms = [];
  for (let at = 0; at < source.length; ) {
    const end = atomEnd(source, at);
    atoms.push(source.slice(at, end));
    at = end + (QUANTIFIER.exec(source.slice(end))?.[0].length ?? 0);
  }
  return atoms;
}

function alternatives(source) {
  const parts = [];
  let start = 0;
  for (let at = 0; at < source.length; at = atomEnd(source, at)) {
    if (source[at] === "|") {
      parts.push(source.slice(start, at));
      start = at + 1;
    }
  }
  return [...parts, source.slice(start)];
}

function literalOf(atom) {
  if (atom.length === 1) return /[\\^$.*+?()[\]{}|]/.test(atom) ? undefined : atom;
  if (/^\\[tnrfv]$/.test(atom)) return CONTROLS[atom[1]];
  return atom.length === 2 && atom[0] === "\\" && !/[0-9A-Za-z]/.test(atom[1]) ? atom[1] : undefined;
}

function positiveSet(atom) {
  if (POSITIVE_ESCAPE.test(atom) || literalOf(atom) !== undefined) return true;
  if (atom[0] === "[") return atom[1] !== "^" && !(atom.match(/\\.|[^\\]/gs) ?? []).some((token) => NEGATIVE_CLASS_ESCAPE.test(token));
  const body = GROUP.exec(atom)?.[1];
  return body !== undefined && atomsOf(body).every((inner) => inner === "|" || positiveSet(inner));
}

function repeats(quantifier) {
  const [, least, most] = QUANTIFIER.exec(quantifier) ?? [];
  if (quantifier[0] === "?") return false;
  if (quantifier[0] !== "{") return true;
  return most === undefined ? Number(least) > 1 : most === "" || Number(most) > 1;
}

const compile = (source, flags) => {
  try {
    return new RegExp(source, flags);
  } catch {
    return undefined;
  }
};

function pumped(prefix, atom, quantifier, rest, flags) {
  if (prefix === "" || rest === "" || !positiveSet(atom)) return false;
  return compile(`^(?:${atom}${quantifier})$`, flags)?.test(prefix.repeat(COPIES)) === true;
}

function find(source, prefix, after, flags) {
  for (let at = 0; at < source.length; ) {
    const end = atomEnd(source, at);
    const atom = source.slice(at, end);
    const quantifier = QUANTIFIER.exec(source.slice(end))?.[0] ?? "";
    const next = end + quantifier.length;
    if (quantifier !== "" && repeats(quantifier)) {
      return pumped(prefix, atom, quantifier, source.slice(next) + after, flags) ? { prefix, quantifier: atom + quantifier } : undefined;
    }
    const literal = literalOf(atom);
    if (literal !== undefined && quantifier === "") {
      prefix += literal;
      at = next;
      continue;
    }
    const body = GROUP.exec(atom)?.[1];
    if (body === undefined || (quantifier !== "" && quantifier[0] !== "?") || alternatives(body).length > 1) return undefined;
    return find(body, prefix, source.slice(next) + after, flags);
  }
  return undefined;
}

function polynomialPrefix({ source, flags }) {
  if (flags.includes("y")) return undefined;
  const matching = flags.replace(/[gyd]/g, "");
  const whole = compile(source, matching);
  if (whole === undefined) return undefined;
  for (const alternative of alternatives(source)) {
    if (alternative.startsWith("^")) continue;
    const found = find(alternative, "", "", matching);
    if (found !== undefined && TAIL_PROBES.some((tail) => !whole.test(found.prefix.repeat(COPIES) + tail))) return found;
  }
  return undefined;
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      polynomialPrefix: "the unanchored regex is polynomial (CodeQL's js/polynomial-redos): its {{quantifier}} re-matches the prefix {{prefix}} at every start position; " +
        "anchor it (^, a lookbehind or a boundary before the prefix) or keep the prefix's characters out of the quantifier",
    },
  },
  create(context) {
    const check = (node) => {
      const regex = regexOf(node);
      const found = regex && polynomialPrefix(regex);
      if (found) context.report({ node, messageId: "polynomialPrefix", data: { prefix: shorten(found.prefix), quantifier: shorten(found.quantifier) } });
    };
    return { Literal: check, NewExpression: check, CallExpression: check };
  },
};
