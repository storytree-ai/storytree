import type { ChildProcess } from "node:child_process";

export type EndableServer = { kill(): Promise<void>; process(): ChildProcess };

const FORCE_EXIT_AFTER_MS = 5000;

export function endChrome(server: EndableServer | undefined, browser: { close(): Promise<void> } | undefined): void {
  setTimeout(() => process.exit(), FORCE_EXIT_AFTER_MS).unref();
  browser?.close().catch(() => {});
  if (server === undefined) return;
  const child = server.process();
  try {
    child.kill("SIGKILL");
  } catch {}
  server.kill().catch(() => {});
  for (const stream of child.stdio) stream?.destroy();
  child.unref();
}
