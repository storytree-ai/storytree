import { createPrivateKey, sign } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export const API = "https://api.github.com";
export const HEADERS = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
const RENEW_MS = 10 * 60_000;
const GITHUB_LIMIT_MS = 20_000;

export const lasting = (expiresAt, now) => Date.parse(expiresAt) - now >= RENEW_MS;

async function appFiles(folder) {
  const mode = async (path, what) => {
    try { return (await stat(path)).mode & 0o777; }
    catch { throw new Error(`automation's App: no ${what} (${path})`); }
  };
  if (await mode(folder, "App folder") !== 0o700) throw new Error(`automation's App: ${folder} must be mode 0700`);
  await mode(join(folder, "automation.json"), "automation.json");
  if (await mode(join(folder, "automation.pem"), "automation.pem") !== 0o600) throw new Error(`automation's App: ${join(folder, "automation.pem")} must be mode 0600`);
  let app;
  try { app = JSON.parse(await readFile(join(folder, "automation.json"), "utf8")); }
  catch { throw new Error(`automation's App: ${join(folder, "automation.json")} is not readable JSON`); }
  let key;
  try { key = createPrivateKey(await readFile(join(folder, "automation.pem"), "utf8")); }
  catch { throw new Error(`automation's App: ${join(folder, "automation.pem")} holds no readable private key`); }
  return { app, key };
}

const base64url = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

function appJwt(app, key, now) {
  const iat = Math.floor(now / 1000) - 60;
  const unsigned = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({ iat, exp: iat + 600, iss: app.appId })}`;
  let signature;
  try { signature = sign("sha256", Buffer.from(unsigned), key).toString("base64url"); }
  catch { throw new Error("automation's App: its key could not sign"); }
  return `${unsigned}.${signature}`;
}

export async function requestToken(folder, { held, now = Date.now, fetch = globalThis.fetch } = {}) {
  const { app, key } = await appFiles(folder);
  const at = now();
  if (held?.token && lasting(held.expiresAt, at)) return { token: held.token, expiresAt: held.expiresAt, name: app.name };
  const response = await fetch(`${API}/app/installations/${app.installationId}/access_tokens`, {
    method: "POST", headers: { ...HEADERS, authorization: `Bearer ${appJwt(app, key, at)}` }, signal: AbortSignal.timeout(GITHUB_LIMIT_MS),
  });
  const body = await response.json().catch(() => ({}));
  if (response.status !== 201 || !body.token) throw new Error(`automation's App: GitHub made no installation token (${response.status}${body.message ? `: ${body.message}` : ""})`);
  return { token: body.token, expiresAt: body.expires_at, name: app.name };
}
