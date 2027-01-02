import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stageTools } from "./tools.mjs";
import { deliveryAssets } from "./delivery-assets.mjs";
import { namedDownloadFailure } from "./download-failure.mjs";

process.env.ELECTRON_BUILDER_7Z_FILTER ??= "BCJ";
const version = process.env.STORYTREE_RELEASE_VERSION;
if (version !== undefined && !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid release version");
await stageTools();
const here = path.dirname(fileURLToPath(import.meta.url));
const release = path.join(here, "release");
const { build } = await import("electron-builder");
await build({
  win: [],
  publish: "never",
  ...(version === undefined ? {} : { config: { extraMetadata: { version } } }),
}).catch((error) => { throw namedDownloadFailure(error); });
const built = version ?? JSON.parse(readFileSync(path.join(here, "package.json"), "utf8")).version;
deliveryAssets(release, built);
