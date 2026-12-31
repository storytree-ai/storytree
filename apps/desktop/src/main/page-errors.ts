export interface PageContents {
  on(event: "console-message", listener: (details: { level: string; message: string; sourceId: string; lineNumber: number }) => void): unknown;
  on(event: "render-process-gone", listener: (event: unknown, details: { reason: string; exitCode: number }) => void): unknown;
}

export type PageErrorKind = "page-error" | "renderer-gone";

export function logPageErrors(contents: PageContents, log: (line: string) => void, record: (kind: PageErrorKind, message: string, source?: string) => void = () => {}): void {
  contents.on("console-message", ({ level, message, sourceId, lineNumber }) => {
    if (level !== "error") return;
    log(`page error (${sourceId}:${lineNumber}): ${message}`);
    record("page-error", message, `${sourceId}:${lineNumber}`);
  });
  contents.on("render-process-gone", (_event, { reason, exitCode }) => {
    const gone = `${reason} (exit code ${exitCode})`;
    log(`page's renderer gone: ${gone}`);
    record("renderer-gone", gone);
  });
}

export function recordsPageErrors({ smoke, startCheck, pageCheck, home }: { smoke: boolean; startCheck: boolean; pageCheck: boolean; home: string | undefined }): boolean {
  return !smoke && !startCheck && !pageCheck && !home;
}
