import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const load = () => import("./lane-report.mjs").catch((error) => assert.fail(`lane-report.mjs does not load: ${error.message}`));

const NOW = Date.parse("2026-12-27T10:04:05.678Z");
const INCREMENT = "increment_5bda12cc22cb";
const SESSION = "c69d4b7b-67ee-5d2f-9cb6-3b95bbbe0780";
const BUCKET = "example-project-lane-reports";
const SCOPE = "https://www.googleapis.com/auth/devstorage.read_write";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ACCESS = "ya29.c.c0ASRK0GZl4nE7pQvT2sX9yH3mB8dF1jL6wR5uA0kC4oV7iN2eG9tY";
const EMAIL = "storytree-lane-report-writer@example-project.iam.gserviceaccount.com";
const KEY_ID = "9f1c2e7a5b3d4068a1c9e2f4b6d8a0c1e3f5a7b9";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const NAME = new RegExp(`^${INCREMENT}/2026-12-27T10:04:05\\.678Z-${UUID}\\.json$`);
const PASSWORD = "hunter2".repeat(2);
const armour = (edge) => `-----${edge} PRIVATE KEY-----`;
const databaseLink = (password) => `postgres://storytree:${password}@db.internal:5432/storytree`;

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const KEY_BODY = privateKey.trim().split("\n").slice(1, -1).join("");
const keyJson = (change = {}) => JSON.stringify({ type: "service_account", project_id: "example-project", private_key_id: KEY_ID, private_key: privateKey, client_email: EMAIL, token_uri: TOKEN_URL, ...change }, null, 2);
const base64 = (text) => Buffer.from(text).toString("base64");
const SECRET = base64(keyJson());

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "lane-report-"));
  t.after(() => removeTemp(dir));
  return dir;
}

async function fileOf(dir, name, text) {
  const path = join(dir, name);
  await writeFile(path, text);
  return `@${path}`;
}

function laneEnv(t, vars = {}) {
  const set = { STORYTREE_LANE_REPORT_BUCKET: BUCKET, STORYTREE_LANE_REPORT_SECRET: SECRET, CLAUDE_CODE_SESSION_ID: SESSION, ...vars };
  const put = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  const before = Object.keys(set).map((name) => [name, process.env[name]]);
  for (const [name, value] of Object.entries(set)) put(name, value);
  t.after(() => { for (const [name, value] of before) put(name, value); });
}

const answer = (status, body) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const granted = () => answer(200, { access_token: ACCESS, expires_in: 3599, token_type: "Bearer" });
const stored = (sent) => answer(200, { kind: "storage#object", bucket: BUCKET, name: sent.url.searchParams.get("name") });

function google({ token = granted, upload = stored } = {}) {
  const sent = [];
  const fetch = async (input, init) => {
    const request = new Request(input, init);
    const one = { url: new URL(request.url), method: request.method, headers: request.headers, body: await request.text(), signal: init?.signal };
    sent.push(one);
    if (one.method === "POST" && one.url.href === TOKEN_URL) return token(one);
    if (one.method === "POST" && one.url.origin === "https://storage.googleapis.com" && one.url.pathname === `/upload/storage/v1/b/${BUCKET}/o`) return upload(one);
    return answer(404, { error: "no such address" });
  };
  return { fetch, sent };
}

async function run(args, api = google()) {
  const { main } = await load();
  const lines = [], strays = [];
  const say = (...said) => { lines.push(said.join(" ")); };
  const spies = ["log", "info", "warn", "error"].map((way) => mock.method(console, way, say));
  spies.push(mock.method(globalThis, "fetch", async (url) => { strays.push(String(url)); throw new Error("no test reaches the real network"); }));
  let code;
  try {
    code = await main(args, { env: process.env, now: () => NOW, fetch: api.fetch, out: say });
  } finally {
    for (const spy of spies) spy.mock.restore();
  }
  assert.deepEqual(strays, [], "every request goes through the fetch it was given");
  return { code, lines, text: lines.join("\n"), sent: api.sent };
}

const args = ({ increment = INCREMENT, cause = "the library cannot be reached", error = "connect ECONNREFUSED", doing = "building the increment" } = {}) =>
  ["--increment", increment, "--cause", cause, "--error", error, "--doing", doing];

function oneLine(done, name) {
  assert.equal(done.lines.length, 1, `${name}: ${done.text}`);
  assert.ok(done.text.trim() && !done.text.includes("\n"), `${name}: one line, not empty: ${JSON.stringify(done.text)}`);
}

test("3.63 · lane-report signs in with the key for the storage read-write scope only and uploads one JSON report of the six fields, the texts whole from their files, then prints one line naming the file and exits 0", async (t) => {
  laneEnv(t);
  const dir = await folder(t);
  const error = `${Array.from({ length: 6000 }, (_, at) => `    at step ${at} — connect ECONNREFUSED 10.0.0.${at % 250}:443`).join("\n")}\nthe last line of the error\n`;
  const doing = "building packages/agent-pool\n  waiting on the code review\n";
  const cause = "Cloudflare Access refused this lane's token (HTTP 403)";
  const done = await run(args({ cause, error: await fileOf(dir, "error.txt", error), doing: await fileOf(dir, "doing.txt", doing) }));

  assert.equal(done.code, 0, done.text);
  assert.deepEqual(done.sent.map((one) => `${one.method} ${one.url.origin}${one.url.pathname}`), [`POST ${TOKEN_URL}`, `POST https://storage.googleapis.com/upload/storage/v1/b/${BUCKET}/o`]);
  const [signIn, upload] = done.sent;

  assert.match(signIn.headers.get("content-type"), /^application\/x-www-form-urlencoded/);
  const form = new URLSearchParams(signIn.body);
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  const [header, claims, signature] = String(form.get("assertion")).split(".");
  const read = (part) => JSON.parse(Buffer.from(part, "base64url"));
  assert.equal(read(header).alg, "RS256");
  assert.ok(verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url")), "signed by the lanes' key");
  const { iss, scope, aud, iat, exp } = read(claims);
  assert.deepEqual({ iss, scope, aud }, { iss: EMAIL, scope: SCOPE, aud: TOKEN_URL });
  const second = Math.floor(NOW / 1000);
  assert.ok(Number.isInteger(iat) && iat <= second && iat > second - 300, `issued at the injected time: ${iat}`);
  assert.ok(Number.isInteger(exp) && exp > second && exp - iat <= 3600, `expires within Google's hour: ${exp}`);

  assert.equal(upload.headers.get("authorization"), `Bearer ${ACCESS}`);
  assert.match(upload.headers.get("content-type"), /^application\/json/);
  assert.equal(upload.url.searchParams.get("uploadType"), "media");
  const name = upload.url.searchParams.get("name");
  assert.match(name, NAME);
  assert.deepEqual(JSON.parse(upload.body), { increment: INCREMENT, session: SESSION, time: "2026-12-27T10:04:05.678Z", cause, error, doing });
  oneLine(done, "a report left");
  assert.ok(done.text.includes(name), `names the file: ${done.text}`);
});

test("3.63 · each of cause, error and doing may be given as text or as @file, a session with no id is null, and two reports of the same moment never share a name", async (t) => {
  laneEnv(t, { CLAUDE_CODE_SESSION_ID: undefined });
  const dir = await folder(t);
  const given = args({ cause: await fileOf(dir, "cause.txt", "the hour is over: the library cannot be reached"), error: "library.storytree.dev answered HTTP 502", doing: "running the gate" });
  const names = [];
  for (let at = 0; at < 2; at++) {
    const done = await run(given);
    assert.equal(done.code, 0, done.text);
    assert.deepEqual(JSON.parse(done.sent[1].body), { increment: INCREMENT, session: null, time: "2026-12-27T10:04:05.678Z", cause: "the hour is over: the library cannot be reached", error: "library.storytree.dev answered HTTP 502", doing: "running the gate" });
    names.push(done.sent[1].url.searchParams.get("name"));
    assert.match(names[at], NAME);
  }
  assert.notEqual(names[0], names[1]);
});

test("3.63 · with the bucket or the key unset or empty, lane-report sends nothing and names the variable in one line, exit 1", async (t) => {
  for (const variable of ["STORYTREE_LANE_REPORT_BUCKET", "STORYTREE_LANE_REPORT_SECRET"]) {
    for (const value of [undefined, ""]) {
      laneEnv(t, { STORYTREE_LANE_REPORT_BUCKET: BUCKET, STORYTREE_LANE_REPORT_SECRET: SECRET, [variable]: value });
      const done = await run(args());
      assert.equal(done.code, 1, `${variable}=${value}: ${done.text}`);
      oneLine(done, variable);
      assert.ok(done.text.includes(variable), done.text);
      assert.deepEqual(done.sent, [], variable);
    }
  }
});

test("3.63 · a key that cannot be read, a refused sign-in or upload (with its HTTP status) and a Google that cannot be reached each print one line saying which and exit 1, with nothing thrown", async (t) => {
  const unreadable = [
    ["not base64", "%%% not base64 %%%"],
    ["not JSON", base64("not a key at all")],
    ["no private key", base64(keyJson({ private_key: undefined }))],
    ["no usable private key", base64(keyJson({ private_key: `${armour("BEGIN")}\nAAAA\n${armour("END")}\n` }))],
  ];
  for (const [name, secret] of unreadable) {
    laneEnv(t, { STORYTREE_LANE_REPORT_SECRET: secret });
    const done = await run(args());
    assert.equal(done.code, 1, `${name}: ${done.text}`);
    oneLine(done, name);
    assert.match(done.text, /key/i, name);
    assert.deepEqual(done.sent, [], name);
  }

  laneEnv(t);
  const unreachable = () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 142.250.70.171:443"), { code: "ECONNREFUSED" }) }); };
  const cases = [
    ["sign-in refused 400", { token: () => answer(400, { error: "invalid_grant" }) }, /\b400\b/, 1],
    ["sign-in refused 401", { token: () => answer(401, { error: "invalid_client" }) }, /\b401\b/, 1],
    ["sign-in answered with no token", { token: () => answer(200, {}) }, /sign|token/i, 1],
    ["upload refused 403", { upload: () => answer(403, { error: { code: 403 } }) }, /\b403\b/, 2],
    ["upload refused 503", { upload: () => answer(503, "<html>unavailable</html>") }, /\b503\b/, 2],
    ["sign-in unreachable", { token: unreachable }, /reach|connect|network/i, 1],
    ["upload unreachable", { upload: unreachable }, /reach|connect|network/i, 2],
  ];
  for (const [name, stand, says, requests] of cases) {
    const done = await run(args(), google(stand));
    assert.equal(done.code, 1, `${name}: ${done.text}`);
    oneLine(done, name);
    assert.match(done.text, says, name);
    assert.equal(done.sent.length, requests, `${name}: ${done.sent.map((one) => one.url.pathname).join(" ")}`);
  }
});

test("3.63 · a sign-in or upload with no answer is waited on for 30 seconds and then given up in one line, exit 1", async (t) => {
  laneEnv(t);
  await load();
  const turns = async () => { for (let at = 0; at < 5; at++) await new Promise(setImmediate); };
  try {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    syncBuiltinESMExports();
    t.mock.method(AbortSignal, "timeout", (ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), ms);
      return controller.signal;
    });
    for (const hung of ["token", "upload"]) {
      let called;
      const asked = new Promise((go) => { called = go; });
      const api = google({ [hung]: (sent) => new Promise((_, reject) => { sent.signal?.addEventListener("abort", () => reject(sent.signal.reason)); called(); }) });
      let done;
      const running = run(args(), api).then((result) => { done = result; });
      await Promise.race([asked, running]);
      assert.equal(done, undefined, `${hung}: ended before Google was asked or without waiting: ${done?.text}`);
      t.mock.timers.tick(29_999);
      await turns();
      assert.equal(done, undefined, `${hung}: given up before 30 seconds: ${done?.text}`);
      t.mock.timers.tick(1);
      await turns();
      assert.ok(done, `${hung}: still waiting after 30 seconds`);
      assert.equal(done.code, 1, `${hung}: ${done.text}`);
      oneLine(done, hung);
      assert.match(done.text, /reach|answer|tim(e|ed) ?out|30/i, hung);
    }
  } finally {
    t.mock.timers.reset();
    syncBuiltinESMExports();
  }
});

test("3.63 · a missing or unknown argument, an increment that is no increment id or a file that cannot be read prints what is wrong or the usage, exit 2, and sends nothing", async (t) => {
  laneEnv(t);
  const dir = await folder(t);
  const all = args();
  const without = (flag) => all.filter((_, at) => all[at - (at % 2)] !== flag);
  const gone = `@${join(dir, "gone.txt")}`;
  const cases = [
    ...["--increment", "--cause", "--error", "--doing"].map((flag) => [`no ${flag}`, without(flag), new RegExp(`usage|${flag}`, "i")]),
    ["nothing at all", [], /usage|--increment/i],
    ["a flag with no value", [...without("--doing"), "--doing"], /usage|--doing/i],
    ["an unknown argument", [...all, "--verbose"], /usage|--verbose/i],
    ["a stray argument", [...all, "extra"], /usage|extra/i],
    ...["arc_62368483c904", "increment_", "increment_not-an-id", `${INCREMENT}/../elsewhere`, `../${INCREMENT}`].map((id) => [`increment ${id}`, args({ increment: id }), /usage|increment/i]),
    ...["cause", "error", "doing"].map((text) => [`unreadable ${text}`, args({ [text]: gone }), /usage|gone\.txt/i]),
  ];
  for (const [name, given, says] of cases) {
    const done = await run(given);
    assert.equal(done.code, 2, `${name}: ${done.text}`);
    assert.match(done.text, says, name);
    assert.deepEqual(done.sent, [], name);
  }
});

async function program(dir, proxy, port) {
  const direct = join(dir, "direct.log");
  await writeFile(direct, "");
  const guard = join(dir, "guard.mjs");
  await writeFile(guard, `import { appendFileSync } from "node:fs";
import net from "node:net";
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = typeof first === "object" ? first : { port: first, host: args[1] };
  if (options.path === undefined && !(String(options.port) === "${port}" && options.host === "127.0.0.1")) {
    appendFileSync(${JSON.stringify(direct)}, options.host + ":" + options.port + "\\n");
    process.nextTick(() => this.destroy(new Error("the test refuses a connection around its proxy")));
    return this;
  }
  return connect.apply(this, args);
};
`);
  await writeFile(join(dir, "settings.json"), JSON.stringify({ library: { location: "postgres", address: "wss://storytree@library.invalid/storytree" } }));
  const env = { ...process.env, STORYTREE_HOME: dir, PGPASSWORD: "unused", CF_ACCESS_CLIENT_ID: "unused", CF_ACCESS_CLIENT_SECRET: "unused-unused",
    STORYTREE_LANE_REPORT_BUCKET: BUCKET, STORYTREE_LANE_REPORT_SECRET: SECRET, CLAUDE_CODE_SESSION_ID: SESSION };
  for (const name of ["NODE_USE_ENV_PROXY", "NO_PROXY", "no_proxy", "HTTP_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"]) delete env[name];
  env.HTTPS_PROXY = proxy;
  const script = fileURLToPath(new URL("./lane-report.mjs", import.meta.url));
  const cwd = fileURLToPath(new URL("../../..", import.meta.url));
  const done = await new Promise((settled) => execFile(process.execPath, ["--import", "tsx", "--import", pathToFileURL(guard).href, script, ...args()], { cwd, env, timeout: 45_000 },
    (error, stdout, stderr) => settled({ code: error ? error.code : 0, stdout, stderr, text: `${stdout}${stderr}` })));
  return { done, direct };
}

test("3.63 · run as a program it asks Google through the HTTPS_PROXY the environment names and nothing else, never the library, and a refusing proxy gets one line and exit 1", async (t) => {
  const dir = await folder(t);
  const asked = [];
  const proxy = createServer((request, response) => { asked.push(request.url); response.writeHead(403).end(); });
  proxy.on("connect", (request, socket) => { asked.push(request.url); socket.on("error", () => {}); socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => proxy.close());
  const { port } = proxy.address();

  const { done, direct } = await program(dir, `http://127.0.0.1:${port}`, port);

  assert.deepEqual(asked, ["oauth2.googleapis.com:443"], done.text);
  assert.equal(await readFile(direct, "utf8"), "", `nothing connected around the proxy: ${done.text}`);
  assert.equal(done.code, 1, done.text);
  assert.equal(done.stderr, "", done.text);
  assert.equal(done.stdout.trimEnd().split("\n").length, 1, done.text);
  assert.match(done.stdout, /reach|connect|network|proxy|403/i);
});

test("3.63 · run as a program with a proxy address that cannot be read it prints one line that does not repeat the address, nothing on stderr, exits 1 and connects nowhere", async (t) => {
  const { done, direct } = await program(await folder(t), `http://lane:${PASSWORD}@[not a url`, 0);

  assert.equal(done.stderr, "", done.text);
  assert.equal(done.code, 1, done.text);
  assert.equal(done.stdout.trimEnd().split("\n").length, 1, done.text);
  assert.match(done.stdout, /proxy|reach|connect|network/i);
  assert.doesNotMatch(done.stdout, /hunter2|not a url/);
  assert.equal(await readFile(direct, "utf8"), "", `nothing connected: ${done.text}`);
});

test("3.64 · a known secret shape or the value of a secret variable, the lanes' key in base64 or its private key, is replaced by the scrubber's marker in cause, error and doing before sending, and the rest is unchanged", async (t) => {
  const token = "plain value 8891 zz/q+only-the-environment-knows";
  const access = "cf-5b1e9d0c77aa42f6";
  laneEnv(t, { LANE_TEST_API_TOKEN: token, CF_ACCESS_CLIENT_SECRET: access });
  const dir = await folder(t);
  const apiKey = `sk-ant-api03-${"A1b2C3d4".repeat(5)}`;
  const bearer = "q7Wm2Lx9Tn4Rb8Vc1Yd6Kf3Hs0Jg5Pz";
  const planted = [
    { secret: SECRET, marker: "[scrubbed: value of STORYTREE_LANE_REPORT_SECRET]" },
    { secret: token, marker: "[scrubbed: value of LANE_TEST_API_TOKEN]" },
    { secret: access, marker: "[scrubbed: value of CF_ACCESS_CLIENT_SECRET]" },
    { secret: apiKey, marker: "[scrubbed: API key]" },
    { secret: `Authorization: Bearer ${bearer}`, marker: "Authorization: Bearer [scrubbed: bearer token]" },
    { secret: databaseLink(PASSWORD), marker: databaseLink("[scrubbed: password]") },
    { secret: JSON.stringify(privateKey.trim()).slice(1, -1), marker: "[scrubbed: private key]" },
  ];
  const lineOf = (key) => `before ${planted.map((one) => one[key]).join(" and ")} after`;
  const blockOf = (key, pem) => `the request failed\n${planted.map((one, at) => `  ${at}: ${one[key]}`).join("\n")}\nthe key file said:\n${pem}\nand that is all\n`;
  const done = await run(args({
    cause: lineOf("secret"),
    error: await fileOf(dir, "error.txt", blockOf("secret", privateKey.trim())),
    doing: blockOf("secret", privateKey.trim()),
  }));

  assert.equal(done.code, 0, done.text);
  const upload = done.sent[1];
  const report = JSON.parse(upload.body);
  assert.equal(report.cause, lineOf("marker"));
  assert.equal(report.error, blockOf("marker", "[scrubbed: private key]"));
  assert.equal(report.doing, blockOf("marker", "[scrubbed: private key]"));
  for (const secret of [SECRET, token, access, apiKey, bearer, "hunter2", KEY_BODY.slice(0, 40), KEY_BODY.slice(-40)]) {
    assert.ok(!upload.body.includes(secret), `the upload holds ${secret.slice(0, 12)}`);
    assert.ok(!upload.url.href.includes(secret), `the file's address holds ${secret.slice(0, 12)}`);
    assert.ok(!done.text.includes(secret), `the line holds ${secret.slice(0, 12)}: ${done.text}`);
  }
});

test("3.64 · whatever fails, the one line lane-report prints holds no part of the key's base64 value or decoded JSON and not the sign-in's access token", async (t) => {
  const echo = (sent) => `${sent.headers.get("authorization")} ${sent.body} ${SECRET} ${privateKey} ${KEY_ID} ${EMAIL} ${ACCESS}`;
  const failed = (sent) => { throw new TypeError(`fetch failed sending ${echo(sent)}`, { cause: new Error(echo(sent)) }); };
  const keys = [
    ["the JSON itself, not in base64", keyJson()],
    ["the private key itself, not in base64", privateKey],
    ["base64 of the private key, not JSON", base64(privateKey)],
    ["base64 of the private key's body, not JSON", base64(KEY_BODY)],
    ["base64 of the JSON cut short", base64(keyJson().slice(0, 900))],
    ["a private key that is a list of its lines", base64(keyJson({ private_key: privateKey.split("\n") }))],
    ["a private key with its type changed", base64(keyJson({ private_key: privateKey.replaceAll("PRIVATE KEY", "EC PRIVATE KEY") }))],
  ].map(([name, secret]) => [name, secret, {}]);
  const answers = [
    ["a refused sign-in repeating what was sent", { token: (sent) => answer(401, { error: "invalid_grant", error_description: echo(sent) }) }],
    ["a sign-in answered with no JSON", { token: (sent) => answer(200, `${privateKey} ${echo(sent)}`) }],
    ["a refused upload repeating what was sent", { upload: (sent) => answer(403, { error: { message: echo(sent) } }) }],
    ["a network failure at sign-in", { token: failed }],
    ["a network failure at upload", { upload: failed }],
  ].map(([name, stand]) => [name, SECRET, stand]);

  for (const [name, secret, stand] of [...keys, ...answers]) {
    laneEnv(t, { STORYTREE_LANE_REPORT_SECRET: secret });
    const done = await run(args(), google(stand));
    assert.equal(done.code, 1, `${name}: ${done.text}`);
    oneLine(done, name);
    const sources = [SECRET, KEY_BODY, ...(/^[A-Za-z0-9+/=]+$/.test(secret) ? [secret] : [])];
    for (let at = 0; at + 8 <= done.text.length; at++) {
      const piece = done.text.slice(at, at + 8);
      assert.ok(!sources.some((source) => source.includes(piece)), `${name}: the line repeats "${piece}" of the key: ${done.text}`);
    }
    for (const part of ["-----BEGIN", KEY_ID, EMAIL, ACCESS, "ya29."]) assert.ok(!done.text.includes(part), `${name}: the line holds ${part}: ${done.text}`);
  }
});
