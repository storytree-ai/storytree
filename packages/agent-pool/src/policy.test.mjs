import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { connect, useStoryKinds } from "@storytree/library";
import { testServerUrl, withLibrary } from "@storytree/library/testing/pg";
import { removeTemp } from "@storytree/test-waits";

import { compilePolicy, POLICY_FIELDS, POLICY_KIND, POLICY_MARKER, policyRecord, policyStep, poolPolicyKinds, seedPolicy, setPolicy } from "./policy.mjs";

const SOURCE = {
  machine: "mint", checkout: "~/code/storytree03", lanes: "~/storytree-lanes", sessions: 3, identity: { name: "Mick", email: "m@example.com" },
  cloud: { enabled: true, cap: 2, trigger: "night" }, engines: { codex: { model: "gpt-6-astra" }, switchAt: 95 }, projects: [{ name: "storytree" }],
};

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "pool-policy-"));
  t.after(() => removeTemp(path));
  return path;
}

async function written(dir, name, value) {
  const file = join(dir, name);
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

test("3.52 · a pool-policy set saves the new values, who set them and his words for why in the machine's record history, and refuses a field outside the policy", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  assert.deepEqual(POLICY_FIELDS, ["cloud", "engines", "watcher", "projects", "credentialEnds"]);
  assert.deepEqual(poolPolicyKinds.map(({ kind, version }) => [kind, version]), [[POLICY_KIND, 1]]);
  assert.equal(POLICY_KIND, "pool-policy");
  const dir = await folder(t);
  const file = await written(dir, "agent-pool.json", SOURCE);
  await withLibrary(async (library) => {
    await seedPolicy(library, { machine: "mint", file, said: "first record from the box's file", by: "owner:mick", writer: { actor: "owner:mick" } });
    const record = await setPolicy(library, {
      machine: "mint", values: { "cloud.cap": "4", "engines.switchAt": "90", "cloud.trigger": "idle" },
      said: "more cloud lanes while Codex is cheap", by: "owner:mick", writer: { actor: "owner:mick" },
    });
    const kept = await policyRecord(library, "mint");
    assert.equal(kept.id, record.id);
    assert.deepEqual(kept.fields.cloud, { enabled: true, cap: 4, trigger: "idle" }, "a number parses as a number, a word stays text, the rest of the field stays");
    assert.deepEqual(kept.fields.engines, { codex: { model: "gpt-6-astra" }, switchAt: 90 });
    assert.deepEqual(kept.fields.projects, [{ name: "storytree" }]);
    assert.deepEqual(kept.fields.change, { by: "owner:mick", fields: ["cloud.cap", "engines.switchAt", "cloud.trigger"], said: "more cloud lanes while Codex is cheap", at: kept.fields.change.at });
    assert.match(kept.fields.change.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);

    const history = await library.history({ id: record.id });
    const last = history.at(-1);
    assert.equal(last.action, "updated");
    assert.equal(last.actor, "owner:mick");
    assert.deepEqual(last.record.fields.change, kept.fields.change, "the history entry holds who changed what and his words");
    assert.equal(history.at(-2).record.fields.cloud.cap, 2, "the entry before it holds the earlier values");

    await assert.rejects(setPolicy(library, { machine: "mint", values: { "cloud.cap": "9" }, said: "", by: "owner:mick", writer: {} }), /said/);
    await assert.rejects(setPolicy(library, { machine: "mint", values: { "cloud.cap": "9" }, said: "   ", by: "owner:mick", writer: {} }), /said/);
    for (const outside of ["machine", "checkout", "lanes", "identity.name", "sessions", "github"]) {
      await assert.rejects(setPolicy(library, { machine: "mint", values: { "cloud.cap": "9", [outside]: "x" }, said: "trying", by: "owner:mick", writer: {} }), new RegExp(outside.split(".")[0]), outside);
    }
    const after = await policyRecord(library, "mint");
    assert.deepEqual(after.fields, kept.fields, "every refused set left the record as it was");
    assert.equal((await library.history({ id: record.id })).length, history.length);
  });
});

test("3.53 · compiling the pool policy writes only its fields into the machine file, keeps every other key, and leaves the file alone with no record; seeding makes the record once from the file", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  const dir = await folder(t);
  const source = await written(dir, "source.json", SOURCE);
  const target = await written(dir, "target.json", {
    machine: "mint", checkout: "/elsewhere", lanes: "/lanes", sessions: 7, identity: { name: "Other", email: "o@example.com" }, github: "app",
    cloud: { enabled: false, cap: 9 }, watcher: { fixesPerRed: 5 }, credentialEnds: "2027-01-01",
  });
  await withLibrary(async (library) => {
    assert.equal(await policyRecord(library, "mint"), undefined, "a machine with no record has none");
    const absent = await compilePolicy({ record: undefined, file: target });
    assert.equal(absent.changed, false);
    assert.equal(JSON.parse(await readFile(target, "utf8")).cloud.cap, 9, "no record leaves the file alone");

    const seeded = await seedPolicy(library, { machine: "mint", file: source, said: "seeded from the file", by: "owner:mick", writer: { actor: "owner:mick" } });
    const fields = Object.keys(seeded.fields);
    assert.deepEqual(fields.filter((key) => !["machine", "change", ...POLICY_FIELDS].includes(key)), [], "the record keeps only policy fields, never the file's other keys");
    assert.equal(seeded.fields.machine, "mint");
    assert.deepEqual([seeded.fields.cloud, seeded.fields.engines, seeded.fields.projects], [SOURCE.cloud, SOURCE.engines, SOURCE.projects]);
    assert.equal(seeded.fields.watcher, undefined);
    await assert.rejects(seedPolicy(library, { machine: "mint", file: target, said: "again", by: "owner:mick", writer: {} }), /mint|already|record/i);
    assert.deepEqual((await policyRecord(library, "mint")).fields, seeded.fields, "a refused seed changed nothing");

    const record = await policyRecord(library, "mint");
    const first = await compilePolicy({ record, file: target });
    assert.equal(first.changed, true);
    assert.deepEqual(JSON.parse(await readFile(target, "utf8")), {
      machine: "mint", checkout: "/elsewhere", lanes: "/lanes", sessions: 7, identity: { name: "Other", email: "o@example.com" }, github: "app",
      cloud: SOURCE.cloud, engines: SOURCE.engines, projects: SOURCE.projects,
    }, "policy keys replaced by the record's, a key the record lacks removed, every other key kept");

    const old = new Date("2026-01-01T00:00:00Z");
    await utimes(target, old, old);
    const text = await readFile(target, "utf8");
    const again = await compilePolicy({ record, file: target });
    assert.equal(again.changed, false);
    assert.equal(await readFile(target, "utf8"), text);
    assert.equal((await stat(target)).mtimeMs, old.getTime(), "an unchanged policy does not rewrite the file");
  });
});

test("3.54 · the policy step compiles the machine's record, clears the library-unreachable marker once the library answers, and leaves the marker with its reason and rethrows when it does not", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  assert.equal(POLICY_MARKER, "pool-library-unreachable");
  const dir = await folder(t);
  const lanesDir = await folder(t);
  const file = await written(dir, "agent-pool.json", { machine: "mint", sessions: 3, cloud: { enabled: false, cap: 2 } });
  const source = await written(dir, "source.json", SOURCE);
  const marker = join(lanesDir, POLICY_MARKER);
  await withLibrary(async (library) => {
    const down = new Error("connect ECONNREFUSED 127.0.0.1:5432");
    await assert.rejects(policyStep({ read: async () => { throw down; }, file, lanesDir })(), (error) => error === down);
    assert.match(await readFile(marker, "utf8"), /ECONNREFUSED 127\.0\.0\.1:5432/, "the marker holds the reason");
    assert.equal(JSON.parse(await readFile(file, "utf8")).cloud.cap, 2, "the file is left as it was while the library is unreachable");

    await seedPolicy(library, { machine: "mint", file: source, said: "seeded", by: "owner:mick", writer: {} });
    await policyStep({ read: () => policyRecord(library, "mint"), file, lanesDir })();
    await assert.rejects(stat(marker), { code: "ENOENT" }, "the marker is gone once the library answers");
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { machine: "mint", sessions: 3, cloud: SOURCE.cloud, engines: SOURCE.engines, projects: SOURCE.projects });

    await writeFile(marker, "stale");
    await policyStep({ read: async () => undefined, file, lanesDir })();
    await assert.rejects(stat(marker), { code: "ENOENT" }, "a library that answers with no record also clears the marker");
  });
});

test("3.55 · the pool policy's engines hold the engine set (each engine's model and whether it is active, any engine name, the override, the always-on lane and the fallback order) and refuse an override, always-on engine or fallback naming an engine the set lacks", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  const dir = await folder(t);
  const owner = { by: "owner:mick", writer: { actor: "owner:mick" } };
  const engines = { codex: { model: "gpt-6-astra" }, claude: { model: "claude-opus-5-5", active: true }, switchAt: 95 };
  const file = await written(dir, "agent-pool.json", { machine: "mint", engines });
  await withLibrary(async (library) => {
    await seedPolicy(library, { machine: "mint", file, said: "seeded", ...owner });
    const set = (values) => setPolicy(library, { machine: "mint", values, said: "engine set", ...owner });
    const kept = async () => (await policyRecord(library, "mint")).fields.engines;

    await set({ "engines.gpt": '{"model":"gpt-6","active":false,"baseUrl":"http://127.0.0.1:8080","backoffMinutes":30}' });
    assert.deepEqual((await kept()).gpt, { model: "gpt-6", active: false, baseUrl: "http://127.0.0.1:8080", backoffMinutes: 30 }, "a new engine name joins the set with no schema change");
    await set({ "engines.override": "gpt", "engines.alwaysOn": '{"engine":"codex","lanes":2}', "engines.fallback": '["claude","gpt","codex"]' });
    assert.deepEqual(await kept(), {
      ...engines, gpt: { model: "gpt-6", active: false, baseUrl: "http://127.0.0.1:8080", backoffMinutes: 30 },
      override: "gpt", alwaysOn: { engine: "codex", lanes: 2 }, fallback: ["claude", "gpt", "codex"],
    });
    await set({ "engines.codex": '{"active":true}' });
    assert.deepEqual((await kept()).codex, { active: true }, "an engine entry holds each of its keys as optional");

    const before = (await policyRecord(library, "mint")).fields;
    const history = (await library.history({ id: (await policyRecord(library, "mint")).id })).length;
    for (const [values, named] of [
      [{ "engines.override": "kimi" }, /kimi/],
      [{ "engines.alwaysOn": '{"engine":"kimi","lanes":1}' }, /kimi/],
      [{ "engines.fallback": '["claude","kimi"]' }, /kimi/],
      [{ "engines.alwaysOn": '{"engine":"codex","lanes":0}' }, /lanes/],
      [{ "engines.alwaysOn": '{"engine":"codex","lanes":1.5}' }, /lanes/],
      [{ "engines.alwaysOn": '{"lanes":1}' }, /engine/],
      [{ "engines.gpt": '{"model":"gpt-6","speed":"fast"}' }, /speed/],
      [{ "engines.gpt": '{"model":"gpt-6","active":"yes"}' }, /active/],
    ]) await assert.rejects(set(values), named, JSON.stringify(values));
    assert.deepEqual((await policyRecord(library, "mint")).fields, before, "every refused set left the record as it was");
    assert.equal((await library.history({ id: (await policyRecord(library, "mint")).id })).length, history);

    const refused = await written(dir, "refused.json", { machine: "other", engines: { codex: { model: "m" }, override: "kimi" } });
    await assert.rejects(seedPolicy(library, { machine: "other", file: refused, said: "seeded", ...owner }), /kimi/, "a seed naming an engine the set lacks is refused");
    assert.equal(await policyRecord(library, "other"), undefined);
    const fine = await written(dir, "fine.json", { machine: "other", engines: { codex: { model: "m" }, override: "codex", alwaysOn: { engine: "codex", lanes: 1 }, fallback: ["codex"] } });
    assert.deepEqual((await seedPolicy(library, { machine: "other", file: fine, said: "seeded", ...owner })).fields.engines, { codex: { model: "m" }, override: "codex", alwaysOn: { engine: "codex", lanes: 1 }, fallback: ["codex"] });
  });
});

async function seeded(t, library) {
  const file = await written(await folder(t), "agent-pool.json", SOURCE);
  return seedPolicy(library, { machine: "mint", file, said: "first record from the box's file", by: "owner:mick", writer: { actor: "owner:mick" } });
}

const addWebsite = (library) => setPolicy(library, {
  machine: "mint", values: { projects: '[{"name":"storytree"},{"name":"storytree-website"}]' },
  said: "the website too", by: "owner:mick", writer: { actor: "owner:mick" },
});

test("3.52 · a pool-policy set of a list the record already holds saves the new list", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  await withLibrary(async (library) => {
    const { id } = await seeded(t, library);

    await addWebsite(library);

    assert.deepEqual((await policyRecord(library, "mint")).fields.projects, [{ name: "storytree" }, { name: "storytree-website" }]);
    assert.deepEqual((await library.history({ id })).map(({ action }) => action), ["created", "updated"]);
  });
});

test("library 7.102 · a projects list another writer changes between a pool-policy set's read and its write is not lost: the set is refused naming the record and field, or keeps the other writer's entry", async (t) => {
  t.after(useStoryKinds(poolPolicyKinds));
  await withLibrary(async (library) => {
    const { id } = await seeded(t, library);
    const storytree = await connect({ url: testServerUrl() });
    try {
      const other = await storytree.openProject(library.name);
      const outsideTheSet = AsyncLocalStorage.snapshot();
      let asked;
      const asking = new Promise((resolve) => (asked = resolve));
      let holding = 0;
      let meanwhile;
      const addMail = () => {
        asked();
        return other.inOneWrite(async () => {
          const { projects } = (await other.get(id)).fields;
          await other.editStoryRecord(id, { projects: [...projects, { name: "storytree-mail" }] }, { actor: "session:other", read: { projects } });
        });
      };
      const afterReading = (read) => async (...given) => {
        const found = await read(...given);
        if (meanwhile === undefined && [found].flat().some((record) => record?.id === id)) {
          meanwhile = outsideTheSet(addMail);
          meanwhile.catch(() => undefined);
          await (holding > 0 ? Promise.race([asking, meanwhile]) : meanwhile);
        }
        return found;
      };
      const setting = {
        ...library,
        get: afterReading(library.get),
        list: afterReading(library.list),
        inOneWrite: (work, options) => library.inOneWrite(async () => {
          holding += 1;
          try { return await work(); } finally { holding -= 1; }
        }, options),
      };

      const refusal = await addWebsite(setting).then(() => undefined, (error) => error);

      assert.ok(meanwhile, "the other writer wrote once the set had read the record");
      await meanwhile;
      const names = (await policyRecord(library, "mint")).fields.projects.map(({ name }) => name);
      assert.ok(names.includes("storytree-mail"), `the other writer's entry is kept: ${names.join(", ")}; the set ${refusal === undefined ? "was saved" : `was refused: ${refusal.message}`}`);
      if (refusal === undefined) assert.deepEqual([...names].sort(), ["storytree", "storytree-mail", "storytree-website"]);
      else {
        assert.ok(refusal.message.includes(id) && refusal.message.includes("projects"), refusal.message);
        assert.deepEqual(names, ["storytree", "storytree-mail"], "a refused set wrote nothing");
      }
    } finally {
      await storytree.close();
    }
  });
});
