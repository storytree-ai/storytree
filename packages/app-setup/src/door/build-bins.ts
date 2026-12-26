import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildBins } from "../bins/build.js";
import { startedDirectly } from "./started-directly.js";

const here = path.dirname(fileURLToPath(import.meta.url));

if (startedDirectly(import.meta.url)) {
  const built = await buildBins(path.resolve(here, "..", "..", "dist"));
  for (const file of Object.values(built)) console.log(`built ${path.relative(process.cwd(), file)}`);
}
