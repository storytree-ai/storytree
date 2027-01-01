import { readFileSync } from "node:fs";

import { hear, type Hear } from "./hear-verb.js";

const { input, folder } = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { input: Hear; folder: string };
process.stdout.write(await hear(input, folder));
