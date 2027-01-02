import { outageSaidOnce } from "@storytree/library/connection-error";

export const RELEASE_CHECK_EVERY_MS = 3 * 60_000;

export function keepCheckingReleases({ updater, log, waiting, every = RELEASE_CHECK_EVERY_MS }: {
  updater: { check(): Promise<string>; stop(): void };
  log: { info(line: string): void; error(error: unknown): void };
  waiting: () => string;
  every?: number;
}): { stop(): void } {
  const outage = outageSaidOnce((line, ...error) => log.error(error.length > 0 ? error[0] : `releases: ${line}`));
  const check = async (): Promise<void> => {
    try {
      const answer = await updater.check();
      outage.answered();
      if (answer === "waiting") log.info(waiting());
    } catch (error) { outage.failed("the release check failed", error); }
  };
  const timer = setInterval(() => void check(), every);
  timer.unref();
  void check();
  return { stop: () => { clearInterval(timer); updater.stop(); } };
}

export async function followAgentTools({ follow, log }: {
  follow: () => Promise<{ readonly moved: readonly string[]; readonly notMoved: readonly { readonly agent: string; readonly reason: string }[] } | undefined>;
  log: { log(line: string): void; error(line: string): void };
}): Promise<void> {
  try {
    const followed = await follow();
    if (followed !== undefined && followed.moved.length > 0) {
      const names = followed.moved.length === 1 ? followed.moved[0] : `${followed.moved.slice(0, -1).join(", ")} and ${followed.moved.at(-1)}`;
      log.log(`${names} now ${followed.moved.length === 1 ? "runs" : "run"} this build's copy of the agent tools`);
    }
    for (const { agent, reason } of followed?.notMoved ?? []) log.error(`${agent} still runs an older copy of the agent tools, tried again at the next start: ${reason}`);
  } catch (error) { log.error(`Agent tools could not be pointed at this build's: ${error instanceof Error ? error.message : String(error)}`); }
}

export function channelOffered({ smoke, installed }: { smoke: boolean; installed: boolean }): boolean {
  return !smoke && installed;
}
