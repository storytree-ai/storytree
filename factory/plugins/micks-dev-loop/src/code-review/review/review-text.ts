import { graduatedNotRunLines, graduatedPartLines } from "../graduation/graduation.js";
import { incrementOf, sliceOf, unsliced } from "../ledger/ledger.js";
import { grantLine, roundsText, standingText } from "./loop.js";
import { AWAITS } from "./review-drives.js";
import { ONE_READ, wrapped } from "./review-reading.js";
import { diffPackages } from "./review-returns.js";
import type { Brief, DrivesPrompt, Failed, Inconclusive, OnMain, PlanEntry, Read, Taken } from "./review-types.js";

const SHORT_TITLE = 100;

const ANSWER_MARK = "  (answer required)";

function shortLine(contract: Brief["contracts"][number], indent: string): string {
  const cut = contract.title.length <= SHORT_TITLE ? contract.title : `${contract.title.slice(0, contract.title.lastIndexOf(" ", SHORT_TITLE))}…`;
  return `${indent}${contract.id}  ${cut}${contract.plugin !== undefined && contract.id.startsWith(`${contract.plugin}:`) ? `  (only in ${contract.plugin}'s plan)` : ""}`;
}

function contractLine(contract: Brief["contracts"][number], indent: string, mark = ""): string {
  return `${indent}${contract.id}  ${contract.title}${contract.pending ? "  (as this change rewords it, pending its merge)" : ""}${contract.plugin !== undefined && contract.id.startsWith(`${contract.plugin}:`) ? `  (only in ${contract.plugin}'s plan)` : ""}${mark}${contract.description === undefined ? "" : `\n${indent}  ${contract.description}`}`;
}

interface Listed {
  readonly checkout: string;
  readonly diff: string;
  readonly since?: { readonly review: number; readonly files: readonly string[] };
}

export function briefText(brief: Brief): string {
  if (brief.slice === "plan") return wrapped(planBriefText(brief));
  const listed = new Set([...brief.contracts.filter(({ pending }) => pending).map(({ id }) => id), ...(brief.retired ?? []).map(({ id }) => id)]);
  const plan = (brief.plan ?? []).filter(({ record }) => !listed.has(record));
  const touched = new Set(brief.touched);
  const marked = new Set((brief.answer?.length ?? 0) < brief.contracts.length ? brief.answer : []);
  const written = (short: ReadonlySet<Brief["contracts"][number]>) => {
    const contractListed = (contract: Brief["contracts"][number], indent: string) => {
      const mark = marked.has(contract.id) ? ANSWER_MARK : "";
      return short.has(contract) ? `${shortLine(contract, indent)}${mark}` : contractLine(contract, indent, mark);
    };
    return indexed(briefHead(brief), [
      ...rulesPart(brief),
      ...contractsPart(brief, short, contractListed),
      ...recordsPart(brief, plan),
      ...checkoutsPart(brief),
    ]);
  };
  const whole = written(new Set());
  return whole.length <= ONE_READ ? whole : written(new Set(brief.contracts.filter((contract) => brief.touched !== undefined && !touched.has(contract.id))));
}

function unkeptLines({ unkept }: Brief): string[] {
  return unkept === undefined ? [] : [
    "Do not review yet: each checkout below has no test run kept at the commit this brief read, so the take of your return will be refused until one is kept.",
    ...unkept.map(({ folder, head }) => `  ${folder} at commit ${head.slice(0, 12)}`),
    "Hand this brief back to the session: it runs `pnpm test` in each folder named above with every change committed, then has the brief issued again.",
    "",
  ];
}

function briefHead(brief: Brief): string[] {
  return [
    ...unkeptLines(brief),
    `Review ${brief.iteration} of ${brief.slice === undefined ? `change ${brief.change}` : `the ${brief.slice} slice of change ${unsliced(brief.change)}`} (project ${brief.project}); packages it touches: ${brief.packages.join(", ")}.`,
    `Your return names this review, "review": ${brief.iteration}, or it is refused as another review's.`,
    ...(brief.slice === "test" ? ["You review the test slice: the change's test code alone (its tests, test helpers and fixtures), against the test slice's checks; another reviewer judges the code. Answer a contract touched or not, with its covering test or the changed line none covers, never met or not."] : []),
    ...(brief.slice === "code" ? ["You review the code slice: every path that is not test code, the plan changes and library records, against the code slice's checks, and the drives; another reviewer judges the tests. Answer a contract met or not, and why not, never whether it is touched, its test or a changed line."] : []),
    ...(brief.apart === undefined ? [] : [`Set aside as another branch's (17.6, 17.22): ${brief.apart.length === 1 ? "review" : "reviews"} ${brief.apart.join(", ")}, not counted toward the three, and ${brief.apart.length === 1 ? "its findings do" : "their findings do"} not stand here.`]),
    ...(brief.rounds === undefined ? [] : [roundsText(brief.rounds)]),
    ...(brief.reset === undefined ? [] : [`The review bound reset after review ${brief.reset.after}, once ${brief.reset.fix}, the fix the change waited on, landed (ADR-1325 D2).`]),
    ...(brief.grant === undefined ? [] : [grantLine(brief.grant)]),
    "Full review: read the lines around a hunk in the files the diff touches wherever the hunk alone is not enough.",
  ];
}

function rulesPart(brief: Brief): string[] {
  return [
    ...(brief.rules === undefined ? [] : [
      "",
      "Rules (ADR-1414 D1): what this change's arc and increment set for every agent on its work, which bind your review as the checks do:",
      ...(brief.rules.arc === undefined ? [] : [`  Arc's rules: ${brief.rules.arc.trim()}`]),
      ...(brief.rules.increment === undefined ? [] : [`  Increment's rules: ${brief.rules.increment.trim()}`]),
      ...(brief.rules.role === undefined ? [] : [`  Your role's rules on this work (${brief.rules.role.agent}), in place of your role file's list: ${brief.rules.role.rules.length === 0 ? "none" : brief.rules.role.rules.map((rule) => rule.title).join(" · ")}`]),
      ...(brief.rules.leftOut === undefined ? [] : [
        "  Left out by this increment (ADR-1414 D2, D3), binding no agent on its work, so raise no hit for not keeping them:",
        ...brief.rules.leftOut.map((rule) => `    "${rule.title}" (${rule.id}), from the rules of ${rule.from.join(", ")}`),
      ]),
    ]),
  ];
}

const COULD_NOT_RUN = 'One you could not run is answered "unverified": "<why>" in place of "tripped", never as clean.';

function unverifiedLines({ unverified, since }: Brief): string[] {
  return unverified === undefined ? [] : [
    `  Left unverified by the last review taken: judge each on the whole change, not only on what changed since${since === undefined ? "" : ", reading the whole change in its worktree"}:`,
    ...unverified.map(({ check, why }) => `    ${check}: ${why}`),
  ];
}

function requiredText(required: number, listed: number, slice: Brief["slice"]): string {
  const contract = slice === "code" ? "(contract 15.56)" : "(contract 15.54)";
  if (required > 0 && required === listed) return `This slice's change touches every one of its contracts, so each listed contract needs an answer: answer every check and each of them ${contract}.`;
  const lead = required === 0
    ? "This slice's change touches none of its contracts, so none needs an answer"
    : "This slice's change touches only some of its contracts, so only those need an answer, each marked (answer required) in the list";
  return `${lead}, and its other contracts need no answer: answer every check and each contract the change touches${slice === "code" ? ", and answer another contract only when you find the change bears on it" : ""} ${contract}.`;
}

function askedOf(found: string): string {
  return `answer those this brief requires an answer on and any other you find the change ${found}, and leave the rest out`;
}

function emptyListEnd({ change, crossesNoCapability, noneNeeded }: Brief): string {
  if (crossesNoCapability === true) return ": this is expected, as its diff crosses no capability.";
  if (noneNeeded !== undefined) return `: this is expected, as the increment needs none: ${noneNeeded}`;
  const id = incrementOf(change);
  return `: fill it with \`${capabilitiesCommand(id)} <capability>,…\`, or link the capabilities it rebuilds without claiming them with \`${linksCommand(id)} <capability>,…\` (which replaces its links), then brief again.`;
}

function contractsPart(brief: Brief, short: ReadonlySet<Brief["contracts"][number]>, contractListed: (contract: Brief["contracts"][number], indent: string) => string): string[] {
  const each = brief.empty === true ? "for each you answer" : "for each";
  return [
    "",
    `Checks (${brief.checks.length}): for each, say whether the change trips it, and where (file, line, what you found). ${COULD_NOT_RUN}`,
    ...brief.checks.map((check) => [
      `  ${check.id}  ${check.title}\n    ${check.question}`,
      ...graduatedPartLines(check),
    ].join("\n")),
    ...unverifiedLines(brief),
    "",
    `Contracts (${brief.contracts.length}): ${brief.slice === "test"
      ? `${brief.answer === undefined ? `${each}, say` : `${askedOf("touches")}. Say`} whether the change touches it ("touched"): it adds or rewords the contract, or changes code under it. For each one it touches, find the contract's existing tests (its number in its story's package's test titles) and name, as "test", the one that covers the changed behaviour (<file> › <title>); where none does, give "at", the changed line's file and line, and it is taken as a hit asking for one. Never say whether it is met: that is the code slice's to say.`
      : brief.slice === "code"
      ? `${brief.answer === undefined ? `${each}, say whether the change does what it says` : `${askedOf("bears on")}: say whether the change does what each says`} ("met"), and why not. Never say whether the change touches it, nor its test or a changed line: those are the test slice's to say.`
      : `for each, say whether the change does what it says, and why not, and whether the change touches it ("touched"): it adds or rewords the contract, or changes code under it. For each one it touches, find the contract's existing tests (its number in its story's package's test titles) and name, as "test", the one that covers the changed behaviour (<file> › <title>); where none does, give "at", the changed line's file and line, and it is taken as a hit asking for one. "Met" alone is no answer for a touched contract.`}${short.size === 0 ? "" : ` With every contract whole this brief would run past one read, so the ${short.size} the change does not touch are one line each, its id and its title's start: where that is not enough to judge one, read it whole with \`storytree library read <id>\` (one only in a plugin's plan, in that plan file), and judge it on the diff as the others.`}`,
    ...(brief.answer === undefined ? [] : [`  ${requiredText(brief.answer.length, brief.contracts.length, brief.slice)}`]),
    ...(brief.empty === true ? [`  This slice's change holds no path of its own, so its contracts need no answer: answer every check, and leave a contract out unless you have a finding on it (contract 15.49).`] : []),
    ...(brief.capabilities?.length === 0 ? [`  ${incrementOf(brief.change)}'s capabilities list is empty, so this brief holds no contract to answer${emptyListEnd(brief)}`] : []),
    ...(brief.capabilities === undefined
      ? brief.contracts.map((contract) => contractListed(contract, "  "))
      : brief.capabilities.map((capability) => {
        const under = brief.contracts.filter((contract) => contract.capability === capability.id);
        return [
          `  ${capability.story.title} › ${capability.title}  (${capability.id})`,
          ...(under.length === 0 ? ["    no contracts"] : under.map((contract) => contractListed(contract, "    "))),
        ].join("\n");
      })),
    ...((brief.retired ?? []).length === 0 ? [] : [
      `Retired contracts (${brief.retired!.length}): not yours to judge, and not answered in the return.`,
      ...brief.retired!.map((contract) => `  ${contract.id}  ${contract.title}\n    retired by this change, pending its merge: ${contract.reason}`),
    ]),
    ...((brief.handed ?? []).length === 0 ? [] : [
      `Handed contracts (${brief.handed!.length}): a split increment now names each, so it is not yours to judge, and not answered in the return.`,
      ...brief.handed!.map((contract) => `  ${contract.id}  ${contract.title}\n    handed to ${contract.to}, which judges it`),
    ]),
  ];
}

function recordsPart(brief: Brief, plan: readonly PlanEntry[]): string[] {
  return [
    ...(plan.length === 0 ? [] : [
      "",
      `Pending plan changes (${plan.length}): what this change does to the plan on its merge, besides the contracts above it rewords or retires; judge them with the checks and contracts above; a hit on one names its record as the file, at line 1.`,
      ...plan.map((entry) => `  ${entry.record}  ${entry.type}  ${entry.title}\n    ${"retire" in entry ? `retired: ${entry.retire}` : `becomes: ${JSON.stringify(entry.after)}`}`),
    ]),
    ...((brief.records ?? []).length === 0 ? [] : [
      "",
      `Library records (${brief.records!.length}): what the sessions that claimed this change wrote or edited in the library since claiming it, as their last write left each; judge them with the checks and contracts above like the diff; a hit on one names its record as the file, at line 1.`,
      ...brief.records!.map((entry) => `  ${entry.record}  ${entry.type}  ${entry.title}  ${entry.action}\n    ${entry.action === "retired" ? `retired: ${entry.reason}` : JSON.stringify(entry.fields)}`),
    ]),
    ...((brief.guardrails ?? []).length === 0 ? [] : [
      "",
      `Guardrails (${brief.guardrails!.length}): drives this change sets off, each ${brief.guardrails!.some(({ words }) => words !== undefined) ? "a guardrail, a contract marked for agentic user acceptance testing or a line of the owner's words at one place" : "a guardrail or a contract marked for agentic user acceptance testing"}. You drive none of them and give no answer to one: a drive agent in a fresh context drives and judges each once your return is taken (ADR-1431 D1), and a return giving one is refused.`,
      'A check you cannot run for want of one of these drives may be left to it: beside "unverified", give "drives": ["<id>", …], naming only drives that would show the surface the check asks about. Once every drive it names is judged passed, the check is no longer named unverified.',
      ...brief.guardrails!.map((guardrail) => `  ${guardrail.id}  ${guardrail.on.title}\n    ${guardrail.check}${(guardrail.needs ?? []).length === 0 ? "" : `\n    pictures it needs:${guardrail.needs!.map((picture) => `\n      - ${picture}`).join("")}`}`),
    ]),
    ...((brief.passed ?? []).length === 0 ? [] : [
      "",
      `Passed drives (${brief.passed!.length}): judged passed on the commit now under review, and evidence a check asking whether the app was looked at may rest on.`,
      ...brief.passed!.map(({ guardrail, review, pictures, heard }) => `  ${guardrail}  passed at review ${review}${pictures.length === 0 ? "" : `  pictures: ${pictures.join(", ")}`}${heard === undefined ? "" : `  heard: ${heard.join(", ")}`}`),
    ]),
    ...(brief.evidence === undefined ? [] : [
      "",
      `Evidence links (${brief.evidence.length}): uploaded files the increment links, which a check asking whether a surface was looked at may rest on.`,
      'The bucket is private: open one with `gcloud storage cp --credential-file-override="$HOME/.storytree/evidence/uploader.json" "gs://<bucket>/<path>" <folder>`, the link with https://storage.cloud.google.com/ replaced by gs://. With no uploader key, a check that needs it stays unverified.',
      ...brief.evidence.map((link) => `  ${link}`),
    ]),
    ...((brief.reds ?? []).length === 0 ? [] : [
      "",
      `New tests (${brief.reds!.length}): each test the diff adds, an outside checkout's under its folder, and whether a red run \`pnpm test\` saved in its worktree, or a saved red kill run of the change, names it failing. One with no saved red run is taken as a hit at its line when your return is taken: you need not raise it.`,
      ...brief.reds!.map(({ folder, file, line, test, red }) => `  ${folder === undefined ? "" : `${folder}: `}${file}:${line}  ${test}  ${red ? "red run saved" : "no saved red run"}`),
    ]),
    ...((brief.properties ?? []).length === 0 ? [] : [
      "",
      `Property checks (${brief.properties!.length}): each property or fuzz check in a test file the diff touches, an outside checkout's under its folder, with its latest quick-tier run \`pnpm test\` saved at a commit HEAD carries, and why it generates the inputs it does. Judge whether each is worth having: that its why names inputs a user can really give, and its property a behaviour its contract promises; a failure's seed and path replay it.`,
      ...brief.properties!.map(({ folder, file, test, contract, why, result, seed, path }) => `  ${folder === undefined ? "" : `${folder}: `}${file}  ${test}  contract ${contract}  ${result}${seed === undefined ? "" : `  seed ${seed}`}${path === undefined ? "" : `  path ${path}`}  why: ${why}`),
    ]),
    ...earlierPart(brief),
  ];
}

function earlierPart(brief: Brief): string[] {
  return brief.earlier.length === 0 ? [] : [
    "",
    `Earlier hits (${brief.earlier.length}), with the ${brief.slice === "plan" ? "planner" : "implementer"}'s answer:`,
    ...brief.earlier.map((hit) => `  hit ${hit.id}  ${hit.check}  ${hit.file}:${hit.line}  ${hit.found ?? ""}\n    ${hit.answer === "rejected" ? `rejected: ${hit.reason}${hit.claim === undefined ? "" : ` [claim: ${hit.claim}]`}${hit.accepted ? ` (accepted${hit.acceptedWhy === undefined ? "" : `: ${hit.acceptedWhy}`})` : ""}` : hit.answer}`),
    `Judge each of these rejections, accepting its reason or not: ${brief.judge.length === 0 ? "none" : brief.judge.map((id) => `hit ${id}`).join(", ")}. Judge each sceptically: a reason is a claim to check against the ${brief.slice === "plan" ? "plan" : "diff"} and the contracts, not a defence, and a rejection claiming no weakening counts only where its hit's report confirmed it. Give "why" for each you accept, what in the ${brief.slice === "plan" ? "plan" : "diff"} or the contracts makes the reason hold; a return accepting one without it is refused.`,
  ];
}

function planBriefText(brief: Brief): string {
  const { increment, arc, decisions, twins } = brief.planned!;
  return [
    `Review ${brief.iteration} of the plan slice of change ${unsliced(brief.change)} (project ${brief.project}); packages it touches: ${brief.packages.join(", ")}.`,
    `Your return names this review, "review": ${brief.iteration}, or it is refused as another review's.`,
    "You review the plan slice: the increment's plan as the library holds it, with no checkout and no diff, against the plan slice's checks, before its lane builds. Answer every check; a hit names the part of the plan it is on (body, contracts, capabilities, rules, waits or done), with no file and no line, and goes to the planner. No contract is answered: those below are what the plan names, to judge it by.",
    ...(brief.rounds === undefined ? [] : [roundsText(brief.rounds)]),
    ...(brief.grant === undefined ? [] : [grantLine(brief.grant)]),
    "",
    `Increment ${increment.id}: ${increment.title}`,
    `Objective: ${increment.objective}`,
    `Arc ${arc.id}: ${arc.title}`,
    `Arc's end state: ${arc.endState}`,
    "",
    "Body:",
    increment.body,
    ...rulesPart(brief),
    "",
    increment.waits.length === 0 && increment.waitsFor.length === 0 ? "Waits: none." : "Waits:",
    ...increment.waits.map(({ on, title, reason }) => `  waits on ${on}${title === undefined ? "" : `  ${title}`}: ${reason}`),
    ...increment.waitsFor.map(({ releaser, note }) => `  waits for the ${releaser}: ${note}`),
    ...increment.landed.map(({ id, title }) => `  landed, needs no wait: ${id}${title === undefined ? "" : `  ${title}`}`),
    "",
    `Capabilities (${brief.capabilities?.length ?? 0})${increment.noneNeeded === undefined ? "" : `: none, because ${increment.noneNeeded}`}`,
    ...(brief.capabilities ?? []).map((capability) => [
      `  ${capability.story.title} › ${capability.title}  (${capability.id})`,
      ...brief.contracts.filter((contract) => contract.capability === capability.id).map((contract) => contractLine(contract, "    ")),
    ].join("\n")),
    ...(decisions.length === 0 ? [] : [
      "",
      `Accepted decisions the plan cites (${decisions.length}):`,
      ...decisions.map(({ number, title, text }) => `  ADR-${String(number).padStart(4, "0")}  ${title}\n    ${text}`),
    ]),
    ...twins.flatMap(({ node, pairs }) => [
      "",
      `Twins in ${node} (${pairs.length === 0 ? "none" : pairs.length}), jobs it already does twice:`,
      ...pairs.map(({ a, b, pass, step }) => `  ${pass}  ${a.file}:${a.line} ${a.name}  ${b.file}:${b.line} ${b.name}${step === undefined ? "" : `  shared: ${step.shared.join(" ")}  ${step.stepA.code.replace(/\s+/g, " ").slice(0, 120)}`}`),
    ]),
    "",
    `Checks (${brief.checks.length}): for each, say whether the plan trips it, and where (the part, what you found). ${COULD_NOT_RUN}`,
    ...brief.checks.map((check) => [`  ${check.id}  ${check.title}\n    ${check.question}`, ...graduatedPartLines(check)].join("\n")),
    ...unverifiedLines(brief),
    ...earlierPart(brief),
  ].join("\n");
}

function checkoutsPart(brief: Brief): (string | Listed)[] {
  const own = `the change's own checkout (project ${brief.project})`;
  const asksEach = brief.answer === undefined && brief.empty !== true;
  return [
    ...(brief.factory === undefined ? [] : [
      "",
      brief.factory.unread !== undefined
        ? `Factory plugins (${brief.factory.plugins.join(", ")}): ${brief.factory.plugins.map((plugin) => `${plugin}'s change was not read`).join("; ")}: ${brief.factory.unread}. ${asksEach ? "Answer each of their contracts not met" : "Any of their contracts you answer is answered not met"}, saying so: a return answering one met is refused.`
        : brief.factory.crossed !== undefined
        ? `Factory plugins (${brief.factory.plugins.join(", ")}): ${brief.factory.plugins.map((plugin) => `${plugin} is crossed only`).join("; ")}: ${brief.factory.crossed}. Its capabilities are named because the increment's promises run through them (ADR-1208): ${asksEach ? "answer each of their contracts on whether the diff below keeps it" : "for those of their contracts you answer, say whether the diff below keeps each"}, untouched, as a return answering one touched is refused. If the change does edit their code elsewhere, answer ${asksEach ? "them" : "the contracts it bears on"} not met, saying so.`
        : `Factory plugins (${brief.factory.plugins.join(", ")}): their contracts above are as their plan files on the increment's branch number them; one marked as the plan's only is new in it. Their change is ${brief.factory.diff === undefined ? `the diff below, read from ${brief.factory.folder}` : `the factory worktree ${brief.factory.folder}'s diff against its default branch, judged with the checks and contracts like the diff below:`}`,
      ...(brief.factory.diff === undefined ? [] : [{ checkout: `the factory worktree ${brief.factory.folder}`, diff: brief.factory.diff }]),
    ]),
    ...(brief.also ?? []).flatMap((half) => [
      "",
      `The change's other half, the checkout ${half.folder}: its branch's diff against its default branch, judged with the checks and contracts like the diff below:`,
      { checkout: `the checkout ${half.folder}`, diff: half.diff },
    ]),
    "",
    brief.since !== undefined
      ? `${brief.diff === "" ? `${brief.since.records === undefined ? "Nothing" : "No file"} changed${(brief.since.moved ?? []).length === 0 ? "" : " in this worktree"}` : "The diff of what changed"} since review ${brief.since.review} (commit ${brief.since.head.slice(0, 12)}), which read the whole change${(brief.since.moved ?? []).map((moved) => `; since then the checkout ${moved.folder} moved ${moved.from === undefined ? "" : `from commit ${moved.from.slice(0, 12)} `}to ${moved.to.slice(0, 12)}, so judge what changed there too (its diff above${moved.from === undefined ? "" : `; \`git diff ${moved.from}\` in it reads only the new part`})`).join("")}: judge the checks and contracts on what changed, the whole change being in its worktree, and raise no finding the earlier hits already hold.`
      : brief.slice !== undefined && diffPackages(brief.diff).length === 0 ? `No ${brief.slice === "test" ? "test-code path" : "path outside the test code"} changed in ${own}${brief.slice === "test" ? ": judge the contracts you answer for the test covering each on the branch as it stands." : "."}`
      : diffPackages(brief.diff).length === 0 ? `The diff touches no file: the change under review is ${[...((brief.plan ?? []).length === 0 ? [] : ["its pending plan changes"]), ...((brief.records ?? []).length === 0 ? [] : ["the library records above"])].join(" and ") || ((brief.readings ?? []).length === 0 ? "its pending plan changes" : `the reading of ${brief.readings!.join(", ")}, driven as ${brief.readings!.length === 1 ? "its guardrail" : "their guardrails"} above`)}.` : brief.base?.local ? `The diff against ${brief.base.ref}, this repository's own default branch: it has no origin/main.` : `The diff against ${brief.base?.ref ?? "origin/main"}:`,
    ...(brief.since?.records === undefined ? [] : [
      "Written, edited, retired or withdrawn since that review, and part of what changed (the text of each, unless withdrawn, is listed above):",
      ...brief.since.records.map(({ record, title, action }) => `  ${record}  ${title}  ${action}`),
    ]),
    { checkout: own, diff: brief.diff, ...(brief.since?.files === undefined ? {} : { since: { review: brief.since.review, files: brief.since.files } }) },
  ];
}

function indexed(head: readonly string[], body: readonly (string | Listed)[]): string {
  const text = (part: string | Listed) => wrapped(typeof part === "string" ? part : part.diff);
  const opening = wrapped(head.join("\n"));
  const diffs = body.filter((part): part is Listed => typeof part !== "string");
  if (diffs.length < 2) return [opening, ...body.map(text)].join("\n");
  const files = (diff: string) => (diff.match(/^diff --git /gm) ?? []).length;
  const indexAt = (height: number): string => {
    let line = opening.split("\n").length + 1 + height;
    const starts = new Map<Listed, number>();
    for (const part of body) {
      if (typeof part !== "string") starts.set(part, line + 1);
      line += text(part).split("\n").length;
    }
    const index = wrapped(diffs.map((part) => {
      const count = files(part.diff);
      if (part.since !== undefined) {
        const whole = part.since.files.length;
        return `  ${part.checkout}: ${whole} file${whole === 1 ? "" : "s"} on its branch, ${count === 0 ? "none" : count} changed since review ${part.since.review}${count === 0 ? "" : `, from line ${starts.get(part)}`}${whole === 0 ? "" : `: ${part.since.files.join(", ")}`}`;
      }
      return `  ${part.checkout}: ${count === 0 ? "no files changed" : `${count} file${count === 1 ? "" : "s"}, from line ${starts.get(part)}`}`;
    }).join("\n"));
    const taken = index.split("\n").length;
    return taken === height ? index : indexAt(taken);
  };
  return [
    opening,
    `Diffs (${diffs.length} repositories): the change is all of them, each listed below in this order; read each to its end.`,
    indexAt(diffs.length),
    ...body.map(text),
  ].join("\n");
}

const capabilitiesCommand = (increment: string): string => `storytree arc increment edit ${increment} --capabilities`;
const linksCommand = (increment: string): string => `storytree arc increment edit ${increment} --links`;

export function takenText(taken: Taken): string {
  const change = taken.review.replace(/#\d+$/, "");
  const slice = sliceOf(change);
  return [
    `Recorded review ${taken.review}: ${taken.hits.length === 0 ? "no hits" : `${taken.hits.length} hit${taken.hits.length === 1 ? "" : "s"}`}.`,
    ...taken.hits.map((hit) => `  hit ${hit.id}  ${hit.check}  ${hit.file}:${hit.line}  ${hit.found ?? ""}`),
    ...taken.folded.map(({ check, file, line, into }) => `  folded into hit ${into}  ${check}  ${file}:${line}`),
    ...[...new Set(taken.named.map(({ check }) => check))].flatMap((check) => [
      `  named by ${check}, not a finding:`,
      ...taken.named.filter((place) => place.check === check).map(({ file, line, found }) => `  ${file}:${line}  ${found}`),
    ]),
    ...graduatedNotRunLines(taken.graduatedNotRun),
    ...(taken.namesNoCapability === undefined ? [] : [`The review answered no contract: ${taken.namesNoCapability} names no capability, so this is not a clean review. Fill its list with \`${capabilitiesCommand(taken.namesNoCapability)} <capability>,…\`, or link the capabilities it rebuilds without claiming them with \`${linksCommand(taken.namesNoCapability)} <capability>,…\` (which replaces its links), and review again.`]),
    ...(taken.crossesNoCapability === true ? ["The review answered no contract, and its diff crosses no capability: the empty capabilities list is expected."] : []),
    standingText(taken.standing, taken.unmet, taken.failed, taken.inconclusive, taken.onMain, taken.unverified, [], slice),
    ...(slice === undefined ? [] : [`That is the ${slice} slice's alone: \`quality standing ${unsliced(change)}\` reads every slice's.`]),
    ...(taken.inconclusive.some(({ why, fault }) => fault === undefined && why === AWAITS)
      ? [`Each drive awaiting its drive agent is driven and judged by one drive agent: start ONE (the \`drive-agent\` subagent) in a fresh context that never saw this review, naming only the increment and the worktree. Its brief is \`pnpm storytree quality drives ${unsliced(change)}\` (the quality_drives tool), and it records its answers with \`pnpm storytree quality take ${unsliced(change)} --drives @<file>\` (quality_take with \`drives\`) (ADR-1431 D1).`]
      : []),
  ].join("\n");
}

export function onMainText(guardrail: string): string {
  return `Recorded the answer on main for drive ${guardrail}. It clears nothing yet: commit, review again, and the next review's drive agent, given main's replay beside the drive, judges whether its failure shows on main too (ADR-1313 D1).`;
}

export function falseAlarmText(guardrail: string): string {
  return `Marked the failure of drive ${guardrail} a false alarm, for the count. It clears nothing: only a later review's drive judged passed does.`;
}

export function droveText(read: Read, failed: readonly Failed[], inconclusive: readonly Inconclusive[], onMain: readonly OnMain[] = []): string {
  return [
    `Recorded the drive agent's answers on review ${read.review}${read.commit === undefined ? "" : ` at commit ${read.commit.slice(0, 12)}`}:`,
    ...read.verdicts.map(({ guardrail, verdict, why, evidence, onMain }) => `  drive ${guardrail} ${verdict}${why === undefined ? "" : `: ${why}`}  (${[...(evidence.pictures.length === 0 ? [] : [`evidence ${evidence.pictures.join(", ")}`]), ...(evidence.heard === undefined ? [] : [`heard ${evidence.heard.join(", ")}`])].join("; ")}; trace ${evidence.trace})${onMain === undefined ? "" : onMain.accepted ? "; on main too, as main's replay shows" : "; not accepted as on main"}`),
    ...(read.faults ?? []).map(({ guardrail, fault }) => `  drive ${guardrail} could not run: ${fault}`),
    `${failed.length === 0 ? "No drive stands failed." : `${failed.length} drive${failed.length === 1 ? "" : "s"} judged failed stand${failed.length === 1 ? "s" : ""}: run quality standing for the whole list.`}${inconclusive.length === 0 ? "" : ` ${inconclusive.length} shown inconclusive, not standing.`}${onMain.length === 0 ? "" : ` ${onMain.length} drive${onMain.length === 1 ? "" : "s"} failed on main too, shown, not standing.`}`,
  ].join("\n");
}

function hearingLines({ change, factory }: DrivesPrompt): string[] {
  const named = factory === undefined ? "" : ` --factory ${/\s/.test(factory) ? `"${factory}"` : factory}`;
  return [
    `A place he hears, something read aloud to him, is driven by hearing it, on the Mint box: quality hear ${unsliced(change)} --ask @<steps file>${named} (the steps file is a JSON list of {"tool":"catch_up","arguments":{…}}, a tool of the voice door, or {"storytree":["…"]}, a command run on the copy to bring the backlog to a state). It asks on a copy of the box's libraries and prints the saved files' names.`,
    "Read each saved file and judge it against his words at that place: the saved text is what he would hear.",
    'The saved text stays on the box: never commit it, send it anywhere or print it whole. Answer such a drive with "heard": ["<saved file>"] in place of "pictures".',
  ];
}

const speaksOfMotion = ({ check }: { readonly check: string }): boolean => /\b(turn|tilt|zoom)/i.test(check);

export function drivesText(brief: DrivesPrompt): string {
  const { increment, drives } = brief;
  const replay = drives.some(({ main }) => main !== undefined);
  const said = drives.some(({ words }) => words !== undefined);
  const minutes = said ? `,"minutes":<minutes it took>` : "";
  const header = [
    `Drives of review ${brief.review} of change ${brief.change}${brief.commit === undefined ? "" : ` (commit ${brief.commit.slice(0, 12)})`}: you are its drive agent, the one that drives and judges each drive (ADR-1431 D1).`,
    `Increment ${increment.id}: ${increment.title}${increment.objective === undefined ? "" : `. ${increment.objective}`}`,
  ];
  if (brief.answered && drives.length === 0) return [...header, `Review ${brief.review} is already answered and no drive of it is left open: there is nothing to drive.`].join("\n");
  return [
    ...header,
    "Drive the real app, or the built website, from seeded fixtures up to the state each drive's check names, and save pictures of what you saw, at least each one a drive lists as needed, and the trace of what you did, step by step. For a drive on the map or its panels load the drive-and-capture-the-map skill (.claude/skills/drive-and-capture-the-map/SKILL.md); for any other, use the desktop capture kit (apps/desktop/src/capture, its README).",
    ...(drives.some(speaksOfMotion) ? ["Where a check speaks of turning, tilting or zooming, take a frame sequence with captureSequence: its frames in order and a contact sheet that lays them out each under its step and value, and judge the motion from those."] : []),
    "Then judge each drive from its own pictures and trace, against its check's fixed criteria and no others: open every picture (the Read tool shows it). Ask, of each thing the check says a user should be able to tell there (not what you would like shown), the screen-review questions (ADR-1295 D2, narrowed by ADR-1328 D2): can you tell it, and where do you look to tell it? None, or more than one place, is a finding. What is told only on hover, in a tooltip or in an accessible label is judged only from a picture captured in that state. Fail a drive only for what a user would trip on (ADR-1328 D1): something shown that is false, stale passing as live or broken, a contradiction of an accepted decision, a dead end, or the check left unmet; taste in layout, wording, sizes or label and name placement, where nothing shown is wrong, fails nothing. Answer each drive passed, failed with why, or inconclusive with why when the evidence cannot tell; inconclusive is never a pass.",
    "A drive you cannot bring to the state its check names, because the harness, the build or the fixtures broke, is answered could not run, with the fault, never swapped for an easier drive.",
    "The generic smoke launch (check-app-linux: one seeded story, the window closed and reopened, exit 0, nothing clicked) is never a drive: drive to the state nearest the change and click through only that part.",
    ...(said
      ? [
        "A drive whose id holds #words- is one line of his words at one place: judge it against his words there. A mismatch with his words fails the drive, and taste still fails nothing.",
        "A place that needs real data is driven on a read-only copy (seedHolding in apps/desktop/src/capture/fresh-seed.ts, or liveAnswers in live.ts there, for reading only): you never write to the live library.",
        "Time each such drive from the clock (date +%s before and after) and give its minutes, above zero, one that could not run included.",
        ...hearingLines(brief),
      ]
      : []),
    ...(drives.length === 0
      ? ["This review lists no drive: there is nothing to drive; record the empty answers."]
      : [...(brief.answered ? [`Review ${brief.review} is already answered: answer one or more of the drives below; one you leave out keeps its answer.`] : []), `Drives (${drives.length}):`, ...drives.map((drive) => `  ${drive.id}  ${drive.on.title}\n    ${drive.check}${(drive.needs ?? []).length === 0 ? "" : `\n    pictures it needs:${drive.needs!.map((picture) => `\n      - ${picture}`).join("")}`}${drive.main === undefined ? "" : `\n    replay on main: the session's replay of this drive at the same step on origin/main. Main's pictures: ${drive.main.pictures.join(", ")}\n    main's trace: ${drive.main.trace}`}`)]),
    ...(replay
      ? ["Judge each drive first from its own pictures, as above. Of one with a replay on main that you judge failed, open main's pictures too and say \"onMain\": true only when every failure you found in the drive shows in main's replay as well, and false when any does not. A failure accepted as on main does not hold the change (ADR-1313)."]
      : []),
    `Record it: quality take ${unsliced(brief.change)} --drives @<file>, the file holding {"review":${brief.review},"drives":[{"guardrail":"<id>","verdict":"passed|failed|inconclusive","why":"…","pictures":["<picture>"],"trace":"<what you did, step by step>"${replay ? `,"onMain":true|false` : ""}${minutes}} or {"guardrail":"<id>","fault":"why it could not run"${minutes}}]}`,
  ].join("\n");
}
