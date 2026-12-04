import { hostname } from "node:os";

import { verb, VerbRefusal } from "@storytree/library/verbs";

import { compilePolicy, POLICY_FIELDS, policyRecord, seedPolicy, setPolicy } from "./policy.mjs";
import { poolConfig } from "./pool-config.mjs";

const NO_TOOL = { absent: "the MCP door is increment_93584dccf0d3, waiting on the Tool server's claim" };
const machineInput = { kind: "text", optional: true, describe: "the machine whose policy it is; the machine file's own name unless given" };
const saidInput = { kind: "text", describe: "his words for why: kept in the record's history" };

const placeOf = (given) => {
  const config = poolConfig();
  return { file: config.file, machine: given ?? config.machine ?? hostname() };
};
const byOf = (context) => context.writer?.actor ?? `session:${context.session}`;

const OWN_PROJECT = "storytree";
const inOwnLibrary = (context) => {
  if (context.project !== OWN_PROJECT) throw new VerbRefusal(`the pool policy is kept in ${OWN_PROJECT}'s own library, where the dispatcher reads it, not ${context.project ?? "this project"}'s: run it for project ${OWN_PROJECT}`);
};

const recordOf = async (library, machine) => {
  const record = await policyRecord(library, machine);
  if (!record) throw new VerbRefusal(`no pool-policy record for ${machine}`, { next: [{ command: "pool seed --said <why>", why: "make it from this machine's file" }] });
  return record;
};

const show = verb({
  consumers: ["agent", "user"],
  command: { family: "pool", name: "show", summary: "the pool policy kept for a machine, with who last changed it and his words for why", usage: "pool show [--machine <machine>]" },
  tool: NO_TOOL,
  inputs: { machine: machineInput },
  async act({ machine: given }, context) {
    inOwnLibrary(context);
    const { library } = context;
    const { machine } = placeOf(given);
    const { id, fields } = await recordOf(library, machine);
    const kept = Object.fromEntries(POLICY_FIELDS.filter((field) => fields[field] !== undefined).map((field) => [field, fields[field]]));
    const changes = (await library.history({ id })).filter((entry) => entry.record.fields.change).sort((a, b) => a.seq - b.seq).map(({ record }) => record.fields.change);
    return { text: [`pool policy for ${machine}`, JSON.stringify(kept, null, 2), "changes, oldest first:", ...changes.map((change) => `${change.at} ${change.by}: ${change.said} (${change.fields.join(", ")})`)].join("\n") };
  },
});

const set = verb({
  consumers: ["agent", "user"],
  command: { family: "pool", name: "set", summary: "change the pool policy kept for a machine: each --<field> <value> names a policy field or a path into one (cloud.cap, engines.switchAt), with his words for why", usage: "pool set --<field> <value> … --said <why> [--machine <machine>]" },
  tool: NO_TOOL,
  writes: true,
  inputs: {
    "<fields>": { kind: "fields", describe: `the policy fields to change: ${POLICY_FIELDS.join(", ")}, or a path into one` },
    said: saidInput,
    machine: machineInput,
  },
  async act({ "<fields>": values, said, machine: given }, context) {
    inOwnLibrary(context);
    const { machine } = placeOf(given);
    if (!Object.keys(values).length) throw new VerbRefusal(`this needs at least one policy field to set: ${POLICY_FIELDS.join(", ")}`, { misuse: true });
    try { await setPolicy(context.library, { machine, values, said, by: byOf(context), writer: context.writer }); }
    catch (error) { throw new VerbRefusal(error.message); }
    return { text: `Changed ${Object.keys(values).join(", ")} in the pool policy for ${machine}.`, next: [{ command: "pool show", why: "read it back" }] };
  },
});

const seed = verb({
  consumers: ["agent", "user"],
  command: { family: "pool", name: "seed", summary: "make a machine's pool policy record once, from the policy fields of its machine file", usage: "pool seed --said <why> [--machine <machine>]" },
  tool: NO_TOOL,
  writes: true,
  inputs: { said: saidInput, machine: machineInput },
  async act({ said, machine: given }, context) {
    inOwnLibrary(context);
    const { machine, file } = placeOf(given);
    try { await seedPolicy(context.library, { machine, file, said, by: byOf(context), writer: context.writer }); }
    catch (error) { throw new VerbRefusal(error.message); }
    return { text: `Made the pool policy record for ${machine} from ${file}.`, next: [{ command: "pool show", why: "read it back" }] };
  },
});

const compile = verb({
  consumers: ["agent", "user"],
  command: { family: "pool", name: "compile", summary: "write a machine's pool policy record into its machine file now, leaving every other key of the file as it is", usage: "pool compile [--machine <machine>]" },
  tool: NO_TOOL,
  inputs: { machine: machineInput },
  async act({ machine: given }, context) {
    inOwnLibrary(context);
    const { machine, file } = placeOf(given);
    const { changed } = await compilePolicy({ record: await recordOf(context.library, machine), file });
    return { text: changed ? `Wrote the pool policy for ${machine} into ${file}.` : `${file} already holds the pool policy for ${machine}.` };
  },
});

export const POOL_FAMILIES = [
  { name: "pool", summary: "the agent pool's policy, kept in the library: show it, set a field with his words for why, seed it from the machine file, compile it into that file", order: 15.5, verbs: [show, set, seed, compile] },
];
