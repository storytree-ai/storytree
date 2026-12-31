import { spawn } from "node:child_process";

export interface VirtualDisplay {
  readonly env: Record<string, string>;
  end(): Promise<void>;
}

export async function virtualDisplay(env: Record<string, string | undefined>): Promise<VirtualDisplay | undefined> {
  if (process.platform !== "linux" || env.DISPLAY) return undefined;
  const server = spawn("Xvfb", ["-displayfd", "3", "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "pipe", "pipe"] });
  const gone = new Promise<void>(resolve => server.once("close", () => resolve()));
  let said = "";
  server.stderr?.on("data", chunk => { said = `${said}${String(chunk)}`.slice(-2000); });
  const number = await new Promise<string>((resolve, reject) => {
    const failed = (why: string) => reject(new Error(`the virtual display Xvfb could not start: ${why}`));
    let written = "";
    server.stdio[3]?.on("data", chunk => {
      written += String(chunk);
      if (written.includes("\n")) resolve(written.trim());
    });
    server.once("error", error => failed(error.message));
    server.once("close", status => failed(`it ended with ${status}: ${said}`));
  });
  return {
    env: { ...env, DISPLAY: `:${number}` } as Record<string, string>,
    end: () => {
      server.kill();
      return gone;
    },
  };
}
