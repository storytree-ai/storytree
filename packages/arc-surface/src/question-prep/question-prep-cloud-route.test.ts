import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { cloudRoute } from "./question-prep-cloud.js";

interface HomeRecord {
  readonly pool?: object;
  readonly secrets?: unknown;
  readonly lanes?: readonly { readonly state: string }[];
}

const ON = { cloud: { enabled: true, cap: 3, trigger: "trig_01abc" }, engines: { claude: { active: true } } };
const SECRETS = { CLOUD_TRIGGER_TOKEN: "sk-ant-oat01-x", CLOUD_TRIGGER_ID: "trig_from_secrets" };

async function withHome(record: HomeRecord, body: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(path.join(tmpdir(), "cloud-route-"));
  const saved = { AGENT_POOL_CONFIG: process.env.AGENT_POOL_CONFIG, LANES_DIR: process.env.LANES_DIR };
  delete process.env.AGENT_POOL_CONFIG;
  delete process.env.LANES_DIR;
  try {
    await mkdir(path.join(home, ".storytree"), { recursive: true });
    await mkdir(path.join(home, "storytree-lanes"), { recursive: true });
    if (record.pool !== undefined) await writeFile(path.join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/storytree-lanes", ...record.pool }));
    if (record.secrets !== undefined) await writeFile(path.join(home, ".storytree", "secrets.json"), JSON.stringify(record.secrets));
    if (record.lanes !== undefined) await writeFile(path.join(home, "storytree-lanes", "pool-cloud.json"), JSON.stringify({ lanes: record.lanes }));
    await body(home);
  } finally {
    if (saved.AGENT_POOL_CONFIG === undefined) delete process.env.AGENT_POOL_CONFIG;
    else process.env.AGENT_POOL_CONFIG = saved.AGENT_POOL_CONFIG;
    if (saved.LANES_DIR === undefined) delete process.env.LANES_DIR;
    else process.env.LANES_DIR = saved.LANES_DIR;
    await removeTemp(home);
  }
}

const never = (async () => { throw new Error("no fire expected"); }) as unknown as typeof fetch;
const RUN = {} as never;

test("6.5 · the pool policy sends prep to the cloud only with the cloud switch on, the Claude engine active, a trigger and a token known: each missing leaves it on the box", async () => {
  await withHome({ pool: ON, secrets: SECRETS }, async (home) => {
    assert.notEqual(await cloudRoute(home, never), undefined, "all four present: the cloud route is offered");
  });
  await withHome({ pool: { ...ON, cloud: { ...ON.cloud, enabled: false } }, secrets: SECRETS }, async (home) => {
    assert.equal(await cloudRoute(home, never), undefined, "the cloud switch is off");
  });
  await withHome({ pool: { cloud: ON.cloud }, secrets: SECRETS }, async (home) => {
    assert.equal(await cloudRoute(home, never), undefined, "no engines in the record");
  });
  await withHome({ pool: { ...ON, engines: { claude: { active: false } } }, secrets: SECRETS }, async (home) => {
    assert.equal(await cloudRoute(home, never), undefined, "the Claude engine is not active");
  });
  await withHome({ pool: { ...ON, cloud: { enabled: true, cap: 3 } }, secrets: { CLOUD_TRIGGER_TOKEN: "sk-ant-oat01-x" } }, async (home) => {
    assert.equal(await cloudRoute(home, never), undefined, "no trigger anywhere");
  });
  await withHome({ pool: ON, secrets: { CLOUD_TRIGGER_ID: "trig_from_secrets" } }, async (home) => {
    assert.equal(await cloudRoute(home, never), undefined, "no token");
  });
  await withHome({ pool: ON, secrets: { CLOUD_TRIGGER_TOKEN: "" } }, async (home) => {
    assert.equal(await cloudRoute(home, never), undefined, "an empty token is no token");
  });
  await withHome({ pool: ON }, async (home) => {
    assert.equal(await cloudRoute(home, never), undefined, "no secrets file");
  });
  await withHome({}, async (home) => {
    assert.equal(await cloudRoute(home, never), undefined, "no pool file");
  });
});

test("6.5 · the cloud task's trigger is the pool record's cloud.trigger, else CLOUD_TRIGGER_ID from the secrets, and an empty or non-text cloud.trigger falls back to the secrets", async () => {
  const urls: string[] = [];
  const fetchFire = (async (url: string) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => ({ claude_code_session_id: "session_01" }) };
  }) as unknown as typeof fetch;
  const triggerFor = async (cloud: unknown): Promise<string | undefined> => {
    let used: string | undefined;
    await withHome({ pool: { ...ON, cloud }, secrets: SECRETS }, async (home) => {
      const route = await cloudRoute(home, fetchFire);
      if (route === undefined) return;
      await route.fire(RUN, "payload");
      used = urls.at(-1);
    });
    return used;
  };
  const url = (trigger: string) => `https://api.anthropic.com/v1/claude_code/routines/${trigger}/fire`;

  assert.equal(await triggerFor({ enabled: true, trigger: "trig_01abc" }), url("trig_01abc"), "the pool record's trigger wins");
  assert.equal(await triggerFor({ enabled: true }), url("trig_from_secrets"), "no cloud.trigger: the secrets'");
  assert.equal(await triggerFor({ enabled: true, trigger: "" }), url("trig_from_secrets"), "an empty cloud.trigger: the secrets'");
  assert.equal(await triggerFor({ enabled: true, trigger: 7 }), url("trig_from_secrets"), "a cloud.trigger that is not text: the secrets'");
});

test("6.5 · the cloud's room is the pool record's cloud.cap (two when it names none) less the live lanes in the dispatcher's cloud ledger, counting only live ones", async () => {
  await withHome({ pool: ON, secrets: SECRETS }, async (home) => {
    assert.equal((await cloudRoute(home, never))?.room, 3, "no ledger: the whole cap");
  });
  await withHome({ pool: ON, secrets: SECRETS, lanes: [{ state: "live" }, { state: "landed" }, { state: "failed" }, { state: "live" }] }, async (home) => {
    assert.equal((await cloudRoute(home, never))?.room, 1, "two of the four lanes are live");
  });
  await withHome({ pool: { ...ON, cloud: { enabled: true, trigger: "trig_01abc" } }, secrets: SECRETS, lanes: [{ state: "live" }] }, async (home) => {
    assert.equal((await cloudRoute(home, never))?.room, 1, "no cap named: two, less the one live lane");
  });
  await withHome({ pool: ON, secrets: SECRETS, lanes: [{ state: "landed" }] }, async (home) => {
    assert.equal((await cloudRoute(home, never))?.room, 3, "a landed lane holds no room");
  });
});

test("6.5 · the fire is one POST to the cloud task's trigger with the token as bearer and the payload as the text, and answers the session and its link; a refused fire throws its status and an answer with no session throws", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  let answer: { ok: boolean; status: number; body: unknown } = { ok: true, status: 200, body: { claude_code_session_id: "session_01abc", claude_code_session_url: "https://cloud.example/session_01abc" } };
  const fetchFire = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return { ok: answer.ok, status: answer.status, json: async () => answer.body };
  }) as unknown as typeof fetch;

  await withHome({ pool: ON, secrets: SECRETS }, async (home) => {
    const route = (await cloudRoute(home, fetchFire))!;
    assert.deepEqual(await route.fire(RUN, "Question prep prep-1 for question_1"), { session: "session_01abc", url: "https://cloud.example/session_01abc" });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.url, "https://api.anthropic.com/v1/claude_code/routines/trig_01abc/fire");
    assert.equal(seen[0]!.init.method, "POST");
    assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), { text: "Question prep prep-1 for question_1" });
    const headers = seen[0]!.init.headers as Record<string, string>;
    assert.equal(headers.authorization, "Bearer sk-ant-oat01-x");

    answer = { ok: true, status: 200, body: { claude_code_session_id: "session_02" } };
    assert.deepEqual(await route.fire(RUN, "p"), { session: "session_02" }, "no link answered: none claimed");

    answer = { ok: false, status: 503, body: { claude_code_session_id: "session_03" } };
    await assert.rejects(route.fire(RUN, "p"), /HTTP 503/, "a refused fire throws even when its body names a session");

    answer = { ok: true, status: 200, body: {} };
    await assert.rejects(route.fire(RUN, "p"), /no session/);
  });
});
