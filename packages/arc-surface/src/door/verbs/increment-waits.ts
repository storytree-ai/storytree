import { inProject, verb, VerbRefusal } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

import { releasedAsking, type ArcVerbContext } from "./context.js";
import { NO_TOOL, actionRankOf, fieldsOf, needed, releasedBy, releaserOf, wholeNumberOf } from "./verb-fields.js";

export const incrementWait = verb({
  baseSet: "process_2fba4f97e275 · Keeping owner actions current",
  command: {
    family: "arc increment",
    name: "wait",
    summary: "make an increment wait on another, with a reason; or for you, or an outside event until a check-back day, with a note",
    usage: "arc increment wait <increment> --on <increment> --reason <why>, or --for owner --note <text|@file> --why <text|@file> [--rank <n>], or --for event --note <text|@file> --check-back YYYY-MM-DD",
  },
  tool: { absent: NO_TOOL },
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment's id" },
    on: { kind: "text", optional: true, describe: "the increment it waits on" },
    reason: { kind: "text", optional: true, describe: "why" },
    for: { kind: "text", optional: true, describe: "owner or event" },
    note: { kind: "text", optional: true, describe: "what it waits for; written again for you, left out it keeps the one it has" },
    why: { kind: "text", optional: true, describe: "with --for owner: what your action protects or unblocks, in a line; left out it keeps the one it has" },
    rank: { kind: "text", optional: true, describe: "with --for owner: where it ranks among your actions, a whole number, 1 first" },
    "check-back": { kind: "text", optional: true, describe: "the day to check back, for an event" },
  },
  writes: true,
  async act({ increment: id, on, reason, for: waitingFor, note, why, rank, "check-back": checkBack }, context: ArcVerbContext) {
    const releaser = releaserOf(on, waitingFor);
    if (releaser !== undefined) {
      if (releaser === "event") needed(note, "note");
      const done = await workRecords(context.library).addWaitFor(id, { releaser, ...fieldsOf({ note, why, checkBack }), ...actionRankOf("rank", rank) }, context.writer);
      if (done === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
      const said = done.fields.waitsFor?.find((one) => one.releaser === releaser)?.note ?? note;
      const released = releaser === "owner" ? await releasedAsking(context, id) : "";
      return { text: `${id} now waits for ${releasedBy(releaser)}: ${said}${checkBack === undefined ? "" : ` (check back ${checkBack})`}.${released}` };
    }
    const done = await workRecords(context.library).addWait(id, on!, needed(reason, "reason"), context.writer);
    if (done === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    return { text: `${id} now waits on ${on}.` };
  },
});

export const incrementUnwait = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: {
    family: "arc increment",
    name: "unwait",
    summary: "clear a wait, saying why; clearing one for you to finish the increment yourself, --claim claims it first, so the pool never starts it in between",
    usage: "arc increment unwait <increment> --on <increment> --reason <why>, or --for owner|event --reason <why>, or --for event --merged <pr>, or --for owner --claim <reason>",
  },
  tool: { absent: NO_TOOL },
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment's id" },
    on: { kind: "text", optional: true, describe: "the increment it waits on" },
    for: { kind: "text", optional: true, describe: "owner or event" },
    claim: { kind: "text", optional: true, describe: "with --for owner, when this session finishes it: the claim's reason, taken before the wait clears" },
    merged: { kind: "text", optional: true, describe: "with --for event: the pull request it was handed over with, which has merged; its wait for you is then listed for reading again" },
    reason: { kind: "text", optional: true, describe: "why it is cleared, kept in the increment's history (--claim's reason and --merged's pull request give one)" },
  },
  writes: true,
  async act({ increment: id, on, for: waitingFor, claim, merged, reason: given }, context: ArcVerbContext) {
    const releaser = releaserOf(on, waitingFor);
    const reason = given ?? (merged === undefined ? undefined : `pull request #${merged} merged`);
    if (reason === undefined && claim === undefined) needed(reason, "reason");
    if (merged !== undefined && releaser !== "event") throw new VerbRefusal("--merged goes with --for event", { misuse: true });
    const mergedNumber = merged === undefined ? undefined : wholeNumberOf(merged);
    if (merged !== undefined && mergedNumber === undefined) throw new VerbRefusal(`--merged is a pull request number; not "${merged}"`, { misuse: true });
    if (claim !== undefined) {
      if (releaser !== "owner") throw new VerbRefusal("--claim goes with --for owner", { misuse: true });
      if (context.session.startsWith("person:")) throw new VerbRefusal("Run it from the agent's shell: a claim belongs to the agent session that will finish the work.");
      const answer = await context.sessions.claimClearingOwnerWait(context, id, claim);
      if (!answer.ok) throw new VerbRefusal(`${answer.refused} Its wait for the owner stands.`);
      return { text: `${id} no longer waits for the owner, and ${context.session} holds it: ${claim}.` };
    }
    if (releaser !== undefined) {
      const done = await workRecords(context.library).removeWaitFor(id, releaser, { ...context.writer, reason: reason! }, mergedNumber === undefined ? undefined : { merged: mergedNumber });
      if (done === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
      const cloudMachine = context.sessions.cloudMachine;
      const cloud = (done.fields as { machine?: string }).machine === cloudMachine;
      const ready = releaser !== "owner" ? "" : cloud
        ? ` Nobody holds it, and only a cloud container takes it (its machine is ${cloudMachine}), so the pool never starts it: start a cloud session on it.`
        : " Nobody holds it, so the pool may start it now: to finish it yourself, clear it with --claim <reason> instead.";
      return { text: `${id} no longer waits for ${releasedBy(releaser)}.${ready}` };
    }
    const done = await workRecords(context.library).removeWait(id, on!, { ...context.writer, reason: reason! });
    if (done === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    return { text: `${id} no longer waits on ${on}.` };
  },
});
