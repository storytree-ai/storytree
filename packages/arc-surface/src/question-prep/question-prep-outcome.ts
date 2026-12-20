import type { Attempt, AttemptOutcome, NamedAttempt, PrepFiles, PrepSummary, Settlement } from "./question-prep.js";

export function outcomeOf(name: string, attempt: Attempt, files: PrepFiles, at: string, code: number | undefined, report: boolean, terminal: boolean, ended: boolean, sessionId?: string, diagnostic?: string, note?: string): AttemptOutcome {
  let reason: string;
  let state: "failed" | "succeeded" = "failed";
  if (code === 0 && report) {
    state = "succeeded";
    reason = `run ${name} wrote its report`;
  } else if (code === 0) {
    reason = ended ? `run ${name} ended with exit 0 but no report` : `run ${name} is terminal with no end mark and no report`;
  } else if (!ended && terminal) {
    reason = `run ${name} is terminal with no end mark${code === undefined ? "" : ` and exit code ${code}`}`;
  } else if (code === undefined) {
    reason = `run ${name} ended with no exit status`;
  } else {
    reason = `run ${name} ended with exit code ${code}`;
  }
  return {
    state,
    at,
    ...(code === undefined ? {} : { code }),
    reason,
    ...(note === undefined ? {} : { note }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(diagnostic === undefined ? {} : { diagnostic }),
    questions: attempt.questions,
    files,
  };
}

function summaryOf(named: NamedAttempt): PrepSummary {
  const outcome = named.attempt.outcome!;
  return {
    run: named.name,
    ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
    ...(outcome.diagnostic === undefined ? {} : { diagnostic: outcome.diagnostic }),
    questions: outcome.questions,
    files: outcome.files,
  };
}

export function outcomeNote(name: string, outcome: AttemptOutcome): string {
  return [
    `${outcome.reason}`,
    ...(outcome.sessionId === undefined ? [] : [`session ${outcome.sessionId}`]),
    ...(outcome.diagnostic === undefined ? [] : [`diagnostic ${outcome.diagnostic}`]),
    `[attempt=${name}]`,
  ].join("; ");
}

function outcomeLine(named: NamedAttempt): string {
  const outcome = named.attempt.outcome!;
  const attempt = named.attempt.launch?.state === "failed" ? `; [attempt=${named.name}]` : "";
  return `- ${outcome.reason}${attempt}${outcome.sessionId === undefined ? "" : `; session ${outcome.sessionId}`}${outcome.diagnostic === undefined ? "" : `; diagnostic ${outcome.diagnostic}`}`;
}

export function visibilityOf(attempts: readonly NamedAttempt[], current: ReadonlySet<string>): Omit<Settlement, "running" | "retried"> {
  const unresolved = attempts.filter((named) => named.attempt.outcome?.state === "failed" && named.attempt.resolvedAt === undefined);
  const concerns = unresolved.filter((named) => current.has(named.name));
  const standing = unresolved.filter((named) => !current.has(named.name));
  const lines = [
    ...(concerns.length === 0 ? [] : ["Concerns:", ...concerns.map(outcomeLine)]),
    ...(standing.length === 0 ? [] : ["Standing:", ...standing.map(outcomeLine)]),
  ];
  return { concerns: concerns.map(summaryOf), standing: standing.map(summaryOf), said: lines.length === 0 ? "" : `\n${lines.join("\n")}` };
}

export function withConcern(settled: Settlement, named: NamedAttempt): Settlement {
  const said = settled.said.startsWith("\nConcerns:\n")
    ? settled.said.replace("\nConcerns:\n", `\nConcerns:\n${outcomeLine(named)}\n`)
    : `\nConcerns:\n${outcomeLine(named)}${settled.said}`;
  return { ...settled, concerns: [summaryOf(named), ...settled.concerns], said };
}
