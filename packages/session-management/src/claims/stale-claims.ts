import type { Library } from "@storytree/library";

import type { ActivityLog } from "../activity/index.js";
import { holdersOf, isMainBranch, LogFold, type Claim, type Restart } from "../fold/readings.js";
import { idleAfterMs } from "@storytree/project-and-caller";
import { foldLines } from "../sessions/session-lines.js";
import { COMMANDS_MS, isClosed, reapDead, thisRestart } from "./claims.js";
import { standing as standingLines } from "./standing.js";
import { ghAllOpenPulls, type AllOpenPulls, type OpenPull } from "./merges.js";

export interface StaleClaim {
  readonly increment: string;
  readonly holder: string;
  readonly label: string;
  readonly reason: string;
  readonly since: string;
  readonly branch?: string;
  readonly lastSeenAt: string;
  readonly route: "release" | "ask";
  readonly ended?: true;
  readonly closed?: true;
}

export interface StaleWorklist {
  readonly claims: StaleClaim[];
  readonly pullsUnread?: true;
}

export interface StaleOptions {
  readonly now?: Date;
  readonly quietMs?: number;
  readonly restarted?: Restart;
  readonly allOpenPulls?: AllOpenPulls;
}

export async function staleClaims(context: { readonly log: ActivityLog; readonly project: string; readonly folder: string; readonly library?: Library }, options: StaleOptions = {}): Promise<StaleWorklist> {
  const { log, project } = context;
  const now = options.now ?? new Date();
  const quietMs = options.quietMs ?? idleAfterMs();
  await reapDead(log, project, { now, quietMs, ...(options.restarted === undefined ? {} : { restarted: options.restarted }) });
  const claimLines = await standingLines(log.reading(project));
  const holders = holdersOf(claimLines);
  if (holders.length === 0) return { claims: [] };
  const [lines, beats] = await Promise.all([foldLines(log.reading(project), holders, new Date(now.getTime() - COMMANDS_MS).toISOString()), log.beats.of(project, holders)]);
  const fold = LogFold.fromBounded(lines, claimLines);
  const restarted = options.restarted ?? thisRestart();
  const onIncrements = fold.claims({ now, quietMs, beats, ...(restarted === undefined ? {} : { restarted }) })
    .filter((claim): claim is Claim & { increment: string } => claim.increment !== undefined);
  const { library } = context;
  const closedOn = new Set(library === undefined ? [] : (await Promise.all(onIncrements.map(async (claim) => ((await isClosed(library, claim.increment)) ? [claim.increment] : [])))).flat());
  const onClosed = onIncrements.filter((claim) => closedOn.has(claim.increment));
  const quiet = onIncrements.filter((claim) => !closedOn.has(claim.increment) && claim.holder === "idle");
  if (quiet.length === 0 && onClosed.length === 0) return { claims: [] };
  const sessions = new Map(fold.sessions({ now }).map((session) => [session.session, session]));
  const branchesOf = (claim: Claim): readonly string[] =>
    claim.branch !== undefined && !isMainBranch(claim.branch) ? [claim.branch] : sessions.get(claim.session)?.branches ?? [];
  const pulls: ReadonlyMap<string, OpenPull> | undefined = quiet.some((claim) => claim.branch !== undefined || branchesOf(claim).length > 0)
    ? await (options.allOpenPulls ?? ghAllOpenPulls)(context.folder).catch(() => undefined)
    : new Map();
  const claims = quiet
    .filter((claim) => !branchesOf(claim).some((branch) => pulls?.has(branch)))
    .map((claim): StaleClaim => {
      const session = sessions.get(claim.session);
      const gone = session?.state === "gone" || session?.closeOut?.verified === true;
      const ended = !gone && claim.quiet?.because === "stopped" && now.getTime() - Date.parse(claim.quiet.since) > quietMs;
      return {
        increment: claim.increment,
        holder: claim.session,
        label: claim.label,
        reason: claim.reason,
        since: claim.since,
        ...(claim.branch === undefined ? {} : { branch: claim.branch }),
        lastSeenAt: session?.lastSeenAt ?? claim.since,
        route: gone || ended ? "release" : "ask",
        ...(ended ? { ended: true as const } : {}),
      };
    })
    .concat(onClosed.map((claim): StaleClaim => ({
      increment: claim.increment,
      holder: claim.session,
      label: claim.label,
      reason: claim.reason,
      since: claim.since,
      ...(claim.branch === undefined ? {} : { branch: claim.branch }),
      lastSeenAt: sessions.get(claim.session)?.lastSeenAt ?? claim.since,
      route: "release",
      closed: true,
    })))
    .sort((a, b) => a.since.localeCompare(b.since));
  return pulls === undefined ? { claims, pullsUnread: true } : { claims };
}
