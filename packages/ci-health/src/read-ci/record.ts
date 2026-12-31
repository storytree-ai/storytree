import { contractHealth } from "@storytree/contract-health";
import { MissingReferenceError, type Library } from "@storytree/library";

import type { SkipKind, Verdict } from "../verdicts/verdicts.js";

type Health = ReturnType<typeof contractHealth<Library>>;
type Written = NonNullable<Parameters<Health["recordVerified"]>[2]>;
type HealthSource = NonNullable<Written["source"]>;
type EarlierVerdict = NonNullable<Written["was"]>;

export type Writer = { by: string; source: HealthSource; commit?: string; run?: string };

export type RecordedVerdict = {
  state: "passing" | "failing" | "not-checked";
  note?: string;
  reason?: string;
  skip?: SkipKind;
  crashed?: true;
  unrun?: true;
  tests?: readonly string[];
  flaky?: readonly string[];
};

export const CI_PLATFORMS: Readonly<Record<string, string>> = { win32: "Windows", darwin: "macOS" };

export function unseenPlatform(skip: string | undefined, platformsSeen: ReadonlySet<string> | undefined): boolean {
  const platform = /^platform:(.+)$/.exec(skip ?? "")?.[1];
  return platformsSeen !== undefined && platform !== undefined && Object.hasOwn(CI_PLATFORMS, platform) && !platformsSeen.has(platform);
}

function seenAt(writer: Writer): string {
  return `${writer.commit === undefined ? "" : ` at commit ${writer.commit}`}${writer.run === undefined ? "" : `${writer.commit === undefined ? "" : ","} run ${writer.run}`}`;
}

export async function recordHealth(
  library: Pick<Health, "recordVerified" | "recordVerifiedAll" | "recordHealthRun" | "health">,
  contractIds: ReadonlyMap<string, string>,
  verdicts: ReadonlyMap<string, RecordedVerdict>,
  writer: Writer,
  { platformsSeen }: { platformsSeen?: ReadonlySet<string> } = {},
): Promise<{ passing: number; failing: number; notChecked: number; marked: number; retired?: string[]; untold?: string[]; run?: { kept: false; why: string } }> {
  const health = contractHealth(library);
  const written = { passing: 0, failing: 0, notChecked: 0, marked: 0 };
  const retired: string[] = [];
  const untold: string[] = [];
  const held: { contract: string; state: RecordedVerdict["state"]; note?: string }[] = [];
  const hold = (contract: string, state: RecordedVerdict["state"], note: string | undefined): number => held.push({ contract, state, ...(note === undefined || note === "" ? {} : { note }) });
  const judged = [...verdicts].flatMap(([number, verdict]) => {
    if (verdict.state === "not-checked") return [];
    const id = contractIds.get(number);
    if (id === undefined) throw new Error(`there is no contract ${number} in the library to record its health on`);
    const at = seenAt(writer);
    const note = at === "" ? verdict.note : `${verdict.note ?? ""},${at}`;
    return [{ number, id, state: verdict.state, note, options: { by: writer.by, source: writer.source, ...(note === undefined || note === "" ? {} : { note }), ...(verdict.tests === undefined ? {} : { tests: verdict.tests }), ...(verdict.flaky === undefined ? {} : { flaky: verdict.flaky }) } }];
  });
  let together: readonly unknown[] = [];
  try {
    if (judged.length > 0) together = await health.recordVerifiedAll(judged.map(({ id, state, options }) => ({ contractId: id, state, options })));
  } catch (error) {
    if (!(error instanceof MissingReferenceError)) throw error;
  }
  for (const [index, { number, id, state, note, options }] of judged.entries()) {
    if (together[index] !== undefined) {
      written[state]++;
      hold(id, state, note);
      continue;
    }
    try {
      try {
        await health.recordVerified(id, state, options);
      } catch (error) {
        if (!(isPrivilegeRefusal(error) && (await kept(health, id, state, writer.by, note)))) throw error;
        untold.push(`${number} (${id})`);
      }
      written[state]++;
      hold(id, state, note);
    } catch (error) {
      if (!(error instanceof MissingReferenceError && error.field === "node" && error.id === id && error.found === undefined)) throw error;
      retired.push(`${number} (${id})`);
    }
  }
  for (const [number, verdict] of verdicts) {
    if (verdict.state !== "not-checked") continue;
    const id = contractIds.get(number);
    try {
      const marked = id === undefined ? undefined : await markNotChecked(health, id, verdict, writer, platformsSeen);
      if (id !== undefined && marked !== undefined) {
        written.marked++;
        hold(id, "not-checked", marked);
      }
      written.notChecked++;
    } catch (error) {
      if (!(error instanceof MissingReferenceError && error.field === "node" && error.id === id && error.found === undefined)) throw error;
      retired.push(`${number} (${id})`);
    }
  }
  let run: { kept: false; why: string } | undefined;
  if (writer.commit !== undefined && held.length > 0) {
    try {
      await health.recordHealthRun({ commit: writer.commit, by: writer.by, source: writer.source, ...(writer.run === undefined ? {} : { run: writer.run }), verdicts: held });
    } catch (error) {
      if (!isRunRefusal(error)) throw error;
      run = { kept: false, why: error instanceof Error ? error.message : String(error) };
    }
  }
  return { ...written, ...(retired.length === 0 ? {} : { retired }), ...(untold.length === 0 ? {} : { untold }), ...(run === undefined ? {} : { run }) };
}

function isPrivilegeRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "42501";
}

function isRunRefusal(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return code === "42501" || code === "42P01";
}

async function kept(health: Pick<Health, "health">, id: string, state: string, by: string, note: string | undefined): Promise<boolean> {
  const { verified } = await health.health(id);
  return verified.state === state && verified.by === by && (verified.note ?? "") === (note ?? "");
}

async function markNotChecked(health: Pick<Health, "recordVerified" | "health">, id: string, verdict: RecordedVerdict, writer: Writer, platformsSeen: ReadonlySet<string> | undefined): Promise<string | undefined> {
  if (verdict.skip === undefined && verdict.crashed !== true) return undefined;
  const earlier = (await health.health(id)).verified;
  if ((verdict.unrun === true || unseenPlatform(verdict.skip, platformsSeen)) && earlier.state === "passing") return undefined;
  const was: EarlierVerdict | undefined = earlier.state === "not-checked" ? earlier.was : { state: earlier.state, at: earlier.at! };
  const same = earlier.state === "not-checked" && earlier.skip === verdict.skip && earlier.was?.state === was?.state && earlier.was?.at === was?.at;
  if (same) return undefined;
  const at = seenAt(writer);
  const reason = verdict.reason ?? verdict.note ?? "";
  const note = was === undefined ? `${reason}${at === "" ? "" : `,${at}`}` : `not re-run${at}: ${reason}`;
  await health.recordVerified(id, "not-checked", { by: writer.by, source: writer.source, note, ...(verdict.skip === undefined ? {} : { skip: verdict.skip }), ...(was === undefined ? {} : { was }) });
  return note;
}

export async function recordUnclaimed(library: Pick<Health, "recordUnclaimed">, tree: Awaited<ReturnType<Health["projectTree"]>>, reached: ReadonlyMap<string, Verdict>, writer: Writer): Promise<void> {
  const health = contractHealth(library);
  const at = seenAt(writer);
  const options = { by: writer.by, source: writer.source };
  for (const capability of tree.stories.flatMap(({ capabilities }) => capabilities)) {
    const verdict = reached.get(capability.id);
    if (verdict !== undefined) await health.recordUnclaimed(capability.id, verdict.state, { ...options, note: `${verdict.note}${at === "" ? "" : `,${at}`}` });
    else if (capability.unclaimed !== undefined && capability.unclaimed.state !== "not-checked") await health.recordUnclaimed(capability.id, "not-checked", { ...options, note: `no test that no contract claims reached it${at === "" ? "" : `,${at}`}` });
  }
}
