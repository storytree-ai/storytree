import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { VerbRefusal } from "@storytree/library/verbs";

import { withTempDir } from "../testing/folders.js";
import { partsSaid, switchedSaid, switchPart } from "./parts.js";
import * as settings from "./settings.js";
import { factoryFolder, makeFactoryFolder, readStandIns, setFactory } from "./settings.js";

const parts = ["arc-surface", "forest", "library", "project-and-caller"];

test("2.17 `settings set module <module> off` switches a module of the host off and `on` back on, saying every module now off with the module each stands on and that hosts take it as they start, and `settings show` lists each module on, off, off with another or always on; the core, a module the host lacks and a state but on or off are refused, saving nothing", async () => {
  await withTempDir((home) => {
    const file = path.join(home, "settings.json");

    assert.deepEqual(switchPart("forest", "off", parts, home), ["forest"]);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { "modules-off": ["forest"] });
    const switched = new Map([["forest", "forest"], ["arc-surface", "forest"]]);
    const said = switchedSaid(switched);
    assert.match(said, /^Switched off on this computer: arc-surface \(with forest, which it stands on\), forest\./);
    assert.match(said, /restart/i, "a host reads the setting as it starts");
    const shown = partsSaid(parts, switched);
    assert.match(shown, /^  arc-surface: off, with forest$/m);
    assert.match(shown, /^  forest: off$/m);
    assert.match(shown, /^  library: always on \(the core\)$/m);
    assert.match(partsSaid(parts, new Map()), /^  forest: on$/m);

    assert.deepEqual(switchPart("forest", "on", parts, home), []);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { "modules-off": [] });
    assert.match(switchedSaid(new Map()), /^No module is switched off on this computer\./);

    for (const [part, state, refusal] of [["library", "off", /library is the core/], ["lag", "off", /no module called lag.*arc-surface, forest\.$/], ["forest", "maybe", /on or off/]] as const) {
      assert.throws(() => switchPart(part, state, parts, home), (error: unknown) => error instanceof Error && refusal.test(error.message));
    }
    assert.throws(() => switchPart("forest", "maybe", parts, home), (error: unknown) => error instanceof VerbRefusal && error.misuse === true);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { "modules-off": [] }, "a refused switch saves nothing");
  });
});

test("2.20 `settings set factory <folder>` chooses this computer's factory folder, an existing folder, saved as its full path: an empty one is given the factory's shape, a factory is accepted, and any other folder is refused with why, left as it was and not saved; `settings set module <module> plugin <plugin>` switches the module off and names the factory plugin standing in for it, which readStandIns reads with the folder and `settings show` lists; `on` switches it back on and drops the stand-in, and a plugin with no name is refused, saving nothing", async () => {
  await withTempDir((home) => {
    const file = path.join(home, "settings.json");
    assert.throws(() => setFactory(path.join(home, "no-such"), home), /no folder/);
    mkdirSync(path.join(home, "notes"));
    writeFileSync(path.join(home, "notes", "todo.md"), "mine");
    assert.throws(() => setFactory(path.join(home, "notes"), home), /notes holds other files and no plugins folder/);
    assert.equal(existsSync(path.join(home, "notes", "plugins")), false, "a refused folder is left as it was");
    assert.equal(existsSync(file), false, "a refused folder is not saved");
    mkdirSync(path.join(home, "factory", ".git"), { recursive: true });
    assert.deepEqual(setFactory(path.join(home, "factory", "."), home), { status: "set up", folder: path.join(home, "factory") }, "an empty folder (a fresh repository counts) is set up");
    assert.ok(statSync(path.join(home, "factory", "plugins")).isDirectory(), "the factory's shape: a plugins folder");
    writeFileSync(path.join(home, "factory", "README.md"), "my plugins");
    assert.deepEqual(setFactory(path.join(home, "factory"), home), { status: "already a factory", folder: path.join(home, "factory") }, "a folder with the factory's shape is accepted as it is");

    assert.deepEqual(switchPart("forest", "plugin", parts, home, "my-forest"), ["forest"]);
    assert.deepEqual({ ...readStandIns(home, home), switched: undefined },{ folder: path.join(home, "factory"), plugins: { forest: "my-forest" }, switched: undefined, history: {} });
    const standIns = readStandIns(home).plugins;
    assert.match(switchedSaid(new Map([["forest", "forest"]]), standIns), /forest \(my-forest stands in for it\)/);
    assert.match(partsSaid(parts, new Map([["forest", "forest"]]), standIns), /^  forest: off, my-forest stands in for it$/m);

    assert.deepEqual(switchPart("voice", "plugin", parts, home, "voice"), ["forest", "voice"]);
    assert.equal(readStandIns(home).plugins.voice, "voice");
    assert.deepEqual(switchPart("voice", "on", parts, home), ["forest"]);
    assert.equal(readStandIns(home).plugins.voice, undefined);
    assert.throws(() => switchPart("voice", "on", parts, home), /no module called voice/, "a part the host lacks and no setting names is still refused");

    assert.throws(() => switchPart("forest", "plugin", parts, home), /names the plugin/);
    assert.deepEqual(switchPart("forest", "on", parts, home), []);
    assert.deepEqual(readStandIns(home).plugins, {});
    const { "factory-switched": _switched, "stand-ins-history": _history, ...saved } = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(saved, { factory: path.join(home, "factory"), "modules-off": [], "stand-ins": {}, "stand-ins-switched": {} });
  });
});

test("2.26 · `settings set module <plugin> plugin <plugin>` adds a factory plugin that stands in for no module under its own name, and `settings set module` and `settings show` say it is added by that plugin, not that a module is switched off; a module no host has and no setting names, switched to a plugin of another name, is refused naming both forms, saving nothing", async () => {
  await withTempDir((home) => {
    const file = path.join(home, "settings.json");
    assert.throws(() => switchPart("forrest", "plugin", parts, home, "my-forest"), (error: unknown) => error instanceof VerbRefusal
      && /no module called forrest here\. Modules: arc-surface, forest\./.test(error.message) && /settings set module my-forest plugin my-forest/.test(error.message));
    assert.equal(existsSync(file), false, "a refused switch saves nothing");

    assert.deepEqual(switchPart("my-extra", "plugin", parts, home, "my-extra"), ["my-extra"]);
    const standIns = readStandIns(home).plugins;
    const switched = new Map([["my-extra", "my-extra"]]);
    assert.match(switchedSaid(switched, standIns, parts), /^Added on this computer: my-extra \(by the factory plugin my-extra\)\.\nNo module is switched off on this computer\./);
    assert.match(partsSaid([...parts, "my-extra"], switched, standIns, {}, {}, parts), /^  my-extra: added by the factory plugin my-extra$/m);
    assert.deepEqual(switchPart("my-extra", "on", parts, home), [], "and dropped again");
  });
});

test("2.21 With no factory setting, storytree makes and uses its own factory folder, your-factory, with the factory's shape and no setting saved: beside its versioned home (~/.storytree/your-factory), inside any other home", async () => {
  await withTempDir((dir) => {
    const home = path.join(dir, ".storytree", "0.3");
    const made = path.join(dir, ".storytree", "your-factory");
    assert.deepEqual(factoryFolder(home), { folder: made, chosen: false });
    assert.equal(existsSync(made), false, "reading it writes nothing");
    assert.deepEqual(makeFactoryFolder(home), { folder: made, chosen: false });
    assert.ok(statSync(path.join(made, "plugins")).isDirectory(), "the factory's shape: a plugins folder");
    assert.deepEqual(readStandIns(home, dir), { folder: made,plugins: {}, switched: {}, history: {} }, "the hosts load plugins from it");
    assert.equal(existsSync(path.join(home, "settings.json")), false, "the default is not saved as a setting");

    mkdirSync(path.join(made, "plugins", "my-forest"));
    assert.deepEqual(makeFactoryFolder(home), { folder: made, chosen: false });
    assert.ok(existsSync(path.join(made, "plugins", "my-forest")), "a default folder already there is used as it is");

    const lane = path.join(dir, "lane-home");
    assert.equal(factoryFolder(lane).folder, path.join(lane, "your-factory"), "any other home keeps its factory inside it");

    mkdirSync(path.join(dir, "mine"));
    setFactory(path.join(dir, "mine"), home);
    assert.deepEqual({ ...makeFactoryFolder(home), switched: undefined }, { folder: path.join(dir, "mine"), chosen: true, switched: undefined });
    assert.equal(readStandIns(home).folder, path.join(dir, "mine"));
  });
});

test("2.22 Switching or importing the factory folder asks for no approval and records who switched it and when: the desktop app, the command line or an agent's session, kept beside the folder and read back with it, and storytree's own folder has no record", async () => {
  await withTempDir((home) => {
    mkdirSync(path.join(home, "mine"));
    assert.equal(factoryFolder(home).switched, undefined, "storytree's own folder was switched by no one");
    setFactory(path.join(home, "mine"), home, { through: "agent tool", session: "s-1" }, new Date("2026-10-23T05:00:00.000Z"));
    assert.deepEqual(factoryFolder(home), { folder: path.join(home, "mine"), chosen: true, switched: { through: "agent tool", session: "s-1", at: "2026-10-23T05:00:00.000Z" } });

    mkdirSync(path.join(home, "theirs"));
    setFactory(path.join(home, "theirs"), home, { through: "desktop app" }, new Date("2026-10-23T06:00:00.000Z"));
    assert.deepEqual(factoryFolder(home).switched, { through: "desktop app", at: "2026-10-23T06:00:00.000Z" }, "the latest switch replaces the one before");

    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ factory: path.join(home, "theirs"), "factory-switched": { through: "a stranger" } }));
    assert.throws(() => factoryFolder(home), /factory-switched/, "a damaged record is reported");
  });
});

test("2.23 Switching a part off with a factory plugin standing in records who switched it and when, kept beside the stand-in and read back with it, and `settings show` says it; switching the part back drops the stand-in but keeps who switched it in, beside who switched it back and when, and `settings show` names both; a damaged record is reported", async () => {
  await withTempDir((home) => {
    assert.deepEqual(readStandIns(home).switched, {}, "no stand-in, no record");
    switchPart("forest", "plugin", parts, home, "my-forest", { through: "command line", session: "s-1" }, new Date("2026-10-23T05:00:00.000Z"));
    const { plugins, switched } = readStandIns(home);
    assert.deepEqual(switched, { forest: { through: "command line", session: "s-1", at: "2026-10-23T05:00:00.000Z" } });
    assert.match(partsSaid(parts, new Map([["forest", "forest"]]), plugins, switched), /^  forest: off, my-forest stands in for it \(switched by session s-1 from the command line, 2026-10-23T05:00:00\.000Z\)$/m);

    switchPart("arc-surface", "plugin", parts, home, "my-arcs", { through: "command line" }, new Date("2026-10-23T06:00:00.000Z"));
    assert.deepEqual(readStandIns(home).switched["arc-surface"], { through: "command line", at: "2026-10-23T06:00:00.000Z" }, "each stand-in keeps its own record");
    switchPart("forest", "on", parts, home, undefined, { through: "agent tool", session: "s-2" }, new Date("2026-10-23T07:00:00.000Z"));
    const back = readStandIns(home);
    assert.deepEqual(back.switched, { "arc-surface": { through: "command line", at: "2026-10-23T06:00:00.000Z" } }, "switching back restores the built-in part, with no live record");
    assert.deepEqual(back.history, { forest: [{ plugin: "my-forest", in: { through: "command line", session: "s-1", at: "2026-10-23T05:00:00.000Z" }, back: { through: "agent tool", session: "s-2", at: "2026-10-23T07:00:00.000Z" } }] }, "the switch in is kept, with the switch back");
    assert.match(partsSaid(parts, new Map(), back.plugins, back.switched, back.history), /^  forest: on, my-forest stood in for it \(switched in by session s-1 from the command line, 2026-10-23T05:00:00\.000Z; switched back by session s-2 through an agent's tool, 2026-10-23T07:00:00\.000Z\)$/m);

    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "stand-ins": { forest: "my-forest" }, "stand-ins-switched": { forest: { through: "a stranger" } } }));
    assert.throws(() => readStandIns(home), /stand-ins-switched/, "a damaged record is reported");
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "stand-ins-history": { forest: [{ plugin: "my-forest" }] } }));
    assert.throws(() => readStandIns(home), /stand-ins-history/, "a damaged history is reported");
  });
});

test("2.27 STORYTREE_FACTORY names the factory folder for one run, which the hosts load plugins from, over the folder `settings set factory` chose and storytree's own, leaving the saved setting as it was", async () => {
  await withTempDir((dir) => {
    const home = path.join(dir, ".storytree", "0.3");
    const worktree = path.join(dir, "factory-worktree");
    mkdirSync(path.join(worktree, "plugins"), { recursive: true });
    const before = process.env.STORYTREE_FACTORY;
    try {
      process.env.STORYTREE_FACTORY = worktree;
      assert.deepEqual(factoryFolder(home), { folder: worktree, chosen: true }, "over storytree's own");
      assert.equal(readStandIns(home).folder, worktree, "the hosts load plugins from it");

      mkdirSync(path.join(dir, "mine"));
      setFactory(path.join(dir, "mine"), home);
      const saved = readFileSync(path.join(home, "settings.json"), "utf8");
      assert.equal(factoryFolder(home).folder, worktree, "over the chosen folder");
      assert.equal(makeFactoryFolder(home).folder, worktree);
      assert.equal(readFileSync(path.join(home, "settings.json"), "utf8"), saved, "the setting is left as it was");

      delete process.env.STORYTREE_FACTORY;
      assert.equal(factoryFolder(home).folder, path.join(dir, "mine"), "a run without it keeps the computer's factory");
    } finally {
      if (before === undefined) delete process.env.STORYTREE_FACTORY;
      else process.env.STORYTREE_FACTORY = before;
    }
  });
});

function checkout(at: string, factory = true): string {
  mkdirSync(at, { recursive: true });
  writeFileSync(path.join(at, "package.json"), JSON.stringify({ name: "storytree" }));
  if (factory) mkdirSync(path.join(at, "factory", "plugins"), { recursive: true });
  return path.join(at, "factory");
}

test("2.31 · The factory folders plugins load from are the running checkout's own factory/, when it holds a plugins folder, then this computer's factory folder; a worktree names its own factory/ and never the main checkout's", async () => {
  await withTempDir((dir) => {
    const before = process.env.STORYTREE_FACTORY;
    delete process.env.STORYTREE_FACTORY;
    try {
      const home = path.join(dir, ".storytree", "0.3");
      const standard = path.join(dir, ".storytree", "your-factory");
      const main = path.join(dir, "main");
      const own = checkout(main);
      const part = path.join(main, "packages", "part");
      const inside = path.join(part, "src");
      mkdirSync(inside, { recursive: true });
      writeFileSync(path.join(part, "package.json"), JSON.stringify({ name: "@storytree/part" }));
      mkdirSync(path.join(part, "factory", "plugins"), { recursive: true });

      assert.deepEqual(readStandIns(home, inside).factories, [own, standard], "the checkout's own, past a package that is not the checkout's root, then this computer's default");
      assert.equal(readStandIns(home, inside).folder, standard, "`folder` is still this computer's");
      assert.equal(settings.ownFactory(inside), own);
      assert.equal(settings.ownFactory(main), own, "the root itself");

      const mine = path.join(dir, "mine");
      mkdirSync(mine);
      setFactory(mine, home);
      assert.deepEqual(readStandIns(home, inside).factories, [own, mine], "the checkout's own, then the chosen folder");
      assert.equal(readStandIns(home, inside).folder, mine);

      const worktree = path.join(main, ".claude", "worktrees", "x");
      checkout(worktree, false);
      mkdirSync(path.join(worktree, "factory"));
      assert.equal(settings.ownFactory(worktree), undefined, "a worktree whose factory/ holds no plugins folder has none, and never the main checkout's");
      assert.equal("factories" in readStandIns(home, worktree), false);
      assert.equal(readStandIns(home, worktree).folder, mine);

      mkdirSync(path.join(worktree, "factory", "plugins"));
      assert.deepEqual(readStandIns(home, worktree).factories, [path.join(worktree, "factory"), mine], "with its own, it names its own");

      const elsewhere = path.join(dir, "elsewhere");
      mkdirSync(path.join(elsewhere, "factory", "plugins"), { recursive: true });
      assert.equal(settings.ownFactory(elsewhere), undefined, "a folder in no checkout has none");
      assert.equal("factories" in readStandIns(home, elsewhere), false);

      const forRun = path.join(dir, "factory-worktree");
      mkdirSync(path.join(forRun, "plugins"), { recursive: true });
      process.env.STORYTREE_FACTORY = forRun;
      assert.deepEqual(readStandIns(home, inside).factories, [forRun, own], "STORYTREE_FACTORY first, then the checkout's own, in place of this computer's");
      assert.equal(readStandIns(home, inside).folder, forRun);
      assert.equal("factories" in readStandIns(home, elsewhere), false);
    } finally {
      if (before === undefined) delete process.env.STORYTREE_FACTORY;
      else process.env.STORYTREE_FACTORY = before;
    }
  });
});

test("2.31 · a package.json that cannot be read or is not JSON, between the starting place and the checkout's root, does not stop the root being found, and one of another name is passed by", async () => {
  await withTempDir((dir) => {
    const main = path.join(dir, "main");
    const own = checkout(main);
    const other = path.join(main, "packages");
    const invalid = path.join(other, "part");
    const unreadable = path.join(invalid, "src");
    mkdirSync(path.join(unreadable, "package.json"), { recursive: true });
    writeFileSync(path.join(invalid, "package.json"), "{ not json");
    writeFileSync(path.join(other, "package.json"), JSON.stringify({ name: "other" }));
    assert.equal(settings.ownFactory(unreadable), own);
  });
});
