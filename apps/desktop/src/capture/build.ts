import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pageBuild } from "../renderer/page-build.js";
import { roadWorkerBuild, territoryWorkerBuild } from "../renderer/road-worker.js";

export async function buildCapture({ dist, root = path.resolve(import.meta.dirname, "../../../.."), entryPoints }: { dist: string; root?: string; entryPoints?: readonly URL[] }): Promise<void> {
  const require = createRequire(path.join(root, "apps/desktop/package.json"));
  const { build, stop } = require("esbuild") as typeof import("esbuild");
  mkdirSync(dist, { recursive: true });
  try {
    await build({
      ...pageBuild(dist, path.join(root, "apps/desktop")), ...(entryPoints && { entryPoints: entryPoints.map((entry) => fileURLToPath(entry)) }), logLevel: "warning", sourcemap: true, loader: { ".glb": "binary" },
      banner: { js: "globalThis.__storytreeCaptureGlobe = get => Object.defineProperty(globalThis, '__globe', { get, configurable: true }); globalThis.__storytreeCaptureNavigation = nav => { globalThis.__nav = nav; };" },
    });
    await build({ ...roadWorkerBuild(dist, path.join(root, "apps/desktop")), absWorkingDir: path.join(root, "apps/desktop"), logLevel: "warning" });
    await build({ ...territoryWorkerBuild(dist, path.join(root, "apps/desktop")), absWorkingDir: path.join(root, "apps/desktop"), logLevel: "warning" });
    for (const name of ["index.html", "styles.css"]) copyFileSync(path.join(root, "apps/desktop/src/renderer", name), path.join(dist, name));
    for (const [pkg, file, name] of [["arc-surface", "view/styles.css", "arc-surface.css"], ["app-setup", "view/styles.css", "app-setup.css"], ["map-renderer", "styles.css", "forest.css"], ["sessions-list", "view/sessions-list.css", "sessions-list.css"]] as const) {
      copyFileSync(require.resolve(`@storytree/${pkg}/${file}`), path.join(dist, name));
    }
    console.log(`Built ${root}'s desktop page into ${dist}.`);
  } finally { stop(); }
}
