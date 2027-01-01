import { readFile, writeFile } from "node:fs/promises";
import { contractHealth } from "@storytree/contract-health";
import type { Library } from "@storytree/library";
import { noGreenReports, plannedContracts, type Plan } from "./no-green.js";
import { readCiOnRefresh } from "./on-refresh.js";
import { ghApi, gitIn, repositoryOf, type Git, type GitHub } from "./read-ci.js";

export async function readProjectsCi({ projects, open, state, log, github = ghApi(), git = gitIn, now = () => new Date() }: { projects: readonly { name: string; folder: string; identity: string }[]; open: (project: string) => Promise<Library>; state: string; log: (line: string) => void; github?: GitHub | undefined; git?: (folder: string) => Git; now?: () => Date }): Promise<void> {
  const lastRun = new Map<string, number>(await readFile(state, "utf8").then((text) => Object.entries<number>(JSON.parse(text))).catch(() => []));
  const reportNoGreen = await noGreenReports({ state, github, now });
  for (const { name, folder, identity } of projects) {
    let repository: string | undefined;
    let failure: string | undefined;
    let opened: Promise<Library> | undefined;
    let planned: Promise<Plan> | undefined;
    const library = () => (opened ??= open(name));
    const plan = () => (planned ??= library().then((held) => contractHealth(held).projectTree()));
    try {
      repository = repositoryOf(await git(folder)(["remote", "get-url", "origin"]));
      if (repository === undefined) throw new Error("its checkout's origin is not on GitHub");
      const held = lastRun.get(identity);
      const reading = await readCiOnRefresh({ open: library, github, git, lastRun })(identity, folder);
      if (reading !== undefined) {
        if (reading.written) {
          const notChecked = plannedContracts(await plan()).filter(({ health }) => health.verified.state === "not-checked").length;
          log(`${name}: read ${reading.run} at commit ${reading.commit.slice(0, 12)}: ${reading.passing} contracts passing, ${reading.failing} failing, ${notChecked} not checked`);
        } else {
          if (held === undefined) lastRun.delete(identity);
          else lastRun.set(identity, held);
          failure = reading.why;
          log(`${name}: ${reading.why}`);
        }
        await writeFile(state, JSON.stringify(Object.fromEntries(lastRun)));
      }
    } catch (error) {
      failure = (error as Error).message;
      log(`${name}: its CI was not read: ${failure}`);
    }
    if (repository === undefined) continue;
    try {
      await reportNoGreen({ name, identity, repository, read: lastRun.get(identity), failure, opened: () => opened !== undefined, library, plan });
    } catch (error) {
      const { message } = error as Error;
      if (message !== failure) log(`${name}: its lack of a green part was not reported: ${message}`);
    }
  }
}
