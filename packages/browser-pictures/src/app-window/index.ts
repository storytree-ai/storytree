import type { ElectronApplication, Page } from "playwright-core";

import { loadPlaywright } from "../browser/index.ts";

type Playwright = typeof import("playwright-core");
type ElectronLaunch = NonNullable<Parameters<Playwright["_electron"]["launch"]>[0]>;

export type AppWindowSettings = Pick<ElectronLaunch, "args" | "env"> & { readonly executablePath: string; readonly timeoutMs?: number };

export interface AppWindow {
  readonly app: ElectronApplication;
  readonly window: Page;
}

export async function experimentalAppWindow<T>({ timeoutMs, ...named }: AppWindowSettings, run: (opened: AppWindow) => Promise<T>): Promise<T> {
  const { _electron } = await loadPlaywright();
  const limit = timeoutMs === undefined ? {} : { timeout: timeoutMs };
  const app = await _electron.launch({ ...named, ...limit });
  let result: T;
  try {
    result = await run({ app, window: await app.firstWindow(limit) });
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
  await app.close();
  return result;
}
