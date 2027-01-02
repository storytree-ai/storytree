import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "@storytree/project-and-caller/testing/folders";
import { workRecords } from "@storytree/work-records";
import { claim, makeWorkspace, readClaims, release } from "./index.js";
import * as workspace from "./workspace.js";
import { sessionTools, type ToolCall } from "../door/tools.js";
import { withWorld, WORDS } from "../testing/workspace-world.js";
import { WORKSPACE_FAMILIES } from "./verbs.js";

test("5.92 · claiming an increment with an explicit none-needed reason claims no listed capabilities and leaves its list empty despite capability ids, contract ids, contract numbers and contract links in its text, while legacy omitted and explicitly empty states still fill and claim them", async () => {
  await withWorld(async ({ log, library, project, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = (await library.addCapability({ title: "Form", story: story.id })).id;
    const mail = (await library.addCapability({ title: "Mail", story: story.id })).id;
    const sends = (await library.addContract({ title: "7.1 · Sends the welcome", capability: mail })).id;
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const body = `Studies ${form}, the contract ${sends} and its number 7.1.`;
    const fieldsOf = async (id: string) => (await library.get(id))?.fields as { capabilities?: string[]; noneNeeded?: string };
    const claimed = async () => (await readClaims(log, project)).filter((one) => one.session === "A").map((one) => one.increment ?? one.capability).sort();

    const explicit = (await workRecords(library).addIncrement({ arc, title: "Explicit none", objective: "Study", body, links: [sends], noneNeeded: "Library research only" })).id;
    const made = await makeWorkspace(as("A"), explicit, "studying the explicit none");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.deepEqual((await fieldsOf(explicit)).capabilities ?? [], []);
    assert.equal((await fieldsOf(explicit)).noneNeeded, "Library research only");
    assert.deepEqual(await claimed(), [explicit]);
    await release(as("A"), explicit);

    const legacy = async (title: string, capabilities?: string[]) => {
      const { id } = await workRecords(library).addIncrement({ arc, title, objective: "Build", body, links: [sends] });
      if (capabilities !== undefined) await workRecords(library).editIncrement(id, { capabilities });
      return id;
    };
    const legacyStates: Array<[string, string[] | undefined]> = [["Legacy omitted", undefined], ["Legacy empty", []]];
    for (const [title, capabilities] of legacyStates) {
      const legacyId = await legacy(title, capabilities);
      const filled = await makeWorkspace(as("A"), legacyId, "building the legacy empty one");
      assert.ok(filled.ok && filled.status === "ready", JSON.stringify(filled));
      assert.deepEqual((await fieldsOf(legacyId)).capabilities, [form, mail].sort());
      assert.deepEqual(await claimed(), [form, legacyId, mail].sort());
      await release(as("A"), legacyId);
      await release(as("A"), form);
      await release(as("A"), mail);
    }
  });
});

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

    const aliased = path.join(dir, "aliased");
    mkdirSync(aliased);
    git(aliased, "init", "-b", "main");
    git(aliased, "remote", "add", "origin", "git@github.com-little-forest:storytree-ai/little-forest.git");

    const hosted = await claimIn(site, "A");
    assert.match(hosted, /close it with its outcome and its pull request/);
    const viaAlias = await claimIn(aliased, "C");
    assert.match(viaAlias, /close it with its outcome and its pull request/, "an SSH host-alias origin on GitHub is told of a pull request");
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
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const increment = async (title: string, body: string, capabilities?: string[]) => {
      const { id } = await workRecords(library).addIncrement({ arc, title, objective: title, body });
      if (capabilities !== undefined) await workRecords(library).editIncrement(id, { capabilities });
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
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const increment = async (title: string, body: string) => (await workRecords(library).addIncrement({ arc, title, objective: title, body })).id;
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

test("5.112 · a workspace claim refused because a capability its body names is held by another live session leaves the increment's empty capabilities list empty", async () => {
  await withWorld(async ({ log, library, project, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second] = (await Promise.all([capability("Form"), capability("Mail")])).sort();
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const listOf = async (id: string) => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];

    assert.equal((await claim({ ...as("B"), branch: "codex/mail" }, second, "the mail")).ok, true);
    const { id } = await workRecords(library).addIncrement({ arc, title: "blocked", objective: "blocked", body: `Touches ${first} and ${second}.` });
    const held = await makeWorkspace(as("A"), id, "building the blocked one");

    assert.ok(!held.ok && held.refused === "held" && held.holder.session === "B" && "listed" in held && held.listed === second, JSON.stringify(held));
    assert.deepEqual(await listOf(id), []);
    assert.deepEqual((await readClaims(log, project)).filter((one) => one.session === "A"), []);
  });
});

test("5.112 · a Codex workspace that is only prepared leaves the increment's empty capabilities list empty until its attach fills it", async () => {
  await withWorld(async ({ dir, library, site, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second] = (await Promise.all([capability("Form"), capability("Mail")])).sort();
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const { id } = await workRecords(library).addIncrement({ arc, title: "codex", objective: "codex", body: `Touches ${second} and ${first}.` });
    const listOf = async () => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];

    const prepared = await makeWorkspace(as("B"), id, "building the codex one");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    assert.deepEqual(await listOf(), []);

    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    const attached = await workspace.attachWorkspace(as("B"), id, "building the codex one", { folder, ref: prepared.ref, name: prepared.name });
    assert.ok(attached.ok, JSON.stringify(attached));
    assert.deepEqual(await listOf(), [first, second]);
  });
});

test("5.112 · an attach refused because a capability its body names is held by another live session leaves the increment's empty capabilities list empty", async () => {
  await withWorld(async ({ dir, log, library, project, site, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second] = (await Promise.all([capability("Form"), capability("Mail")])).sort();
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const { id } = await workRecords(library).addIncrement({ arc, title: "codex blocked", objective: "codex blocked", body: `Touches ${first} and ${second}.` });
    const listOf = async () => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];

    const prepared = await makeWorkspace(as("B"), id, "building the codex blocked one");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    assert.equal((await claim({ ...as("A"), branch: "claude/mail" }, second, "the mail")).ok, true);
    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    const attached = await workspace.attachWorkspace(as("B"), id, "building the codex blocked one", { folder, ref: prepared.ref, name: prepared.name });

    assert.ok(!attached.ok && attached.refused === "held" && attached.holder.session === "A" && "listed" in attached && attached.listed === second, JSON.stringify(attached));
    assert.deepEqual(await listOf(), []);
    assert.deepEqual((await readClaims(log, project)).filter((one) => one.session === "B"), []);
  });
});

test("5.112 · a workspace claim on an increment whose capabilities list is already filled, or whose body names no capability, writes only the increment's change to active, and no capabilities write", async () => {
  await withWorld(async ({ library, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second] = (await Promise.all([capability("Form"), capability("Mail")])).sort();
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const listed = (await workRecords(library).addIncrement({ arc, title: "listed", objective: "listed", body: `Touches ${first} and ${second}.` })).id;
    await workRecords(library).editIncrement(listed, { capabilities: [second] });
    const bare = (await workRecords(library).addIncrement({ arc, title: "bare", objective: "bare", body: "Nothing named here." })).id;
    const seqOf = async (id: string) => (await library.history({ id })).at(-1)!.seq;
    const [listedBefore, bareBefore] = [await seqOf(listed), await seqOf(bare)];

    const keptListed = await makeWorkspace(as("A"), listed, "building the listed one");
    assert.ok(keptListed.ok && keptListed.status === "ready", JSON.stringify(keptListed));
    const keptBare = await makeWorkspace(as("A"), bare, "building the bare one");
    assert.ok(keptBare.ok && keptBare.status === "ready", JSON.stringify(keptBare));

    const statusesAfter = async (id: string, since: number) =>
      (await library.history({ id, since })).map((change) => (change.record as { fields: { status?: string } }).fields.status);
    assert.deepEqual(await statusesAfter(listed, listedBefore), ["active"]);
    assert.deepEqual(await statusesAfter(bare, bareBefore), ["active"]);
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
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const { id } = await workRecords(library).addIncrement({ arc, title: "linked", objective: "linked", body: "Build it.", links: [...secondContracts, firstContract, story.id, unlinked!] });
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
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const increment = async (title: string, body: string, links: string[], capabilities?: string[]) => {
      const { id } = await workRecords(library).addIncrement({ arc, title, objective: title, body, links });
      if (capabilities !== undefined) await workRecords(library).editIncrement(id, { capabilities });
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

test("5.85 · claiming an increment with an empty capabilities list fills it, ascending and once each, with the capabilities of the contracts its body names by contract id or by N.M number, merged with a capability id the body names, then claims them with it; a number that is only part of another contract's number is not matched", async () => {
  await withWorld(async ({ log, library, project, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second, third, fourth, decoy] = (await Promise.all([capability("Form"), capability("Mail"), capability("Audit"), capability("Queue"), capability("Other")])).sort();
    const contract = async (of: string, title: string) => (await library.addContract({ title, capability: of })).id;
    const byId = await contract(second!, "18.6 · Sends the welcome");
    await contract(first!, "18.7 · Undoes the leak");
    await contract(decoy!, "118.7 · Is another contract");
    await contract(decoy!, "18.70 · Is yet another contract");
    await contract(fourth!, "18.8 · Retries a bounce");
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const { id } = await workRecords(library).addIncrement({
      arc, title: "named contracts", objective: "named contracts",
      body: `Pin contract 18.7's leak-undo behavior, and ${byId}, and 18.8 · again; ${third} is touched too, and ${second} again.`,
    });
    const listOf = async () => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];
    const mine = async () => (await readClaims(log, project)).filter((one) => one.session === "A").map((one) => one.increment ?? one.capability).sort();

    const made = await makeWorkspace(as("A"), id, "building the contract-named one");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.deepEqual(await listOf(), [first, second, third, fourth]);
    assert.deepEqual(await mine(), [first, fourth, id, second, third].sort());
  });
});

test("5.85 · a number or contract id that resolves to no contract fills nothing and is no error, and a list that is not empty is never changed by the contracts its body names", async () => {
  await withWorld(async ({ log, library, project, site, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = async (title: string) => (await library.addCapability({ title, story: story.id })).id;
    const [first, second] = (await Promise.all([capability("Form"), capability("Mail")])).sort();
    const contract = async (of: string, title: string) => (await library.addContract({ title, capability: of })).id;
    const named = await contract(first!, "18.7 · Undoes the leak");
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const increment = async (title: string, body: string, capabilities?: string[]) => {
      const { id } = await workRecords(library).addIncrement({ arc, title, objective: title, body });
      if (capabilities !== undefined) await workRecords(library).editIncrement(id, { capabilities });
      return id;
    };
    const listOf = async (id: string) => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];
    const mine = async () => (await readClaims(log, project)).filter((one) => one.session === "A").map((one) => one.increment ?? one.capability).sort();

    const unknown = await increment("unknown", "Pin contract 99.9 and contract_000000000000, which are no contracts.");
    const bare = await makeWorkspace(as("A"), unknown, "building the unknown one");
    assert.ok(bare.ok && bare.status === "ready", JSON.stringify(bare));
    assert.deepEqual(await listOf(unknown), []);
    assert.deepEqual(await mine(), [unknown]);

    const mixed = await increment("mixed", "Pin contract 99.9, contract_000000000000 and contract 18.7.");
    const some = await makeWorkspace(as("A", site), mixed, "building the mixed one");
    assert.ok(some.ok && some.status === "ready", JSON.stringify(some));
    assert.deepEqual(await listOf(mixed), [first]);

    const listed = await increment("listed", `Pin contract 18.7 and ${named}.`, [second!]);
    const kept = await makeWorkspace(as("A", site), listed, "building the listed one");
    assert.ok(kept.ok && kept.status === "ready", JSON.stringify(kept));
    assert.deepEqual(await listOf(listed), [second]);
  });
});

test("5.85 · an N.M number carried by live contracts in two stories fills and claims neither capability, and the public make_workspace tool and workspace command report the number and both matching contract ids", async () => {
  await withWorld(async ({ log, library, project, site, as }) => {
    const firstStory = await library.addStory({ title: "Visitor can sign up" });
    const secondStory = await library.addStory({ title: "Visitor can reset a password" });
    const first = (await library.addCapability({ title: "Form", story: firstStory.id })).id;
    const second = (await library.addCapability({ title: "Reset", story: secondStory.id })).id;
    const firstContract = (await library.addContract({ title: "18.7 · Rejects a bad email", capability: first })).id;
    const secondContract = (await library.addContract({ title: "18.7 · Rejects an expired token", capability: second })).id;
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const increment = async (title: string) => (await workRecords(library).addIncrement({ arc, title, objective: title, body: "Pin contract 18.7." })).id;
    const fromTool = await increment("ambiguous through the tool");
    const fromCommand = await increment("ambiguous through the command");
    const tools = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string; refused?: boolean }>>();
    sessionTools().registerTools?.((name, _description, _input, act) => { tools.set(name, act as never); });

    const tool = await tools.get("make_workspace")!({ increment: fromTool, reason: "building the ambiguous one" }, { library, log, project, caller: { session: "A" }, folder: site, quietMs: 0, writer: {} } as unknown as ToolCall);
    assert.notEqual(tool.refused, true, tool.text);
    const command = await WORKSPACE_FAMILIES[0]!.bare!.act({ work: fromCommand, reason: "building the other ambiguous one", "despite-open-pulls": false }, as("A"), WORDS);
    const listOf = async (id: string) => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];
    const mine = async () => (await readClaims(log, project)).filter((one) => one.session === "A").map((one) => one.increment ?? one.capability).sort();

    assert.deepEqual(await listOf(fromTool), []);
    assert.deepEqual(await listOf(fromCommand), []);
    assert.deepEqual(await mine(), [fromCommand, fromTool].sort());
    for (const [door, text] of [["make_workspace tool", tool.text], ["workspace command", command.text]] as const) {
      assert.match(text, /ambiguous/i, door);
      assert.match(text, /18\.7/, door);
      assert.ok(text.includes(firstContract), `${door}: ${text}`);
      assert.ok(text.includes(secondContract), `${door}: ${text}`);
      assert.match(text, /cite .*contract/i, door);
    }
  });
});

test("5.85 · beside an ambiguous N.M number, explicit capability and contract ids and a linked contract still fill and claim their capabilities, and none of the ambiguous contracts' capabilities", async () => {
  await withWorld(async ({ log, library, project, as }) => {
    const firstStory = await library.addStory({ title: "Visitor can sign up" });
    const secondStory = await library.addStory({ title: "Visitor can reset a password" });
    const capability = async (title: string, story: string) => (await library.addCapability({ title, story })).id;
    const [ambiguousFirst, ambiguousSecond, explicit, byIdCapability, linkedCapability] = await Promise.all([
      capability("Form", firstStory.id),
      capability("Reset", secondStory.id),
      capability("Audit", firstStory.id),
      capability("Mail", secondStory.id),
      capability("Queue", firstStory.id),
    ]);
    await library.addContract({ title: "18.7 · Rejects a bad email", capability: ambiguousFirst });
    await library.addContract({ title: "18.7 · Rejects an expired token", capability: ambiguousSecond });
    const byId = (await library.addContract({ title: "18.8 · Sends the welcome", capability: byIdCapability })).id;
    const linked = (await library.addContract({ title: "18.9 · Retries a bounce", capability: linkedCapability })).id;
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const { id } = await workRecords(library).addIncrement({
      arc,
      title: "mixed with an ambiguous number",
      objective: "mixed with an ambiguous number",
      body: `Pin contract 18.7, ${byId}, and ${explicit}.`,
      links: [linked],
    });

    const made = await makeWorkspace(as("A"), id, "building the mixed ambiguous one");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    const expected = [byIdCapability, explicit, linkedCapability].sort();
    assert.deepEqual(((await library.get(id))?.fields as { capabilities?: string[] }).capabilities, expected);
    const mine = (await readClaims(log, project)).filter((one) => one.session === "A").map((one) => one.increment ?? one.capability).sort();
    assert.deepEqual(mine, [...expected, id].sort());
    assert.ok(!mine.includes(ambiguousFirst));
    assert.ok(!mine.includes(ambiguousSecond));
  });
});

test("5.85 · attaching a Codex workspace whose increment body names only an ambiguous N.M number reports that number and both matching contract ids in the successful attached answer", async () => {
  await withWorld(async ({ dir, library, site, as }) => {
    const firstStory = await library.addStory({ title: "Visitor can sign up" });
    const secondStory = await library.addStory({ title: "Visitor can reset a password" });
    const first = (await library.addCapability({ title: "Form", story: firstStory.id })).id;
    const second = (await library.addCapability({ title: "Reset", story: secondStory.id })).id;
    const firstContract = (await library.addContract({ title: "18.7 · Rejects a bad email", capability: first })).id;
    const secondContract = (await library.addContract({ title: "18.7 · Rejects an expired token", capability: second })).id;
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const { id } = await workRecords(library).addIncrement({ arc, title: "attached ambiguity", objective: "attached ambiguity", body: "Pin contract 18.7." });

    const prepared = await makeWorkspace(as("B"), id, "building the attached ambiguous one");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    const attached = await workspace.attachWorkspace(as("B"), id, "building the attached ambiguous one", { folder, ref: prepared.ref, name: prepared.name });

    assert.ok(attached.ok, JSON.stringify(attached));
    assert.deepEqual(attached.ambiguous, [{ number: "18.7", contracts: [firstContract, secondContract].sort() }]);
  });
});

test("5.89 · a workspace for work made read-only by its arc's rules claims the increment alone: a listed capability another live session holds refuses nothing and none on the list is claimed", async () => {
  await withWorld(async ({ log, library, project, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = (await library.addCapability({ title: "Form", story: story.id })).id;
    const mail = (await library.addCapability({ title: "Mail", story: story.id })).id;
    const arcs = await Promise.all(["Plain", "Reading", "Library"].map(async (title) => (await workRecords(library).createArc({ title, intent: "Many parts", endState: "All built" })).id));
    const [plain, reading, libraryOnly] = arcs as [string, string, string];
    const listing = async (arc: string, title: string, rules?: string) => {
      const { id } = await workRecords(library).addIncrement({ arc, title, objective: title, body: `${title}, read` });
      await workRecords(library).editIncrement(id, { capabilities: [form, mail] });
      if (rules !== undefined) {
        const listed = (await library.history({ id })).at(-1)!.seq;
        await workRecords(library).editIncrement(id, { capabilities: [] }, { read: { capabilities: [form, mail] } });
        await workRecords(library).editArc(arc, { rules });
        await library.revert(id, listed, (await library.history({ id })).at(-1)!.seq);
      }
      return id;
    };
    const ordinary = await listing(plain, "ordinary");
    const byReading = await listing(reading, "by reading", "- Code carries no comments\n- Read-only: study the form, claim nothing.");
    const byLibrary = await listing(libraryOnly, "by library", "library-only: this arc reads the library.");
    const claimed = async (session: string) => (await readClaims(log, project)).filter((one) => one.session === session).map((one) => one.increment ?? one.capability).sort();

    assert.equal((await claim({ ...as("B"), branch: "codex/mail" }, mail, "the mail")).ok, true);
    const refused = await makeWorkspace(as("A"), ordinary, "building the ordinary one");
    assert.ok(!refused.ok && refused.refused === "held" && "listed" in refused && refused.listed === mail, `the held capability does refuse ordinary work: ${JSON.stringify(refused)}`);

    for (const increment of [byReading, byLibrary]) {
      const made = await makeWorkspace(as("A"), increment, "studying it");
      assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
      assert.deepEqual(await claimed("A"), [increment], "the increment alone");
      assert.deepEqual(await claimed("B"), [mail], "the other session still holds its capability");
      assert.deepEqual(((await library.get(increment))?.fields as { capabilities?: string[] }).capabilities, [form, mail], "its list is left as it is");
      await release(as("A"), increment);
    }
  });
});

test("5.89 · a workspace for an increment whose leavesOut names its read-only arc claims its listed capabilities with the increment", async () => {
  await withWorld(async ({ log, library, project, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = (await library.addCapability({ title: "Form", story: story.id })).id;
    const mail = (await library.addCapability({ title: "Mail", story: story.id })).id;
    const arc = (await workRecords(library).createArc({ title: "Reading", intent: "Many parts", endState: "All studied", rules: "- Read-only: study the form." })).id;
    const { id: carved } = await workRecords(library).addIncrement({ arc, title: "carved out", objective: "Build", body: "Build the form", leavesOut: [arc] });
    await workRecords(library).editIncrement(carved, { capabilities: [form, mail] });
    const claimed = async (session: string) => (await readClaims(log, project)).filter((one) => one.session === session).map((one) => one.increment ?? one.capability).sort();

    const made = await makeWorkspace(as("A"), carved, "building it");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.deepEqual(await claimed("A"), [carved, form, mail].sort(), "the increment and its listed capabilities");
  });
});

test("5.89 · an attached Codex workspace for read-only work claims the increment alone, though a listed capability is held by another live session", async () => {
  await withWorld(async ({ dir, log, library, project, site, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const mail = (await library.addCapability({ title: "Mail", story: story.id })).id;
    const arc = (await workRecords(library).createArc({ title: "Reading", intent: "Many parts", endState: "All studied" })).id;
    const { id: increment } = await workRecords(library).addIncrement({ arc, title: "study the mail", objective: "study", body: "Read the mail" });
    await workRecords(library).editIncrement(increment, { capabilities: [mail] });
    const listed = (await library.history({ id: increment })).at(-1)!.seq;
    await workRecords(library).editIncrement(increment, { capabilities: [] }, { read: { capabilities: [mail] } });
    await workRecords(library).editArc(arc, { rules: "- Read-only: study the mail." });
    await library.revert(increment, listed, (await library.history({ id: increment })).at(-1)!.seq);
    assert.equal((await claim({ ...as("A"), branch: "claude/mail" }, mail, "the mail")).ok, true);

    const prepared = await makeWorkspace(as("B"), increment, "studying the mail");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    const folder = path.join(dir, "app-worktree");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);
    const attached = await workspace.attachWorkspace(as("B"), increment, "studying the mail", { folder, ref: prepared.ref, name: prepared.name });
    assert.ok(attached.ok, JSON.stringify(attached));
    const claims = await readClaims(log, project);
    assert.deepEqual(claims.filter((one) => one.session === "B").map((one) => one.increment ?? one.capability), [increment]);
    assert.deepEqual(claims.filter((one) => one.session === "A").map((one) => one.capability), [mail]);
  });
});

test("5.89 · a workspace for read-only work fills no empty capabilities list from the capability ids, contract ids, contract numbers or contract links its text names, where the same text on ordinary work fills it", async () => {
  await withWorld(async ({ log, library, project, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = (await library.addCapability({ title: "Form", story: story.id })).id;
    const mail = (await library.addCapability({ title: "Mail", story: story.id })).id;
    const sends = (await library.addContract({ title: "7.1 · Sends the welcome", capability: mail })).id;
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const reading = (await workRecords(library).createArc({ title: "Reading", intent: "Many parts", endState: "All studied", rules: "- Read-only: this arc studies." })).id;
    const text = `Studies ${form}, the contract ${sends} and its number 7.1.`;
    type Fields = { arc?: string; rules?: string; body: string; links?: string[] };
    const increment = async (title: string, fields: Fields) => (await workRecords(library).addIncrement({ arc, title, objective: title, ...fields })).id;
    const listOf = async (id: string) => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities ?? [];
    const claimed = async () => (await readClaims(log, project)).filter((one) => one.session === "A").map((one) => one.increment ?? one.capability).sort();

    const ordinary = await increment("ordinary", { body: text, links: [sends] });
    const made = await makeWorkspace(as("A"), ordinary, "building it");
    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.deepEqual(await listOf(ordinary), [form, mail].sort(), "the same text fills ordinary work");
    await release(as("A"), ordinary);

    const readOnly: Array<[string, Fields]> = [
      ["by own rules", { rules: "Read-only: study them.", body: text, links: [sends] }],
      ["by needs clause", { body: `needs: read-only. ${text}`, links: [sends] }],
      ["by arc rules", { arc: reading, body: text, links: [sends] }],
    ];
    for (const [title, fields] of readOnly) {
      const id = await increment(title, fields);
      const studied = await makeWorkspace(as("A"), id, "studying them");
      assert.ok(studied.ok && studied.status === "ready", JSON.stringify(studied));
      assert.deepEqual(await listOf(id), [], title);
      assert.deepEqual(await claimed(), [id], title);
      await release(as("A"), id);
    }
  });
});

test("library 7.102 · a workspace's fill of an increment's empty capabilities list keeps a list another session filled in while the workspace was being made", async () => {
  await withWorld(async ({ library, as }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = (await library.addCapability({ title: "Form", story: story.id })).id;
    const mail = (await library.addCapability({ title: "Mail", story: story.id })).id;
    const arc = (await workRecords(library).createArc({ title: "Wide", intent: "Many parts", endState: "All built" })).id;
    const { id: increment } = await workRecords(library).addIncrement({ arc, title: "named", objective: "named", body: `Build it. Touches ${form}.` });
    const get = library.get.bind(library);
    let filledMeanwhile = false;
    library.get = async (id) => {
      if (id === form && !filledMeanwhile) {
        filledMeanwhile = true;
        await workRecords(library).editIncrement(increment, { capabilities: [mail] }, { actor: "session:B" });
      }
      return get(id);
    };

    const made = await makeWorkspace(as("A"), increment, "building the named one");

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.ok(filledMeanwhile, "the other session filled the list after this one had read it empty");
    assert.deepEqual(((await get(increment))?.fields as { capabilities?: string[] }).capabilities, [mail]);
  });
});
