import { generateKeyPairSync } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { cloudOverflow } from "../cloud.mjs";

export const PROJECT = "stand-in-project";
export const BUCKET = `${PROJECT}-lane-reports`;
export const EMAIL = `storytree-mint@${PROJECT}.iam.gserviceaccount.com`;
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const SCOPE = "https://www.googleapis.com/auth/devstorage.read_only";
export const ACCESS_TOKEN = "stand-in-access-token";

export const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

export async function writeKey(dir) {
  const path = join(dir, "application_default_credentials.json");
  await writeFile(path, JSON.stringify({ type: "service_account", project_id: PROJECT, client_email: EMAIL, private_key: privateKey }));
  return path;
}

const answer = (status, body) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

export function google(objects = {}, { pageSize = 1000 } = {}) {
  const listPath = `/storage/v1/b/${BUCKET}/o`;
  const stand = {
    objects: new Map(Object.entries(objects)), requests: [], broken: () => undefined,
    of: (kind) => stand.requests.filter((one) => one.kind === kind),
    downloaded: () => stand.of("download").map((one) => one.name),
  };
  stand.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const request = { url, method: init.method ?? "GET", headers: new Headers(init.headers), body: init.body === undefined ? undefined : String(init.body), signal: init.signal, kind: "other" };
    if (url.href === TOKEN_URL) request.kind = "sign-in";
    else if (url.origin === "https://storage.googleapis.com" && url.pathname === listPath) Object.assign(request, { kind: "list", pageToken: url.searchParams.get("pageToken") });
    else if (url.origin === "https://storage.googleapis.com" && url.pathname.startsWith(`${listPath}/`) && !url.pathname.slice(listPath.length + 1).includes("/") && url.searchParams.get("alt") === "media") {
      Object.assign(request, { kind: "download", name: decodeURIComponent(url.pathname.slice(listPath.length + 1)) });
    }
    stand.requests.push(request);
    const broken = stand.broken(request);
    if (broken instanceof Error) throw broken;
    if (broken instanceof Promise || broken instanceof Response) return broken;
    if (broken) return answer(...broken);
    if (request.kind === "sign-in") return answer(200, { access_token: ACCESS_TOKEN, expires_in: 3599, token_type: "Bearer" });
    if (request.headers.get("authorization") !== `Bearer ${ACCESS_TOKEN}`) return answer(401, { error: { code: 401 } });
    if (request.kind === "list") {
      const names = [...stand.objects.keys()].sort();
      const from = request.pageToken ? Number(/^page (\d+) \+\/=&$/.exec(request.pageToken)?.[1] ?? NaN) : 0;
      if (Number.isNaN(from)) return answer(400, { error: { code: 400 } });
      const items = names.slice(from, from + pageSize).map((name) => ({ name, size: String(Buffer.byteLength(stand.objects.get(name))) }));
      return answer(200, { kind: "storage#objects", ...(items.length ? { items } : {}), ...(from + pageSize < names.length ? { nextPageToken: `page ${from + pageSize} +/=&` } : {}) });
    }
    if (request.kind === "download" && stand.objects.has(request.name)) return answer(200, stand.objects.get(request.name));
    return answer(404, { error: { code: 404 } });
  };
  return stand;
}

export const TIME = "2026-12-27T01:02:03.456Z";
export const UUID = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";

export const objectName = (increment, uuid = UUID) => `${increment}/${TIME}-${uuid}.json`;

export const reportOf = (increment, extra = {}) => ({
  increment, session: "5f0c7d52-9a3e-4c58-8b0f-1f6a2d3c4b5a", time: TIME,
  cause: "the library could not be reached", error: "connect ECONNREFUSED", doing: "writing the red tests", ...extra,
});

export const uploaded = (increment, extra) => JSON.stringify(reportOf(increment, extra));

export function standInLibrary(bodies) {
  const library = {
    bodies: new Map(Object.entries(bodies)), broken: () => undefined,
    editIncrement: async (id, change) => {
      const broken = library.broken(id);
      if (broken) throw broken;
      if (!library.bodies.has(id)) return null;
      const before = library.bodies.get(id);
      const fields = typeof change === "function" ? change({ body: before }) : change;
      const body = fields.body ?? (fields.appendBody === undefined ? before : `${before}\n\n${fields.appendBody}`);
      library.bodies.set(id, body);
      return { id, type: "increment", fields: { body } };
    },
  };
  return library;
}

export const FIRED = "2026-12-26T22:00:00.000Z";

export const ledgerOf = (increments, extra = {}) => ({
  text: JSON.stringify({ lanes: increments.map((increment) => ({ increment, session: `cse_${increment.slice(-12)}`, url: `https://sessions.example/${increment}`, at: FIRED, state: "failed" })), fireErrors: 0, ...extra }),
});

export function collector({ stand, library, key, ledger, file = "/lanes/pool-cloud.json", clock, lines = [], config = { enabled: false, cap: 2 }, timeout }) {
  const reports = () => import("../lane-reports.mjs");
  return cloudOverflow({
    config, secrets: async () => ({}), file, now: clock, say: (line) => lines.push(line),
    fire: async () => { throw new Error("no fire in a report test"); },
    ...(ledger ? {
      read: async () => { if (!ledger.text) throw Object.assign(new Error("none"), { code: "ENOENT" }); return ledger.text; },
      write: async (_, text) => { ledger.text = text; },
    } : {}),
    reports: {
      bucket: async () => (await reports()).reportBucket({ keyFile: key, fetch: stand.fetch, now: clock, timeout }),
      record: async (increment, paragraph) => (await reports()).recordReport(library, increment, paragraph),
    },
  });
}

export const look = async (cloud) => cloud.collect?.();
