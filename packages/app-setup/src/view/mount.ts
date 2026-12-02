import type { AgentOnOffer, FeedbackAccount, SetupHelpBridge } from "../help/bridge.js";
import type { JourneyBridge } from "../journey-events/bridge.js";
import { draftSaid, feedbackText } from "../journey-events/feedback.js";
import type { SetupLine } from "../setup/index.js";
import { addedSentence } from "./add-project.js";
import { guideOffered, rememberGuideDismissed } from "./first-run.js";
import { guideFor, platformOf, recoveryRequest, type GuidePlatform } from "./guide.js";
import { ACTIONS } from "@storytree/shown-words";

type Help = {
  readonly bridge: SetupHelpBridge;
  readonly panel: HTMLElement;
  readonly stopped: () => boolean;
  get<T extends HTMLElement = HTMLElement>(selector: string): T;
};

type MountOptions = { returnFocus?: HTMLElement; embedded?: boolean; onOpen?: () => void; platform?: GuidePlatform | undefined };

export function mountSetupHelp(host: HTMLElement, bridge: SetupHelpBridge & Partial<Pick<JourneyBridge, "readJourney">>, options: MountOptions = {}): { open(): void; close(): void; stop(): void } {
  const platform = "platform" in options ? options.platform : platformOf(globalThis.navigator?.userAgent ?? "");
  const entry = options.embedded ? null : document.createElement("div");
  if (entry) {
    entry.className = "setup-help";
    entry.innerHTML = `<button type="button" aria-controls="setup-help-panel" aria-expanded="false">Help</button>`;
    host.append(entry);
  }
  const launch = entry?.querySelector("button");
  const panel = helpPanel(options, platform);
  (options.embedded ? host : document.body).append(panel);
  let stopped = false;
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
  const help: Help = { bridge, panel, stopped: () => stopped, get };
  const checkStatus = get("[data-check-status]");
  const feedbackStatus = get("[data-feedback-status]");
  function page(name: string): void {
    for (const node of panel.querySelectorAll<HTMLElement>("[data-content]")) node.hidden = node.dataset.content !== name;
    for (const node of panel.querySelectorAll<HTMLElement>("[data-page]")) node.setAttribute("aria-pressed", String(node.dataset.page === name));
    panel.scrollTop = 0;
    if (name === "license") void showLicense(help);
    if (name === "guide") { void showAgents(help); void offerAgents(help); }
    if (name === "feedback") void identity("status");
  }
  const identity = wireIdentity(help, feedbackStatus);
  wireFeedbackForm(help, feedbackStatus);
  get("[data-request]").textContent = recoveryRequest;
  get("[data-recover]").addEventListener("click", () => { void copyPrepared(help, recoveryRequest, checkStatus); });
  wireSetupCheck(help, checkStatus);
  get("[data-guide-add-project]").addEventListener("click", () => { void addFromGuide(help); });
  get("[data-license-retry]").addEventListener("click", () => { void showLicense(help); });
  for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-page]")) button.addEventListener("click", () => page(button.dataset.page!));
  get("[data-feedback]").addEventListener("click", () => { page("feedback"); get<HTMLInputElement>("[name=title]").focus(); });
  function open(): void {
    if (stopped || !panel.hidden) return;
    panel.hidden = false; launch?.setAttribute("aria-expanded", "true");
    void showAgents(help); void offerAgents(help);
    get("#setup-help-title").focus();
  }
  function close(): void {
    if (panel.hidden) return;
    panel.hidden = true; launch?.setAttribute("aria-expanded", "false");
    rememberGuideDismissed(() => localStorage);
    if (!options.embedded) (options.returnFocus ?? launch)?.focus();
  }
  function key(event: KeyboardEvent): void {
    if (event.key === "Escape" && !panel.hidden) {
      event.preventDefault(); event.stopImmediatePropagation(); close();
    }
  }
  launch?.addEventListener("click", () => { if (panel.hidden) open(); else close(); });
  panel.querySelector("[data-close-help]")?.addEventListener("click", close);
  if (!options.embedded) document.addEventListener("keydown", key, true);
  if (guideOffered(() => localStorage)) offerGuide(bridge, options, open, () => stopped);
  return { open, close, stop() { stopped = true; document.removeEventListener("keydown", key, true); entry?.remove(); panel.remove(); } };
}

function offerGuide(bridge: Partial<Pick<JourneyBridge, "readJourney">>, options: MountOptions, open: () => void, stopped: () => boolean): void {
  const offer = () => { if (stopped()) return; if (options.embedded) (options.onOpen ?? open)(); else open(); };
  if (bridge.readJourney === undefined) {
    if (options.embedded) queueMicrotask(offer);
    else open();
  } else void sharingAnswered(bridge.readJourney, stopped).then(offer);
}

function helpPanel(options: MountOptions, platform: GuidePlatform | undefined): HTMLElement {
  const panel = document.createElement("section");
  panel.id = "setup-help-panel";
  panel.className = `setup-help setup-help-panel${options.embedded ? " setup-help-embedded" : ""}`;
  if (!options.embedded) panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-labelledby", "setup-help-title");
  panel.hidden = true;
  panel.innerHTML = helpPanelHtml(options.embedded, platform);
  return panel;
}

function helpPanelHtml(embedded: boolean | undefined, platform: GuidePlatform | undefined): string {
  return `
    <header><h2 id="setup-help-title" tabindex="-1">Help with storytree</h2>${embedded ? "" : '<button type="button" data-close-help aria-label="Close help">Close</button>'}</header>
    <nav class="setup-help-nav" aria-label="Help pages">
      <button type="button" data-page="guide" aria-pressed="true">First-run guide</button>
      <button type="button" data-page="license" aria-pressed="false">License</button>
      <button type="button" data-page="feedback" aria-pressed="false">Send feedback</button>
    </nav>
    <div data-content="guide"><div class="setup-help-agents" data-agents role="status" hidden></div>${guideFor(platform)}
      <div class="setup-help-actions"><button type="button" data-check>${ACTIONS.checkFolder}</button><button type="button" data-recover>${ACTIONS.copyRequest}</button></div>
      <p data-check-status role="status"></p>
      <div class="setup-help-diagnostics" data-diagnostics hidden></div>
      <details><summary>Request to paste into your agent</summary><p data-request></p></details>
      <p>Need help or have a suggestion? Use <button type="button" data-feedback>Send feedback</button> to prepare a GitHub issue.</p>
    </div>
    <div data-content="license" hidden><h3>Apache License 2.0</h3>
      <p>This copy travels with the app and is available offline.</p>
      <p data-license-status role="status"></p><button type="button" data-license-retry hidden>Retry reading license</button>
      <pre data-license></pre>
    </div>
    <div data-content="feedback" hidden><h3>Prepare a GitHub issue</h3>
      <p>Review your message here, then open a draft on storytree-ai/storytree. You need a GitHub account to submit a public issue. Include only what you want to share.</p>
      <p>Only the title and message you write are included. Project contents, paths, transcripts and logs are never attached automatically.</p>
      <div data-feedback-identity hidden>
        <p>Signing in to storytree is optional. Use Google, GitHub or Microsoft to add your account to this message. You may be asked once to confirm your email.</p>
        <p data-feedback-identity-status role="status"></p>
        <div class="setup-help-actions">
          <button type="button" data-feedback-sign-in>Sign in to storytree</button>
          <button type="button" data-feedback-include-identity hidden>Add account to message</button>
          <button type="button" data-feedback-sign-out hidden>Sign out of storytree</button>
        </div>
      </div>
      <form data-feedback-form>
        <label>Title<input name="title" required autocomplete="off"></label>
        <label>Message<textarea name="body" required></textarea></label>
        <div class="setup-help-actions"><button type="submit">Open GitHub draft</button><button type="button" data-copy-feedback>Copy prepared text</button></div>
      </form>
      <p data-feedback-status role="status"></p>
    </div>`;
}

function say(node: HTMLElement, text: string, failed = false): void {
  node.textContent = text;
  node.setAttribute("role", failed ? "alert" : "status");
}

async function showAgents({ bridge, get }: Help): Promise<void> {
  const box = get("[data-agents]");
  let connections: Awaited<ReturnType<SetupHelpBridge["agentConnections"]>> = [];
  try { connections = await bridge.agentConnections(); } catch (error) { console.error("app-setup guide: the connected agents could not be read", error); }
  box.replaceChildren(...connections.map((connection) => {
    const item = document.createElement("p");
    item.className = `setup-help-agent setup-help-agent-${connection.state}`;
    const name = document.createElement("strong");
    name.textContent = `${connection.agent}: `;
    item.append(name, connection.message);
    if (connection.step) { const step = document.createElement("span"); step.className = "setup-help-agent-step"; step.textContent = connection.step; item.append(" ", step); }
    return item;
  }));
  box.hidden = connections.length === 0;
}

async function offerAgents(help: Help): Promise<void> {
  const { bridge, get } = help;
  const box = get("[data-connect]");
  let found: Awaited<ReturnType<SetupHelpBridge["agentsToConnect"]>>;
  try { found = await bridge.agentsToConnect(); } catch (error) {
    console.error("app-setup guide: the coding agents on this computer could not be read", error);
    say(box, `The coding agents on this computer could not be read: ${messageOf(error)}`, true);
    return;
  }
  if (help.stopped()) return;
  if (!Array.isArray(found)) {
    say(box, found.notInstalled);
    return;
  }
  if (found.length === 0) {
    say(box, "No coding agent was found on this computer. Install Claude Code or Codex and sign in, then open this guide again.");
    return;
  }
  box.setAttribute("role", "status");
  const records = document.createElement("p");
  records.dataset.connectRecords = "";
  records.textContent = "Once an agent is connected, storytree's hooks send each session's transcript, and with it the code the agent reads, into your library, " +
    "so every computer that shares the library can read it. Obvious secrets such as API keys and tokens are scrubbed first, but the scrub is best-effort, not a guarantee. " +
    "Raw transcript records are kept 180 days.";
  box.replaceChildren(records, ...found.map((each) => connectRow(help, each)));
}

function connectRow(help: Help, each: AgentOnOffer): HTMLElement {
  const row = document.createElement("p");
  row.className = "setup-help-connect-agent";
  const name = document.createElement("strong");
  name.textContent = each.agent;
  if (each.connected) { row.append(name, " is connected."); return row; }
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.connectAgent = each.harness;
  button.textContent = `Connect ${each.agent}`;
  const said = document.createElement("span");
  button.addEventListener("click", () => {
    button.disabled = true;
    said.textContent = "Connecting…";
    void help.bridge.connectAgent(each.harness).then((result) => {
      said.textContent = result.next;
      if (result.connected) {
        row.replaceChildren(name, " is connected. ", said);
        if (result.where !== undefined) {
          const where = document.createElement("details");
          where.dataset.connectWhere = "";
          const summary = document.createElement("summary");
          summary.textContent = "Details";
          where.append(summary, result.where);
          row.append(" ", where);
        }
        void showAgents(help);
      }
      else button.disabled = false;
    }).catch((error: unknown) => {
      console.error(`app-setup guide: ${each.agent} could not be connected`, error);
      said.textContent = `${each.agent} could not be connected: ${messageOf(error)}. Try again.`;
      button.disabled = false;
    });
  });
  row.append(name, " ", button, " ", said);
  if (each.note !== undefined) { const note = document.createElement("span"); note.dataset.connectNote = ""; note.className = "setup-help-connect-note"; note.textContent = each.note; row.append(" ", note); }
  return row;
}

async function addFromGuide({ bridge, get }: Help): Promise<void> {
  const button = get<HTMLButtonElement>("[data-guide-add-project]");
  const status = get("[data-guide-add-status]");
  if (button.disabled) return;
  button.disabled = true;
  say(status, "Choose a folder…");
  try {
    const added = await bridge.addProject();
    say(status, added === null ? "" : addedSentence(added, ", and the app shows it"));
  } catch (error) {
    console.error("app-setup guide: the folder could not be added", error);
    say(status, `The folder could not be added: ${messageOf(error)}`, true);
  } finally { button.disabled = false; }
}

async function showLicense({ bridge, get }: Help): Promise<void> {
  const retry = get<HTMLButtonElement>("[data-license-retry]");
  const licenseStatus = get("[data-license-status]");
  retry.hidden = true;
  get("[data-license]").textContent = "";
  say(licenseStatus, "Reading the shipped license…");
  try {
    get("[data-license]").textContent = await bridge.readSetupLicense();
    say(licenseStatus, "");
  } catch (error) {
    console.error("app-setup help: the shipped license could not be read", error);
    say(licenseStatus, "The shipped license could not be read. Try again or report the problem using Send feedback.", true);
    retry.hidden = false;
  }
}

async function copyPrepared({ bridge }: Help, text: string, status: HTMLElement): Promise<void> {
  try { await bridge.copyHelpText(text); say(status, "Copied. Paste the text where you want to use it."); }
  catch (error) { console.error("app-setup help: the text could not be copied", error); say(status, "Could not copy. Select and copy the text shown here, or try again.", true); }
}

function wireIdentity(help: Help, feedbackStatus: HTMLElement): (action: "status" | "signIn" | "signOut") => Promise<void> {
  const { bridge, get } = help;
  let account: FeedbackAccount | null = null;
  let identityBusy = false;
  async function identity(action: "status" | "signIn" | "signOut"): Promise<void> {
    const identityBridge = bridge.feedbackIdentity;
    if (!identityBridge || identityBusy) return;
    identityBusy = true;
    get("[data-feedback-identity]").hidden = false;
    const status = get("[data-feedback-identity-status]");
    const signIn = get<HTMLButtonElement>("[data-feedback-sign-in]");
    const signOut = get<HTMLButtonElement>("[data-feedback-sign-out]");
    const include = get<HTMLButtonElement>("[data-feedback-include-identity]");
    signIn.disabled = signOut.disabled = include.disabled = true;
    say(status, action === "signIn" ? "Finish signing in in your browser. You can still prepare feedback here." : "Checking your storytree account…");
    try {
      if (action === "signOut") { await identityBridge.signOut(); account = null; }
      else account = await identityBridge[action]();
      if (help.stopped()) return;
      say(status, account ? `Signed in as ${account.email}. Your account is added only when you choose Add account to message.` : "You can send feedback without signing in to storytree.");
    } catch (error) {
      console.error(`app-setup feedback: the storytree account could not be updated (${action})`, error);
      if (help.stopped()) return;
      if (action !== "signOut") account = null;
      say(status, "Your account could not be updated. You can continue preparing feedback without signing in.", true);
    } finally {
      signIn.disabled = signOut.disabled = include.disabled = false;
      signIn.hidden = account !== null;
      signOut.hidden = include.hidden = account === null;
      identityBusy = false;
    }
  }
  get("[data-feedback-sign-in]").addEventListener("click", () => { void identity("signIn"); });
  get("[data-feedback-sign-out]").addEventListener("click", () => { void identity("signOut"); });
  get("[data-feedback-include-identity]").addEventListener("click", () => {
    if (!account || identityBusy) return;
    const message = get<HTMLTextAreaElement>("[name=body]");
    const attribution = `Storytree account: ${account.email}\nStorytree user: ${account.id}`;
    if (!message.value.includes(attribution)) message.value = `${message.value}${message.value ? "\n\n" : ""}${attribution}`;
    say(feedbackStatus, "Your account is now in the message. Review, edit or remove it before sharing.");
    message.focus();
  });
  return identity;
}

function wireFeedbackForm(help: Help, feedbackStatus: HTMLElement): void {
  const { bridge, get } = help;
  const form = get<HTMLFormElement>("[data-feedback-form]");
  const submit = get<HTMLButtonElement>("[type=submit]");
  const draft = () => ({ title: get<HTMLInputElement>("[name=title]").value, body: get<HTMLTextAreaElement>("[name=body]").value });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    say(feedbackStatus, "Opening your draft…");
    void (async () => {
      try {
        const result = await bridge.openFeedbackDraft(draft());
        const opened = result.status === "opened";
        say(feedbackStatus, draftSaid(result), !opened);
        submit.textContent = opened ? "Open GitHub draft" : "Retry opening draft";
      } catch (error) {
        console.error("app-setup feedback: the GitHub draft could not be opened", error);
        say(feedbackStatus, `The draft could not be opened: ${messageOf(error)}. Check the title and message, then retry or copy your prepared text.`, true);
        submit.textContent = "Retry opening draft";
      } finally { submit.disabled = false; }
    })();
  });
  form.addEventListener("input", () => {
    if (!submit.disabled) { say(feedbackStatus, ""); submit.textContent = "Open GitHub draft"; }
  });
  get("[data-copy-feedback]").addEventListener("click", () => { void copyPrepared(help, feedbackText(draft()), feedbackStatus); });
}

function diagnosticsList(lines: readonly SetupLine[]): HTMLUListElement {
  const list = document.createElement("ul");
  for (const line of lines) {
    const item = document.createElement("li");
    const message = document.createElement("span");
    message.textContent = line.message;
    const state = document.createElement("small");
    state.textContent = `${line.check} · ${line.state}`;
    item.append(message, state);
    if (line.fix) { const fix = document.createElement("p"); fix.textContent = line.fix; item.append(fix); }
    list.append(item);
  }
  return list;
}

function wireSetupCheck({ bridge, get }: Help, checkStatus: HTMLElement): void {
  get("[data-check]").addEventListener("click", () => {
    const button = get<HTMLButtonElement>("[data-check]");
    button.disabled = true;
    say(checkStatus, "Choose the project folder to check…");
    void (async () => {
      try {
        const lines = await bridge.checkSetupFolder();
        if (lines === null) { say(checkStatus, "Folder selection cancelled."); return; }
        const diagnostics = get("[data-diagnostics]");
        diagnostics.replaceChildren(diagnosticsList(lines)); diagnostics.hidden = false;
        say(checkStatus, "Setup diagnostics are below. For skipped hook or command checks, copy the request for your agent. Only the agent session can finish hook verification.");
      } catch (error) {
        console.error("app-setup guide: the setup check could not finish", error);
        say(checkStatus, `The setup check could not finish: ${messageOf(error)}. Retry, or copy the request for your agent.`, true);
      } finally { button.disabled = false; }
    })();
  });
}

function sharingAnswered(read: JourneyBridge["readJourney"], stopped: () => boolean): Promise<void> {
  return new Promise((answered) => {
    const check = async (): Promise<void> => {
      let pending: boolean;
      try { pending = (await read()).consent === "pending"; } catch { pending = false; }
      if (pending && !stopped()) return;
      document.removeEventListener("storytree-journey-changed", changed);
      answered();
    };
    const changed = () => { void check(); };
    document.addEventListener("storytree-journey-changed", changed);
    void check();
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
