import assert from "node:assert/strict";
import { test } from "node:test";
import { setSetting } from "@storytree/project-and-caller";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";

import { arcOf, withWorld, type World } from "../testing/claims-world.js";
import { NOTICEBOARD_BOARD } from "./board-verbs.js";
import { claim, claimRefusal, holdForPull, readClaims, release, type ClaimContext } from "./index.js";
import { refusalText } from "./refusals.js";

async function board(context: ClaimContext, id: string): Promise<string> {
  return withTempDir(async (folder) =>
    (await NOTICEBOARD_BOARD.act({ id }, { ...context, folder } as never, { door: "command", say: (step) => step.command ?? step.tool! })).text);
}

async function withIdleAfter(setting: string, body: () => Promise<void>): Promise<void> {
  await withTempDir(async (home) => {
    const previous = process.env.STORYTREE_HOME;
    process.env.STORYTREE_HOME = home;
    try {
      setSetting("idle-after", setting);
      await body();
    } finally {
      if (previous === undefined) delete process.env.STORYTREE_HOME;
      else process.env.STORYTREE_HOME = previous;
    }
  });
}

async function refusedFor(context: ClaimContext, id: string): Promise<string> {
  const answer = await claim(context, id, "I need it");
  assert.ok(!answer.ok && answer.refused === "held", `refused as held, not ${JSON.stringify(answer)}`);
  return refusalText(context.library, id, answer);
}

async function assertNamed(context: ClaimContext, id: string, holding: string, through: string, listedOn?: string): Promise<string> {
  const refusal = await refusedFor(context, id);
  assert.ok(refusal.includes(holding), `the claim's refusal says "${holding}": ${refusal}`);
  const answer = await board(context, id);
  assert.ok(answer.includes(holding), `the noticeboard says the refusal's words, "${holding}": ${answer}`);
  const beside = answer.replace(`${id}:`, "").replace(holding, "");
  assert.ok(beside.includes(through), `it names the capability the hold comes through, ${through}: ${answer}`);
  if (listedOn !== undefined) assert.ok(beside.includes(listedOn), `it names the increment whose list holds it, ${listedOn}: ${answer}`);
  return answer;
}

const refusalsRecorded = async ({ log, project }: World) => (await log.since(project, 0)).lines.filter((line) => line.kind === "claim-refused").length;

test("5.144 · `noticeboard <capability>` names the pull request holding it through its increment's list, in the refusal's words with the binding, records no refusal, and answers nobody to a session on the held branch", async () => {
  await withWorld(async (world) => {
    const { library, passwordReset, as } = world;
    const { park } = await arcOf(library);
    const driving = await park("password reset", [passwordReset]);
    const branch = "claude/increment-a-111111";
    assert.ok((await claim(as("A", { branch }), driving, "driving the password reset")).ok);
    await holdForPull(as("C"), "A", 12, branch);

    const holding = `watcher session pull-request-12 for ${driving} (driving the password reset); binds: held for PR #12 until it merges or closes (ADR-1037)`;
    await assertNamed(as("B"), passwordReset, holding, passwordReset, driving);

    const before = await refusalsRecorded(world);
    await board(as("B"), passwordReset);
    assert.equal(await refusalsRecorded(world), before, "reading the board records no refusal");

    const onBranch = as("E", { branch });
    assert.equal(await claimRefusal(onBranch, passwordReset), undefined, "a claim from the held branch is not refused");
    assert.equal(await board(onBranch, passwordReset), `${passwordReset}: nobody holds it.`);
  });
});

test("5.144 · `noticeboard <capability>` names the live holder of a hold through a nested capability, listed above or below the one asked or claimed inside it, with that capability and list, and answers nobody to the holder and for a sibling", async () => {
  await withWorld(async ({ library, emailForm, passwordReset, as }) => {
    const [story] = (await library.projectTree()).stories;
    const behind = { levels: ["packages/signup/src/email-form"] };
    const confirm = (await library.addCapability({ title: "Confirmation link", story: story!.id, parent: emailForm }, behind)).id;
    const expiry = (await library.addCapability({ title: "Link expiry", story: story!.id, parent: confirm }, { levels: ["packages/signup/src/email-form/confirm"] })).id;
    const hints = (await library.addCapability({ title: "Typo hints", story: story!.id, parent: emailForm }, behind)).id;
    const { park } = await arcOf(library);
    const other = await park("password reset", [passwordReset]);
    const above = await park("email form", [emailForm]);
    const bound = "binds: activity is within the claim quiet time";

    assert.ok((await claim(as("A"), other, "driving the password reset")).ok);
    assert.ok((await claim(as("A"), above, "driving the email form")).ok);
    const answer = await assertNamed(as("B"), expiry, `Claude Code session A for ${above}, ${other} (driving the email form); ${bound}`, emailForm, above);
    assert.equal(answer.split(other).length, 2, `only the list it comes through is named beside the holder's words: ${answer}`);
    assert.equal(await board(as("A"), expiry), `${expiry}: nobody holds it.`, "the holder's own hold would not refuse it");
    await release(as("A"), above);
    await release(as("A"), other);

    const below = await park("confirmation link", [confirm]);
    assert.ok((await claim(as("A"), below, "driving the confirmation link")).ok);
    await assertNamed(as("B"), emailForm, `Claude Code session A for ${below} (driving the confirmation link); ${bound}`, confirm, below);
    assert.equal(await board(as("B"), hints), `${hints}: nobody holds it.`, "a sibling of the listed capability is free");
    await release(as("A"), below);

    assert.ok((await claim(as("A"), expiry, "expiring the link")).ok);
    await assertNamed(as("B"), emailForm, `Claude Code session A (expiring the link); ${bound}`, expiry);
  });
});

test("5.144 · `noticeboard <capability>` answers nobody for an idle holder's increment list, and names the live holder through a list rather than an idle direct claim", async () => {
  await withIdleAfter("1h", async () => {
    await withWorld(async ({ library, log, project, emailForm, passwordReset, as }) => {
      const { park } = await arcOf(library);
      const stale = await park("old email form", [emailForm]);
      const driving = await park("password reset", [passwordReset]);
      const longAgo = { at: new Date(Date.now() - 3 * 3_600_000).toISOString() };
      const idle = { harness: "codex", source: "tool", kind: "claimed" } as const;

      await log.append(project, { ...idle, session: "D", increment: stale, reason: "driving it hours ago" }, longAgo);
      assert.equal(await claimRefusal(as("B"), emailForm), undefined, "an idle holder's list refuses no claim");
      assert.equal(await board(as("B"), emailForm), `${emailForm}: nobody holds it.`);

      await log.append(project, { ...idle, session: "E", capability: passwordReset, reason: "building it hours ago" }, longAgo);
      assert.ok((await claim(as("A"), driving, "driving the password reset")).ok);
      assert.equal((await readClaims(log, project)).find(({ capability }) => capability === passwordReset)?.holder, "idle", "the direct claim stands, idle");
      const answer = await assertNamed(as("B"), passwordReset,
        `Claude Code session A for ${driving} (driving the password reset); binds: activity is within the claim quiet time`, passwordReset, driving);
      assert.doesNotMatch(answer, /hours ago/, "the idle claim is not the answer");
    });
  });
});
