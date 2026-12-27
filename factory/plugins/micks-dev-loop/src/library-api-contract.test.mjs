import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { changedIn } from "./owner-applies.mjs";
import { checkout, gate, storytree } from "./testing.mjs";

const API_TEST = "packages/library/src/door/api/library-api.test.ts";
const INCREMENT = "increment_5d72cc26c40e";
const BRANCH = `claude/${INCREMENT}-e11f3c`;

async function subject() {
  try {
    return await import("./library-api-contract.mjs");
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND" && String(error.message).includes("library-api-contract.mjs")) {
      assert.fail("check:library-api-contract has no implementation module");
    }
    throw error;
  }
}

function apiSource({ runtimeExports = ["connect", "snapshotPages"], connectionMethods = ["snapshot", "snapshotPages"], projectLibraryMethods = ["get", "projectTree"] } = {}) {
  return `throw new Error("the API test must not be executed");
const RUNTIME_EXPORTS = ${JSON.stringify(runtimeExports, null, 2)};
const LIBRARY_API = ${JSON.stringify(projectLibraryMethods, null, 2)};
test("38.1, 7.3 the package exports exactly its API", async () => {
  assert.deepEqual(Object.keys(api).sort(), RUNTIME_EXPORTS);
  await withStorytree([name], async (storytree) => {
    assert.deepEqual(surface(storytree), ${JSON.stringify(connectionMethods, null, 2)});
    const lib = await storytree.openProject(name);
    assert.deepEqual(surface(lib), [...LIBRARY_API].sort());
  });
});
`;
}

function planWithContract(title) {
  return {
    stories: [{
      id: "story_library",
      capabilities: [{
        id: "capability_api",
        contracts: [{ id: "contract_4386bc47532c", title }],
      }],
    }],
  };
}

test("7.27 · static reading returns every runtime export, connection method and project-library method from the real test's pinned shapes without executing it", async () => {
  const { pinnedLibraryApi } = await subject();
  assert.deepEqual(pinnedLibraryApi(apiSource()), {
    runtimeExports: ["connect", "snapshotPages"],
    connectionMethods: ["snapshot", "snapshotPages"],
    projectLibraryMethods: ["get", "projectTree"],
  });

  const real = pinnedLibraryApi(readFileSync(path.join(storytree, API_TEST), "utf8"));
  assert.ok(real.runtimeExports.includes("readOnlyReason"));
  assert.ok(real.runtimeExports.includes("setInstalledAppUpdate"));
  assert.deepEqual(real.connectionMethods, ["close", "dropProject", "listProjects", "openProject", "ownDatabase", "projectIdentities", "restore", "snapshot", "snapshotPages"]);
  assert.ok(real.projectLibraryMethods.includes("recordHealthRun"));
  assert.ok(real.projectLibraryMethods.includes("healthRuns"));
  assert.ok(real.projectLibraryMethods.includes("pruneHealthRepeats"));
});

test("7.27 · the verdict fails naming each name absent as an exact backtick token and passes once every pinned name is named, so snapshotPages does not cover snapshot", async () => {
  const { libraryApiReport } = await subject();
  const source = apiSource({ runtimeExports: ["snapshot"], connectionMethods: ["snapshotPages"], projectLibraryMethods: ["restore", "projectTree"] });
  const failing = libraryApiReport(source, "7.3 · The connection offers `snapshotPages`; the project library offers `projectTree`.");
  assert.equal(failing.code, 1);
  assert.deepEqual(failing.missing, ["snapshot", "restore"]);
  assert.ok(failing.error.includes("`snapshot`"), failing.error);
  assert.ok(failing.error.includes("`restore`"), failing.error);

  const passing = libraryApiReport(source, "7.3 · Runtime exports `snapshot`; the connection offers `snapshotPages`; the project library offers `restore` and `projectTree`.");
  assert.equal(passing.code, 0, passing.error);
  assert.deepEqual(passing.missing, []);
  assert.equal(passing.error, undefined);
});

test("7.27 · malformed syntax, missing or duplicate declarations and assertions, and every non-string array entry fail closed instead of checking a partial list", async () => {
  const { pinnedLibraryApi } = await subject();
  const source = apiSource();
  const drifted = [
    ["malformed syntax", "const RUNTIME_EXPORTS = ["],
    ["a missing runtime declaration", source.replace("const RUNTIME_EXPORTS =", "const OTHER_EXPORTS =")],
    ["a missing project-library declaration", source.replace("const LIBRARY_API =", "const OTHER_API =")],
    ["a missing connection assertion", source.replace(/    assert\.deepEqual\(surface\(storytree\), \[[^;]+;/, "")],
    ["a missing project-library assertion", source.replace("    assert.deepEqual(surface(lib), [...LIBRARY_API].sort());", "")],
    ["duplicate runtime declarations", `${source}\nfunction drift() { const RUNTIME_EXPORTS = ["extra"]; }`],
    ["duplicate project-library declarations", `${source}\nfunction drift() { const LIBRARY_API = ["extra"]; }`],
    ["duplicate connection assertions", source.replace("    assert.deepEqual(surface(lib)", "    assert.deepEqual(surface(storytree), [\"close\"]);\n    assert.deepEqual(surface(lib)")],
    ["duplicate project-library assertions", source.replace("  });\n});", "    assert.deepEqual(surface(lib), [\"get\"]);\n  });\n});")],
    ["a computed runtime export", source.replace('"connect"', "connect")],
    ["a computed connection method", source.replace('"snapshot"', "snapshot")],
    ["a computed project-library method", source.replace('"get"', "get")],
  ];
  for (const [shape, text] of drifted) assert.throws(() => pinnedLibraryApi(text), undefined, shape);
});

test("7.27 · the changed-test check reads contract 7.3 through the branch increment's projectTree, fails before and passes after its queued edit names the missing method; unchanged it reads no library", async (t) => {
  const headRef = process.env.GITHUB_HEAD_REF;
  delete process.env.GITHUB_HEAD_REF;
  t.after(() => { if (headRef !== undefined) process.env.GITHUB_HEAD_REF = headRef; });
  const { checkLibraryApiContract } = await subject();
  const source = apiSource();
  const { root, write } = checkout(t, { [API_TEST]: source }, BRANCH);
  const changed = await changedIn(storytree);
  const baseTitle = "7.3 · Runtime exports `connect` and `snapshotPages`; the connection offers `snapshotPages`; the project library offers `get` and `projectTree`.";
  const queuedTitle = "7.3 · Runtime exports `connect` and `snapshotPages`; the connection offers `snapshot` and `snapshotPages`; the project library offers `get` and `projectTree`.";
  let queued = false;
  let libraryReads = 0;
  const projectTreeCalls = [];
  const withLibrary = async (read) => {
    libraryReads += 1;
    return read({
      projectTree: async (options) => {
        projectTreeCalls.push(options);
        return planWithContract(queued && options.pendingOf === INCREMENT ? queuedTitle : baseTitle);
      },
    });
  };
  const said = { log: [], error: [] };
  const say = { changed, log: (line) => said.log.push(String(line)), error: (line) => said.error.push(String(line)) };

  assert.equal(await checkLibraryApiContract(root, withLibrary, say), 0);
  assert.equal(libraryReads, 0, "an unchanged API test must not read the library");

  write(API_TEST, `${source}\n`);
  assert.equal(await checkLibraryApiContract(root, withLibrary, say), 1);
  assert.equal(libraryReads, 1);
  assert.deepEqual(projectTreeCalls, [{ pendingOf: INCREMENT }]);
  assert.ok(said.error.at(-1).includes("`snapshot`"), said.error.at(-1));

  queued = true;
  assert.equal(await checkLibraryApiContract(root, withLibrary, say), 0, said.error.at(-1));
  assert.equal(libraryReads, 2);
  assert.deepEqual(projectTreeCalls, [{ pendingOf: INCREMENT }, { pendingOf: INCREMENT }]);
  assert.equal(said.error.length, 1, "the queued edit adds no new error");
});

test("7.27 · a failure reading contract 7.3 through the branch tree fails with the read error's cause in its diagnostic", async (t) => {
  const { checkLibraryApiContract } = await subject();
  const { root } = checkout(t, { [API_TEST]: apiSource() }, BRANCH);
  const said = { log: [], error: [] };
  const code = await checkLibraryApiContract(root, async (read) => read({
    projectTree: async () => { throw new Error("contract read failed"); },
  }), { changed: () => [API_TEST], log: (line) => said.log.push(String(line)), error: (line) => said.error.push(String(line)) });
  assert.equal(code, 1);
  assert.deepEqual(said.log, []);
  assert.deepEqual(said.error, ["check:library-api-contract could not read the pinned API or contract 7.3: contract read failed"]);
});

test("7.27 · only a change to the exact API test runs the gate step, with an unchanged test NOT RUN for its reason and unreadable Git checked conservatively", async (t) => {
  const { libraryApiFor } = await subject();
  const source = apiSource();
  const { root, write } = checkout(t, { [API_TEST]: source, "packages/library/src/door/api/other.test.ts": "unchanged\n" }, BRANCH);

  const outside = libraryApiFor(root, () => ["packages/library/src/door/api/other.test.ts"]);
  assert.equal(outside.run, false);
  assert.match(outside.reason, /library-api\.test\.ts/);
  const inside = libraryApiFor(root, () => [API_TEST]);
  assert.equal(inside.run, true);
  assert.match(inside.reason, /library-api\.test\.ts/);
  const unreadable = libraryApiFor(root, () => { throw new Error("no git"); });
  assert.equal(unreadable.run, true);
  assert.match(unreadable.reason, /conservatively/);

  const runStep = (step) => (step === "check:library-api-contract" ? 1 : 0);
  write("packages/library/src/door/api/other.test.ts", "changed\n");
  const notRun = await gate(root, runStep);
  assert.equal(notRun.code, 0);
  assert.ok(!notRun.calls.includes("check:library-api-contract"));
  assert.match(notRun.table, /NOT RUN\s+check:library-api-contract.*library-api\.test\.ts/);

  write(API_TEST, `${source}\n`);
  const run = await gate(root, runStep);
  assert.equal(run.code, 1);
  assert.ok(run.calls.includes("check:library-api-contract"));
  assert.match(run.table, /FAIL\s+check:library-api-contract/);
});
