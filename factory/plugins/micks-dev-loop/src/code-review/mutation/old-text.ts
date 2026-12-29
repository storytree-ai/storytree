import { execFileSync } from "node:child_process";

export function textAt(root: string, commit: string, file: string): string | null | undefined {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  try {
    return git("show", `${commit}:./${file}`);
  } catch {
    try {
      return git("ls-tree", "--name-only", commit, "--", `./${file}`) === "" ? null : undefined;
    } catch {
      return undefined;
    }
  }
}
