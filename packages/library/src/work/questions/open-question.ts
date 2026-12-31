import type { SchemaRecord } from "../../records/index.js";
import type { VerbAnswer } from "../../verbs/verb.js";

interface Asking {
  readonly library: {
    get(id: string): Promise<SchemaRecord | null>;
    holds(): Promise<{ readonly heldOn: Readonly<Record<string, readonly string[]>> }>;
  };
  presenterOf(question: SchemaRecord<"question">): Promise<{ readonly session: string; readonly label: string; readonly since: string } | undefined>;
}

const QUESTION_WORDS = ["stakes", "statement", "context", "options", "analogy", "diagram", "recommendation", "answer"] as const;

export async function openQuestion(question: SchemaRecord<"question">, { library, presenterOf }: Asking): Promise<VerbAnswer> {
  const fields = question.fields as Readonly<Record<string, unknown>>;
  const presenter = await presenterOf(question);
  const settled = typeof fields.settledAt === "string" ? `, settled ${fields.settledAt}${typeof fields.settledBy === "string" ? ` by ${fields.settledBy}` : ""}` : "";
  const holding = Object.entries((await library.holds()).heldOn).flatMap(([increment, on]) => (on.includes(question.id) ? [increment] : []));
  const out = [`Question "${String(fields.title)}" (${question.id}):`, `On ${String(fields.arc)}, ${String(fields.lifecycle)}${settled}.`];
  for (const name of QUESTION_WORDS) {
    if (typeof fields[name] === "string") out.push(`${name[0]?.toUpperCase()}${name.slice(1)}: ${fields[name]}`);
  }
  if (holding.length > 0) out.push(`Holding: ${holding.join(", ")}`);
  const links = question.fields.links ?? [];
  if (links.length > 0) {
    const named = await Promise.all(links.map(async (id) => {
      const fields = (await library.get(id))?.fields as Readonly<Record<string, unknown>> | undefined;
      return fields === undefined ? `${id} (no longer live)` : `${String(fields.title ?? fields.term)} [${id}]`;
    }));
    out.push(`Evidence: ${named.join(", ")}`);
  }
  if (presenter !== undefined) out.push(`Being put to the owner by ${presenter.label} session ${presenter.session} since ${presenter.since}: do not ask him again.`);
  return { text: out.join("\n"), data: { question: { id: question.id, ...fields, holding, ...(presenter === undefined ? {} : { presenter }) } } };
}
