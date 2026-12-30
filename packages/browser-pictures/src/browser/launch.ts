import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { Browser, LaunchOptions } from "playwright-core";

export interface Machine {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
}

export interface LaunchPlan {
  readonly module: string;
  readonly options: LaunchOptions;
}

const THIS_MACHINE: Machine = { env: process.env, platform: process.platform };

const SOFTWARE_DRAWING = ["--use-gl=angle", "--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader", "--in-process-gpu"];
const CARD_DRAWING = ["--use-gl=angle", "--use-angle=gl-egl", "--ignore-gpu-blocklist"];

export function launchPlan({ env, platform }: Machine = THIS_MACHINE, { softwareGL }: { softwareGL?: boolean } = {}): LaunchPlan {
  const playwright = env.CAPTURE_PLAYWRIGHT ?? env.PLANET_PLAYWRIGHT ?? env.STORYTREE_PLAYWRIGHT;
  const executablePath = env.CAPTURE_CHROMIUM ?? env.PLANET_CHROMIUM;
  const channel = executablePath === undefined ? env.CAPTURE_CHANNEL : undefined;
  const module = playwright === undefined ? "playwright-core" : playwright.startsWith("file:") ? playwright : pathToFileURL(playwright, { windows: platform === "win32" }).href;
  const unnamed = env.CAPTURE_GRAPHICS === "card" ? CARD_DRAWING : SOFTWARE_DRAWING;
  const drawing = softwareGL === undefined ? unnamed : softwareGL ? SOFTWARE_DRAWING : [];
  const options: LaunchOptions = {
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", ...drawing],
    ...(executablePath === undefined ? {} : { executablePath }),
    ...(channel === undefined ? {} : { channel }),
  };
  return { module, options };
}

export async function launch(machine: Machine = THIS_MACHINE, graphics: { softwareGL?: boolean } = {}): Promise<Browser> {
  const { options } = launchPlan(machine, graphics);
  const { chromium } = await loadPlaywright(machine);
  const installed = fallbackChromium(options, chromium.executablePath());
  if (installed === undefined) {
    try { return await launchTwice(() => chromium.launch(options)); } catch (error) { throw launchFailure(error, options, chromium.executablePath()); }
  }
  process.stderr.write(`capture: Playwright's pinned Chromium is not installed; launching ${installed}\n`);
  return launchTwice(() => chromium.launch({ ...options, executablePath: installed }));
}

async function launchTwice(attempt: () => Promise<Browser>): Promise<Browser> {
  try { return await attempt(); } catch (first) {
    try { return await attempt(); } catch { throw first; }
  }
}

export function fallbackChromium(options: LaunchOptions, pinned: string): string | undefined {
  if (options.executablePath !== undefined || options.channel !== undefined) return undefined;
  return installedChromium(pinned);
}

const REVISION = /^(chromium|chromium_headless_shell)-(\d+)$/;
const EXECUTABLES = ["chrome-headless-shell", "chrome-headless-shell.exe", "chrome", "chrome.exe",
  "Chromium.app/Contents/MacOS/Chromium", "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"];

export function installedChromium(pinned: string): string | undefined {
  const found = browsersFolder(pinned);
  if (found === undefined) return undefined;
  const { browsers, revision } = found;
  if (!existsSync(browsers) || existsSync(path.join(browsers, `chromium_headless_shell-${revision}`))) return undefined;
  const candidates = readdirSync(browsers).flatMap(name => {
    const match = REVISION.exec(name);
    return match ? [{ name, shell: match[1] === "chromium_headless_shell", revision: Number(match[2]) }] : [];
  }).sort((a, b) => b.revision - a.revision || Number(b.shell) - Number(a.shell));
  for (const { name } of candidates) {
    const folder = path.join(browsers, name);
    for (const build of readdirSync(folder)) {
      for (const executable of EXECUTABLES) {
        const found = path.join(folder, build, executable);
        if (existsSync(found) && statSync(found).isFile()) return found;
      }
    }
  }
  return undefined;
}

export function launchFailure(error: unknown, options: LaunchOptions, pinned: string): unknown {
  const found = browsersFolder(pinned);
  if (options.executablePath !== undefined || options.channel !== undefined || found === undefined) return error;
  const { browsers, revision } = found;
  const shell = `chromium_headless_shell-${revision}`;
  if (existsSync(path.join(browsers, shell))) return error;
  const held = existsSync(browsers) ? readdirSync(browsers).sort() : [];
  const holds = !existsSync(browsers) ? "which does not exist" : held.length === 0 ? "which is empty" : `which holds ${held.join(", ")}`;
  return new Error(`capture: Playwright's pinned Chromium (${shell}) is not installed in ${browsers}, ${holds}, and no other Chromium there could take its place. `
    + "Set CAPTURE_CHROMIUM to a Chromium executable's path, or CAPTURE_CHANNEL to an installed browser channel such as chrome.\n"
    + (error instanceof Error ? error.message : String(error)), { cause: error });
}

function browsersFolder(pinned: string): { browsers: string; revision: string } | undefined {
  for (let folder = pinned; path.dirname(folder) !== folder; folder = path.dirname(folder)) {
    const revision = REVISION.exec(path.basename(folder))?.[2];
    if (revision !== undefined) return { browsers: path.dirname(folder), revision };
  }
  return undefined;
}

export async function loadPlaywright(machine: Machine = THIS_MACHINE): Promise<typeof import("playwright-core")> {
  return import(launchPlan(machine).module) as Promise<typeof import("playwright-core")>;
}

export function browserProcess(browser: Browser): ChildProcess | undefined {
  const connection = (browser as unknown as { _connection?: { toImpl?: (object: unknown) => unknown } })._connection;
  try {
    const server = connection?.toImpl?.(browser) as { options?: { browserProcess?: { process?: ChildProcess } } } | undefined;
    return server?.options?.browserProcess?.process;
  } catch { return undefined; }
}

export async function closeBrowser(browser: Browser, { afterDisconnectMs = 5_000 } = {}): Promise<"closed" | "killed"> {
  let timer: NodeJS.Timeout | undefined;
  let onDisconnect: (() => void) | undefined;
  const child = browserProcess(browser);
  const closed = browser.close().then(() => "closed" as const);
  const abandoned = new Promise<"killed">(resolve => {
    const wait = () => { timer = setTimeout(resolve, afterDisconnectMs, "killed"); };
    if (!browser.isConnected()) wait();
    else browser.once("disconnected", onDisconnect = wait);
  });
  try {
    const outcome = await Promise.race([closed, abandoned]);
    if (outcome === "killed") {
      closed.catch(() => {});
      killBrowserProcess(child);
    }
    return outcome;
  } finally {
    clearTimeout(timer);
    if (onDisconnect) browser.off("disconnected", onDisconnect);
  }
}

function killBrowserProcess(child: ChildProcess | undefined): void {
  if (child === undefined) return;
  if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
    try { process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL"); } catch {}
  }
  for (const stream of child.stdio) stream?.destroy();
  child.unref();
}
