import net from "node:net";

export async function stallingLibrary(t, url, stalls = Infinity, onStalledQuery) {
  const upstream = new URL(url);
  const sockets = new Set();
  let accepted = 0;
  const proxy = net.createServer((client) => {
    accepted += 1;
    const server = net.connect(Number(upstream.port), upstream.hostname);
    for (const socket of [client, server]) {
      sockets.add(socket);
      socket.on("error", () => {});
    }
    client.pipe(server);
    client.on("close", () => server.destroy());
    if (accepted > stalls) {
      server.pipe(client);
      return;
    }
    let opened = false;
    let pending = Buffer.alloc(0);
    let told = false;
    client.on("data", () => {
      if (!opened || told) return;
      told = true;
      onStalledQuery?.();
    });
    server.on("data", (chunk) => {
      if (opened) return;
      pending = Buffer.concat([pending, chunk]);
      let at = 0;
      while (!opened && pending.length >= at + 5 && pending.length >= at + 1 + pending.readUInt32BE(at + 1)) {
        opened = pending[at] === "Z".charCodeAt(0);
        at += 1 + pending.readUInt32BE(at + 1);
      }
      client.write(pending.subarray(0, at));
      pending = pending.subarray(at);
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    proxy.close();
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const address = new URL(url);
  address.password = "";
  address.hostname = "127.0.0.1";
  address.port = String(proxy.address().port);
  return { address: address.href, password: decodeURIComponent(upstream.password), connections: () => accepted };
}
