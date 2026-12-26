import { randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { scrub } from "@storytree/session-management";

const FLAGS = ["--increment", "--cause", "--error", "--doing"];
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const UPLOAD_URL = "https://storage.googleapis.com/upload/storage/v1/b";
const SCOPE = "https://www.googleapis.com/auth/devstorage.read_write";
const WAIT = 30_000;
const USAGE = 'usage: node --import tsx packages/agent-pool/src/lane-report.mjs --increment <increment id> --cause "<one line>" --error @<readable file> --doing @<readable file>';

const textOf = (given) => given.startsWith("@") ? readFile(given.slice(1), "utf8") : given;
const encoded = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

function assertionOf(secret, second) {
  const key = JSON.parse(Buffer.from(secret, "base64").toString("utf8"));
  const unsigned = `${encoded({ alg: "RS256", typ: "JWT" })}.${encoded({ iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat: second, exp: second + 3600 })}`;
  return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), key.private_key).toString("base64url")}`;
}

async function reportFrom(args, session, time) {
  const given = new Map();
  for (let at = 0; at < args.length; at += 2) given.set(args[at], args[at + 1]);
  const [increment, ...texts] = FLAGS.map((flag) => given.get(flag));
  if (args.length !== 2 * FLAGS.length || !/^increment_[0-9a-f]{12}$/.test(increment) || texts.includes(undefined)) return;
  try {
    const [cause, error, doing] = (await Promise.all(texts.map(textOf))).map(scrub);
    return { increment, session, time, cause, error, doing };
  } catch {}
}

export async function main(args, { env = process.env, now = Date.now, fetch = globalThis.fetch, out = console.log } = {}) {
  const at = now();
  const report = await reportFrom(args, env.CLAUDE_CODE_SESSION_ID || null, new Date(at).toISOString());
  if (!report) {
    out(USAGE);
    return 2;
  }
  const notSent = (why) => {
    out(`lane report not sent: ${why}`);
    return 1;
  };
  const { STORYTREE_LANE_REPORT_BUCKET: bucket, STORYTREE_LANE_REPORT_SECRET: secret } = env;
  if (!bucket) return notSent("STORYTREE_LANE_REPORT_BUCKET is not set");
  if (!secret) return notSent("STORYTREE_LANE_REPORT_SECRET is not set");
  let assertion;
  try {
    assertion = assertionOf(secret, Math.floor(at / 1000));
  } catch {
    return notSent("the key in STORYTREE_LANE_REPORT_SECRET cannot be read");
  }
  const post = (url, body, headers) => fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(WAIT) });
  try {
    const signIn = await post(TOKEN_URL, new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }));
    if (!signIn.ok) return notSent(`Google refused the sign-in (HTTP ${signIn.status})`);
    const token = (await signIn.json().catch(() => undefined))?.access_token;
    if (!token) return notSent("Google's answer to the sign-in held no token");
    const name = `${report.increment}/${report.time}-${randomUUID()}.json`;
    const upload = await post(`${UPLOAD_URL}/${bucket}/o?${new URLSearchParams({ uploadType: "media", name })}`, JSON.stringify(report), { authorization: `Bearer ${token}`, "content-type": "application/json" });
    if (!upload.ok) return notSent(`Google refused the upload (HTTP ${upload.status})`);
    out(`lane report left in the bucket: ${name}`);
    return 0;
  } catch {
    return notSent(`Google cannot be reached, or gave no answer within ${WAIT / 1000} seconds`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    http.setGlobalProxyFromEnv?.();
  } catch {
    console.log("lane report not sent: the proxy the environment names cannot be used");
    process.exit(1);
  }
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
