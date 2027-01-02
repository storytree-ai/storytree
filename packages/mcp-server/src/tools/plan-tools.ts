import { ANCHOR_ID, anchorGaps, CONTRACT_DEFINITION, CONTRACT_PROOFS, CONTRACT_PLACEMENT, LONG_CONTRACT_TITLE as LONG_CONTRACT, STORE_LINK_DIRECTIONS, type AnnotatedTree, type StoreLink, type Library, type SurveyedPart } from "@storytree/library";
import { z } from "zod";

import { bareSaid, libraryNamed } from "@storytree/library/commands";
import { inProject, VerbRefusal } from "@storytree/library/verbs";
import { unimportedPackages, unimportedSentence } from "@storytree/app-setup/project";
import { elsewhereSaid, type MapNode } from "@storytree/map";
import { readMap } from "@storytree/map/read";
import { codeSurveyReader, drawsItself, storyTests, SURVEYED_LANGUAGES, testedNumbers as testedNumbersIn, untestedContracts } from "@storytree/map/code-survey";
import { importsOf, machineOf, storytreeHome } from "@storytree/project-and-caller";
import { readClaims } from "@storytree/session-management";
import { workRecords } from "@storytree/work-records";
import { editPlanRecord, heldIncrement, heldPending, heldSaid, holdNewPlan, holdPlanChange, listedNotice, refuseHeldPlanWrite, renumberedSaid, waitingRecord } from "@storytree/work-records/commands";
import type { Answer, Call, Define, ToolHost } from "./server.js";
import { anchorLine, DAY, planAnswer, type Proof } from "./plan-view.js";
import { quoted } from "./text.js";
import { incrementFields, overtakesGiven, overtakesInput } from "./work-tools.js";

export { planAnswer, PLAN_BUDGET, type PlanReading } from "./plan-view.js";

const NAMED_STRAYS = 3;
const title = z.string().min(1).describe("What it is called: a short name");
const description = z.string().min(1).optional().describe("What it is for, at the length a reader needs");
const audience = z
  .string()
  .min(1)
  .optional()
  .describe("The anchor's audience: who the project is for, named as a group they would recognise themselves in (ADR-1085 D1); only the project names one (ADR-1096)");
const intent = z.string().min(1).describe("What the arc exists to deliver, in a sentence");
const endState = z.string().min(1).describe("What closed looks like: the condition under which it is delivered");
const parent = z.string().min(1).optional().describe("A capability's parent: the id of the capability of its story it sits inside, whose code holds a folder with its own entry file or a nested package for it");
const id = (what: string) => z.string().min(1).describe(`The id of the ${what}, as the plan shows it`);
const covers = z
  .array(z.string().min(1))
  .min(1)
  .optional()
  .describe("On an imported story whose code storytree cannot read only, and required there: the folders and files of its imported project this capability covers, each from the imported folder (a folder covers everything under it); none may overlap another capability's of the story");
const storeLinks = z
  .array(
    z.object({
      store: z.string().min(1).describe("The store's address, which is how the map tells one store from another (ADR-1347 D3): medium://host/database, with no credentials or port (postgres://db/shop, redis://cache), the host the repository's compose service for the store when it has one, else the host its connection setting names. Name one database the same way in every link, from every capability and every mapping run, or it draws as two stores; read the capabilities' existing links first and reuse an address they already give it"),
      table: z.string().min(1).describe("The table its code sends statements to"),
      direction: z.enum(STORE_LINK_DIRECTIONS).describe("What those statements do to it: read, write, both (an UPDATE or DELETE) or unknown"),
      cites: z.array(z.string().min(1)).min(1).describe("Each file and line that sends one, as file:line from the imported folder"),
    }),
  )
  .min(1)
  .optional()
  .describe("A capability's store links, replacing them (ADR-1333). Read them as a person would: start a throwaway copy of the store with its statement log on (never turn it on in the user's own store without asking), its schema built however the repository builds it (a compose service, a setup script, its tests' own fixtures, migrations wherever they live), point the repository's connection setting at it, run its tests, and parse which statements the run sent to which tables. Read the code that sends them: a shared layer (a data-access module, an ORM, a wrapper) is evidence, never credited. Credit each table to the capability whose code sends the statement, never the test that ran it, each cited by file and line; the tests' own statements and the schema's setup draw none. These links are all the map draws a store from: a store no capability links is not drawn. Where two or more capabilities meet through a table with no module between them (each sends its own statements, none imports the other's access), record their links as above and queue an increment in this project's plan (queue_increment) to refactor that access behind a proper interface, a module the parts import, so the capability graph, drawn from the code's imports, shows the dependency once it lands (ADR-1347 D5); hide none of them for clutter. Write nothing into the repository: the refactor is ordinary planned work.");

const provedBy = z
  .array(z.string().min(1))
  .min(1)
  .optional()
  .describe("The existing tests that prove it when they carry no contract number, as an imported repository's own: each a pytest node id (tests/test_api.py::TestAuth::test_login; a file or a class names every test it holds) or another runner's test or suite title");

type StoredProof = NonNullable<Parameters<Library["addContract"]>[0]["proof"]>;

const proof = z
  .object({
    by: z.enum(CONTRACT_PROOFS).describe("test-criterion when a test can see the answer (a stored record, a returned value, a refusal, a state change); agentic-user-acceptance-testing only when a user sees or does something on screen and no plain test can judge it; observability-as-proof only when real machines doing real work alone can show it (a route between machines, a shared server, a scheduled job), proved by a recent live reading (ADR-1345)"),
    reason: z.string().min(1).describe("Why, in a line"),
    freshness: z.string().min(1).optional().describe("observability-as-proof only, and required there: how old its newest live reading may be, in whole hours or days, as 36h or 2d"),
    watcher: z.string().min(1).optional().describe("observability-as-proof only, and required there: the watcher that records its readings, as the Mint box's activity watcher"),
  })
  .optional()
  .describe("How the contract is proved, with a one-line reason (ADR-1294)");

const folders = z
  .array(z.string().min(1))
  .optional()
  .describe("The folders a story's code lives in when it is not in packages/<story>/, each from the project's top (. for the top itself), so its numbered tests there are credited to it");

const founding = z
  .object({
    title: z.string().min(1).describe("The one choice that shapes it, as a short title"),
    text: z.string().min(1).describe("What it is for, and why that choice"),
  })
  .describe("Its founding decision, the first book on its shelf: an object of a title, the one choice that shapes it as a short title, and a text, what it is for and why that choice");

export function registerPlanTools(define: Define): void {
  planArcTool(define);
  planStoryTool(define);
  planCapabilityTool(define);
  planContractTool(define);
  planEdgeTool(define);
  editPlanTool(define);
  retireFromPlanTool(define);
  markBuiltTool(define);
  showPlanTool(define);
}

function planArcTool(define: Define): void {
  define(
    "plan_arc",
    "Plan an arc: an initiative that grows one or more stories. Stories it lists must already be planned; it may list none.",
    z.object({
      title,
      description,
      intent,
      end_state: endState,
      stories: z.array(z.string().min(1)).optional().describe("The ids of the stories it grows"),
    }),
    async ({ title: name, description: about, intent: aim, end_state: end, stories }, { library, writer }) => {
      const arc = await workRecords(library).createArc({ title: name, intent: aim, endState: end, ...optional({ description: about, stories }) }, writer);
      return { text: `Planned arc ${quoted(name)} (${arc.id}).`, data: { id: arc.id } };
    },
    { writes: true },
  );
}

function planStoryTool(define: Define): void {
  define(
    "plan_story",
    "Plan a story: it owns one responsibility that you can state in one plain sentence, it has one reason to change, and every capability inside it serves that sentence and actually works with the others. It is one package of its own, with its founding decision: what it is for, and the one choice that shapes it. Plan its capabilities next. A story is never a task: a task or ticket is an increment, with contracts on the capabilities it changes. On an existing codebase, call import_project first: each package it declares becomes an imported story, and this refuses while the project's folder declares packages none of which has a story; after it, plan a story only for a new package built on them. Never move or restructure a user's code to fit storytree: a flat repository imports as it stands, as one imported story.",
    z.object({ title, description, folders, founding }),
    async ({ title: name, description: about, folders: held, founding: decision }, { library, writer, folder }) => {
      const unimported = await unimportedPackages(folder, library);
      if (unimported.length > 0) {
        return {
          text: `Not planned: ${unimportedSentence(unimported)} Call import_project with this project's folder first: each package it declares becomes an imported story, since a story is one package, and a flat repository with one manifest at its top is one story, imported in place: never move its code to fit storytree. Then plan a story only for a new package built on them; the work itself, such as a task, is an increment, with contracts on the capabilities it changes.`,
          refused: true,
          data: { unimported: unimported.map((one) => one.title) },
        };
      }
      const story = await library.addStory({ title: name, ...optional({ description: about, folders: held }) }, writer);
      const book = await library.recordDecision({ ...decision, status: "accepted", frontCoverOf: story.id }, writer);
      return {
        text: `Planned story ${quoted(name)} (${story.id}), founded on ${quoted(decision.title)} (${book.id}). Plan its capabilities next.`,
        data: { id: story.id, founding: book.id },
      };
    },
    { writes: true },
  );
}

function planCapabilityTool(define: Define): void {
  define(
    "plan_capability",
    "Plan a capability: one part that makes a story work, with its founding decision: what it is for, and the one choice that shapes it. A title without a number is given the story's next free one; a free number the plan names may be given in the title (`11 · …`) and is kept, while one another live capability of the story carries is refused, naming that one and the next free number. Claim it before you build it. On an imported story storytree draws the capabilities from its code's imports, so this is refused there, naming the capability that holds the files you gave: name and describe it with edit_plan. Only on code storytree cannot read do you map a capability by reading it, drawn as its own territory: give the folders and files it covers; one overlapping another of the story's is refused, naming that one, so correct it with edit_plan rather than adding another.",
    z.object({
      story: id("story it belongs to"),
      title,
      description,
      depends_on: z.array(z.string().min(1)).optional().describe("The ids of capabilities it needs first"),
      parent,
      covers,
      founding,
    }),
    async ({ story, title: name, description: about, depends_on: dependsOn, parent: inside, covers: paths, founding: decision }, call) => {
      const { library, writer } = call;
      const drawn = await drawnBy(call, story);
      if (drawn !== undefined) return { text: `Not planned: storytree draws ${drawn.said} capabilities from its code's imports, and the agent does not add, merge, split or redraw them. ${holdingSaid(drawn, paths ?? [])}`, refused: true };
      const levels = inside === undefined ? {} : { levels: await levelsBehind(call, inside, heldIncrement(await claimsOf(call), call.caller.session)) };
      const capability = await library.addCapability({ title: name, story, ...optional({ description: about, dependsOn, parent: inside, covers: paths }) }, { ...writer, ...levels, pending: await heldPending(library, await claimsOf(call), call.caller.session) });
      const book = await library.recordDecision({ ...decision, status: "accepted", frontCoverOf: capability.id }, writer);
      return {
        text: `Planned capability ${quoted(name)} (${capability.id}), founded on ${quoted(decision.title)} (${book.id}). Plan its contracts, then claim it before you build it.`,
        data: { id: capability.id, founding: book.id },
      };
    },
    { writes: true },
  );
}

function planContractTool(define: Define): void {
  define(
    "plan_contract",
    `Plan a contract: one testable guarantee a capability makes. ${CONTRACT_PLACEMENT} Leave its number off the title: it is given the capability's next free one, past the numbers its contracts and its story package's numbered tests carry, even a test no contract carries yet, since that test may prove another contract; the reply names those tests, so when this contract is the one a test proves you give that number in the title. It also counts the capability's other contracts no numbered test carries yet, planned but not built, which the focus tool lists: build one of those rather than plan it again. It names a test numbered for one that sits in another story's package, which credits that package's story, not this one. A number another contract of the capability carries is refused. Write its test, see it fail, and report it red. On an imported story, as you name or map each capability, plan a contract for what each of its existing tests checks, naming that test in proved_by and no number in its title: the repository's own tests then prove their contracts as they stand, so never rename or edit them.`,
    z.object({
      capability: id("capability it belongs to").optional(),
      edge: id("edge it belongs to instead, a link inside one story: a loose contract, even one line, on how one capability depends on the other, numbered from the dependent capability").optional(),
      title,
      description,
      proved_by: provedBy,
      proof,
      increment: id("open increment that makes it true: the contract joins its links, so selecting its arc rings the gate of the part or edge it pins").optional(),
    }),
    async ({ capability, edge, title: name, description: about, proved_by: proved, proof: how, increment }, call) => {
      if ((capability === undefined) === (edge === undefined)) return { text: "Give the capability the contract belongs to, or the edge: one of them.", refused: true };
      const held = await refuseHeldPlanWrite(call.library, await claimsOf(call), call.caller.session, (capability ?? edge)!);
      if (held !== undefined) return { text: held, refused: true };
      const work = increment === undefined ? undefined : await call.library.get(increment);
      if (increment !== undefined && (work?.type !== "increment" || (work.fields as { status?: string }).status === "closed")) {
        return { text: `${increment} is not an open increment${work === null ? inProject(call.library.name) : ""}, so no contract was planned: give the open increment that makes it true, or none.`, refused: true };
      }
      const linked = async (contract: string): Promise<string> => {
        if (increment === undefined) return "";
        await workRecords(call.library).editIncrement(increment, (stored) => ({ links: [...new Set([...(stored.links ?? []), contract])] }), call.writer);
        return ` It joins ${increment}'s links, so selecting that increment's arc rings its gate.`;
      };
      const tree = await call.library.projectTree();
      if (edge !== undefined) {
        const claims = await claimsOf(call);
        const waiting = await waitingRecord(call.library, claims, call.caller.session, edge);
        const from = (waiting?.change.after["from"] as string | undefined) ?? tree.stories.flatMap((story) => story.edges ?? []).find((one) => one.id === edge)?.from;
        const tested = from === undefined ? [] : await testedNumbers(call, from, tree);
        const fields = { title: name, edge, ...optional({ description: about, provedBy: proved, proof: how as StoredProof | undefined }) };
        const writer = { ...call.writer, testedNumbers: tested };
        const held = await holdNewPlan(call.library, claims, call.caller.session, { type: "contract", fields }, writer);
        const contract = held === undefined ? await call.library.addContract(fields, writer) : { id: held.pending.record, fields: held.pending.after as { title: string } };
        const number = /^(\d+\.\d+) · /.exec(contract.fields.title)?.[1];
        const naming = number === undefined ? " A test named in its proved_by proves it" : ` A test titled "${number} · …", or named in proved_by, proves it`;
        const unlinked = increment === undefined || held === undefined ? "" : ` It does not join ${increment}'s links: it is listed with its link on ${held.held}.`;
        const placed = held === undefined ? await linked(contract.id) : ` It waits with its link: it is ${heldSaid(held.held)}${unlinked}`;
        return { text: `Planned contract ${quoted(contract.fields.title)} (${contract.id}) on edge ${edge}.${naming} under \`storytree health local\`.${placed}`, data: { id: contract.id } };
      }
      const owner = capability!;
      const tested = await testedNumbers(call, owner, tree);
      const contract = await call.library.addContract({ title: name, capability: owner, ...optional({ description: about, provedBy: proved, proof: how as StoredProof | undefined }) }, { ...call.writer, testedNumbers: tested });
      const joined = await linked(contract.id);
      const orphans = await orphanTests(call, owner, contract.fields.title, tested);
      const named = orphans.length === 0 ? "" : ` Numbered ${orphans.length === 1 ? `test ${orphans[0]} has` : `tests ${orphans.slice(0, -1).join(", ")} and ${orphans.at(-1)} have`} no contract: if this contract is the one ${orphans.length === 1 ? "it proves" : "one proves"}, give it that number with edit_plan.`;
      const untested = untestedContracts(tree, owner, tested);
      const one = untested.length === 1;
      const open = untested.length === 0 ? "" : ` ${untested.length} other ${one ? "contract" : "contracts"} of this capability ${one ? "has" : "have"} no test yet. If this one repeats ${one ? "it" : "any of them"}, retire it and build that one (list ${one ? "it" : "them"} with \`focus\`, select "cap:${owner}", down 1, kind contract).`;
      const elsewhere = await testsElsewhere(call, owner, untested);
      const stray = Object.values(elsewhere).reduce((sum, tests) => sum + tests.length, 0);
      const crowded = stray > NAMED_STRAYS;
      const strays = crowded
        ? ` ${stray} tests numbered for ${Object.keys(elsewhere).length} of these contracts sit in other stories' packages, which do not credit them; list each with \`focus\`.`
        : Object.entries(elsewhere).map(([title, tests]) => ` ${quoted(title)}: ${tests.map(elsewhereSaid).join("; ")}.`).join("");
      const long = contract.fields.title.length > LONG_CONTRACT;
      const advice = long ? ` Its title runs past ${LONG_CONTRACT} characters, which often means more than one contract: ${CONTRACT_DEFINITION} Split it with edit_plan and plan_contract if so.` : "";
      const build = proved === undefined
        ? " Write its test, see it fail, and report it red."
        : ` ${proved.length === 1 ? proved[0] : `${proved.slice(0, -1).join(", ")} and ${proved.at(-1)}`} already ${proved.length === 1 ? "exists" : "exist"}, so write no test for it: ${proved.length === 1 ? "its result credits" : "their results credit"} it at the project's next test run, \`storytree health local\` in your shell.`;
      return { text: `Planned contract ${quoted(contract.fields.title)} (${contract.id}).${joined}${named}${open}${strays}${advice}${build}`, data: { id: contract.id, orphans, untested, long, ...(strays === "" || crowded ? {} : { elsewhere }) } };
    },
    { writes: true },
  );
}

function planEdgeTool(define: Define): void {
  define(
    "plan_edge",
    "Plan an edge: a link inside one story, where one capability depends on another of the same story, as a record that holds its own contracts (ADR-1282): plan_contract with edge then adds a loose contract, even one line, on how the one depends on the other, apart from either capability's own. A capability's depends_on lists it like any other link. A link between two stories is no edge: give it as the capability's depends_on.",
    z.object({
      from: id("capability that depends on the other"),
      to: id("capability it depends on, of the same story"),
      description: z.string().min(1).optional().describe("A sentence on what passes between them"),
    }),
    async ({ from, to, description: about }, call) => {
      const { library, writer } = call;
      const tree = await library.projectTree();
      const linkIn = (read: AnnotatedTree) => read.stories.flatMap((story) => story.edges ?? []).find((edge) => edge.from === from && edge.to === to);
      const pendingOf = heldIncrement(await claimsOf(call), call.caller.session);
      const live = linkIn(tree);
      const there = live ?? linkIn(await library.projectTree({ pendingOf }));
      if (there !== undefined) {
        let described = "";
        if (about !== undefined) {
          const done = await editPlanRecord(library, await claimsOf(call), call.caller.session, { type: "edge", id: there.id, fields: { description: about } }, writer);
          if (done === null) return { text: `Nothing${inProject(library.name)} has the id ${there.id} any more.`, refused: true };
          if ("refused" in done) return { text: done.refused, refused: true };
          described = ` Its new description is ${"held" in done ? heldSaid(done.held) : "live now."}`;
        }
        const titled = (id: string): string => quoted(capabilityTitle(tree, id) ?? id);
        const waits = live === undefined ? ` The link waits on increment ${pendingOf} until its branch merges.` : "";
        return { text: `${titled(from)} already depends on ${titled(to)} through edge ${there.id}, which holds the link's contracts. Plan them with plan_contract and edge ${there.id}.${waits}${described}`, data: { id: there.id } };
      }
      const drawn = await drawnBy(call, tree.stories.find((story) => story.capabilities.some((part) => part.id === from))?.id);
      if (drawn !== undefined) return { text: `Not planned: storytree draws ${drawn.said} links from its code's imports, so a link is there exactly when one capability's files import another's.`, refused: true };
      const fields = { from, to, ...optional({ description: about }) };
      const held = await holdNewPlan(library, await claimsOf(call), call.caller.session, { type: "edge", fields }, writer);
      if (held !== undefined) {
        const id = held.pending.record;
        return { text: `Planned edge ${id}: ${from} depends on ${to}. It waits: it is ${heldSaid(held.held)} Plan its contracts with plan_contract and edge ${id}.`, data: { id } };
      }
      const edge = await library.addEdge(fields, { ...writer, pending: await heldPending(library, await claimsOf(call), call.caller.session) });
      return { text: `Planned edge ${edge.id}: ${from} depends on ${to}. Plan its contracts with plan_contract and edge ${edge.id}.`, data: { id: edge.id } };
    },
    { writes: true },
  );
}

function editPlanTool(define: Define): void {
  define(
    "edit_plan",
    `Correct an arc, story, capability, contract or increment in place, or the project's anchor (id ${ANCHOR_ID}: what it is, and its audience, who it is for): change only the fields you give. An increment's queue-time capabilities prediction is corrected here; the taking session claims what it actually needs, including capabilities discovered mid-work (ADR-1528 D3), and its objective and body, its breakdown, are rewritten here. While you hold an increment claimed on a branch, a change to a story, capability or contract planned before it waits on the increment as a pending change until its branch merges, and the live plan is unchanged (ADR-0966); one claimed on no branch or the main line has none to merge, so its changes are live; one it planned changes at once, and so does one given live: true, with the increment's claim kept.`,
    z.object({
      id: id(`arc, story, capability, contract or increment to correct, or ${ANCHOR_ID} for the project's anchor`),
      what: z.string().min(1).optional().describe("The project's anchor: what it is, in a few words (\"a software factory\")"),
      audience,
      title: title.optional(),
      description,
      story: z.string().min(1).optional().describe("A capability's story, to move it"),
      capability: z.string().min(1).optional().describe("A contract's capability, to move it: with no title given, a contract with no number, or with another capability's, takes this one's next free number, which the reply names"),
      edge: z.string().min(1).optional().describe("A contract's edge, to move it onto that link inside its story"),
      depends_on: z.array(z.string().min(1)).optional().describe("A capability's dependencies, replacing them"),
      parent: parent.describe("A capability's parent: the id of the capability of its story it sits inside, whose code holds a folder with its own entry file or a nested package for it, or \"none\" to clear it, making it a top capability of its story"),
      covers: covers.describe("The folders and files of a capability you mapped on code storytree cannot read, replacing them"),
      folders: folders.describe("The folders a story's code lives in when it is not in packages/<story>/, replacing them"),
      store_links: storeLinks,
      proved_by: provedBy.describe("A contract's existing tests that prove it, replacing them"),
      proof: proof.describe("How a contract is proved, with a one-line reason (ADR-1294), replacing it"),
      stories: z.array(z.string().min(1)).optional().describe("An arc's stories, replacing them"),
      intent: intent.optional(),
      end_state: endState.optional(),
      priority: z
        .union([z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), z.literal("none")])
        .optional()
        .describe("An arc's priority: a whole number, 1 first, or \"none\" to clear it; an arc with none comes after every arc that has one (ADR-0963)"),
      rules: z.string().min(1).optional().describe("An arc's or an increment's rules, replacing them: what every agent on its work keeps, an increment's beside its arc's, or \"none\" to clear them"),
      leaves_out: z.array(z.string().min(1)).optional().describe("The default rules of an agent role an increment leaves out, replacing those it had; an empty list leaves it leaving out none"),
      objective: z.string().min(1).optional().describe("What an increment delivers, in a sentence"),
      body: z.string().min(1).optional().describe("An increment's body, replacing it: how the work breaks down"),
      append_body: z.string().min(1).optional().describe("An increment's body is added to: the text goes after its stored body, the library applying it"),
      capabilities: z.array(z.string().min(1)).optional().describe("An increment's capabilities, replacing them: the ones it changes, and nothing else"),
      none_needed: z.string().min(1).optional().describe("An increment's explicit none-needed reason, replacing it, or \"none\" to clear it"),
      links: z.array(z.string().min(1)).optional().describe("An increment's links, replacing them: its stories, notes or decisions, and the contracts it makes true"),
      remedies: z.array(z.string().min(1)).optional().describe("The friction an increment remedies, replacing those it had; an empty list leaves it remedying nothing"),
      overtakes: overtakesInput.optional().describe("The earlier increments an increment overtakes, replacing those it had; an empty list clears them"),
      machine: z.string().min(1).optional().describe("The one machine that can take an increment, by the short name Machines knows it by, \"cloud\" for work only a cloud container can prove (no dispatcher takes it), or \"none\" to clear it, so any machine can"),
      estimate_hours: z.union([z.number().positive(), z.literal("none")]).optional().describe("The hours an increment's claim should be held, a positive number, which the watcher's time limit uses instead of the default, or \"none\" to clear it"),
      escape: z
        .union([z.object({ caused_by: z.string().min(1).describe("The pull request (#123) or increment that caused it"), commit: z.string().min(1).optional().describe("A pull request's merge commit, required with one, since pull-request numbers restarted at #2 on 2026-10-26"), story: z.string().min(1).describe("The story it hit") }), z.literal("none")])
        .optional()
        .describe("The escape an increment fixes, a defect that reached main: the change that caused it and the story it hit, or \"none\" to clear it"),
      live: z.boolean().optional().describe("While you hold an increment, make this change to a story, capability or contract live instead of pending, keeping the increment's claim: for a correction the increment does not change"),
    }),
    async ({ id: target, live, ...changes }, call) => editPlan(target, changes, call, live === true),
    { writes: true },
  );
}

function retireFromPlanTool(define: Define): void {
  define(
    "retire_from_plan",
    "Retire a capability, a contract or an edge that is no longer wanted, with the reason: it leaves the plan, and its history keeps it and the reason. While you hold an increment, one planned before it is retired when the increment's branch merges, waiting until then as a pending change (ADR-0966).",
    z.object({ id: id("capability, contract or edge to retire"), reason: z.string().min(1).describe("Why it is retired, in a line") }),
    async ({ id: target, reason }, call) => {
      const { library, writer } = call;
      const waiting = await waitingRecord(library, await claimsOf(call), call.caller.session, target);
      if (waiting !== undefined) {
        const refused = waiting.change.type === "contract" ? await refuseHeldPlanWrite(library, await claimsOf(call), call.caller.session, target) : undefined;
        if (refused !== undefined) return { text: refused, refused: true };
        await workRecords(library).dropPending(waiting.increment, target, reason, writer);
        return { text: `Dropped the waiting ${waiting.change.type} (${target}) from increment ${waiting.increment}: ${reason}.`, data: { id: target } };
      }
      const found = partOf(await library.projectTree(), target);
      if (found === undefined) return { text: `${target} is not a capability, contract or edge${inProject(library.name)}: only those are retired here.`, refused: true };
      const refused = found.kind === "contract" ? await refuseHeldPlanWrite(library, await claimsOf(call), call.caller.session, target) : undefined;
      if (refused !== undefined) return { text: refused, refused: true };
      const held = await holdPlanChange(library, await claimsOf(call), call.caller.session, { record: target, retire: reason }, writer);
      if (held !== undefined) return { text: `Retiring ${found.kind} ${quoted(found.title)} (${target}) is ${heldSaid(held)}`, data: { id: target } };
      await library.retire(target, reason, writer);
      return { text: `Retired ${found.kind} ${quoted(found.title)} (${target}): ${reason}.`, data: { id: target } };
    },
    { writes: true },
  );
}

function markBuiltTool(define: Define): void {
  define(
    "mark_built",
    "Say a capability is built, once you consider it built: it is no longer proposed, and its card's word then comes from what storytree verified, never from your report. Or say it is proposed again (built: false).",
    z.object({ capability: id("capability"), built: z.boolean().describe("true when it is built, false to make it proposed again") }),
    async ({ capability, built }, { library, writer }) => {
      const done = await library.setProposed(capability, !built, writer);
      if (done === null) return { text: `${capability} is not a capability${inProject(library.name)}.`, refused: true };
      return {
        text: built ? `Capability ${quoted(done.fields.title)} (${capability}) is no longer proposed. Its word now comes from what storytree verified.` : `Capability ${quoted(done.fields.title)} (${capability}) is proposed again.`,
        data: { id: capability },
      };
    },
    { writes: true },
  );
}

function showPlanTool(define: Define): void {
  define(
    "show_plan",
    "See the plan: every story, capability and contract with its health, who holds what, which sessions are about, and the live arcs with those closed yesterday or today. Give closed, or from and to, for only the arcs closed in that window instead. A plan too large to read whole is given as an overview, each story and arc counted: give id for one story, capability or arc whole. Give project for the plan of the factory's library or of a project it builds.",
    z.object({
      id: z.string().optional().describe("A story's, a capability's or an arc's id: that part of the plan whole, instead of the whole plan"),
      closed: z.enum(["today", "yesterday", "week"]).optional().describe("Only the arcs closed today, yesterday or this week (the last seven days)"),
      from: z.string().regex(DAY).optional().describe("Only the arcs closed from this day (YYYY-MM-DD), with to"),
      to: z.string().regex(DAY).optional().describe("Only the arcs closed up to this day (YYYY-MM-DD), included, with from"),
      project: z.string().optional().describe("Another project's plan instead of this folder's: its factory's, or a project that factory builds"),
    }),
    async ({ project, ...ask }, call) => {
      if (project === undefined || project === call.library.name) return planAnswer(call, ask);
      let library: Library;
      try {
        library = await libraryNamed(call.library, project);
      } catch (error) {
        if (error instanceof VerbRefusal) return { text: error.message, refused: true };
        throw error;
      }
      const answer = await planAnswer({ ...call, library, project: library.name }, ask);
      return answer.refused === true ? answer : { ...answer, text: `project ${library.name}:\n${answer.text}` };
    },
  );
}


interface Changes {
  title?: string | undefined;
  description?: string | undefined;
  story?: string | undefined;
  capability?: string | undefined;
  edge?: string | undefined;
  depends_on?: string[] | undefined;
  parent?: string | undefined;
  covers?: string[] | undefined;
  folders?: string[] | undefined;
  store_links?: StoreLink[] | undefined;
  proved_by?: string[] | undefined;
  proof?: Proof | undefined;
  stories?: string[] | undefined;
  intent?: string | undefined;
  end_state?: string | undefined;
  priority?: number | "none" | undefined;
  rules?: string | undefined;
  leaves_out?: string[] | undefined;
  objective?: string | undefined;
  body?: string | undefined;
  append_body?: string | undefined;
  capabilities?: string[] | undefined;
  none_needed?: string | undefined;
  links?: string[] | undefined;
  remedies?: string[] | undefined;
  overtakes?: z.output<typeof overtakesInput> | undefined;
  machine?: string | undefined;
  estimate_hours?: number | "none" | undefined;
  escape?: { caused_by: string; commit?: string | undefined; story: string } | "none" | undefined;
  what?: string | undefined;
  audience?: string | undefined;
}

const EDITABLE = {
  story: ["title", "description", "folders"],
  capability: ["title", "description", "story", "depends_on", "parent", "covers", "store_links"],
  contract: ["title", "description", "capability", "edge", "proved_by", "proof"],
  edge: ["description"],
  arc: ["title", "description", "stories", "intent", "end_state", "priority", "rules"],
  increment: ["title", "objective", "body", "append_body", "rules", "leaves_out", "capabilities", "none_needed", "links", "remedies", "overtakes", "machine", "estimate_hours", "escape"],
  anchor: ["what", "audience"],
} as const;

async function editPlan(target: string, changes: Changes, call: Call, live = false): Promise<Answer> {
  const { library, writer } = call;
  const waiting = await waitingRecord(library, await claimsOf(call), call.caller.session, target);
  const kind = target === ANCHOR_ID ? "anchor" : (waiting?.change.type ?? kindOf(await library.projectTree(), target) ?? ((await library.get(target))?.type === "increment" ? "increment" : undefined));
  if (kind === undefined) return { text: `Nothing${inProject(library.name)} has the id ${target}; show_plan lists every id.`, refused: true };
  const given = Object.entries(changes).filter(([, value]) => value !== undefined);
  const allowed: readonly string[] = EDITABLE[kind];
  const wrong = given.map(([field]) => field).filter((field) => !allowed.includes(field));
  if (wrong.length > 0) return { text: `A ${kind} has no ${wrong.join(" or ")} to correct; it has ${allowed.join(", ")}.`, refused: true };
  if (given.length === 0) return { text: `Nothing to correct: give the ${kind}'s ${allowed.join(", ")}.`, refused: true };
  if (kind === "anchor") {
    const written = await library.setAnchor(optional({ what: changes.what, audience: changes.audience }), writer);
    if (written === null) return { text: "Not corrected: the account this session uses may not write the project's anchor, so nothing was written. A session on the library's host or the owner's own computer can write it.", refused: true };
    return { text: `Corrected the project's anchor: ${anchorLine(written.fields)}.`, data: { id: target } };
  }
  if (kind === "capability" && (changes.covers !== undefined || changes.depends_on !== undefined || changes.story !== undefined)) {
    const story = ((await library.get(target))?.fields as { story?: string } | undefined)?.story;
    const drawn = await drawnBy(call, story);
    if (drawn !== undefined) return { text: `Not corrected: storytree draws ${drawn.said} capabilities and links from its code's imports, so only a capability's title and description, and the store links you judged, are corrected here; importing the folder again redraws the rest from the code as it stands.`, refused: true };
  }
  const { depends_on: dependsOn, end_state: endState, proved_by: provedBy, store_links: storeLinks, priority, rules, leaves_out: leavesOut, capabilities, none_needed: noneNeeded, machine, estimate_hours: estimateHours, escape, parent, append_body: appendBody, overtakes, ...rest } = changes;
  const own = kind === "increment" ? await incrementFields(target, { capabilities, none_needed: noneNeeded, machine, estimate_hours: estimateHours, escape }, call) : { fields: {} };
  if ("refused" in own) return own.refused;
  const fields = {
    ...optional({ ...rest, appendBody, dependsOn, endState, provedBy, storeLinks }),
    ...(priority === undefined ? {} : { priority: priority === "none" ? undefined : priority }),
    ...(rules === undefined ? {} : { rules: rules === "none" ? undefined : rules }),
    ...(leavesOut === undefined ? {} : { leavesOut: leavesOut.length === 0 ? undefined : leavesOut }),
    ...(overtakes === undefined ? {} : { overtakes: overtakesGiven(overtakes) }),
    ...(parent === undefined ? {} : { parent: parent === "none" ? undefined : parent }),
    ...own.fields,
  };
  const listing = (fields as { capabilities?: string[] }).capabilities;
  const had = kind !== "increment" || listing === undefined ? [] : ((await library.get(target))?.fields as { capabilities?: string[] } | undefined)?.capabilities ?? [];
  const move = kind === "contract" && changes.capability !== undefined && changes.title === undefined ? await movedNumber(target, changes.capability, call, waiting?.change.after) : undefined;
  const nested = kind !== "capability" || parent === "none" ? undefined : parent;
  const levels = nested === undefined ? {} : { levels: await levelsBehind(call, nested, live ? undefined : heldIncrement(await claimsOf(call), call.caller.session)) };
  const stored = await library.get(target);
  const read = stored === null ? {} : { read: kind === "capability" ? { ...stored.fields, dependsOn: await library.dependsOn(target) } : stored.fields };
  const options = { ...writer, ...read, ...(move === undefined ? levels : { testedNumbers: move.tested }) };
  const leaves = kind === "contract" && changes.edge !== undefined ? ((await library.get(target))?.fields as { capability?: string } | undefined)?.capability : undefined;
  const cited = changes.links === undefined ? [] : ((await library.get(target))?.fields as { links?: string[] } | undefined)?.links ?? [];
  const done = await editPlanRecord(library, await claimsOf(call), call.caller.session, { type: kind, id: target, fields, live }, options);
  if (done === null) return { text: `Nothing${inProject(library.name)} has the id ${target} any more.`, refused: true };
  if ("refused" in done) return { text: done.refused, refused: true };
  if ("held" in done) {
    const renumbers = move === undefined ? "" : renumberedSaid(move.title, done.title, true);
    const title = (((await library.get(target))?.fields ?? waiting?.change.after) as { title?: string } | undefined)?.title;
    return { text: `Your change to ${kind} ${title === undefined ? "" : `${quoted(title)} `}(${target}) is ${heldSaid(done.held)}${renumbers}`, data: { id: target } };
  }
  const title = (done.edited.fields as { title: string }).title;
  const to = /^(\d+\.\d+) · /.exec(title)?.[1];
  const renumbered = move === undefined ? "" : renumberedSaid(move.title, title, false);
  const shared = kind === "increment" ? await workRecords(library).openListing((listing ?? []).filter((capability) => !had.includes(capability)), target) : [];
  const placed = kind === "contract" && to !== undefined && (changes.capability !== undefined || changes.edge !== undefined) ? placedSaid(await library.projectTree(), target, to) : "";
  const bare = await bareSaid(library, leaves, "plan_contract");
  const judged = storeLinks === undefined ? "" : ` It carries ${storeLinks.length} store ${storeLinks.length === 1 ? "link" : "links"}, drawn as judged on its stores' panels.`;
  const dropped = cited.filter((link) => !(done.edited.fields as { links?: string[] }).links?.includes(link));
  const told = dropped.length === 0 ? [] : [`links replaced the list and dropped ${dropped.join(", ")}.`];
  return { text: [`Corrected ${kind} ${quoted(title)} (${target})${placed === "" ? "." : `: ${placed}`}${renumbered}${bare}${judged}`, ...told, ...shared.map((other) => `${listedNotice(other)}.`)].join("\n"), data: { id: target } };
}

async function levelsBehind({ library, folder }: Call, parent: string, pendingOf: string | undefined): Promise<string[]> {
  const tree = await library.projectTree({ pendingOf });
  const holding = tree.stories.filter(({ capabilities }) => capabilities.some(({ id }) => id === parent));
  const survey = await codeSurveyReader({ checkout: "current" }).read(folder, { ...tree, stories: holding });
  const folders = (parts: readonly SurveyedPart[]): string[] => parts.flatMap((part) => [part.folder, ...folders(part.parts)]);
  return folders(holding.flatMap(({ id }) => survey[id]?.parts?.capabilities[parent] ?? []));
}

async function movedNumber(id: string, capability: string, call: Call, waits: Readonly<Record<string, unknown>> | undefined): Promise<{ title: string; tested: string[] }> {
  const tree = await call.library.projectTree();
  const titleOf = (want: string) => tree.stories.flatMap((story) => story.capabilities).find((one) => one.id === want)?.title;
  const own = (((await call.library.get(id))?.fields ?? waits) as { title?: string } | undefined)?.title ?? "";
  const from = /^(\d+\.\d+)(?![\d.])/.exec(own)?.[1];
  const prefix = /^(\d+) · /.exec(titleOf(capability) ?? "")?.[1];
  const renumbers = prefix !== undefined && from?.startsWith(`${prefix}.`) !== true;
  return { title: own, tested: renumbers ? await testedNumbers(call, capability, tree) : [] };
}

interface DrawnStory {
  readonly said: string;
  readonly capabilities: readonly { readonly id: string; readonly title: string; readonly covers: readonly string[] }[];
}

async function drawnBy({ library, folder, storytree, project }: Call, id: string | undefined): Promise<DrawnStory | undefined> {
  if (id === undefined) return undefined;
  const tree = await library.projectTree();
  const story = tree.stories.find((one) => one.id === id);
  if (story?.mapped === undefined) return undefined;
  const imports = await importsOf(storytree, project, machineOf(storytreeHome()).id);
  if (!(await drawsItself(folder, { mapped: story.mapped }, tree.stories, imports))) return undefined;
  const capabilities = (await library.list("capability")).filter((one) => one.fields.story === id).map((one) => ({ id: one.id, title: one.fields.title, covers: one.fields.covers ?? [] }));
  return { said: `the imported story ${quoted(story.title)} (${id})'s`, capabilities };
}

function holdingSaid(drawn: DrawnStory, paths: readonly string[]): string {
  const plain = (one: string) => one.replace(/\\/g, "/").replace(/^\.\//, "").replace(/(?<!\/)\/+$/, "");
  const within = (inner: string, outer: string) => inner === outer || inner.startsWith(`${outer}/`);
  const holding = drawn.capabilities.filter((capability) => paths.some((given) => capability.covers.some((cover) => within(plain(given), plain(cover)) || within(plain(cover), plain(given)))));
  if (holding.length === 0) return "Name and describe its capabilities with edit_plan (title, description): show_plan lists them, each titled by its path until named; a file no capability holds yet is drawn when you import the folder again.";
  return `${paths.join(", ")} ${holding.length === 1 ? "is" : "are"} in ${holding.map((capability) => `${quoted(capability.title)} (${capability.id})`).join(", ")}: name and describe ${holding.length === 1 ? "it" : "them"} with edit_plan (title, description).`;
}

function claimsOf({ log, library, quietMs }: Call): ReturnType<typeof readClaims> {
  return readClaims(log, library.name, { quietMs });
}

function kindOf(tree: AnnotatedTree, id: string): keyof typeof EDITABLE | undefined {
  if (tree.arcs.some((arc) => arc.id === id)) return "arc";
  for (const story of tree.stories) {
    if (story.id === id) return "story";
    for (const capability of story.capabilities) {
      if (capability.id === id) return "capability";
      if (capability.contracts.some((contract) => contract.id === id)) return "contract";
    }
    for (const edge of story.edges ?? []) {
      if (edge.id === id) return "edge";
      if (edge.contracts.some((contract) => contract.id === id)) return "contract";
    }
  }
  return undefined;
}

async function orphanTests({ library }: Call, capability: string, title: string, tested: readonly string[]): Promise<string[]> {
  const prefix = /^(\d+)\.\d+ · /.exec(title)?.[1];
  if (prefix === undefined) return [];
  const contracts = (await library.projectTree()).stories.flatMap((story) => story.capabilities).find((part) => part.id === capability)?.contracts ?? [];
  const carried = new Set(contracts.map((contract) => /^(\d+\.\d+) · /.exec(contract.title)?.[1]));
  const own = [...new Set(tested)].filter((number) => number.startsWith(`${prefix}.`) && !carried.has(number));
  return own.sort((a, b) => Number(a.slice(prefix.length + 1)) - Number(b.slice(prefix.length + 1)));
}

async function testsElsewhere({ library, folder }: Call, capability: string, untested: readonly string[]): Promise<Record<string, NonNullable<MapNode["elsewhere"]>>> {
  if (untested.length === 0) return {};
  const graph = await readMap(library, folder);
  const ids = new Set(graph.edges.filter((edge) => edge.kind === "belongs-to" && edge.to === capability).map((edge) => edge.from));
  return Object.fromEntries(graph.nodes.filter((node) => ids.has(node.id) && untested.includes(node.title) && node.elsewhere !== undefined).map((node) => [node.title, node.elsewhere!]));
}

function optional<T extends Record<string, unknown>>(fields: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
}

function capabilityTitle(tree: AnnotatedTree, id: string): string | undefined {
  return tree.stories.flatMap((story) => story.capabilities).find((capability) => capability.id === id)?.title;
}

function placedSaid(tree: AnnotatedTree, id: string, number: string): string {
  const proves = (still: string): string => ` A test titled "${number} · …", or named in proved_by, ${still}proves it there under \`storytree health local\`.`;
  for (const story of tree.stories) {
    const capability = story.capabilities.find((node) => node.contracts.some((contract) => contract.id === id));
    if (capability !== undefined) return `now on capability ${quoted(capability.title)}.${proves("")}`;
    const edge = (story.edges ?? []).find((node) => node.contracts.some((contract) => contract.id === id));
    if (edge === undefined) continue;
    const from = capabilityTitle(tree, edge.from) ?? edge.from;
    const to = capabilityTitle(tree, edge.to) ?? edge.to;
    const owner = story.capabilities.find((node) => /^(\d+) · /.exec(node.title)?.[1] === number.split(".")[0]);
    const foreign = owner === undefined || owner.id === edge.from ? "" : ` Its number ${number} is ${quoted(owner.title)}'s, not the link's: the link's own contracts take ${quoted(from)}'s numbers, so retitle it with edit_plan if you want one of those.`;
    return `now on edge ${quoted(from)} → ${quoted(to)} (${edge.id}).${proves("still ")}${foreign}`;
  }
  return "";
}

function partOf(tree: AnnotatedTree, id: string): { kind: "capability" | "contract" | "edge"; title: string } | undefined {
  for (const capability of tree.stories.flatMap((story) => story.capabilities)) {
    if (capability.id === id) return { kind: "capability", title: capability.title };
    const contract = capability.contracts.find((node) => node.id === id);
    if (contract !== undefined) return { kind: "contract", title: contract.title };
  }
  for (const edge of tree.stories.flatMap((story) => story.edges ?? [])) {
    if (edge.id === id) return { kind: "edge", title: `${edge.from} depends on ${edge.to}` };
    const contract = edge.contracts.find((node) => node.id === id);
    if (contract !== undefined) return { kind: "contract", title: contract.title };
  }
  return undefined;
}

export async function untestedOf(capability: string, { folder, library, storytree, project }: Call, imports: ToolHost["imports"]): Promise<{ titles: string[]; seen: boolean; unreadable?: { languages: string[]; reads: readonly string[] } }> {
  const tree = await library.projectTree();
  const { numbers, seen, unreadable } = await storyTests(folder, tree, capability, { imports: await imports(storytree, project) });
  return { titles: untestedContracts(tree, capability, numbers), seen, ...(unreadable === undefined ? {} : { unreadable: { languages: unreadable, reads: SURVEYED_LANGUAGES } }) };
}

async function testedNumbers({ folder }: Call, capability: string, tree: Awaited<ReturnType<Library["projectTree"]>>): Promise<string[]> {
  return testedNumbersIn(folder, tree, capability);
}
