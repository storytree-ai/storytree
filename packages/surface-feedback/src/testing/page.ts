import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, errors, type Browser, type Page } from "playwright-core";

export async function bundled({ entryPoints: [entry] }: { entryPoints: [URL] }, name: string): Promise<string> {
  const result = await build({ entryPoints: [fileURLToPath(entry)], bundle: true, write: false, format: "iife", globalName: name, platform: "browser", target: "es2023", logLevel: "silent" });
  return result.outputFiles[0]!.text;
}

export async function launchChrome(): Promise<Browser> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await chromium.launch({ channel: "chrome", headless: true, timeout: 60_000 });
    } catch (error) {
      if (attempt === 3 || !(error instanceof errors.TimeoutError)) throw error;
    }
  }
}

export async function closeChrome(browser: Browser): Promise<void> {
  const timer = setTimeout(() => process.exit(), 5_000);
  timer.unref();
  try {
    await browser.close();
  } finally {
    clearTimeout(timer);
  }
}

export async function pageWith(browser: Browser, html: string, scripts: readonly string[] = []): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`);
  for (const script of scripts) await page.addScriptTag({ content: script });
  return page;
}
