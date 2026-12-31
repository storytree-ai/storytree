import { checkoutOf, reach } from "./reach.mjs";
import { contractHealth } from "@storytree/contract-health";
import { workRecords } from "@storytree/work-records";

const { openActivityLog } = await reach(checkoutOf(), "@storytree/session-management");
const { NAMED_STORY } = await reach(checkoutOf(), "@storytree/map-renderer/actions");

export const SIZES = {
  standard: { arcs: 25, incrementsPerArc: 8, stories: 5, capabilitiesPerStory: 3, contractsPerCapability: 2, sessions: 4, logLines: 40 },
  large: { arcs: 250, incrementsPerArc: 8, stories: 50, capabilitiesPerStory: 3, contractsPerCapability: 2, sessions: 40, logLines: 400 },
};

export function seedSize(size = "standard") {
  if (typeof size === "object") return { ...SIZES.standard, ...size };
  if (!(size in SIZES)) throw new Error(`no seed size called ${size}; the sizes are ${Object.keys(SIZES).join(", ")}`);
  return SIZES[size];
}

const capabilitiesOf = (seed, s) => Math.max(1, seed.capabilitiesPerStory + ((s + 2) % 5) - 2);

export async function seedLagProject(storytree, url, project, size = "standard", activityLog = openActivityLog) {
  const seed = seedSize(size);
  const library = await storytree.openProject(project);
  const named = [];
  for (let s = 0; s < seed.stories; s++) {
    const story = await library.addStory({ title: s === 0 ? NAMED_STORY : `Story ${s + 1}` });
    for (let c = 0; c < capabilitiesOf(seed, s); c++) {
      const capability = await library.addCapability({ title: `Capability ${s + 1}.${c + 1}`, story: story.id });
      if (s === 0) named.push(capability.id);
      await library.recordDecision({ status: "accepted", title: `Founding ${s + 1}.${c + 1}`, text: "Why it is shaped so", frontCoverOf: capability.id });
      for (let k = 0; k < seed.contractsPerCapability; k++) {
        const contract = await library.addContract({ title: `Promise ${s + 1}.${c + 1}.${k + 1}`, capability: capability.id });
        await contractHealth(library).recordVerified(contract.id, "passing", { by: "lag seed" });
      }
    }
  }
  for (let a = 0; a < seed.arcs; a++) {
    const arc = await workRecords(library).createArc({ title: `Arc ${a + 1}`, intent: "Ship it", endState: "It shipped" });
    for (let i = 0; i < seed.incrementsPerArc; i++) {
      const capabilities = named.slice(0, 2);
      const waits = a + i === 0 ? undefined : capabilities.map((on) => ({ on, reason: "Shares the named story's parts" }));
      await workRecords(library).addIncrement({ arc: arc.id, title: `Increment ${a + 1}.${i + 1}`, objective: "Build it", body: "One piece, then the next.", capabilities, waits });
    }
    await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which way?", stakes: "Blocks the arc", statement: "Short or long?", context: "None yet", options: "Short or long" });
  }
  const log = await activityLog(url);
  try {
    for (let n = 0; n < seed.logLines; n++) {
      const line = n < seed.sessions ? { kind: "session-started" } : { kind: "file-edited", files: [`packages/p${n % 5}/src/file.ts`] };
      await log.append(project, { session: `lag-${n % seed.sessions}`, source: "hook", ...line });
    }
  } finally {
    await log.close();
  }
}

export function describeSize(size = "standard") {
  const seed = seedSize(size);
  const capabilities = Array.from({ length: seed.stories }, (_, s) => capabilitiesOf(seed, s)).reduce((sum, n) => sum + n, 0);
  return `${seed.arcs} arcs x ${seed.incrementsPerArc} increments, a question each; ${seed.stories} stories, ${capabilities} capabilities x ${seed.contractsPerCapability} contracts; ${seed.sessions} sessions, ${seed.logLines} log lines`;
}

export async function newsSource(storytree, project) {
  const library = await storytree.openProject(project);
  const contracts = (await library.list("contract"))
    .map(({ id, fields }) => ({ id, title: fields?.title ?? id }))
    .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  if (contracts.length === 0) throw new Error(`the seeded project ${project} holds no contract to report on`);
  return { library, contracts };
}

export function reportNews({ library, contracts }, n) {
  return contractHealth(library).reportHealth(contracts[n % contracts.length].id, n % 2 === 0 ? "failing" : "passing");
}
