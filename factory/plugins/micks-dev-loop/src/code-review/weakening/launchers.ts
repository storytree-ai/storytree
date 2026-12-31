import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";

const LAUNCHERS = ["systemd-run", "systemctl", "claude", "codex"] as const;

export function refusingLaunchers(scratch: string, env: NodeJS.ProcessEnv): { folder: string; env: NodeJS.ProcessEnv } {
  const folder = mkdtempSync(path.join(scratch, "st-replay-stubs-"));
  for (const name of LAUNCHERS) {
    const refusal = `${name} is refused: a replayed test file launches nothing on this machine`;
    writeFileSync(path.join(folder, name), `#!/bin/sh\necho "${refusal}" >&2\nexit 1\n`);
    chmodSync(path.join(folder, name), 0o755);
  }
  const key = Object.keys(env).find((one) => one.toUpperCase() === "PATH") ?? "PATH";
  const nowhere = path.join(folder, "no-bus");
  return {
    folder,
    env: { ...env, [key]: [folder, env[key]].filter((one) => one !== undefined && one !== "").join(path.delimiter), INVOCATION_ID: undefined, XDG_RUNTIME_DIR: nowhere, DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(nowhere, "bus")}` },
  };
}
