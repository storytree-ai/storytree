import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { inspect } from "node:util";
import { removeTemp } from "@storytree/test-waits";

for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ELECTRON_GET_USE_PROXY", "ELECTRON_DOWNLOAD_CACHE_MODE"]) delete process.env[name];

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
    } else if (route === "forbidden" || route === "absent") response.writeHead(302, { location: signed }).end();
    else if (route === "moved") response.writeHead(302, { location: `${closed}${signed}` }).end();
    else response.writeHead(route === "signed-forbidden" ? 403 : 404).end();
  });
  base = await listen(server);
});

after(async () => {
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
