import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { iso, KIMI_BACKOFF, kimiBackoff, readOptional } from "./engine.mjs";

export const RATE_LIMITED = 79;

export function kimiKeyQuestion(machine, increment) {
  return ["--title", `Put a Kimi Code key on ${machine}`,
    "--stakes", `No pool lane, fix session or release fix on ${machine} starts while the pool's engines.override says kimi until the runner has a Kimi Code key.`,
    "--statement", "The lane runner found no Kimi Code key (KIMI_API_KEY, in its environment or ~/.storytree/secrets.json), or an empty one, so it started no lane. Will you make one and put it there?",
    "--context", `Lanes stay queued and start again on their own once the key is in place. The runner asks this once, while this question stands open, however often it retries.${increment ? ` First refused: ${increment}.` : ""}`,
    "--options", `A. Make an API key in Kimi Code's console (https://www.kimi.com/code/console) and save it as KIMI_API_KEY in ~/.storytree/secrets.json on ${machine}, then settle this question. B. Leave the pool stopped for now: write pool-stop in the lanes folder.`];
}

export function kimiVariables({ kimi, models }, key) {
  const model = models.kimi, window = model.endsWith("[1m]") ? "1048576" : "262144";
  return { ANTHROPIC_BASE_URL: kimi.baseUrl, ANTHROPIC_API_KEY: key, ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_FABLE_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: window, CLAUDE_CODE_MAX_CONTEXT_TOKENS: window, CLAUDE_CODE_EFFORT_LEVEL: "high", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
}
export async function kimiModelSupported({ settings, key, fetch, dated, first }) {
  try {
    const baseUrl = settings.kimi.baseUrl.endsWith("/") ? settings.kimi.baseUrl : `${settings.kimi.baseUrl}/`;
    const response = await fetch(new URL("v1/models?limit=1000", baseUrl), {
      method: "GET", headers: { "x-api-key": key }, signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error();
    const body = await response.json();
    if (!body || !Array.isArray(body.data) || !body.data.every((model) => model && typeof model === "object" && !Array.isArray(model) && typeof model.id === "string")) throw new Error();
    const configured = settings.models.kimi;
    const base = configured.endsWith("[1m]") ? configured.slice(0, -4) : configured;
    if (body.data.some((model) => model.id === configured || model.id === base)) return true;
    if (!first) dated(`configuration error: engine kimi model ${configured} is not advertised by its endpoint; exit 78 so no lane starts`);
    return false;
  } catch {
    if (!first) dated("engine kimi model validation could not run; continuing without it");
    return undefined;
  }
}

export const KIMI_UNSET = ["ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];

async function sayClaudeSettings({ home, settings, dated }) {
  const file = join(home, ".claude", "settings.json");
  let env;
  try { env = JSON.parse((await readOptional(file)) || "{}").env ?? {}; }
  catch { dated(`${file} could not be read, so whether its env overrides the kimi engine's variables is unknown`); return; }
  const held = [...Object.keys(kimiVariables(settings, "")), ...KIMI_UNSET].filter((name) => Object.hasOwn(env, name));
  dated(held.length ? `${file}'s env holds ${held.join(", ")}, which Claude Code lets override the kimi engine's` : `kimi engine: ${file}'s env overrides none of its variables`);
}

const KIMI_REFUSAL = /5-hour usage limit|weekly \(7-day\) usage limit|monthly usage limit|credit balance is insufficient|concurrent request limit|receiving too many requests|engine is currently overloaded|API Error: 429/i;

export async function kimiHeldBack({ home, settings, now, dated }) {
  const until = await kimiBackoff(settings.lanesDir, now() / 1000);
  if (until === null) return sayClaudeSettings({ home, settings, dated }).then(() => false);
  dated(`not starting: Kimi Code's back-off stands until ${iso(until)}: exit ${RATE_LIMITED} so the runner keeps this lane queued`);
  return true;
}

export async function kimiRefused({ engine, result, logs, settings, now, storytree, dated, lastWords, sessionOf, releaseClaims }) {
  if (engine !== "kimi" || result.code === 0 || result.signaled || !(await lastWords(logs)).some((text) => KIMI_REFUSAL.test(text))) return false;
  const until = Math.floor(now() / 1000) + settings.kimi.backoffMinutes * 60;
  await writeFile(join(settings.lanesDir, KIMI_BACKOFF), `${until}\n`);
  const session = await sessionOf(logs.log);
  const released = await releaseClaims({ session, reason: "Kimi Code refused the lane for its usage or rate limit; released by the lane runner", storytree, dated });
  dated(`Kimi Code refused the lane for its usage or rate limit: no kimi lane starts until ${iso(until)}${released.length ? `; released ${session}'s claims: ${released.join(", ")}` : ""}; exit ${RATE_LIMITED} so the runner keeps this lane queued`);
  return true;
}

const CLAUDE_LIMIT = /usage limit reached|you've hit your (usage )?limit|hit your limit/i;

export const fallbackTarget = ({ fallback, inactive }, current) => (fallback.includes(current) ? fallback.find((name) => name !== current && !inactive.includes(name)) : undefined);

const kimiHandoverBrief = (log, original, carryOn) => `# Handover: Claude's usage limit was reached mid-lane

A Claude lane on this box started the brief below and stopped when Claude's usage limit was reached (its log: ${log}).
You are Claude Code on Kimi Code's endpoint, carrying the same lane on (the pool hands a Claude lane to Kimi when Claude's usage limit stops it).
${carryOn}

${original}`;

export async function kimiStart({ home, settings, now, fetch, dated, picked, login, loginFor }) {
  const fallingBack = picked.first || fallbackTarget(settings, "kimi") === "claude";
  const backoff = fallingBack ? await kimiBackoff(settings.lanesDir, now() / 1000) : null;
  if (backoff === null && await kimiHeldBack({ home, settings, now, dated })) return { held: true };
  const supported = backoff === null ? await kimiModelSupported({ settings, key: login.KIMI_API_KEY, fetch, dated, first: fallingBack }) : undefined;
  if (!fallingBack || (backoff === null && supported === true)) return supported === false ? { refused: true } : { picked, login };
  const why = backoff !== null ? `Kimi Code's back-off stands until ${iso(backoff)}` : `Kimi model ${settings.models.kimi} ${supported === false ? "is not advertised by its endpoint" : "validation could not run"}`;
  dated(picked.first ? `engine claude kimi-first by engines.override in ${settings.poolFile}; ${why}` : `engine claude falls back from kimi: ${why}`);
  return { picked: { engine: "claude", basis: picked.first ? "override" : "fallback", reading: null }, login: await loginFor(false) };
}

export async function kimiHandOver({ last, result, settings, original, carryOn, home, acting, now, fetch, dated, lastWords, loginEnvironment }) {
  if (last.engine !== "claude" || result.code === 0 || result.signaled || result.interrupted || fallbackTarget(settings, "claude") !== "kimi"
    || !(await lastWords(last)).some((text) => CLAUDE_LIMIT.test(text))) return undefined;
  const backoff = await kimiBackoff(settings.lanesDir, now() / 1000);
  const login = backoff === null ? await loginEnvironment(home, acting, settings.identity, true).catch(() => undefined) : undefined;
  const supported = login && await kimiModelSupported({ settings, key: login.KIMI_API_KEY, fetch, dated, first: true });
  if (supported !== true) {
    dated(`Claude stopped on its usage limit; no hand-over to Kimi: ${backoff !== null ? `Kimi Code's back-off stands until ${iso(backoff)}` : !login ? "no Kimi key" : `Kimi model ${settings.models.kimi} ${supported === false ? "is not advertised by its endpoint" : "validation could not run"}`}`);
    return undefined;
  }
  const base = last.log.replace(/\.log$/, "");
  const brief = kimiHandoverBrief(last.log, original, carryOn);
  await writeFile(`${base}.kimi-brief.md`, brief);
  dated(`engine kimi (Claude stopped on its usage limit; handing over, log ${base}.kimi.log)`);
  return { login, brief, last: { engine: "kimi", log: `${base}.kimi.log`, err: `${base}.kimi.err` } };
}
