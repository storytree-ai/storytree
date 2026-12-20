import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-whole-list-process-mock";
const DIAGNOSTIC = "mocks a shared module function process-wide and asserts the whole list it records on every call, so any other caller in the process lands in it (escape_268e1e92f415): record only the command or file under test and pass every other call to the original";
const HEAD = `import assert from "node:assert/strict";\nimport childProcess from "node:child_process";\nimport fs from "node:fs";\nimport { mock, test } from "node:test";\n`;
const lineOf = (code) => code.split("\n").findIndex((text) => text.includes("mock.method(") || /\b(?:execFileSync|execSync|spawnSync|writeFileSync|writeSync)\s*=/.test(text)) + 1;
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ ...entry, refused: false })), ...invalid.map((entry) => ({ ...entry, refused: true }))];
  const results = oxlint.ruleHits(cases.map(({ code, file }) => ({ file: file ?? "packages/x/src/case.test.mjs", text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, refused } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), refused ? [lineOf(code)] : [], `case ${index}: ${code}`);
    hits.forEach((hit) => assert.equal(hit.message, DIAGNOSTIC, `case ${index}: ${code}`));
  });
};
const body = (code) => ({ code: HEAD + code });
const typed = (code) => ({ code: HEAD + code, file: "packages/x/src/case.test.ts" });

const ESCAPE = `test("1.2 cancels", async (t) => {
  const calls = [];
  const mock = t.mock.method(childProcess, "execFileSync", (command, args, options) => {
    calls.push({ command, args, options });
    process.kill(Number(args[1]), "SIGKILL");
    return Buffer.alloc(0);
  });
  assert.deepEqual(calls, [{ command: "taskkill", args: ["/pid", "1"], options: { stdio: "ignore", timeout: 3_000 } }]);
});`;

const VALID = [
  body(`test("fixed", async (t) => {
  const calls = [];
  const original = childProcess.execFileSync;
  const mock = t.mock.method(childProcess, "execFileSync", (command, args, options) => {
    if (command !== "taskkill") return original(command, args, options);
    calls.push({ command, args, options });
    return Buffer.alloc(0);
  });
  assert.deepEqual(calls, [{ command: "taskkill" }]);
});`),
  body(`test("throws first", async (t) => {
  const calls = [];
  t.mock.method(childProcess, "spawnSync", (command) => {
    if (command !== "taskkill") throw new Error("unexpected " + command);
    calls.push(command);
    return {};
  });
  assert.deepEqual(calls, ["taskkill"]);
});`),
  body(`test("never whole", async (t) => {
  const writes = [];
  t.mock.method(fs, "writeFileSync", (file) => {
    writes.push(file);
  });
  assert.ok(writes.length > 0);
  assert.ok(writes.includes("a"));
});`),
  body(`test("other function", async (t) => {
  const calls = [];
  t.mock.method(fs, "readFileSync", (file) => {
    calls.push(file);
    return "";
  });
  assert.deepEqual(calls, ["a"]);
});`),
  body(`test("other function execFile", async (t) => {
  const calls = [];
  mock.method(childProcess, "execFile", (command) => {
    calls.push(command);
  });
  assert.equal(calls.length, 1);
});`),
  body(`test("push after the guard", async (t) => {
  const calls = [];
  t.mock.method(childProcess, "execSync", (command) => {
    if (!command.startsWith("kill")) return "";
    calls.push(command);
    return "";
  });
  assert.equal(calls.length, 1);
});`),
  body(`test("mock record of another function", async (t) => {
  const m = t.mock.method(fs, "readFileSync", () => "");
  assert.equal(m.mock.callCount(), 1);
  assert.deepEqual(m.mock.calls.length, 1);
});`),
  body(`test("whole assert on an unrelated list", async (t) => {
  const calls = [];
  const other = [];
  t.mock.method(childProcess, "spawnSync", (command) => {
    other.push(command);
    return {};
  });
  assert.deepEqual(calls, []);
});`),
  body(`test("no list at all", async (t) => {
  t.mock.method(childProcess, "spawnSync", () => ({}));
  assert.ok(true);
});`),
  typed(`test("read only through includes, some, find and indexOf", async (t) => {
  const ran: string[] = [];
  t.mock.method(childProcess, "execFileSync", ((file: string) => {
    ran.push(String(file));
    if (ran.length === 1) return Buffer.alloc(0);
    throw new Error("x");
  }) as typeof childProcess.execFileSync);
  assert.equal(ran.includes("x"), true);
  assert.ok(ran.some((file) => file === "x"));
  assert.ok(ran.find((file) => file === "x"));
  assert.equal(ran.indexOf("x") >= 0, true);
});`),
  body(`test("mock record read only through some", async (t) => {
  const m = t.mock.method(childProcess, "spawnSync", () => ({}));
  assert.ok(m.mock.calls.some((call) => call.arguments[0] === "taskkill"));
});`),
  body(`test("mapped list of an unrelated name", async (t) => {
  const ran = [];
  const other = [];
  t.mock.method(childProcess, "spawnSync", (command) => {
    ran.push(command);
    return {};
  });
  assert.deepEqual(other.map((command) => command), []);
  assert.ok(ran.includes("a"));
});`),
  body(`test("guarded direct assignment", () => {
  const writes = [];
  const write = fs.writeSync;
  fs.writeSync = (fd, data) => {
    if (fd !== 1) return write(fd, data);
    writes.push(data.length);
    return write(fd, data);
  };
  assert.equal(writes.reduce((sum, length) => sum + length, 0), 4);
});`),
  body(`test("folded list no replacement records", () => {
  const writes = [];
  const other = [];
  const write = fs.writeSync;
  fs.writeSync = (fd, data) => {
    writes.push(data.length);
    return write(fd, data);
  };
  assert.equal(other.reduce((sum, length) => sum + length, 0), 0);
});`),
];

const INVALID = [
  body(ESCAPE),
  body(`test("member form", async (t) => {
  const holder = { asked: [] };
  t.mock.method(childProcess, "spawnSync", (command) => {
    holder.asked.push(command);
    return { stdout: Buffer.alloc(0) };
  });
  assert.deepEqual(holder.asked, ["taskkill /pid 1"]);
});`),
  typed(`test("typed identifier impl", async (t) => {
  const writes: string[] = [];
  const impl = (file: string) => {
    writes.push(file);
  };
  t.mock.method(fs, "writeFileSync", impl as typeof fs.writeFileSync);
  assert.deepStrictEqual(writes, ["a"]);
});`),
  typed(`function killOnWindows(t, kill) {
  const asked: string[] = [];
  t.mock.method(childProcess, "spawnSync", (command: string) => {
    asked.push(command);
    return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  });
  return { asked, ended: kill() };
}
test("returned member", async (t) => {
  const onLive = killOnWindows(t, async () => {});
  assert.deepEqual(onLive.asked, ["taskkill /pid 1 /T /F"]);
});`),
  body(`test("length assert", async (t) => {
  const calls = [];
  t.mock.method(childProcess, "execSync", (command) => {
    calls.push(command);
    return "";
  });
  assert.equal(calls.length, 1);
});`),
  body(`test("bare mock import", async () => {
  const calls = [];
  mock.method(fs, "writeSync", (fd, data) => {
    calls.push(data);
    return 0;
  });
  assert.strictEqual(calls.length, 2);
});`),
  body(`test("mock's own callCount", async (t) => {
  const m = t.mock.method(childProcess, "execFileSync", () => Buffer.alloc(0));
  assert.equal(m.mock.callCount(), 1);
});`),
  body(`test("mock's own calls", async (t) => {
  const m = t.mock.method(childProcess, "spawnSync", () => ({}));
  assert.deepEqual(m.mock.calls.map((call) => call.arguments[0]), ["taskkill"]);
  assert.deepEqual(m.mock.calls, []);
});`),
  body(`test("mock's own calls length", async (t) => {
  const m = t.mock.method(fs, "writeFileSync", () => {});
  assert.strictEqual(m.mock.calls.length, 1);
});`),
  typed(`test("drill: mapped list", async (t) => {
  const ran: string[] = [];
  const mock = t.mock.method(childProcess, "execFileSync", ((file: string) => {
    ran.push(path.win32.basename(String(file)));
    if (ran.length === 1) return Buffer.alloc(0);
    throw new Error("x");
  }) as typeof childProcess.execFileSync);
  assert.deepEqual(ran.map((file) => file.toLowerCase()), ["powershell.exe"]);
});`),
  body(`test("joined list", async (t) => {
  const ran = [];
  t.mock.method(childProcess, "execSync", (command) => {
    ran.push(command);
    return "";
  });
  assert.equal(ran.join(","), "a,b");
});`),
  body(`test("filtered then mapped list", async (t) => {
  const ran = [];
  t.mock.method(childProcess, "spawnSync", (command) => {
    ran.push(command);
    return {};
  });
  assert.deepEqual(ran.filter((f) => f).map((f) => f), ["a"]);
});`),
  body(`test("sliced member list", async (t) => {
  const holder = { asked: [] };
  t.mock.method(fs, "writeFileSync", (file) => {
    holder.asked.push(file);
  });
  assert.deepEqual(holder.asked.slice(1), ["a"]);
});`),
  body(`test("mock's own calls mapped", async (t) => {
  const m = t.mock.method(childProcess, "spawnSync", () => ({}));
  assert.deepEqual(m.mock.calls.map((call) => call.arguments[0]), ["taskkill"]);
});`),
  body(`test("mock's own calls joined after a filter", async (t) => {
  const m = t.mock.method(fs, "writeSync", () => 0);
  assert.equal(m.mock.calls.filter((call) => call.arguments[0] === 1).join(","), "");
});`),
  typed(`test("typed identifier direct assignment", () => {
  const writes: number[] = [];
  const replacement = (fd: number, data: string) => {
    writes.push(data.length);
    return 0;
  };
  fs.writeSync = replacement as typeof fs.writeSync;
  assert.equal(writes.reduce((sum, length) => sum + length, 0), 4);
});`),
  body(`test("folded mock list", async (t) => {
  const writes = [];
  t.mock.method(fs, "writeSync", (fd, data) => {
    writes.push(data.length);
    return 0;
  });
  assert.equal(writes.reduce((sum, length) => sum + length, 0), 4);
});`),
  body(`test("drill: hand-swapped writeSync folded", () => {
  const writes = [];
  const write = fs.writeSync;
  const statSync = fs.statSync;
  fs.writeSync = (fd, data) => {
    writes.push(data.length);
    return write(fd, data);
  };
  assert.equal(writes.reduce((sum, length) => sum + length, 0), statSync(file).size);
});`),
];

test("8.50 · storytree/no-whole-list-process-mock refuses a process-wide mock.method or direct shared-module assignment of execFileSync, execSync, spawnSync, writeFileSync or writeSync that pushes every call before any guard and whose list is asserted whole, bare or read through map, filter, slice, join or reduce calls, or whose mock's own record is asserted whole, bare or read through map, filter, slice or join calls, its message naming escape_268e1e92f415 and the fix; guarded, never-asserted-whole (an includes, some, find or indexOf read or an unrelated fold among them) and other-function replacements pass", () => {
  lint({ valid: VALID, invalid: INVALID });
});
