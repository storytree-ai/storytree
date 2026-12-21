import { existsSync } from "node:fs";
import path from "node:path";

export function fromFolder(argv, { root, cwd }) {
  const inside = path.relative(root, cwd);
  if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside)) return [...argv];
  return argv.map((arg) => {
    if (arg.startsWith("-")) return arg;
    const resolved = path.resolve(cwd, arg);
    if (!existsSync(resolved)) return arg;
    return path.relative(root, resolved).split(path.sep).join("/");
  });
}
