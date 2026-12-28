import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { removeTemp } from "../testing.mjs";

export function leaseHome(t, url = process.env.STORYTREE_TEST_PG_URL) {
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const home = mkdtempSync(path.join(tmpdir(), "lease-home-"));
  t.after(() => removeTemp(home));
  const address = new URL(url);
  const PGPASSWORD = decodeURIComponent(address.password);
  address.password = "";
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: address.href } }));
  return { STORYTREE_HOME: home, PGPASSWORD };
}
