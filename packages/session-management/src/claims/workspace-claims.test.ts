// Capability 5 · Claims
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "@storytree/project-and-caller/testing/folders";
import { claim, makeWorkspace, readClaims, release } from "./index.js";
import * as workspace from "./workspace.js";
import { sessionTools, type ToolCall } from "../tools.js";
import { withWorld } from "../testing/workspace-world.js";

test("5.62 · claiming an increment says to close it with its pull request where the folder's origin is on GitHub, and with a note naming the local commit where it has no remote", async () => {
  await withWorld(async ({ dir, log, library, project, site, park }) => {
    const tools = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string }>>();
    sessionTools().registerTools?.((name, _description, _input, act) => { tools.set(name, act as never); });
    const local = path.join(dir, "local");
    mkdirSync(local);
    git(local, "init", "-b", "main");
    git(site, "remote", "set-url", "origin", "git@github.com:someone/site.git");
    const claimIn = async (folder: string, session: string) =>
      (await tools.get("claim")!({ increment: await park(`work in ${session}`), reason: "driving it" }, { library, log, project, caller: { session }, folder, quietMs: 0, writer: {} } as unknown as ToolCall)).text;

    const hosted = await claimIn(site, "A");
    assert.match(hosted, /close it with its outcome and its pull request/);
    const bare = await claimIn(local, "B");
    assert.match(bare, /close it with its outcome and a note naming the local commit/);
    assert.doesNotMatch(bare, /pull request/, "a project with no remote is never told of a pull request");
  });
});

test("5.82 · claiming an increment with an empty capabilities list fills it, ascending, with the plan's capability ids its body names, skips an id that is no capability, then claims them with it; a listed increment is left as it is, and a body naming none leaves the list empty", async () => {
  await withWorld(async ({ log, library, project, site, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second] = (await Promise.all([capability("Form"), capability("Mail")])).sort();
    const stray = "capability_000000000000";
    const arc = (await library.createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const increment = async (title: string, body: string, capabilities?: string[]) => {
      const { id } = await library.addIncrement({ arc, title, objective: title, body });
      if (capabilities !== undefined) await library.editIncrement(id, { capabilities });
      return id;
    };
    const listOf = async (id: string) => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];
    const mine = async () => (await readClaims(log, project)).filter((one) => one.session === "A").map((one) => one.increment ?? one.capability).sort();

    const named = await increment("named", `Build it. Touches ${second}, then ${first}, and ${stray}, which is no capability.`);
    const made = await makeWorkspace(as("A"), named, "building the named one");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.deepEqual(await listOf(named), [first, second]);
    assert.deepEqual(await mine(), [first, named, second].sort());
    assert.ok(!(await mine()).includes(stray));

    const listed = await increment("listed", `Touches ${first} and ${second}.`, [second]);
    const kept = await makeWorkspace(as("A", site), listed, "building the listed one");
    assert.ok(kept.ok && kept.status === "ready", JSON.stringify(kept));
    assert.deepEqual(await listOf(listed), [second]);

    const none = await increment("none", "Nothing named here.");
    const bare = await makeWorkspace(as("A", site), none, "building the bare one");
    assert.ok(bare.ok && bare.status === "ready", JSON.stringify(bare));
    assert.deepEqual(await listOf(none), []);
  });
});

test("5.82 · claiming an increment whose body names a capability another live session holds is refused naming that capability and its holder, leaving no claim; an attached Codex workspace fills its empty list the same way", async () => {
  await withWorld(async ({ dir, log, library, project, site, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second] = (await Promise.all([capability("Form"), capability("Mail")])).sort();
    const arc = (await library.createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const increment = async (title: string, body: string) => (await library.addIncrement({ arc, title, objective: title, body })).id;
    const mine = async (session: string) => (await readClaims(log, project)).filter((one) => one.session === session).map((one) => one.increment ?? one.capability).sort();

    assert.equal((await claim({ ...as("B"), branch: "codex/mail" }, second, "the mail")).ok, true);
    const blocked = await increment("blocked", `Touches ${first} and ${second}.`);
    const held = await makeWorkspace(as("A"), blocked, "building the blocked one");
    assert.ok(!held.ok && held.refused === "held" && held.holder.session === "B" && "listed" in held && held.listed === second, JSON.stringify(held));
    assert.deepEqual(await mine("A"), []);

    await release(as("B"), second);
    const codex = await increment("codex", `Touches ${second} and ${first}.`);
    const prepared = await makeWorkspace(as("B"), codex, "building the codex one");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    const attached = await workspace.attachWorkspace(as("B"), codex, "building the codex one", { folder, ref: prepared.ref, name: prepared.name });
    assert.ok(attached.ok, JSON.stringify(attached));
    assert.deepEqual(((await library.get(codex))?.fields as { capabilities?: string[] }).capabilities, [first, second]);
    assert.deepEqual(await mine("B"), [codex, first, second].sort());
  });
});

test("5.83 · claiming an increment with an empty capabilities list fills it, ascending and once each, with the capabilities of the contracts it links, follows no link that is no contract, then claims them with it", async () => {
  await withWorld(async ({ log, library, project, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second, unlinked] = (await Promise.all([capability("Form"), capability("Mail"), capability("Audit")])).sort();
    const contract = async (of: string, title: string) => (await library.addContract({ title, capability: of })).id;
    const secondContracts = [await contract(second!, "Sends the welcome"), await contract(second!, "Retries a bounce")];
    const firstContract = await contract(first!, "Rejects a bad email");
    const arc = (await library.createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const { id } = await library.addIncrement({ arc, title: "linked", objective: "linked", body: "Build it.", links: [...secondContracts, firstContract, story.id, unlinked!] });
    const listOf = async () => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];
    const mine = async () => (await readClaims(log, project)).filter((one) => one.session === "A").map((one) => one.increment ?? one.capability).sort();

    const made = await makeWorkspace(as("A"), id, "building the linked one");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.deepEqual(await listOf(), [first, second]);
    assert.deepEqual(await mine(), [first, id, second].sort());
  });
});

test("5.83 · a linked contract's capability is merged with the capabilities the body names and a held one refuses the claim naming its holder, leaving no claim; a list that is not empty is never changed by the links", async () => {
  await withWorld(async ({ log, library, project, site, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second, third] = (await Promise.all([capability("Form"), capability("Mail"), capability("Audit")])).sort();
    const contract = async (of: string) => (await library.addContract({ title: `Pins ${of}`, capability: of })).id;
    const arc = (await library.createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const increment = async (title: string, body: string, links: string[], capabilities?: string[]) => {
      const { id } = await library.addIncrement({ arc, title, objective: title, body, links });
      if (capabilities !== undefined) await library.editIncrement(id, { capabilities });
      return id;
    };
    const listOf = async (id: string) => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];
    const mine = async (session: string) => (await readClaims(log, project)).filter((one) => one.session === session).map((one) => one.increment ?? one.capability).sort();

    const both = await increment("both", `Touches ${third}, then ${second}.`, [await contract(second!), await contract(first!)]);
    const made = await makeWorkspace(as("A"), both, "building the merged one");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.deepEqual(await listOf(both), [first, second, third]);
    assert.deepEqual(await mine("A"), [both, first, second, third].sort());

    const listed = await increment("listed", "Build it.", [await contract(first!)], [third!]);
    const kept = await makeWorkspace(as("A", site), listed, "building the listed one");
    assert.ok(kept.ok && kept.status === "ready", JSON.stringify(kept));
    assert.deepEqual(await listOf(listed), [third]);

    await release(as("A"), both);
    await release(as("A"), listed);
    for (const held of [first!, second!, third!]) await release(as("A"), held);
    assert.equal((await claim({ ...as("B"), branch: "codex/form" }, first!, "the form")).ok, true);
    const blocked = await increment("blocked", "Build it.", [await contract(first!), await contract(second!)]);
    const refused = await makeWorkspace(as("A"), blocked, "building the blocked one");
    assert.ok(!refused.ok && refused.refused === "held" && refused.holder.session === "B" && "listed" in refused && refused.listed === first, JSON.stringify(refused));
    assert.deepEqual(await mine("A"), []);
  });
});
