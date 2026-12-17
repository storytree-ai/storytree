import { stat } from "node:fs/promises";
import path from "node:path";

import type { Verb, VerbContext, VerbFamily, VerbInputs } from "@storytree/library/verbs";

import type { TwinPair } from "./twins.js";

const inputs = {
  node: { kind: "text", word: 0, describe: "the node to list twins in: a folder under packages/" },
  "no-describe": { kind: "switch", describe: "list from the descriptions the library holds, asking the describer for none" },
  json: { kind: "switch", describe: "answer as JSON" },
} as const;

const place = (fn: TwinPair["a"]): string => `${fn.file}:${fn.line} ${fn.name}`;

const pairLine = (pair: TwinPair): string => `${pair.similarity === undefined ? "-" : pair.similarity.toFixed(3)}  ${pair.found.join("+")}  ${place(pair.a)}  ${place(pair.b)}`;

const twins: Verb<typeof inputs, VerbContext> = {
  command: {
    family: "twins",
    name: "twins",
    summary: "functions inside one node that do the same job, found by what they are described to do, by their shape and by their name",
    usage: "twins <node> [--no-describe] [--json]",
  },
  tool: { absent: "the twin list is read from the command line" },
  inputs,
  async act(input, context) {
    const nodeFolder = path.join(context.folder, "packages", input.node);
    if (!(await stat(nodeFolder).then((found) => found.isDirectory(), () => false))) {
      const { VerbRefusal } = await import("@storytree/library/verbs");
      throw new VerbRefusal(`${input.node} is not a folder under packages/ here.`, { misuse: true });
    }
    const [{ readNodeFunctions }, { describeFunctions }, { claudeDescriber }, { twinList }] = await Promise.all([import("./functions.js"), import("./describe.js"), import("./claude-describer.js"), import("./twins.js")]);
    const functions = await readNodeFunctions(nodeFolder, input.node);
    const failures = input["no-describe"] ? [] : (await describeFunctions(context.library, functions, claudeDescriber())).failures;
    const described = await context.library.functionDescriptions([...new Set(functions.map(({ hash }) => hash))]);
    const texts = [...new Set([...described.values()].map(({ description }) => description))];
    const embedded = texts.length === 0 ? [] : await context.library.embedTexts(texts);
    const vectors = new Map(texts.map((text, index) => [text, embedded[index]!] as const));
    const pairs = twinList(functions, ({ hash }) => vectors.get(described.get(hash)?.description ?? ""));
    const counts = { functions: functions.length, described: functions.filter(({ hash }) => described.has(hash)).length };
    if (input.json) {
      return { text: JSON.stringify({ node: input.node, ...counts, failures, pairs: pairs.map(({ a, b, similarity, found }) => ({ a: place(a), b: place(b), similarity, found })) }, null, 2) };
    }
    const head = `${input.node}: ${counts.functions} functions, ${counts.described} described, ${counts.functions - counts.described} without a description, ${pairs.length} pairs`;
    return { text: [head, ...failures.map((failure) => `describe failed: ${failure}`), ...pairs.map(pairLine)].join("\n") };
  },
};

export const TWIN_FAMILIES: readonly VerbFamily[] = [
  { name: "twins", summary: "functions inside one node that do the same job: by description, shape and name", order: 18, verbs: [], bare: twins as Verb<VerbInputs, VerbContext> },
];
