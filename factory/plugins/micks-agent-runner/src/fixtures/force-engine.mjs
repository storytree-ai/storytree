import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function force(options, engine) {
  const file = options.env.AGENT_POOL_CONFIG || join(options.home, ".storytree", "agent-pool.json");
  const config = JSON.parse(await readFile(file, "utf8").catch(() => "{}"));
  await writeFile(file, JSON.stringify({ ...config, engines: { ...config.engines, override: engine } }));
}
