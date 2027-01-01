import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { fileURLToPath } from "node:url";

import { scrub } from "@storytree/session-management";

const FLAGS = ["--increment", "--cause", "--error", "--doing"];
const UPLOAD_URL = "https://storage.googleapis.com/upload/storage/v1/b";
const WAIT = 30_000;
const USAGE = 'usage: node --import tsx factory/plugins/micks-agent-runner/src/lane-report.mjs --increment <increment id> --cause "<one line>" --error @<readable file> --doing @<readable file>';

const textOf = (given) => given.startsWith("@") ? readFile(given.slice(1), "utf8") : given;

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

async function refusalOf(response) {
  const secret = "check the cloud environment's network secret for storage.googleapis.com";
  const { status, statusText } = response;
  if (status === 401 || status === 403) return `Google refused the upload (HTTP ${status}): ${secret}`;
  const reasons = status === 502 ? [statusText, await response.text().catch(() => "")] : [];
  if (reasons.some((reason) => reason.startsWith("injection failed"))) return `Anthropic's proxy could not add the sign-in: ${secret}`;
  return `Google refused the upload (HTTP ${status})`;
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
  const { STORYTREE_LANE_REPORT_BUCKET: bucket } = env;
  if (!bucket) return notSent("STORYTREE_LANE_REPORT_BUCKET is not set");
  try {
    const name = `${report.increment}/${report.time}-${randomUUID()}.json`;
    const upload = await fetch(`${UPLOAD_URL}/${bucket}/o?${new URLSearchParams({ uploadType: "media", name })}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(report), signal: AbortSignal.timeout(WAIT) });
    if (!upload.ok) return notSent(await refusalOf(upload));
    out(`lane report left in the bucket: ${name}`);
    return 0;
  } catch {
    return notSent(`Google cannot be reached, or gave no answer within ${WAIT / 1000} seconds`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    http.setGlobalProxyFromEnv?.();
  } catch {
    console.log("lane report not sent: the proxy the environment names cannot be used");
    process.exit(1);
  }
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
