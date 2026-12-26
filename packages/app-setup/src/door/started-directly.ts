import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function startedDirectly(url: string): boolean {
  return process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(url);
}
