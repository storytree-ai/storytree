import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { openActivityLog } from "@storytree/session-management";

import armCheckParts from "./parts/arm-checks.js";
import { BuiltCommand, inWorld, storytree, testServerUrl } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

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

test("1.60 a command that reads records records on its door-answered line the ids of the records it opened, a decision by its id however it was named, and a command that opens none carries no ids", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const term = await library.defineTerm({ term: "Zephyrine alpha", meaning: "Sends the sign-up email" });
    const decision = await library.recordDecision({ title: "Zephyrine beta", text: "Mailgun", status: "accepted" });
    const other = await library.recordDecision({ title: "Quillfeather", text: "Postmark", status: "accepted" });
    const number = String(decision.fields.number);
    const session = { CLAUDE_CODE_SESSION_ID: "opened-1" };
    const commands: Array<{ args: string[]; opened: string[] | undefined }> = [
      { args: ["library", "read", term.id, other.id], opened: [term.id, other.id] },
      { args: ["library", "read", number], opened: [decision.id] },
      { args: ["library", "read", term.id, "--field", "term"], opened: [term.id] },
      { args: ["adr", "pull", decision.id], opened: [decision.id] },
      { args: ["adr", "pull", number], opened: [decision.id] },
      { args: ["library", "find", "Zephyrine"], opened: [term.id, decision.id].sort() },
      { args: ["library", "find", number], opened: [decision.id] },
      { args: ["library", "find", "Nonexistentwordzz"], opened: undefined },
      { args: ["library", "search", "Zephyrine"], opened: undefined },
      { args: ["library", "read", "definition_missing"], opened: undefined },
    ];
    for (const { args, opened } of commands) {
      const ran = await world.run(args, session);
      if (opened !== undefined) assert.equal(ran.code, 0, `${args.join(" ")}: ${ran.stderr}`);
    }

    const log = await openActivityLog(testServerUrl());
    try {
      const lines = await log.lines(world.project, { sessions: ["opened-1"], kinds: ["door-answered"] });
      const said = lines.map((line) => {
        const { opened } = line as Extract<typeof line, { kind: "door-answered" }> & { opened?: string[] };
        return opened === undefined ? undefined : [...opened].sort();
      });
      assert.deepEqual(
        said,
        commands.map(({ opened }) => (opened === undefined ? undefined : [...opened].sort())),
      );
    } finally {
      await log.close();
    }
  });
});

test("1.58 while another connection holds the project's activity lock, a read-only command still prints its answer and exits within a short bound: its own door-answered line waits only that bound for the lock, and is left out when the lock stays held", async () => {
  await inWorld(command, async (world) => {
    await (await world.library()).defineTerm({ term: "Mailer", meaning: "Sends the sign-up email" });
    const bound = 10_000;
    const log = await openActivityLog(testServerUrl());
    try {
      const held = await log.locked(world.project, async () => {
        const started = performance.now();
        const running = world.run(["library", "search", "Mailer"], { CLAUDE_CODE_SESSION_ID: "locked-1" });
        const outcome = await Promise.race([running.then((ran) => ({ ran })), new Promise<{ ran?: undefined }>((resolve) => setTimeout(() => resolve({}), bound))]);
        return { outcome, waited: performance.now() - started, running };
      });
      const { ran } = held.outcome;
      assert.ok(ran !== undefined, `the command was still waiting on the held lock after ${bound} ms`);
      assert.equal(ran.code, 0, ran.stderr);
      assert.match(ran.stdout, /Mailer/);
      assert.ok(held.waited < bound, `the command took ${held.waited} ms`);
      await held.running;
      const lines = await log.lines(world.project, { sessions: ["locked-1"], kinds: ["door-answered"] });
      assert.deepEqual(lines, [], "no door-answered line is written while the lock stays held");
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
    const libraryOwned = await world.run(["library", "owners", "README.md"]);
    const story = await world.run(["story", "show", "--help"]);
    const stories = await world.run(["story", "list", "--help"]);
    const resteers = await world.run(["resteer", "list", "--help"]);
    const claims = await world.run(["claims", "--help"]);
    const sessionClaims = await world.run(["session", "claims", "--help"]);
    const workspaceClaims = await world.run(["workspace", "claims", "--help"]);
    const findText = await world.run(["find-text", "--help"]);
    const fileOwned = await world.run(["file", "owners", "README.md"]);

    assert.equal(waited.code, 0, waited.stderr);
    assert.match(waited.stdout, /storytree wait is storytree arc increment wait\n/);
    assert.match(waited.stdout, /storytree arc increment wait <increment>/);
    assert.equal(shown.code, 0, shown.stderr);
    assert.match(shown.stdout, /storytree adr show is storytree adr pull\n/);
    assert.match(shown.stdout, /storytree adr pull <decision>/);
    assert.equal(owned.code, 0, owned.stderr);
    assert.match(owned.stdout, /storytree file-owners is storytree workspace owners\n/);
    assert.match(owned.stdout, /README\.md: in no story's package/);
    assert.equal(libraryOwned.code, 0, libraryOwned.stderr);
    assert.match(libraryOwned.stdout, /storytree library owners is storytree workspace owners\n/);
    assert.match(libraryOwned.stdout, /README\.md: in no story's package/);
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
    assert.equal(findText.code, 0, findText.stderr);
    assert.match(findText.stdout, /storytree find-text is storytree library exact\n/);
    assert.match(findText.stdout, /storytree library exact <text\|@file> \[--kind <kind>\] \[--field <name>\]/);
    assert.equal(fileOwned.code, 0, fileOwned.stderr);
    assert.match(fileOwned.stdout, /storytree file owners is storytree workspace owners\n/);
    assert.match(fileOwned.stdout, /README\.md: in no story's package/);
    assert.deepEqual(fileOwned.stdout.split(/[\n\r\u2028\u2029]/).filter((line) => line.trimStart().startsWith("owners:")), []);
  });
});

test("1.7 `storytree library find-text` is pointed to `storytree library exact` and `storytree pool status` to `storytree session list`, each answering as the pointed command with its usage", async () => {
  await inWorld(command, async (world) => {
    const findText = await world.run(["library", "find-text", "--help"]);
    const poolStatus = await world.run(["pool", "status", "--help"]);

    assert.equal(findText.code, 0, findText.stderr);
    assert.match(findText.stdout, /storytree library find-text is storytree library exact\n/);
    assert.match(findText.stdout, /storytree library exact <text\|@file> \[--kind <kind>\] \[--field <name>\]/);
    assert.equal(poolStatus.code, 0, poolStatus.stderr);
    assert.match(poolStatus.stdout, /storytree pool status is storytree session list\n/);
    assert.match(poolStatus.stdout, /storytree session list \[--all\] \[--json\]/);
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

const kindsNamed = (said: string): string[] => said.split("\n").find((line) => line.includes("the record types are "))?.split("the record types are ")[1]?.trimEnd().split(", ") ?? [];

test("1.36 · library kinds runs library list with the words after it: its --help answer says so, and bare it is refused with exit 2 naming every record kind", async () => {
  await inWorld(command, async (world) => {
    const helped = await world.run(["library", "kinds", "--help"]);
    assert.equal(helped.code, 0, helped.stderr);
    assert.match(helped.stdout, /storytree library kinds is storytree library list\n/);
    assert.match(helped.stdout, /storytree library list <kind>/);

    const unknown = await world.run(["library", "list", "nosuchkind"]);
    const named = kindsNamed(unknown.stderr);
    assert.ok(named.includes("decision") && named.includes("friction"), unknown.stderr);

    const bare = await world.run(["library", "kinds"]);
    assert.equal(bare.code, 2, bare.stderr);
    assert.match(bare.stderr, /usage: storytree library list <kind>/);
    assert.deepEqual(kindsNamed(bare.stderr).sort(), [...named].sort(), bare.stderr);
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
