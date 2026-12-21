import { fileURLToPath, pathToFileURL } from "node:url";

function collectStdin(limitMs) {
  if (process.stdin.isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    const chunks = [];
    const finish = () => {
      clearTimeout(timer);
      process.stdin.destroy();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const timer = setTimeout(finish, limitMs);
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}

async function fenceCall(harness) {
  try {
    const input = await collectStdin(2000);
    const { register } = await import("tsx/esm/api");
    register();
    const module = process.env.STORYTREE_COLD_BLIND_MODULE || fileURLToPath(new URL("../hooks/cold-blind.ts", import.meta.url));
    const fence = await import(pathToFileURL(module).href);
    const answer = await fence.coldBlindHook({ harness, input, env: process.env, readRules: (increment) => fence.libraryRules(increment), cacheDir: fence.coldBlindCache(), library: fence.libraryIdentity() });
    if (answer !== undefined) process.stdout.write(answer);
  } catch (error) {
    process.stderr.write(`COLD AND BLIND: this lane's fence could not run (${error instanceof Error ? error.message : String(error)}), so the call is refused: the lane's increment may carry the COLD AND BLIND rule, and an unchecked call could read the library's old source or the rebuild pilot's results. Tell the session that launched the lane; the fence is packages/session-management/src/hooks/cold-blind.ts.\n`);
    process.exit(2);
  }
}

if (process.env.STORYTREE_LANE_INCREMENT) await fenceCall(process.argv[2] ?? "claude-code");
