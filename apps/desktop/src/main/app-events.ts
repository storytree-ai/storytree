import { parseArgs } from "./args.js";

interface Preventable {
  preventDefault(): void;
}

export interface AppEvents {
  on(event: "second-instance", listener: (event: unknown, argv: string[]) => void): unknown;
  on(event: "activate" | "window-all-closed", listener: () => void): unknown;
  on(event: "before-quit", listener: (event: Preventable) => void): unknown;
}

export interface Signals {
  on(signal: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

export interface EventLifecycle {
  secondStart(request?: { quit?: boolean }): "show" | "reopen" | "quit";
  windowClosed(): "keep-running";
  quit(code?: number): Promise<void>;
}

export function answerAppEvents(app: AppEvents, signals: Signals, { lifecycle, showWindow, quitApp }: {
  lifecycle: EventLifecycle;
  showWindow(): void;
  quitApp(): void;
}): void {
  app.on("second-instance", (_event, argv) => {
    if (lifecycle.secondStart({ quit: parseArgs(argv).quit }) === "show") showWindow();
  });
  app.on("activate", () => showWindow());
  app.on("window-all-closed", () => lifecycle.windowClosed());
  app.on("before-quit", (event) => {
    event.preventDefault();
    void lifecycle.quit();
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) signals.on(signal, () => quitApp());
}
