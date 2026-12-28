import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { removeTemp } from "@storytree/test-waits";

for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ELECTRON_GET_USE_PROXY", "ELECTRON_DOWNLOAD_CACHE_MODE"]) delete process.env[name];

const downloaderProgressTimers: NodeJS.Timeout[] = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((handler: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const timer = realSetTimeout(handler, ms, ...args);
  if (ms === 30_000) downloaderProgressTimers.push(timer);
  return timer;
}) as typeof setTimeout;

const builder = createRequire(createRequire(import.meta.url).resolve("electron-builder/package.json"));
const library = builder.resolve("app-builder-lib/package.json");
const { downloadBuilderToolset } = createRequire(library)("./out/util/electronGet.js") as {
  downloadBuilderToolset(options: { releaseName: string; filenameWithExt: string; overrideUrl: string }): Promise<string>;
};

const TOKEN = "s3cret-signature";
const dir = mkdtempSync(path.join(tmpdir(), "storytree builder download "));
process.env.ELECTRON_BUILDER_CACHE = path.join(dir, "cache");

let server: Server;
let base = "";
let closed = "";
let archive: Buffer;
const requests: string[] = [];

const listen = async (listener: Server) => {
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
};

before(async () => {
  mkdirSync(path.join(dir, "served", "package"), { recursive: true });
  writeFileSync(path.join(dir, "served", "package", "tool.txt"), "the packaging tool");
  const tar = createRequire(library)("tar") as { create(options: object, files: string[]): Promise<void> };
  await tar.create({ file: path.join(dir, "served.tar.gz"), cwd: path.join(dir, "served"), gzip: true }, ["package"]);
  archive = readFileSync(path.join(dir, "served.tar.gz"));

  const gone = createServer();
  closed = await listen(gone);
  await new Promise((resolve) => gone.close(resolve));

  server = createServer((request, response) => {
    const url = request.url!;
    requests.push(url);
    const [, route, file] = url.split("?")[0]!.split("/");
    const signed = `/signed-${route}/${file}?token=${TOKEN}`;
    if (route === "flaky") {
      if (requests.filter((seen) => seen === url).length === 1) response.writeHead(504).end();
      else response.writeHead(200, { "content-length": archive.length }).end(archive);
    } else if (route === "down") response.writeHead(504).end();
    else if (route === "forbidden" || route === "absent") response.writeHead(302, { location: signed }).end();
    else if (route === "moved") response.writeHead(302, { location: `${closed}${signed}` }).end();
    else response.writeHead(route === "signed-forbidden" ? 403 : 404).end();
  });
  base = await listen(server);
});

after(async () => {
  for (const timer of downloaderProgressTimers) clearTimeout(timer);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await removeTemp(dir);
});

const unique = () => `tool-${randomBytes(8).toString("hex")}.tar.gz`;
const download = (overrideUrl: string, filenameWithExt: string) => downloadBuilderToolset({ releaseName: "storytree-test", filenameWithExt, overrideUrl });
const failureOf = (overrideUrl: string, filenameWithExt: string): Promise<Error> =>
  download(overrideUrl, filenameWithExt).then(() => assert.fail(`${overrideUrl} was downloaded`), (error: Error) => error);

async function namer(): Promise<(error: unknown) => unknown> {
  // @ts-expect-error: a plain .mjs packaging script, outside the typed source
  const module = await import("../download-failure.mjs").catch((error: Error) => assert.fail(`apps/desktop/download-failure.mjs does not load: ${error.message}`));
  return module.namedDownloadFailure;
}

function assertNamed(named: unknown, failure: Error, addresses: string[], reason: RegExp): void {
  assert.ok(named instanceof Error, inspect(named));
  assert.equal(named.cause, failure, "the download's own error is kept as the cause");
  assert.ok(addresses.some((address) => named.message.includes(address)), `the message names the address: ${named.message}`);
  assert.match(named.message.replace(/http:\S+/g, ""), reason, named.message);
  assert.ok(!named.message.includes(TOKEN) && !named.message.includes("token="), `the message leaves out the query: ${named.message}`);
  assert.ok(!inspect(named).includes(TOKEN), `the build's log leaves out the query: ${inspect(named)}`);
}

describe("4.56 · packaging downloads", { concurrency: true }, () => {
  test("4.56 · a packaging download that fails once with a 504 is tried again by electron-builder's own downloader and comes back", async () => {
    const file = unique();
    const extracted = await download(`${base}/flaky`, file);
    assert.equal(readFileSync(path.join(extracted, "tool.txt"), "utf8"), "the packaging tool");
    assert.deepEqual(requests.filter((url) => url === `/flaky/${file}`), [`/flaky/${file}`, `/flaky/${file}`]);
  });

  for (const [route, code] of [["forbidden", 403], ["absent", 404]] as const) {
    test(`4.56 · a packaging download that keeps getting a ${code} ends naming its address, without the query, and the status`, async () => {
      const file = unique();
      const failure = await failureOf(`${base}/${route}`, file);
      const namedDownloadFailure = await namer();
      assertNamed(namedDownloadFailure(failure), failure, [`${base}/${route}/${file}`, `${base}/signed-${route}/${file}`], new RegExp(`\\b${code}\\b`));
    });
  }

  test("4.56 · a packaging download whose connection is refused ends naming its address, without the query, and the network error", async () => {
    const file = unique();
    const failure = await failureOf(`${base}/moved`, file);
    const namedDownloadFailure = await namer();
    assertNamed(namedDownloadFailure(failure), failure, [`${base}/moved/${file}`, `${closed}/signed-moved/${file}`], /ECONNREFUSED/);
  });

  test("4.56 · an error that is no download's is handed back as the same object", async () => {
    const namedDownloadFailure = await namer();
    let fileError: unknown;
    try { readFileSync(path.join(dir, "no such file")); } catch (error) { fileError = error; }
    assert.ok(fileError instanceof Error);
    const others = [
      new Error("cannot find NSIS"),
      fileError,
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" }),
    ];
    for (const error of others) assert.equal(namedDownloadFailure(error), error, inspect(error));
  });

  test("4.56 · an installer build whose packaging download keeps getting a 504 is tried four times, then ends non-zero naming the address and HTTP 504", async () => {
    const build = path.join(dir, "installer build");
    const desktop = fileURLToPath(new URL("..", import.meta.url));
    const file = unique();
    const address = `${base}/down/${file}`;
    mkdirSync(path.join(build, "node_modules", "electron-builder"), { recursive: true });
    for (const name of ["dist.mjs", "download-failure.mjs", "mac-signing.mjs", "started-directly.mjs"]) cpSync(path.join(desktop, name), path.join(build, name));
    const standIns = {
      "package.json": JSON.stringify({ type: "module", version: "0.0.0" }),
      "tools.mjs": "export async function stageTools() {}",
      "delivery-assets.mjs": "export const deliveryAssets = () => {}, macDeliveryAssets = deliveryAssets, linuxDeliveryAssets = deliveryAssets;",
      "node_modules/electron-builder/package.json": JSON.stringify({ type: "module", exports: "./index.js" }),
      "node_modules/electron-builder/index.js": [
        'import { createRequire } from "node:module";',
        `const { downloadBuilderToolset } = createRequire(${JSON.stringify(library)})("./out/util/electronGet.js");`,
        `export const build = () => downloadBuilderToolset(${JSON.stringify({ releaseName: "storytree-test", filenameWithExt: file, overrideUrl: `${base}/down` })});`,
      ].join("\n"),
    };
    for (const [name, text] of Object.entries(standIns)) writeFileSync(path.join(build, name), text);
    const env = { ...process.env, ELECTRON_BUILDER_CACHE: path.join(build, "cache"), STORYTREE_RELEASE_VERSION: undefined, STORYTREE_MAC_SIGNING: undefined };
    const run = await new Promise<{ code: unknown; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, ["dist.mjs"], { cwd: build, env, timeout: 90_000 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
    });
    assert.equal(run.code, 1, run.stdout + run.stderr);
    assert.ok(run.stderr.split("\n").some((line) => line.includes(address) && /\bHTTP 504\b/.test(line)), `stderr names the address and HTTP 504: ${run.stderr}`);
    assert.equal(requests.filter((url) => url === `/down/${file}`).length, 4, run.stderr);
  });
});
