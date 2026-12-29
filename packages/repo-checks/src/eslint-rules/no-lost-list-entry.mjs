import { inWorkspace } from "@storytree/base-dev-loop/test-scope";

import { TEST_FILE } from "./assertions.mjs";
import { compile, GROUP, piecesOf, regexOf, repeats, repoFile } from "./nodes.mjs";

const LIST_SEPARATORS = [", ", "/", " and "];
const SEPARATORS = [...LIST_SEPARATORS, " · "];
const DASHES = ["–", "-"];
const NOT_CONTRACT_NUMBERS = ["4", "a.b"];

const repeatedGroups = (source) => piecesOf(source).flatMap(({ atom, quantifier }) => {
  const body = GROUP.exec(atom)?.[1];
  if (body === undefined) return [];
  return [...(repeats(quantifier) ? [body] : []), ...repeatedGroups(body)];
});

const joined = (separator, entry = "4.2") => [`${separator}${entry}`, `${entry}${separator}`];

const listsOf = (spelling) => DASHES.includes(spelling)
  ? [...joined(spelling), ...SEPARATORS.flatMap((separator) => joined(separator, `4.2${spelling}4.3`))]
  : joined(spelling);

const takes = (group, list) => (group.exec(`${list} · x`)?.[0].length ?? 0) >= list.length;

const takesContractNumbers = (group) => LIST_SEPARATORS.some((separator) => joined(separator).some((list, side) =>
  takes(group, list) && !NOT_CONTRACT_NUMBERS.some((other) => takes(group, joined(separator, other)[side]))));

function lostSpellings({ source, flags }) {
  const matching = flags.replace(/[gyd]/g, "");
  if (compile(source, matching) === undefined) return [];
  const groups = repeatedGroups(source).map((body) => compile(`^(?:${body})+`, matching)).filter(Boolean);
  if (!groups.some(takesContractNumbers)) return [];
  return [...SEPARATORS, ...DASHES].filter((spelling) => !listsOf(spelling).some((list) => groups.some((group) => takes(group, list))));
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      lostEntry: "reads a list of contract numbers but not one joined by {{lost}}, so it stops there and loses the rest without a word (escape_bc692af5ec5b): take every spelling",
    },
  },
  create(context) {
    const file = repoFile(context);
    if (!inWorkspace(file) || TEST_FILE.test(file)) return {};
    const check = (node) => {
      const regex = regexOf(node);
      const lost = regex === undefined ? [] : lostSpellings(regex);
      if (lost.length > 0) context.report({ node, messageId: "lostEntry", data: { lost: lost.map((spelling) => `"${spelling}"`).join(", ") } });
    };
    return { Literal: check, NewExpression: check, CallExpression: check };
  },
};
