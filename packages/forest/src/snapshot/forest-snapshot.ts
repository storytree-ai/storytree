import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";

import { renameIntoPlace } from "@storytree/file-replacement";

export interface ForestSnapshot {
  version: 1;
  capturedAt: string;
  radius: number;
  scene: { islands: readonly unknown[]; links?: readonly unknown[] };
  spots: [string, { x: number; y: number; z: number }][];
}

export async function saveForestSnapshot(file: string, read: () => Promise<ForestSnapshot>): Promise<void> {
  const snapshot = await read();
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(snapshot) + "\n", { flag: "wx" });
    await renameIntoPlace(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}
