import { spawn } from "node:child_process";
import { mkdir, symlink } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";

export const HELPED = ["ghs", "hP4sW8nD2kV6yQ9bM3cT7xL1jR5gF0aZ4eUi"].join("_");
export const HELPED_NAME = "storytree-automation-box";

export function ask(socket, limitMs = 10_000) {
  return new Promise((done, fail) => {
    const client = createConnection(socket);
    let text = "";
    const bound = setTimeout(() => {
      client.destroy();
      fail(new Error(`no answer closed within ${limitMs} ms: ${JSON.stringify(text)}`));
    }, limitMs);
    client.setEncoding("utf8");
    client.on("data", (chunk) => { text += chunk; });
    client.on("error", (error) => { clearTimeout(bound); fail(error); });
    client.on("end", () => { clearTimeout(bound); done(text); });
  });
}

export function run(command, args, { input = "", limitMs = 20_000, ...options } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, options);
    let stdout = "", stderr = "";
    const bound = setTimeout(() => child.kill("SIGKILL"), limitMs);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", fail);
    child.on("close", (status, signal) => { clearTimeout(bound); done({ status, signal, stdout, stderr }); });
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
