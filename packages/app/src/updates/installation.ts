import { existsSync } from "node:fs";
import path from "node:path";

export interface RunningApp {
  readonly packaged: boolean;
  readonly resourcesPath: string;
  readonly portable?: string | undefined;
}

export interface Installation {
  readonly installed: boolean;
  readonly markerFile: string | undefined;
}

const MARKER = "storytree-installed";

export function installation(app: RunningApp): Installation {
  const none: Installation = { installed: false, markerFile: undefined };
  if (!app.packaged || app.portable !== undefined) return none;
  const markerFile = path.join(app.resourcesPath, MARKER);
  return existsSync(markerFile) ? { installed: true, markerFile } : none;
}

export function installedAppDir(localAppData = process.env.LOCALAPPDATA): string | undefined {
  if (localAppData === undefined || localAppData === "") return undefined;
  const dir = path.join(localAppData, "Programs", "storytree-0.3");
  return existsSync(path.join(dir, "resources", MARKER)) ? dir : undefined;
}
