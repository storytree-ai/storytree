import { beforeCutover, type PrCutover } from "@storytree/library";

const REPOSITORY = "storytree-ai/storytree";
export interface LandedIncrement {
  id: string;
  fields: { title: string; status: string; outcome?: { date?: string; disposition: string; pr?: string | undefined; note?: string | undefined } | undefined };
}
export interface StableManifest {
  schema: 1;
  channel: "stable";
  version: string;
  files: { url: string; sha512: string; size: number }[];
  releaseNotes: string;
  releaseDate?: string;
  pin: {
    commit: string;
    at: string;
    previous?: string;
    movedBackFrom?: string;
    expedited?: string;
    swept?: string;
    increments: { id: string; title: string; pr: string; note?: string }[];
    includedIncrements: string[];
  };
}
export interface PinCandidate {
  version: string;
  commit: string;
  channelSchema: number;
  draft: boolean;
  prerelease: boolean;
  installers: { url: string; sha256: string; sha512: string; size: number }[];
  bootstrap: Bootstraps;
  published?: string;
}
export interface Bootstraps { ps1: string }
export interface PinPorts {
  previous(): Promise<{ ref: string; manifest: StableManifest } | undefined>;
  formerPin(version: string): Promise<StableManifest | undefined>;
  candidate(version: string): Promise<PinCandidate>;
  pullRequests(commit: string): Promise<ReadonlySet<string>>;
  increments(): Promise<readonly LandedIncrement[]>;
  cutover?(): Promise<PrCutover | undefined>;
  swept(version: string): Promise<string | undefined>;
  publish(manifest: StableManifest, bootstrap: Bootstraps, expectedRef?: string): Promise<void>;
  now(): string;
}

function buildNumber(version: string): number {
  if (!/^0\.3\.[1-9]\d*$/.test(version) || !Number.isSafeInteger(Number(version.slice(4)))) throw new Error("Name an existing 0.3.<n> release");
  return Number(version.slice(4));
}

export function mergedPullRequests(subjects: string): ReadonlySet<string> {
  return new Set(subjects.split(/\r?\n/).flatMap(subject => /^Merge pull request #([1-9]\d*) from \S+$/.exec(subject)?.[1] ?? []));
}

export function readStableManifest(value: unknown): StableManifest {
  const manifest = value as StableManifest | null;
  if (!manifest || manifest.schema !== 1 || manifest.channel !== "stable" || typeof manifest.version !== "string" ||
      !manifest.pin || !/^[a-f0-9]{40}$/.test(manifest.pin.commit) || !Array.isArray(manifest.pin.includedIncrements) ||
      !manifest.pin.includedIncrements.every(id => typeof id === "string") || !Array.isArray(manifest.pin.increments) ||
      !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > 2 || typeof manifest.releaseNotes !== "string") throw new Error("The stable pin is unreadable; refusing to replace it");
  buildNumber(manifest.version);
  const { feeds: _feeds, ...read } = manifest as StableManifest & { feeds?: unknown };
  const { covers: _covers, macos: _macos, ...pin } = read.pin as StableManifest["pin"] & { covers?: unknown; macos?: unknown };
  return { ...read, pin };
}

const RELEASES = "https://github.com/storytree-ai/storytree/releases/download";

export function windowsInstallers(version: string, combined = false): string[] {
  return combined ? [`storytree-0.3-${version}-setup.exe`] : ["x64", "arm64"].map(arch => `storytree-0.3-${version}-windows-${arch}-setup.exe`);
}

export function stableAge(manifest: StableManifest): string {
  if (!manifest.releaseDate) return "";
  return `storytree ${manifest.version} was published on ${manifest.releaseDate.slice(0, 10)}. Work that landed after that day is only in alpha: ` +
    `see https://github.com/${REPOSITORY}/blob/main/INSTALL.md#stable-or-alpha for how to choose it.`;
}

export async function moveStableBack(version: string, ports: PinPorts, preview = false): Promise<StableManifest> {
  const build = buildNumber(version);
  const current = await ports.previous();
  if (!current) throw new Error("Nothing is pinned as stable, so there is nothing to move back");
  readStableManifest(current.manifest);
  const from = current.manifest.version;
  if (build >= buildNumber(from)) throw new Error(`--back moves stable to an older build than ${from}; pin a newer build without --back`);
  const found = await ports.formerPin(version);
  if (!found) throw new Error(`Stable was never pinned to ${version}; --back moves only to a build pinned before`);
  const former = readStableManifest(found);
  const candidate = await ports.candidate(version);
  if (candidate.version !== version || candidate.commit !== former.pin.commit) throw new Error("The formerly pinned release identity changed");
  const releaseDate = former.releaseDate ?? candidate.published;
  const manifest: StableManifest = {
    ...former, ...(releaseDate ? { releaseDate } : {}),
    releaseNotes: `${former.releaseNotes}\n\nStable moved back from ${from} to ${version} to stop ${from} spreading; installs that already took ${from} keep it.`,
    pin: { ...former.pin, at: ports.now(), previous: from, movedBackFrom: from },
  };
  if (!preview) await ports.publish(manifest, candidate.bootstrap, current.ref);
  return manifest;
}

export async function pinStable(version: string, ports: PinPorts, preview = false, expedited?: string): Promise<StableManifest> {
  const build = buildNumber(version);
  const previous = await ports.previous();
  if (previous) {
    readStableManifest(previous.manifest);
    if (build < buildNumber(previous.manifest.version)) {
      throw new Error("An older release cannot replace the stable pin; to stop a bad pin spreading, move it back with --back to a build pinned before");
    }
  }
  const candidate = await ports.candidate(version);
  const installers = candidate.installers;
  const urls = installers.map(i => i.url).join(" ");
  const own = [false, true].some(combined => windowsInstallers(version, combined).map(name => `${RELEASES}/v${version}/${name}`).join(" ") === urls);
  if (candidate.version !== version || candidate.draft || candidate.prerelease || candidate.channelSchema !== 1 ||
      !/^[a-f0-9]{40}$/.test(candidate.commit) || !candidate.bootstrap.ps1 || !own || !installers.every(installer =>
        /^[a-f0-9]{64}$/i.test(installer.sha256) && /^[A-Za-z0-9+/]{86}==$/.test(installer.sha512) && Number.isSafeInteger(installer.size) && installer.size >= 1)) {
    throw new Error("The release is incomplete or does not support stable installation channels; pin a complete channel-aware release");
  }
  if (previous?.manifest.version === version) {
    if (previous.manifest.pin.commit !== candidate.commit) throw new Error("The pinned release identity changed");
    return previous.manifest;
  }
  const swept = expedited ? undefined : await ports.swept(version);
  if (!preview && !expedited && !swept) {
    throw new Error(`storytree ${version} has not passed its fresh-install sweep, so it cannot be pinned yet. On the Mint box, packages/app-setup/testing/stable-acceptance/harness/fortnight.sh --now runs it on the stable candidate; an urgent fix is pinned with --expedited instead`);
  }
  const reachable = await ports.pullRequests(candidate.commit);
  const included = new Set(previous?.manifest.pin.includedIncrements ?? []);
  const cutover = await ports.cutover?.();
  const increments = (await ports.increments()).flatMap(({ id, fields }) => {
    const outcome = fields.outcome;
    if (included.has(id) || fields.status !== "closed" || outcome?.disposition !== "landed" || !outcome.pr) return [];
    if (outcome.date !== undefined && beforeCutover(cutover, outcome.date)) return [];
    const pr = /^(?:https:\/\/github\.com\/storytree-ai\/storytree\/pull\/|#)?([1-9]\d*)$/.exec(outcome.pr)?.[1];
    if (!pr || !reachable.has(pr)) return [];
    included.add(id);
    return [{ id, title: fields.title, pr, ...(outcome.note ? { note: outcome.note } : {}) }];
  });
  const releaseNotes = [`# storytree ${version}`, "", ...(expedited ? [`Expedited without the 24-hour soak: ${expedited}`, ""] : []), ...increments.flatMap(i => [
    `- ${i.title} ([#${i.pr}](https://github.com/${cutover?.repository ?? REPOSITORY}/pull/${i.pr}))${i.note ? ` — ${i.note}` : ""}`,
  ]), ...(increments.length ? [] : ["No newly recorded landed increments in this build."])].join("\n");
  const manifest: StableManifest = {
    schema: 1, channel: "stable", version, ...(candidate.published ? { releaseDate: candidate.published } : {}),
    files: installers.map(({ url, sha512, size }) => ({ url, sha512, size })), releaseNotes,
    pin: { commit: candidate.commit, at: ports.now(), ...(previous ? { previous: previous.manifest.version } : {}), ...(expedited ? { expedited } : {}), ...(swept ? { swept } : {}),
      increments, includedIncrements: [...included] },
  };
  if (!preview) await ports.publish(manifest, candidate.bootstrap, previous?.ref);
  return manifest;
}
