import { randomBytes } from "node:crypto";
import { hostname } from "node:os";

import { connect } from "@storytree/library";
import { leasesPool } from "@storytree/leases";
import { setLibrary } from "@storytree/project-and-caller";

export const newKey = () => `engine-slots-${randomBytes(6).toString("hex")}`;

export function leaseOpener(t, { url = process.env.STORYTREE_TEST_PG_URL } = {}) {
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  return async () => {
    const server = await connect({ url });
    t.after(() => server.close().catch(() => undefined));
    return { db: await leasesPool(server), close: () => server.close() };
  };
}

const refused = () => Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" });

export const unreachableLibrary = async () => { throw refused(); };

export const unreachableLeases = async () => ({
  db: { connect: async () => { throw refused(); }, query: async () => { throw refused(); } },
  close: async () => {},
});

export async function ticketsOf(leases, key) {
  const { db, close } = await leases();
  try { return (await db.query("SELECT pid FROM lease_tickets WHERE key = $1 ORDER BY ticket", [key])).rows.map((row) => row.pid); }
  finally { await close(); }
}

export function storytreeHomeOnTestLibrary(t, home, { url = process.env.STORYTREE_TEST_PG_URL } = {}) {
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const address = new URL(url);
  const saved = { STORYTREE_HOME: process.env.STORYTREE_HOME, PGPASSWORD: process.env.PGPASSWORD };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.STORYTREE_HOME = home;
  process.env.PGPASSWORD = decodeURIComponent(address.password);
  address.password = "";
  setLibrary(["postgres", address.href], home);
}

export async function queuedRuns(t, home, count, { url = process.env.STORYTREE_TEST_PG_URL } = {}) {
  const server = await connect({ url });
  const db = await leasesPool(server);
  const key = `heavy-runs:${hostname()}:${home}`;
  t.after(async () => {
    await db.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
    await server.close();
  });
  for (let at = 0; at < count; at += 1) await db.query("INSERT INTO lease_tickets (key, reason, machine, pid) VALUES ($1, '{}', $2, $3)", [key, hostname(), process.pid]);
  return { leave: () => db.query("DELETE FROM lease_tickets WHERE ticket = (SELECT max(ticket) FROM lease_tickets WHERE key = $1)", [key]) };
}
