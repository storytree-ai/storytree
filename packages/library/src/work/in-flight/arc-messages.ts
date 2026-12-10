import type { Project } from "../../project/index.js";
import type { SchemaRecord } from "../../records/index.js";

export interface ArcMessage {
  readonly record: SchemaRecord;
  readonly project: string;
}

type MessageProject = Pick<Project, "name" | "transactions" | "records" | "factory">;

export async function arcMessages(project: MessageProject, id: string): Promise<ArcMessage[]> {
  const local = await placedIn(project, id, true, project.name);
  const external = project.factory === undefined ? [] : await placedIn(project.factory, id, false, project.name);
  return [...local, ...external].sort((one, other) =>
    one.record.createdAt.localeCompare(other.record.createdAt) || one.record.id.localeCompare(other.record.id) || one.project.localeCompare(other.project),
  );
}

async function placedIn(project: MessageProject, arc: string, local: boolean, product: string): Promise<ArcMessage[]> {
  const [placed, voices] = await Promise.all([
    project.transactions.list(["feedback", "voice.note"], { where: { arc } }),
    project.transactions.list("voice.note"),
  ]);
  const superseded = new Set(voices.flatMap(({ fields }) => Array.isArray(fields["supersedes"]) ? fields["supersedes"].filter((id): id is string => typeof id === "string") : []));
  return placed
    .filter(({ fields }) => local ? fields["arcProject"] === undefined || fields["arcProject"] === product : fields["arcProject"] === product)
    .filter(({ id, type }) => type !== "voice.note" || !superseded.has(id))
    .map((record) => ({ record: project.records.current(record), project: project.name }));
}
