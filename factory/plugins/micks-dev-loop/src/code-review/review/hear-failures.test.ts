import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { standInFactory } from "../testing/hear-factory.js";
import { hear } from "../testing/hear-verb.js";
import { answersVersion, BESIDE_THE_SANDBOX, failedRun, filesUnder, hearing, newIncrement, ofRun, ON_THE_BOX, PG, processes, type Proc, refusal, refusedRun, ROOT, RUNNER, scratch, shims, under, withEnv } from "../testing/hear-world.js";

test("15.103 · a `quality hear` run whose door exits before it listens fails, saying the voice door did not start with what it printed, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  writeFileSync(join(factory, "plugins", "voice", "src", "bins", "voice.ts"), `process.stdout.write("HEAR-DOOR-PRINTED\\n");\nprocess.stderr.write("HEAR-DOOR-COMPLAINED\\n");\nprocess.exit(1);\n`);

  const said = await failedRun(factory);

  assert.match(said, /voice door did not start/);
  assert.ok(said.includes("HEAR-DOOR-PRINTED") && said.includes("HEAR-DOOR-COMPLAINED"), `what it printed is said: ${said}`);
});

test("15.103 · a `quality hear` run whose door dies part way fails, saying the door ended before answering that step, with the step before answered and saved, and leaves no process and no temp file", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  const { env, mark, temp } = await hearing(factory);
  const { increment, pictures } = newIncrement();

  await withEnv(env, () => assert.rejects(hear({ increment, ask: JSON.stringify([{ tool: "who" }, { tool: "die" }, { tool: "who" }]) }, ROOT), /door ended[^\n]*before answering step 2\b/));
  const saved = readdirSync(pictures).map((name) => JSON.parse(readFileSync(join(pictures, name), "utf8")) as { factory: string });
  assert.deepEqual(saved.map((answer) => answer.factory), [factory], "the step before was answered");

  await waitUntil(() => ofRun(mark, factory).length === 0, 20_000, "every process of the failed run to end");
  assert.deepEqual(filesUnder(temp), []);
});

test("15.103 · a `quality hear` run killed while its door answers leaves no process of the sandbox, no copy and no temp file", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  const { env, mark, temp } = await hearing(factory);
  const { increment } = newIncrement();
  const asked = join(scratch("hear-ask-"), "run.json");
  writeFileSync(asked, JSON.stringify({ input: { increment, ask: JSON.stringify([{ tool: "hang" }]) }, folder: ROOT }));

  const running = await withEnv(env, async () => spawn("setpriv", ["--pdeathsig", "KILL", process.execPath, "--import", import.meta.resolve("tsx"), RUNNER, asked], { cwd: ROOT, env: { ...process.env }, stdio: ["ignore", "ignore", "pipe"] }));
  let errors = "";
  running.stderr.on("data", (chunk) => { errors += String(chunk); });
  let seen: Proc[] = [];
  try {
    const hanging = await waitUntil(() => {
      if (running.exitCode !== null) throw new Error(`the run ended before its door was asked:\n${errors}`);
      return under(running.pid!).find(({ argv }) => argv.startsWith("hear-hang "));
    }, 90_000, "the door to be asked its step");
    const copies = hanging.argv.slice("hear-hang ".length).split(",").filter((folder) => folder !== "");
    seen = [...new Map([...under(running.pid!), ...ofRun(mark, factory)].map((one) => [one.pid, one])).values()];
    assert.ok(seen.some(({ argv }) => /postgres/.test(argv)), `the run holds a copy in a postgres of its own: ${seen.map(({ argv }) => argv).join("\n")}`);

    running.kill("SIGKILL");

    const alive = () => {
      const now = processes();
      return seen.filter((was) => now.some((one) => one.pid === was.pid && one.born === was.born && one.state !== "Z"));
    };
    await waitUntil(() => alive().length === 0 && ofRun(mark, factory).length === 0, 20_000, "every process of the killed run to end");
    assert.ok(copies.length > 0, "the door found the data folder of the copy it read");
    assert.deepEqual(copies.filter((folder) => existsSync(folder)), [], "no copy is left");
    assert.deepEqual(filesUnder(temp), []);
  } finally {
    running.kill("SIGKILL");
    for (const { pid, born } of seen) {
      if (processes().some((one) => one.pid === pid && one.born === born)) process.kill(pid, "SIGKILL");
    }
  }
});

test("15.103 · a `quality hear` run in which the dump of one database fails after it has written fails, naming that database and what the dump said, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const shim = scratch("hear-shim-");
  writeFileSync(join(shim, "pg_dump"), `#!/bin/sh\ncase " $* " in *" -d storytree-voice "*) ${PG}/pg_dump "$@"; echo 'pg_dump: error: HEAR-DUMP-BROKE part way' >&2; exit 1;; esac\nexec ${PG}/pg_dump "$@"\n`);
  chmodSync(join(shim, "pg_dump"), 0o755);

  const said = await failedRun(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)), shim);

  assert.match(said, /storytree-voice[^\n]*HEAR-DUMP-BROKE part way/);
});

async function endedAtStepTwo(tool: string): Promise<{ factory: string; said: string; saved: string[] }> {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  return { factory, ...await refusedRun(factory, [{ tool: "who" }, { tool }]) };
}

test("15.103 · a `quality hear` run whose door drops the connection and stays alive fails, saying the door gave no answer to that step, with the step before saved, and leaves no process and no temp file", ON_THE_BOX, async () => {
  const { factory, said, saved } = await endedAtStepTwo("dropped");

  assert.match(said, /voice door gave no answer to step 2\b/);
  assert.deepEqual(saved.map((text) => (JSON.parse(text) as { factory: string }).factory), [factory]);
});

test("15.103 · a `quality hear` run whose door replies with neither a result nor an error fails, naming the step and the HTTP status, with the step before saved, and leaves no process and no temp file", ON_THE_BOX, async () => {
  const { factory, said, saved } = await endedAtStepTwo("garbled");

  assert.match(said, /step 2 with HTTP 502\b/);
  assert.deepEqual(saved.map((text) => (JSON.parse(text) as { factory: string }).factory), [factory]);
});

test("15.103 · a `quality hear` run in which restoring the roles reports an error other than a role that already exists, even after more than five roles that already exist, fails, saying restoring the roles failed with that error alone, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const path = shims({ pg_dumpall: `${answersVersion("pg_dumpall")}\n${PG}/pg_dumpall "$@" || exit\nfor n in 1 2 3 4 5 6 7 8; do echo 'create role hear_twice;'; done\necho 'grant hear_no_such_role to hear_twice;'` });

  const said = await failedRun(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)), path);

  assert.match(said, /restoring the roles into the copy it reads failed: [^\n]*ERROR:[^\n]*hear_no_such_role/);
  assert.doesNotMatch(said, /already exists/);
});

test("15.103 · a `quality hear` run whose sandbox ends non-zero without an answer fails, saying how it ended and the line bwrap printed, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const path = shims({ bwrap: "echo 'bwrap: HEAR-no-new-namespace: Operation not permitted' >&2\nexit 1" });

  const said = await failedRun(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)), path);

  assert.match(said, /sandbox ended \(1\): bwrap: HEAR-no-new-namespace: Operation not permitted/);
});

test("15.103 · a `quality hear` run in which the dump of the roles and of one database each write everything and then exit 1 saying nothing fails, naming the roles and that database and no other, and leaves no process and no temp file", ON_THE_BOX, async () => {
  const path = shims({
    pg_dumpall: `${answersVersion("pg_dumpall")}\n${PG}/pg_dumpall "$@"\nexit 1`,
    pg_dump: `${answersVersion("pg_dump")}\ncase " $* " in *" -d storytree-voice "*) ${PG}/pg_dump "$@"; exit 1;; esac\nexec ${PG}/pg_dump "$@"`,
  });

  const { said } = await refusedRun(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)), [{ tool: "who" }], path);

  assert.equal(said, "the voice door run failed: copying: the roles: ended 1\ncopying: storytree-voice: ended 1");
});

function voiceDump(does: string): string {
  return `${answersVersion("pg_dump")}\ncase " $* " in *" -d storytree-voice "*) ${does};; esac\nexec ${PG}/pg_dump "$@"`;
}

function standIn(): string {
  return standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
}

test("15.103 · a `quality hear` run in which the copy refuses what one database's dump gave it fails, saying restoring that database failed with what the client said, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const said = await failedRun(standIn(), shims({ pg_dump: voiceDump("echo HEAR-not-an-archive; exit 0") }));

  assert.match(said, /restoring storytree-voice into the copy it reads failed: pg_restore: error: /);
});

test("15.103 · a `quality hear` run in which one database's dump is killed part way saying nothing fails with the copy's own report of restoring that database and the signal that ended the dump", ON_THE_BOX, async () => {
  const said = await failedRun(standIn(), shims({ pg_dump: voiceDump("echo HEAR-not-an-archive; kill -KILL $$") }));

  assert.match(said, /restoring storytree-voice into the copy it reads failed: pg_restore: error: /);
  assert.match(said, /copying: storytree-voice: ended SIGKILL/);
});

test("15.103 · a `quality hear` run that fails over a dump says its first five error lines, each cut short, and none of the other lines it printed", ON_THE_BOX, async () => {
  const printed = [
    "echo 'DETAIL:  HEAR-PRIVATE-ROW'",
    "echo 'pg_dump: error: HEAR-LINE-1'",
    `echo "pg_dump: error: HEAR-LONG $(printf '%0400d' 0) HEAR-PAST-THE-CUT"`,
    "for n in 3 4 5 6; do echo \"pg_dump: error: HEAR-LINE-$n\"; done",
  ].join("; ");

  const said = await failedRun(standIn(), shims({ pg_dump: voiceDump(`${PG}/pg_dump "$@"; { ${printed}; } >&2; exit 1`) }));

  for (const shown of ["HEAR-LINE-1", "HEAR-LONG", "HEAR-LINE-5"]) assert.ok(said.includes(shown), `${shown}: ${said}`);
  for (const kept of ["HEAR-PRIVATE-ROW", "HEAR-PAST-THE-CUT", "HEAR-LINE-6"]) assert.ok(!said.includes(kept), `${kept}: ${said}`);
});

test("15.103 · a `quality hear` run that fails restoring the roles says its first error lines, at most five, each cut short, and none of the other lines it printed", ON_THE_BOX, async () => {
  const printed = [
    `printf '%s\\n' '\\warn HEAR-PRIVATE-LINE'`,
    `echo "select 'HEAR-LONG $(printf '%0400d' 0) HEAR-PAST-THE-CUT'::integer;"`,
    `for n in 1 2 3 4 5 6 7 8; do echo "grant hear_no_such_role_$n to storytree_voice;"; done`,
  ].join("\n");

  const said = await failedRun(standIn(), shims({ pg_dumpall: `${answersVersion("pg_dumpall")}\n${PG}/pg_dumpall "$@" || exit\n${printed}` }));

  for (const shown of ["HEAR-LONG", "hear_no_such_role_1"]) assert.ok(said.includes(shown), `${shown}: ${said}`);
  for (const kept of ["HEAR-PRIVATE-LINE", "HEAR-PAST-THE-CUT", "hear_no_such_role_8"]) assert.ok(!said.includes(kept), `${kept}: ${said}`);
});

test("15.103 · a `quality hear` run whose door prints much before it exits says no more than the first 600 characters of it", ON_THE_BOX, async () => {
  const factory = standIn();
  writeFileSync(join(factory, "plugins", "voice", "src", "bins", "voice.ts"), `process.stderr.write("HEAR-DOOR-STARTS " + "x".repeat(700) + " HEAR-DOOR-PAST-THE-CUT\\n");\nprocess.exit(1);\n`);

  const said = await failedRun(factory);

  assert.ok(said.includes("HEAR-DOOR-STARTS"), said);
  assert.ok(!said.includes("HEAR-DOOR-PAST-THE-CUT"), said);
});

test("15.103 · a `quality hear` run whose sandbox cannot be started fails, saying so, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const path = shims({});
  writeFileSync(join(path, "bwrap"), "#!/nonexistent-hear-interpreter\n");
  chmodSync(join(path, "bwrap"), 0o755);

  const said = await failedRun(standIn(), path);

  assert.match(said, /sandbox ended \(spawn [^\n]*ENOENT\)/);
});

test("15.103 · a `quality hear` run whose sandbox is killed fails, naming the signal, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const said = await failedRun(standIn(), shims({ bwrap: "kill -KILL $$" }));

  assert.match(said, /sandbox ended \(SIGKILL\)/);
});

test("15.103 · a `quality hear` run whose sandbox ends non-zero printing an error line fails, saying that line", ON_THE_BOX, async () => {
  const said = await failedRun(standIn(), shims({ bwrap: "echo 'hear: error: HEAR-SANDBOX-BROKE' >&2\nexit 1" }));

  assert.match(said, /sandbox ended \(1\): hear: error: HEAR-SANDBOX-BROKE/);
});

test("15.103 · a `quality hear` run whose sandbox ends before it has read a large plan fails as any ended sandbox does", ON_THE_BOX, async () => {
  const { said } = await refusedRun(standIn(), [{ tool: "who", arguments: { padding: "x".repeat(4 * 1024 * 1024) } }], shims({ bwrap: "exit 1" }));

  assert.match(said, /sandbox ended \(1\)/);
});

test("15.103 · a `quality hear` run whose sandbox ends while the databases are still being dumped ends the dumps and says only how the sandbox ended", ON_THE_BOX, async () => {
  const path = shims({ bwrap: "echo 'bwrap: HEAR-GONE-EARLY' >&2\nexit 1", pg_dump: `${answersVersion("pg_dump")}\nexec sleep 300` });

  const said = await failedRun(standIn(), path);

  assert.equal(said, "the voice door run failed: its sandbox ended (1): bwrap: HEAR-GONE-EARLY");
});

test("15.103 · a `quality hear` run in which a dump tool cannot be started fails, saying so, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const gone = `case "$1" in --version) printf '%s\\n' '#!/nonexistent-hear-interpreter' > "$0.new"; chmod +x "$0.new"; mv "$0.new" "$0"; echo 'pg_dumpall (PostgreSQL) 16.0'; exit 0;; esac`;

  const said = await failedRun(standIn(), shims({ pg_dumpall: gone }));

  assert.match(said, /copying: spawn [^\n]*pg_dumpall ENOENT/);
});

test("15.103 · a `quality hear` run that cannot save an answer fails and leaves no process of its sandbox and no temp file", ON_THE_BOX, async () => {
  const factory = standIn();
  const { env, mark, temp } = await hearing(factory);
  const { increment, pictures } = newIncrement();
  const path = shims({ bwrap: `rm -rf '${pictures}'\necho '{"at":0,"name":"who","error":false,"text":"HEAR-unsaved"}'\nexec sleep 300` });

  const said = await refusal({ ...env, PATH: `${path}:${process.env["PATH"]}` }, { increment, ask: JSON.stringify([{ tool: "who" }]) });

  assert.match(said, /ENOENT/);
  await waitUntil(() => ofRun(mark, factory).length === 0, 20_000, "every process of the failed run to end");
  assert.deepEqual(filesUnder(temp), []);
});
