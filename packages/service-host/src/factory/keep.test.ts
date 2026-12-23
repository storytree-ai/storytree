import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { PLUGIN_INTERFACE } from "@storytree/plugin-loader";
import { setFactory, setPartOff, setServiceOn } from "@storytree/project-and-caller";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { readStatus } from "../listing/status.js";
import { PULL_MS, RESTART, startHost } from "../running/host.js";
import { handClock } from "../testing/clock.js";
import { fixtureHome } from "../testing/fixture.js";
import { factoryRepo, git } from "../testing/factory-repo.js";

const plugin = (name: string, exported: string, body: string): Record<string, string> => ({
  [`plugins/${name}/package.json`]: JSON.stringify({
    name, type: "module", exports: { "./services": "./services.js" },
    storytree: { interface: PLUGIN_INTERFACE, services: [{ name: "listen", from: "./services", export: exported, run: "always" }] },
  }),
  [`plugins/${name}/services.js`]: `export const ${exported} = { async start(host) { ${body} } };\n`,
});

const listening = (said: string) => `host.log("${said} as pid " + process.pid); await new Promise((stopped) => host.stopping.addEventListener("abort", stopped));`;

test("4.3 · After the factory moves, only the services whose plugin changed restart", async (t) => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-service-host-keep-")));
  t.after(() => removeTemp(home));
  const repo = factoryRepo(t, { ...plugin("my-voice", "listen", "throw new Error('not built yet');"), ...plugin("my-echo", "listen", listening("echo listening")) }, home);
  setFactory(repo.clone, home);
  setPartOff("voice", true, home, "my-voice");
  setPartOff("echo", true, home, "my-echo");
  setServiceOn("voice/listen", true, home);
  setServiceOn("echo/listen", true, home);

  const clock = handClock();
  const lines: string[] = [];
  const installs: string[] = [];
  let installFails = false;
  const host = startHost({ home, clock, log: (line) => lines.push(line), install: async (folder) => { installs.push(folder); if (installFails) throw new Error("no such package"); } });
  const state = (id: string) => host.supervisor.states().find((one) => one.id === id)!;
  try {
    await waitUntil(() => lines.some((line) => line.startsWith("echo/listen: echo listening")), 20_000, "the echo listener's first line");
    const echo = state("echo/listen").pid;
    for (;;) {
      const now = await waitUntil(() => { const one = state("voice/listen"); return one.state === "running" ? undefined : one; }, 20_000, "voice/listen to end");
      if (now.state === "failed") break;
      await clock.move(now.nextAt! - clock.now());
    }

    repo.push(plugin("my-voice", "listen2", listening("voice listening")), "voice is built");
    await clock.move(PULL_MS);
    const first = await waitUntil(() => lines.find((line) => line.startsWith("voice/listen: voice listening")), 20_000, "voice/listen on its new code");
    assert.match(lines.join("\n"), /^service host: the factory moved from [0-9a-f]{12} to [0-9a-f]{12}; its plugins moved: my-voice$/m);
    assert.ok(lines.includes("voice/listen: its code moved; starting it on the new code"), "the failed service is started again, its ends cleared");
    assert.equal(state("echo/listen").pid, echo, "a service whose plugin did not move keeps running");
    assert.deepEqual(installs, [], "no install without a lockfile change");

    repo.push({ ...plugin("my-voice", "listen2", listening("voice listening again")), "pnpm-lock.yaml": "lockfileVersion: '9.0'\n# voice\n" }, "voice again");
    await clock.move(PULL_MS);
    const again = await waitUntil(() => lines.find((line) => line.startsWith("voice/listen: voice listening again")), 20_000, "voice/listen restarted on its newer code");
    assert.notEqual(again.replace(/^.* as pid /, ""), first.replace(/^.* as pid /, ""), "a running service that moved runs in a new child");
    assert.equal(state("echo/listen").pid, echo, "and the one that did not move is left alone");
    assert.deepEqual(installs, [repo.clone], "a lockfile change reinstalls the clone");

    installFails = true;
    const voice = state("voice/listen").pid;
    repo.push({ ...plugin("my-echo", "listen", listening("echo moved")), "pnpm-lock.yaml": "lockfileVersion: '9.0'\n# broken\n" }, "echo moves, its install breaks");
    await clock.move(PULL_MS);
    await waitUntil(() => lines.find((line) => /^service host: the factory was not updated: the install for [0-9a-f]{12} failed, so the factory is back at [0-9a-f]{12}: no such package$/.test(line)), 20_000, "the failed install said");
    assert.equal(state("echo/listen").pid, echo, "a failed install restarts nothing");
    assert.equal(state("voice/listen").pid, voice);
    assert.ok(!lines.some((line) => line.startsWith("echo/listen: echo moved")));
  } finally {
    await host.stop();
  }
});

test("4.4 · After the host's own code moves, the host stops its services and exits with code 3", async (t) => {
  const { home } = fixtureHome(t);
  setServiceOn("voice/listen", true, home);
  let version = "before";
  const exits: number[] = [];
  const clock = handClock();
  const lines: string[] = [];
  const host = startHost({ home, clock, log: (line) => lines.push(line), ownCode: () => version, exit: (code) => { exits.push(code); } });
  try {
    await waitUntil(() => lines.some((line) => line.startsWith("voice/listen: listening in ")), 20_000, "the listener's first line");
    await clock.move(PULL_MS);
    await waitUntil(() => lines.some((line) => line.startsWith("service host: the factory was not updated")), 20_000, "a pull turn");
    assert.deepEqual(exits, [], "the host keeps running while its code has not moved");

    version = "after";
    await clock.move(PULL_MS);
    await waitUntil(() => exits.length > 0, 20_000, "the host to exit");
    assert.deepEqual(exits, [RESTART]);
    assert.equal(RESTART, 3);
    assert.ok(lines.includes("voice/listen: stopped"), "every service was stopped before it exited");
    assert.ok(lines.includes("service host: its own code moved (before to after); stopping every service and exiting 3, to start again on the new code"));
  } finally {
    await host.stop();
  }
});

interface Arranged {
  readonly beforeStart?: (at: { home: string; checkout: string }) => void;
  readonly heard?: (line: string) => void;
}

async function checkoutHost(t: TestContext, { beforeStart, heard }: Arranged = {}) {
  const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), "storytree-service-host-checkout-")));
  t.after(() => removeTemp(home));
  const voice = (said: string) => plugin("my-voice", "listen", listening(said));
  const echo = (said: string) => plugin("my-echo", "listen", listening(said));
  const repo = factoryRepo(t, { ...voice("voice computer"), ...echo("echo computer") }, home);
  const checkout = path.join(home, "checkout");
  const hostDir = path.join(checkout, "packages", "host");
  const commit = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
      writeFileSync(path.join(checkout, file), text);
    }
    git(checkout, "add", "-A");
    git(checkout, "commit", "-q", "-m", "a change");
  };
  const inCheckout = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([file, text]) => [`factory/${file}`, text]));
  execFileSync("git", ["init", "-q", "-b", "main", checkout]);
  commit({
    "package.json": JSON.stringify({ name: "storytree" }),
    "packages/host/package.json": JSON.stringify({ name: "host" }),
    ...inCheckout({ ...voice("voice checkout"), ...plugin("my-quiet", "listen", listening("quiet checkout")) }),
  });
  setFactory(repo.clone, home);
  for (const part of ["voice", "echo", "quiet"]) {
    setPartOff(part, true, home, `my-${part}`);
    setServiceOn(`${part}/listen`, true, home);
  }

  beforeStart?.({ home, checkout });

  const clock = handClock();
  let cadences = 0;
  const counted = { now: clock.now, after: (ms: number, fire: () => void) => { if (ms === PULL_MS) cadences += 1; return clock.after(ms, fire); } };
  const lines: string[] = [];
  const host = startHost({ home, hostDir, clock: counted, log: (line) => { lines.push(line); heard?.(line); }, install: async () => {}, ownCode: () => "fixed" });
  const pid = (id: string) => host.supervisor.states().find((one) => one.id === id)?.pid;
  const pids = (...ids: string[]) => ids.map((id) => pid(`${id}/listen`));
  const said = (id: string, from = 0) => waitUntil(() => lines.slice(from).find((line) => line.startsWith(`${id}/listen: `) && / as pid \d+$/.test(line)), 20_000, `${id}/listen's line`);
  const nextCadence = async (): Promise<number> => {
    const mark = lines.length;
    const before = cadences;
    await clock.move(PULL_MS);
    await waitUntil(() => cadences > before, 20_000, "the cadence to finish");
    return mark;
  };
  const hostSaid = (from: number) => lines.slice(from).filter((line) => line.startsWith("service host: "));
  const restarted = (from: number) => lines.slice(from).filter((line) => line.endsWith(": its code moved; starting it on the new code"));
  const alone = (id: string) => [`${id}/listen: its code moved; starting it on the new code`];
  const movedInCheckout = (name: string) => `service host: the checkout's factory plugins moved: ${name}`;
  try {
    assert.match(await said("voice"), /^voice\/listen: voice checkout as pid /);
    await said("echo");
    await said("quiet");
  } catch (error) {
    await host.stop();
    throw error;
  }
  return { home, repo, checkout, hostDir, host, lines, clock, cadences: () => cadences, voice, echo, commit, inCheckout, pids, said, nextCadence, hostSaid, restarted, alone, movedInCheckout };
}

test("4.5 · After the storytree checkout moves, only the services whose plugin folder in its own factory/ changed restart", async (t) => {
  const { repo, checkout, host, voice, echo, commit, inCheckout, pids, said, nextCadence, hostSaid, restarted, alone, movedInCheckout } = await checkoutHost(t);
  try {
    let held = pids("voice", "quiet");
    repo.push({ ...voice("voice computer newer"), ...echo("echo computer newer") }, "both move on this computer");
    let mark = await nextCadence();
    assert.match(await said("echo", mark), /^echo\/listen: echo computer newer as pid /);
    assert.deepEqual(pids("voice", "quiet"), held, "a move of this computer's clone restarts no service loaded from the checkout");
    assert.deepEqual(restarted(mark), alone("echo"));

    held = pids("echo", "quiet");
    commit({ "README.md": "moved\n", ...inCheckout(voice("voice checkout two")) });
    mark = await nextCadence();
    assert.match(await said("voice", mark), /^voice\/listen: voice checkout two as pid /);
    assert.deepEqual(pids("echo", "quiet"), held, "only the changed plugin's service restarts");
    assert.deepEqual(restarted(mark), alone("voice"));
    assert.deepEqual(hostSaid(mark), [movedInCheckout("my-voice")]);

    held = pids("echo", "quiet");
    rmSync(path.join(checkout, "factory", "plugins", "my-voice"), { recursive: true });
    commit({});
    mark = await nextCadence();
    assert.match(await said("voice", mark), /^voice\/listen: voice computer newer as pid /, "the checkout's copy gone, the service restarts on this computer's");
    assert.deepEqual(pids("echo", "quiet"), held);
    assert.deepEqual(restarted(mark), alone("voice"));
    assert.deepEqual(hostSaid(mark), [movedInCheckout("my-voice")]);

    held = pids("voice", "quiet");
    commit(inCheckout(echo("echo checkout")));
    mark = await nextCadence();
    assert.match(await said("echo", mark), /^echo\/listen: echo checkout as pid /, "a plugin added to the checkout takes over from this computer's");
    assert.deepEqual(pids("voice", "quiet"), held);
    assert.deepEqual(restarted(mark), alone("echo"));
    assert.deepEqual(hostSaid(mark), [movedInCheckout("my-echo")]);
  } finally {
    await host.stop();
  }
});

test("4.5 · When the services cannot be read again after a move, every service keeps running, the host says so, and the next cadence restarts the moved service on its new code", async (t) => {
  const { hostDir, host, voice, commit, inCheckout, pids, said, nextCadence, hostSaid, restarted, alone, movedInCheckout } = await checkoutHost(t);
  try {
    const manifest = path.join(hostDir, "package.json");
    const readable = readFileSync(manifest, "utf8");
    let held = pids("voice", "echo", "quiet");
    commit(inCheckout(voice("voice checkout two")));
    writeFileSync(manifest, "{ not json");
    let mark = await nextCadence();
    assert.deepEqual(pids("voice", "echo", "quiet"), held, "every service keeps running");
    assert.deepEqual(restarted(mark), []);
    const [moved, unread, ...more] = hostSaid(mark);
    assert.equal(moved, movedInCheckout("my-voice"));
    assert.match(unread ?? "", /^service host: the services could not be read again after the move, so every service keeps its code from before until a later check reads them: /);
    assert.deepEqual(more, []);

    writeFileSync(manifest, readable);
    held = pids("echo", "quiet");
    mark = await nextCadence();
    assert.match(await said("voice", mark), /^voice\/listen: voice checkout two as pid /, "with no further commit");
    assert.deepEqual(pids("echo", "quiet"), held);
    assert.deepEqual(restarted(mark), alone("voice"));
  } finally {
    await host.stop();
  }
});

test("4.5 · A cadence at which Git cannot be read in the checkout restarts nothing, and a later change is still followed", async (t) => {
  const { home, checkout, host, voice, commit, inCheckout, pids, said, nextCadence, hostSaid, restarted, alone, movedInCheckout } = await checkoutHost(t);
  try {
    const repository = path.join(checkout, ".git");
    const aside = path.join(home, "git-aside");
    let held = pids("voice", "echo", "quiet");
    renameSync(repository, aside);
    let mark = await nextCadence();
    assert.deepEqual(pids("voice", "echo", "quiet"), held);
    assert.deepEqual(restarted(mark), []);

    renameSync(aside, repository);
    commit(inCheckout(voice("voice checkout two")));
    held = pids("echo", "quiet");
    mark = await nextCadence();
    assert.match(await said("voice", mark), /^voice\/listen: voice checkout two as pid /);
    assert.deepEqual(pids("echo", "quiet"), held);
    assert.deepEqual(restarted(mark), alone("voice"));
    assert.deepEqual(hostSaid(mark), [movedInCheckout("my-voice")]);
  } finally {
    await host.stop();
  }
});

test("4.5 · Git unreadable as the host starts, the first reading of the checkout once it can be read restarts nothing, and a later change is followed", async (t) => {
  let restore = () => {};
  const beforeStart = ({ home, checkout }: { home: string; checkout: string }) => {
    const repository = path.join(checkout, ".git");
    const aside = path.join(home, "git-aside");
    renameSync(repository, aside);
    restore = () => renameSync(aside, repository);
  };
  const { host, voice, commit, inCheckout, pids, said, nextCadence, hostSaid, restarted, alone, movedInCheckout } = await checkoutHost(t, { beforeStart });
  try {
    let held = pids("voice", "echo", "quiet");
    restore();
    let mark = await nextCadence();
    assert.deepEqual(pids("voice", "echo", "quiet"), held);
    assert.deepEqual(restarted(mark), []);
    assert.deepEqual(hostSaid(mark), []);

    commit(inCheckout(voice("voice checkout two")));
    held = pids("echo", "quiet");
    mark = await nextCadence();
    assert.match(await said("voice", mark), /^voice\/listen: voice checkout two as pid /);
    assert.deepEqual(pids("echo", "quiet"), held);
    assert.deepEqual(restarted(mark), alone("voice"));
    assert.deepEqual(hostSaid(mark), [movedInCheckout("my-voice")]);
  } finally {
    await host.stop();
  }
});

test("4.5 · A cadence that fails after the services are read again says why, and the next cadence still comes and restarts the moved service", async (t) => {
  let breakSettings: (() => void) | undefined;
  const beforeStart = ({ home }: { home: string }) => void setPartOff("ghost", true, home, "my-ghost");
  const heard = (line: string) => { if (line.startsWith("service host: ghost hosts no services: ")) breakSettings?.(); };
  const { home, host, voice, commit, inCheckout, pids, said, nextCadence, hostSaid, restarted, alone } = await checkoutHost(t, { beforeStart, heard });
  try {
    const settings = path.join(home, "settings.json");
    const readable = readFileSync(settings, "utf8");
    let held = pids("voice", "echo", "quiet");
    commit(inCheckout(voice("voice checkout two")));
    breakSettings = () => writeFileSync(settings, "{ not json");
    let mark = await nextCadence();
    assert.deepEqual(pids("voice", "echo", "quiet"), held);
    assert.deepEqual(restarted(mark), []);
    assert.match(hostSaid(mark).at(-1) ?? "", /^service host: the services whose code moved were not restarted: Invalid settings file /);

    breakSettings = undefined;
    writeFileSync(settings, readable);
    held = pids("echo", "quiet");
    mark = await nextCadence();
    assert.match(await said("voice", mark), /^voice\/listen: voice checkout two as pid /);
    assert.deepEqual(pids("echo", "quiet"), held);
    assert.deepEqual(restarted(mark), alone("voice"));
  } finally {
    await host.stop();
  }
});

test("4.5 · A host stopped while it restarts moved services arms no further cadence, says nothing more, and its last status says stopped", async (t) => {
  const open = () => process.getActiveResourcesInfo().filter((kind) => kind === "ProcessWrap" || kind === "PipeWrap").length;
  const idle = open();
  let stopHost: (() => void) | undefined;
  let stopping: Promise<void> | undefined;
  const beforeStart = ({ home }: { home: string }) => void setPartOff("ghost", true, home, "my-ghost");
  const heard = (line: string) => { if (line === "service host: the checkout's factory plugins moved: my-voice") stopHost?.(); };
  const { home, host, lines, clock, cadences, voice, commit, inCheckout, hostSaid, restarted, movedInCheckout } = await checkoutHost(t, { beforeStart, heard });
  try {
    stopHost = () => { stopping = host.stop(); };
    commit(inCheckout(voice("voice checkout two")));
    const mark = lines.length;
    const armed = cadences();
    await clock.move(PULL_MS);
    await waitUntil(() => stopping !== undefined, 20_000, "the host to be stopped as it says what moved");
    await stopping;
    await waitUntil(() => open() <= idle, 20_000, "every child, the one reading the services again included, to end");
    assert.equal(cadences(), armed, "no further cadence");
    assert.equal(readStatus(home)?.stopped, true);
    assert.deepEqual(hostSaid(mark), [movedInCheckout("my-voice")]);
    assert.deepEqual(restarted(mark), []);
  } finally {
    await host.stop();
  }
});
