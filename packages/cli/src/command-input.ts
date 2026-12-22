import { mounted, type Verb, type VerbInput, type VerbInputs } from "@storytree/library/verbs";

export { commandInput, type CommandGiven } from "@storytree/library/command-input";

export function commandUsage(declared: Verb<VerbInputs, never>): string {
  if (!mounted(declared.command)) throw new Error(`${mounted(declared.tool) ? declared.tool.name : "this verb"} has no command: ${declared.command.absent}`);
  if (declared.command.usage !== undefined) return declared.command.usage;
  const entries = Object.entries(declared.inputs);
  const words = entries.flatMap(([name, input]) => input.kind === "text" && input.word !== undefined ? [[input.word, spelt(input, `<${name}>`)] as const] : []).sort(([a], [b]) => a - b).map(([, word]) => word);
  const flags = entries.flatMap(([name, input]) => {
    if (input.kind === "switch") return [`[--${name}]`];
    if (input.kind === "yes-no") return [`--${name} yes|no`];
    if (input.kind === "fields") return ["--<field> <value> …"];
    if (input.kind === "count") return [input.optional ? `[--${name} <n>]` : `--${name} <n>`];
    return input.word !== undefined ? [] : [spelt(input, `--${name} <${name}>`)];
  });
  const { family, name } = declared.command;
  return [family, ...(name === family ? [] : [name]), ...words, ...flags].join(" ");
}

function spelt(input: VerbInput & { kind: "text" }, place: string): string {
  const many = input.many ? `${place} …` : place;
  return input.optional ? `[${many}]` : many;
}
