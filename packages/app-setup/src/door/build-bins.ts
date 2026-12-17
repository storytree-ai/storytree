import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildBins } from "../bins/build.js";

const here = path.dirname(fileURLToPath(import.meta.url));

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const built = await buildBins(path.resolve(here, "..", "..", "dist"));
  for (const file of Object.values(built)) console.log(`built ${path.relative(process.cwd(), file)}`);
}
