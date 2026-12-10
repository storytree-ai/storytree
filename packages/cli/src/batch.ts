import { StringDecoder } from "node:string_decoder";

import { printable } from "@storytree/library/printable";

import type { Io } from "./door.js";

interface Request {
  readonly id: string | null;
  readonly argv?: readonly string[];
  readonly problem?: string;
}

function requestOf(line: string): Request {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (thrown) {
    return { id: null, problem: `a batch line is a JSON request {"id": string, "argv": string[]}: ${thrown instanceof Error ? thrown.message : String(thrown)}` };
  }
  const object = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  if (object === undefined) return { id: null, problem: 'a batch line is a JSON object {"id": string, "argv": string[]}' };
  const id = typeof object.id === "string" ? object.id : null;
  if (id === null) return { id, problem: 'a batch request needs an "id" string' };
  if (!Array.isArray(object.argv) || !object.argv.every((word) => typeof word === "string")) return { id, problem: 'a batch request needs an "argv" array of strings' };
  if (object.argv[0] === "batch") return { id, problem: "a batch cannot run inside a batch" };
  return { id, argv: object.argv as string[] };
}

export async function batch(
  given: Io,
  input: NodeJS.ReadableStream,
  run: (argv: readonly string[], io: Io) => Promise<number>,
): Promise<number> {
  const running: Promise<void>[] = [];
  const answer = (id: string | null, code: number, out: string, err: string) => given.out(`${JSON.stringify({ id, code, out, err })}\n`);
  const handle = (line: string): void => {
    if (line.trim() === "") return;
    const request = requestOf(line);
    if (request.argv === undefined) {
      answer(request.id, 2, "", `${request.problem}\n`);
      return;
    }
    let out = "";
    let err = "";
    const captured: Io = {
      cwd: given.cwd,
      ...(given.script === undefined ? {} : { script: given.script }),
      terminal: false,
      out: (text) => { out += printable(text); },
      err: (text) => { err += printable(text); },
    };
    running.push(run(request.argv, captured).then((code) => answer(request.id, code, out, err)));
  };
  const decoder = new StringDecoder("utf8");
  let pending = "";
  for await (const chunk of input) {
    pending += typeof chunk === "string" ? chunk : decoder.write(chunk);
    let end = pending.indexOf("\n");
    while (end !== -1) {
      handle(pending.slice(0, end));
      pending = pending.slice(end + 1);
      end = pending.indexOf("\n");
    }
  }
  pending += decoder.end();
  handle(pending);
  await Promise.all(running);
  return 0;
}
