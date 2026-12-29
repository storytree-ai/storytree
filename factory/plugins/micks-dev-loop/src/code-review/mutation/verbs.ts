import { isAbsolute, relative, resolve, sep } from "node:path";

import { verb, VerbRefusal } from "@storytree/library/verbs";

import { server, type QualityVerbContext } from "../verb-parts.js";

const killVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "kill", summary: "plant a break in a copy of the change's checkout (a mutation survivor hit's own, or for any hit, or an increment before any review, the one --file, --from and --to name), run one test file (with --name, only its top-level test of that title) with nothing broken and with the break planted, and save the run with the hit or the increment: red when a test that passed unbroken fails or hangs planted", usage: "quality kill <hit | increment> <test file> [--name <title>] [--checkout <folder>] [--file <production file, workflow file or shell script> --from <text> --to <text>]" },
  tool: { absent: "a test writer runs it from a terminal against its own test file; no tool part serves it on the MCP server" },
  writes: true,
  inputs: {
    hit: { kind: "text", word: 0, describe: "the number of a hit, or the id of an increment to kill before any review, with --file, --from and --to" },
    test: { kind: "text", word: 1, describe: "the test file to run, as a path from the checkout's root" },
    name: { kind: "text", optional: true, describe: "the title of the one top-level test of the test file to run; every test of the file unless given" },
    checkout: { kind: "text", optional: true, describe: "the change's checkout; the worktree its increment was claimed in unless given. It must be given when that worktree's change does not hold the test file (neither changes it nor has it untracked), as for a test file the change leaves alone" },
    file: { kind: "text", optional: true, describe: "the file to break, as a path from the checkout's root: production code, or a git-tracked workflow file (.github/workflows/*.yml or *.yaml) or shell script (*.sh, no test file or test support); with --from and --to, kills any hit, or an increment, with that break" },
    from: { kind: "text", optional: true, describe: "the text to replace, found exactly once in --file" },
    to: { kind: "text", optional: true, describe: "the text to put in its place, different from --from" },
  },
  async act({ hit: word, test, name, checkout, file, from, to }, context: QualityVerbContext) {
    const hit = Number(word);
    const of = Number.isInteger(hit) && hit > 0 ? hit : word;
    if (typeof of === "string" && (await context.library.get(of))?.type !== "increment") throw new VerbRefusal(`"${word}" is no hit number, and ${context.project} holds no increment of that id`, { misuse: true });
    if ((file === undefined) !== (from === undefined) || (file === undefined) !== (to === undefined)) throw new VerbRefusal("give all of --file, --from and --to, or none of them", { misuse: true });
    const given = file === undefined || from === undefined || to === undefined ? undefined : { file, from, to };
    const { changeFolder, factoryHalf, incrementOf, killRun, killText, MUTATION_SURVIVOR, openLedger } = await import("../index.js");
    let folder = context.folder;
    let fallback: string | undefined;
    if (checkout !== undefined) {
      folder = resolve(context.folder, checkout);
      const callerTest = resolve(context.folder, test);
      const inside = relative(folder, callerTest);
      if (!isAbsolute(test) && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)) test = callerTest;
    } else {
      const change = typeof of === "string" ? of : (await (await openLedger(server(context))).listed(context.project, given === undefined ? { check: MUTATION_SURVIVOR } : {})).hits.find((one) => one.id === of)?.change;
      if (change !== undefined) {
        const increment = incrementOf(change);
        if (context.claims !== undefined) {
          folder = changeFolder(context.folder, (await context.claims()).find((claim) => claim.increment === increment)?.branch, increment);
        }
        fallback = factoryHalf((await import("@storytree/project-and-caller")).factoryFolder().folder, increment, [folder]);
      }
    }
    return { text: killText(await killRun(server(context), context.project, of, test, folder, { ...(fallback === undefined ? {} : { fallback }), ...(given === undefined ? {} : { break: given }), ...(name === undefined ? {} : { name }), ...(checkout === undefined ? { defaultCheckout: true } : {}) })) };
  },
});

export const mutationVerbs = [killVerb];
