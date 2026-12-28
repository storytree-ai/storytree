import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

import { removeTemp } from "@storytree/test-waits";

const empty = mkdtempSync(join(tmpdir(), "qa-no-host-factory-"));
const ambient = process.env.STORYTREE_FACTORY;
process.env.STORYTREE_FACTORY = empty;
after(async () => {
  if (ambient === undefined) delete process.env.STORYTREE_FACTORY;
  else process.env.STORYTREE_FACTORY = ambient;
  await removeTemp(empty);
});
