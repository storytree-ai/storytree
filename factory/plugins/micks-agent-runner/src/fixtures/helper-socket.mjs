import { spawn } from "node:child_process";
import { mkdir, symlink } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";

export const HELPED = ["ghs", "hP4sW8nD2kV6yQ9bM3cT7xL1jR5gF0aZ4eUi"].join("_");
export const HELPED_NAME = "storytree-automation-box";

const bound = AbortSignal.timeout.bind(AbortSignal);

export const ask = (socket) => text(createConnection({ path: socket, signal: bound(10_000) }));

export function run(command, args, { input = "", ...options } = {}) {
  return new Promise((done) => {
    const child = spawn(command, args, { ...options, timeout: 20_000, killSignal: "SIGKILL" });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status, signal) => { done({ status, signal, stdout, stderr }); });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

const listen = (server, path) => new Promise((done, fail) => {
  server.once("error", fail);
  server.listen(path, done);
});

const helperSocket = async (home) => {
  const folder = join(home, ".storytree", "github-app");
  await mkdir(folder, { recursive: true });
  return join(folder, "helper.sock");
};

export async function standInHelper(t, home, { reply = { token: HELPED, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString(), name: HELPED_NAME }, afterMs = 0, linkedFrom } = {}) {
  const path = await helperSocket(home);
  const socket = linkedFrom ? join(linkedFrom, "token.sock") : path;
  const open = new Set();
  const timers = new Set();
  let reached;
  const connected = new Promise((done) => { reached = done; });
  const server = createServer((connection) => {
    reached();
    open.add(connection);
    connection.on("error", () => {});
    connection.on("close", () => open.delete(connection));
    if (reply === "silence") return;
    timers.add(setTimeout(() => connection.end(reply === "nothing" ? "" : `${JSON.stringify(reply)}\n`), afterMs));
  });
  await listen(server, socket);
  if (linkedFrom) await symlink(socket, path);
  t.after(() => {
    for (const timer of timers) clearTimeout(timer);
    for (const connection of open) connection.destroy();
    server.close();
  });
  return { connected };
}

export async function linkToNothing(home) {
  await symlink(join(home, "no-such-folder", "token.sock"), await helperSocket(home));
}

export async function deadSocket(home) {
  const path = await helperSocket(home);
  const program = `require("node:net").createServer().listen(process.argv[1], () => process.kill(process.pid, "SIGKILL"));`;
  const { signal, stderr } = await run(process.execPath, ["-e", program, path], { env: {} });
  if (signal !== "SIGKILL") throw new Error(`no dead socket was left at ${path}: ${stderr}`);
}
