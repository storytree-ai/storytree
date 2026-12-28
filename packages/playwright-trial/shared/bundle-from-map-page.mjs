import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "../../..");
const text = readFileSync(path.join(root, "packages/map-renderer/src/map/testing/map-page.ts"), "utf8");
const body = text.slice(text.indexOf("const bundles"), text.indexOf("export let server"));
writeFileSync(path.join(import.meta.dirname, "map-bundle.ts"), `import path from "node:path";
import { build } from "esbuild";
const MAP = path.join(import.meta.dirname, "../../map-renderer/src/map");
${body}`);
