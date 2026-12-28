import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { connect, type Library } from "@storytree/library";
import { withCloudAccount } from "@storytree/library/testing/cloud-account";
import { testRoleUrl } from "@storytree/library/testing/pg";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { removeTemp, waitUntil } from "@storytree/test-waits";
import { Window } from "happy-dom";
import { setupHelpActions } from "../door/help-actions.js";
import type { ProjectSentence } from "./bridge.js";
import { mountProjectSentence, saveProjectSentence } from "./project-sentence.js";

test("3.9 Settings → Projects reads the selected project's sentence (what it is, who it is for) and saves each half through the library; a half left empty is unsaid, and a project not in the library is refused", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const shop = `shop-t-${randomBytes(4).toString("hex")}`;
  const home = mkdtempSync(path.join(tmpdir(), "storytree-app-sentence-"));
  const library = await connect({ url });
  t.after(async () => {
    await library.close();
    await dropTestDatabases([`storytree_${shop}`]);
    await removeTemp(home);
  });
  await (await library.openProject(shop)).close();
  const actions = setupHelpActions({
    licenseFile: "", storytreeHome: home, chooseFolder: async () => undefined,
    openExternal: async () => {}, copyText: async () => {}, library: () => library,
  });

  assert.deepEqual(await actions.projectSentence(shop), {}, "nothing said yet");
  assert.deepEqual(await saveProjectSentence(actions, shop, { what: "  a shop builder ", audience: "" }), { saved: { what: "a shop builder" } });
  assert.deepEqual(await actions.projectSentence(shop), { what: "a shop builder" }, "the half typed is kept, trimmed; the empty one stays unsaid");
  assert.deepEqual(await saveProjectSentence(actions, shop, { what: "a shop builder", audience: "small shops" }), { saved: { what: "a shop builder", audience: "small shops" } });
  const anchored = await library.openProject(shop, { create: false });
  try {
    assert.deepEqual(await anchored.anchor(), { what: "a shop builder", audience: "small shops" }, "saved as the project's anchor in the library");
  } finally {
    await anchored.close();
  }
  assert.deepEqual(await saveProjectSentence(actions, shop, { what: "", audience: "small shops" }), { saved: { audience: "small shops" } }, "emptying a half unsays it");

  const missing = `nothing-${shop}`;
  await assert.rejects(actions.projectSentence(missing));
  const refused = await saveProjectSentence(actions, missing, { what: "a blog", audience: "" });
  assert.ok("failed" in refused && refused.failed.startsWith("The sentence could not be saved: "), "a refusal is said, not reported as saved");
  assert.equal((await library.listProjects()).includes(missing), false, "saving makes no project");
});

async function saveInTheForm(role: string, project: string, shown: ProjectSentence, typed: string): Promise<{ status: string; role: string | null }> {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-app-sentence-cloud-"));
  const inCloud = await connect({ url: testRoleUrl(role) });
  const window = new Window({ url: "https://storytree.test" });
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: window.document });
  try {
    const actions = setupHelpActions({
      licenseFile: "", storytreeHome: home, chooseFolder: async () => undefined,
      openExternal: async () => {}, copyText: async () => {}, library: () => inCloud,
    });
    let reading: Promise<ProjectSentence> | undefined;
    const host = document.createElement("div");
    document.body.append(host);
    mountProjectSentence(host, { projectSentence: (name) => (reading = actions.projectSentence(name)), setProjectSentence: actions.setProjectSentence }, { current: () => project });
    assert.deepEqual(await reading, shown, "the form reads what the project says as this account");
    await setImmediate();
    const what = host.querySelector<HTMLInputElement>("[data-project-sentence-what]")!;
    const save = host.querySelector<HTMLButtonElement>("[data-project-sentence-save]")!;
    const status = host.querySelector<HTMLElement>("[data-project-sentence-status]")!;
    what.value = typed;
    what.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    assert.equal(save.disabled, false, "Save can be pressed");
    save.click();
    await waitUntil(() => status.textContent !== "", 10_000, "the form to say how the save went");
    return { status: status.textContent ?? "", role: status.getAttribute("role") };
  } finally {
    await window.happyDOM.close();
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
    await inCloud.close();
    await removeTemp(home);
  }
}

function assertRefusedSayingWhere(said: { status: string; role: string | null }): void {
  assert.notEqual(said.status, "Saved.");
  assert.ok(said.status.startsWith("The sentence could not be saved: "), said.status);
  assert.match(said.status, /\baccount\b/i, said.status);
  assert.match(said.status, /\b(may not|cannot|can't) write\b/i, said.status);
  assert.match(said.status, /library['’]s host\b/i, said.status);
  assert.match(said.status, /owner['’]s (own )?computer\b/i, said.status);
  assert.equal(said.role, "alert");
}

async function unchanged(owner: Library, expected: ProjectSentence | undefined, save: () => Promise<void>): Promise<void> {
  const record = await owner.get("project-anchor");
  const history = await owner.history({ id: "project-anchor" });
  await save();
  assert.deepEqual(await owner.anchor(), expected, "the sentence is unchanged");
  assert.deepEqual(await owner.get("project-anchor"), record, "the anchor is unchanged");
  assert.deepEqual(await owner.history({ id: "project-anchor" }), history, "nothing was written");
}

test("19.6 · Save in the Settings → Projects sentence form, with an account that may not write the project's anchor, says on its status line that the account may not write it and that the library's host or the owner's own computer can, never \"Saved.\", the live sentence unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan, role }) => {
    const sentence = { what: "a shop builder", audience: "small shops" };
    await ownerPlan.setAnchor(sentence, { actor: "session:owner" });

    await unchanged(ownerPlan, sentence, async () => {
      assertRefusedSayingWhere(await saveInTheForm(role, cloudPlan.name, sentence, "a blog builder"));
    });
  });
});

test("19.6 · Save of a project's first sentence in the Settings → Projects form, with an account that may not write its anchor, says on its status line that the account may not write it and that the library's host or the owner's own computer can, with no sentence made", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan, role }) => {
    await unchanged(ownerPlan, undefined, async () => {
      assertRefusedSayingWhere(await saveInTheForm(role, cloudPlan.name, {}, "a blog builder"));
    });
  });
});
