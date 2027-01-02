import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const RECORDING = fileURLToPath(new URL("../../../../../../packages/base-dev-loop/src/repeat-new-tests.mjs", import.meta.url));

export const COPIED_TO = "factory/plugins/voice";

export const LOST_COPY = { commit: "1".repeat(40), folder: "their-repository/plugins/voice", to: COPIED_TO, tree: "2".repeat(40) };

export const MOVED_LIST = "packages/base-dev-loop/moved-tests.json";

export const NAMES_LOST_COPY = [LOST_COPY.commit, LOST_COPY.folder, "--moved-from", `--to ${COPIED_TO}`];

function repository(files: Record<string, string>): { dir: string; git: (...args: string[]) => void } {
  const dir = mkdtempSync(join(tmpdir(), "qa-copied-"));
  const git = (...args: string[]) => void execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  put(dir, files);
  git("add", "-A");
  git("commit", "-qm", "base");
  return { dir, git };
}

export function put(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

export async function copiedCheckout(theirs: Record<string, string>, mine: Record<string, string>): Promise<string> {
  const under = (folder: string, files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([file, text]) => [`${folder}/${file}`, text]));
  const there = repository(under("plugins/voice", theirs));
  const own = repository({ "packages/base-dev-loop/package.json": "{}\n" });
  own.git("update-ref", "refs/remotes/origin/main", "HEAD");
  put(own.dir, under(COPIED_TO, mine));
  own.git("add", "-A");
  execFileSync(process.execPath, [RECORDING, "--moved-from", join(there.dir, "plugins", "voice"), "--to", COPIED_TO], { cwd: own.dir, stdio: "pipe" });
  own.git("add", "-A");
  own.git("commit", "-qm", "change");
  await removeTemp(there.dir);
  return own.dir;
}
