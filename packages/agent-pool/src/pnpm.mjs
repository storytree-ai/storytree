import { existsSync } from "node:fs";
import { posix } from "node:path";

export function pnpmCommand(args, { platform = process.platform, path = process.env.PATH ?? "", execPath = process.execPath, exists = existsSync } = {}) {
  if (platform === "win32") return ["pnpm", args];
  const onPath = path.split(":").some((folder) => folder && exists(posix.join(folder, "pnpm")));
  return onPath ? ["pnpm", args] : [posix.join(posix.dirname(execPath), "corepack"), ["pnpm", ...args]];
}
