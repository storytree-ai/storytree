import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DOOR = fileURLToPath(new URL("./hear-door.ts", import.meta.url));

export function voiceDoorIn(folder: string): void {
  const bins = join(folder, "plugins", "voice", "src", "bins");
  mkdirSync(bins, { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  copyFileSync(DOOR, join(bins, "voice.ts"));
}

export function standInFactory(base: string): string {
  const folder = realpathSync(mkdtempSync(join(base, "hear-factory-")));
  voiceDoorIn(folder);
  return folder;
}
