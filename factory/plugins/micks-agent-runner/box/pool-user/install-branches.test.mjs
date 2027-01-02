import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";

import { NEW_CLAUDE_TOKEN, OWNER, OWNER_SECRET, POOL_USER, PRIVATE_KEY, PUBLIC_KEY, sandbox } from "./fixtures/pool-user-system.mjs";

const skip = process.platform !== "linux" && "platform:linux: box/pool-user/install.sh is the Mint box's bash script";
const listed = (calls) => calls.map((call) => call.words.join(" ")).join("\n");

function succeeded(done, what) {
  assert.equal(done.status, 0, `${what}: ${done.stderr}\n${done.stdout}`);
  assert.equal(done.error, undefined, `${what}: the command started`);
}

function noSecrets(done) {
  const exposed = `${done.stdout}\n${done.stderr}\n${listed(done.calls)}`;
  const publicIdentity = PUBLIC_KEY.split(/\s+/).slice(0, 2).join(" ");
  for (const [label, secret] of [["owner credential", OWNER_SECRET], ["Claude token", NEW_CLAUDE_TOKEN], ["private key", PRIVATE_KEY], ["public key", PUBLIC_KEY], ["public key type and body", publicIdentity], ["public key body", publicIdentity.split(" ")[1]]]) assert.equal(exposed.includes(secret), false, `output and argv omit the ${label}`);
  for (const call of done.calls) {
    for (const word of call.words) {
      for (const match of word.matchAll(/\bPASSWORD\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;]+))/gi)) {
        const value = match[1] ?? match[2] ?? match[3];
        assert.ok(value.startsWith("$"), "no literal password reaches command arguments");
      }
    }
  }
}

test("40.1 · an unrecognized successful PostgreSQL prerequisite result is refused before any mutation", { skip }, async (t) => {
  const box = await sandbox(t, { postgresProbeResult: "t|unexpected" });
  const before = await box.snapshot();
  const done = await box.run(["--apply"]);
  assert.notEqual(done.status, 0, `the unrecognized prerequisite result is not accepted: ${done.stdout}`);
  assert.match(done.stderr, /PostgreSQL prerequisite result is not recognized/);
  assert.ok(JSON.stringify(await box.snapshot()) === JSON.stringify(before), "the unrecognized result is refused before setup changes any fixture file");
  const probes = done.calls.filter((call) => basename(call.words[0]) === "psql");
  assert.equal(probes.length, 1, `exactly one read-only PostgreSQL query ran: ${listed(done.calls)}`);
  assert.ok(done.calls.every((call) => basename(call.words[0]) === "psql" || (basename(call.words[0]) === "runuser" && call.words.includes("psql"))), `no setup mutation ran beside the probe: ${listed(done.calls)}`);
  const probe = probes[0];
  assert.equal(basename(probe.words[0]), "psql");
  assert.equal(probe.runAs, OWNER);
  assert.match(probe.words.join(" "), /rolsuper/);
  assert.match(probe.words.join(" "), /storytree_library/);
});

test("40.2 · --upload-deploy-keys dry run without an existing pool user reviews the fallback home's keys and performs no account or upload mutation", { skip }, async (t) => {
  const box = await sandbox(t, { requireRegisteredKeys: true });
  const done = await box.dry(["--upload-deploy-keys"]);
  succeeded(done, "deploy-key upload dry run without a pool account");
  assert.equal(done.unchanged, true, "the fallback-home dry run changes no fixture file");
  assert.equal(done.calls.length, 6, `only six read-only deploy-key list requests ran: ${listed(done.calls)}`);
  for (const call of done.calls) {
    assert.equal(basename(call.words[0]), "gh");
    assert.deepEqual(call.words.slice(1, 4), ["repo", "deploy-key", "list"]);
  }
  const keys = ["storytree_deploy", "website_deploy", "docflow_deploy", "little_forest_deploy", "storytree-bench-slopcode_deploy", "factory_deploy"];
  assert.equal((done.stdout.match(/gh repo deploy-key add/g) ?? []).length, 6, "the reviewed plan contains all six registrations");
  for (const key of keys) assert.ok(done.stdout.includes(`/home/${POOL_USER}/.ssh/${key}.pub`), `${key} uses the fallback pool home`);
  assert.equal(done.stdout.includes(`${box.poolHome}/.ssh/`), false, "the nonexistent account's temporary fixture home is not treated as an existing home");
});

test("40.3 · rerun collapses duplicate storytree_agents sign-ins in both pgpass files while preserving unrelated entries", { skip }, async (t) => {
  const box = await sandbox(t);
  succeeded(await box.run(["--apply"]), "setup before unrelated sign-ins are added");
  const password = (await readFile(join(box.poolHome, ".storytree", "library-host", "postgres-password"), "utf8")).trim();
  const standard = join(box.poolHome, ".pgpass");
  const libraryHost = join(box.poolHome, ".storytree", "library-host", "pgpass");
  const before = "database.example.invalid:6543:owner:owner_sign_in:keep-this-credential\n127.0.0.1:5432:*:storytree_agents:stale-pool-sign-in\n127.0.0.1:5432:*:storytree_agents:stale-pool-sign-in-duplicate\n";
  const after = "database.example.invalid:6543:other:other_sign_in:keep-this-too\n";
  for (const file of [standard, libraryHost]) await writeFile(file, `${before}${after}`);
  const done = await box.run(["--apply"]);
  succeeded(done, "rerun over unrelated database sign-ins");
  for (const file of [standard, libraryHost]) {
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    assert.equal(lines[0], before.trim().split("\n")[0], "the first unrelated sign-in survives verbatim");
    assert.equal(lines.at(-1), after.trim(), "the last unrelated sign-in survives verbatim");
    const poolEntries = lines.filter((line) => line.split(":")[3] === "storytree_agents");
    assert.equal(poolEntries.length, 1, "only one pool sign-in remains");
    assert.equal(poolEntries[0].split(":").at(-1), password, "the pool sign-in uses the generated password");
    assert.equal(lines.some((line) => line.includes("stale-pool-sign-in")), false, "both stale pool sign-ins are removed");
    assert.equal(statSync(file).mode & 0o777, 0o600, "the merged pgpass stays private");
  }
  noSecrets(done);
});
