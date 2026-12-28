import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export function countedReads(answers) {
  const calls = [];
  const failed = [];
  const wrapped = Object.fromEntries(Object.entries(answers).map(([channel, answer]) => [channel, async (...args) => {
    const call = { channel, at: Date.now() };
    calls.push(call);
    try {
      return await answer(...args);
    } catch (error) {
      failed.push({ channel, error: `${error?.name ?? "Error"}: ${error?.message ?? error}` });
      throw error;
    } finally {
      call.ended = Date.now();
    }
  }]));
  return { answers: wrapped, calls, failed };
}

const failedText = (failed) => (failed.length === 0 ? "no read failed" : failed.map((read) => `${read.channel} (${read.error})`).join(", "));

export async function comeReady(ready, { failed, out }) {
  try {
    await ready();
  } catch (error) {
    const reason = error?.message ?? String(error);
    writeFileSync(path.join(out, "not-ready.json"), JSON.stringify({ reason, failed }, null, 2));
    throw new Error(`${reason}; the page's reads that failed: ${failedText(failed)}`);
  }
}

export function notReadyReasons(out) {
  if (!existsSync(out)) return [];
  return readdirSync(out, { recursive: true })
    .filter((file) => path.basename(String(file)) === "not-ready.json")
    .sort()
    .map((file) => {
      const { reason, failed } = JSON.parse(readFileSync(path.join(out, String(file)), "utf8"));
      return `${path.dirname(String(file))} never came ready (${reason}): ${failedText(failed)}`;
    });
}
