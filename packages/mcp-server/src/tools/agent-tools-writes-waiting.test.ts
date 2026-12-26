import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeCode, idOf, withAgent } from "../testing/agent.js";
import { git } from "@storytree/project-and-caller/testing/folders";
import { FOUNDED, planned, withProject } from "../testing/tool-world.js";

test("9.61 · plan_edge, and plan_contract on that link, called by a session holding an increment claimed on a branch, answer that they wait on the increment and leave show_plan as it was; plan_edge given the same link again rewrites its waiting description; a link out of a capability the increment planned, or with no such increment, is written live", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/reading-link");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability: form } = await planned(agent);
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const mail = idOf(await agent.call("plan_capability", { story, title: "Mailer", ...FOUNDED }));
      const writtenLive = async (from: string, to: string) => {
        const edge = await agent.call("plan_edge", { from, to });
        const contract = await agent.call("plan_contract", { edge: idOf(edge), title: "Reads it live" });
        for (const answer of [edge, contract]) {
          assert.equal(answer.isError, false, answer.text);
          assert.doesNotMatch(answer.text, /wait/i, answer.text);
          assert.notEqual(await library.get(idOf(answer)), null, answer.text);
        }
      };
      await writtenLive(mail, form);
      const increment = idOf(await agent.call("park_increment", { arc, title: "Reading link", objective: "Link them", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the reading link" })).isError, false);
      const shown = (await agent.call("show_plan")).text;
      const waiting = async () => (((await library.get(increment))?.fields as { pending?: { record: string; after?: { description?: string } }[] }).pending ?? []);

      const edge = await agent.call("plan_edge", { from: link, to: form, description: "Reads the typed address" });
      assert.equal(edge.isError, false, edge.text);
      const contract = await agent.call("plan_contract", { edge: idOf(edge), title: "The link reads the checked address" });
      assert.equal(contract.isError, false, contract.text);
      for (const answer of [edge, contract]) {
        assert.match(answer.text, /wait/i, answer.text);
        assert.ok(answer.text.includes(increment), answer.text);
        assert.equal(await library.get(idOf(answer)), null, `not live: ${answer.text}`);
      }
      assert.equal((await agent.call("show_plan")).text, shown, "show_plan is as it was");

      const again = await agent.call("plan_edge", { from: link, to: form, description: "Reads the checked address" });
      assert.equal(again.isError, false, again.text);
      assert.equal(again.data.id, idOf(edge), again.text);
      assert.ok(again.text.includes(increment), again.text);
      assert.deepEqual((await waiting()).map(({ record }) => record), [idOf(edge), idOf(contract)], "no second link waits");
      assert.equal((await waiting())[0]?.after?.description, "Reads the checked address");
      assert.equal((await agent.call("show_plan")).text, shown, "show_plan is as it was");

      const welcome = idOf(await agent.call("plan_capability", { story, title: "Welcome email", ...FOUNDED }));
      await writtenLive(welcome, form);
      assert.equal((await waiting()).length, 2, "nothing more waits");
    });
  });
});

test("9.62 · edit_plan of a waiting link or contract by its id changes what waits on the increment, and retire_from_plan of one takes it off the increment", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/reading-link");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability: form } = await planned(agent);
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Reading link", objective: "Link them", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the reading link" })).isError, false);
      const edge = idOf(await agent.call("plan_edge", { from: link, to: form, description: "Reads the typed address" }));
      const contract = idOf(await agent.call("plan_contract", { edge, title: "Checks the address" }));
      const other = idOf(await agent.call("plan_contract", { edge, title: "Reads nothing else" }));
      const pending = async () => (((await library.get(increment))?.fields as { pending?: { record: string; after?: { description?: string; title?: string } }[] }).pending ?? []);
      const waiting = async () => (await pending()).map(({ record }) => record);
      const live = await library.projectTree();
      assert.deepEqual(await waiting(), [edge, contract, other]);

      const redescribed = await agent.call("edit_plan", { id: edge, description: "Reads the checked address" });
      assert.equal(redescribed.isError, false, redescribed.text);
      assert.ok(redescribed.text.includes(increment), redescribed.text);
      const annotated = await agent.call("edit_plan", { id: contract, description: "An unchecked one is refused" });
      assert.equal(annotated.isError, false, annotated.text);
      assert.ok(annotated.text.includes(increment), annotated.text);
      assert.deepEqual((await pending()).slice(0, 2).map(({ after }) => after?.description), ["Reads the checked address", "An unchecked one is refused"]);
      assert.deepEqual(await library.projectTree(), live, "the live plan is as it was");

      const dropped = await agent.call("retire_from_plan", { id: other, reason: "said by the first" });
      assert.equal(dropped.isError, false, dropped.text);
      assert.ok(dropped.text.includes(increment), dropped.text);
      assert.deepEqual(await waiting(), [edge, contract]);
      const unlinked = await agent.call("retire_from_plan", { id: edge, reason: "no longer read" });
      assert.equal(unlinked.isError, false, unlinked.text);
      assert.deepEqual(await waiting(), [], "its contract goes with it");
      assert.deepEqual(await library.projectTree(), live, "the live plan is as it was");
    });
  });
});
