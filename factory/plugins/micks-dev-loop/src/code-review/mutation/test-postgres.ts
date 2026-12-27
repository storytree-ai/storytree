import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import path from "node:path";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const PG_FOLDER = "st-mutation-pg-";

export class TestPostgres {
  #env: Promise<NodeJS.ProcessEnv> | undefined;
  #server: { stop(): Promise<void> } | undefined;
  #folder: string | undefined;

  constructor(readonly start: boolean, readonly scratch: string) {}

  env(): Promise<NodeJS.ProcessEnv> {
    this.#env ??= (async () => {
      if (!this.start || process.env["STORYTREE_TEST_PG_URL"]) return process.env;
      try {
        const { start } = await import("@storytree/local-postgres");
        this.#folder = mkdtempSync(path.join(this.scratch, `${PG_FOLDER}${process.pid}-`));
        const server = await start({
          dataDir: path.join(this.#folder, "data"), owner: "a mutation report", signIn: "client", superuserUrl: true,
          settings: { fsync: "off", synchronous_commit: "off", full_page_writes: "off", max_connections: "300" },
        });
        this.#server = server;
        process.once("exit", this.#quit);
        for (const signal of SIGNALS) process.once(signal, this.#onSignal);
        return { ...process.env, STORYTREE_TEST_PG_URL: server.url, STORYTREE_TEST_PG_ADMIN_URL: server.superuserUrl ?? server.url, STORYTREE_TEST_PG_DATA: server.dataDir };
      } catch {
        return process.env;
      }
    })();
    return this.#env;
  }

  async stop(): Promise<void> {
    process.off("exit", this.#quit);
    for (const signal of SIGNALS) process.off(signal, this.#onSignal);
    await this.#server?.stop().catch(() => undefined);
    if (this.#folder !== undefined) rmSync(this.#folder, { recursive: true, force: true });
  }

  static sweep(scratch: string): void {
    let names: string[];
    try {
      names = readdirSync(scratch);
    } catch {
      return;
    }
    for (const name of names) {
      const owner = Number(new RegExp(`^${PG_FOLDER}(\\d+)-`).exec(name)?.[1]);
      if (Number.isInteger(owner) && owner > 0 && !alive(owner)) TestPostgres.#quitIn(path.join(scratch, name), true);
    }
  }

  readonly #quit = (): void => {
    if (this.#folder !== undefined) TestPostgres.#quitIn(this.#folder, false);
  };

  static #quitIn(folder: string, check: boolean): void {
    const file = path.join(folder, "data", "postmaster.pid");
    try {
      const pid = Number(readFileSync(file, "utf8").split("\n")[0]);
      unlinkSync(file);
      if (Number.isInteger(pid) && pid > 0 && (!check || commandLine(pid).includes(path.basename(folder)))) quitServer(pid);
    } catch {
    }
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
    }
  }

  readonly #onSignal = (signal: NodeJS.Signals): void => {
    this.#quit();
    process.off("exit", this.#quit);
    for (const one of SIGNALS) process.off(one, this.#onSignal);
    process.kill(process.pid, signal);
  };
}

function quitServer(pid: number): void {
  if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore", timeout: 10_000, windowsHide: true });
  else process.kill(pid, "SIGQUIT");
}

function commandLine(pid: number): string {
  try {
    const [file, args] = process.platform === "win32"
      ? ["powershell", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]]
      : ["ps", ["-o", "command=", "-p", String(pid)]];
    return execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000, windowsHide: true });
  } catch {
    return "";
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
