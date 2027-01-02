import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { removeTemp } from "@storytree/test-waits";
import { NODE_VERSION, stageRuntime, windowsRuntime } from "./runtime.js";

test("1.1 / 1.4: runtime acquisition verifies bytes before replacing a payload", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree runtime "));
  const file = path.join(dir, "node.exe");
  const bytes = Buffer.from("verified executable");
  const runtime = { url: "https://example.invalid/node.exe", sha256: createHash("sha256").update(bytes).digest("hex") };
  try {
    writeFileSync(file, "last usable runtime");
    await assert.rejects(stageRuntime(file, runtime, async () => new Response("interrupted download")), /checksum/);
    assert.equal(readFileSync(file, "utf8"), "last usable runtime");
    await stageRuntime(file, runtime, async () => new Response(bytes));
    assert.deepEqual(readFileSync(file), bytes);
    let fetched = false;
    await stageRuntime(file, runtime, async () => { fetched = true; throw new Error("offline"); });
    assert.equal(fetched, false, "a verified staged runtime is reusable offline");
    assert.deepEqual(readdirSync(dir), ["node.exe"], "nothing but the runtime is left in the payload folder");
    assert.match(windowsRuntime("x64").url, /win-x64\/node.exe$/);
    assert.match(windowsRuntime("arm64").url, /win-arm64\/node.exe$/);
    assert.equal(NODE_VERSION, "24.24.0");
    assert.equal(windowsRuntime("x64").sha256, "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e");
    assert.equal(windowsRuntime("arm64").sha256, "d195496fd982b3eb399836039a4e94a110c887aa500d33ac3e4c0a4f347de096");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const payload = Buffer.from("verified executable");
const pinnedRuntime = { url: "https://example.invalid/node.exe", sha256: sha256(payload) };
const networkFailure = (): never => {
  throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND example.invalid"), { code: "ENOTFOUND" }) });
};
const brokenBody = (): Response => new Response(new ReadableStream({
  start(controller) {
    controller.error(new TypeError("terminated", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }));
  },
}));
const timedOut = (): never => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };
const status = (code: number) => (): Response => new Response(null, { status: code });
const succeeded = (): Response => new Response(payload);

async function stageAgainst(file: string, answers: (() => Response)[], runtime = pinnedRuntime) {
  const events: (string | number)[] = [];
  const signals = new Set<AbortSignal | null | undefined>();
  let tries = 0;
  const download: typeof fetch = async (input, init) => {
    assert.equal(input, runtime.url);
    signals.add(init?.signal);
    events.push("try");
    return (answers[tries++] ?? answers.at(-1)!)();
  };
  const pause = async (ms: number) => {
    await new Promise((resolve) => setImmediate(resolve));
    events.push(ms);
  };
  const refusal = await stageRuntime(file, runtime, download, pause).then(() => undefined, (error: Error) => error.message);
  return { refusal, events, tries, signals: signals.size };
}

const thriceTried = ["try", 2000, "try", 4000, "try", 6000, "try"];

test("1.26 · a runtime download that failed with a network error, a broken body, a 5xx, a 408 or a 429 is tried again after 2 s, 4 s and 6 s, and staged", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree runtime retry "));
  try {
    const failures: [string, () => Response][] = [["network error", networkFailure], ["broken body", brokenBody], ["timeout", timedOut],
      ["500", status(500)], ["503", status(503)], ["599", status(599)], ["408", status(408)], ["429", status(429)]];
    for (const [name, failure] of failures) {
      const file = path.join(dir, name, "node.exe");
      const staged = await stageAgainst(file, [failure, failure, failure, succeeded]);
      assert.equal(staged.refusal, undefined, `after three tries that met a ${name}: ${staged.refusal}`);
      assert.deepEqual(staged.events, thriceTried, name);
      assert.equal(staged.signals, 4, `each try after a ${name} has a time limit of its own`);
      assert.deepEqual(readFileSync(file), payload, name);
    }
  } finally { await removeTemp(dir); }
});

test("1.26 · a download that keeps failing is tried three more times, then refused naming its address and the last HTTP status or network error", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree runtime refused "));
  const file = path.join(dir, "node.exe");
  try {
    writeFileSync(file, "last usable runtime");
    const lasting: [string, (() => Response)[], RegExp][] = [
      ["HTTP status", [status(500), status(502), status(429), status(503)], /\b503\b/],
      ["network error", [networkFailure], /ENOTFOUND/],
      ["broken body", [brokenBody], /other side closed|UND_ERR_SOCKET/],
      ["timeout", [timedOut], /aborted due to timeout|TimeoutError/],
    ];
    for (const [name, answers, reason] of lasting) {
      const refused = await stageAgainst(file, answers);
      assert.deepEqual(refused.events, thriceTried, `${name}: ${refused.refusal}`);
      assert.ok(refused.refusal?.includes(pinnedRuntime.url), `${name}: the refusal names the address: ${refused.refusal}`);
      assert.match(refused.refusal ?? "staged", reason, name);
      assert.equal(readFileSync(file, "utf8"), "last usable runtime", name);
    }
  } finally { await removeTemp(dir); }
});

test("1.26 · a real connection that keeps being refused is named with its address and ECONNREFUSED", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree runtime unreachable "));
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/node.exe`;
  await new Promise((resolve) => server.close(resolve));
  try {
    let tries = 0;
    const download: typeof fetch = (input, init) => { tries++; return fetch(input, init); };
    const refusal = await stageRuntime(path.join(dir, "node.exe"), { ...pinnedRuntime, url }, download, async () => {})
      .then(() => "staged", (error: Error) => error.message);
    assert.equal(tries, 4, refusal);
    assert.ok(refusal.includes(url), `the refusal names the address: ${refusal}`);
    assert.match(refusal, /ECONNREFUSED/);
  } finally { await removeTemp(dir); }
});

test("1.26 · any other status is refused at the first try naming the address and the status, and so is a checksum mismatch", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree runtime final "));
  const file = path.join(dir, "node.exe");
  try {
    for (const code of [400, 403, 404, 410, 499]) {
      const refused = await stageAgainst(file, [status(code), succeeded]);
      assert.deepEqual(refused.events, ["try"], `HTTP ${code}: ${refused.refusal}`);
      assert.ok(refused.refusal?.includes(pinnedRuntime.url), `HTTP ${code}: the refusal names the address: ${refused.refusal}`);
      assert.match(refused.refusal ?? "staged", new RegExp(`\\b${code}\\b`));
    }
    const mismatched = await stageAgainst(file, [() => new Response("another build"), succeeded]);
    assert.deepEqual(mismatched.events, ["try"], mismatched.refusal);
    assert.match(mismatched.refusal ?? "staged", /checksum/);
    assert.deepEqual(readdirSync(dir), [], "nothing is staged");
  } finally { await removeTemp(dir); }
});
