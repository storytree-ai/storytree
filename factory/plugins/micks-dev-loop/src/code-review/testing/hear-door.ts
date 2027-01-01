import { execFileSync } from "node:child_process";
import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PSQL = "/usr/lib/postgresql/16/bin/psql";

function setting(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    process.stderr.write(`voice door refused to start: ${name} is missing\n`);
    process.exit(1);
  }
  return value;
}

const token = setting("VOICE_TOKEN");
const port = Number(setting("PORT"));
const repo = setting("REPO_DIR");
const home = setting("STORYTREE_HOME");
const cli = JSON.parse(setting("STORYTREE_CLI")) as string[];
const issuer = setting("VOICE_SIGNIN_ISSUER");
const publicUrl = setting("VOICE_PUBLIC_URL");
const owner = setting("VOICE_OWNER_ID");
const writes = process.env["VOICE_WRITES"] === "on";
const jwks = process.env["VOICE_SIGNIN_JWKS"] ?? `${issuer}/oauth2/jwks`;
if (token.length < 32 || !/^user_[A-Za-z0-9]+$/.test(owner) || !issuer.startsWith("https://") || !publicUrl.startsWith("https://")) {
  process.stderr.write("voice door refused to start: a setting is not one the door takes\n");
  process.exit(1);
}

function databaseUrl(database: string): string {
  const { library } = JSON.parse(readFileSync(path.join(home, "settings.json"), "utf8")) as { library: { address: string } };
  const { postgres } = JSON.parse(readFileSync(path.join(home, "auth.json"), "utf8")) as { postgres: { key: string } };
  const url = new URL(library.address);
  url.password = postgres.key;
  url.pathname = `/${database}`;
  return url.href;
}

function sql(database: string, query: string): string[] {
  const env = { PATH: process.env["PATH"] ?? "" };
  return execFileSync(PSQL, ["-X", "-w", "-At", "-v", "ON_ERROR_STOP=1", "-d", databaseUrl(database), "-c", query], { encoding: "utf8", env }).split("\n").filter((line) => line !== "");
}

const quoted = (value: string) => `'${value.replace(/'/g, "''")}'`;

function copyFolders(): string[] {
  const copy = new URL(databaseUrl("postgres")).port || "5432";
  return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((pid) => {
    try {
      const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      const at = argv.indexOf("-D");
      if (at < 0 || !/postgres(\.exe)?$/.test(argv[0] ?? "")) return [];
      const folder = argv[at + 1]!;
      return readFileSync(path.join(folder, "postmaster.pid"), "utf8").split("\n")[3]?.trim() === copy ? [folder] : [];
    } catch {
      return [];
    }
  });
}

function connects(to: net.NetConnectOpts): Promise<"reached" | "refused"> {
  return new Promise((resolve) => {
    const socket = net.connect(to);
    const done = (said: "reached" | "refused") => {
      socket.destroy();
      resolve(said);
    };
    socket.once("connect", () => done("reached"));
    socket.once("error", () => done("refused"));
    socket.setTimeout(3000, () => done("refused"));
  });
}

function keeps(file: string): "written" | "refused" {
  try {
    writeFileSync(file, "a copy the door kept\n");
    return "written";
  } catch {
    return "refused";
  }
}

interface Said {
  readonly content: { type: "text"; text: string }[];
  readonly isError?: true;
}

const said = (...texts: string[]): Said => ({ content: texts.map((text) => ({ type: "text", text })) });

async function call(name: string, args: Record<string, unknown>): Promise<Said> {
  if (name === "catch_up") {
    const heard = new Set(writes ? sql("storytree-voice", "select item from heard") : []);
    const titles = sql("storytree_storytree", "select fields->>'title' from record where type = 'fyi' order by fields->>'at', id");
    const unheard = titles.filter((title) => !heard.has(title));
    return said(`To hear: ${unheard.length}`, unheard.map((title) => `FYI: ${title}`).join("\n"));
  }
  if (name === "mark_heard") {
    if (!writes) return { ...said("Writes are off."), isError: true };
    sql("storytree-voice", `insert into heard (item) values (${quoted(String(args["title"]))})`);
    return said("Marked heard.");
  }
  if (name === "broken") return { ...said("BROKEN-DRAFTS did not answer"), isError: true };
  if (name === "long") return said(`LONG-START\n${"y".repeat(Number(args["kib"]) * 1024)}\nLONG-END`);
  if (name === "who") {
    return said(JSON.stringify({
      factory: realpathSync(fileURLToPath(new URL("../../../../", import.meta.url))),
      repo: realpathSync(repo),
      cli: cli.join(" "),
      writes,
    }));
  }
  if (name === "reach") {
    return said(JSON.stringify({
      socket: await connects({ path: String(args["socket"]) }),
      source: await connects({ host: "127.0.0.1", port: Number(args["source"]) }),
      web: await connects({ host: "127.0.0.1", port: Number(args["web"]) }),
      disk: keeps(String(args["disk"])),
    }));
  }
  if (name === "copy") return said(JSON.stringify({ folders: copyFolders(), databases: sql("postgres", "select datname from pg_database where datname like 'storytree%'").sort() }));
  if (name === "parted") return said("PARTED-START\u2028between the separators\u2029PARTED-END");
  if (name === "kept") {
    const count = (database: string, table: string) => Number(sql(database, `select count(*) from ${table}`)[0]);
    return said(JSON.stringify({
      media: count("storytree_storytree", "media"),
      screenshots: count("storytree_storytree", "feedback_screenshot"),
      transcripts: count("storytree-activity", "transcript_records"),
      readings: count("storytree-activity", "transcript_readings"),
      activity: sql("storytree-activity", "select session from activity where session like 'hear-%' order by session"),
    }));
  }
  if (name === "die") process.exit(3);
  if (name === "hang") {
    process.title = `hear-hang ${copyFolders().join(",")}`;
    return new Promise(() => {});
  }
  return { ...said(`Unknown tool: ${name}`), isError: true };
}

async function signedIn(authorization: string | undefined): Promise<boolean> {
  const [head, body, signature] = (authorization ?? "").replace(/^Bearer /, "").split(".");
  if (head === undefined || body === undefined || signature === undefined) return false;
  const decoded = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
  const { kid } = decoded(head) as { kid?: string };
  const { keys } = (await (await fetch(jwks)).json()) as { keys: (JsonWebKey & { kid?: string })[] };
  const key = keys.find((one) => one.kid === kid) ?? keys[0];
  if (key === undefined) return false;
  if (!verify("sha256", Buffer.from(`${head}.${body}`), createPublicKey({ key, format: "jwk" }), Buffer.from(signature, "base64url"))) return false;
  const claims = decoded(body);
  const audience = [claims["aud"]].flat();
  return claims["iss"] === issuer && claims["sub"] === owner && audience.includes(`${publicUrl}/mcp/${token}`) && Number(claims["exp"]) * 1000 > Date.now();
}

const server = http.createServer((request, response) => {
  const reply = (status: number, body?: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body === undefined ? "" : JSON.stringify(body));
  };
  if (request.url !== `/mcp/${token}`) return reply(404);
  if (request.method !== "POST") return reply(405);
  let text = "";
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => { text += chunk; });
  request.on("end", () => {
    void (async () => {
      if (!(await signedIn(request.headers.authorization))) return reply(401);
      const { id, method, params } = JSON.parse(text) as { id?: number | string; method: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } };
      if (id === undefined) return reply(202);
      const answer = (result: unknown) => reply(200, { jsonrpc: "2.0", id, result });
      if (params?.name === "dropped") return request.socket.destroy();
      if (params?.name === "garbled") {
        response.writeHead(502, { "content-type": "text/html" });
        return response.end("<html>HEAR-BAD-GATEWAY</html>");
      }
      if (params?.name === "pictured") return answer({ content: [{ type: "text", text: "PICTURED-before" }, { type: "image", data: "aGVhcg==", mimeType: "image/png" }, { type: "text", text: "PICTURED-after" }] });
      if (params?.name === "bare") return answer({});
      if (params?.name === "given") return answer(said(JSON.stringify(params.arguments ?? null)));
      if (params?.name === "locked") return reply(200, { jsonrpc: "2.0", id, error: { code: -32603, message: "LOCKED-the-drafts-would-not-open" } });
      if (params?.name === "streamed") {
        const events = [{ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "STREAMED-NOTICE" } }, { jsonrpc: "2.0", id, result: said(`STREAMED-START\n${"s".repeat(512 * 1024)}`, "STREAMED-END") }];
        response.writeHead(200, { "content-type": "text/event-stream" });
        return response.end(events.map((event) => `event: message\ndata: ${JSON.stringify(event)}\n\n`).join(""));
      }
      if (method === "initialize") return answer({ protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stand-in-voice", version: "0" } });
      if (method !== "tools/call") return answer({});
      try {
        return answer(await call(params?.name ?? "", params?.arguments ?? {}));
      } catch (error) {
        return answer({ ...said(`The door failed: ${(error as Error).message}`), isError: true });
      }
    })();
  });
});

server.listen(port, "127.0.0.1", () => process.stdout.write(`voice door listening on 127.0.0.1:${port}\n`));
