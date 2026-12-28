import type { FieldsOf, Library, WriteOptions } from "@storytree/library";

export type Experiment = FieldsOf<"experiment">;

export class ExperimentRefusal extends Error {}

async function experimentOf(library: Library, id: string): Promise<Experiment> {
  const record = await library.get(id);
  if (record === null || record.type !== "experiment") throw new ExperimentRefusal(`${id} is no live experiment in this library: write one with \`storytree library new experiment\``);
  return record.fields as Experiment;
}

export async function freeze(library: Library, id: string, writer: WriteOptions, now = new Date()): Promise<string> {
  const { frozen } = await experimentOf(library, id);
  if (frozen !== undefined) throw new ExperimentRefusal(`experiment ${id} is already frozen at ${frozen}`);
  const stamp = now.toISOString();
  await library.editNote(id, { frozen: stamp }, writer);
  return stamp;
}
