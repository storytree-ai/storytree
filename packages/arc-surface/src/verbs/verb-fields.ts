import { VerbRefusal } from "@storytree/library/verbs";
import type { WaitFor } from "@storytree/library";

export const NO_TOOL = "the MCP server's own plan tools do this";

export function fieldsOf(given: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(given)) if (value !== undefined) fields[name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
  return fields;
}

export function rulesOf(value: string | undefined): { rules?: string | undefined } {
  if (value === undefined) return {};
  return { rules: value === "none" ? undefined : value };
}

export function wholeNumberOf(value: string): number | undefined {
  if (!/^[1-9]\d*$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

export function actionRankOf(flag: string, value: string | undefined): { rank?: number } {
  if (value === undefined) return {};
  const rank = wholeNumberOf(value);
  if (rank === undefined) throw new VerbRefusal(`--${flag} is a whole number of 1 or more (1 first); not "${value}"`, { misuse: true });
  return { rank };
}

export function releasedBy(releaser: WaitFor["releaser"]): string {
  return releaser === "owner" ? "the owner" : "an outside event";
}

export function releaserOf(on: string | undefined, releaser: string | undefined): WaitFor["releaser"] | undefined {
  if ((on !== undefined) === (releaser !== undefined)) throw new VerbRefusal("give exactly one of --on and --for", { misuse: true });
  if (releaser === undefined || releaser === "owner" || releaser === "event") return releaser;
  throw new VerbRefusal(`--for is owner or event, not "${releaser}"`, { misuse: true });
}

export function needed(value: string | undefined, name: string): string {
  if (value === undefined) throw new VerbRefusal(`this needs --${name}`, { misuse: true });
  return value;
}
