import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { readServicesOn, readStandIns, storytreeHome } from "@storytree/project-and-caller";

import { ownCodeVersion, ownPlugins } from "../factory/own-code.js";
import { pnpmInstall, pullFactory, type Install } from "../factory/pull.js";
import { readStatus, takeRestarts, writeStatus, type Status } from "../listing/status.js";
import { freshMountedServices, mountedServices, type Declared } from "./declared.js";
import { startChild } from "./spawn.js";
import { realClock, Supervisor, type Child, type Clock } from "./supervise.js";

export const HOST_DIR = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

export function hostFolder(home: string, own: string = HOST_DIR): string {
  if (existsSync(path.join(own, "package.json"))) return own;
  const recorded = readStatus(home)?.hostDir;
  if (recorded !== undefined && existsSync(path.join(recorded, "package.json"))) return recorded;
  throw new Error("this storytree command is a build with no service host beside it, and no service host has run here to say where its own is: start one with `storytree services run` from storytree's checkout, or run this command there with `pnpm storytree`.");
}

export const TICK_MS = 2_000;

export const PULL_MS = 15 * 60_000;

export const RESTART = 3;

export interface HostOptions {
  readonly home?: string;
  readonly hostDir?: string;
  readonly log?: (line: string) => void;
  readonly clock?: Clock;
  readonly tickMs?: number;
  readonly start?: (service: Declared, home: string, log: (line: string) => void) => Child;
  readonly pullMs?: number;
  readonly install?: Install;
  readonly ownCode?: () => string | undefined;
  readonly exit?: (code: number) => void;
}

export interface RunningHost {
  readonly supervisor: Supervisor;
  stop(): Promise<void>;
}

function commitOf(folder: string): string | undefined {
  try {
    return execFileSync("git", ["-C", folder, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

type Resolved = Required<HostOptions>;

function sayOff(log: (line: string) => void, off: ReturnType<typeof mountedServices>["off"]): void {
  for (const part of off) if (part.failed !== undefined) log(`service host: ${part.part} hosts no services: ${part.failed}`);
}

class Host {
  readonly supervisor: Supervisor;
  private declared: Map<string, Declared>;
  private readonly factoryFolder: string;
  private commit: string | undefined;
  private own: ReturnType<typeof ownPlugins>;
  private readonly moved = new Set<string>();
  private readonly began: string | undefined;
  private readonly startedAt = new Date().toISOString();
  private stopped = false;
  private cancel: () => void = () => {};
  private cancelPull: () => void = () => {};

  constructor(private readonly o: Resolved) {
    const mounted = mountedServices(o.hostDir, o.home);
    sayOff(o.log, mounted.off);
    this.declared = new Map(mounted.services.map((service) => [service.id, service]));
    this.factoryFolder = readStandIns(o.home).folder;
    this.commit = commitOf(this.factoryFolder);
    this.own = ownPlugins(o.hostDir);
    this.began = o.ownCode();
    this.supervisor = new Supervisor({ clock: o.clock, log: o.log, start: (service) => o.start(this.declared.get(service.id)!, o.home, o.log), changed: () => this.write() });
    o.log(`service host: ${this.declared.size} service${this.declared.size === 1 ? "" : "s"} declared by the mounted parts${this.commit === undefined ? "" : `; factory at ${this.commit.slice(0, 12)}`}`);
  }

  begin(): void {
    this.tick();
    this.cancelPull = this.o.clock.after(this.o.pullMs, () => void this.keep());
  }

  private write(): void {
    const status: Status = {
      pid: process.pid,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
      ...(this.stopped ? { stopped: true as const } : {}),
      factory: { folder: this.factoryFolder, ...(this.commit === undefined ? {} : { commit: this.commit }) },
      hostDir: this.o.hostDir,
      declared: [...this.declared.keys()].sort(),
      services: this.supervisor.states().map(({ since, nextAt, ...state }) => ({ ...state, since: new Date(since).toISOString(), ...(nextAt === undefined ? {} : { nextAt: new Date(nextAt).toISOString() }) })),
    };
    writeStatus(this.o.home, status);
  }

  private apply(): void {
    const on = new Set(readServicesOn(this.o.home));
    this.supervisor.set([...this.declared.values()].filter((service) => on.has(service.id)).map(({ id, run }) => ({ id, run })));
  }

  private tick(): void {
    try {
      this.apply();
      for (const id of takeRestarts(this.o.home)) if (!this.supervisor.restart(id)) this.o.log(`service host: a restart of ${id} was asked for, but it is not a service running here`);
    } catch (error) {
      this.o.log(`service host: ${(error as Error).message}`);
    }
    this.write();
    if (!this.stopped) this.cancel = this.o.clock.after(this.o.tickMs, () => this.tick());
  }

  private followOwn(): void {
    const now = ownPlugins(this.o.hostDir);
    if (now === undefined) return;
    const before = this.own ?? now;
    this.own = now;
    const moved = [...new Set([...before.keys(), ...now.keys()])].filter((folder) => before.get(folder) !== now.get(folder)).sort();
    if (moved.length === 0) return;
    this.o.log(`service host: the checkout's factory plugins moved: ${moved.map((folder) => path.basename(folder)).join(", ")}`);
    for (const folder of moved) this.moved.add(folder);
  }

  private async restartMoved(): Promise<void> {
    if (this.moved.size === 0) return;
    let fresh: Awaited<ReturnType<typeof freshMountedServices>>;
    try {
      fresh = await freshMountedServices(this.o.hostDir, this.o.home);
    } catch (error) {
      this.o.log(`service host: the services could not be read again after the move, so every service keeps its code from before until a later check reads them: ${(error as Error).message.split("\n")[0]}`);
      return;
    }
    if (this.stopped) return;
    sayOff(this.o.log, fresh.off);
    const running = new Set(this.supervisor.states().map((state) => state.id));
    const before = this.declared;
    this.declared = new Map(fresh.services.map((service) => [service.id, service]));
    this.apply();
    for (const service of this.declared.values()) {
      if (!running.has(service.id) || ![before.get(service.id), service].some((one) => one !== undefined && this.moved.has(one.folder))) continue;
      this.supervisor.restart(service.id, { run: service.run, because: "its code moved; starting it on the new code" });
    }
    this.moved.clear();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.cancel();
    this.cancelPull();
    await this.supervisor.stop();
    this.write();
  }

  private async pull(): Promise<void> {
    try {
      const pulled = await pullFactory(this.factoryFolder, this.o.install);
      if (this.stopped) return;
      if (!pulled.updated) this.o.log(`service host: the factory was not updated: ${pulled.reason}`);
      else if (pulled.moved) {
        this.commit = pulled.to;
        this.o.log(`service host: the factory moved from ${pulled.from.slice(0, 12)} to ${pulled.to.slice(0, 12)}${pulled.reinstalled ? ", reinstalled" : ""}; its plugins moved: ${pulled.plugins.length === 0 ? "none" : pulled.plugins.join(", ")}`);
        for (const plugin of pulled.plugins) this.moved.add(path.join(this.factoryFolder, "plugins", plugin));
      }
    } catch (error) {
      this.o.log(`service host: the factory was not updated: ${(error as Error).message.split("\n")[0]}`);
    }
  }

  private async keep(): Promise<void> {
    await this.pull();
    if (this.stopped) return;
    const now = this.o.ownCode();
    if (this.began !== undefined && now !== undefined && now !== this.began) {
      this.o.log(`service host: its own code moved (${this.began} to ${now}); stopping every service and exiting ${RESTART}, to start again on the new code`);
      await this.stop();
      this.o.exit(RESTART);
      return;
    }
    try {
      this.followOwn();
      await this.restartMoved();
    } catch (error) {
      this.o.log(`service host: the services whose code moved were not restarted: ${(error as Error).message.split("\n")[0]}`);
    }
    if (this.stopped) return;
    this.write();
    this.cancelPull = this.o.clock.after(this.o.pullMs, () => void this.keep());
  }
}

export function startHost({
  home = storytreeHome(), hostDir = HOST_DIR, log = (line) => process.stdout.write(`${line}\n`), clock = realClock, tickMs = TICK_MS, start = startChild,
  pullMs = PULL_MS, install = pnpmInstall, ownCode = () => ownCodeVersion(hostDir), exit = (code) => process.exit(code),
}: HostOptions = {}): RunningHost {
  const host = new Host({ home, hostDir, log, clock, tickMs, start, pullMs, install, ownCode, exit });
  host.begin();
  return { supervisor: host.supervisor, stop: () => host.stop() };
}
