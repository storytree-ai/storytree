import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { BOX } from "./lag-quiet.mjs";

const LAG_BOX = fileURLToPath(new URL("lag-box.mjs", import.meta.url));
export const SERVICE = "storytree-lag-box.service";
const runSystemctl = async (args) => (await promisify(execFile)("systemctl", args, { encoding: "utf8" })).stdout;

export function units({ runner, box, pnpm, path: searchPath, execPath = process.execPath, script = LAG_BOX }) {
  const kept = searchPath.split(":").filter((dir) => !["node_modules", "corepack", ".claude/rm-guard"].some((part) => dir.includes(part))).join(":");
  const service = [
    "[Unit]", "Description=Storytree: measure main's lag in a Sunday or Wednesday window (pnpm lag:box)", "",
    "[Service]", "Type=oneshot", `WorkingDirectory=${runner}`, `Environment=PATH=${kept}`,
    `ExecStartPre=/usr/bin/git -C ${runner} fetch -q origin main`, `ExecStartPre=/usr/bin/git -C ${runner} checkout -q --detach FETCH_HEAD`,
    `ExecStartPre=${pnpm} install --frozen-lockfile`, `ExecStart=${execPath} --import tsx ${script} tick`, `ExecStopPost=${execPath} --import tsx ${script} release`,
    "TimeoutStartSec=8h", "Nice=5", `StandardOutput=append:${path.join(box, "tick.log")}`, `StandardError=append:${path.join(box, "tick.log")}`, "",
  ].join("\n");
  const timer = ["[Unit]", "Description=Storytree: start the lag window on Sunday and Wednesday at 04:00", "", "[Timer]", "OnCalendar=Sun,Wed *-*-* 04:00:00", "", "[Install]", "WantedBy=timers.target", ""].join("\n");
  return { service, timer };
}

export async function startWindow({ systemctl = runSystemctl, say = console.log } = {}) {
  const follow = `follow it in ${path.join(BOX, "tick.log")}`;
  try {
    const state = await systemctl(["--user", "show", "-p", "ActiveState", "--value", SERVICE]);
    if (state.trim() === "activating") return say(`lag:box: a window is already going; ${follow}`);
    await systemctl(["--user", "start", "--no-block", SERVICE]);
  } catch (error) {
    throw new Error(`could not start ${SERVICE}: ${String(error.stderr || error.message).trim()}; pnpm lag:box install writes it`);
  }
  say(`lag:box: the window is starting; ${follow}`);
}
