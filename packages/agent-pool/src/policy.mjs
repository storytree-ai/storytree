import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

export const POLICY_KIND = "pool-policy";
export const POLICY_MARKER = "pool-library-unreachable";
export const POLICY_FIELDS = ["cloud", "engines", "watcher", "projects", "credentialEnds"];

const text = z.string().min(1);
const engine = z.object({ model: text.optional(), active: z.boolean().optional(), baseUrl: text.optional(), backoffMinutes: z.number().optional() }).strict();
const ENGINE_SETTINGS = ["switchAt", "override", "alwaysOn", "fallback"];
const engines = z.object({
  switchAt: z.number().optional(),
  override: text.optional(),
  alwaysOn: z.object({ engine: text, lanes: z.number().int().positive() }).strict().optional(),
  fallback: z.array(text).optional(),
}).catchall(engine).superRefine((value, context) => {
  const set = Object.keys(value).filter((name) => !ENGINE_SETTINGS.includes(name));
  const named = [["override", value.override], ["alwaysOn", value.alwaysOn?.engine], ...(value.fallback ?? []).map((one) => ["fallback", one])];
  for (const [path, name] of named) {
    if (name !== undefined && !set.includes(name)) context.addIssue({ code: "custom", path: [path], message: `${path} names the engine ${name}, which the engine set (${set.join(", ") || "empty"}) lacks` });
  }
});

const schema = z.object({
  machine: text,
  cloud: z.object({ enabled: z.boolean().optional(), cap: z.number().optional(), trigger: text.optional(), reviews: z.boolean().optional() }).strict().optional(),
  engines: engines.optional(),
  watcher: z.object({ fixesPerRed: z.number().optional(), fixesPerPullRequest: z.number().optional(), intervalSeconds: z.number().optional() }).strict().optional(),
  projects: z.array(z.object({ name: text, checkout: text.optional(), checks: z.array(text).optional(), review: text.optional() }).strict()).optional(),
  credentialEnds: z.record(text, z.string().regex(/^\d{4}-\d\d-\d\d$/)).optional(),
  change: z.object({ by: text, fields: z.array(text), said: text, at: text }).strict(),
}).strict();

export const poolPolicyKinds = [{ kind: POLICY_KIND, version: 1, get declaredIn() { return import.meta.url; }, schema }];

export const policyRecord = async (library, machine) => (await library.list(POLICY_KIND)).find((record) => record.fields.machine === machine);

const valueOf = (word) => {
  const trimmed = word.trim();
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed === "true" || trimmed === "false") return trimmed === "true";
  return trimmed.startsWith("[") || trimmed.startsWith("{") ? JSON.parse(trimmed) : word;
};

const placed = (fields, path, value) => {
  const [head, ...rest] = path;
  if (!rest.length) return { ...fields, [head]: value };
  return { ...fields, [head]: placed(fields[head] ?? {}, rest, value) };
};

export async function seedPolicy(library, { machine, file, said, by, writer }) {
  if (await policyRecord(library, machine)) throw new Error(`a pool-policy record for ${machine} already exists: change it with set`);
  const raw = JSON.parse(await readFile(file, "utf8"));
  const kept = POLICY_FIELDS.filter((field) => raw[field] !== undefined);
  return library.createStoryRecord(POLICY_KIND, { machine, ...Object.fromEntries(kept.map((field) => [field, raw[field]])), change: { by, fields: kept, said, at: new Date().toISOString() } }, writer);
}

export async function setPolicy(library, { machine, values, said, by, writer }) {
  if (!said?.trim()) throw new Error("a pool-policy change needs said: his words for why");
  const names = Object.keys(values);
  const outside = names.filter((name) => !POLICY_FIELDS.includes(name.split(".")[0]));
  if (outside.length) throw new Error(`${outside.join(", ")} ${outside.length === 1 ? "is" : "are"} outside the pool policy, which holds only ${POLICY_FIELDS.join(", ")}`);
  const record = await policyRecord(library, machine);
  if (!record) throw new Error(`no pool-policy record for ${machine}: seed it from the machine file first`);
  let fields = {};
  for (const name of names) fields = placed({ ...record.fields, ...fields }, name.split("."), valueOf(values[name]));
  const changed = Object.fromEntries([...new Set(names.map((name) => name.split(".")[0]))].map((field) => [field, fields[field]]));
  return library.editStoryRecord(record.id, { ...changed, change: { by, fields: names, said, at: new Date().toISOString() } }, { ...writer, read: record.fields });
}

export async function compilePolicy({ record, file }) {
  if (!record) return { changed: false };
  const current = JSON.parse(await readFile(file, "utf8").catch((error) => { if (error.code === "ENOENT") return "{}"; throw error; }));
  const next = { ...current };
  for (const field of POLICY_FIELDS) {
    if (record.fields[field] === undefined) delete next[field];
    else next[field] = record.fields[field];
  }
  if (isDeepStrictEqual(next, current)) return { changed: false };
  await mkdir(dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.tmp`;
  await writeFile(part, `${JSON.stringify(next, null, 2)}\n`);
  await rename(part, file);
  return { changed: true };
}

export function policyStep({ read, file, lanesDir }) {
  const marker = join(lanesDir, POLICY_MARKER);
  return async () => {
    let record;
    try { record = await read(); }
    catch (error) {
      await writeFile(marker, `${String(error?.message ?? error).split("\n")[0]}\n`, { flag: "wx" }).catch((failed) => { if (failed.code !== "EEXIST") throw failed; });
      throw error;
    }
    await rm(marker, { force: true });
    await compilePolicy({ record, file });
  };
}
