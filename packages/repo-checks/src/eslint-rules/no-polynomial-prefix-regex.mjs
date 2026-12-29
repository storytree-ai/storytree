import { atomEnd, compile, GROUP, piecesOf, QUANTIFIER, regexOf, repeats, shorten } from "./nodes.mjs";

const TAIL_PROBES = ["", "\n", "\0", "!"];
const COPIES = 3;
const CONTROLS = { t: "\t", n: "\n", r: "\r", f: "\f", v: "\v" };
const POSITIVE_ESCAPE = /^\\[wds]$/;
const NEGATIVE_CLASS_ESCAPE = /^\\[WDS]$/;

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
  return body !== undefined && piecesOf(body).every(({ atom: inner }) => inner === "|" || positiveSet(inner));
}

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
    if (repeats(quantifier)) {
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
