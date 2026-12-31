import { readFile, writeFile } from "node:fs/promises";
import type { Library } from "@storytree/library";
import { readCiOnRefresh } from "./on-refresh.js";
import { gitIn, type Git, type GitHub } from "./read-ci.js";

export async function readProjectsCi({ projects, open, state, log, github, git = gitIn }: { projects: readonly { name: string; folder: string }[]; open: (project: string) => Promise<Library>; state: string; log: (line: string) => void; github?: GitHub | undefined; git?: (folder: string) => Git }): Promise<void> {
  const lastRun = new Map<string, number>(Object.entries(await readFile(state, "utf8").then(JSON.parse).catch(() => ({}))));
  const look = readCiOnRefresh({ open, github, git, lastRun });
  for (const { name, folder } of projects) {
    try {
      const reading = await look(name, folder);
      if (reading === undefined) continue;
      if (reading.written) log(`${name}: read ${reading.run} at commit ${reading.commit.slice(0, 12)}: ${reading.passing} contracts passing, ${reading.failing} failing, ${reading.notChecked} not checked`);
      else {
        lastRun.delete(name);
        log(`${name}: ${reading.why}`);
      }
      await writeFile(state, JSON.stringify(Object.fromEntries(lastRun)));
    } catch (error) {
      log(`${name}: its CI was not read: ${(error as Error).message}`);
    }
  }
}
