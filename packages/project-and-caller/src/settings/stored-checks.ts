import type {
  ExperimentArm, FactorySwitched, LibraryLocation, SetupApproval, StandInSwitchedBack, SurfaceChoices, SystemSwitches,
} from "./settings.js";

export function refuse(message: string): never {
  throw new Error(message);
}

const NO_CLOUD_SQL =
  "library: Cloud SQL is no longer built into storytree. Reach the instance as a Postgres address instead: through the Cloud SQL Auth Proxy, " +
  "or its public IP, as an ordinary database user, with `storytree settings set library postgres postgres://<user>@<host>[:<port>]/postgres` " +
  "and its password saved with `storytree auth set postgres`.";

export function checkedLibrary(value: unknown, words?: number): LibraryLocation {
  const usage =
    "library is `local`, or `postgres <address>`: postgres://<user>@<host>[:<port>]/<database> or wss://<user>@<host>[:<port>]/<database>.";
  if (value === null || typeof value !== "object" || Array.isArray(value)) return refuse(usage);
  const { location, address, ...rest } = value as { location?: unknown; address?: unknown };
  if (location === "cloudsql") return refuse(NO_CLOUD_SQL);
  if (Object.keys(rest).length > 0) return refuse(usage);
  if (location === "local" && address === undefined && (words ?? 1) === 1) return { location };
  if (location === "postgres" && (words ?? 2) === 2) return { location, address: checkedAddress(address) };
  return refuse(usage);
}

function checkedAddress(address: unknown): string {
  const usage =
    "library: a Postgres address is written postgres://<user>@<host>[:<port>]/<database>, with ?sslmode=… where the server needs it, " +
    "or wss://<user>@<host>[:<port>]/<database> for one reached over HTTPS.";
  if (typeof address !== "string") return refuse(usage);
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return refuse(usage);
  }
  if (url.password !== "") {
    return refuse("library: the address carries a password. Take it out of the address and save it as a key instead: `storytree auth set postgres`.");
  }
  if (!/^(postgres(ql)?|wss):$/.test(url.protocol) || url.hostname === "" || url.username === "") return refuse(usage);
  return address;
}

export function checkedExperiment(value: unknown): ExperimentArm {
  const usage = "experiment must name the experiment and the arm this home runs, and at most what that arm denies, by door: {\"name\": \"<experiment>\", \"arm\": \"<arm>\", \"denies\": {\"tools\": [...], \"commands\": [...]}}.";
  if (value === null || typeof value !== "object" || Array.isArray(value)) return refuse(usage);
  const { name, arm, denies, ...rest } = value as { name?: unknown; arm?: unknown; denies?: unknown };
  if (Object.keys(rest).length > 0 || typeof name !== "string" || name === "" || typeof arm !== "string" || arm === "") return refuse(usage);
  if (denies === undefined) return { name, arm };
  const names = (list: unknown): list is string[] => Array.isArray(list) && list.every((one) => typeof one === "string" && one !== "");
  if (denies === null || typeof denies !== "object" || Array.isArray(denies)) return refuse(usage);
  const { tools, commands, ...more } = denies as { tools?: unknown; commands?: unknown };
  if (Object.keys(more).length > 0 || !names(tools) || !names(commands)) return refuse(usage);
  return { name, arm, denies: { tools, commands } };
}

export const MODULES_OFF = "modules-off";
export const PARTS_OFF = "parts-off";

export function checkedPartsOff(value: unknown, key: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((one) => typeof one === "string" && one !== "")) refuse(`${key} must list the names of the modules switched off, such as ["forest"].`);
  return [...new Set(value as string[])].sort();
}

export const STAND_INS = "stand-ins";
export const FACTORY_SWITCHED = "factory-switched";
export const STAND_INS_SWITCHED = "stand-ins-switched";
export const STAND_INS_HISTORY = "stand-ins-history";
const SWITCHERS: readonly string[] = ["desktop app", "command line", "agent tool"];

function isSwitched(value: unknown): value is FactorySwitched {
  const one = value as Record<string, unknown> | null;
  return one !== null && typeof one === "object" && !Array.isArray(one) && SWITCHERS.includes(one.through as string) && typeof one.at === "string" && !Number.isNaN(Date.parse(one.at)) && (one.session === undefined || typeof one.session === "string");
}

export function checkedSwitched(value: unknown): FactorySwitched {
  if (!isSwitched(value)) refuse(`${FACTORY_SWITCHED} must say who switched the factory folder and when, such as {"through": "desktop app", "at": "2026-10-23T05:00:00.000Z"}.`);
  return value;
}

export function checkedStandInsSwitched(value: unknown): Readonly<Record<string, FactorySwitched>> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || !Object.values(value).every(isSwitched)) {
    refuse(`${STAND_INS_SWITCHED} must say, for each part a factory plugin stands in for, who switched it and when, such as {"ci-health": {"through": "command line", "at": "2026-10-23T05:00:00.000Z"}}.`);
  }
  return value as Readonly<Record<string, FactorySwitched>>;
}

export function checkedStandInsHistory(value: unknown): Readonly<Record<string, readonly StandInSwitchedBack[]>> {
  const entry = (one: unknown) => {
    const given = one as Record<string, unknown> | null;
    return given !== null && typeof given === "object" && !Array.isArray(given) && typeof given.plugin === "string" && given.plugin !== ""
      && (given.in === undefined || isSwitched(given.in)) && isSwitched(given.back);
  };
  if (value === null || typeof value !== "object" || Array.isArray(value) || !Object.values(value).every((list) => Array.isArray(list) && list.every(entry))) {
    refuse(`${STAND_INS_HISTORY} must list, for each part a factory plugin stood in for, the plugin, who switched it in and who switched it back, each with when, such as {"ci-health": [{"plugin": "my-health", "in": {"through": "command line", "at": "2026-10-23T05:00:00.000Z"}, "back": {"through": "desktop app", "at": "2026-10-23T06:00:00.000Z"}}]}.`);
  }
  return value as Readonly<Record<string, readonly StandInSwitchedBack[]>>;
}

export function checkedStandIns(value: unknown): Readonly<Record<string, string>> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || !Object.values(value).every((one) => typeof one === "string" && one !== "")) {
    refuse(`${STAND_INS} must map each switched-off part to the factory plugin standing in for it, such as {"ci-health": "my-health"}.`);
  }
  return value as Record<string, string>;
}

export const SETUP_APPROVALS = "setup-approvals";

export function checkedSetupApprovals(value: unknown): Readonly<Record<string, SetupApproval>> {
  const approval = (one: unknown) => {
    const given = one as Record<string, unknown> | null;
    return given !== null && typeof given === "object" && !Array.isArray(given) && typeof given.fingerprint === "string" && given.fingerprint !== ""
      && typeof given.at === "string" && !Number.isNaN(Date.parse(given.at)) && Object.keys(given).length === 2;
  };
  if (value === null || typeof value !== "object" || Array.isArray(value) || !Object.values(value).every(approval)) {
    refuse(`${SETUP_APPROVALS} must map each repository's main checkout to the fingerprint of the checked-in setup commands its user approved and when, such as {"/work/site": {"fingerprint": "0123456789abcdef", "at": "2026-10-25T09:00:00.000Z"}}.`);
  }
  return value as Readonly<Record<string, SetupApproval>>;
}

export const SERVICES_ON = "services-on";

export const SERVICE_NAME = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;

export function checkedServicesOn(value: unknown): readonly string[] {
  if (!Array.isArray(value) || !value.every((one) => typeof one === "string" && SERVICE_NAME.test(one))) {
    refuse(`${SERVICES_ON} must list the services turned on, each named <part>/<service>, such as ["voice/listen"].`);
  }
  return [...new Set(value as string[])].sort();
}

export const SYSTEM_OFF = "system-off";
export const SYSTEM_ON = "system-on";

function checkedSystemNames(name: string, value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((one) => typeof one === "string" && one !== "")) {
    refuse(`${name} must list names: all, roles, checks, notes, or a role's, check's or note's title or id, such as ["roles"].`);
  }
  return [...new Set(value as string[])].sort();
}

export function checkedSystem(stored: Record<string, unknown>): SystemSwitches {
  const switches = { off: checkedSystemNames(SYSTEM_OFF, stored[SYSTEM_OFF]), on: checkedSystemNames(SYSTEM_ON, stored[SYSTEM_ON]) };
  const both = switches.off.filter((name) => switches.on.includes(name));
  if (both.length > 0) refuse(`${both.join(", ")} ${both.length === 1 ? "is" : "are"} in both ${SYSTEM_OFF} and ${SYSTEM_ON}; name each in one.`);
  return switches;
}

export function checkedSurfaces(value: unknown): SurfaceChoices {
  const usage = "surfaces must map each surface's id to its choices: `on` true or false, and each setting's id to the text of its choice.";
  if (value === null || typeof value !== "object" || Array.isArray(value)) return refuse(usage);
  for (const choices of Object.values(value)) {
    if (choices === null || typeof choices !== "object" || Array.isArray(choices)) return refuse(usage);
    for (const [key, choice] of Object.entries(choices)) {
      if (key === "on" ? typeof choice !== "boolean" : typeof choice !== "string") return refuse(usage);
    }
  }
  return value as SurfaceChoices;
}
