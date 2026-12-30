import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

export function startNode(args: readonly string[], options: SpawnOptions): ChildProcess {
  return spawn(process.execPath, args, { ...options, env: { ...(options.env ?? process.env), NODE_NO_WARNINGS: "1" } });
}

export interface NodeRun {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export function runNode(args: readonly string[], { input, ...options }: Omit<SpawnOptions, "stdio"> & { input?: string } = {}): Promise<NodeRun> {
  return new Promise((resolve, reject) => {
    const child = startNode(args, options);
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
    child.on("error", reject);
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}
