import { readFileSync } from "node:fs";
import type { Browser } from "playwright-core";

export interface ContactSheetCell {
  step: number;
  caption: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContactSheet {
  file: string;
  width: number;
  cells: ContactSheetCell[];
}

const SHEET_WIDTH = 2576;

export async function contactSheet(browser: Browser, files: string[], captions: string[], file: string): Promise<ContactSheet> {
  const columns = Math.min(files.length, Math.max(3, Math.ceil(Math.sqrt(files.length))));
  const sheet = await browser.newPage({ viewport: { width: SHEET_WIDTH, height: 400 }, deviceScaleFactor: 1 });
  try {
    const cells = files.map((frame, index) => `<figure><figcaption>${captions[index]}</figcaption><img src="data:image/png;base64,${readFileSync(frame).toString("base64")}"></figure>`).join("");
    await sheet.setContent(`<style>
      body { margin: 0; padding: 8px; background: #0e1418; color: #e8eef0; font: 600 22px system-ui, sans-serif;
        display: grid; grid-template-columns: repeat(${columns}, 1fr); gap: 8px; width: ${SHEET_WIDTH}px; box-sizing: border-box; }
      figure { margin: 0; } figcaption { padding: 4px 2px 6px; } img { display: block; width: 100%; }
    </style>${cells}`);
    await sheet.evaluate(`Promise.all(Array.from(document.images, image => image.decode()))`);
    const placed = await sheet.evaluate(`Array.from(document.images, image => { const box = image.getBoundingClientRect();
      return { x: box.left + scrollX, y: box.top + scrollY, width: box.width, height: box.height }; })`) as Omit<ContactSheetCell, "step" | "caption">[];
    await sheet.screenshot({ path: file, fullPage: true, timeout: 180_000 });
    return { file, width: SHEET_WIDTH, cells: placed.map((box, index) => ({ step: index + 1, caption: captions[index]!, ...box })) };
  } finally {
    await sheet.close();
  }
}
