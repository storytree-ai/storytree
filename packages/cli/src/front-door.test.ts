import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import pg from "pg";
import { connect, type ConnectOptions, type Library, type Storytree } from "@storytree/library";
import { openActivityLog } from "@storytree/session-management";
import { waitUntil } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import * as door from "./door/door.js";
import { BuiltCommand, dropTestProjects, inWorld, storytree, testServerUrl, uniqueProjectName, type World } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

test("1.1 in a project folder, `library search` finds a note written through the library", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    await library.defineTerm({ term: "The mailer needs a verified sender domain", meaning: "Verify its DNS records before sending." });
    await library.defineTerm({ term: "Deploys", meaning: "Deploys go out on Tuesdays" });

    const ran = await world.run(["library", "search", "mailer"]);

    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /The mailer needs a verified sender domain/);
    assert.doesNotMatch(ran.stdout, /Tuesdays/);
  });
});

test("1.2 in a folder that is not a project, it exits non-zero with \"not a storytree project\"", async () => {
  await inWorld(command, async (world) => {
    const ran = await storytree(command.script, ["library", "search", "mailer"], { cwd: world.elsewhere, home: world.home });

    assert.notEqual(ran.code, 0);
    assert.match(ran.stderr, /not a storytree project/);
  });
});

test("1.3 with storytree stopped, it says \"storytree isn't running\" within a second", async () => {
  await inWorld(command, async (world) => {
    const floors: number[] = [];
    const runs: number[] = [];
    let gap = Infinity;
    for (let round = 0; round < 5 && gap >= 1_000; round += 1) {
      const refused = await storytree(command.script, ["library", "search", "mailer"], { cwd: world.elsewhere, home: world.stoppedHome });
      assert.match(refused.stderr, /not a storytree project/);
      floors.push(refused.ms);
      const ran = await storytree(command.script, ["library", "search", "mailer"], { cwd: world.folder, home: world.stoppedHome });
      assert.notEqual(ran.code, 0);
      assert.match(ran.stderr, /storytree isn't running/);
      runs.push(ran.ms);
      gap = Math.min(...runs) - Math.min(...floors);
    }
    assert.ok(gap < 1_000, `took at best ${Math.round(Math.min(...runs))} ms, refusing a folder that is no project at best ${Math.round(Math.min(...floors))} ms, a gap of ${Math.round(gap)} ms, not under 1000 ms after ${runs.length} rounds`);
  });
});

test("1.4 a record the library refuses reaches you as the library's own message, and nothing is written", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const refusal = await library.defineTerm({ term: "Mailer", meaning: "" }).then(
      () => assert.fail("the library took a definition with no meaning"),
      (error: Error) => error.message,
    );

    const ran = await world.run(["library", "new", "definition", "--term", "Mailer", "--meaning", "", "--project", world.project]);

    assert.equal(ran.code, 1);
    assert.ok(ran.stderr.includes(refusal), `expected the library's own message:\n${refusal}\ngot:\n${ran.stderr}`);
    assert.deepEqual((await library.changesSince(0)).changes, []);
  });
});

test("1.5 `storytree` alone lists the families", async () => {
  await inWorld(command, async (world) => {
    const ran = await world.run([]);

    assert.equal(ran.code, 0, ran.stderr);
    for (const family of ["library", "arc", "question", "adr", "noticeboard", "doctor", "friction", "resteer", "tree"]) {
      assert.match(ran.stdout, new RegExp(`^\\s+${family}\\b`, "m"), `no ${family} in:\n${ran.stdout}`);
    }
  });
});

test("1.6 `--help` after a command prints its usage and summary, and runs nothing; an inner family's help heads with its full path", async () => {
  await inWorld(command, async (world) => {
    const ran = await storytree(command.script, ["question", "new", "--help"], { cwd: world.elsewhere, home: world.home });

    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /storytree question new --arc <arc>/);
    assert.match(ran.stdout, /raise a question for the owner/);

    const inner = await storytree(command.script, ["arc", "increment", "--help"], { cwd: world.elsewhere, home: world.home });
    assert.equal(inner.code, 0, inner.stderr);
    assert.match(inner.stdout, /^storytree arc increment: /);
  });
});

test("1.7 a command it does not have answers with the real command for that job, or the nearest one", async () => {
  await inWorld(command, async (world) => {
    const asked: [readonly string[], RegExp][] = [
      [["library", "show", "x"], /storytree library read <id>/],
      [["question", "read", "x"], /storytree question show <id>/],
      [["arc", "increment", "get", "x"], /storytree library read <id>/],
      [["arc", "increment", "ready", "x"], /ADR-0909 retired[^\n]*claiming a proposal starts it[\s\S]*storytree workspace <increment\b/],
      [["claim", "x"], /storytree workspace <increment\b/],
      [["board"], /storytree noticeboard/],
      [["sessions"], /storytree session list/],
      [["machines"], /storytree machine list/],
      [["plan", "contract", "--help"], /: run storytree library new contract --capability <capability>/],
      [["plan", "story"], /: run storytree library new <story\|capability\|contract>/],
      [["plan", "arc"], /: run storytree arc new --title <t>/],
      [["plan", "increment"], /: run storytree arc increment new --arc <arc>/],
      [["library", "serch", "mailer"], /storytree library search <words…>/],
      [["questoin", "list"], /storytree question\b/],
      [["stale-claims"], /storytree workspace stale/],
    ];
    for (const [argv, answer] of asked) {
      const ran = await storytree(command.script, argv, { cwd: world.elsewhere, home: world.home });

      assert.equal(ran.code, 2, `${argv.join(" ")}: ${ran.stderr}`);
      assert.match(ran.stderr, answer, argv.join(" "));
    }
  });
});

test("1.7 `storytree sign-in`, `storytree status` and `storytree sign-out` are each refused, exit 2, as commands it does not have, and `storytree` alone lists none of them", async () => {
  await inWorld(command, async (world) => {
    for (const verb of ["sign-in", "status", "sign-out"]) {
      const ran = await storytree(command.script, [verb], { cwd: world.elsewhere, home: world.home });

      assert.equal(ran.code, 2, `${verb}\nstderr:\n${ran.stderr}\nstdout:\n${ran.stdout}`);
      assert.ok(ran.stderr.includes(`storytree has no "${verb}"`), ran.stderr);
      assert.equal(ran.stdout, "", verb);
    }
    const listed = await world.run([]);
    assert.equal(listed.code, 0, listed.stderr);
    const names = [...listed.stdout.split("Families:")[1]!.split("next:")[0]!.matchAll(/^  ([\w-]+) /gm)].map((line) => line[1]!);
    assert.ok(names.includes("library"), listed.stdout);
    assert.deepEqual(names.filter((name) => ["sign-in", "status", "sign-out"].includes(name)), []);
    assert.doesNotMatch(listed.stdout, /storytree (sign-in|status|sign-out)\b/);
  });
});

test("1.7 `storytree owners README.md` is refused, exit 2, naming `storytree workspace owners <path>` as the command for the job", async () => {
  await inWorld(command, async (world) => {
    const ran = await storytree(command.script, ["owners", "README.md"], { cwd: world.elsewhere, home: world.home });

    assert.equal(ran.code, 2, ran.stderr);
    assert.match(ran.stderr, /storytree workspace owners <path>/);
  });
});

test("1.7 `storytree health drain --increment x` is refused, exit 2, naming `storytree health worklist` and not `friction drain`, without running a worklist", async () => {
  await inWorld(command, async (world) => {
    const ran = await storytree(command.script, ["health", "drain", "--increment", "x"], { cwd: world.elsewhere, home: world.home });

    assert.equal(ran.code, 2, ran.stderr);
    assert.match(ran.stderr, /storytree health worklist/);
    assert.doesNotMatch(ran.stderr, /friction drain/);
    assert.doesNotMatch(ran.stderr, /not a storytree project/);
    assert.equal(ran.stdout, "");
  });
});

async function mountQuality(world: { elsewhere: string; home: string }) {
  const plugin = path.join(world.elsewhere, "factory", "plugins", "my-quality");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-quality", type: "module", exports: { "./verbs": "./verbs.js" }, storytree: { interface: 1, verbs: [{ from: "./verbs", export: "families" }] } }));
  writeFileSync(path.join(plugin, "verbs.js"), `const standing = {
  consumers: ["agent", "user"],
  command: { family: "quality", name: "standing", summary: "the findings standing on an increment" },
  tool: { name: "my_quality_standing", description: "the findings standing on an increment" },
  inputs: {},
  callerless: true,
  act: async () => ({ text: "nothing stands" }),
};
export const families = [{ name: "quality", summary: "my quality", order: 30, verbs: [standing] }];
`);
  const invoke = (argv: readonly string[]) => storytree(command.script, argv, { cwd: world.elsewhere, home: world.home });
  assert.equal((await invoke(["settings", "set", "factory", path.join(world.elsewhere, "factory")])).code, 0);
  assert.equal((await invoke(["settings", "set", "module", "my-quality", "plugin", "my-quality"])).code, 0);
  const mounted = await invoke(["quality", "standing"]);
  assert.equal(mounted.code, 0, mounted.stderr);
  return invoke;
}

test("1.7 `storytree quality show x`, quality being a family a factory plugin adds, is refused, exit 2, naming `storytree quality standing` and not offering `library read`, with nothing on stdout", async () => {
  await inWorld(command, async (world) => {
    const invoke = await mountQuality(world);

    const ran = await invoke(["quality", "show", "x"]);

    assert.equal(ran.code, 2, ran.stderr);
    assert.match(ran.stderr, /storytree quality standing/);
    assert.doesNotMatch(ran.stderr, /library read/);
    assert.equal(ran.stdout, "");
  });
});

test("1.7 `storytree quality hit 5819`, with quality mounted by a factory plugin, is refused, exit 2, saying quality has no hit and naming `storytree quality standing <increment>` and `storytree quality ledger --since <date>`, with nothing on stdout", async () => {
  await inWorld(command, async (world) => {
    const invoke = await mountQuality(world);

    const ran = await invoke(["quality", "hit", "5819"]);

    assert.equal(ran.code, 2, ran.stderr);
    assert.match(ran.stderr, /storytree quality has no "hit"/);
    assert.match(ran.stderr, /storytree quality standing <increment>/);
    assert.match(ran.stderr, /storytree quality ledger --since <date>/);
    assert.equal(ran.stdout, "");
  });
});

test("1.7 `storytree project list` is refused, exit 2, naming the desktop app's Projects tab and not offering `library search`", async () => {
  await inWorld(command, async (world) => {
    const ran = await storytree(command.script, ["project", "list"], { cwd: world.elsewhere, home: world.home });

    assert.equal(ran.code, 2, ran.stderr);
    assert.match(ran.stderr, /Projects tab/);
    assert.match(ran.stderr, /desktop app/i);
    assert.doesNotMatch(ran.stderr, /library search/);
  });
});

test("1.8 an answer's next: offers only what opens a record it just named", async () => {
  await inWorld(command, async (world) => {
    const term = await (await world.library()).defineTerm({ term: "Mailer", meaning: "Sends the sign-up email" });

    const ran = await world.run(["library", "read", term.id]);

    assert.equal(ran.code, 0, ran.stderr);
    assert.doesNotMatch(ran.stdout, /library history/);
  });
});

test("1.15 a command kept waiting on the library, here for another session's write, goes on when it can, saying nothing while its stderr is captured rather than a terminal", async () => {
  await inWorld(command, async (world) => {
    const url = new URL(testServerUrl());
    url.pathname = `/storytree_${world.project}`;
    const other = new pg.Client({ connectionString: url.href });
    const elsewhere = new pg.Client({ connectionString: testServerUrl() });
    const unrelated = new pg.Client({ connectionString: testServerUrl() });
    let waitingElsewhere: Promise<unknown> | undefined;
    let running: ReturnType<typeof world.run> | undefined;
    await other.connect();
    try {
      await elsewhere.connect();
      await unrelated.connect();
      await elsewhere.query("BEGIN");
      await elsewhere.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
      const { rows: backends } = await unrelated.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const pid = backends[0]!.pid;
      waitingElsewhere = unrelated.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))")
        .then(() => undefined, (error: unknown) => error);
      await waitUntil(async () => {
        const { rows } = await elsewhere.query("SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted", [pid]);
        return rows.length > 0;
      }, 20_000, "the unrelated writer to queue");
      await other.query("BEGIN");
      await other.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
      running = world.run(["library", "new", "definition", "--term", "Mailer", "--meaning", "Sends the mail.", "--project", world.project]);
      await waitUntil(async () => {
        const { rows } = await other.query(`SELECT 1 FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`);
        return rows.length > 0;
      }, 20_000, "the command to queue behind this project's write lock");
      await other.query("COMMIT");
      const ran = await running;

      assert.equal(ran.code, 0, ran.stderr);
      assert.doesNotMatch(ran.stderr, /another session is writing/);
    } finally {
      await other.end();
      await elsewhere.end();
      await waitingElsewhere;
      await unrelated.end();
      await running;
    }
  });
});

test("1.53 · a command connects to the library with bounds that let an idle database connection go at once, or after 10 seconds when the library's address is wss://, and hold at most four per pool; over the local library it leaves none idle on the server while it waits on another session's write", async () => {
  const { connectLibrary } = door as unknown as {
    connectLibrary?: (open: (options: ConnectOptions) => Promise<Storytree>, library: ConnectOptions, onWait: (what: string) => void) => Promise<Storytree>;
  };
  assert.equal(typeof connectLibrary, "function", "door.ts exports no connectLibrary(connect, library, onWait) to connect with the bounds for the library's address");
  const kept = { idleMs: 10_000, maxConnections: 4 };
  const atOnce = { idleMs: 0, maxConnections: 4 };
  const onWait = (): void => {};
  for (const [library, bounds] of [
    [{ address: "wss://storytree_library@library.example.com/postgres" }, kept],
    [{ address: "wss://storytree_library@127.0.0.1:8443/postgres", connectTimeoutMs: 5_000 }, kept],
    [{ address: "WSS://storytree_library@library.example.com/postgres" }, kept],
    [{ address: "postgres://storytree_library@library.example.com:5432/postgres" }, atOnce],
    [{ address: "postgresql://storytree_library@library.example.com/postgres" }, atOnce],
    [{ address: "postgres://wss@wss.example.com/wss?application_name=wss://" }, atOnce],
    [{ url: "postgres://postgres@127.0.0.1:5432/postgres" }, atOnce],
  ] as const) {
    const opened = {} as Storytree;
    const asked: ConnectOptions[] = [];
    const connected = await connectLibrary!(async (options) => {
      asked.push(options);
      return opened;
    }, library, onWait);
    const where = JSON.stringify(library);
    assert.deepEqual(asked, [{ ...library, ...bounds, onWait }], `what connect is asked for ${where}`);
    assert.equal(connected, opened, `connectLibrary answers with connect's library for ${where}`);
  }
  await inWorld(command, async (world) => {
    const database = `storytree_${world.project}`;
    const inProject = new URL(testServerUrl());
    inProject.pathname = `/${database}`;
    const holder = new pg.Client({ connectionString: inProject.href });
    const watcher = new pg.Client({ connectionString: testServerUrl() });
    let running: ReturnType<typeof world.run> | undefined;
    holder.on("error", () => {});
    watcher.on("error", () => {});
    await holder.connect();
    await watcher.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
      running = world.run(["library", "new", "definition", "--term", "Mailer", "--meaning", "Sends the mail.", "--project", world.project]);
      let commandName = "";
      await waitUntil(async () => {
        const { rows } = await watcher.query<{ name: string }>(
          `SELECT a.application_name AS name FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE l.locktype = 'advisory' AND NOT l.granted AND l.database = (SELECT oid FROM pg_database WHERE datname = $1)`,
          [database],
        );
        commandName = rows[0]?.name ?? "";
        return commandName !== "";
      }, 20_000, "the command to queue behind this project's write lock");

      const { rows: idle } = await watcher.query("SELECT datname FROM pg_stat_activity WHERE state = 'idle' AND application_name = $1", [commandName]);
      assert.deepEqual(idle, [], "the command holds no finished connection open while it waits");

      await holder.query("COMMIT");
      const ran = await running;
      assert.equal(ran.code, 0, ran.stderr);
    } finally {
      await holder.end();
      await watcher.end();
      await running;
    }
  });
});

test("1.43 · a title holding a terminal escape prints without its escape byte, in an answer and in a refusal", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    await library.defineTerm({ term: "Mailer\u001b]52;c;aGk=\u0007 sender", meaning: "The domain mail goes out from." });

    const ran = await world.run(["library", "search", "mailer"]);
    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /Mailer�\]52;c;aGk=� sender/);
    assert.doesNotMatch(ran.stdout, /\u001b|\u0007/);

    const refused = await world.run(["library", "read", "definition_\u001b[2Jnone"]);
    assert.notEqual(refused.code, 0);
    assert.doesNotMatch(refused.stderr, /\u001b/);
  });
});

test("1.45 a knowledge note a command writes from a session's shell carries what that session had read from outside in its history; from a shell whose session read none, no mark", async () => {
  await inWorld(command, async (world) => {
    const log = await openActivityLog(testServerUrl());
    try {
      await log.append(world.project, { session: "reader-1", harness: "claude-code", source: "hook", kind: "outside-text-read", what: "gh pr view 12" });
    } finally {
      await log.close();
    }
    const library = await world.library();
    const principle = ["library", "new", "principle", "--description", "As the pull request asked.", "--statement", "S.", "--why", "W.", "--howToApply", "H.", "--project", world.project];
    for (const [session, title, mark] of [["reader-1", "Trust the pull request", [["gh pr view 12"]]], ["quiet-1", "Written with nothing read", [undefined]]] as const) {
      const ran = await world.run([...principle, "--title", title], { CLAUDE_CODE_SESSION_ID: session });
      assert.equal(ran.code, 0, ran.stderr);
      const [written] = (await library.list("principle")).filter((record) => record.fields.title === title);
      assert.deepEqual((await library.history({ id: written!.id })).map((entry) => entry.outsideRead), mark, session);
    }
  });
});

test("1.49 a command that writes a library takes --project, --arc or --increment, at least one: naming none is refused with its usage, saying what to pass, and the write lands in the library named, an arc's own found across the folder's factory's circle, while a project outside it is refused; the usage of a command that always writes and takes any record field as a flag shows that one of the three is required (ADR-1348 D3)", async () => {
  await inWorld(command, async (world) => {
    const [productName, outsideName] = [uniqueProjectName(), uniqueProjectName()];
    const server = await connect({ url: testServerUrl() });
    try {
      const library = await world.library();
      await library.markFactory();
      const product = await server.openProject(productName);
      await product.recordFactory(world.project);
      await server.openProject(outsideName);
      const theirArc = (await workRecords(product).createArc({ title: "Ricky's site goes live", intent: "Ship it", endState: "It is live" })).id;
      // eslint-disable-next-line storytree/write-names-place -- deliberately placeless: the test sees the write refused
      const arc = ["arc", "new", "--title", "Launch", "--intent", "Ship the site", "--end-state", "It is live"];

      // eslint-disable-next-line storytree/write-names-place -- deliberately placeless: the test sees the write refused
      for (const unnamed of [arc, ["library", "new", "definition", "--term", "Stack", "--meaning", "What runs it"], ["capability", "built", "capability_000000000000"]]) {
        const refused = await world.run(unnamed);
        assert.equal(refused.code, 2, `${unnamed.join(" ")}: ${refused.stderr}`);
        assert.match(refused.stderr, new RegExp(`names where it goes.*this folder's is "${world.project}"`));
        assert.match(refused.stderr, /usage: storytree .*--project <project>/);
      }
      assert.deepEqual((await workRecords(library).listArcs()).length, 0, "a refused write wrote nothing");

      for (const [verb, usage] of [
        ["refile", "library refile <id> <kind> --<field> <value|@file> …"],
        ["edit", "library edit <id> --<field> <value|@file> … [--remove <field>]… [--read <seq>] [--live]"],
        ["new", "library new <kind> --<field> <value|@file> …"],
      ] as const) {
        const help = await world.run(["library", verb, "--help"]);
        assert.equal(help.code, 0, help.stderr);
        assert.equal(help.stdout.split("\n")[0], `storytree ${usage} (--project <project> | --arc <arc> | --increment <increment>)`);
      }

      const own = await world.run([...arc, "--project", world.project]);
      assert.equal(own.code, 0, own.stderr);
      assert.equal((await workRecords(library).listArcs()).length, 1, "naming the folder's own project writes there");
      const theirs = await world.run([...arc, "--title", "Their launch", "--project", productName]);
      assert.equal(theirs.code, 0, theirs.stderr);
      assert.deepEqual((await workRecords(product).listArcs()).map((one) => one.fields.title).sort(), ["Ricky's site goes live", "Their launch"], "naming a project its factory builds writes in its library");
      const onTheirs = await world.run(["arc", "increment", "new", "--arc", theirArc, "--title", "Home page", "--objective", "Build it", "--body", "Red then green"]);
      assert.equal(onTheirs.code, 0, onTheirs.stderr);
      assert.equal((await workRecords(product).listIncrements()).length, 1, "the command's own --arc names the place");

      const outside = await world.run([...arc, "--project", outsideName]);
      assert.notEqual(outside.code, 0);
      assert.match(outside.stderr, new RegExp(outsideName));
      assert.equal((await workRecords(library).listArcs()).length, 1);
    } finally {
      await server.close();
      await dropTestProjects([productName, outsideName]);
    }
  });
});

async function inBuiltProject(work: (built: { world: World; own: Library; product: Library; productName: string; arc: string; increment: string }) => Promise<void>): Promise<void> {
  await inWorld(command, async (world) => {
    const productName = uniqueProjectName();
    const server = await connect({ url: testServerUrl() });
    try {
      const own = await world.library();
      await own.markFactory();
      const product = await server.openProject(productName);
      await product.recordFactory(world.project);
      const arc = (await workRecords(product).createArc({ title: "Ricky's site goes live", intent: "Ship it", endState: "It is live" })).id;
      const increment = (await workRecords(product).addIncrement({ arc, title: "Home page", objective: "Build it", body: "Red then green" })).id;
      await work({ world, own, product, productName, arc, increment });
    } finally {
      await server.close();
      await dropTestProjects([productName]);
    }
  });
}

async function refusals(world: World, runs: readonly string[][]): Promise<string[]> {
  const said: string[] = [];
  for (const args of runs) {
    const ran = await world.run(args);
    if (ran.code !== 0) said.push(`${args.join(" ")}: ${ran.stderr}`);
  }
  return said;
}

test("1.49 · `library refile <id> <kind> …` with --arc or --increment alone refiles the artifact in the library holding that arc or increment, neither taken as a record field", async () => {
  await inBuiltProject(async ({ world, product, productName, arc, increment }) => {
    const refiled = { title: "Mailer", description: "Sends the mail.", statement: "S.", why: "W.", howToApply: "H." };
    const flags = Object.entries(refiled).flatMap(([name, value]) => [`--${name}`, value]);
    const ids: string[] = [];
    for (const term of ["Named by project", "Named by arc", "Named by increment"]) ids.push((await product.defineTerm({ term, meaning: "Sends the mail." })).id);
    const recordOf = async (id: string) => {
      const record = await product.get(id);
      return { type: record?.type, fields: record?.fields };
    };

    const control = await world.run(["library", "refile", ids[0]!, "principle", ...flags, "--project", productName]);
    assert.equal(control.code, 0, control.stderr);
    assert.deepEqual(await recordOf(ids[0]!), { type: "principle", fields: refiled });

    assert.deepEqual(await refusals(world, [
      ["library", "refile", ids[1]!, "principle", ...flags, "--arc", arc],
      ["library", "refile", ids[2]!, "principle", ...flags, "--increment", increment],
    ]), []);
    for (const id of ids.slice(1)) assert.deepEqual(await recordOf(id), { type: "principle", fields: refiled });
  });
});

test("1.49 · `library edit project-anchor` with --increment or --arc alone edits the anchor of the library holding that increment or arc, this folder's left alone", async () => {
  await inBuiltProject(async ({ world, own, product, arc, increment }) => {
    const before = await own.anchor();

    assert.deepEqual(await refusals(world, [
      ["library", "edit", "project-anchor", "--what", "A shop builder", "--increment", increment],
      ["library", "edit", "project-anchor", "--audience", "Small shops", "--arc", arc],
    ]), []);

    assert.deepEqual(await product.anchor(), { what: "A shop builder", audience: "Small shops" });
    assert.deepEqual(await own.anchor(), before);
  });
});

test("1.49 · `library edit pr-cutover` with --increment or --arc alone writes the cut-over of the library holding that increment or arc, this folder's left alone", async () => {
  await inBuiltProject(async ({ world, own, product, arc, increment }) => {
    const before = await own.prCutover();

    assert.deepEqual(await refusals(world, [
      ["library", "edit", "pr-cutover", "--at", "2026-11-02T09:00:00Z", "--repository", "acme/shop", "--increment", increment],
      ["library", "edit", "pr-cutover", "--before", "none", "--arc", arc],
    ]), []);

    assert.deepEqual(await product.prCutover(), { at: "2026-11-02T09:00:00Z", repository: "acme/shop", before: null });
    assert.deepEqual(await own.prCutover(), before);
  });
});
