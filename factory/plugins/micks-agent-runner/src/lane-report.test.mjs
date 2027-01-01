import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp, runNode } from "@storytree/test-waits";

const load = () => import("./lane-report.mjs").catch((error) => assert.fail(`lane-report.mjs does not load: ${error.message}`));

const NOW = Date.parse("2026-12-27T10:04:05.678Z");
const INCREMENT = "increment_5bda12cc22cb";
const SESSION = "c69d4b7b-67ee-5d2f-9cb6-3b95bbbe0780";
const BUCKET = "example-project-lane-reports";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const UPLOAD = `https://storage.googleapis.com/upload/storage/v1/b/${BUCKET}/o`;
const ACCESS = "ya29.c.c0ASRK0GZl4nE7pQvT2sX9yH3mB8dF1jL6wR5uA0kC4oV7iN2eG9tY";
const EMAIL = "storytree-lane-report-writer@example-project.iam.gserviceaccount.com";
const KEY_ID = "9f1c2e7a5b3d4068a1c9e2f4b6d8a0c1e3f5a7b9";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const NAME = new RegExp(`^${INCREMENT}/2026-12-27T10:04:05\\.678Z-${UUID}\\.json$`);
const PASSWORD = "hunter2".repeat(2);
const armour = (edge) => `-----${edge} PRIVATE KEY-----`;
const databaseLink = (password) => `postgres://storytree:${password}@db.internal:5432/storytree`;

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const KEY_BODY = privateKey.trim().split("\n").slice(1, -1).join("");
const keyJson = () => JSON.stringify({ type: "service_account", project_id: "example-project", private_key_id: KEY_ID, private_key: privateKey, client_email: EMAIL, token_uri: TOKEN_URL }, null, 2);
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
  const set = { STORYTREE_LANE_REPORT_BUCKET: BUCKET, STORYTREE_LANE_REPORT_SECRET: undefined, CLAUDE_CODE_SESSION_ID: SESSION, ...vars };
  const put = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  const before = Object.keys(set).map((name) => [name, process.env[name]]);
  for (const [name, value] of Object.entries(set)) put(name, value);
  t.after(() => { for (const [name, value] of before) put(name, value); });
}

const answer = (status, body) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const granted = () => answer(200, { access_token: ACCESS, expires_in: 3599, token_type: "Bearer" });
const stored = (sent) => answer(200, { kind: "storage#object", bucket: BUCKET, name: sent.url.searchParams.get("name") });

function google({ upload = stored } = {}) {
  const sent = [];
  const fetch = async (input, init) => {
    const request = new Request(input, init);
    const one = { url: new URL(request.url), method: request.method, headers: request.headers, body: await request.text(), signal: init?.signal };
    sent.push(one);
    if (one.method === "POST" && one.url.href === TOKEN_URL) return granted();
    if (one.method === "POST" && `${one.url.origin}${one.url.pathname}` === UPLOAD) return upload(one);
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

const asked = (done) => done.sent.map((one) => `${one.method} ${one.url.origin}${one.url.pathname}`);

function oneLine(done, name) {
  assert.equal(done.lines.length, 1, `${name}: ${done.text}`);
  assert.ok(done.text.trim() && !done.text.includes("\n"), `${name}: one line, not empty: ${JSON.stringify(done.text)}`);
}

test("39.5 · lane-report's only request is an upload to storage.googleapis.com with no Authorization header, even with STORYTREE_LANE_REPORT_SECRET set: one JSON report of the six fields, the texts whole from their files, then one line naming the file and exit 0", async (t) => {
  laneEnv(t, { STORYTREE_LANE_REPORT_SECRET: SECRET });
  const dir = await folder(t);
  const error = `${Array.from({ length: 6000 }, (_, at) => `    at step ${at} — connect ECONNREFUSED 10.0.0.${at % 250}:443`).join("\n")}\nthe last line of the error\n`;
  const doing = "building factory/plugins/micks-agent-runner\n  waiting on the code review\n";
  const cause = "Cloudflare Access refused this lane's token (HTTP 403)";
  const done = await run(args({ cause, error: await fileOf(dir, "error.txt", error), doing: await fileOf(dir, "doing.txt", doing) }));

  assert.equal(done.code, 0, done.text);
  assert.deepEqual(asked(done), [`POST ${UPLOAD}`]);
  const [upload] = done.sent;
  assert.equal(upload.headers.get("authorization"), null);
  assert.match(upload.headers.get("content-type"), /^application\/json/);
  assert.equal(upload.url.searchParams.get("uploadType"), "media");
  const name = upload.url.searchParams.get("name");
  assert.match(name, NAME);
  assert.deepEqual(JSON.parse(upload.body), { increment: INCREMENT, session: SESSION, time: "2026-12-27T10:04:05.678Z", cause, error, doing });
  oneLine(done, "a report left");
  assert.ok(done.text.includes(name), `names the file: ${done.text}`);
});

test("39.5 · each of cause, error and doing may be given as text or as @file, a session with no id is null, and two reports of the same moment never share a name", async (t) => {
  laneEnv(t, { CLAUDE_CODE_SESSION_ID: undefined });
  const dir = await folder(t);
  const given = args({ cause: await fileOf(dir, "cause.txt", "the hour is over: the library cannot be reached"), error: "library.storytree.dev answered HTTP 502", doing: "running the gate" });
  const names = [];
  for (let at = 0; at < 2; at++) {
    const done = await run(given);
    assert.equal(done.code, 0, done.text);
    assert.deepEqual(asked(done), [`POST ${UPLOAD}`]);
    assert.deepEqual(JSON.parse(done.sent[0].body), { increment: INCREMENT, session: null, time: "2026-12-27T10:04:05.678Z", cause: "the hour is over: the library cannot be reached", error: "library.storytree.dev answered HTTP 502", doing: "running the gate" });
    names.push(done.sent[0].url.searchParams.get("name"));
    assert.match(names[at], NAME);
  }
  assert.notEqual(names[0], names[1]);
});

test("39.5 · with the bucket's variable unset or empty, lane-report sends nothing and names the variable in one line, exit 1", async (t) => {
  for (const value of [undefined, ""]) {
    laneEnv(t, { STORYTREE_LANE_REPORT_BUCKET: value });
    const done = await run(args());
    assert.equal(done.code, 1, `${value}: ${done.text}`);
    oneLine(done, String(value));
    assert.ok(done.text.includes("STORYTREE_LANE_REPORT_BUCKET"), done.text);
    assert.deepEqual(done.sent, [], String(value));
  }
});

const refused = (status, body = "", statusText = "") => () => new Response(body, { status, statusText });

async function notSent(name, upload) {
  const done = await run(args(), google({ upload }));
  assert.equal(done.code, 1, `${name}: ${done.text}`);
  oneLine(done, name);
  assert.deepEqual(asked(done), [`POST ${UPLOAD}`], `${name}: ${done.text}`);
  return done.text;
}

test("39.5 · an upload refused 401 or 403 says the status and points at the network secret in one line, exit 1", async (t) => {
  laneEnv(t);
  for (const status of [401, 403]) {
    const said = await notSent(String(status), refused(status, JSON.stringify({ error: { code: status } })));
    assert.match(said, new RegExp(`\\b${status}\\b`));
    assert.match(said, /network secret/i, String(status));
  }
});

test("39.5 · an HTTP 502 whose reason, in its body or its status text, begins \"injection failed\" says the proxy could not add the sign-in and points at the network secret, exit 1", async (t) => {
  laneEnv(t);
  const reason = 'injection failed ("storytree lane reports")';
  for (const [name, upload] of [["the reason as the body", refused(502, `${reason}\n`, "Bad Gateway")], ["the reason as the status text", refused(502, "", reason)]]) {
    const said = await notSent(name, upload);
    assert.match(said, /proxy could not add the sign-in/i, name);
    assert.match(said, /network secret/i, name);
  }
});

test("39.5 · any other refusal of the upload gives its HTTP status and not the network secret, and a Google that cannot be reached says so, each in one line, exit 1", async (t) => {
  laneEnv(t);
  const cases = [
    ["400", 400, refused(400, JSON.stringify({ error: { code: 400 } }))],
    ["404", 404, refused(404, JSON.stringify({ error: { code: 404 } }))],
    ["503", 503, refused(503, "<html>unavailable</html>")],
    ["an ordinary 502", 502, refused(502, "<html>502 Bad Gateway</html>", "Bad Gateway")],
    ["a 502 that mentions a failed injection further on", 502, refused(502, "upstream said: injection failed", "Bad Gateway")],
    ["a 503 whose reason begins injection failed", 503, refused(503, 'injection failed ("storytree lane reports")', "Service Unavailable")],
  ];
  for (const [name, status, upload] of cases) {
    const said = await notSent(name, upload);
    assert.match(said, new RegExp(`\\b${status}\\b`), name);
    assert.doesNotMatch(said, /network secret|could not add/i, name);
  }
  const unreachable = () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 142.250.70.171:443"), { code: "ECONNREFUSED" }) }); };
  const said = await notSent("unreachable", unreachable);
  assert.match(said, /reach|connect|network/i);
  assert.doesNotMatch(said, /network secret|could not add/i);
});

test("39.5 · an upload with no answer is waited on for 30 seconds and then given up in one line, exit 1", async (t) => {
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
    let called;
    const uploading = new Promise((go) => { called = go; });
    const api = google({ upload: (sent) => new Promise((_, reject) => { sent.signal?.addEventListener("abort", () => reject(sent.signal.reason)); called(); }) });
    let done;
    const running = run(args(), api).then((result) => { done = result; });
    await Promise.race([uploading, running]);
    assert.equal(done, undefined, `ended before Google was asked or without waiting: ${done?.text}`);
    t.mock.timers.tick(29_999);
    await turns();
    assert.equal(done, undefined, `given up before 30 seconds: ${done?.text}`);
    t.mock.timers.tick(1);
    await turns();
    assert.ok(done, "still waiting after 30 seconds");
    assert.equal(done.code, 1, done.text);
    oneLine(done, "a hung upload");
    assert.match(done.text, /reach|answer|tim(e|ed) ?out|30/i);
  } finally {
    t.mock.timers.reset();
    syncBuiltinESMExports();
  }
});

test("39.5 · a missing or unknown argument, an increment that is no increment id or a file that cannot be read prints what is wrong or the usage, exit 2, and sends nothing", async (t) => {
  laneEnv(t);
  const dir = await folder(t);
  const all = args();
  const without = (flag) => all.filter((_, at) => all[at - (at % 2)] !== flag);
  const gone = `@${join(dir, "gone.txt")}`;
  const cases = [
    ...["--increment", "--cause", "--error", "--doing"].map((flag) => [`no ${flag}`, without(flag), new RegExp(`usage|${flag}`, "i")]),
    ["nothing at all", [], /usage:.*factory\/plugins\/micks-agent-runner\/src\/lane-report\.mjs/i],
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
  const cwd = fileURLToPath(new URL("../../../..", import.meta.url));
  const { status, stdout, stderr } = await runNode(["--import", "tsx", "--import", pathToFileURL(guard).href, script, ...args()], { cwd, env, timeout: 45_000 });
  const done = { code: status, stdout, stderr, text: `${stdout}${stderr}` };
  return { done, direct };
}

test("39.5 · run as a program it asks storage.googleapis.com through the HTTPS_PROXY the environment names and nothing else, no sign-in host and never the library, and a refusing proxy gets one line and exit 1", async (t) => {
  const dir = await folder(t);
  const through = [];
  const proxy = createServer((request, response) => { through.push(request.url); response.writeHead(403).end(); });
  proxy.on("connect", (request, socket) => { through.push(request.url); socket.on("error", () => {}); socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => proxy.close());
  const { port } = proxy.address();

  const { done, direct } = await program(dir, `http://127.0.0.1:${port}`, port);

  assert.deepEqual(through, ["storage.googleapis.com:443"], done.text);
  assert.equal(await readFile(direct, "utf8"), "", `nothing connected around the proxy: ${done.text}`);
  assert.equal(done.code, 1, done.text);
  assert.equal(done.stderr, "", done.text);
  assert.equal(done.stdout.trimEnd().split("\n").length, 1, done.text);
  assert.match(done.stdout, /reach|connect|network|proxy|403/i);
});

test("39.5 · run as a program with a proxy address that cannot be read it prints one line that does not repeat the address, nothing on stderr, exits 1 and connects nowhere", async (t) => {
  const { done, direct } = await program(await folder(t), `http://lane:${PASSWORD}@[not a url`, 0);

  assert.equal(done.stderr, "", done.text);
  assert.equal(done.code, 1, done.text);
  assert.equal(done.stdout.trimEnd().split("\n").length, 1, done.text);
  assert.match(done.stdout, /proxy|reach|connect|network/i);
  assert.doesNotMatch(done.stdout, /hunter2|not a url/);
  assert.equal(await readFile(direct, "utf8"), "", `nothing connected: ${done.text}`);
});

test("39.6 · a known secret shape or the value of a secret variable is replaced by the scrubber's marker in cause, error and doing before sending, and the rest is unchanged", async (t) => {
  const token = "plain value 8891 zz/q+only-the-environment-knows";
  const access = "cf-5b1e9d0c77aa42f6";
  laneEnv(t, { LANE_TEST_API_TOKEN: token, CF_ACCESS_CLIENT_SECRET: access });
  const dir = await folder(t);
  const apiKey = `sk-ant-api03-${"A1b2C3d4".repeat(5)}`;
  const bearer = "q7Wm2Lx9Tn4Rb8Vc1Yd6Kf3Hs0Jg5Pz";
  const planted = [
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
  const [upload] = done.sent;
  const report = JSON.parse(upload.body);
  assert.equal(report.cause, lineOf("marker"));
  assert.equal(report.error, blockOf("marker", "[scrubbed: private key]"));
  assert.equal(report.doing, blockOf("marker", "[scrubbed: private key]"));
  for (const secret of [token, access, apiKey, bearer, "hunter2", KEY_BODY.slice(0, 40), KEY_BODY.slice(-40)]) {
    assert.ok(!upload.body.includes(secret), `the upload holds ${secret.slice(0, 12)}`);
    assert.ok(!upload.url.href.includes(secret), `the file's address holds ${secret.slice(0, 12)}`);
    assert.ok(!done.text.includes(secret), `the line holds ${secret.slice(0, 12)}: ${done.text}`);
  }
});

test("39.6 · whatever fails, the one line lane-report prints repeats nothing of the answer or error, whether it echoes what was sent or names a credential", async (t) => {
  laneEnv(t);
  const named = `zz-connection-name ${ACCESS} ${EMAIL} ${KEY_ID}`;
  const echo = (sent) => `${named} ${sent.url.href} ${sent.body}`;
  const body = (status, lead = "") => (sent) => new Response(`${lead}${echo(sent)} ${armour("BEGIN")}`, { status });
  const phrase = (status, lead = "") => (sent) => new Response("", { status, statusText: `${lead}${named} ${sent.body}` });
  const injection = 'injection failed ("zz-connection-name") ';
  const failed = (sent) => { throw new TypeError(`fetch failed sending ${echo(sent)}`, { cause: Object.assign(new Error(echo(sent)), { code: "zz-code" }) }); };
  const answers = [
    ...[401, 403, 404, 502, 503].flatMap((status) => [[`${status}, in its body`, body(status)], [`${status}, in its status text`, phrase(status)]]),
    ["a failed injection, in its body", body(502, injection)],
    ["a failed injection, in its status text", phrase(502, injection)],
    ["a network failure", failed],
  ];

  for (const [name, upload] of answers) {
    const done = await run(args({ cause: "zz-sent-cause", error: "zz-sent-error", doing: "zz-sent-doing" }), google({ upload }));
    assert.equal(done.code, 1, `${name}: ${done.text}`);
    oneLine(done, name);
    assert.deepEqual(asked(done), [`POST ${UPLOAD}`], `${name}: ${done.text}`);
    for (const part of ["zz-", ACCESS, "ya29.", EMAIL, KEY_ID, "-----BEGIN", "/upload/storage"]) assert.ok(!done.text.includes(part), `${name}: the line holds ${part}: ${done.text}`);
  }
});
