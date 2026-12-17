import path from "node:path";
import { fileURLToPath } from "node:url";

import { makeDevHome, removeDevHome } from "../dev-home/dev-home.js";

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, ...flags] = process.argv.slice(2);
  const harnesses = [...(flags.includes("--codex") ? ["codex" as const] : []), ...(flags.includes("--claude") ? ["claude-code" as const] : [])];
  const known = ["--codex", "--claude", "--remove"];
  if (dir === undefined || dir.startsWith("--") || flags.some((flag) => !known.includes(flag)) || (flags.includes("--remove") ? flags.length !== 1 : harnesses.length === 0)) {
    console.error("usage: dev-home <dir> --codex [--claude] | dev-home <dir> --remove");
    process.exit(2);
  }
  if (flags.includes("--remove")) {
    await removeDevHome(path.resolve(dir));
    console.log(`Removed ${path.resolve(dir)}.`);
  } else {
    const made = await makeDevHome({ dir, harnesses });
    for (const result of made.results) console.log(`${result.harness}: tools ${result.tools}; hooks ${result.hooks}.\n${result.next}\n`);
    if (harnesses.includes("claude-code") && process.env.CLAUDE_CODE_OAUTH_TOKEN === undefined) console.log("Claude Code: its sign-in is not copied (a copy refreshes on its own and ends yours). Export CLAUDE_CODE_OAUTH_TOKEN (from claude setup-token) before starting it.\n");
    console.log(`Source ${made.envFile}, then start the agent in a new folder. Its database starts when a storytree command first needs it; remove it all with: dev-home ${dir} --remove`);
    if (made.results.some((result) => result.tools === "not connected")) process.exitCode = 1;
  }
}
