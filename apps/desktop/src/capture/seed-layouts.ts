import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Page } from "playwright-core";

import { pageStorage, runCapture, settledMap } from "./runner.js";
import { captureSeed, seedLayoutsFile, type CaptureSeedName } from "./seeds.js";

export interface RefreshSeedLayoutsOptions {
  dist: string;
  folder?: string;
  file?: string;
  settle?: (page: Page) => Promise<void>;
}

export async function refreshSeedLayouts(name: CaptureSeedName, { dist, folder, file = seedLayoutsFile(name), settle = page => settledMap(page, { frames: 30, timeoutMs: 240 * 60_000 }) }: RefreshSeedLayoutsOptions): Promise<number> {
  const { seed, survey } = captureSeed(name);
  const stories = new Set(seed.tree.stories.map(story => story.id));
  const kept = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as Record<string, string>;
  let layouts: Record<string, string> = {};
  try {
    await runCapture({
      folder: folder ?? path.dirname(seedLayoutsFile(name)), dist, seed, ...(survey === undefined ? {} : { survey }), views: [], layouts: kept,
      prepare: async ({ page }) => {
        try {
          await settle(page);
        } finally {
          layouts = Object.fromEntries(Object.entries(await pageStorage(page)).flatMap(([key, value]) => {
            const match = /^storytree\.(territories|roads)\.(.+)$/.exec(key);
            if (match === null || !stories.has(match[2]!)) return [];
            return [[key, match[1] === "territories" ? JSON.stringify({ ...JSON.parse(value), checked: true }) : value]];
          }));
        }
      },
    });
  } finally {
    writeFileSync(file, gzipSync(JSON.stringify(layouts, null, 1) + "\n"));
  }
  return Object.keys(layouts).length;
}
