import { stat } from "node:fs/promises";
import path from "node:path";

import type { Verb, VerbContext, VerbFamily, VerbInputs } from "@storytree/library/verbs";

import type { MergedTwin } from "./merge.js";

const inputs = {
  node: { kind: "text", word: 0, describe: "the node to list twins in: a folder under packages/" },
  "no-describe": { kind: "switch", describe: "list from the descriptions the library holds, asking the describer for none" },
  steps: { kind: "switch", describe: "list from the steps pass: pairs of functions sharing a step of rare names and literals, with no describer and no library description" },
  "min-weight": { kind: "text", describe: "with --steps, the least shared weight a pair lists at (default 20)", optional: true },
  "min-overlap": { kind: "text", describe: "with --steps, the least weighted overlap a pair lists at, 0 to 1 (default 0.7)", optional: true },
  json: { kind: "switch", describe: "answer as JSON" },
} as const;

const place = (fn: { file: string; line: number; name: string }): string => `${fn.file}:${fn.line} ${fn.name}`;

const pairLine = ({ similarity, pass, found, a, b, step }: MergedTwin): string =>
  [similarity === undefined ? "-" : similarity.toFixed(3), pass, found.length === 0 ? "-" : found.join("+"), place(a), place(b), ...(step ? [step.stepA.code.replace(/\s+/g, " ").slice(0, 120)] : [])].join("  ");

async function setting(name: string, given: string | undefined): Promise<number | undefined> {
  if (given === undefined) return undefined;
  const value = Number(given);
  if (Number.isNaN(value)) {
    const { VerbRefusal } = await import("@storytree/library/verbs");
    throw new VerbRefusal(`--${name} takes a number, not "${given}".`, { misuse: true });
  }
  return value;
}

async function stepsAnswer(node: string, nodeFolder: string, minWeight: string | undefined, minOverlap: string | undefined, json: boolean): Promise<{ text: string }> {
  const { readNodeSteps, stepTwins } = await import("./steps.js");
  const found = await readNodeSteps(nodeFolder, node);
  const pairs = stepTwins(found, { minWeight: await setting("min-weight", minWeight), minOverlap: await setting("min-overlap", minOverlap) });
  if (json) {
    return { text: JSON.stringify({ node, functions: found.functions.length, steps: found.steps.length, pairs: pairs.map(({ a, b, weight, overlap, shared, stepA, stepB }) => ({ a: place(a), b: place(b), weight, overlap, shared, stepA, stepB })) }, null, 2) };
  }
  const head = `${node}: ${found.functions.length} functions, ${found.steps.length} steps, ${pairs.length} pairs`;
  const lines = pairs.map(({ a, b, weight, overlap, stepA }) => `${weight.toFixed(1)}  ${overlap.toFixed(2)}  ${place(a)}  ${place(b)}  ${stepA.code.replace(/\s+/g, " ").slice(0, 120)}`);
  return { text: [head, ...lines].join("\n") };
}

const twins: Verb<typeof inputs, VerbContext> = {
  command: {
    family: "twins",
    name: "twins",
    summary: "functions inside one node that do the same job, found by what they are described to do, by their shape and by their name",
    usage: "twins <node> [--no-describe] [--steps [--min-weight <n>] [--min-overlap <n>]] [--json]",
  },
  tool: { absent: "the twin list is read from the command line" },
  inputs,
  async act(input, context) {
    const nodeFolder = path.join(context.folder, "packages", input.node);
    if (!(await stat(nodeFolder).then((found) => found.isDirectory(), () => false))) {
      const { VerbRefusal } = await import("@storytree/library/verbs");
      throw new VerbRefusal(`${input.node} is not a folder under packages/ here.`, { misuse: true });
    }
    if (input.steps) return stepsAnswer(input.node, nodeFolder, input["min-weight"], input["min-overlap"], input.json);
    const [{ readNodeFunctions }, { describeFunctions }, { claudeDescriber }, { twinList }, { readNodeSteps, stepTwins }, { mergeTwins }] = await Promise.all([import("./functions.js"), import("./describe.js"), import("./claude-describer.js"), import("./twins.js"), import("./steps.js"), import("./merge.js")]);
    const functions = await readNodeFunctions(nodeFolder, input.node);
    const failures = input["no-describe"] ? [] : (await describeFunctions(context.library, functions, claudeDescriber())).failures;
    const described = await context.library.functionDescriptions([...new Set(functions.map(({ hash }) => hash))]);
    const texts = [...new Set([...described.values()].map(({ description }) => description))];
    const embedded = texts.length === 0 ? [] : await context.library.embedTexts(texts);
    const vectors = new Map(texts.map((text, index) => [text, embedded[index]!] as const));
    const pairs = mergeTwins(twinList(functions, ({ hash }) => vectors.get(described.get(hash)?.description ?? "")), stepTwins(await readNodeSteps(nodeFolder, input.node)));
    const counts = { functions: functions.length, described: functions.filter(({ hash }) => described.has(hash)).length };
    if (input.json) {
      return { text: JSON.stringify({ node: input.node, ...counts, failures, pairs: pairs.map(({ a, b, pass, similarity, found, step }) => ({ a: place(a), b: place(b), pass, similarity, found, ...step })) }, null, 2) };
    }
    const head = `${input.node}: ${counts.functions} functions, ${counts.described} described, ${counts.functions - counts.described} without a description, ${pairs.length} pairs`;
    return { text: [head, ...failures.map((failure) => `describe failed: ${failure}`), ...pairs.map(pairLine)].join("\n") };
  },
};

export const TWIN_FAMILIES: readonly VerbFamily[] = [
  { name: "twins", summary: "functions inside one node that do the same job: by description, shape and name", order: 18, verbs: [], bare: twins as Verb<VerbInputs, VerbContext> },
];
