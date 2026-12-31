import { readFile, writeFile } from "node:fs/promises";
import type { Library } from "@storytree/library";
import { readCiOnRefresh } from "./on-refresh.js";
import { gitIn, repositoryOf, type Git, type GitHub } from "./read-ci.js";

export async function readProjectsCi({ projects, open, state, log, github, git = gitIn }: { projects: readonly { name: string; folder: string; identity: string }[]; open: (project: string) => Promise<Library>; state: string; log: (line: string) => void; github?: GitHub | undefined; git?: (folder: string) => Git }): Promise<void> {
  const lastRun = new Map<string, number>(await readFile(state, "utf8").then((text) => Object.entries<number>(JSON.parse(text))).catch(() => []));
  for (const { name, folder, identity } of projects) {
    try {
      if (repositoryOf(await git(folder)(["remote", "get-url", "origin"])) === undefined) throw new Error("its checkout's origin is not on GitHub");
      const reading = await readCiOnRefresh({ open: () => open(name), github, git, lastRun })(identity, folder);
      if (reading === undefined) continue;
      if (reading.written) log(`${name}: read ${reading.run} at commit ${reading.commit.slice(0, 12)}: ${reading.passing} contracts passing, ${reading.failing} failing, ${reading.notChecked} not checked`);
      else {
        lastRun.delete(identity);
        log(`${name}: ${reading.why}`);
      }
      await writeFile(state, JSON.stringify(Object.fromEntries(lastRun)));
    } catch (error) {
      log(`${name}: its CI was not read: ${(error as Error).message}`);
    }
  }
}
