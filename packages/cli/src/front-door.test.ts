import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import pg from "pg";
import { connect, useStoryKinds } from "@storytree/library";
import { openActivityLog } from "@storytree/session-management";
import { frictionParts } from "@storytree/session-management/friction/closing";
import { waitUntil } from "@storytree/test-waits";
import { RELEASE_FAMILIES } from "@storytree/app/updates/verbs";
import { APP_FAMILIES } from "@storytree/app/lifecycle/verbs";
import { SETTINGS_FAMILIES } from "@storytree/app/surfaces/verbs";
import { HEALTH_FAMILIES } from "@storytree/ci-health/verbs";
import { IDENTITY_FAMILIES } from "@storytree/project-and-caller/identity/verbs";
import { JOURNEY_FAMILIES } from "@storytree/app-setup/journey-events/verbs";
import { FEEDBACK_FAMILIES } from "@storytree/surface-feedback/verbs";
import { LAG_FAMILIES } from "@storytree/app/lag/verbs";
import { SESSION_FAMILIES } from "@storytree/session-management/verbs";
import { WORKSPACE_FAMILIES } from "@storytree/session-management/workspace-verbs";
import { FRICTION_FAMILIES } from "@storytree/session-management/friction/verbs";
import { SCHEDULE_FAMILIES } from "@storytree/session-management/schedules/verbs";
import { ACTIVITY_FAMILIES } from "@storytree/session-management/activity/verbs";
import { MEASURES_FAMILIES } from "@storytree/session-management/measures/verbs";
import { SETUP_FAMILIES } from "@storytree/app-setup/verbs";
import { PROCESSES_FAMILIES } from "@storytree/session-management/processes/verbs";
import { SERVICES_FAMILIES } from "@storytree/service-host/verbs";
import { ARC_FAMILIES } from "@storytree/arc-surface/verbs";
import { LIBRARY_FAMILIES } from "@storytree/library/commands";
import { MAP_FAMILIES } from "@storytree/map/verbs";
import { PIN_FAMILIES } from "@storytree/map/pin-verbs";
import { PLUGIN_FAMILIES } from "@storytree/plugin-loader/verbs";
import { HARVEST_FAMILIES } from "@storytree/ci-harvest/verbs";
import { CODE_MEASURES_FAMILIES } from "@storytree/code-measures/verbs";
import { LEASES_FAMILIES } from "@storytree/leases/verbs";
import { POOL_FAMILIES } from "@storytree/agent-pool/verbs";
import type { Reading } from "./usage/reading.js";

import * as door from "./door.js";
import type { Family } from "./door.js";
import { familiesIn, inOrder } from "./families/index.js";
import unbundled from "./parts/verbs.js";
import armCheckParts from "./parts/arm-checks.js";
import { BuiltCommand, dropTestProjects, inWorld, storytree, testServerUrl, uniqueProjectName } from "./testing/cli.js";

const command = new BuiltCommand();
const DECLARED = [...LIBRARY_FAMILIES, ...APP_FAMILIES, ...SETTINGS_FAMILIES, ...RELEASE_FAMILIES, ...IDENTITY_FAMILIES, ...HEALTH_FAMILIES, ...ARC_FAMILIES, ...FRICTION_FAMILIES, ...SETUP_FAMILIES, ...PROCESSES_FAMILIES, ...SERVICES_FAMILIES, ...SCHEDULE_FAMILIES, ...ACTIVITY_FAMILIES, ...MEASURES_FAMILIES, ...SESSION_FAMILIES, ...WORKSPACE_FAMILIES, ...LAG_FAMILIES, ...JOURNEY_FAMILIES, ...MAP_FAMILIES, ...PIN_FAMILIES, ...FEEDBACK_FAMILIES, ...PLUGIN_FAMILIES, ...HARVEST_FAMILIES, ...CODE_MEASURES_FAMILIES, ...POOL_FAMILIES, ...LEASES_FAMILIES];
const DAY_MS = 24 * 60 * 60 * 1000;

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

test("1.53 · a command's library connection lets an idle database connection go at once, holds at most four per pool, and so leaves none idle on the server while the command waits on another session's write", async () => {
  assert.deepEqual((door as unknown as { LIBRARY_POOL?: unknown }).LIBRARY_POOL, { idleMs: 0, maxConnections: 4 });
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

test("1.17 every answer is recorded on the calling session as a door-answered line: the command, how it went, and the next steps offered as commands; an unknown word with the command its refusal named, which a guess with no hand-picked command leaves out", async () => {
  await inWorld(command, async (world) => {
    await (await world.library()).defineTerm({ term: "Mailer", meaning: "Sends the sign-up email" });
    const session = { CLAUDE_CODE_SESSION_ID: "door-1" };

    const searched = await world.run(["library", "search", "Mailer"], session);
    const guessed = await world.run(["arc", "increment", "get", "x"], session);
    const misspelt = await world.run(["questoin", "list"], session);
    const planned = await world.run(["plan", "story"], session);

    assert.equal(searched.code, 0, searched.stderr);
    assert.equal(guessed.code, 2, guessed.stderr);
    assert.equal(misspelt.code, 2, misspelt.stderr);
    assert.equal(planned.code, 2, planned.stderr);
    assert.match(planned.stderr, /run storytree library new <story\|capability\|contract>/);
    const log = await openActivityLog(testServerUrl());
    try {
      const lines = await log.lines(world.project, { sessions: ["door-1"], kinds: ["door-answered"] });
      const said = lines.map((line) => {
        const { door, verb, outcome, word, named, next } = line as Extract<typeof line, { kind: "door-answered" }>;
        return { door, verb, outcome, word, named, next };
      });
      assert.deepEqual(said, [
        { door: "command", verb: "storytree library search", outcome: "answered", word: undefined, named: undefined, next: ["storytree library read"] },
        { door: "command", verb: "storytree arc increment", outcome: "unknown", word: "get", named: "storytree library read", next: ["storytree library read"] },
        { door: "command", verb: "storytree", outcome: "unknown", word: "questoin", named: undefined, next: ["storytree question"] },
        { door: "command", verb: "storytree plan", outcome: "unknown", word: "story", named: "storytree library new", next: ["storytree library new"] },
      ]);
    } finally {
      await log.close();
    }
  });
});

test("1.48 what a command reads from the library is counted as that command's, from a person's terminal too, and recorded beside the log in its machine's total for the day", async () => {
  await inWorld(command, async (world) => {
    await (await world.library()).defineTerm({ term: "Mailer", meaning: "Sends the sign-up email" });
    const machine = hostname().trim();
    const today = new Date().toISOString().slice(0, 10);
    const log = await openActivityLog(testServerUrl());
    try {
      const searched = async () => (await log.reads.day(today)).find((row) => row.machine === machine && row.reader === "library search")?.bytes ?? 0;
      const before = await searched();

      const ran = await world.run(["library", "search", "Mailer"]);

      assert.equal(ran.code, 0, ran.stderr);
      assert.ok((await searched()) > before, "the search's bytes are recorded as library search's");
    } finally {
      await log.close();
    }
  });
});

test("1.33 a refused word offers, as next steps, the commands sessions ran after it was refused there before; a guess names none of them as the one to run", async () => {
  await inWorld(command, async (world) => {
    await (await world.library()).defineTerm({ term: "Mailer", meaning: "Sends the sign-up email" });
    const first = { CLAUDE_CODE_SESSION_ID: "repoint-1" };

    const unlearned = await world.run(["library", "zzfind", "Mailer"], first);
    await world.run(["library", "search", "Mailer"], first);
    const learned = await world.run(["library", "zzfind", "Mailer"], { CLAUDE_CODE_SESSION_ID: "repoint-2" });

    assert.equal(unlearned.code, 2, unlearned.stderr);
    assert.doesNotMatch(unlearned.stderr, /storytree library search/);
    assert.equal(learned.code, 2, learned.stderr);
    assert.match(learned.stderr, /next:\n[\s\S]*- storytree library search <words…>/);
    assert.doesNotMatch(learned.stderr, /run storytree/);
  });
});

test("1.35 a word pointed in its place runs the pointed command with the words after it, says it was pointed, and records an answered line carrying the word; a fallen pointer refuses again", async () => {
  await inWorld(command, async (world) => {
    await (await world.library()).defineTerm({ term: "Mailer", meaning: "Sends the sign-up email" });
    const session = { CLAUDE_CODE_SESSION_ID: "pointed-1" };
    const log = await openActivityLog(testServerUrl());
    try {
      const point = (to?: string) => log.append(world.project, { session: "drain-1", source: "tool", kind: "door-pointer", where: "storytree library", word: "zzfind",
        ...(to === undefined ? {} : { to }), others: [], evidence: "the doors learner's reading" });

      await point("storytree library search");
      const pointed = await world.run(["library", "zzfind", "Mailer"], session);
      assert.equal(pointed.code, 0, pointed.stderr);
      assert.match(pointed.stdout, /"storytree library zzfind" is pointed to storytree library search/);
      assert.match(pointed.stdout, /Mailer/);
      const lines = await log.lines(world.project, { sessions: ["pointed-1"], kinds: ["door-answered"] });
      assert.deepEqual(lines.map((line) => {
        const { verb, outcome, word, pointedFrom } = line as Extract<typeof line, { kind: "door-answered" }>;
        return { verb, outcome, word, pointedFrom };
      }), [{ verb: "storytree library search", outcome: "answered", word: "zzfind", pointedFrom: "storytree library" }]);

      await point();
      const fallen = await world.run(["library", "zzfind", "Mailer"], session);
      assert.equal(fallen.code, 2, fallen.stderr);
      assert.match(fallen.stderr, /storytree library has no "zzfind"/);
    } finally {
      await log.close();
    }
  });
});

test("1.36 a word agents guess for a job a command already does runs that command with the words after it, and its answer says so", async () => {
  await inWorld(command, async (world) => {
    const waited = await world.run(["wait", "--help"]);
    const shown = await world.run(["adr", "show", "--help"]);
    const owned = await world.run(["file-owners", "README.md"]);
    const story = await world.run(["story", "show", "--help"]);
    const stories = await world.run(["story", "list", "--help"]);
    const resteers = await world.run(["resteer", "list", "--help"]);
    const claims = await world.run(["claims", "--help"]);
    const sessionClaims = await world.run(["session", "claims", "--help"]);
    const workspaceClaims = await world.run(["workspace", "claims", "--help"]);

    assert.equal(waited.code, 0, waited.stderr);
    assert.match(waited.stdout, /storytree wait is storytree arc increment wait\n/);
    assert.match(waited.stdout, /storytree arc increment wait <increment>/);
    assert.equal(shown.code, 0, shown.stderr);
    assert.match(shown.stdout, /storytree adr show is storytree adr pull\n/);
    assert.match(shown.stdout, /storytree adr pull <decision>/);
    assert.equal(owned.code, 0, owned.stderr);
    assert.match(owned.stdout, /storytree file-owners is storytree workspace owners\n/);
    assert.match(owned.stdout, /README\.md: in no story's package/);
    assert.equal(story.code, 0, story.stderr);
    assert.match(story.stdout, /storytree story show is storytree tree\n/);
    assert.equal(stories.code, 0, stories.stderr);
    assert.match(stories.stdout, /storytree story list is storytree library list story\n/);
    assert.match(stories.stdout, /storytree library list <kind>/);
    assert.match(story.stdout, /storytree tree \[<story>\]/);
    assert.equal(resteers.code, 0, resteers.stderr);
    assert.match(resteers.stdout, /storytree resteer list is storytree library list resteer\n/);
    assert.match(resteers.stdout, /storytree library list <kind>/);
    assert.equal(claims.code, 0, claims.stderr);
    assert.match(claims.stdout, /storytree claims is storytree noticeboard\n/);
    assert.match(claims.stdout, /storytree noticeboard \[<increment\|capability>\]/);
    assert.equal(sessionClaims.code, 0, sessionClaims.stderr);
    assert.match(sessionClaims.stdout, /storytree session claims is storytree noticeboard\n/);
    assert.match(sessionClaims.stdout, /storytree noticeboard \[<increment\|capability>\]/);
    assert.equal(workspaceClaims.code, 0, workspaceClaims.stderr);
    assert.match(workspaceClaims.stdout, /storytree workspace claims is storytree noticeboard\n/);
    assert.match(workspaceClaims.stdout, /storytree noticeboard \[<increment\|capability>\]/);
  });
});

test("1.50 `storytree arc close` is refused with exit code 2, saying an arc has no close of its own and closes when its last increment does, offering `storytree arc increment close <increment> --disposition …` as its next step, and is recorded as a refused line", async () => {
  await inWorld(command, async (world) => {
    const session = { CLAUDE_CODE_SESSION_ID: "arc-close-1" };

    const closed = await world.run(["arc", "close", "some-arc"], session);

    assert.equal(closed.code, 2, closed.stderr);
    assert.match(closed.stderr, /no close of its own/);
    assert.match(closed.stderr, /closes when its last increment does/);
    assert.match(closed.stderr, /storytree arc increment close <increment> --disposition/);
    const log = await openActivityLog(testServerUrl());
    try {
      const lines = await log.lines(world.project, { sessions: ["arc-close-1"], kinds: ["door-answered"] });
      assert.deepEqual(lines.map((line) => {
        const { outcome, next } = line as Extract<typeof line, { kind: "door-answered" }>;
        return { outcome, next };
      }), [{ outcome: "refused", next: ["storytree arc increment close"] }]);
    } finally {
      await log.close();
    }
  });
});

test("1.51 `storytree auth get <name>` is refused with exit code 2, saying storytree never prints a key's value and naming `storytree auth connection` as its one next step, holds no saved key's value in either stream, and is recorded as a refused line", async () => {
  await inWorld(command, async (world) => {
    const value = "never-shown-7f3e9a";
    const saved = await storytree(command.script, ["auth", "set", "anthropic"], { cwd: world.folder, home: world.home, input: `${value}\n` });
    assert.equal(saved.code, 0, saved.stderr);
    const session = { CLAUDE_CODE_SESSION_ID: "auth-get-1" };

    const got = await world.run(["auth", "get", "anthropic"], session);

    assert.equal(got.code, 2, got.stderr);
    assert.match(got.stderr, /never prints a key's value/);
    assert.match(got.stderr, /storytree auth connection/);
    assert.ok(!got.stdout.includes(value) && !got.stderr.includes(value), `the key's value was printed:\nstdout:\n${got.stdout}\nstderr:\n${got.stderr}`);
    const log = await openActivityLog(testServerUrl());
    try {
      const lines = await log.lines(world.project, { sessions: ["auth-get-1"], kinds: ["door-answered"] });
      assert.deepEqual(lines.map((line) => {
        const { outcome, next } = line as Extract<typeof line, { kind: "door-answered" }>;
        return { outcome, next };
      }), [{ outcome: "refused", next: ["storytree auth connection"] }]);
    } finally {
      await log.close();
    }
  });
});

test("1.32 a command the lane's experiment arm denies does nothing else: it exits 1 naming the experiment and arm, and is recorded as a door-answered line, denied-by-arm, carrying both", async () => {
  await inWorld(command, async (world) => {
    const settings = path.join(world.home, "settings.json");
    writeFileSync(settings, JSON.stringify({ ...readSettingsFile(settings), ...armPlugin(world.home), experiment: { name: "twin-build", arm: "map-reads-off", denies: { tools: ["focus"], commands: ["storytree map"] } } }));
    const session = { CLAUDE_CODE_SESSION_ID: "arm-1" };

    const denied = await world.run(["map", "--select", "story:Experiments"], session);
    const allowed = await world.run(["library", "search", "Mailer"], session);

    assert.equal(denied.code, 1, denied.stderr);
    assert.equal(denied.stdout, "", "a denied command answers nothing");
    assert.match(denied.stderr, /twin-build.*map-reads-off.*storytree map/);
    assert.equal(allowed.code, 0, allowed.stderr);
    const log = await openActivityLog(testServerUrl());
    try {
      const lines = await log.lines(world.project, { sessions: ["arm-1"], kinds: ["door-answered"] });
      assert.deepEqual(lines.map((line) => {
        const { verb, outcome, experiment, arm } = line as Extract<typeof line, { kind: "door-answered" }>;
        return { verb, outcome, experiment, arm };
      }), [
        { verb: "storytree map", outcome: "denied-by-arm", experiment: "twin-build", arm: "map-reads-off" },
        { verb: "storytree library search", outcome: "answered", experiment: "twin-build", arm: "map-reads-off" },
      ]);
    } finally {
      await log.close();
    }
  });
});

test("1.42 the command line asks the arm checks its parts contribute: its own parts contribute none, and with the part a factory plugin's arm check stands in for switched on, a command the home's arm denies runs as usual", async () => {
  assert.deepEqual(armCheckParts.parts, [], "no story package the command line mounts contributes an arm check");
  await inWorld(command, async (world) => {
    const settings = path.join(world.home, "settings.json");
    writeFileSync(settings, JSON.stringify({ ...readSettingsFile(settings), ...armPlugin(world.home), "parts-off": [], experiment: { name: "twin-build", arm: "search-off", denies: { tools: [], commands: ["storytree library search"] } } }));

    const ran = await world.run(["library", "search", "Mailer"], { CLAUDE_CODE_SESSION_ID: "arm-off-1" });

    assert.equal(ran.code, 0, ran.stderr);
    assert.doesNotMatch(ran.stderr, /twin-build/);
  });
});

function armPlugin(home: string): Record<string, unknown> {
  const plugin = path.join(home, "factory", "plugins", "my-arms");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-arms", type: "module", exports: { "./arm-checks": "./arm-checks.js" }, storytree: { interface: 1, armChecks: [{ from: "./arm-checks", export: "armChecks" }] } }));
  writeFileSync(path.join(plugin, "arm-checks.js"), `import { readFileSync } from "node:fs";
import path from "node:path";
export const armChecks = [{ name: "my-arm", verdict(door, verb, home = process.env.STORYTREE_HOME) {
  const { experiment } = JSON.parse(readFileSync(path.join(home, "settings.json"), "utf8"));
  const denies = experiment?.denies?.[door === "tool" ? "tools" : "commands"] ?? [];
  if (!denies.some((denied) => verb === denied || verb.startsWith(denied + " "))) return { allowed: true };
  return { allowed: false, message: \`experiment "\${experiment.name}", arm "\${experiment.arm}", denies \${verb}\` };
} }];
`);
  return { factory: path.join(home, "factory"), "parts-off": ["experiments"], "stand-ins": { experiments: "my-arms" } };
}

function readSettingsFile(file: string): Record<string, unknown> {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> : {};
}

test("1.18 storytree doors prints the front-door reading: every command walked from the door's own table and every tool the tool server serves, with its consumers and calls, those with none at zero, and the misses", async () => {
  await inWorld(command, async (world) => {
    const session = { CLAUDE_CODE_SESSION_ID: "doors-1" };
    assert.equal((await world.run(["library", "search", "Mailer"], session)).code, 0);
    assert.equal((await world.run(["arc", "increment", "get", "x"], session)).code, 2);

    const read = await world.run(["doors", "--json"]);
    assert.equal(read.code, 0, read.stderr);
    const { short, long } = JSON.parse(read.stdout) as { short: Reading; long: Reading };
    assert.equal(Date.parse(short.until) - Date.parse(short.since), 7 * DAY_MS, "the short window is a week by default");
    assert.equal(Date.parse(long.until) - Date.parse(long.since), 28 * DAY_MS, "and the long one four");
    const of = (verb: string) => short.surfaces.find((surface) => surface.verb === verb);
    const both = ["agent", "user"];
    const { baseSet: searchBaseSet, ...searchSurface } = of("storytree library search") ?? {};
    assert.deepEqual(searchSurface, { door: "command", verb: "storytree library search", declared: true, consumers: both, judged: false, calls: 1, sessions: 1 });
    assert.ok([
      "process_2fba4f97e275 · Keeping owner actions current",
      "process_529c2dd67bbf · Pre-merge librarian pass",
      "process_693209c6a91a · Library edit ceremony",
      "process_811f4df227bc · Sweeping voice notes",
    ].includes(searchBaseSet ?? ""), `library search's base-set reason is a standing process that names it: ${searchBaseSet}`);
    assert.deepEqual(of("storytree noticeboard"), { door: "command", verb: "storytree noticeboard", declared: true, consumers: both, judged: false, calls: 0, sessions: 0 }, "a family's bare command is declared");
    assert.deepEqual(of("check_setup"), { door: "tool", verb: "check_setup", declared: true, consumers: both, judged: false, calls: 0, sessions: 0 });
    assert.deepEqual(of("storytree settings show")?.consumers, ["user"], "a settings verb is a person's");
    assert.deepEqual(of("storytree auth list")?.consumers, ["user"], "a kept family's verb declares its own");
    assert.deepEqual(of("storytree session close-out")?.consumers, ["agent"], "an agent-only verb is an agent's");
    assert.deepEqual(of("storytree feedback show"), { door: "command", verb: "storytree feedback show", declared: true, consumers: ["agent"], baseSet: "process_49535f785dc6 · Routing feedback notes, step 2", judged: false, calls: 0, sessions: 0 }, "the real declaration reaches the reading with its base-set reason");
    assert.deepEqual(of("close_out")?.consumers, ["agent"], "a tool mounted from a declared verb carries its consumers");
    assert.deepEqual(of("make_workspace")?.consumers, ["agent"], "a tool the server defines declares its own");
    assert.deepEqual(of("set_up_project")?.consumers, ["user"], "setting up a project is a person's");
    assert.deepEqual(short.misses, [{ door: "command", where: "storytree arc increment", word: "get", named: "storytree library read", count: 1 }]);

    const printed = await world.run(["doors", "--days", "2", "--trend", "14"]);
    assert.equal(printed.code, 0, printed.stderr);
    assert.match(printed.stdout, /\(2 days\), with the 14 days/);
    assert.match(printed.stdout, /storytree arc increment get\s+1\s+1\s+→ storytree library read/);
    const closeOutRow = printed.stdout.split("\n").find((line) => line.trimStart().startsWith("storytree session close-out "));
    assert.match(closeOutRow ?? "", /storytree session close-out\s+agent\s+0\s+0\s+0\s+0\s+not judged: /, printed.stdout);
    assert.ok([
      "process_04f988e3237f · Preparing the owner's open questions",
      "process_0967b1a1d3cb · Merge ceremony",
      "process_19b0741af17c · Open questions",
    ].some((reason) => closeOutRow?.endsWith(`not judged: ${reason}`)), `session close-out's base-set reason is a standing process that names it: ${closeOutRow}`);
    assert.match(printed.stdout, /storytree settings show\s+user\s+0\s+0\s+0\s+0\s+not judged/, "a person's is not judged");
    assert.equal((await world.run(["doors", "--days", "0"])).code, 2, "a window of no days is refused");
  });
});

test("1.19 storytree lag prints Lag in real use's report over the lag readings kept in the storytree home", async () => {
  await inWorld(command, async (world) => {
    const empty = await world.run(["lag"]);
    assert.equal(empty.code, 0, empty.stderr);
    assert.match(empty.stdout, /No lag readings in the last 7 days in .*lag-readings\.jsonl/);

    const at = new Date().toISOString();
    const reading = (settled: number) => JSON.stringify({ at, version: "0.3.42", name: "open-island", response: 48, longFrames: 1, longestFrame: 212, settled, progress: false, size: 14 });
    writeFileSync(path.join(world.home, "lag-readings.jsonl"), `${reading(240)}\n${reading(1800)}\n`);
    const printed = await world.run(["lag"]);
    assert.equal(printed.code, 0, printed.stderr);
    assert.match(printed.stdout, /^open-island\s+2\s+48 \/ 48 \/ 48\s+212 \/ 212 \/ 212\s+240 \/ 1800 \/ 1800\s+100 \/ 50 \/ 1000\s+frame, settled$/m);
    assert.match(printed.stdout, /open-island has fewer than 10 readings/);
  });
});

test("1.21 · `storytree` mounts the families its story packages' manifests declare, in its bundle and run unbundled, each at the place it declares: the library's library 1st, CI health's health 18th, the arc surface's arc and question 2nd and 3rd, the library core's adr 4th with its guesses, Session management's friction and resteer 13th and 14th, Surface feedback's feedback after them, the app setup's doctor 8th and setup, project and import 20th to 22nd, Processes' processes 24th, Code map's map and affected 16th and 17th, Session management's workspace among the rest, its bare name making a workspace, each listed in ascending order of its place, so a family at an unused or fractional place moves no other", async () => {
  await inWorld(command, async (world) => {
    const listed = await world.run([]);
    assert.equal(listed.code, 0, listed.stderr);
    const names = [...listed.stdout.split("Families:")[1]!.split("next:")[0]!.matchAll(/^  ([\w-]+) /gm)].map((line) => line[1]);
    assert.deepEqual(names, familiesIn(world.home).map((family) => family.name), "the bundle lists the families in the order run unbundled under the same factory");
    const declaredNames = new Set(DECLARED.map((family) => family.name));
    assert.deepEqual(names.filter((name) => declaredNames.has(name)), [...DECLARED].sort((a, b) => a.order - b.order).map((family) => family.name), "the declared families in ascending order of their places");
    const at = (name: string, order: number) => ({ order, family: { name } as Family });
    assert.deepEqual(inOrder([at("library", 1), at("doors", 6), at("arc", 2), at("new", 6.5), at("late", 40)]).map((family) => family.name), ["library", "arc", "doors", "new", "late"], "a family at an unused or fractional place moves no other");

    const quit = await world.run(["app", "quit", "extra"]);
    assert.equal(quit.code, 2, quit.stderr);
    assert.match(quit.stderr, /^this takes no words\nusage: storytree app quit$/m, "the app's declared quit refuses a word it does not take");
    const signIn = await world.run(["sign-in", "--help"]);
    assert.match(signIn.stdout, /^  storytree sign-in$/m, signIn.stdout + signIn.stderr);
    const verbs = await world.run(["machine"]);
    assert.match(verbs.stdout, /^  storytree machine this$/m, verbs.stdout + verbs.stderr);
    const guessed = await world.run(["adr", "read", "ADR-0001"]);
    assert.match(guessed.stderr, /storytree adr pull <decision>/, guessed.stdout + guessed.stderr);
    const health = await world.run(["health"]);
    assert.match(health.stdout, /^  storytree health worklist$/m, health.stdout + health.stderr);
    const workspace = await world.run(["workspace", "--help"]);
    assert.match(workspace.stdout, /^storytree workspace: prepare or attach a workspace.*\n\n  storytree workspace <increment\|capability> --reason <text> \[--despite-open-pulls\] \[--despite-local-branches\] \[--new-worktree\]\n/, workspace.stdout + workspace.stderr);
    assert.match(workspace.stdout, /^  storytree workspace attach <increment\|capability> \[--folder <directory>\] \[--ref <commit> --name <name>\] --reason <text>$/m);
    const bare = await world.run(["workspace", "increment_none"]);
    assert.equal(bare.code, 2, bare.stderr);
    assert.match(bare.stderr, /^this needs --reason.*\nusage: storytree workspace <increment\|capability> --reason <text>/, "its bare name runs the declared verb");
  });
  assert.equal(import.meta.resolve("#parts/verbs"), new URL("./parts/verbs.ts", import.meta.url).href, "the command line's #parts/verbs is its composing module");
  assert.deepEqual(new Set(unbundled.parts), new Set(DECLARED));
});

test("1.52 · the command line's #parts/storyKinds is its composing module, gives exactly the record kinds its story dependencies declare under storyKinds: pool-policy, from Agent pool, escape and drill, from CI harvest, measure, from Code measures, pin, from Code map, friction and resteer, from Session management, and feedback, from Surface feedback, and hands Session management's friction closing step through useStoryKinds", async (t) => {
  assert.equal(import.meta.resolve("#parts/storyKinds"), new URL("./parts/story-kinds.ts", import.meta.url).href);
  const { default: storyKinds } = await import("#parts/storyKinds");
  const recordKinds = storyKinds.parts.flatMap((part, index) => "kind" in part ? [{ kind: part.kind, owner: storyKinds.owners[index] }] : []);
  assert.deepEqual(
    [recordKinds.map((part) => part.kind), recordKinds.map((part) => part.owner)],
    [["pool-policy", "escape", "drill", "measure", "pin", "friction", "resteer", "feedback"], ["agent-pool", "ci-harvest", "ci-harvest", "code-measures", "map", "session-management", "session-management", "surface-feedback"]],
  );
  const frictionClosing = frictionParts.find((part) => "remedies" in part)!;
  const closing = storyKinds.parts.flatMap((part, index) => part === frictionClosing ? [{ part, owner: storyKinds.owners[index] }] : []);
  assert.deepEqual(closing, [{ part: frictionClosing, owner: "session-management" }], "the closing step is composed once, as Session management's");
  const handed = storyKinds.parts.flatMap((part, index) => frictionParts.includes(part as never) ? [storyKinds.owners[index]] : []);
  assert.deepEqual(handed, frictionParts.map(() => "session-management"), "every part Session management hands, its two kinds and its closing step, is composed once, as its own");
  t.after(useStoryKinds(storyKinds.parts));
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const remedy = await library.writeKnowledge("friction", { title: "The seed refused", description: "One line", statement: "It refused", evidence: "`pnpm seed` exit code 1", impact: "The seed waits" });
    const fix = await library.addIncrement({ arc: arc.id, title: "Fix the seed", objective: "Fix it", body: "Red then green", remedies: [remedy.id] });
    await library.closeIncrement(fix.id, { pr: "#1", disposition: "landed" });
    const fields = (await library.get(remedy.id))?.fields as { state?: unknown; dischargedBy?: unknown };
    assert.deepEqual([fields.state, fields.dischargedBy], ["resolved", "#1"], "the composed closing step was handed before the project opened");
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

test("1.49 a command that writes a library takes --project, --arc or --increment, at least one: naming none is refused with its usage, saying what to pass, and the write lands in the library named, an arc's own found across the folder's factory's circle, while a project outside it is refused (ADR-1348 D3)", async () => {
  await inWorld(command, async (world) => {
    const [productName, outsideName] = [uniqueProjectName(), uniqueProjectName()];
    const server = await connect({ url: testServerUrl() });
    try {
      const library = await world.library();
      await library.markFactory();
      const product = await server.openProject(productName);
      await product.recordFactory(world.project);
      await server.openProject(outsideName);
      const theirArc = (await product.createArc({ title: "Ricky's site goes live", intent: "Ship it", endState: "It is live" })).id;
      // eslint-disable-next-line storytree/write-names-place -- deliberately placeless: the test sees the write refused
      const arc = ["arc", "new", "--title", "Launch", "--intent", "Ship the site", "--end-state", "It is live"];

      // eslint-disable-next-line storytree/write-names-place -- deliberately placeless: the test sees the write refused
      for (const unnamed of [arc, ["library", "new", "definition", "--term", "Stack", "--meaning", "What runs it"], ["capability", "built", "capability_000000000000"]]) {
        const refused = await world.run(unnamed);
        assert.equal(refused.code, 2, `${unnamed.join(" ")}: ${refused.stderr}`);
        assert.match(refused.stderr, new RegExp(`names where it goes.*this folder's is "${world.project}"`));
        assert.match(refused.stderr, /usage: storytree .*--project <project>/);
      }
      assert.deepEqual((await library.list("arc")).length, 0, "a refused write wrote nothing");

      const own = await world.run([...arc, "--project", world.project]);
      assert.equal(own.code, 0, own.stderr);
      assert.equal((await library.list("arc")).length, 1, "naming the folder's own project writes there");
      const theirs = await world.run([...arc, "--title", "Their launch", "--project", productName]);
      assert.equal(theirs.code, 0, theirs.stderr);
      assert.deepEqual((await product.list("arc")).map((one) => one.fields.title).sort(), ["Ricky's site goes live", "Their launch"], "naming a project its factory builds writes in its library");
      const onTheirs = await world.run(["arc", "increment", "new", "--arc", theirArc, "--title", "Home page", "--objective", "Build it", "--body", "Red then green"]);
      assert.equal(onTheirs.code, 0, onTheirs.stderr);
      assert.equal((await product.list("increment")).length, 1, "the command's own --arc names the place");

      const outside = await world.run([...arc, "--project", outsideName]);
      assert.notEqual(outside.code, 0);
      assert.match(outside.stderr, new RegExp(outsideName));
      assert.equal((await library.list("arc")).length, 1);
    } finally {
      await server.close();
      await dropTestProjects([productName, outsideName]);
    }
  });
});
