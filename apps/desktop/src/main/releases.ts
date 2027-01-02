import { readFileSync } from "node:fs";
import path from "node:path";

import { app } from "electron";
import { ReleaseUpdater, installation, releaseChannel, releaseChannelChoice, stableBuild, type InstallChoice, type Installation, type ReleaseOptions } from "@storytree/app";
import { channelOffered, followAgentTools, keepCheckingReleases } from "@storytree/app/updates/follow-releases";
import { followBuildTools } from "@storytree/app-setup/deliver";
import { setInstalledAppUpdate } from "@storytree/library";

import { appHome } from "../home.js";
import { releasesLog, waitingLine } from "./releases-log.js";

export function registerInstalledAppUpdate({ packaged, version, next }: { packaged: boolean; version: () => string; next: () => string | undefined }): void {
  if (!packaged) return;
  setInstalledAppUpdate(() => {
    const pending = next();
    return { version: version(), ...(pending === undefined ? {} : { next: pending }) };
  });
}

function thisInstallation(): Installation {
  return installation({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, portable: process.env.PORTABLE_EXECUTABLE_FILE });
}

export function installedApp(): boolean {
  return thisInstallation().installed;
}

export function releasesInstall(): boolean {
  return installedApp();
}

function markerText(markerFile: string | undefined): string {
  return markerFile === undefined ? "" : readFileSync(markerFile, "utf8");
}

export function channelChoice(home: string, smoke: boolean) {
  const { installed, markerFile } = thisInstallation();
  const choice = releaseChannelChoice({ available: channelOffered({ smoke, installed }), home, marker: () => markerText(markerFile), stable: () => stableBuild() });
  return { read: () => choice.describe(), set: choice.set };
}

export function followReleases(options: ReleaseOptions, home: string, choice: () => InstallChoice): ReleaseUpdater | undefined {
  const { installed, markerFile } = thisInstallation();
  if (!installed) return undefined;
  const installDir = path.dirname(process.execPath);
  void followAgentTools({
    follow: () => followBuildTools({ installDir, home, arch: process.arch === "arm64" ? "arm64" : "x64", searchPath: process.env.PATH ?? "" }),
    log: console,
  });

  const updater = new ReleaseUpdater({ ...options, home, releaseChannel: () => releaseChannel(home, markerText(markerFile)) });
  const log = releasesLog(path.join(home, "releases.log"));
  updater.logger = log;
  const checking = keepCheckingReleases({ updater, log, waiting: () => waitingLine(choice()) });
  app.once("before-quit", checking.stop);
  return updater;
}
