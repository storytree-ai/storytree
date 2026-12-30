import { type FieldsOf, inProject, liveRecord, type SchemaRecord, type SchemaRecords } from "../../records/index.js";

export interface RuleRetirement {
  readonly rule: string;
  readonly why: string;
}

export interface QuestionRetiredByRule extends RuleRetirement {
  readonly id: string;
  readonly title: string;
  readonly arc: string;
  readonly at: string;
}

const HIS_BASES: ReadonlySet<string> = new Set(["owner-directed", "owner-ratified"]);

function isHis(decision: SchemaRecord<"decision">, byId: ReadonlyMap<string, SchemaRecord<"decision">>, through: ReadonlySet<string> = new Set()): boolean {
  const { authority, supersedes = [] } = decision.fields;
  if (authority !== undefined) return HIS_BASES.has(authority.basis === "brought-across" ? authority.broughtFrom!.basis : authority.basis);
  if (supersedes.length === 0 || through.has(decision.id)) return false;
  const deeper = new Set(through).add(decision.id);
  return supersedes.every((id) => {
    const old = byId.get(id);
    return old !== undefined && isHis(old, byId, deeper);
  });
}

export async function refuseUnlessRuleAnswers(records: SchemaRecords, id: string, { rule }: RuleRetirement): Promise<SchemaRecord<"question">> {
  if (!rule) throw new RangeError("no rule is cited: the prep retires a question only by citing a decision of the owner's");
  const question = await liveRecord(records, id, ["question"]);
  if (question === null) throw new RangeError(`${JSON.stringify(id)} is not an open question: no question of that id is live${inProject(records.project) || " here"}`);
  if (question.fields.lifecycle === "settled") throw new RangeError(`question ${JSON.stringify(id)} is settled, so it is not open: its answer stands`);
  const decisions = await records.list("decision");
  const byId = new Map(decisions.map((decision) => [decision.id, decision]));
  const cited = byId.get(rule);
  const named = `rule ${JSON.stringify(rule)}`;
  if (cited === undefined) throw new RangeError(`${named} is not a live decision${inProject(records.project)}`);
  if (decisions.some(({ fields }) => fields.status === "accepted" && fields.supersedes?.includes(rule) === true)) throw new RangeError(`${named} is superseded: cite what replaced it`);
  if (cited.fields.status !== "accepted") throw new RangeError(`${named} is ${cited.fields.status}, not accepted`);
  if (!isHis(cited, byId)) throw new RangeError(`${named} is not his: the owner neither directed nor ratified it, and it does not only restate decisions he did`);
  return question;
}

export async function questionsRetiredByRule(records: SchemaRecords): Promise<QuestionRetiredByRule[]> {
  const retirements = await records.history({ types: ["question"], actions: ["retired"] });
  const live = new Set((await records.select("question", [])).map(({ id }) => id));
  const listed = new Map<string, QuestionRetiredByRule>();
  const marks = new Set<string>();
  for (const { recordId: id, record } of retirements) {
    const { title, arc, retiredByPrep } = record.fields as FieldsOf<"question">;
    listed.delete(id);
    if (retiredByPrep === undefined) continue;
    const mark = `${id} ${retiredByPrep.at}`;
    if (!marks.has(mark) && !live.has(id)) listed.set(id, { id, title, arc, ...retiredByPrep });
    marks.add(mark);
  }
  return [...listed.values()].sort((a, b) => b.at.localeCompare(a.at));
}
