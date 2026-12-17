import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import type { Describer } from "./describe.js";

const INSTRUCTION = `You are describing functions from a TypeScript/JavaScript codebase so that functions doing the same job can later be found by comparing the descriptions' meaning.

For each function in the batch, write ONE line of at most 30 words saying what job it does: what it takes in, and what it returns or causes. Use plain, generic words for the job (for example: "Runs git with the given arguments in a folder and returns its trimmed output, or nothing if git fails."). Do not repeat the function's own name or its variable names, and do not describe its style, language or structure. Describe each function on its own; do not compare it with others in the batch.

Answer with one JSON object per line and nothing else: {"id": "<the function's id>", "d": "<its description>"}.

Each function follows as "### <id>" on a line, then its code.
`;

const ARGUMENTS = ["-p", "--model", "haiku", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"];

export interface ClaudeDescriberOptions {
  readonly command?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
}

async function tokenOf(env: NodeJS.ProcessEnv, home: string): Promise<string> {
  if (env.CLAUDE_CODE_OAUTH_TOKEN !== undefined && env.CLAUDE_CODE_OAUTH_TOKEN !== "") return env.CLAUDE_CODE_OAUTH_TOKEN;
  const secrets = await readFile(path.join(home, ".storytree", "secrets.json"), "utf8").then((text) => JSON.parse(text) as { CLAUDE_CODE_OAUTH_TOKEN?: unknown }, () => ({}) as { CLAUDE_CODE_OAUTH_TOKEN?: unknown });
  if (typeof secrets.CLAUDE_CODE_OAUTH_TOKEN === "string" && secrets.CLAUDE_CODE_OAUTH_TOKEN !== "") return secrets.CLAUDE_CODE_OAUTH_TOKEN;
  throw new Error(`no lane token: set CLAUDE_CODE_OAUTH_TOKEN, or put it in ${path.join(home, ".storytree", "secrets.json")}`);
}

function run(command: string, cwd: string, env: NodeJS.ProcessEnv, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, ARGUMENTS, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${command} exited ${code}: ${err.trim()}`))));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

function answersIn(output: string, sent: ReadonlySet<string>): Map<string, string> {
  const answers = new Map<string, string>();
  for (const line of output.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const { id, d } = JSON.parse(line.trim()) as { id?: unknown; d?: unknown };
      if (typeof id === "string" && typeof d === "string" && sent.has(id)) answers.set(id, d);
    } catch {
      continue;
    }
  }
  return answers;
}

export function claudeDescriber(options: ClaudeDescriberOptions = {}): Describer {
  const env = options.env ?? process.env;
  return async (batch) => {
    const token = await tokenOf(env, options.home ?? homedir());
    const { ANTHROPIC_API_KEY: _key, ...rest } = env;
    const cwd = await mkdtemp(path.join(tmpdir(), "twins-describer-"));
    try {
      const prompt = `${INSTRUCTION}\n${batch.map(({ id, code }) => `### ${id}\n${code}\n`).join("\n")}`;
      const output = await run(options.command ?? env.STORYTREE_DESCRIBER_COMMAND ?? "claude", cwd, { ...rest, CLAUDE_CODE_OAUTH_TOKEN: token }, prompt);
      return answersIn(output, new Set(batch.map(({ id }) => id)));
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
}
