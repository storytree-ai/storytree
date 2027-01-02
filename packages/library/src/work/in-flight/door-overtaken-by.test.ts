import assert from "node:assert/strict";
import { connect as connectSocket, createServer, type AddressInfo, type Socket } from "node:net";
import { test } from "node:test";

import { connect, type Library } from "../../index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";

const WORK = { objective: "Build it", body: "Red then green" };
const part = (increment: string, noLongerHolds: string) => ({ increment, extent: "part" as const, noLongerHolds });
const whole = (increment: string, noLongerHolds: string) => ({ increment, extent: "whole" as const, noLongerHolds });

async function withCountedLibrary(body: (library: Library, received: () => number, asks: () => number) => Promise<void>): Promise<void> {
  const upstream = new URL(testServerUrl());
  let received = 0;
  let asks = 0;
  const sockets = new Set<Socket>();
  const proxy = createServer((client) => {
    const server = connectSocket(Number(upstream.port || 5432), upstream.hostname);
    for (const socket of [client, server]) sockets.add(socket);
    let unread = Buffer.alloc(0);
    server.on("data", (chunk: Buffer) => {
      received += chunk.length;
      unread = Buffer.concat([unread, chunk]);
      while (unread.length >= 5 && unread.length >= 1 + unread.readUInt32BE(1)) {
        if (unread[0] === "Z".charCodeAt(0)) asks += 1;
        unread = unread.subarray(1 + unread.readUInt32BE(1));
      }
    });
    client.pipe(server).pipe(client);
    const done = () => {
      for (const socket of [client, server]) { socket.destroy(); sockets.delete(socket); }
    };
    for (const socket of [client, server]) socket.on("close", done).on("error", done);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const url = new URL(upstream.href);
  url.hostname = "127.0.0.1";
  url.port = String((proxy.address() as AddressInfo).port);
  const name = uniqueProjectName();
  try {
    const storytree = await connect({ url: url.href });
    try { await body(await storytree.openProject(name), () => received, () => asks); }
    finally { await storytree.close(); }
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await dropTestDatabases([`storytree_${name}`]);
  }
}

test("7.21 overtakenBy gives each asked increment every landed increment overtaking it, from any arc, with id, title, day landed, extent and line, oldest landing first, none for work not landed or corrected away, in one ask that stays small as closed history grows", async (t) => {
  await withCountedLibrary(async (library, received, asks) => {
    const arc = (title: string) => library.createArc({ title, intent: "Grow the forest", endState: "It grows" });
    const [first, second, third] = [await arc("Round four"), await arc("Round five"), await arc("Round six")];
    const older = (title: string) => library.addIncrement({ arc: first.id, title, ...WORK, outcome: { disposition: "landed", pr: "#1", date: "2026-11-01" } });
    const [stream, land, rain, quiet, other] = [await older("Stream"), await older("Land shaping"), await older("Rain"), await older("Desert"), await older("Rabbits")];

    const late = await library.addIncrement({ arc: second.id, title: "Strip the stream", ...WORK, overtakes: [whole(stream.id, "There is no stream"), part(land.id, "Land is not shaped"), whole(other.id, "No rabbits")] });
    const early = await library.addIncrement({ arc: third.id, title: "Shallow stream", ...WORK, overtakes: [part(stream.id, "The stream no longer floods")] });
    await library.closeIncrement(late.id, { disposition: "landed", pr: "#6", date: "2026-11-05" });
    await library.closeIncrement(early.id, { disposition: "landed", pr: "#5", date: "2026-11-02" });
    const born = await library.addIncrement({ arc: third.id, title: "Dry bed", ...WORK, overtakes: [part(stream.id, "No bed either")], outcome: { disposition: "landed", pr: "#7", date: "2026-11-09" } });

    const planned = (title: string) => library.addIncrement({ arc: second.id, title, ...WORK, overtakes: [whole(stream.id, "Not yet"), whole(rain.id, "Not yet")] });
    await planned("Still open");
    await library.closeIncrement((await planned("Failed")).id, { disposition: "failed", note: "It did not work" });
    await library.closeIncrement((await planned("Withdrawn")).id, { disposition: "withdrawn", note: "Not wanted" });
    const reverted = await planned("Reverted");
    await library.closeIncrement(reverted.id, { disposition: "landed", pr: "#8", date: "2026-11-03" });
    await library.correctIncrementClosure(reverted.id, { disposition: "failed", note: "Reverted" }, "It was reverted");

    const asked = [stream.id, land.id, rain.id, quiet.id];
    const ofStream = [
      { id: early.id, title: "Shallow stream", date: "2026-11-02", extent: "part", noLongerHolds: "The stream no longer floods" },
      { id: late.id, title: "Strip the stream", date: "2026-11-05", extent: "whole", noLongerHolds: "There is no stream" },
      { id: born.id, title: "Dry bed", date: "2026-11-09", extent: "part", noLongerHolds: "No bed either" },
    ];
    const ofLand = [{ id: late.id, title: "Strip the stream", date: "2026-11-05", extent: "part", noLongerHolds: "Land is not shaped" }];
    const check = async (): Promise<void> => {
      const found = await library.overtakenBy(asked);
      assert.deepEqual([...found.keys()].sort(), [stream.id, land.id].sort(), "only what was asked about and overtaken");
      assert.deepEqual(found.get(stream.id), ofStream);
      assert.deepEqual(found.get(land.id), ofLand);
    };
    await check();

    const measure = async (read: () => Promise<unknown>) => {
      const [bytes, round] = [received(), asks()];
      await read();
      return { bytes: received() - bytes, asks: asks() - round };
    };
    const small = await measure(() => library.overtakenBy(asked));
    assert.equal(small.asks, 1, `one ask for ${asked.length} increments`);

    await withTestClient(async (client) => {
      await client.query(
        `INSERT INTO record (id, type, version, fields, created_at, updated_at)
         SELECT 'old-' || g, 'increment', 4,
           jsonb_build_object('arc', $1::text, 'status', 'closed', 'title', 'Old work', 'objective', repeat('o', 1000),
             'body', repeat('b', 8000), 'outcome', jsonb_build_object('disposition', 'landed', 'date', '2026-10-01', 'note', repeat('n', 4000)))
           || CASE WHEN g % 2 = 0 THEN jsonb_build_object('overtakes', jsonb_build_array(jsonb_build_object('increment', 'old-' || (g - 1), 'extent', 'part', 'noLongerHolds', repeat('l', 4000)))) ELSE '{}'::jsonb END,
           now(), now()
         FROM generate_series(1, 700) g`,
        [first.id],
      );
    }, `storytree_${library.name}`);

    const large = await measure(() => library.overtakenBy(asked));
    t.diagnostic(`overtakenBy: few=${small.bytes} bytes; many=${large.bytes} bytes`);
    assert.equal(large.asks, 1, "still one ask");
    assert.ok(large.bytes <= small.bytes + 64 * 1024, `grew from ${small.bytes} to ${large.bytes} bytes`);
    await check();
  });
});
