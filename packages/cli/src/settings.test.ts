import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { arcSurfaces } from "@storytree/arc-surface/surfaces";
import { forestSurfaces } from "@storytree/map-renderer/surfaces";
import { sessionsSurfaces } from "@storytree/sessions-list/surfaces";
import { readSettings } from "@storytree/project-and-caller";
import { removeTemp } from "@storytree/test-waits";
import unbundled from "./parts/surfaces.js";
import { projectRecords } from "./door/mount.js";

import { BuiltCommand, inWorld, storytree } from "./testing/cli.js";

const command = new BuiltCommand();
before(() => command.build());
after(() => command.remove());

test("settings 10.1–10.6: the offline CLI shows, persists and refuses invalid changes, the library location included", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });

  const defaults = await invoke(["settings", "show"]);
  assert.equal(defaults.code, 0, defaults.stderr);
  assert.match(defaults.stdout, /context-guidance.*600000.*default/);
  assert.match(defaults.stdout, /idle-after.*30m.*default/);

  const set = await invoke(["settings", "set", "context-guidance", "400000"]);
  assert.equal(set.code, 0, set.stderr);
  assert.match(set.stdout, /context-guidance.*400000.*set/);
  const file = path.join(home, "settings.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { "context-guidance": 400_000 });
  assert.equal(readSettings(home)["context-guidance"].value, 400_000);
  assert.equal(readSettings(home)["context-guidance"].source, "set");

  const show = await invoke(["settings", "show"]);
  assert.equal(show.code, 0, show.stderr);
  assert.match(show.stdout, /context-guidance.*400000.*set/);
  assert.match(show.stdout, /positive whole number/);
  assert.match(show.stdout, /tokens/);
  assert.match(show.stdout, /default.*600000/);
  assert.match(show.stdout, /soft/i);

  const help = await invoke([]);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^[ \t]+settings\b/m);
  const family = await invoke(["settings"]);
  assert.match(family.stdout, /storytree settings show/);
  assert.match(family.stdout, /storytree settings set <name> <value>/);

  for (const args of [["show", "extra"], ["set", "context-guidance"], ["set", "context-guidance", "1", "extra"], ["show", "--unknown=yes"]]) {
    const refused = await invoke(["settings", ...args]);
    assert.equal(refused.code, 2, refused.stderr);
    assert.match(refused.stderr, /usage: storytree settings/);
    assert.equal(readSettings(home)["context-guidance"].value, 400_000);
  }

  const before = readFileSync(file, "utf8");
  for (const [name, value, reason] of [["quiet-time", "1", /unknown setting/i], ["context-guidance", "-1", /positive whole number/i]] as const) {
    const refused = await invoke(["settings", "set", name, value]);
    assert.equal(refused.code, 1, refused.stderr);
    assert.match(refused.stderr, reason);
    assert.equal(readFileSync(file, "utf8"), before);
  }

  writeFileSync(file, '{"context-guidance":null}');
  for (const args of [["show"], ["set", "context-guidance", "400000"]]) {
    const refused = await invoke(["settings", ...args]);
    assert.equal(refused.code, 1, refused.stderr);
    assert.match(refused.stderr, /invalid settings file/i);
    assert.ok(refused.stderr.includes(file), refused.stderr);
    assert.equal(readFileSync(file, "utf8"), '{"context-guidance":null}');
  }

  writeFileSync(file, "{}");
  assert.match((await invoke(["settings", "show"])).stdout, /library: local \(default\)/);
  const remote = await invoke(["settings", "set", "library", "postgres", "postgres://me@db.example.com:5432/postgres"]);
  assert.equal(remote.code, 0, remote.stderr);
  assert.match(remote.stdout, /library: postgres postgres:\/\/me@db\.example\.com:5432\/postgres \(its password the key postgres\) \(set\)/);
  assert.match((await invoke(["settings", "show"])).stdout, /library: postgres .* \(set\)/);
  const saved = readFileSync(file, "utf8");
  const refused = await invoke(["settings", "set", "library", "cloudsql", "my-project:australia-southeast1:my-instance", "you@example.com"]);
  assert.equal(refused.code, 1, refused.stderr);
  assert.match(refused.stderr, /Cloud SQL is no longer built into storytree/);
  assert.equal(readFileSync(file, "utf8"), saved);
  const local = await invoke(["settings", "set", "library", "local"]);
  assert.equal(local.code, 0, local.stderr);
  assert.match(local.stdout, /library: local \(set\)/);
  const idle = await invoke(["settings", "set", "idle-after", "10m"]);
  assert.equal(idle.code, 0, idle.stderr);
  assert.match(idle.stdout, /idle-after.*10m.*set/);
  assert.equal(readSettings(home)["idle-after"].value, "10m");
  assert.match((await invoke(["settings", "show"])).stdout, /idle-after.*10m.*set/);
  const idleSaved = readFileSync(file, "utf8");
  for (const value of ["soon", "0m", "-5m"]) {
    const refused = await invoke(["settings", "set", "idle-after", value]);
    assert.equal(refused.code, 1, refused.stderr);
    assert.match(refused.stderr, /idle-after.*positive duration/i);
    assert.equal(readFileSync(file, "utf8"), idleSaved);
  }
});

test("settings: the app's surfaces are listed and switched from the command line (ADR-0750)", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });

  const shown = await invoke(["settings", "show"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /Sessions \(sessions\): on \(default\)/);
  assert.match(shown.stdout, /Forest globe \(globe\): always on/);

  const off = await invoke(["settings", "set", "surface", "sessions", "off"]);
  assert.equal(off.code, 0, off.stderr);
  assert.match(off.stdout, /Sessions \(sessions\): off \(set\)/);
  assert.deepEqual(JSON.parse(readFileSync(path.join(home, "settings.json"), "utf8")), { surfaces: { sessions: { on: false } } });

  const refused = await invoke(["settings", "set", "surface", "globe", "off"]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /always on/);
});

test("1.20 · `storytree settings show` lists the surfaces its story packages' manifests name, composed into its bundle by the plugin loader, and the same run unbundled: the forest's, the sessions list's, then the arc surface's", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shown = await storytree(command.script, ["settings", "show"], { cwd: dir, home: path.join(dir, "home") });
  assert.equal(shown.code, 0, shown.stderr);
  const expected = [...forestSurfaces, ...sessionsSurfaces, ...arcSurfaces];
  const listed = [...shown.stdout.split("Surfaces of the app")[1]!.matchAll(/^  .+ \(([\w-]+)\): /gm)].map((line) => line[1]);
  assert.deepEqual(listed, expected.map((surface) => surface.id), "the bundle's Surfaces, in the menu's order");
  assert.equal(import.meta.resolve("#parts/surfaces"), new URL("./parts/surfaces.ts", import.meta.url).href, "the command line's #parts/surfaces is its composing module");
  assert.deepEqual(unbundled.parts, expected);
});

test("1.37 · a family a switched-off part declares is not listed, and asking for it says it is switched off, because of which part, and how to switch it on; `settings` stays mounted, the way back", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-parts-off-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });

  const off = await invoke(["settings", "set", "module", "arc-surface", "off"]);
  assert.equal(off.code, 0, off.stderr);
  assert.match(off.stdout, /Switched off on this computer: app \(with arc-surface, which it stands on\), arc-surface, forest \(with arc-surface/);
  assert.match(off.stdout, /map-renderer \(with arc-surface, which it stands on\)/, "the forest's surfaces are the map renderer's, so it is listed beside the forest as standing on the arc surface");

  const listed = await invoke([]);
  assert.equal(listed.code, 0, listed.stderr);
  for (const family of ["arc", "question", "app"]) assert.doesNotMatch(listed.stdout, new RegExp(`^  ${family}\\b`, "m"), family);
  assert.match(listed.stdout, /^  settings\b/m);
  assert.match(listed.stdout, /^  library\b/m);

  const arc = await invoke(["arc", "list"]);
  assert.equal(arc.code, 1, arc.stdout);
  assert.match(arc.stderr, /storytree arc is not mounted: arc-surface is switched off on this computer\. Switch it on with: storytree settings set module arc-surface on/);
  const app = await invoke(["app"]);
  assert.match(app.stderr, /app is switched off on this computer because arc-surface, which it stands on, is off/);

  const on = await invoke(["settings", "set", "module", "arc-surface", "on"]);
  assert.equal(on.code, 0, on.stderr);
  assert.match((await invoke([])).stdout, /^  arc\b/m);

  const mapOff = await invoke(["settings", "set", "module", "map", "off"]);
  assert.equal(mapOff.code, 0, mapOff.stderr);
  const withoutMap = await invoke([]);
  for (const family of ["map", "affected"]) assert.doesNotMatch(withoutMap.stdout, new RegExp(`^  ${family}\\b`, "m"), family);
  const map = await invoke(["map", "--select", "story:any"]);
  assert.equal(map.code, 1, map.stdout);
  assert.match(map.stderr, /storytree map is not mounted: map is switched off on this computer\. Switch it on with: storytree settings set module map on/);
});

test("1.59 · a family two parts declare under one name is listed and run as one family holding both parts' verbs; with one part switched off, only its verbs go, each refused as switched off naming its part, and the family stays listed with the other part's verbs", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-merged-family-"));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });
  const verbLines = (stdout: string) => [...stdout.matchAll(/^ {2}storytree schedule (due|ran|prep-wake)\b/gm)].map((line) => line[1]);

  const listedOn = await invoke([]);
  assert.equal(listedOn.code, 0, listedOn.stderr);
  assert.equal(listedOn.stdout.match(/^ {2}schedule\b/gm)?.length, 1, "one schedule family is listed, not one per part");
  const family = await invoke(["schedule"]);
  assert.deepEqual(verbLines(family.stdout).sort(), ["due", "prep-wake", "ran"], family.stdout + family.stderr);

  assert.equal((await invoke(["settings", "set", "module", "arc-surface", "off"])).code, 0);
  const listedOff = await invoke([]);
  assert.equal(listedOff.code, 0, listedOff.stderr);
  assert.equal(listedOff.stdout.match(/^ {2}schedule\b/gm)?.length, 1, "the family stays listed with arc-surface off");
  assert.doesNotMatch(listedOff.stdout, /^ {2}arc\b/m, "arc-surface's own families are gone");
  const remaining = await invoke(["schedule"]);
  assert.deepEqual(verbLines(remaining.stdout).sort(), ["due", "ran"], remaining.stdout + remaining.stderr);

  const due = await invoke(["schedule", "due"]);
  assert.doesNotMatch(due.stderr, /switched off|not mounted/, "schedule due is not refused as switched off");
  const prep = await invoke(["schedule", "prep-wake", "--precheck"]);
  assert.equal(prep.code, 1, prep.stdout + prep.stderr);
  assert.match(prep.stderr, /prep-wake/);
  assert.match(prep.stderr, /arc-surface is switched off on this computer/);
  assert.match(prep.stderr, /storytree settings set module arc-surface on/);

  assert.equal((await invoke(["settings", "set", "module", "arc-surface", "on"])).code, 0);
  assert.deepEqual(verbLines((await invoke(["schedule"])).stdout).sort(), ["due", "prep-wake", "ran"], "switching it on brings its verb back into the same family");
});

test("1.41 · with CI health switched off, `storytree` starts and lists every family but its, asking for it says it is switched off, and `project delete` is handed no project records, no base part keeping any now code review is a factory plugin's (ADR-1170 D2, ADR-1209)", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-review-off-"));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });

  const listed = await invoke([]);
  assert.match(listed.stdout, /^  health\b/m, "health is listed with it on");
  assert.deepEqual(await projectRecords(home), [], "no base part hands project delete records of its own");

  assert.equal((await invoke(["settings", "set", "module", "ci-health", "off"])).code, 0);
  const off = await invoke([]);
  assert.equal(off.code, 0, off.stderr);
  assert.doesNotMatch(off.stdout, /^  health\b/m, "health is not listed");
  for (const family of ["library", "arc", "workspace", "project", "settings"]) assert.match(off.stdout, new RegExp(`^  ${family}\\b`, "m"), `${family} is still listed`);
  const health = await invoke(["health", "worklist"]);
  assert.equal(health.code, 1, health.stdout);
  assert.match(health.stderr, /storytree health is not mounted: ci-health is switched off on this computer/);
  assert.deepEqual(await projectRecords(home), [], "still none with it off");
});

function healthPlugin(dir: string, name = "my-health"): string {
  const folder = path.join(dir, "factory");
  const plugin = path.join(folder, "plugins", name);
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name, type: "module", exports: { "./verbs": "./verbs.js" }, storytree: { interface: 1, verbs: [{ from: "./verbs", export: "families" }] } }));
  writeFileSync(path.join(plugin, "verbs.js"), `const check = {
  consumers: ["agent", "user"],
  command: { family: "health", name: "check", summary: "my own health check" },
  tool: { name: "my_health_check", description: "my own health check" },
  inputs: {},
  callerless: true,
  act: async (_input, place) => ({ text: "my health is fine in " + place.folder }),
};
export const families = [{ name: "health", summary: "my own health, from my factory", order: 18, verbs: [check] }];
`);
  return folder;
}

test("plugin-loader 4.3 · 5.15 · through the command line, `settings set module ci-health plugin my-health` names what ci-health takes away and what my-health adds in its place, and `plugin check my-health --for ci-health` lists ci-health's commands my-health lacks", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-taken-")));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });
  assert.equal((await invoke(["settings", "set", "factory", healthPlugin(dir)])).code, 0);

  const switched = await invoke(["settings", "set", "module", "ci-health", "plugin", "my-health"]);
  assert.equal(switched.code, 0, switched.stderr);
  assert.match(switched.stdout, /^ci-health takes away the command family health: health worklist, health ci\b/m);
  assert.match(switched.stdout, /^my-health adds in its place the command family health: health check; and the tool my_health_check\.$/m);
  const checked = await invoke(["plugin", "check", "my-health", "--for", "ci-health"]);
  assert.equal(checked.code, 0, checked.stderr);
  assert.match(checked.stdout, /^my-health stands in for ci-health, which provides what my-health does not: the commands health worklist, health ci\b/m);
});

test("plugin-loader 5.19 · a factory plugin named ci-health, switched in with `settings set module ci-health plugin ci-health`, mounts its own health family alone in ci-health's place, runs, and is said to add its own commands, not ci-health's", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-same-name-")));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });
  assert.equal((await invoke(["settings", "set", "factory", healthPlugin(dir, "ci-health")])).code, 0);

  const switched = await invoke(["settings", "set", "module", "ci-health", "plugin", "ci-health"]);
  assert.equal(switched.code, 0, switched.stderr);
  assert.match(switched.stdout, /^ci-health adds in its place the command family health: health check; and the tool my_health_check\.$/m);
  const listed = (await invoke([])).stdout;
  const health = [...listed.matchAll(/^  health\b.*$/gm)].map((line) => line[0]);
  assert.equal(health.length, 1, listed);
  assert.match(health[0]!, /my own health, from my factory$/, "the plugin's family, not ci-health's");
  const ran = await invoke(["health", "check"]);
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.stdout.trim().split("\n")[0], `my health is fine in ${dir}`);
});

test("1.47 · a family only a factory plugin this computer does not name declares is refused with which plugin holds it and the settings command that names it; once named it runs, and a word no plugin declares is refused as before", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-unnamed-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });
  assert.equal((await invoke(["plugin", "new", "my-extra"])).code, 0);

  const refused = await invoke(["my-extra", "hello"]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /storytree has no "my-extra": it is a family of the factory plugin my-extra, which this computer does not name\./);
  assert.match(refused.stderr, /storytree settings set module my-extra plugin my-extra/);
  assert.match((await invoke(["nowhere-family"])).stderr, /storytree has no "nowhere-family"\n/);

  assert.equal((await invoke(["settings", "set", "module", "my-extra", "plugin", "my-extra"])).code, 0);
  assert.equal((await invoke(["my-extra", "hello"])).code, 0);

  writeFileSync(path.join(home, "settings.json"), "{ not json");
  const unread = await invoke(["my-extra", "hello"]);
  assert.match(unread.stderr, /storytree has no "my-extra"\n/, "a settings file that cannot be read names no plugin, and the word is refused as before");
});

test("1.55 · a family asked for while a factory plugin this computer names cannot be loaded is refused naming that plugin, why it failed, and `pnpm storytree` with the same words and --checkout the git top-level of the folder it ran in, to be run from the storytree checkout that folder's `storytree` link resolves to", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-unloadable-")));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const folder = healthPlugin(dir, "my-broken");
  writeFileSync(path.join(folder, "plugins", "my-broken", "verbs.js"), `import "./missing-helper.js";\nexport const families = [];\n`);
  const storytreeCheckout = path.join(dir, "storytree-checkout");
  const worktree = path.join(dir, "worktree");
  const inside = path.join(worktree, "packages", "deep");
  mkdirSync(storytreeCheckout);
  mkdirSync(inside, { recursive: true });
  symlinkSync(storytreeCheckout, path.join(worktree, "storytree"), "junction");
  execFileSync("git", ["init", "-q", worktree], { stdio: "ignore" });
  const invoke = (args: string[], cwd: string) => storytree(command.script, args, { cwd, home });
  assert.equal((await invoke(["settings", "set", "factory", folder], dir)).code, 0);
  assert.equal((await invoke(["settings", "set", "module", "ci-health", "plugin", "my-broken"], dir)).code, 0);

  const refused = await invoke(["quality", "brief", "increment_x", "--slice", "code"], inside);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /my-broken/);
  assert.match(refused.stderr, /missing-helper/);
  assert.ok(refused.stderr.includes(`pnpm storytree quality brief increment_x --slice code --checkout ${worktree}`), refused.stderr);
  assert.ok(refused.stderr.includes(storytreeCheckout), refused.stderr);
});

test("1.55 · the same refusal, asked from a folder that is no git checkout and holds no `storytree` link, names that folder in --checkout and says to run it from a storytree checkout", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-unloadable-bare-")));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const folder = healthPlugin(dir, "my-broken");
  writeFileSync(path.join(folder, "plugins", "my-broken", "verbs.js"), `import "./missing-helper.js";\nexport const families = [];\n`);
  const bare = path.join(dir, "bare");
  mkdirSync(bare);
  const invoke = (args: string[], cwd: string) => storytree(command.script, args, { cwd, home });
  assert.equal((await invoke(["settings", "set", "factory", folder], dir)).code, 0);
  assert.equal((await invoke(["settings", "set", "module", "ci-health", "plugin", "my-broken"], dir)).code, 0);

  const refused = await invoke(["quality", "brief", "increment_x"], bare);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /my-broken/);
  assert.ok(refused.stderr.includes(`pnpm storytree quality brief increment_x --checkout ${bare}`), refused.stderr);
  assert.ok(refused.stderr.includes("from a storytree checkout"), refused.stderr);
});

function makeStale(dir: string, factory: string): void {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "ignore" });
  const origin = path.join(dir, "origin.git");
  git(dir, "init", "-q", "--bare", origin);
  git(factory, "init", "-q", "-b", "main");
  git(factory, "add", "-A");
  git(factory, "commit", "-q", "-m", "my-health");
  git(factory, "remote", "add", "origin", origin);
  git(factory, "push", "-q", "-u", "origin", "main");
  const elsewhere = path.join(dir, "elsewhere");
  git(dir, "clone", "-q", "--", origin, elsewhere);
  for (const later of ["later-1.md", "later-2.md"]) {
    writeFileSync(path.join(elsewhere, later), later);
    git(elsewhere, "add", later);
    git(elsewhere, "commit", "-q", "-m", later);
  }
  git(elsewhere, "push", "-q", "origin", "HEAD:main");
  git(factory, "fetch", "-q", "origin", "main");
  for (const mine of ["mine-1.txt", "mine-2.txt", "mine-3.txt"]) writeFileSync(path.join(factory, mine), mine);
}

function placedInCheckout(dir: string): { readonly checkout: string; readonly script: string } {
  const checkout = path.join(dir, "checkout");
  cpSync(command.dir, path.join(checkout, "dist"), { recursive: true });
  writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ name: "storytree" }));
  return { checkout, script: path.join(checkout, "dist", path.basename(command.script)) };
}

test("plugin-loader 5.25 · a command a factory plugin adds, run from a factory clone 2 commits behind origin/main with 3 changed paths, says so first on standard error with STORYTREE_FACTORY=<worktree>, and still answers as it would; a built-in command says nothing", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-stale-factory-")));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const factory = healthPlugin(dir);
  makeStale(dir, factory);
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home, env: { STORYTREE_FACTORY: factory } });
  assert.equal((await invoke(["settings", "set", "module", "ci-health", "plugin", "my-health"])).code, 0);

  const ran = await invoke(["health", "check"]);
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.stdout.trim().split("\n")[0], `my health is fine in ${dir}`);
  const first = ran.stderr.split("\n")[0]!;
  assert.ok(first.includes(factory), `the first line on standard error names the factory folder ${factory}:\n${ran.stderr}`);
  assert.match(first, /behind origin\/main by 2 commits/);
  assert.match(first, /\b3 changed paths\b/);
  assert.match(first, /STORYTREE_FACTORY=/);

  const builtIn = await invoke(["settings", "show"]);
  assert.equal(builtIn.code, 0, builtIn.stderr);
  assert.doesNotMatch(builtIn.stderr, /behind origin\/main|changed paths|STORYTREE_FACTORY=/);
});

test("plugin-loader 5.25 · a command whose plugin loads from the running checkout's own factory/ says nothing of this computer's stale, changed clone or of the checkout's changed paths; one whose plugin only the clone holds still warns", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-own-factory-")));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const clone = healthPlugin(dir);
  const own = placedInCheckout(dir);
  const invoke = (script: string, args: string[]) => storytree(script, args, { cwd: dir, home, env: { STORYTREE_FACTORY: "" } });
  for (const args of [["settings", "set", "factory", clone], ["plugin", "new", "my-extra"], ["settings", "set", "module", "ci-health", "plugin", "my-health"], ["settings", "set", "module", "my-extra", "plugin", "my-extra"]]) {
    const set = await invoke(command.script, args);
    assert.equal(set.code, 0, set.stderr);
  }
  makeStale(dir, clone);
  const verbs = path.join(healthPlugin(own.checkout), "plugins", "my-health", "verbs.js");
  writeFileSync(verbs, readFileSync(verbs, "utf8").replace("my health is fine", "the checkout's health is fine"));
  execFileSync("git", ["init", "-q", own.checkout], { stdio: "ignore" });

  const fromCheckout = await invoke(own.script, ["health", "check"]);
  assert.equal(fromCheckout.code, 0, fromCheckout.stderr);
  assert.equal(fromCheckout.stdout.trim().split("\n")[0], `the checkout's health is fine in ${dir}`);
  assert.doesNotMatch(fromCheckout.stderr, /behind origin\/main|changed path|STORYTREE_FACTORY=/);

  const fromClone = await invoke(own.script, ["my-extra", "hello"]);
  assert.equal(fromClone.code, 0, fromClone.stderr);
  const first = fromClone.stderr.split("\n")[0]!;
  assert.ok(first.includes(clone), fromClone.stderr);
  assert.match(first, /behind origin\/main by 2 commits/);
});

test("1.40 · with a factory folder chosen and `settings set module ci-health plugin my-health`, the command line lists and runs the factory plugin's family where ci-health's was, its verb handed the door's place; `settings set module ci-health on` mounts ci-health's own again", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-stand-in-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });
  const folder = healthPlugin(dir);

  assert.equal((await invoke(["settings", "set", "factory", folder])).code, 0);
  const standIn = await invoke(["settings", "set", "module", "ci-health", "plugin", "my-health"]);
  assert.equal(standIn.code, 0, standIn.stderr);
  assert.match(standIn.stdout, /ci-health \(my-health stands in for it\)/);

  assert.match((await invoke([])).stdout, /^  health\s+my own health, from my factory$/m);
  const ran = await invoke(["health", "check"]);
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.stdout.trim().split("\n")[0], `my health is fine in ${dir}`);
  assert.match((await invoke(["settings", "show"])).stdout, /^  ci-health: off, my-health stands in for it \(switched (by session \S+ )?from the command line, \d{4}-\d\d-\d\dT[^)]*\)$/m);

  assert.equal((await invoke(["settings", "set", "module", "ci-health", "on"])).code, 0);
  const restored = (await invoke([])).stdout;
  assert.doesNotMatch(restored, /my own health/);
  assert.match(restored, /^  health\s+the health worklist, and reading a project's CI/m, "ci-health's own family is mounted again");
  assert.notEqual((await invoke(["health", "check"])).code, 0, "and the plugin's verb is gone with it");
});

test("plugin-loader 5.13 · a fresh `plugin new my-extra`, with no --for, is added with `settings set module my-extra plugin my-extra`: the command line lists and runs its verb, `settings show` says the plugin adds it, and `settings set module my-extra on` takes it away again", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "storytree-added-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  const invoke = (args: string[]) => storytree(command.script, args, { cwd: dir, home });

  const made = await invoke(["plugin", "new", "my-extra"]);
  assert.equal(made.code, 0, made.stderr);
  const added = await invoke(["settings", "set", "module", "my-extra", "plugin", "my-extra"]);
  assert.equal(added.code, 0, added.stderr);
  assert.match(added.stdout, /^Added on this computer: my-extra \(by the factory plugin my-extra\)\./m);

  assert.match((await invoke([])).stdout, /^  my-extra\s+what my-extra adds$/m);
  const ran = await invoke(["my-extra", "hello"]);
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.stdout.trim().split("\n")[0], `my-extra is mounted, called in ${dir}`);
  assert.match((await invoke(["settings", "show"])).stdout, /^  my-extra: added by the factory plugin my-extra \(switched /m);

  assert.equal((await invoke(["settings", "set", "module", "my-extra", "on"])).code, 0);
  assert.doesNotMatch((await invoke([])).stdout, /what my-extra adds/);
  assert.notEqual((await invoke(["my-extra", "hello"])).code, 0, "and its verb is gone with it");
});

test("1.44 · a factory plugin mounted in a switched-off part's place writes its own kind of record through the command line, which opens the project with the kinds the plugin declares, and library read reads it live; with the part switched on again it reads dormant (ADR-1178 D3)", async () => {
  await inWorld(command, async (world) => {
    const folder = path.join(world.elsewhere, "factory");
    const plugin = path.join(folder, "plugins", "my-health");
    mkdirSync(plugin, { recursive: true });
    const reading = { kind: "my-health.reading", version: 1, fields: { type: "object", properties: { words: { type: "string" } }, required: ["words"] }, writers: ["my_health"] };
    writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-health", type: "module", exports: { "./verbs": "./verbs.js" }, storytree: { interface: 1, verbs: [{ from: "./verbs", export: "families" }], recordKinds: [reading] } }));
    writeFileSync(path.join(plugin, "verbs.js"), `const note = {
  consumers: ["agent", "user"],
  command: { family: "health", name: "note", summary: "keep a health reading" },
  tool: { name: "my_health_note", description: "keep a health reading" },
  inputs: { words: { kind: "text", word: 0, describe: "the reading" } },
  act: async ({ words }, { library, writer }) => ({ text: (await library.createPluginRecord("my-health.reading", { words }, writer)).id }),
};
export const families = [{ name: "health", summary: "my own health, from my factory", order: 18, verbs: [note] }];
`);
    assert.equal((await world.run(["settings", "set", "factory", folder])).code, 0);
    assert.equal((await world.run(["settings", "set", "module", "ci-health", "plugin", "my-health"])).code, 0);

    const noted = await world.run(["health", "note", "steady"]);
    assert.equal(noted.code, 0, noted.stderr);
    const id = noted.stdout.trim().split("\n")[0]!;
    const live = await world.run(["library", "read", id]);
    assert.equal(live.code, 0, live.stderr);
    assert.match(live.stdout, /^my-health\.reading_\S+  \[my-health\.reading\]  schema 1$/m);
    assert.match(live.stdout, /^words: steady$/m);

    assert.equal((await world.run(["settings", "set", "module", "ci-health", "on"])).code, 0);
    const dormant = await world.run(["library", "read", id]);
    assert.equal(dormant.code, 0, dormant.stderr);
    assert.match(dormant.stdout, /\[my-health\.reading\]  schema 1  dormant: its plugin is not mounted on this computer$/m);
  });
});

function keepsReadings(plugin: string): void {
  mkdirSync(plugin, { recursive: true });
  const reading = { kind: "my-health.reading", version: 1, fields: { type: "object", properties: { words: { type: "string" } }, required: ["words"] }, writers: ["my_health"] };
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-health", type: "module", exports: { "./verbs": "./verbs.js" }, storytree: { interface: 1, verbs: [{ from: "./verbs", export: "families" }], recordKinds: [reading] } }));
  writeFileSync(path.join(plugin, "verbs.js"), `const note = {
  consumers: ["agent", "user"],
  command: { family: "my-health", name: "note", summary: "keep a health reading" },
  tool: { name: "my_health_note", description: "keep a health reading" },
  inputs: { words: { kind: "text", word: 0, describe: "the reading" } },
  act: async ({ words }, { library, writer }) => ({ text: (await library.createPluginRecord("my-health.reading", { words }, writer)).id }),
};
export const families = [{ name: "my-health", summary: "my own health, from my factory", order: 18, verbs: [note] }];
`);
}

test("1.46 · library list of a plugin's kind this computer does not mount says how many records of it the library holds, that they are dormant here, and the command that mounts the plugin from this computer's factory, or that the factory has no such plugin (ADR-1178 D3)", async () => {
  await inWorld(command, async (world) => {
    const folder = path.join(world.elsewhere, "factory");
    const plugin = path.join(folder, "plugins", "my-health");
    keepsReadings(plugin);
    assert.equal((await world.run(["settings", "set", "factory", folder])).code, 0);
    assert.equal((await world.run(["settings", "set", "module", "my-health", "plugin", "my-health"])).code, 0);
    assert.equal((await world.run(["my-health", "note", "steady"])).code, 0);
    assert.match((await world.run(["library", "list", "my-health.reading"])).stdout, /^1 my-health\.reading records:$/m, "mounted, it lists as before");

    assert.equal((await world.run(["settings", "set", "module", "my-health", "on"])).code, 0);
    const dormant = await world.run(["library", "list", "my-health.reading"]);
    assert.equal(dormant.code, 0, dormant.stderr);
    assert.match(dormant.stdout, /^1 my-health\.reading record is dormant here: its plugin, my-health, is not mounted on this computer; mount it with storytree settings set module my-health plugin my-health\.$/m);
    rmSync(plugin, { recursive: true, force: true });
    const absent = await world.run(["library", "list", "my-health.reading"]);
    assert.match(absent.stdout, /^1 my-health\.reading record is dormant here: its plugin, my-health, is not mounted on this computer; my-health is not in this computer's factory, so it cannot be mounted here\.$/m);
  });
});

test("plugin-loader 5.30 · library list does not say a dormant plugin is missing from this computer's factory when only the running checkout's own factory/ holds it", async () => {
  await inWorld(command, async (world) => {
    const own = placedInCheckout(world.elsewhere);
    keepsReadings(path.join(own.checkout, "factory", "plugins", "my-health"));
    const run = (args: string[]) => storytree(own.script, args, { cwd: world.folder, home: world.home, env: { STORYTREE_FACTORY: "" } });
    for (const args of [["settings", "set", "module", "my-health", "plugin", "my-health"], ["my-health", "note", "steady"], ["settings", "set", "module", "my-health", "on"]]) {
      const ran = await run(args);
      assert.equal(ran.code, 0, ran.stderr);
    }
    const dormant = await run(["library", "list", "my-health.reading"]);
    assert.equal(dormant.code, 0, dormant.stderr);
    assert.match(dormant.stdout, /^1 my-health\.reading record is dormant here: its plugin, my-health, is not mounted on this computer; mount it with storytree settings set module my-health plugin my-health\.$/m);
  });
});

test("1.39 · `settings set system roles off` leaves the project's roles out of what `library list` and `library search` give at the next command, and `library read` still reads one by its id; a role switched on by its title shows again; `settings show` lists what is off and on (ADR-1092 D2)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const note = await library.writeKnowledge("principle", { title: "Mail kindly", description: "Mail kindly", statement: "Send kind mail", why: "Why", howToApply: "How" });
    const role = await library.writeKnowledge("agent", { title: "Mailer", description: "Sends mail", oneLine: "Sends mail", role: "Mailer", outcome: "Mail sent", context: [note.id], tools: "Mailgun", workflow: "Send the mail" });

    const off = await world.run(["settings", "set", "system", "roles", "off"]);
    assert.equal(off.code, 0, off.stderr);
    assert.match(off.stdout, /^  off: roles$/m);
    const roles = await world.run(["library", "list", "agent"]);
    assert.equal(roles.code, 0, roles.stderr);
    assert.ok(!roles.stdout.includes(role.id), roles.stdout);
    const notes = await world.run(["library", "list", "principle"]);
    assert.ok(notes.stdout.includes(note.id), notes.stdout);
    const searched = await world.run(["library", "search", "mail"]);
    assert.equal(searched.code, 0, searched.stderr);
    assert.ok(!searched.stdout.includes(role.id) && searched.stdout.includes(note.id), searched.stdout);
    const read = await world.run(["library", "read", role.id]);
    assert.equal(read.code, 0, read.stderr);
    assert.ok(read.stdout.includes("Send the mail"), read.stdout);

    const on = await world.run(["settings", "set", "system", "Mailer", "on"]);
    assert.equal(on.code, 0, on.stderr);
    assert.ok((await world.run(["library", "list", "agent"])).stdout.includes(role.id));
    const shown = await world.run(["settings", "show"]);
    assert.match(shown.stdout, /^  off: roles\n  on: Mailer$/m);
  });
});
