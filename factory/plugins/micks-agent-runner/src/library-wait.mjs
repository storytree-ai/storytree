import { realpathSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { ConnectionError, isUnreachable } from "@storytree/library/connection-error";

import { withLibrary } from "./feed.mjs";

const RETRY = 30_000;
const TRY = 60_000;
const CALL = 9 * 60_000;
const HOUR = 60 * 60_000;
const COMMAND = "node --import tsx factory/plugins/micks-agent-runner/src/library-wait.mjs";

const refusedStatus = (error) => error instanceof ConnectionError && error.problem === "access" ? /\(HTTP (\d+)\)/.exec(error.message)?.[1] : undefined;

export function whyOut(error) {
  if (refusedStatus(error)) return "refused";
  if (isUnreachable(error)) return "unreachable";
}

export async function main(args, { now = Date.now, sleep = wait, out = console.log, open = () => withLibrary("storytree", () => {}) } = {}) {
  const called = now();
  const since = args.length ? Date.parse(args[1]) : called;
  if (args.length && !(args.length === 2 && args[0] === "--since" && since <= called)) {
    out(`usage: ${COMMAND} [--since <time, not in the future>]`);
    return 2;
  }
  const over = since + HOUR;
  const attempt = () => Promise.race([open(), sleep(TRY).then(() => { throw new ConnectionError("timeout", "no answer within a minute"); })]);
  for (;;) {
    try {
      await attempt();
      out(`the library answers again, after ${Math.round((now() - since) / 60_000)} minutes: carry on where you were`);
      return 0;
    } catch (error) {
      const why = whyOut(error);
      const said = String(error.message).split("\n")[0];
      if (!why) {
        out(said);
        return 2;
      }
      const cause = `${why === "refused" ? `Cloudflare Access refused this lane's token (HTTP ${refusedStatus(error)})` : "the library cannot be reached"}: ${said}`;
      if (now() >= over) {
        out(`the hour is over, ${cause}`);
        return 1;
      }
      const pause = Math.min(RETRY, over - now());
      const left = called + CALL - now();
      if (pause >= left) {
        await sleep(Math.max(0, left));
        out(`still out, ${cause} Now run: ${COMMAND} --since ${new Date(since).toISOString()}`);
        return 75;
      }
      await sleep(pause);
    }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
