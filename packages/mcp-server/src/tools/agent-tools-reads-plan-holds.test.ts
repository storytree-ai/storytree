import assert from "node:assert/strict";
import { test } from "node:test";
import { readClaims } from "@storytree/session-management";
import { claudeCode, idOf, withAgent, type Agent } from "../testing/agent.js";
import { FOUNDED, planned, withProject } from "../testing/tool-world.js";

async function planLineOf(agent: Agent, capability: string): Promise<string> {
  const plan = await agent.call("show_plan");
  assert.equal(plan.isError, false, plan.text);
  const line = plan.text.split("\n").find((one) => one.trimStart().startsWith("Capability ") && one.includes(`(${capability}): `));
  assert.ok(line !== undefined, plan.text);
  return line;
}

async function refusalWords(contender: Agent, capability: string): Promise<string> {
  const refused = await contender.call("claim", { capability, reason: "I need it" });
  assert.equal(refused.isError, true, refused.text);
  const words = / is held by (.*?)\. Pick other work/.exec(refused.text)?.[1];
  assert.ok(words !== undefined, refused.text);
  return words;
}

function assertPlanNames(line: string, holding: string): void {
  assert.ok(line.replace(/\.$/, "").endsWith(`; held by ${holding}`), `show_plan's line ends "held by ${holding}": ${line}`);
}

async function claimed(agent: Agent, work: Record<string, string>, reason: string): Promise<void> {
  const answer = await agent.call("claim", { ...work, reason });
  assert.equal(answer.isError, false, answer.text);
}

async function parkedListing(agent: Agent, arc: string, title: string, capability: string): Promise<string> {
  return idOf(await agent.call("park_increment", { arc, title, objective: "Build it", body: "Red then green", capabilities: [capability] }));
}

test("9.66 · show_plan names the live holder of a capability a live session's increment lists, in the claim refusal's words with that capability and list, to the holder as to anyone else", async () => {
  await withProject(async ({ folder, library, log }) => {
    await withAgent(folder, claudeCode("holder"), async (holder) => {
      await withAgent(folder, claudeCode("contender"), async (contender) => {
        const { arc, capability } = await planned(holder);
        const increment = await parkedListing(holder, arc, "Sign-up form", capability);
        await claimed(holder, { increment }, "driving the form");

        const holding = `${await refusalWords(contender, capability)}, through capability ${capability} on the list of ${increment}`;
        assertPlanNames(await planLineOf(contender, capability), holding);
        assertPlanNames(await planLineOf(holder, capability), holding);

        await claimed(holder, { capability }, "closing the gap");
        const direct = (await readClaims(log, library.name)).find((claim) => claim.capability === capability);
        assert.ok(direct !== undefined, "the direct claim stands beside the list");
        assertPlanNames(await planLineOf(contender, capability), `${direct.label} ${direct.session}: closing the gap`);
      });
    });
  });
});

test("9.66 · show_plan names the live holder of a hold through a nested capability, listed above or below the one asked or claimed inside it, with that capability and any list, and says nobody holds a free sibling", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("holder"), async (holder) => {
      await withAgent(folder, claudeCode("contender"), async (contender) => {
        const { arc, story, capability: form } = await planned(holder);
        const behind = { levels: ["packages/signup/src/email-form"] };
        const confirm = (await library.addCapability({ title: "Confirmation link", story, parent: form }, behind)).id;
        const expiry = (await library.addCapability({ title: "Link expiry", story, parent: confirm }, { levels: ["packages/signup/src/email-form/confirm"] })).id;
        const hints = (await library.addCapability({ title: "Typo hints", story, parent: form }, behind)).id;

        const above = await parkedListing(holder, arc, "Email form", form);
        await claimed(holder, { increment: above }, "driving the email form");
        assertPlanNames(await planLineOf(contender, expiry), `${await refusalWords(contender, expiry)}, through capability ${form} on the list of ${above}`);
        assert.equal((await holder.call("release", { increment: above })).isError, false);

        const below = await parkedListing(holder, arc, "Confirmation link", confirm);
        await claimed(holder, { increment: below }, "driving the confirmation link");
        assertPlanNames(await planLineOf(contender, form), `${await refusalWords(contender, form)}, through capability ${confirm} on the list of ${below}`);
        assert.match(await planLineOf(contender, hints), /; nobody holds it\.?$/, "a sibling of the listed capability is free");
        assert.equal((await holder.call("release", { increment: below })).isError, false);

        await claimed(holder, { capability: expiry }, "expiring the link");
        assertPlanNames(await planLineOf(contender, form), `${await refusalWords(contender, form)}, through capability ${expiry}`);
      });
    });
  });
});

test("9.66 · show_plan names the live holder through an increment's list rather than an idle direct claim, and says nobody holds what only an idle holder's increment lists", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const reading = { quietMs: 3_600_000 };
    await withAgent(folder, claudeCode("holder", reading), async (holder) => {
      await withAgent(folder, claudeCode("contender", reading), async (contender) => {
        const { arc, story, capability: form } = await planned(holder);
        const reset = idOf(await holder.call("plan_capability", { story, title: "Password reset", ...FOUNDED }));
        const stale = await parkedListing(holder, arc, "Old email form", form);
        const driving = await parkedListing(holder, arc, "Password reset", reset);
        const longAgo = { at: new Date(Date.now() - 3 * 3_600_000).toISOString() };
        const idle = { harness: "codex", source: "tool", kind: "claimed" } as const;
        await log.append(project, { ...idle, session: "stale-lister", increment: stale, reason: "driving it hours ago" }, longAgo);
        await log.append(project, { ...idle, session: "stale-claimer", capability: reset, reason: "building it hours ago" }, longAgo);
        await claimed(holder, { increment: driving }, "driving the password reset");
        const direct = (await readClaims(log, library.name, reading)).find((claim) => claim.capability === reset);
        assert.equal(direct?.holder, "idle", "the direct claim stands, idle");

        const line = await planLineOf(contender, reset);
        assertPlanNames(line, `${await refusalWords(contender, reset)}, through capability ${reset} on the list of ${driving}`);
        assert.doesNotMatch(line, /hours ago|stale-claimer/, "the idle claim is not the answer");
        assert.match(await planLineOf(contender, form), /; nobody holds it\.?$/, "an idle holder's list refuses no claim");
      });
    });
  });
});
