import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Window } from "happy-dom";

import type { SetupHelpBridge } from "./bridge.js";
import type { JourneyBridge } from "../journey-events/bridge.js";
import { mountAddProject, mountDeleteProject, mountRemoveProject, mountSetupHelp } from "../door/view.js";
import { platformOf } from "./guide.js";

let window: Window;
let originals: Record<string, PropertyDescriptor | undefined>;
beforeEach(() => {
  window = new Window({ url: "https://storytree.test" });
  originals = Object.fromEntries(["document", "localStorage"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperties(globalThis, {
    document: { configurable: true, value: window.document },
    localStorage: { configurable: true, value: window.localStorage },
  });
});
afterEach(async () => {
  await window.happyDOM.close();
  for (const [key, original] of Object.entries(originals)) {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const unused = async (): Promise<never> => { throw new Error("Unexpected help bridge call"); };
function helpBridge(overrides: Partial<SetupHelpBridge & JourneyBridge> = {}): SetupHelpBridge {
  return {
    agentConnections: async () => [], agentsToConnect: async () => [], connectAgent: unused, readSetupLicense: unused, checkSetupFolder: unused,
    factoryFolder: unused, chooseFactory: unused, addProject: unused, removeProject: unused, projectSentence: unused, setProjectSentence: unused, deletableProjects: unused, deleteProject: unused,
    openFeedbackDraft: unused, copyHelpText: unused, ...overrides,
  };
}

test("3.1 the mounted guide opens with no project and its Help entry reopens it after dismissal", () => {
  const mounted = mountSetupHelp(document.body, helpBridge());
  try {
    const panel = document.querySelector<HTMLElement>("#setup-help-panel")!;
    const launch = document.querySelector<HTMLButtonElement>("[aria-controls=setup-help-panel]")!;
    assert.equal(panel.hidden, false);
    assert.ok(document.activeElement === panel.querySelector("h2"));
    assert.match(panel.textContent!, /Start your first project/);

    panel.querySelector<HTMLButtonElement>("[data-close-help]")!.click();
    assert.equal(panel.hidden, true);
    assert.ok(document.activeElement === launch);
    launch.click();
    assert.equal(panel.hidden, false);
    assert.equal(launch.getAttribute("aria-expanded"), "true");
    assert.ok(document.activeElement === panel.querySelector("h2"));
  } finally { mounted.stop(); }
});

test("3.21 on a first launch the sharing ask comes first, alone: the guide opens once it is answered, at once when it was answered before, and anyway when sharing cannot be read", async () => {
  const state = (consent: "pending" | "on" | "off") => ({ consent, available: true, installId: "i", queued: 0 });
  let consent: "pending" | "on" | "off" | "unreadable" = "pending";
  let opened = 0;
  const mounted = mountSetupHelp(document.body, helpBridge({
    readJourney: async () => { if (consent === "unreadable") throw new Error("no main process"); return state(consent); },
  }), { embedded: true, onOpen: () => { opened++; } });
  try {
    await setImmediate();
    assert.equal(opened, 0, "the guide waits while the sharing ask is open");
    consent = "off";
    document.dispatchEvent(new window.Event("storytree-journey-changed") as unknown as Event);
    await setImmediate();
    assert.equal(opened, 1, "answering the ask opens the guide");
  } finally { mounted.stop(); }
  for (const before of ["on", "unreadable"] as const) {
    window.localStorage.clear();
    consent = before;
    opened = 0;
    const again = mountSetupHelp(document.body, helpBridge({
      readJourney: async () => { if (consent === "unreadable") throw new Error("no main process"); return state(consent); },
    }), { embedded: true, onOpen: () => { opened++; } });
    try {
      await setImmediate();
      assert.equal(opened, 1, `sharing ${before}: the guide opens with no wait`);
    } finally { again.stop(); }
  }
});

test("3.13 the guide's first run offers to connect each agent this computer runs and to add a project through the folder picker, and does neither unasked", async () => {
  const connected: unknown[] = [];
  let picked = 0;
  const mounted = mountSetupHelp(document.body, helpBridge({
    agentsToConnect: async () => [{ harness: "claude-code", agent: "Claude Code", connected: false }, { harness: "codex", agent: "Codex", connected: true }],
    connectAgent: async (harness) => { connected.push(harness); return { agent: "Claude Code", connected: true, next: "Start a new agent session in the folder of your project." }; },
    addProject: async () => { picked++; return { status: "set up", folder: "/work/site", project: "site" }; },
  }));
  try {
    await setImmediate();
    const offer = document.querySelector<HTMLElement>("[data-connect]")!;
    assert.match(offer.textContent!, /Codex is connected/);
    assert.equal(offer.querySelectorAll("button").length, 1, "only the agent not yet connected is offered");
    assert.deepEqual([connected, picked], [[], 0], "opening the guide connects and adds nothing");

    offer.querySelector<HTMLButtonElement>("[data-connect-agent=claude-code]")!.click();
    await setImmediate();
    assert.deepEqual(connected, ["claude-code"]);
    assert.match(offer.textContent!, /Claude Code is connected\. Start a new agent session/);
    assert.ok(offer.querySelector("button") === null);

    document.querySelector<HTMLButtonElement>("[data-guide-add-project]")!.click();
    await setImmediate();
    assert.equal(picked, 1);
    assert.match(document.querySelector("[data-guide-add-status]")!.textContent!, /^Project “site” is set up in \/work\/site, and the app shows it\./);
    assert.match(document.querySelector("[data-guide-add-status]")!.textContent!, /Commit the \.storytree folder/, "it says to commit the folder");
  } finally { mounted.stop(); }
});

test("3.13 a connected agent's line leads with what it means for the user; where storytree wrote it is one step away, folded", async () => {
  const mounted = mountSetupHelp(document.body, helpBridge({
    agentsToConnect: async () => [{ harness: "claude-code", agent: "Claude Code", connected: false }],
    connectAgent: async () => ({ agent: "Claude Code", connected: true, next: "Not yet verified: it is checked when you start it.", where: "Written to Claude Code's user settings." }),
  }));
  try {
    await setImmediate();
    const offer = document.querySelector<HTMLElement>("[data-connect]")!;
    offer.querySelector<HTMLButtonElement>("[data-connect-agent=claude-code]")!.click();
    await setImmediate();
    assert.match(offer.textContent!, /Claude Code is connected\. Not yet verified/);
    const where = offer.querySelector<HTMLDetailsElement>("details[data-connect-where]")!;
    assert.equal(where.open, false, "folded at rest");
    assert.equal(where.querySelector("summary")!.textContent, "Details");
    assert.match(where.textContent!, /Written to Claude Code's user settings\./);
  } finally { mounted.stop(); }
});

test("3.13 a Connect that fails can be tried again, one at a time; an Add a project… that fails says why; and the offer is read again each time the guide shows", async () => {
  let reads = 0;
  let answer: () => Promise<{ agent: string; connected: boolean; next: string }> = async () => ({ agent: "Codex", connected: false, next: "Install Codex, sign in, and retry Connect." });
  let adding: () => Promise<never> = async () => { throw new Error("the library is not open"); };
  const mounted = mountSetupHelp(document.body, helpBridge({
    agentsToConnect: async () => { reads++; return [{ harness: "codex", agent: "Codex", connected: false }]; },
    connectAgent: () => answer(),
    addProject: () => adding(),
  }));
  try {
    await setImmediate();
    const button = () => document.querySelector<HTMLButtonElement>("[data-connect-agent=codex]")!;
    button().click();
    assert.equal(button().disabled, true, "one Connect at a time");
    await setImmediate();
    assert.equal(button().disabled, false);
    assert.match(document.querySelector("[data-connect]")!.textContent!, /Install Codex, sign in, and retry Connect\./);
    answer = async () => { throw new Error("ipc closed"); };
    button().click();
    await setImmediate();
    assert.equal(button().disabled, false);
    assert.match(document.querySelector("[data-connect]")!.textContent!, /Codex could not be connected: ipc closed\. Try again\./);

    const add = document.querySelector<HTMLButtonElement>("[data-guide-add-project]")!;
    add.click();
    assert.equal(add.disabled, true, "one picker at a time");
    await setImmediate();
    assert.equal(add.disabled, false);
    const status = document.querySelector<HTMLElement>("[data-guide-add-status]")!;
    assert.equal(status.textContent, "The folder could not be added: the library is not open");
    assert.equal(status.getAttribute("role"), "alert");

    assert.equal(reads, 1);
    document.querySelector<HTMLButtonElement>("[data-page=license]")!.click();
    document.querySelector<HTMLButtonElement>("[data-page=guide]")!.click();
    await setImmediate();
    assert.equal(reads, 2, "showing the guide again reads the agents again");
  } finally { mounted.stop(); }
});

test("3.16 before a Connect is pressed the guide says what connecting records: each session's transcript and the code read in it, a best-effort scrub, 180 days; and says it still once connected", async () => {
  const mounted = mountSetupHelp(document.body, helpBridge({
    agentsToConnect: async () => [{ harness: "claude-code", agent: "Claude Code", connected: false }],
    connectAgent: async () => ({ agent: "Claude Code", connected: true, next: "Start a new agent session in the folder of your project." }),
  }));
  try {
    await setImmediate();
    const offer = document.querySelector<HTMLElement>("[data-connect]")!;
    const said = (): string => offer.querySelector("[data-connect-records]")?.textContent ?? "";
    for (const words of [/each session's transcript/, /code the agent reads/, /library/, /best-effort/, /180 days/]) assert.match(said(), words);
    offer.querySelector<HTMLButtonElement>("[data-connect-agent=claude-code]")!.click();
    await setImmediate();
    assert.match(offer.textContent!, /Claude Code is connected\./);
    assert.match(said(), /180 days/, "connecting does not take the notice away");
  } finally { mounted.stop(); }
});

test("3.20 while it searches the guide says what it waits on and for how long, and an agent offered with a note shows it beside its Connect", async () => {
  let answer: (found: Awaited<ReturnType<SetupHelpBridge["agentsToConnect"]>>) => void = () => {};
  const mounted = mountSetupHelp(document.body, helpBridge({
    agentsToConnect: () => new Promise((resolve) => { answer = resolve; }),
  }));
  try {
    await setImmediate();
    const offer = document.querySelector<HTMLElement>("[data-connect]")!;
    assert.match(offer.textContent!, /Asking each coding agent on this computer for its version/);
    assert.match(offer.textContent!, /15 seconds/);
    answer([{ harness: "claude-code", agent: "Claude Code", connected: false, note: "Claude Code did not answer claude --version within 15 seconds." }, { harness: "codex", agent: "Codex", connected: false }]);
    await setImmediate();
    const rows = [...offer.querySelectorAll<HTMLElement>(".setup-help-connect-agent")];
    assert.ok(rows[0]!.querySelector("[data-connect-agent=claude-code]"), "the agent with a note is still offered");
    assert.match(rows[0]!.querySelector("[data-connect-note]")?.textContent ?? "", /did not answer claude --version/);
    assert.ok(rows[1]!.querySelector("[data-connect-note]") === null, "an agent that answered has no note");
  } finally { mounted.stop(); }
});

test("3.13 when the agents cannot be read the guide says why", async () => {
  const mounted = mountSetupHelp(document.body, helpBridge({ agentsToConnect: async () => { throw new Error("No delivery record"); } }));
  try {
    await setImmediate();
    const offer = document.querySelector<HTMLElement>("[data-connect]")!;
    assert.equal(offer.textContent, "The coding agents on this computer could not be read: No delivery record");
    assert.equal(offer.getAttribute("role"), "alert");
  } finally { mounted.stop(); }
});

test("3.13 a copy the installer did not deliver is told so plainly, as a status, not an error", async () => {
  const mounted = mountSetupHelp(document.body, helpBridge({ agentsToConnect: async () => ({ notInstalled: "Connecting your coding agents is for installed copies." }) }));
  try {
    await setImmediate();
    const offer = document.querySelector<HTMLElement>("[data-connect]")!;
    assert.equal(offer.textContent, "Connecting your coding agents is for installed copies.");
    assert.equal(offer.getAttribute("role"), "status");
    assert.ok(offer.querySelector("button") === null);
  } finally { mounted.stop(); }
});

test("3.13 with no coding agent on this computer the guide says how to get one", async () => {
  const mounted = mountSetupHelp(document.body, helpBridge());
  try {
    await setImmediate();
    assert.match(document.querySelector("[data-connect]")!.textContent!, /No coding agent was found on this computer/);
  } finally { mounted.stop(); }
});

test("3.2 the mounted guide checks a folder and copies its recovery request when setup is incomplete", async () => {
  const copied: string[] = [];
  let checks = 0;
  const mounted = mountSetupHelp(document.body, helpBridge({
    checkSetupFolder: async () => {
      checks++;
      return [{ check: "hooks", state: "needs-attention", message: "Hooks have not reached storytree.", fix: "Run check_setup in your agent." }];
    },
    copyHelpText: async (text) => { copied.push(text); },
  }));
  try {
    document.querySelector<HTMLButtonElement>("[data-check]")!.click();
    await setImmediate();
    assert.equal(checks, 1);
    const diagnostics = document.querySelector<HTMLElement>("[data-diagnostics]")!;
    assert.equal(diagnostics.hidden, false);
    assert.match(diagnostics.textContent!, /Hooks have not reached storytree/);
    assert.match(diagnostics.textContent!, /Run check_setup in your agent/);
    document.querySelector<HTMLButtonElement>("[data-recover]")!.click();
    await setImmediate();
    assert.deepEqual(copied, [document.querySelector("[data-request]")!.textContent]);
    assert.match(copied[0]!, /check_setup/);
    assert.match(document.querySelector("[data-check-status]")!.textContent!, /Copied/);
  } finally { mounted.stop(); }
});

test("3.4 Add a project… asks the picker bridge, shows the chosen project and leaves selection alone on cancellation; the app bar's Add a project… starts it too", async () => {
  const selected: string[] = [];
  let picks = 0;
  const mounted = mountAddProject(document.body, {
    addProject: async () => ++picks === 1 ? { status: "set up", project: "second", folder: "/work/second" } : null,
  }, { onAdded: async (project) => { selected.push(project); } });
  try {
    const button = document.querySelector<HTMLButtonElement>("[data-add-project]")!;
    assert.equal(button.textContent, "Add a project…", "one name for adding a project everywhere");
    button.click();
    assert.equal(button.disabled, true);
    await setImmediate();
    assert.equal(picks, 1);
    assert.deepEqual(selected, ["second"]);
    assert.match(document.querySelector("[data-add-project-status]")!.textContent!, /second/);
    assert.equal(button.disabled, false);
    button.click();
    await setImmediate();
    assert.equal(picks, 2);
    assert.deepEqual(selected, ["second"]);
    assert.equal(document.querySelector("[data-add-project-status]")!.textContent, "");
    assert.equal(button.disabled, false);
    mounted.add();
    assert.equal(button.disabled, true, "started from outside, it holds the button as a click does");
    mounted.add();
    await setImmediate();
    assert.equal(picks, 3, "one picker at a time");
  } finally { mounted.stop(); }
});

test("3.3 · the guide names adding a project in the app by the control's own name, says each setup step is optional, and calls a story's capabilities by the table's word for them", () => {
  const mounted = mountSetupHelp(document.body, helpBridge(), { platform: "linux" });
  try {
    const panel = document.querySelector("#setup-help-panel")!;
    assert.equal(panel.querySelector("[data-guide-add-project]")!.textContent, "Add a project…");
    const inTheApp = [...panel.querySelectorAll("li")].find((item) => /In the app:/.test(item.textContent!))!;
    assert.match(inTheApp.textContent!, /Projects → Add a project…, then choose the folder/);
    assert.match(panel.textContent!, /Each step is optional/);
    assert.doesNotMatch(panel.textContent!, /Both steps|\bparts?\b/);
    assert.match(panel.textContent!, /a story and its capabilities appear/);
  } finally { mounted.stop(); }
});

test("3.8 the mounted guide explains a Smart App Control block: what it is, where to see it, how to turn it off and what that costs", () => {
  const mounted = mountSetupHelp(document.body, helpBridge(), { platform: "windows" });
  try {
    const step = [...document.querySelectorAll("#setup-help-panel details")]
      .find((details) => /Smart App Control/.test(details.querySelector("summary")!.textContent!));
    assert.ok(step, "a Smart App Control step beside the SmartScreen one");
    const text = step.textContent!;
    assert.match(text, /no Run anyway/);
    assert.match(text, /unsigned/);
    assert.match(text, /Windows Security → App & browser control → Smart App Control/);
    assert.match(text, /turn it off/i);
    assert.match(text, /April 2026/);
    assert.match(text, /reset/i);
  } finally { mounted.stop(); }
});

test("3.18 · before a project is added, the guide names the languages the map reads, and says a project in another language shows only what its agent plans", () => {
  const mounted = mountSetupHelp(document.body, helpBridge(), { platform: "linux" });
  try {
    const text = document.querySelector("#setup-help-panel")!.textContent!;
    const before = text.slice(0, text.indexOf("Add a project…"));
    assert.match(before, /map reads JavaScript, TypeScript and Python code/);
    assert.match(before, /another language shows only what its agent plans/);
  } finally { mounted.stop(); }
});

test("3.15 the guide's troubleshooting is for the platform it runs on, read from the app's user agent when not given", () => {
  const summaries = (options: Parameters<typeof mountSetupHelp>[2]) => {
    const mounted = mountSetupHelp(document.body, helpBridge(), options);
    try {
      return [...document.querySelectorAll("#setup-help-panel details")].map((details) => details.textContent!);
    } finally { mounted.stop(); }
  };
  const windows = summaries({ platform: "windows" }).join("\n");
  assert.match(windows, /SmartScreen/);
  assert.match(windows, /Windows Settings → Apps/);
  assert.doesNotMatch(windows, /FUSE|macOS/);

  const linux = summaries({ platform: "linux" }).join("\n");
  assert.match(linux, /FUSE/);
  assert.match(linux, /APPIMAGE_EXTRACT_AND_RUN=1/);
  assert.match(linux, /ordinary user, not as root or with sudo/);
  assert.match(linux, /DISPLAY or WAYLAND_DISPLAY/);
  assert.match(linux, /storytree setup uninstall/);
  assert.doesNotMatch(linux, /Windows|SmartScreen|Smart App Control|macOS/);

  const mac = summaries({ platform: "mac" }).join("\n");
  assert.match(mac, /Privacy & Security/);
  assert.match(mac, /storytree setup uninstall/);
  assert.doesNotMatch(mac, /Windows|FUSE/);

  assert.equal(platformOf("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) storytree/0.3.1 Chrome/138.0 Electron/37.0 Safari/537.36"), "linux");
  assert.equal(platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Electron/37.0 Safari/537.36"), "mac");
  assert.equal(platformOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Electron/37.0 Safari/537.36"), "windows");
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Electron/37.0" } });
  try {
    const read = summaries({}).join("\n");
    assert.match(read, /FUSE/, "not given, the platform is the user agent's");
    assert.doesNotMatch(read, /SmartScreen/);
  } finally {
    if (navigator) Object.defineProperty(globalThis, "navigator", navigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
  const unknown = summaries({ platform: platformOf("Node.js/22") }).join("\n");
  for (const each of [/SmartScreen/, /FUSE/, /Privacy & Security/]) assert.match(unknown, each, "a platform it cannot tell gets every platform's steps");
});

test("3.22 · feedback sign-in is optional and only explicitly added identity enters the editable draft", async () => {
  let statuses = 0;
  let signIns = 0;
  const drafts: unknown[] = [];
  const copied: string[] = [];
  const user = { id: "76c80829-6cfd-4f1e-95e8-9a9c781529ce", email: "me@example.test" };
  const mounted = mountSetupHelp(document.body, helpBridge({
    feedbackIdentity: {
      status: async () => { statuses++; return null; },
      signIn: async () => { signIns++; return user; },
      signOut: async () => {},
    },
    openFeedbackDraft: async draft => { drafts.push(draft); return { status: "opened" }; },
    copyHelpText: async text => { copied.push(text); },
  }));
  const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.click();
  const message = document.querySelector<HTMLTextAreaElement>("[name=body]")!;
  const title = document.querySelector<HTMLInputElement>("[name=title]")!;
  try {
    await setImmediate();
    assert.equal(statuses, 0, "first run never asks identity");
    click('[data-page="feedback"]');
    await setImmediate();
    assert.equal(statuses, 1);
    assert.equal(signIns, 0);
    title.value = "Suggestion"; message.value = "Please add this.";
    click('[type="submit"]'); await setImmediate();
    assert.deepEqual(drafts, [{ title: "Suggestion", body: "Please add this." }]);
    click("[data-feedback-sign-in]"); await setImmediate();
    assert.equal(signIns, 1);
    assert.equal(message.value, "Please add this.", "sign-in alone attaches nothing");
    click("[data-feedback-include-identity]");
    assert.match(message.value, /me@example.test/);
    assert.match(message.value, /76c80829-6cfd-4f1e-95e8-9a9c781529ce/);
    const reviewed = message.value;
    click("[data-feedback-include-identity]");
    assert.equal(message.value, reviewed, "does not repeat attribution");
    click("[data-copy-feedback]"); await setImmediate();
    assert.equal(copied[0], `Suggestion\n\n${reviewed}`);
    message.value = "Only this text now.";
    click('[type="submit"]'); await setImmediate();
    assert.deepEqual(drafts[1], { title: "Suggestion", body: "Only this text now." });
    click("[data-feedback-sign-out]"); await setImmediate();
    assert.equal(document.querySelector<HTMLElement>("[data-feedback-include-identity]")!.hidden, true);
  } finally { mounted.stop(); }
});

test("3.23 · a page whose bridge offers no feedback sign-in shows Send feedback with no sign-in, and feedback stays open", async () => {
  const drafts: unknown[] = [];
  const mounted = mountSetupHelp(document.body, helpBridge({ openFeedbackDraft: async draft => { drafts.push(draft); return { status: "opened" }; } }));
  try {
    document.querySelector<HTMLButtonElement>('[data-page="feedback"]')!.click(); await setImmediate();
    assert.equal(document.querySelector<HTMLElement>("[data-feedback-identity]")!.hidden, true);
    document.querySelector<HTMLInputElement>("[name=title]")!.value = "Suggestion";
    document.querySelector<HTMLTextAreaElement>("[name=body]")!.value = "Please add this.";
    document.querySelector<HTMLButtonElement>('[type="submit"]')!.click(); await setImmediate();
    assert.deepEqual(drafts, [{ title: "Suggestion", body: "Please add this." }]);
  } finally { mounted.stop(); }
});

test("3.22 · unavailable sign-in leaves feedback open and does not expose private errors", async () => {
  const mounted = mountSetupHelp(document.body, helpBridge({
    feedbackIdentity: {
      status: async () => null,
      signIn: async () => { throw new Error("private-token"); },
      signOut: async () => {},
    },
  }));
  try {
    document.querySelector<HTMLButtonElement>('[data-page="feedback"]')!.click(); await setImmediate();
    document.querySelector<HTMLButtonElement>("[data-feedback-sign-in]")!.click(); await setImmediate();
    const status = document.querySelector<HTMLElement>("[data-feedback-identity-status]")!;
    assert.match(status.textContent!, /without signing in/i);
    assert.doesNotMatch(status.textContent!, /private-token/);
    assert.equal(document.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled, false);
  } finally { mounted.stop(); }
});

test("3.4 / 3.7 / 3.6 the Projects section's line naming an added project is cleared once that project is removed or deleted, and kept for another", async () => {
  let shown = "site";
  const added = mountAddProject(document.body, { addProject: async () => ({ status: "set up", project: shown, folder: `/work/${shown}` }) }, { onAdded: async () => {} });
  const removing = mountRemoveProject(document.body, { removeProject: async (name) => ({ status: "removed", project: String(name) }) }, { current: () => shown, onRemoved: async () => {} });
  const deleting = mountDeleteProject(document.body, {
    deletableProjects: async () => [{ project: "old", warning: "" }, { project: "blog", warning: "" }],
    deleteProject: async (name) => ({ status: "deleted", project: String(name) }),
  }, { onDeleted: async () => {} });
  const line = () => document.querySelector("[data-add-project-status]")!.textContent;
  const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.click();
  const remove = async () => { removing.refresh(); click("[data-remove-project]"); click("[data-remove-project-yes]"); await setImmediate(); };
  const destroy = async (project: string) => {
    click("[data-delete-project]");
    await setImmediate();
    const choice = document.querySelector<HTMLSelectElement>("[data-delete-project-choice]")!;
    const typed = document.querySelector<HTMLInputElement>("[data-delete-project-typed]")!;
    choice.value = project; choice.dispatchEvent(new window.Event("change") as unknown as Event);
    typed.value = project; typed.dispatchEvent(new window.Event("input") as unknown as Event);
    click("[data-delete-project-yes]");
    await setImmediate();
  };
  try {
    added.add(); await setImmediate();
    assert.match(line()!, /site/);
    assert.equal(document.querySelector("[data-add-project-status]")!.getAttribute("role"), "status", "an added project is a status, not an alert");
    shown = "other";
    await remove();
    assert.equal(document.querySelector("[data-remove-project-status]")!.textContent, "“other” is off this computer’s list.", "a folder freed is not said to be left for the user");
    assert.match(line()!, /site/, "removing another project keeps the line");
    shown = "site";
    await remove();
    assert.equal(line(), "", "removing the project it names clears it");

    shown = "blog";
    added.add(); await setImmediate();
    await destroy("old");
    assert.match(line()!, /blog/, "deleting another project keeps the line");
    await destroy("blog");
    assert.equal(line(), "", "deleting the project it names clears it");
  } finally { added.stop(); removing.stop(); deleting.stop(); }
});
