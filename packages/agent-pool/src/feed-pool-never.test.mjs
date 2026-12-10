import assert from "node:assert/strict";
import { test } from "node:test";

import { cloudOverflow } from "./cloud.mjs";
import { pickPool, readSurvey } from "./feed.mjs";

const now = Date.parse("2026-10-07T03:00:00Z");

async function surveyOfSiblings(claims, extra = {}) {
  const record = (id, arc, fields = {}) => ({ id, createdAt: new Date(now), fields: { arc, title: id, status: "proposal", parked: "2026-10-06T00:00:00Z", waits: [], capabilities: [`capability_${id}`], ...fields } });
  const library = { workSurvey: async () => ({
    arcs: [{ id: "arc_a", state: "active", openQuestions: 0 }, { id: "arc_b", state: "active", openQuestions: 0 }],
    increments: [record("a", "arc_a", extra.a), record("b", "arc_b", extra.b)],
    holds: () => ({ waits: {}, heldOn: {} }),
  }) };
  return readSurvey({ library, claims: async () => claims });
}

async function firedFor(found) {
  const fires = [];
  const cloud = cloudOverflow({
    config: { enabled: true, cap: 2, trigger: "trig_01abc", reviews: true }, secrets: async () => ({ token: "sk-ant-oat01-x" }), file: "/lanes/pool-cloud.json", now: () => now, say: () => {},
    read: async () => { throw Object.assign(new Error("none"), { code: "ENOENT" }); }, write: async () => {},
    fire: async (request) => { fires.push(request.text); return { session: `session_${request.text}`, url: "https://sessions.example/s" }; },
  });
  await cloud.overflow(found);
  return fires;
}

test("2.33 · an increment parked with pool never is picked by neither the box's dispatcher nor the cloud overflow, whether it has no claim, an idle claim or a live one", async () => {
  const claimed = (holder) => [{ increment: "a", session: "drill", holder, since: "2026-10-07T02:00:00Z" }];
  for (const [name, claims] of [["no claim", []], ["an idle claim", claimed("idle")], ["a live claim", claimed("live")]]) {
    const found = await surveyOfSiblings(claims, { a: { pool: "never" } });
    assert.equal(found.increments.find((one) => one.id === "a").pool, "never", `${name}: the survey carries the mark`);
    assert.equal(found.increments.find((one) => one.id === "b").pool, undefined, `${name}: an ordinary increment carries none`);
    const { picks, skipped } = pickPool(found, { max: 5, now });
    assert.deepEqual(picks.map((one) => one.id), ["b"], `${name}: only the ordinary sibling is picked`);
    assert.match(skipped.find((one) => one.id === "a").why, /never/, `${name}: skipped, and the reason names the mark`);
    assert.deepEqual(await firedFor(found), ["b"], `${name}: the cloud overflow fires for the sibling alone`);
  }
});

test("2.34 · a claim a live session holds keeps the cloud overflow off its increment", async () => {
  const found = await surveyOfSiblings([{ increment: "b", session: "desk", holder: "live", since: "2026-10-07T02:30:00Z" }]);
  assert.deepEqual(await firedFor(found), ["a"]);
});
