import { homedir } from "node:os";
import path from "node:path";

export function codexHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return env.CODEX_HOME || path.join(home, ".codex");
}
