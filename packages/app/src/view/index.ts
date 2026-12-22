import { mountDecisionRights, mountSettings } from "@storytree/project-and-caller/view";
import type { ProjectSelection } from "../projects/selection.js";
import type { SurfacesBridge } from "../surfaces/bridge.js";
import { COPY_ICON, factoryOf, renderAppMenu, renderProjectPicker } from "./render.js";
import { appMenuStyles } from "./styles.js";
import { mountSurfaces } from "./surfaces.js";
import { switchProject } from "./switch.js";
import { mountInstallChoice, mountReleaseChannel, mountSignIn, mountUpdates, type InstallChoiceBridge, type ReleaseChannelBridge, type SignInBridge } from "./updates.js";
import type { UpdatesBridge } from "../updates/bridge.js";

export { renderNoProjects } from "./render.js";

type SettingsBridge = Parameters<typeof mountSettings>[1];

interface MenuOptions {
  background: HTMLElement;
  chooseProject(name: string): Promise<void>;
  onChosen(): void | Promise<void>;
  onError(error: unknown): void;
  mountHelp(host: HTMLElement, returnFocus: HTMLElement, onOpen: () => void): { open(): void; close(): void; stop(): void };
  checkForUpdates: UpdatesBridge["checkForUpdates"];
  signIn?: SignInBridge;
  installChoice?: InstallChoiceBridge;
  releaseChannel?: ReleaseChannelBridge;
  mountAddProject?(host: HTMLElement, onAdded: (project: string) => Promise<void>): { stop(): void; add(): void };
  mountProjectSentence?(host: HTMLElement, current: () => string | undefined): { stop(): void; refresh(): void };
  mountFactory?(host: HTMLElement): { stop(): void };
  mountRemoveProject?(host: HTMLElement, current: () => string | undefined, onRemoved: (project: string) => Promise<void>): { stop(): void; refresh(): void };
  mountDeleteProject?(host: HTMLElement, onDeleted: (project: string) => Promise<void>): { stop(): void; refresh(): void };
  mountJourney?(host: HTMLElement): { open(): void; close(): void; stop(): void };
  onSurfacesChanged(): void;
}

type Desktop = Window & { storytree: SettingsBridge & SurfacesBridge & { standingDelegations(name: string): Promise<string | undefined> } };
type Tab = { open(): void; close(): void };

interface Menu {
  options: MenuOptions;
  host: HTMLElement;
  menu: HTMLElement;
  gear: HTMLButtonElement;
  switcher: HTMLElement;
  projectError: HTMLElement;
  updateReady: HTMLButtonElement;
  sheet: CSSStyleSheet;
  desktop: Desktop | null;
  wasInert: boolean;
  shown: string | undefined;
  section: string;
  stopped: boolean;
  waiting: string | undefined;
  switcherDrawn: string;
  tabs: Record<string, Tab>;
  owing: Record<string, number>;
}

interface Switcher {
  select: HTMLSelectElement;
  factoryTab: HTMLButtonElement;
  reset(): void;
}

function createMenu(host: HTMLElement, options: MenuOptions): Menu {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(appMenuStyles);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  host.classList.add("app-menu-mount");
  host.innerHTML = renderAppMenu();
  const menu = host.querySelector<HTMLElement>("#app-menu")!;
  return {
    options,
    host,
    menu,
    gear: host.querySelector<HTMLButtonElement>(".app-gear")!,
    switcher: host.querySelector<HTMLElement>("[data-app-switcher]")!,
    projectError: host.querySelector<HTMLElement>("[data-app-project-error]")!,
    updateReady: menu.querySelector<HTMLButtonElement>("[data-app-update-ready]")!,
    sheet,
    desktop: host.ownerDocument.defaultView as Desktop | null,
    wasInert: options.background.inert,
    shown: undefined,
    section: "projects",
    stopped: false,
    waiting: undefined,
    switcherDrawn: "",
    tabs: {},
    owing: {},
  };
}

const showReady = (m: Menu): void => { m.updateReady.hidden = m.waiting === undefined || m.section === "updates"; };

function selectSection(m: Menu, next: string): void {
  if (m.stopped) return;
  if (m.section !== next) m.tabs[m.section]?.close();
  m.section = next;
  for (const panel of m.menu.querySelectorAll<HTMLElement>(".app-menu-content > section")) panel.hidden = panel.id !== `app-${next}`;
  for (const button of m.menu.querySelectorAll<HTMLElement>("[data-app-section]")) button.setAttribute("aria-pressed", String(button.dataset.appSection === next));
  showReady(m);
  m.tabs[next]?.open();
}

function trackReads<Args extends unknown[], Answer>(m: Menu, section: string, read: (...args: Args) => Promise<Answer>): (...args: Args) => Promise<Answer> {
  return (...args) => {
    const pane = m.menu.querySelector<HTMLElement>(`#app-${section}`)!;
    const tracked = read(...args);
    m.owing[section] = (m.owing[section] ?? 0) + 1;
    pane.setAttribute("aria-busy", "true");
    const answered = () => {
      m.owing[section] = m.owing[section]! - 1;
      if (m.owing[section] === 0) pane.removeAttribute("aria-busy");
    };
    tracked.then(answered, answered);
    return tracked;
  };
}

const close = (m: Menu): void => { m.menu.hidePopover(); };

function mountSettingsParts(m: Menu) {
  const { menu, gear, options } = m;
  const bridge: SettingsBridge = {
    readSettings: () => m.desktop!.storytree.readSettings(),
    saveSetting: (name, values) => m.desktop!.storytree.saveSetting(name, values),
  };
  const readIn = (section: string): SettingsBridge => ({ ...bridge, readSettings: trackReads(m, section, bridge.readSettings) });
  const readDelegations = trackReads(m, "sessions", (name: string) => m.desktop!.storytree.standingDelegations(name));
  const sessionSettings = mountSettings(menu.querySelector<HTMLElement>('[data-app-settings="sessions"]')!, readIn("sessions"), { returnFocus: gear, embedded: true, group: "sessions" });
  const decisionRights = mountDecisionRights(menu.querySelector<HTMLElement>("[data-app-decision-rights]")!,
    async () => m.shown === undefined ? undefined : readDelegations(m.shown));
  const sessions = {
    open(): void { sessionSettings.open(); decisionRights.open(); },
    close(): void { sessionSettings.close(); decisionRights.close(); },
    stop(): void { sessionSettings.stop(); decisionRights.stop(); },
  };
  const library = mountSettings(menu.querySelector<HTMLElement>('[data-app-settings="library"]')!, readIn("library"), { returnFocus: gear, embedded: true, group: "library" });
  const journey = options.mountJourney?.(menu.querySelector<HTMLElement>("[data-app-journey]")!);
  if (journey === undefined) menu.querySelector<HTMLElement>('[data-app-section="sharing"]')!.hidden = true;
  const surfaces = mountSurfaces(menu.querySelector<HTMLElement>("[data-app-surfaces]")!, {
    readSurfaces: trackReads(m, "surfaces", () => m.desktop!.storytree.readSurfaces()),
    saveSurface: (words) => m.desktop!.storytree.saveSurface(words),
  }, options.onSurfacesChanged);
  return { sessions, library, journey, surfaces };
}

function mountProjectParts(m: Menu) {
  const { menu, gear, options } = m;
  const help = options.mountHelp(menu.querySelector<HTMLElement>("[data-app-help]")!, gear, () => {
    selectSection(m, "help");
    menu.showPopover();
  });
  const addProject = options.mountAddProject?.(menu.querySelector<HTMLElement>("[data-app-add-project]")!, async (project) => {
    await options.chooseProject(project);
    close(m);
    gear.focus();
    await options.onChosen();
  });
  const projectSentence = options.mountProjectSentence?.(menu.querySelector<HTMLElement>("[data-app-project-sentence]")!, () => m.shown);
  const removeProject = options.mountRemoveProject?.(menu.querySelector<HTMLElement>("[data-app-remove-project]")!, () => m.shown, async () => { await options.onChosen(); });
  const deleteProject = options.mountDeleteProject?.(menu.querySelector<HTMLElement>("[data-app-delete-project]")!, async () => { await options.onChosen(); });
  const factory = options.mountFactory?.(menu.querySelector<HTMLElement>("[data-app-factory]")!);
  return { help, addProject, projectSentence, removeProject, deleteProject, factory };
}

function mountUpdateParts(m: Menu) {
  const { menu, gear, options } = m;
  const installChoice = mountInstallChoice(menu, options.installChoice, undefined, () => updates.refresh());
  m.updateReady.addEventListener("click", () => selectSection(m, "updates"));
  const updates = mountUpdates(menu, options.checkForUpdates, (ready) => {
    m.waiting = ready;
    gear.toggleAttribute("data-update-pending", ready !== undefined);
    gear.title = ready ?? "App menu";
    m.updateReady.textContent = ready ?? "";
    showReady(m);
    installChoice.waiting(ready !== undefined);
  }, installChoice.choice, () => releaseChannel.channel());
  const releaseChannel = mountReleaseChannel(menu, options.releaseChannel, () => updates.refresh());
  const signIn = mountSignIn(menu, options.signIn);
  return { installChoice, updates, releaseChannel, signIn };
}

function onToggle(m: Menu, event: ToggleEvent): void {
  const open = event.newState === "open";
  m.gear.setAttribute("aria-expanded", String(open));
  m.options.background.inert = open || m.wasInert;
  if (open) selectSection(m, m.section);
  else {
    m.tabs[m.section]?.close();
    m.gear.focus();
  }
}

function onKey(m: Menu, event: KeyboardEvent): void {
  const { menu, gear } = m;
  if (!menu.matches(":popover-open")) return;
  if (event.key === "Escape") {
    event.stopImmediatePropagation();
    if (menu.querySelector("select:open")) return;
    event.preventDefault(); close(m);
  }
  if (event.key !== "Tab") return;
  const controls = [gear, ...menu.querySelectorAll<HTMLElement>("button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), summary, a[href]")]
    .filter((node) => node.getClientRects().length > 0);
  if (event.shiftKey && document.activeElement === controls[0]) {
    event.preventDefault(); controls.at(-1)?.focus();
  } else if (!event.shiftKey && document.activeElement === controls.at(-1)) {
    event.preventDefault(); gear.focus();
  }
}

function switchTo(m: Menu, s: Switcher, name: string): void {
  m.projectError.hidden = true;
  void switchProject(name, {
    choose: m.options.chooseProject,
    chosen: async () => {
      close(m);
      await m.options.onChosen();
    },
    failed: (message, error) => {
      s.reset();
      m.projectError.textContent = message;
      m.projectError.hidden = false;
      m.options.onError(error);
    },
    busy: (on) => { s.select.disabled = on; s.factoryTab.disabled = on; },
  });
}

function bindCopy(m: Menu): void {
  const copy = m.switcher.querySelector<HTMLButtonElement>("[data-app-copy-project]");
  const named = m.shown;
  copy?.addEventListener("click", () => {
    const say = (text: string) => {
      copy.textContent = text;
      setTimeout(() => { if (copy.isConnected) copy.innerHTML = COPY_ICON; }, 1500);
    };
    void Promise.resolve().then(() => navigator.clipboard.writeText(named!)).then(() => say("Copied"), () => say("Copy failed"));
  });
}

function bindSwitcher(m: Menu, addProject: { add(): void } | undefined, factoryName: string | undefined): void {
  const factoryTab = m.switcher.querySelector<HTMLButtonElement>("[data-app-factory-tab]")!;
  const select = m.switcher.querySelector<HTMLSelectElement>("select")!;
  const reset = () => { if (m.shown === undefined || m.shown === factoryName) select.selectedIndex = -1; else select.value = m.shown; };
  const s: Switcher = { select, factoryTab, reset };
  reset();
  factoryTab.addEventListener("click", () => {
    if (factoryName !== undefined && factoryName !== m.shown) switchTo(m, s, factoryName);
  });
  bindCopy(m);
  select.addEventListener("change", () => {
    if (select.options[select.selectedIndex]?.hasAttribute("data-app-new-project")) {
      m.projectError.hidden = true;
      reset();
      selectSection(m, "projects");
      if (!m.menu.matches(":popover-open")) m.menu.showPopover();
      addProject?.add();
      return;
    }
    switchTo(m, s, select.value);
  });
}

type ProjectParts = ReturnType<typeof mountProjectParts>;

function updatePicker(m: Menu, parts: ProjectParts, { projects, current, factory: place }: ProjectSelection): void {
  m.shown = current !== undefined && projects.includes(current) ? current : undefined;
  parts.projectSentence?.refresh();
  parts.removeProject?.refresh();
  parts.deleteProject?.refresh();
  const factoryName = factoryOf(place, m.shown);
  const drawn = renderProjectPicker(projects, m.shown, factoryName);
  if (m.switcherDrawn === drawn) return;
  m.switcherDrawn = drawn;
  m.switcher.innerHTML = drawn;
  bindSwitcher(m, parts.addProject, factoryName);
}

export function mountAppMenu(host: HTMLElement, options: MenuOptions) {
  const m = createMenu(host, options);
  const { menu, gear } = m;
  const settingsParts = mountSettingsParts(m);
  const projectParts = mountProjectParts(m);
  const updateParts = mountUpdateParts(m);
  const { sessions, library, journey, surfaces } = settingsParts;
  m.tabs = { sessions, library, surfaces, help: projectParts.help, ...(journey === undefined ? {} : { sharing: journey }) };
  const expanded = (event: ToggleEvent) => onToggle(m, event);
  menu.addEventListener("beforetoggle", expanded);
  menu.querySelector("[data-app-close]")!.addEventListener("click", () => close(m));
  menu.addEventListener("click", (event) => { if (event.target === menu) close(m); });
  for (const button of menu.querySelectorAll<HTMLButtonElement>("[data-app-section]")) {
    button.addEventListener("click", () => selectSection(m, button.dataset.appSection!));
  }
  const key = (event: KeyboardEvent) => onKey(m, event);
  document.addEventListener("keydown", key, true);

  return {
    openHelp(): void {
      if (menu.matches(":popover-open")) return;
      selectSection(m, "help");
      menu.showPopover();
    },
    update(selection: ProjectSelection): void {
      updatePicker(m, projectParts, selection);
    },
    stop(): void {
      m.stopped = true;
      const { updates, installChoice, releaseChannel, signIn } = updateParts;
      const { help, addProject, projectSentence, removeProject, deleteProject, factory } = projectParts;
      updates.stop(); journey?.stop(); installChoice.stop(); releaseChannel.stop(); signIn.stop(); help.stop(); sessions.stop(); library.stop(); surfaces.stop(); addProject?.stop(); projectSentence?.stop(); removeProject?.stop(); deleteProject?.stop(); factory?.stop();
      options.background.inert = m.wasInert;
      document.removeEventListener("keydown", key, true);
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((candidate) => candidate !== m.sheet);
      menu.removeEventListener("beforetoggle", expanded);
      host.replaceChildren();
      host.classList.remove("app-menu-mount");
    },
  };
}
