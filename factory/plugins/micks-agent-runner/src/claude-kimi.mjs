import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { laneSettings, readOptional } from "./engine.mjs";
import { KIMI_UNSET, kimiVariables } from "./kimi.mjs";

async function kimiKey({ home, env }) {
  if (env.KIMI_API_KEY) return env.KIMI_API_KEY;
  try { return JSON.parse((await readOptional(join(home, ".storytree", "secrets.json"))) || "{}").KIMI_API_KEY || ""; }
  catch { return ""; }
}

export async function claudeKimi(args, { home = homedir(), env = process.env, command = ["claude"] } = {}) {
  const key = await kimiKey({ home, env });
  if (!key) {
    process.stderr.write("claude-kimi: no KIMI_API_KEY in the environment or in ~/.storytree/secrets.json, so claude was not started\n");
    return 1;
  }
  const own = { ...env };
  for (const name of KIMI_UNSET) delete own[name];
  const child = spawn(command[0], [...command.slice(1), ...args], { stdio: "inherit", env: { ...own, ...kimiVariables(laneSettings({ home, env }), key) } });
  return new Promise((done, fail) => {
    child.on("error", fail);
    child.on("close", (code, signal) => done(code ?? (signal ? 128 : 1)));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  claudeKimi(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
