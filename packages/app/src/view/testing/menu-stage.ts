import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { settingsActions } from "@storytree/project-and-caller/settings";
import { removeTemp } from "@storytree/test-waits";
import { Window, type HTMLButtonElement, type HTMLSelectElement } from "happy-dom";

import { fakeBridge } from "../../../../../apps/desktop/src/capture/index.js";

type BridgeAnswers = Parameters<typeof fakeBridge>[0];

export function stageMenu(answers: BridgeAnswers, extra: Record<string, unknown> = {}) {
  const window = new Window();
  const home = mkdtempSync(path.join(tmpdir(), "storytree-menu-"));
  const globals: Record<string, unknown> = { document: window.document, CSSStyleSheet: window.CSSStyleSheet, HTMLElement: window.HTMLElement, ...extra };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const host = window.document.createElement("header");
  const background = window.document.createElement("main");
  window.document.body.append(host, background);
  const bridge = fakeBridge(answers);
  Object.assign(window, { storytree: {
    ...settingsActions(home),
    standingDelegations: (...args: unknown[]) => bridge.call("standingDelegations", args),
    readSurfaces: (...args: unknown[]) => bridge.call("readSurfaces", args),
    saveSurface: (...args: unknown[]) => bridge.call("saveSurface", args),
  } });
  return { window, home, host, background, globals, previous };
}

export function releaseOnEnd(t: TestContext, stage: ReturnType<typeof stageMenu>, menu: { stop(): void }) {
  t.after(async () => {
    menu.stop();
    for (const key of Object.keys(stage.globals)) {
      const descriptor = stage.previous[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await stage.window.happyDOM.close();
    await removeTemp(stage.home);
  });
}

export function barOf(stage: ReturnType<typeof stageMenu>) {
  const bar = () => stage.host.querySelector(".app-bar")!;
  const select = () => bar().querySelector<HTMLSelectElement>("select")!;
  return {
    bar,
    select,
    choose: async (value: string) => {
      select().value = value;
      select().dispatchEvent(new stage.window.Event("change"));
      await setImmediate();
    },
    pickAdd: async () => {
      select().selectedIndex = select().options.length - 1;
      select().dispatchEvent(new stage.window.Event("change"));
      await setImmediate();
    },
    factoryTab: () => bar().querySelector<HTMLButtonElement>("[data-app-factory-tab]")!,
    projectsTab: () => bar().querySelector("[data-app-projects-tab]")!,
  };
}
