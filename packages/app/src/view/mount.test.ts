import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { type HTMLButtonElement, type HTMLElement as DomElement } from "happy-dom";
import { mountAppMenu } from "./index.js";
import { barOf, releaseOnEnd, stageMenu } from "./testing/menu-stage.js";

type Stage = ReturnType<typeof stageMenu>;

function shownSections(stage: Stage) {
  return [...stage.host.querySelectorAll(".app-menu-content > section")].filter((node) => !node.hasAttribute("hidden")).map((node) => node.id);
}

function openedSection(stage: Stage) {
  return async (name: string) => {
    const tab = stage.host.querySelector<HTMLButtonElement>(`[data-app-section="${name}"]`)!;
    tab.click();
    await setImmediate();
    assert.equal(tab.getAttribute("aria-pressed"), "true");
    assert.deepEqual(shownSections(stage), [`app-${name}`]);
  };
}

function mountSectionsMenu(stage: Stage, seen: { updates: string[]; help: string[]; sharing: string[] }) {
  return mountAppMenu(stage.host as unknown as HTMLElement, {
    background: stage.background as unknown as HTMLElement,
    async chooseProject() { throw new Error("not switching projects in this test"); },
    onChosen() {}, onError(error) { throw error; }, onSurfacesChanged() {},
    mountJourney(target) {
      target.textContent = "The journey story mounts here";
      return { open() { seen.sharing.push("open"); }, close() { seen.sharing.push("close"); }, stop() { seen.sharing.push("stop"); } };
    },
    mountHelp(target) {
      target.textContent = "The Help story mounts here";
      return { open() { seen.help.push("open"); }, close() { seen.help.push("close"); }, stop() { seen.help.push("stop"); } };
    },
    async checkForUpdates(action) {
      seen.updates.push(action);
      return { phase: action === "status" ? "idle" : "up-to-date", runningBuild: "0.3.test" };
    },
  });
}

test("12.4 clicking the mounted menu sections switches their content and preserves settings, updates and Help actions", async (t) => {
  const stage = stageMenu({
    standingDelegations: async () => "The owner chooses the design.",
    saveSurface: async () => { throw new Error("not changing surfaces in this test"); },
  });
  const { host, window } = stage;
  const seen = { updates: [] as string[], help: [] as string[], sharing: [] as string[] };
  const { updates, help, sharing } = seen;
  const menu = mountSectionsMenu(stage, seen);
  releaseOnEnd(t, stage, menu);
  menu.update({ projects: ["first", "second"], current: "second" });
  assert.equal(host.querySelector("select")?.value, "second");
  const section = openedSection(stage);
  await section("sessions");
  assert.equal(host.querySelectorAll('#app-sessions form[data-setting]').length, 3);
  assert.match(host.querySelector("[data-delegations]")!.textContent, /The owner chooses the design/);
  await section("sharing");
  assert.equal(host.querySelector("[data-app-journey]")?.textContent, "The journey story mounts here");
  assert.deepEqual(sharing, ["open"]);
  await section("library");
  assert.deepEqual(sharing, ["open", "close"]);
  assert.equal(host.querySelectorAll('#app-library form[data-setting="library"]').length, 1);
  assert.equal(host.querySelector("#settings-panel-sessions")?.hasAttribute("hidden"), true);
  await section("help");
  assert.deepEqual(help, ["open"]);
  assert.equal(host.querySelector("[data-app-help]")?.textContent, "The Help story mounts here");
  await section("updates");
  assert.deepEqual(help, ["open", "close"]);
  host.querySelector<HTMLButtonElement>("[data-app-updates]")!.click();
  await setImmediate();
  assert.deepEqual(updates, ["status", "check"]);
  assert.match(host.querySelector("#app-update-status")!.textContent, /Up to date/);
  assert.match(host.querySelector("[data-app-running-build]")!.textContent, /0\.3\.test/);
  await section("projects");
  assert.equal(host.querySelector("select")?.value, "second");
  menu.stop();
  assert.equal(host.children.length, 0);
  assert.equal(window.document.adoptedStyleSheets.length, 0);
  assert.equal(help.at(-1), "stop");
  assert.equal(sharing.at(-1), "stop");
});

function mountSwitchingMenu(stage: Stage, seen: { chosen: string[]; errors: unknown[]; refused: boolean; shown: number; adds: number }) {
  return mountAppMenu(stage.host as unknown as HTMLElement, {
    background: stage.background as unknown as HTMLElement,
    async chooseProject(name) { if (seen.refused) throw new Error("the library is not reachable"); seen.chosen.push(name); },
    onChosen() { seen.shown++; }, onError(error) { seen.errors.push(error); }, onSurfacesChanged() {},
    mountHelp() { return { open() {}, close() {}, stop() {} }; },
    mountAddProject() { return { stop() {}, add() { seen.adds++; } }; },
    async checkForUpdates() { return { phase: "idle", runningBuild: "0.3.test" }; },
  });
}

test("2.15 the app bar's factory icon switches straight to the factory, its Projects tab switches products and offers Add a project…, and the product on show is named with a copy button", async (t) => {
  const copied: string[] = [];
  const stage = stageMenu({}, { navigator: { clipboard: { writeText: async (text: string) => { copied.push(text); } } } });
  const { host } = stage;
  const seen = { chosen: [] as string[], errors: [] as unknown[], refused: false, shown: 0, adds: 0 };
  const { chosen, errors } = seen;
  const menu = mountSwitchingMenu(stage, seen);
  releaseOnEnd(t, stage, menu);
  let opened = 0;
  Object.assign(host.querySelector("#app-menu")!, { showPopover() { opened++; }, hidePopover() {} });
  const { bar, select, choose, pickAdd, factoryTab, projectsTab } = barOf(stage);
  const projects = ["my-factory", "my-site", "other-site"];
  menu.update({ projects, current: "my-site", factory: { place: "product", factory: "my-factory" } });
  assert.ok(select(), "the dropdown is in the always-visible bar, outside the gear's overlay");
  assert.equal(host.querySelectorAll("select#project").length, 1, "one switcher, not two");
  assert.equal(select().value, "my-site");
  assert.deepEqual([...select().options].map((option) => option.textContent), ["my-site", "other-site", "Add a project…"], "products only: the factory is its own tab");
  assert.doesNotMatch(bar().textContent, /your factory/i);
  assert.equal(projectsTab().getAttribute("aria-current"), "true", "on a product, Projects is the selected tab");
  assert.equal(factoryTab().hasAttribute("aria-current"), false);
  assert.equal(bar().querySelector("[data-app-project-name]")!.textContent, "my-site");
  bar().querySelector<HTMLButtonElement>("[data-app-copy-project]")!.click();
  await setImmediate();
  assert.deepEqual(copied, ["my-site"]);
  assert.equal(bar().querySelector("[data-app-copy-project]")!.textContent, "Copied");
  factoryTab().click();
  await setImmediate();
  assert.deepEqual(chosen, ["my-factory"], "the factory icon switches straight to the factory, with no dropdown");
  assert.equal(seen.shown, 1);
  menu.update({ projects, current: "my-factory", factory: { place: "factory", product: "my-site" } });
  assert.equal(factoryTab().getAttribute("aria-current"), "true");
  assert.equal(projectsTab().hasAttribute("aria-current"), false);
  assert.equal(select().selectedIndex, -1);
  assert.ok(bar().querySelector("[data-app-project-name]") === null, "no name on the factory");
  factoryTab().click();
  await setImmediate();
  assert.deepEqual(chosen, ["my-factory"], "the factory icon on the factory switches nothing");
  await choose("other-site");
  assert.deepEqual(chosen, ["my-factory", "other-site"]);
  menu.update({ projects, current: "other-site", factory: { place: "none" } });
  assert.equal(factoryTab().getAttribute("aria-disabled"), "true");
  assert.equal(factoryTab().title, "No factory yet");
  assert.deepEqual([...select().options].map((option) => option.textContent), ["my-factory", "my-site", "other-site", "Add a project…"]);
  factoryTab().click();
  await setImmediate();
  assert.deepEqual(chosen, ["my-factory", "other-site"], "a greyed factory icon switches nothing");
  host.querySelector<HTMLButtonElement>('[data-app-section="help"]')!.click();
  await setImmediate();
  assert.equal(host.querySelector("#app-projects")!.hasAttribute("hidden"), true, "the overlay was left on Help");
  await pickAdd();
  assert.equal(seen.adds, 1);
  assert.equal(opened, 1, "the gear's overlay opens");
  assert.equal(select().value, "other-site");
  assert.equal(host.querySelector("#app-projects")!.hasAttribute("hidden"), false, "on Projects");
  assert.deepEqual(chosen, ["my-factory", "other-site"], "Add a project… switches nothing by itself");
  await refusalThenAdds(stage, seen, menu);
});

async function refusalThenAdds(stage: Stage, seen: { chosen: string[]; errors: unknown[]; refused: boolean; adds: number }, menu: ReturnType<typeof mountAppMenu>) {
  const { bar, select, choose, pickAdd } = barOf(stage);
  seen.refused = true;
  await choose("my-site");
  assert.equal(seen.errors.length, 1);
  assert.match(bar().querySelector("[data-app-project-error]")!.textContent, /Couldn’t switch project: the library is not reachable/);
  assert.equal(select().disabled, false);
  assert.equal(select().value, "other-site");
  await pickAdd();
  assert.equal(seen.adds, 2);
  assert.equal(bar().querySelector("[data-app-project-error]")!.hasAttribute("hidden"), true, "Add a project… clears the refusal's reason");
  seen.refused = false;
  await choose("my-site");
  assert.deepEqual(seen.chosen, ["my-factory", "other-site", "my-site"]);
  assert.equal(bar().querySelector("[data-app-project-error]")!.hasAttribute("hidden"), true);
  menu.update({ projects: [], current: undefined });
  assert.deepEqual([...select().options].map((option) => option.textContent), ["Add a project…"]);
  select().selectedIndex = 0;
  select().dispatchEvent(new stage.window.Event("change"));
  await setImmediate();
  assert.equal(seen.adds, 3);
}

function mountUpdateDotMenu(stage: Stage) {
  return mountAppMenu(stage.host as unknown as HTMLElement, {
    background: stage.background as unknown as HTMLElement,
    async chooseProject() { throw new Error("not switching projects in this test"); },
    onChosen() {}, onError(error) { throw error; }, onSurfacesChanged() {},
    mountHelp() { return { open() {}, close() {}, stop() {} }; },
    installChoice: {
      async read() { return { available: true, choice: { mode: "hours", from: "01:00", to: "06:00" } }; },
      async set() { throw new Error("not changing the install choice in this test"); },
    },
    async checkForUpdates(action) {
      return action === "status"
        ? { phase: "pending", runningBuild: "0.3.2700", nextBuild: "0.3.2741" }
        : { phase: "restarting", runningBuild: "0.3.2700", nextBuild: "0.3.2741" };
    },
  });
}

test("12.11 the gear's update dot names the build waiting, on its hover and as the menu's first row, which opens Updates and is hidden while Updates is on show", async (t) => {
  const stage = stageMenu({});
  const { host } = stage;
  const menu = mountUpdateDotMenu(stage);
  releaseOnEnd(t, stage, menu);
  await setImmediate();
  const gear = host.querySelector<HTMLButtonElement>(".app-gear")!;
  const row = host.querySelector<HTMLButtonElement>("[data-app-update-ready]")!;
  assert.equal(gear.title, "Update ready: storytree 0.3.2741");
  assert.equal(row.hidden, false);
  assert.equal(row.textContent, "Update ready: storytree 0.3.2741");
  const installNext = host.querySelector<DomElement>("[data-app-install-next]")!;
  assert.equal(installNext.hidden, true, "a build waiting has its install time on the status line, not under the install choice too");
  assert.ok(host.querySelector(".app-menu-window")!.firstElementChild === row, "the line is the menu's first row");
  row.click();
  await setImmediate();
  assert.deepEqual(shownSections(stage), ["app-updates"]);
  assert.equal(row.hidden, true, "with Updates on show its own status line names the build, so the row that opens it steps aside");
  host.querySelector<HTMLButtonElement>('[data-app-section="projects"]')!.click();
  assert.equal(row.hidden, false, "away from Updates the row is back");
  row.click();
  host.querySelector<HTMLButtonElement>("[data-app-updates]")!.click();
  await setImmediate();
  assert.equal(gear.title, "App menu", "nothing waits once the update is installing");
  assert.equal(row.hidden, true);
  assert.equal(installNext.hidden, false, "with nothing waiting the line under the install choice says the next quiet hours");
});

test("12.6 the app menu opens on Help when asked from outside the gear, as the empty map's First-run guide button asks", async (t) => {
  const stage = stageMenu({});
  const { host } = stage;
  const help: string[] = [];
  const menu = mountAppMenu(host as unknown as HTMLElement, {
    background: stage.background as unknown as HTMLElement,
    async chooseProject() { throw new Error("not switching projects in this test"); },
    onChosen() {}, onError(error) { throw error; }, onSurfacesChanged() {},
    mountHelp() { return { open() { help.push("open"); }, close() { help.push("close"); }, stop() {} }; },
    async checkForUpdates() { return { phase: "idle", runningBuild: "0.3.test" }; },
  });
  releaseOnEnd(t, stage, menu);
  const popover = host.querySelector("#app-menu")!;
  let open = false, shown = 0;
  Object.assign(popover, { showPopover: () => { open = true; shown++; }, matches: (selector: string) => selector === ":popover-open" && open });
  menu.openHelp();
  assert.equal(shown, 1, "the menu opens");
  assert.deepEqual(shownSections(stage), ["app-help"]);
  assert.equal(host.querySelector('[data-app-section="help"]')!.getAttribute("aria-pressed"), "true");
  assert.deepEqual(help, ["open"], "on Help, which draws its guide");
  menu.openHelp();
  assert.equal(shown, 1, "an open menu is not opened again");
});

test("12.3 the gear's overlay makes the app behind it inert while it is open, returns focus to the gear when it closes, and opens again on the section it was left on", async (t) => {
  const stage = stageMenu({});
  const { host, background } = stage;
  const seen = { updates: [] as string[], help: [] as string[], sharing: [] as string[] };
  const menu = mountSectionsMenu(stage, seen);
  releaseOnEnd(t, stage, menu);
  const gear = host.querySelector<HTMLButtonElement>(".app-gear")!;
  const toggled = (newState: string) => host.querySelector("#app-menu")!.dispatchEvent(Object.assign(new stage.window.Event("beforetoggle"), { newState }));
  await openedSection(stage)("help");
  assert.deepEqual(seen.help, ["open"]);
  toggled("closed");
  assert.deepEqual(seen.help, ["open", "close"], "closing the overlay closes its section");
  assert.ok(stage.window.document.activeElement === gear, "focus returns to the gear");
  toggled("open");
  assert.deepEqual(seen.help, ["open", "close", "open"], "opening it again reopens the section it was left on");
  assert.deepEqual(shownSections(stage), ["app-help"]);
  assert.equal(gear.getAttribute("aria-expanded"), "true");
  assert.equal(Boolean(background.inert), true, "the app behind it is inert");
  toggled("closed");
  assert.equal(gear.getAttribute("aria-expanded"), "false");
  assert.equal(Boolean(background.inert), false, "and not once it closes");
});

type Held = { settle(): void; fail(message: string): void };

function holdReads(stage: Stage, names: string[]) {
  const bridge = (stage.window as unknown as { storytree: Record<string, (...args: unknown[]) => Promise<unknown>> }).storytree;
  const asked = new Map<string, Held[]>();
  for (const name of names) {
    const original = bridge[name]!;
    const calls: Held[] = [];
    asked.set(name, calls);
    bridge[name] = (...args: unknown[]) => new Promise((resolve, reject) => {
      calls.push({ settle: () => { original(...args).then(resolve, reject); }, fail: (message) => { reject(new Error(message)); } });
    });
  }
  return asked;
}

test("12.13 a gear section whose pane reads over IPC when shown is aria-busy from its first read until every read it asked is answered, a failed read included", async (t) => {
  const stage = stageMenu({});
  const { host } = stage;
  t.mock.method(console, "error", () => {});
  const asked = holdReads(stage, ["readSettings", "standingDelegations", "readSurfaces"]);
  const menu = mountSectionsMenu(stage, { updates: [], help: [], sharing: [] });
  releaseOnEnd(t, stage, menu);
  menu.update({ projects: ["first"], current: "first" });
  const busy = (id: string) => host.querySelector(`#app-${id}`)!.getAttribute("aria-busy");
  const open = async (id: string) => {
    host.querySelector<HTMLButtonElement>(`[data-app-section="${id}"]`)!.click();
    await setImmediate();
  };
  const calls = (name: string) => asked.get(name)!;

  assert.equal(busy("projects"), null, "a pane that reads nothing is never busy");
  await open("sessions");
  assert.deepEqual([calls("readSettings").length, calls("standingDelegations").length], [1, 1], "Sessions asks for its settings and its standing delegations");
  assert.equal(busy("sessions"), "true", "busy from its first read");
  assert.equal(busy("library"), null, "only the section asking is busy");
  calls("readSettings")[0]!.settle();
  await setImmediate();
  assert.equal(busy("sessions"), "true", "one read is still to be answered");
  calls("standingDelegations")[0]!.fail("the delegations are unreadable");
  await setImmediate();
  assert.equal(busy("sessions"), null, "a failed read answers it");

  await open("library");
  assert.equal(calls("readSettings").length, 2, "Library asks for the settings");
  assert.equal(busy("library"), "true");
  assert.equal(busy("sessions"), null);
  calls("readSettings")[1]!.fail("settings.json is unreadable");
  await setImmediate();
  assert.equal(busy("library"), null, "a failed read answers it");

  await open("sessions");
  assert.deepEqual([calls("readSettings").length, calls("standingDelegations").length], [3, 2], "shown again, Sessions reads again");
  assert.equal(busy("sessions"), "true", "busy again, the earlier failure left nothing owing");
  calls("standingDelegations")[1]!.settle();
  await setImmediate();
  assert.equal(busy("sessions"), "true", "the settings read is still to be answered");
  calls("readSettings")[2]!.settle();
  await setImmediate();
  assert.equal(busy("sessions"), null, "every read answered");

  await open("surfaces");
  assert.equal(calls("readSurfaces").length, 1);
  assert.equal(busy("surfaces"), "true");
  calls("readSurfaces")[0]!.settle();
  await setImmediate();
  assert.equal(busy("surfaces"), null);
  await open("surfaces");
  assert.equal(busy("surfaces"), "true", "shown again, Surfaces reads again");
  await open("help");
  calls("readSurfaces")[1]!.settle();
  await setImmediate();
  assert.equal(busy("surfaces"), null, "a read answered after the section was left still clears it");
  await open("surfaces");
  calls("readSurfaces")[2]!.fail("surfaces are unreadable");
  await setImmediate();
  assert.equal(busy("surfaces"), null, "a failed read answers it");
});
