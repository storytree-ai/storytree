import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const checkoutOf = (folder = process.cwd()) => process.env.STORYTREE_CHECKOUT ?? folder;

export function reach(checkout, specifier, through = []) {
  let from = path.join(process.env.STORYTREE_CHECKOUT ?? checkout, "package.json");
  for (const step of through) from = createRequire(from).resolve(step);
  return import(pathToFileURL(createRequire(from).resolve(specifier)).href);
}

export function heavyLockOf() {
  const file = realpathSync(fileURLToPath(new URL("./heavy-lock.mjs", import.meta.url)));
  return { file, module: () => import(pathToFileURL(file).href) };
}
