/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { SettingsBridge } from "../../settings/bridge.js";
import { escape, readState, saveState, settle, SETTING_GROUPS } from "./render.js";
import type { SettingGroup } from "../../settings/settings.js";
import { settingsStyles } from "./styles.js";

export { SETTINGS_CHANNELS, type SettingsBridge } from "../../settings/bridge.js";
export { mountDecisionRights, renderDecisionRights } from "./decision-rights.js";

type MountOptions = { returnFocus: HTMLElement; embedded?: boolean; group?: SettingGroup };
type Mounted = { generation: number; stopped: boolean };

function createPanel(host: HTMLElement, options: MountOptions) {
  const launch = options.embedded ? null : document.createElement("button");
  if (launch) {
    launch.type = "button";
    launch.textContent = "Settings";
    launch.setAttribute("aria-haspopup", "dialog");
    launch.setAttribute("aria-controls", "settings-panel");
    host.append(launch);
  }
  const dialog = options.embedded ? null : document.createElement("dialog");
  const panel = dialog ?? document.createElement("section");
  const key = options.group === undefined ? "" : `-${escape(options.group)}`;
  const heading = options.group === undefined ? { title: "Settings", description: "Yours on this computer · all projects" } : SETTING_GROUPS[options.group];
  panel.id = `settings-panel${key}`;
  panel.className = `settings-panel${options.embedded ? " settings-panel-embedded" : ""}`;
  panel.setAttribute("aria-labelledby", `settings-title${key}`);
  panel.hidden = !!options.embedded;
  panel.innerHTML = `<header><div><h2 id="settings-title${key}" data-settings-title tabindex="-1">${escape(heading.title)}</h2><p>${escape(heading.description)}</p></div>${options.embedded ? "" : '<button type="button" data-close aria-label="Close settings">Close</button>'}</header>
    <p data-loading role="status">Reading settings…</p><p data-read-error role="alert" hidden></p><button type="button" data-retry hidden>Retry</button><div data-settings></div>`;
  (options.embedded ? host : document.body).append(panel);
  return { launch, dialog, panel };
}

function trapTab(panel: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== "Tab") return;
  const focusable = [...panel.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled)")]
    .filter((node) => node.getClientRects().length > 0);
  const first = focusable[0], last = focusable.at(-1);
  if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.querySelector("[data-settings-title]"))) {
    event.preventDefault(); last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault(); first?.focus();
  }
}

function bindForm(form: HTMLFormElement, bridge: SettingsBridge, mounted: Mounted): void {
    const value = form.elements.namedItem("value") as HTMLInputElement | HTMLSelectElement;
    const save = form.querySelector<HTMLButtonElement>("[type=submit]")!;
    const error = form.querySelector<HTMLElement>(".settings-error")!;
    const status = form.querySelector<HTMLElement>(".settings-saved")!;
    const controls = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input,select,button")];
    let pending = false;
    const edited = () => {
      if (pending) return;
      save.disabled = false;
      error.textContent = "";
      status.textContent = "";
      value.removeAttribute("aria-invalid");
      for (const fields of form.querySelectorAll<HTMLElement>(".settings-cloud")) fields.hidden = value.value !== fields.dataset.location;
    };
    form.addEventListener("input", edited);
    form.addEventListener("change", edited);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (pending || save.disabled) return;
      pending = true;
      const mine = mounted.generation;
      controls.forEach((control) => { control.disabled = true; });
      error.textContent = "";
      status.textContent = "Saving…";
      const name = form.dataset.setting!;
      const words = [value.value];
      if (name === "library" && value.value === "postgres") words.push((form.elements.namedItem("address") as HTMLInputElement).value);
      void (async () => {
        const state = saveState(name, await settle(bridge.saveSetting(name, words)));
        pending = false;
        controls.filter((control) => control !== save).forEach((control) => { control.disabled = false; });
        if (mounted.stopped || mine !== mounted.generation) return;
        if (state.set) {
          const source = form.querySelector<HTMLElement>(".settings-source")!;
          source.dataset.source = "set";
          source.textContent = "set by you";
        } else value.setAttribute("aria-invalid", "true");
        error.textContent = state.error;
        status.textContent = state.status;
        save.disabled = !state.saveAvailable;
        if (document.activeElement === document.body || form.contains(document.activeElement)) value.focus();
      })();
    });
}

export function mountSettings(host: HTMLElement, bridge: SettingsBridge, options: MountOptions) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(settingsStyles);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const { launch, dialog, panel } = createPanel(host, options);
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
  const rows = get("[data-settings]");
  const mounted: Mounted = { generation: 0, stopped: false };
  function close(): void {
    mounted.generation++;
    if (dialog) dialog.close();
    else panel.hidden = true;
  }
  dialog?.addEventListener("close", () => options.returnFocus.focus());
  dialog?.addEventListener("cancel", () => { mounted.generation++; });
  dialog?.addEventListener("keydown", (event) => trapTab(panel, event));
  panel.querySelector("[data-close]")?.addEventListener("click", close);
  async function read(): Promise<void> {
    const mine = ++mounted.generation;
    rows.replaceChildren();
    get("[data-loading]").hidden = false;
    get("[data-read-error]").hidden = true;
    get("[data-retry]").hidden = true;
    const state = readState(await settle(bridge.readSettings()), options.group);
    if (mounted.stopped || mine !== mounted.generation) return;
    get("[data-loading]").hidden = true;
    rows.innerHTML = state.rows;
    for (const form of rows.querySelectorAll<HTMLFormElement>("form")) bindForm(form, bridge, mounted);
    get("[data-read-error]").textContent = state.error ?? "";
    get("[data-read-error]").hidden = state.error === undefined;
    get("[data-retry]").hidden = !state.retry;
  }
  function open(): void {
    if (mounted.stopped || (dialog ? dialog.open : !panel.hidden)) return;
    if (dialog) dialog.showModal();
    else panel.hidden = false;
    get("[data-settings-title]").focus();
    void read();
  }
  launch?.addEventListener("click", open);
  get("[data-retry]").addEventListener("click", () => { void read(); });
  return { open, close, stop(): void {
    mounted.stopped = true; mounted.generation++;
    panel.remove(); launch?.remove();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((candidate) => candidate !== sheet);
  } };
}
