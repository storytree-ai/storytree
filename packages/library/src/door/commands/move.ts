import { heldSaid, movePlanContracts } from "../../work/index.js";
import { verb, VerbRefusal } from "../../verbs/verb.js";
import { needed, NOT_A_TOOL, type LibraryVerbContext } from "./inputs.js";

export const move = verb({
  command: { family: "library", name: "move", summary: "move contracts to one capability or edge in one write, pending on the increment you hold, each taking the next free number in the order given", usage: "library move <contract> [<contract> …] --capability <id> | --edge <id>" },
  tool: NOT_A_TOOL,
  writes: true,
  inputs: {
    "<contract>": { kind: "text", word: 0, many: true, optional: true, describe: "the contracts to move" },
    capability: { kind: "text", optional: true, describe: "the capability they move to" },
    edge: { kind: "text", optional: true, describe: "the edge they move to" },
  },
  async act({ "<contract>": contracts, capability, edge }, context: LibraryVerbContext) {
    needed(contracts[0], "the contract's id");
    if ((capability === undefined) === (edge === undefined)) throw new VerbRefusal("library move takes one of --capability <id> or --edge <id>", { misuse: true });
    const to = capability === undefined ? { edge: edge! } : { capability };
    const numbers = capability === undefined ? {} : { testedNumbers: [...(await context.testedNumbers(capability)).tested] };
    const moved = await movePlanContracts(context.library, await context.claims(), context.session, contracts, to, { ...context.writer!, ...numbers });
    if (moved === undefined) throw new VerbRefusal("library move only pends on an increment this session holds on a branch, and it holds none: move each contract with library edit");
    if ("refused" in moved) throw new VerbRefusal(moved.refused);
    const lines = moved.results.map((result, at) => {
      const said = "plannedHere" in result
        ? "not moved: it was planned on this increment, so move it with library edit"
        : ((result.pending as { after: { title?: string } }).after.title ?? "keeps its number");
      return `  ${contracts[at]}  ${said}`;
    });
    return {
      text: [`Your move is ${heldSaid(moved.held)}`, ...lines, "Rename the tests of each renumbered contract to its new number: a test's number is what credits its contract."].join("\n"),
      next: [{ command: `library read ${moved.held}`, why: "see its pending changes" }],
    };
  },
});
