import type { SchemaRecords, WriteOptions } from "../../records/index.js";
import type { HealthRecord } from "./health-record.js";

export type ContractResult = "red" | "green";

export async function reportContract(
  library: Pick<HealthRecord, "reportHealth" | "health"> & Pick<SchemaRecords, "get">,
  { contract, result, note }: { readonly contract: string; readonly result: ContractResult; readonly note?: string },
  caller: { readonly writer: WriteOptions; readonly session: string; readonly harness?: string },
): Promise<{ text: string; data: { reported: "failing" | "passing" } }> {
  await library.reportHealth(contract, result === "red" ? "failing" : "passing", {
    ...caller.writer,
    by: `${caller.harness ?? "agent"} ${caller.session}`,
    ...(note === undefined ? {} : { note }),
  });
  const { title, description } = ((await library.get(contract))?.fields ?? {}) as { title?: string; description?: string };
  const named = title === undefined ? contract : `"${title}" (${contract})`;
  const { verified } = await library.health(contract);
  const seen = verified.at === undefined || verified.state === "not-checked" ? "storytree's own run has not verified it yet" : `storytree's own run last verified it ${verified.state} at ${verified.at}`;
  const ask = description === undefined || description.trim() === "" ? ` ${named} has no description: say in one line what wrong fix its test catches, and save it as its description with edit_plan, or \`storytree library edit ${contract} --description …\`.` : "";
  return result === "red"
    ? { text: `Reported ${named} red: your report, and ${seen}. Run \`storytree health local\` in your shell so the plan shows a verified red, then make it pass and report it green.${ask}`, data: { reported: "failing" } }
    : { text: `Reported ${named} green: your report, a claim until storytree's own run confirms it (${seen}). Run \`storytree health local\` in your shell.${ask}`, data: { reported: "passing" } };
}
