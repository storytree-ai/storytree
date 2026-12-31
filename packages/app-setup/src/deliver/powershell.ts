import { execFileSync } from "node:child_process";
import path from "node:path";

export interface PowerShellOptions {
  readonly timeoutMs: number;
  readonly input?: string;
  readonly env?: NodeJS.ProcessEnv;
}

const LOAD_UTILITY = "Import-Module ($PSHOME + '\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1')";

type Exec = (file: string, args: readonly string[], options: Record<string, unknown>) => unknown;

export function runPowerShell(script: string, options: PowerShellOptions, exec: Exec = execFileSync as Exec): string {
  const env = { ...(options.env ?? process.env) };
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PSMODULEPATH") delete env[key];
  return exec(
    path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`${LOAD_UTILITY}\n${script}`, "utf16le").toString("base64")],
    { input: options.input, env, windowsHide: true, timeout: options.timeoutMs, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ) as string;
}
