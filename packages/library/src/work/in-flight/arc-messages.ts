import type { SchemaRecord, SchemaRecords, Transactions } from "../../records/index.js";

export interface ArcMessage {
  readonly record: SchemaRecord;
  readonly project: string;
}

interface MessageProject {
  readonly name: string;
  readonly transactions: Transactions;
  readonly records: SchemaRecords;
  readonly factory: MessageProject | undefined;
}

export async function arcMessages(project: MessageProject, id: string): Promise<ArcMessage[]> {
  const [local, external, replaced] = await Promise.all([
    placedIn(project, id, true, project.name),
    project.factory === undefined ? [] : placedIn(project.factory, id, false, project.name),
    replacedIn(project, project.factory),
  ]);
  return [...local, ...external].filter(({ record }) => !replaced.has(record.id)).sort((one, other) =>
    one.record.createdAt.localeCompare(other.record.createdAt) || one.record.id.localeCompare(other.record.id) || one.project.localeCompare(other.project),
  );
}

const named = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : typeof value === "string" ? [value] : []);

async function replacedIn(...projects: (MessageProject | undefined)[]): Promise<Set<string>> {
  const replaced = new Set<string>();
  for (const project of projects) {
    if (project === undefined) continue;
    const [voices, feedback, fyis, questions] = await Promise.all([project.transactions.list("voice.note"), project.transactions.list("feedback"), project.records.list("fyi"), project.records.list("question")]);
    for (const { fields } of voices) for (const id of named(fields["supersedes"])) replaced.add(id);
    for (const { fields } of [...feedback, ...fyis, ...questions]) for (const id of named(fields["replaces"])) replaced.add(id);
    for (const { fields } of [...fyis, ...questions]) for (const id of named(fields["answers"])) replaced.add(id);
  }
  return replaced;
}

async function placedIn(project: MessageProject, arc: string, local: boolean, product: string): Promise<ArcMessage[]> {
  const [placed, fyis, questions] = await Promise.all([
    project.transactions.list(["feedback", "voice.note"], { where: { arc } }),
    local ? project.records.list("fyi") : Promise.resolve([]),
    local ? project.records.list("question") : Promise.resolve([]),
  ]);
  const onArc = [...fyis, ...questions].filter(({ fields }) => fields["arc"] === arc).map((record): ArcMessage => ({ record, project: project.name }));
  const notes = placed
    .filter(({ fields }) => local ? fields["arcProject"] === undefined || fields["arcProject"] === product : fields["arcProject"] === product)
    .map((record) => ({ record: project.records.current(record), project: project.name }));
  return [...notes, ...onArc];
}
