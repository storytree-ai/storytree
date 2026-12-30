import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import type { Browser, Page } from "playwright-core";

import { closeBrowser, launch } from "../browser/index.ts";
import { captureOutput } from "../output/index.ts";

export interface PageContext {
  browser: Browser;
  origin: string | undefined;
  out: string;
}

export interface CaptureOptions {
  folder: string;
  name?: string;
  dist?: string;
  softwareGL?: boolean;
  closeGraceMs?: number;
}

export function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(String(error)));
  page.on("console", message => {
    if (message.type() === "error" && message.text() !== "Failed to load resource: net::ERR_NO_BUFFER_SPACE") errors.push(message.text());
  });
  return errors;
}

export async function pageStorage(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key) ?? ""])));
}

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".map": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".glb": "model/gltf-binary" };

export async function withCapture<T>({ folder, name, dist, softwareGL, closeGraceMs }: CaptureOptions, run: (context: PageContext) => Promise<T>): Promise<T> {
  const out = captureOutput(folder, name === undefined ? {} : { name });
  const server = dist === undefined ? undefined : createServer((request, response) => {
    try {
      const name = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
      if (name === "/favicon.ico") { response.writeHead(204).end(); return; }
      const root = path.resolve(dist);
      const file = path.resolve(root, `.${name === "/" ? "/index.html" : name}`);
      if (!file.startsWith(root + path.sep)) { response.writeHead(404).end(); return; }
      const bytes = readFileSync(file);
      response.setHeader("Content-Type", MIME[path.extname(file)] ?? "application/octet-stream");
      response.end(bytes);
    } catch { response.writeHead(404).end(); }
  });
  let browser: Browser | undefined;
  try {
    if (server !== undefined) await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server?.address();
    const origin = address && typeof address === "object" ? `http://127.0.0.1:${address.port}` : undefined;
    browser = await launch(undefined, softwareGL === undefined ? {} : { softwareGL });
    return await run({ browser, origin, out });
  } finally {
    try { if (browser !== undefined) await closeBrowser(browser, { afterDisconnectMs: closeGraceMs }); }
    finally {
      if (server?.listening) {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    }
  }
}
