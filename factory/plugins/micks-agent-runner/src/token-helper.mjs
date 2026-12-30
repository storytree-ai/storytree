import { chmodSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { lasting, requestToken } from "./app-token.mjs";

export function serveTokens({ folder, socket, now = Date.now, fetch = globalThis.fetch }) {
  let held;
  let making;
  const current = () => {
    if (held && lasting(held.expiresAt, now())) return held;
    making ??= requestToken(folder, { now, fetch })
      .then((made) => (held = made))
      .finally(() => { making = undefined; });
    return making;
  };
  const server = createServer(async (connection) => {
    connection.on("error", () => {});
    let reply;
    try { reply = await current(); }
    catch (error) { reply = { error: error.message }; }
    connection.end(`${JSON.stringify(reply)}\n`, () => connection.destroy());
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(socket, () => {
      chmodSync(socket, 0o660);
      done(server);
    });
  });
}

async function main([folder, socket]) {
  if (!folder || !socket) {
    console.error("usage: token-helper.mjs <App folder> <socket>");
    process.exitCode = 2;
    return;
  }
  try { await serveTokens({ folder, socket }); }
  catch (error) {
    console.error(`token-helper: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
