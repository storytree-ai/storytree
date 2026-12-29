import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { fc, propertyCheck } from "@storytree/property-checks";
import { runHook, TEST_GUARD } from "./index.js";
import { shellWrites, type ShellWrites } from "./shell-writes.js";
import { isTestCode } from "./test-guard.js";

const folder = path.resolve("/work/tests-of-mine/shop");

function edit(mode: "red" | "green", file: string, tool = "Edit"): Promise<string | undefined> {
  const toolInput = tool === "NotebookEdit" ? { notebook_path: file } : { file_path: file, old_string: "a", new_string: "b" };
  return runHook({ argv: ["claude-code", TEST_GUARD, mode], input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd: folder, tool_name: tool, tool_input: toolInput }) });
}

function denied(answer: string | undefined): string {
  assert.ok(answer !== undefined, "expected a refusal, got none");
  const parsed = JSON.parse(answer) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
  return parsed.hookSpecificOutput.permissionDecisionReason;
}

test("3.50 with --test-guard red a Claude Code edit of a source file is refused, naming it, and an edit of a test file goes through; with --test-guard green the reverse; an unreadable input is let through", async () => {
  const source = path.join(folder, "shop", "cart.py");
  assert.match(denied(await edit("red", source)), /cart\.py/);
  assert.match(denied(await edit("red", path.join(folder, "src", "cart.ts"), "Write")), /cart\.ts/);
  assert.match(denied(await edit("red", path.join(folder, "notes.ipynb"), "NotebookEdit")), /notes\.ipynb/);

  for (const file of ["tests/test_cart.py", "test/cart.py", "shop/test_cart.py", "shop/cart_test.py", "conftest.py", "pkg/cart_test.go", "src/cart.test.ts", "src/cart.spec.js", "src/__tests__/cart.ts"]) {
    assert.equal(await edit("red", path.join(folder, file)), undefined, `red may edit ${file}`);
    assert.match(denied(await edit("green", path.join(folder, file))), new RegExp(path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `green may not edit ${file}`);
  }
  assert.equal(await edit("green", source), undefined);

  assert.equal(await runHook({ argv: ["claude-code", TEST_GUARD, "red"], input: "not json" }), undefined);
  assert.equal(await runHook({ argv: ["claude-code", TEST_GUARD, "red"], input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd: folder, tool_name: "Bash", tool_input: { command: "ls" } }) }), undefined);
});

test("3.62 a path is test code by its file's name or a folder named exactly test, tests, __tests__, testing or fixtures on it; every other path is code", () => {
  for (const file of ["src/cart.test.ts", "src/cart.spec.js", "shop/test_cart.py", "shop/cart_test.py", "pkg/cart_test.go", "conftest.py", "test/cart.py", "tests/cart.py", "src/__tests__/cart.ts", "packages/forest/testing/world.ts", "packages/session-management/src/hooks/fixtures/codex/stop.json", "packages\\app-setup\\testing\\setup.ts"]) {
    assert.equal(isTestCode(file), true, `${file} is test code`);
  }
  for (const file of ["packages/test-waits/src/waits.ts", "src/hooks/test-guard.ts", "testdata/cart.json", "src/my-fixtures/cart.ts", "shop/cart.py", "src/contest.py", "README.md"]) {
    assert.equal(isTestCode(file), false, `${file} is code`);
  }
  assert.equal(isTestCode(path.join(folder, "..", "..", "tests", "shop", "cart.py"), path.join(folder, "..", "..", "tests", "shop")), false);
  assert.equal(isTestCode(path.join(folder, "fixtures", "cart.json"), folder), true);
});

function byAgent(harness: "claude-code" | "codex", agent: string | undefined, files: readonly string[]): Promise<string | undefined> {
  const who = agent === undefined ? {} : { agent_id: "a1", agent_type: agent };
  const tool = harness === "codex"
    ? { tool_name: "apply_patch", tool_input: { command: ["*** Begin Patch", ...files.flatMap((file) => [`*** Update File: ${file}`, "@@", "-a", "+b"]), "*** End Patch"].join("\n") } }
    : { tool_name: "Edit", tool_input: { file_path: path.join(folder, files[0] ?? ""), old_string: "a", new_string: "b" } };
  return runHook({ argv: [harness, TEST_GUARD, "by-agent"], input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd: folder, ...who, ...tool }) });
}

function refused(answer: string | undefined): string {
  assert.ok(answer !== undefined, "expected a refusal, got none");
  const parsed = JSON.parse(answer) as { decision?: string; hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
  return parsed.hookSpecificOutput.permissionDecisionReason;
}

test("3.63 with --test-guard by-agent only the test-writer agent edits test code, and it edits nothing else, on Claude Code and on Codex's apply_patch; the refusal names the path and whom to hand it to", async () => {
  for (const harness of ["claude-code", "codex"] as const) {
    assert.equal(await byAgent(harness, "test-writer", ["src/cart.test.ts"]), undefined, `${harness}: test writer edits a test`);
    assert.equal(await byAgent(harness, "test-writer", ["src/testing/fake-shop.ts"]), undefined, `${harness}: test writer edits test support`);
    const toBuilder = refused(await byAgent(harness, "test-writer", ["src/cart.ts"]));
    assert.match(toBuilder, /src[\\/]cart\.ts/);
    assert.match(toBuilder, /\bbuilder\b/);

    for (const agent of ["builder", "explorer", undefined]) {
      assert.equal(await byAgent(harness, agent, ["src/cart.ts"]), undefined, `${harness}: ${agent ?? "the session"} edits code`);
      const toWriter = refused(await byAgent(harness, agent, ["src/cart.test.ts"]));
      assert.match(toWriter, /src[\\/]cart\.test\.ts/);
      assert.match(toWriter, /test-writer/);
    }
  }
  assert.match(refused(await byAgent("codex", "builder", ["src/cart.ts", "src/fixtures/cart.json"])), /src[\\/]fixtures[\\/]cart\.json/);
  assert.match(refused(await byAgent("codex", "test-writer", ["src/cart.test.ts", "src/cart.ts"])), /src[\\/]cart\.ts/);

  assert.equal(await runHook({ argv: ["codex", TEST_GUARD, "by-agent"], input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd: folder, agent_type: "builder", tool_name: "Bash", tool_input: { command: "ls" } }) }), undefined);
  assert.equal(await runHook({ argv: ["claude-code", TEST_GUARD, "by-agent"], input: "not json" }), undefined);
});

test("3.91 · With --test-guard by-agent on Codex the session's apply_patch to a test file whose file line is indented, or whose path holds a tab or a carriage return, is refused with the same answer as the plain one (escape_851e2d4506e5)", async () => {
  const answer = (indent: string, file = "src/cart.test.ts") => {
    const command = ["*** Begin Patch", `${indent}*** Update File: ${file}`, "@@", "-a", "+b", "*** End Patch"].join("\n");
    return runHook({ argv: ["codex", TEST_GUARD, "by-agent"], input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd: folder, tool_name: "apply_patch", tool_input: { command } }) });
  };
  const plain = await answer("");
  assert.match(refused(plain), /src[\\/]cart\.test\.ts is test code/);
  for (const file of ["src/cart.te\tst.ts", "src/cart.te\rst.ts"]) {
    assert.equal(await answer("", file), plain, `a patch to ${JSON.stringify(file)}`);
  }
  for (const indent of [" ", "  ", "\t", "\u00a0", "\u0085", "\u3000"]) {
    assert.equal(await answer(indent), plain, `a file line indented by ${JSON.stringify(indent)}`);
  }
});

function shell(harness: "claude-code" | "codex", agent: string | undefined, command: string, cwd = folder): Promise<string | undefined> {
  const who = agent === undefined ? {} : { agent_id: "a1", agent_type: agent };
  return runHook({ argv: [harness, TEST_GUARD, "by-agent"], input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd, ...who, tool_name: "Bash", tool_input: { command } }) });
}

test("3.64 with --test-guard by-agent a test-writer's shell command writing a code path is refused naming the path and the builder; one writing only test code or no file goes through, and other agents' shell commands are not judged", async () => {
  for (const harness of ["claude-code", "codex"] as const) {
    for (const [command, written] of [
      ["echo x > src/cart.ts", /src[\\/]cart\.ts/],
      ["cat <<'EOF' > src/stub.ts\nexport {};\nEOF", /src[\\/]stub\.ts/],
      ["printf a | tee src/cart.ts", /src[\\/]cart\.ts/],
      ["sed -i s/a/b/ src/cart.ts", /src[\\/]cart\.ts/],
      ["cp src/cart.test.ts src/cart.ts", /src[\\/]cart\.ts/],
      ["mv a.test.ts src/cart.ts", /src[\\/]cart\.ts/],
    ] as const) {
      const reason = refused(await shell(harness, "test-writer", command));
      assert.match(reason, written, `${harness}: ${command}`);
      assert.match(reason, /\bbuilder\b/, `${harness}: ${command}`);
    }
    for (const command of ["echo x > src/cart.test.ts", "cp a src/fixtures/cart.json", "cat src/cart.ts", "pnpm test src/cart.test.ts 2>&1 > /dev/null", 'git commit -m "x > y"']) {
      assert.equal(await shell(harness, "test-writer", command), undefined, `${harness}: ${command} goes through`);
    }
    for (const agent of ["builder", undefined]) {
      assert.equal(await shell(harness, agent, "echo x > src/cart.test.ts"), undefined, `${harness}: ${agent ?? "the session"} is not judged`);
    }
  }
});

test("3.65 with --test-guard by-agent a test-writer's shell write is resolved against an earlier cd (ended by a closing parenthesis) and read inside sh -c or bash -c, and an interpreter one-liner that writes a file is refused naming the interpreter, Edit or Write and the builder, while one that only reads or prints goes through", async () => {
  for (const harness of ["claude-code", "codex"] as const) {
    for (const command of [
      "cd src && echo x > cart.ts",
      "bash -c 'echo x > src/cart.ts'",
      'sh -lc "tee src/cart.ts < /dev/null"',
      "sh -c \"bash -c 'touch src/cart.ts'\"",
      "cd src && sh -c 'echo x > cart.ts'",
    ]) {
      const reason = refused(await shell(harness, "test-writer", command));
      assert.match(reason, /src[\\/]cart\.ts/, `${harness}: ${command}`);
      assert.match(reason, /\bbuilder\b/, `${harness}: ${command}`);
    }
    const leftTests = refused(await shell(harness, "test-writer", "(cd tests && true) && echo x > helper.ts"));
    assert.match(leftTests, /helper\.ts/, `${harness}: parentheses end the cd`);
    assert.doesNotMatch(leftTests, /tests[\\/]helper\.ts/, `${harness}: parentheses end the cd`);
    for (const command of ["cd src && echo x > cart.test.ts", "cd tests && echo x > helper.ts", "bash -c 'cat src/cart.ts'", 'node -e "console.log(1)"', "python3 -c \"print(open('src/a.ts').read())\""]) {
      assert.equal(await shell(harness, "test-writer", command), undefined, `${harness}: ${command} goes through`);
    }
    for (const [command, interpreter] of [
      ["node -e \"require('fs').writeFileSync('src/a.test.ts','')\"", /\bnode\b/],
      ["python3 -c \"open('x.py','w').write('')\"", /\bpython3\b/],
    ] as const) {
      const reason = refused(await shell(harness, "test-writer", command));
      assert.match(reason, interpreter, `${harness}: ${command}`);
      assert.match(reason, /\bEdit\b/, `${harness}: ${command}`);
      assert.match(reason, /\bWrite\b/, `${harness}: ${command}`);
      assert.match(reason, /\bbuilder\b/, `${harness}: ${command}`);
    }
  }
});

function writeAt(harness: "claude-code" | "codex", agent: string | undefined, cwd: string, file: string): Promise<string | undefined> {
  const who = agent === undefined ? {} : { agent_id: "a1", agent_type: agent };
  const tool = harness === "codex"
    ? { tool_name: "apply_patch", tool_input: { command: ["*** Begin Patch", `*** Add File: ${file}`, "+b", "*** End Patch"].join("\n") } }
    : { tool_name: "Write", tool_input: { file_path: file, content: "b" } };
  return runHook({ argv: [harness, TEST_GUARD, "by-agent"], input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s1", cwd, ...who, ...tool }) });
}

test("3.71 · A path outside every checkout is neither test code nor code to the test-code hook", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const other = path.join(dir, "other");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    git(main, "commit", "-q", "--allow-empty", "-m", "start");
    git(main, "worktree", "add", "-q", "-b", "lane", other);

    for (const harness of ["claude-code", "codex"] as const) {
      for (const [cwd, peer] of [[main, other], [other, main]] as const) {
        for (const agent of ["test-writer", "builder", undefined]) {
          for (const file of [path.join(outside, "pool-increment_x.spec.md"), path.join(outside, "notes.md")]) {
            assert.equal(await writeAt(harness, agent, cwd, file), undefined, `${harness} in ${path.basename(cwd)}: ${agent ?? "the session"} writes ${file}`);
          }
        }
        const toWriter = refused(await writeAt(harness, "builder", cwd, path.join(peer, "src", "cart.test.ts")));
        assert.match(toWriter, /src[\\/]cart\.test\.ts/);
        assert.match(toWriter, /test-writer/);
        const toBuilder = refused(await writeAt(harness, "test-writer", cwd, path.join(peer, "src", "cart.ts")));
        assert.match(toBuilder, /src[\\/]cart\.ts/);
        assert.match(toBuilder, /\bbuilder\b/);
      }
    }
  });
});

test("3.72 · A test-changes folder holds test code, written only by the test writer", async () => {
  const ledger = "docs/design/library-rebuild/test-changes/increment_x.md";
  assert.equal(isTestCode(ledger), true);
  assert.equal(isTestCode("docs/design/my-test-changes/increment_x.md"), false);
  assert.equal(isTestCode("docs/design/test-changes.md"), false);
  for (const harness of ["claude-code", "codex"] as const) {
    assert.equal(await byAgent(harness, "test-writer", [ledger]), undefined, `${harness}: the test writer writes the ledger`);
    for (const agent of ["builder", undefined]) {
      const toWriter = refused(await byAgent(harness, agent, [ledger]));
      assert.match(toWriter, /test-changes[\\/]increment_x\.md/);
      assert.match(toWriter, /test-writer/);
    }
  }
});

test("3.73 · A shared contract suite holds test code, written only by the test writer", async () => {
  const store = "packages/library/src/records/store";
  for (const name of ["suite.ts", "behaviour-suite.ts", "behaviour-suite-helpers.ts"]) {
    assert.equal(isTestCode(`${store}/${name}`), true, name);
  }
  for (const name of ["suites.ts", "pursuite.ts"]) {
    assert.equal(isTestCode(`${store}/${name}`), false, name);
  }
  const suite = `${store}/behaviour-suite.ts`;
  for (const harness of ["claude-code", "codex"] as const) {
    assert.equal(await byAgent(harness, "test-writer", [suite]), undefined, `${harness}: the test writer writes the suite`);
    for (const agent of ["builder", undefined]) {
      const toWriter = refused(await byAgent(harness, agent, [suite]));
      assert.match(toWriter, /store[\\/]behaviour-suite\.ts/);
      assert.match(toWriter, /test-writer/);
    }
  }
});

function literally(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function unreadWrites(main: string, away: string): [string, RegExp][] {
  const asWritten = (command: string, ...written: string[]): [string, RegExp] => [command, new RegExp(`${literally(path.join(main, ...written))} is code`)];
  return [
    asWritten("echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}"; D=src; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D=src; D="${away}"; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("for D in src; do echo x > $D/cart.ts; done", "$D", "cart.ts"),
    asWritten(`D="${away}"; for D in src; do echo x > $D/cart.ts; done`, "$D", "cart.ts"),
    asWritten(`D="${away}"; echo src | read -r D; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$(pwd) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten('D="$(git rev-parse --show-toplevel)" && echo x > $D/cart.ts', "$D", "cart.ts"),
    asWritten("D=`pwd` && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}"; D=$(pwd); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$ELSEWHERE/x && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}" true; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten('args="/tmp/a src/cart.ts"; touch $args', "$args"),
    asWritten(`args="${away}/*"; touch $args`, "$args"),
    asWritten(`D="${away}"; echo x > '$D/cart.ts'`, "$D", "cart.ts"),
    asWritten(`D="${away}"; echo x > \\$D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; echo x > "\\$D/cart.ts"`, "$D", "cart.ts"),
    asWritten(`D="${away}"; sh -c 'echo x > $D/cart.ts'`, "$D", "cart.ts"),
    asWritten(`D="${away}"; D+=/sub; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`(D="${away}"); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; (D=src); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$(mktemp -d 2>/dev/null) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}"; D=$(mktemp -d 2>/dev/null); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$(mktemp -d | cat) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}"; D=$(mktemp -d | cat); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$(mktemp -d -t x-XXXXXX) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d --tmpdir) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d --tmpdir=src) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d --suffix=.ts) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d -q) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("TMPDIR=src; D=$(mktemp -d); echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`export TMPDIR="${away}"; D=$(mktemp -d); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten('D=$(mktemp -d -p "$BASE") && echo x > $D/cart.ts', "$D", "cart.ts"),
    asWritten("D=$(mktemp -d -p) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D=$(mktemp -d "${away}/a-XXXXXX" "${away}/b-XXXXXX") && echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; . ./env.sh; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; source ./env.sh; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; eval "$(cat env.sh)"; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=(src); echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}"; if true; then . ./env.sh; fi; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; { source ./env.sh; }; echo x > $D/cart.ts`, "$D", "cart.ts"),
  ];
}

test("3.86 · The test guard reads a variable in a test writer's shell write as the value the same command gave it: a write landing outside every checkout or on test code goes through, one landing on code is refused naming the resolved path, and a variable it cannot read is judged by the path as written", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    const away = outside.replaceAll("\\", "/");

    const through = [
      "D=$(mktemp -d /tmp/x-XXXXXX) && echo x > $D/initdb.log",
      "D=$(mktemp -d /tmp/x-XXXXXX)\ncat > $D/run.mjs <<'EOF'\nexport {};\nEOF",
      'D="$(mktemp -d)" && echo x > "${D}/initdb.log"',
      "D=$(mktemp -d); touch ${D}/run.mjs",
      `out="${away}" && echo x > $out/notes.md`,
      `export out="${away}" && echo x > "$out/notes.md"`,
      `base="${away}"; log=$base/initdb.log; echo x > "$log"`,
      `d="${away}/with space"; echo x > "$d/notes.md"`,
      "f=src/cart.test.ts && sed -i s/a/b/ $f",
      'D=$(mktemp -d /tmp/x-XXXXXX) && cd "$D" && echo x > run.mjs',
      "sh -c 'D=$(mktemp -d); echo x > $D/run.mjs'",
      `D="${away}"; echo x > "$D"_notes.md`,
      `. ./env.sh; D="${away}"; echo x > $D/cart.ts`,
    ];

    const code = new RegExp(`${literally(path.join(main, "src", "cart.ts"))} is code`);
    const madeInMain = new RegExp(`${literally(main + path.sep)}[^$]*run\\.mjs is code`);
    const madeInSrc = new RegExp(`${literally(path.join(main, "src") + path.sep)}[^$]*run\\.mjs is code`);
    const resolved: [string, RegExp][] = [
      ["f=src/cart.ts && echo x > $f", code],
      ['a=src; b=$a/cart.ts; touch "$b"', code],
      ["d=src && cd $d && echo x > cart.ts", code],
      ["D=$(mktemp -d scratch-XXXXXX) && echo x > $D/run.mjs", madeInMain],
      ["D=$(mktemp -d src/h-XXXXXX) && echo x > $D/run.mjs", madeInSrc],
      ['D="$(mktemp -d -p src)" && echo x > $D/run.mjs', madeInSrc],
      [`D=src/cart; D_x="${away}"; echo x > "$D"_x.ts`, new RegExp(`${literally(path.join(main, "src", "cart_x.ts"))} is code`)],
    ];

    const wrong: string[] = [];
    for (const harness of ["claude-code", "codex"] as const) {
      for (const command of through) {
        const answer = await shell(harness, "test-writer", command, main);
        if (answer !== undefined) wrong.push(`${harness}: ${command} should go through, but: ${refused(answer)}`);
      }
      for (const [command, expected] of [...resolved, ...unreadWrites(main, away)]) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        if (!expected.test(reason)) wrong.push(`${harness}: ${command} should be refused matching ${expected.source}, but: ${reason}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});

function nameUnreadThrough(away: string): string[] {
  const out = `d="${away}"`;
  return [
    "d=/tmp/st-logs\nfor p in one two; do\n  pg_ctl -D $d/$p start > $d/$p.log 2>&1\ndone",
    `${out}; for p in one two; do echo x >> "$d/\${p}.log"; done`,
    `for p in one two; do echo x 2> "${away}/$p.err"; done`,
    `${out}; echo x > "$d/$p.log"`,
    `${out}; printf 'a\\n' | while read p; do echo x > "$d/$p.log"; done`,
    'D=$(mktemp -d /tmp/x-XXXXXX); for p in one two; do echo x > "$D/$p.log"; done',
    `${out}; n=run; echo x > "$d/$n-$p.log"`,
    `cd "${away}" && for p in one two; do echo x > $p.log; done`,
    `${out}; for p in one two; do echo x | tee "$d/$p.log"; done`,
    `${out}; for p in one two; do echo x | tee -a src/cart.test.ts "$d/$p.log"; done`,
    `${out}; for p in one two; do :; touch $d/$p.log; done`,
    `${out}; for p in one two; do :; sed -i s/a/b/ "$d/$p.conf"; done`,
    `${out}; for p in one two; do :; perl -i -pe s/a/b/ "$d/$p.conf"; done`,
    `${out}; for p in one two; do :; cp src/cart.ts "$d/$p.log"; done`,
    `${out}; for p in one two; do :; mv "$d/$p.tmp" "$d/$p.log"; done`,
    `${out}; for p in one two; do :; install -m 644 src/cart.ts "$d/$p.log"; done`,
    'd=tests; for p in one two; do echo x > "$d/$p.log"; done',
    'd=tests; for p in one two; do echo x | tee "$d/$p.log"; done',
  ];
}

function nameUnreadRefused(main: string, away: string, peer: string): [string, RegExp][] {
  const out = `d="${away}"`;
  const lane = path.resolve(peer);
  const resolved = (command: string, ...at: string[]): [string, RegExp] => [command, new RegExp(`${literally(path.join(...at))} is code`)];
  const inSrc = (command: string, name = "$p.log"): [string, RegExp] => resolved(command, main, "src", name);
  const asWritten = (command: string, ...written: string[]): [string, RegExp] => resolved(command, main, ...written);
  const each = (body: string) => `d=src; for p in one two; do ${body}; done`;
  return [
    inSrc(each('echo x > "$d/$p.log"')),
    inSrc(each("echo x >> $d/${p}.log"), "${p}.log"),
    inSrc('d=src; echo x > "$d/$p.log"'),
    inSrc("d=src; printf 'a\\n' | while read p; do echo x > \"$d/$p.log\"; done"),
    inSrc('for p in one two; do echo x > "src/$p.log"; done'),
    inSrc('d=src; n=run; echo x > "$d/$n-$p.log"', "run-$p.log"),
    inSrc('d=src; n=run; echo x > "$d/$p-$n.log"', "$p-run.log"),
    inSrc(each('echo x | tee "$d/$p.log"')),
    inSrc(each(':; touch "$d/$p.log"')),
    inSrc(each(':; sed -i s/a/b/ "$d/$p.log"')),
    inSrc(each(':; perl -i -pe s/a/b/ "$d/$p.log"')),
    inSrc(each(':; cp a.test.ts "$d/$p.log"')),
    inSrc(each(':; mv a.test.ts "$d/$p.log"')),
    inSrc(each(':; install -m 644 a.test.ts "$d/$p.log"')),
    resolved(`d="${peer}/src"; for p in one two; do echo x > "$d/$p.log"; done`, lane, "src", "$p.log"),
    resolved(`d="${peer}/src"; for p in one two; do echo x | tee "$d/$p.log"; done`, lane, "src", "$p.log"),
    inSrc('cd src && for p in one two; do echo x > $p.log; done'),
    asWritten("for p in one two; do echo x > $p.log; done", "$p.log"),

    asWritten(`${out}; for p in one two; do echo x > "$d/$p/run.log"; done`, "$d", "$p", "run.log"),
    asWritten(`${out}; for p in one two; do echo x | tee "$d/run-$p/$p.log"; done`, "$d", "run-$p", "$p.log"),
    asWritten(`${out}; echo x > "$q/$p.log"`, "$q", "$p.log"),
    asWritten('for p in one two; do echo x > "src/$p/run.log"; done', "src", "$p", "run.log"),
    asWritten(`${out}; e="$d/$p"; echo x > "$e/run.log"`, "$e", "run.log"),
    asWritten(`${out}; for p in one two; do :; cd "$d/$p" && echo x > run.mjs; done`, "$d", "$p", "run.mjs"),
    asWritten(`${out}; for p in one two; do :; cp -t "$d/$p" src/cart.ts; done`, "$d", "$p", "cart.ts"),
    asWritten(`${out}; for p in one two; do :; mv --target-directory="$d/$p" src/cart.ts; done`, "$d", "$p", "cart.ts"),
    asWritten(`d="${away}/with space"; for p in one two; do echo x > $d/$p.log; done`, "$d", "$p.log"),
    asWritten(`d="${away}/*"; for p in one two; do :; touch $d/$p.log; done`, "$d", "$p.log"),
    asWritten(`${out}; n="a b"; touch $d/$n`, "$d", "$n"),
    asWritten(`${out}; n="*.log"; touch $d/$n`, "$d", "$n"),
    asWritten(`${out}; n="a b"; for p in one two; do :; touch $d/$n-$p; done`, "$d", "$n-$p"),
    asWritten(`${out}; for p in one two; do echo x > "$d/\${p%.ts}.log"; done`, "$d", "${p%.ts}.log"),
  ];
}

test("3.87 · The test guard judges a test writer's shell write by its folder when only the file name holds a variable it cannot read: outside every checkout or in a tests folder it goes through, in a code folder of a checkout or worktree it is refused naming the resolved folder and the name as written, and a folder it cannot read is judged by the path as written", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const lane = path.join(dir, "lane");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    git(main, "commit", "-q", "--allow-empty", "-m", "start");
    git(main, "worktree", "add", "-q", "-b", "lane", lane);
    const away = outside.replaceAll("\\", "/");
    const peer = lane.replaceAll("\\", "/");

    const wrong: string[] = [];
    for (const harness of ["claude-code", "codex"] as const) {
      for (const command of nameUnreadThrough(away)) {
        const answer = await shell(harness, "test-writer", command, main);
        if (answer !== undefined) wrong.push(`${harness}: ${command} should go through, but: ${refused(answer)}`);
      }
      for (const [command, expected] of nameUnreadRefused(main, away, peer)) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        if (!expected.test(reason)) wrong.push(`${harness}: ${command} should be refused matching ${expected.source}, but: ${reason}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});

function substitutionThrough(away: string): string[] {
  const out = `d="${away}"`;
  return [
    'L=$(mktemp -d); for f in a b; do pnpm test $f > "$L/$(basename $f).log" 2>&1; done',
    "L=$(mktemp -d); for f in a b; do pnpm test $f > $L/$(basename $f).log 2>&1; done",
    `${out}; echo x > "$d/$(date +%s).log"`,
    `${out}; echo x > $d/$(date +%s).log`,
    `${out}; echo x > "$d/\`date +%s\`.log"`,
    `${out}; echo x > $d/\`date +%s\`.log`,
    `${out}; echo x > "$d/$(basename "$(dirname "a b/c d")").log"`,
    `${out}; echo x > $d/$(basename "my file/a b.sh").log`,
    `${out}; echo x >> "$d/$(echo ')/x' | tr / _).log"`,
    `${out}; echo x > $d/$(cat ../names/x).log`,
    `${out}; echo x > "$d/$(date)-$(hostname).log"`,
    `${out}; for p in one two; do echo x > "$d/$p-$(basename a/b).log"; done`,
    `${out}; for p in one two; do echo x > $d/$(date)-$p.log; done`,
    `echo x 2> "${away}/$(date).err"`,
    `cd "${away}" && echo x > $(date +%s).log`,
    'echo x > "src/$(date +%s).test.ts"',
    "echo x > src/$(date +%s).test.ts",
    "echo x > src/`date +%s`.test.ts",
    'echo x > "tests/$(basename src/a).ts"',
    "d=tests; echo x > $d/$(cat ../x).log",
    "sh -c 'd=tests; echo x > $d/$(date).log'",
    `${out}; echo x | tee $d/$(date).log`,
    `${out}; touch "$d/$(date).log"`,
    `${out}; sed -i s/a/b/ $d/$(date).conf`,
    `${out}; perl -i -pe s/a/b/ "$d/$(ls a | head -1).conf"`,
    `${out}; cp src/cart.ts $d/$(date).log`,
    `${out}; mv "$d/x.tmp" "$d/$(date).log"`,
    `${out}; install -m 644 src/cart.ts $d/$(date).log`,
  ];
}

function substitutionRefused(main: string, away: string, peer: string): [string, RegExp][] {
  const out = `d="${away}"`;
  const lane = path.resolve(peer);
  const resolved = (command: string, ...at: string[]): [string, RegExp] => [command, new RegExp(`${literally(path.join(...at))} is code`)];
  const inSrc = (command: string, name = "$(…).log"): [string, RegExp] => resolved(command, main, "src", name);
  const asWritten = (command: string, ...written: string[]): [string, RegExp] => resolved(command, main, ...written);
  const inner = (command: string): [string, RegExp] => resolved(command, main, "src", "cart.ts");
  return [
    inSrc('d=src; echo x > "$d/$(date +%s).log"'),
    inSrc("d=src; echo x > $d/$(date +%s).log"),
    inSrc('d=src; echo x >> "$d/`date +%s`.log"'),
    inSrc("d=src; echo x > $d/`date +%s`.log"),
    inSrc('echo x > "src/$(basename a/b).log"'),
    inSrc("echo x > src/$(basename a/b).log"),
    inSrc("echo x > src/`basename a/b`.log"),
    inSrc('echo x > "src/$(basename "$(dirname "a b/c d")").log"'),
    inSrc('echo x > src/$(basename "my file/a b.sh").log'),
    inSrc(`echo x > "src/$(echo ')/x' | tr / _).log"`),
    inSrc('echo x > "src/$(cat x/tests/name)"', "$(…)"),
    inSrc('echo x > "src/$(basename a.test.ts)"', "$(…)"),
    inSrc("echo x > src/$(basename a/cart.test.ts)", "$(…)"),
    inSrc('echo x > "src/$(cat x/../../../y).ts"', "$(…).ts"),
    inSrc("echo x > src/$(cat x/../../../y).ts", "$(…).ts"),
    inSrc('echo x > "src/$(date)-`hostname`.log"', "$(…)-$(…).log"),
    inSrc('d=src; for p in one two; do echo x > "$d/$p-$(basename a/b).log"; done', "$p-$(…).log"),
    inSrc("d=src; for p in one two; do echo x > $d/$(date)-$p.log; done", "$(…)-$p.log"),
    inSrc('d=src; n=run; echo x > "$d/$n-$(date).log"', "run-$(…).log"),
    inSrc("cd src && echo x > $(date +%s).log"),
    inSrc('cd src && echo x > "$(date +%s).log"'),
    inSrc("sh -c 'd=src; echo x > \"$d/$(date).log\"'"),
    resolved(`d="${peer}/src"; echo x > "$d/$(date).log"`, lane, "src", "$(…).log"),
    asWritten('echo x > "$(date +%s).log"', "$(…).log"),
    asWritten("touch $(date).log", "$(…).log"),

    inSrc('d=src; echo x | tee "$d/$(date).log"'),
    inSrc("d=src; echo x | tee -a src/cart.test.ts $d/$(date).log"),
    inSrc("d=src; touch $d/$(date).log"),
    inSrc("d=src; sed -i s/a/b/ $d/$(date).log"),
    inSrc('d=src; perl -i -pe s/a/b/ "$d/$(date).log"'),
    inSrc("d=src; cp a.test.ts $d/$(date).log"),
    inSrc("d=src; mv a.test.ts $d/$(date).log"),
    inSrc("d=src; install -m 644 a.test.ts $d/$(date).log"),
    inSrc('cp -t src "x/$(basename a/cart.test.ts)"', "$(…)"),
    inSrc("cp -t src x/$(basename a/b).log"),

    asWritten(`${out}; echo x > "$d/$(date)/run.log"`, "$d", "$(date)", "run.log"),
    asWritten(`${out}; echo x > $d/$(date)/run.log`, "$d", "$(date)", "run.log"),
    asWritten(`${out}; echo x > "$d/\`date\`/run.log"`, "$d", "`date`", "run.log"),
    asWritten(`${out}; echo x > $d/\`date\`/run.log`, "$d", "`date`", "run.log"),
    asWritten(`${out}; echo x | tee $d/run-$(date)/x.log`, "$d", "run-$(date)", "x.log"),
    asWritten('echo x > "$(pwd)/src/cart.ts"', "$(pwd)", "src", "cart.ts"),
    asWritten("echo x > $(pwd)/src/cart.ts", "$(pwd)", "src", "cart.ts"),
    asWritten(`${out}; cd "$d/$(date)" && echo x > run.mjs`, "$d", "$(date)", "run.mjs"),
    asWritten(`${out}; cd $d/$(date) && echo x > run.mjs`, "$d", "$(date)", "run.mjs"),
    asWritten(`${out}; echo x > "$d/$(date.log"`, "$d", "$(date.log"),
    asWritten(`${out}; echo x > "$d/\`date.log"`, "$d", "`date.log"),
    asWritten(`${out}; echo x > $d/\`date.log`, "$d", "`date.log"),
    [`${out}; echo x > $d/$(date.log`, new RegExp(`${literally(path.join(main, "$d", "$"))}(\\(date\\.log)? is code`)],
    asWritten(`${out}; echo x > '$d/$(date).log'`, "$d", "$(date).log"),

    inner(`${out}; echo x > $d/$(touch src/cart.ts).log`),
    inner(`${out}; echo x > $d/$(cd src && touch cart.ts; date).log`),
    inner(`f=src/cart.ts; echo x > ${away}/$(touch $f).log`),
    inner(`${out}; echo x > $d/$(echo $(echo y > src/cart.ts)).log`),
    inner(`${out}; echo x > $d/\`touch src/cart.ts\`.log`),
    inner(`${out}; echo x > $d/\`echo y > src/cart.ts; date\`.log`),
    inner("L=$(tee src/cart.ts < a.txt)"),
    asWritten(`${out}; echo x > $d/$(cd tests && date).log; echo x > helper.ts`, "helper.ts"),
  ];
}

test("3.92 · The test guard judges a test writer's shell write by its folder when only the file name holds a command substitution: outside every checkout or in a tests folder it goes through, in a code folder of a checkout or worktree it is refused naming the resolved folder and the name with each substitution as $(…), a substitution's own text neither moves the folder nor makes the file test code, one before the last slash, in a cd or never closed leaves the path judged as written, and a write made inside a bare substitution is judged as its own", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const lane = path.join(dir, "lane");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    git(main, "commit", "-q", "--allow-empty", "-m", "start");
    git(main, "worktree", "add", "-q", "-b", "lane", lane);
    const away = outside.replaceAll("\\", "/");
    const peer = lane.replaceAll("\\", "/");

    const wrong: string[] = [];
    for (const harness of ["claude-code", "codex"] as const) {
      for (const command of substitutionThrough(away)) {
        const answer = await shell(harness, "test-writer", command, main);
        if (answer !== undefined) wrong.push(`${harness}: ${command} should go through, but: ${refused(answer)}`);
      }
      for (const [command, expected] of substitutionRefused(main, away, peer)) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        if (!expected.test(reason)) wrong.push(`${harness}: ${command} should be refused matching ${expected.source}, but: ${reason}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});

function keywordRefused(main: string): [string, RegExp][] {
  const refusedAt = (command: string, ...at: string[]): [string, RegExp] => [command, new RegExp(`${literally(path.join(main, ...at))} is code.*\\bbuilder\\b`)];
  const inSrc = (command: string) => refusedAt(command, "src", "cart.ts");
  const interpreter = (command: string, name: string): [string, RegExp] => [command, new RegExp(`this ${name} one-liner writes a file.*\\bbuilder\\b`)];
  return [
    inSrc("for p in a b; do touch src/cart.ts; done"),
    inSrc("if true; then cp a src/cart.ts; fi"),
    inSrc("{ tee src/cart.ts; }"),
    inSrc("if false; then :; else mv a.test.ts src/cart.ts; fi"),
    inSrc("if false; then :; elif touch src/cart.ts; then :; fi"),
    inSrc("if touch src/cart.ts; then :; fi"),
    inSrc("while touch src/cart.ts; do break; done"),
    inSrc("until touch src/cart.ts; do :; done"),
    inSrc("! sed -i s/a/b/ src/cart.ts"),
    inSrc("for p in a; do { touch src/cart.ts; }; done"),
    inSrc("if ! cp a src/cart.ts; then :; fi"),
    inSrc("if true\nthen LC_ALL=C touch src/cart.ts\nfi"),
    inSrc("for p in a; do sh -c 'touch src/cart.ts'; done"),
    inSrc("bash -c 'for p in a; do touch src/cart.ts; done'"),
    interpreter("if true; then node -e \"require('fs').writeFileSync('src/a.test.ts','')\"; fi", "node"),
    interpreter("{ python3 -c \"open('x.py','w').write('')\"; }", "python3"),
    inSrc("for p in a; do cd src && echo x > cart.ts; done"),
    inSrc("if true; then cd src; echo x > cart.ts; fi"),
    inSrc("if false; then :; else cd src; echo x > cart.ts; fi"),
    inSrc("if false; then :; elif cd src; then echo x > cart.ts; fi"),
    inSrc("if cd src; then echo x > cart.ts; fi"),
    inSrc("while cd src; do echo x > cart.ts; break; done"),
    inSrc("until cd src; do :; done; echo x > cart.ts"),
    inSrc("! cd src || echo x > cart.ts"),
    inSrc("{ cd src && echo x > cart.ts; }"),
    inSrc("{ pushd src; touch cart.ts; }"),
    inSrc("if true; then { cd src && touch cart.ts; }; fi"),
    inSrc("time touch src/cart.ts"),
    inSrc("time -p cp a src/cart.ts"),
    inSrc("function f { touch src/cart.ts; }; f"),
    inSrc("for p in a; do time sh -c 'touch src/cart.ts'; done"),
    inSrc("time -p ! { function f { time tee src/cart.ts; }; }"),
    inSrc("time cd src; echo x > cart.ts"),
    inSrc("time -p pushd src; touch cart.ts"),
    inSrc("function f { cd src && echo x > cart.ts; }; f"),
    inSrc("if time cd src; then echo x > cart.ts; fi"),
    refusedAt("if true; then cp src/cart.test.ts do; fi", "do"),
    refusedAt("echo do cd tests && echo x > helper.ts", "helper.ts"),
    inSrc("env A=1 touch src/cart.ts"),
    inSrc("timeout -k 2 5 touch src/cart.ts"),
    inSrc("sudo -u me nice -n 5 touch src/cart.ts"),
    inSrc("command cd src && echo x > cart.ts"),
    inSrc("builtin cd src; echo x > cart.ts"),
    refusedAt("env cd tests; echo x > helper.ts", "helper.ts"),
  ];
}

function keywordThrough(away: string): string[] {
  return [
    "for p in a b; do touch src/cart.test.ts; done",
    "if true; then cp a src/fixtures/cart.json; fi",
    "{ tee src/cart.test.ts; }",
    "for p in a; do sh -c 'touch src/cart.test.ts'; done",
    "for p in a; do cd tests && echo x > helper.ts; done",
    "if true; then cd tests; echo x > helper.ts; fi",
    "{ pushd tests; echo x > helper.ts; }",
    "{ cd src && echo x > cart.test.ts; }",
    `for p in a b; do touch "${away}/cart.ts"; done`,
    `if true; then cp src/cart.ts "${away}/cart.ts"; fi`,
    `{ tee "${away}/cart.ts"; }`,
    `for p in a; do cd "${away}" && echo x > cart.ts; done`,
    `if cd "${away}"; then touch cart.ts; fi`,
    "{ cat src/cart.ts; }",
    "echo do touch src/cart.ts",
    "echo then cp a src/cart.ts",
    "echo { tee src/cart.ts",
    "time touch src/cart.test.ts",
    "time -p cd tests; echo x > helper.ts",
    "function f { touch src/cart.test.ts; }; f",
    "function f { cd tests && echo x > helper.ts; }; f",
    `time -p cp src/cart.ts "${away}/cart.ts"`,
    `function f { cd "${away}" && echo x > cart.ts; }; f`,
    "echo time touch src/cart.ts",
    "env A=1 touch src/cart.test.ts",
    `timeout -k 2 5 cp src/cart.ts "${away}/cart.ts"`,
    "sudo -u me nice -n 5 tee src/fixtures/cart.json",
    "command cd tests && echo x > helper.ts",
    "builtin cd tests; echo x > helper.ts",
    "A=1 cd tests && echo x > helper.ts",
    `command cd "${away}" && echo x > cart.ts`,
    "echo env touch src/cart.ts",
    "command -v touch src/cart.ts",
    "command -V tee src/cart.ts",
  ];
}

test("3.88 · The test guard reads a command behind any shell keyword, function's name, opening brace or wrapper command in a test writer's shell writes: its write, sh -c, interpreter one-liner, cd and pushd are judged as if it stood alone, the same shapes writing test code or outside every checkout go through, a cd behind env moves no folder and behind command or builtin does, and a keyword or wrapper that is only an argument, or a command that command -v only looks up, starts no command", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    const away = outside.replaceAll("\\", "/");

    const wrong: string[] = [];
    for (const harness of ["claude-code", "codex"] as const) {
      for (const command of keywordThrough(away)) {
        const answer = await shell(harness, "test-writer", command, main);
        if (answer !== undefined) wrong.push(`${harness}: ${command} should go through, but: ${refused(answer)}`);
      }
      for (const [command, expected] of keywordRefused(main)) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        if (!expected.test(reason)) wrong.push(`${harness}: ${command} should be refused matching ${expected.source}, but: ${reason}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});

type Leading = { rank: number; before: (command: string) => string };

const SHELL_KEYWORDS: Leading["before"][] = [
  (command) => `if true; then ${command}; fi`,
  (command) => `for p in a; do ${command}; done`,
  (command) => `if false; then :; else ${command}; fi`,
  (command) => `if false; then :; elif ${command}; then :; fi`,
  (command) => `if ${command}; then :; fi`,
  (command) => `while ${command}; do break; done`,
  (command) => `until ${command}; do break; done`,
  (command) => `! ${command}`,
  (command) => `time ${command}`,
  (command) => `time -p ${command}`,
  (command) => `function f { ${command}; }`,
  (command) => `{ ${command}; }`,
];

const ASSIGNMENTS = ["A=1", "LC_ALL=C", "EDITOR=tee", "GREETING='hello world'"];

const coproc: Leading["before"] = (command) => (command.startsWith("coproc ") ? command : `coproc ${command}`);

const WRAPPERS: { name: string; options: string[]; least?: number; operands?: string[] }[] = [
  { name: "env", options: ["-i", "--ignore-environment", "-u HOME", "-u touch", "--unset=HOME", "--unset HOME"], operands: ["", "B=2"] },
  { name: "command", options: ["-p"] },
  { name: "builtin", options: [] },
  { name: "exec", options: ["-c", "-l", "-cl", "-a name", "-a touch"] },
  { name: "nohup", options: [] },
  { name: "timeout", options: ["-k 2", "-k2", "--kill-after=2", "--kill-after 2", "-s KILL", "--signal=TERM", "--signal INT", "--preserve-status", "--foreground", "-v"], operands: ["5", "2.5s", "1m", "0.5h"] },
  { name: "sudo", options: ["-u me", "--user=me", "--user me", "-g staff", "-n", "-E", "-H", "-p tee", "--preserve-env"], operands: ["", "B=2"] },
  { name: "nice", options: ["-n 5", "-n5", "--adjustment=5", "--adjustment 5", "-5"] },
  { name: "xargs", options: ["-0", "-r", "-t", "-n 1", "-n1", "-P 4", "-I {}", "-L 1", "-d ,", "-a list.txt", "-E cp", "--max-args=1", "--max-procs 4", "--no-run-if-empty"] },
  { name: "stdbuf", options: ["-oL", "-o L", "-e0", "-i 0", "--output=L", "--error 0"], least: 1 },
  { name: "setsid", options: ["-f", "-w", "-c", "--fork", "--wait"] },
  { name: "ionice", options: ["-c 2", "-c2", "-n 7", "-n7", "--class idle", "--class=best-effort", "--classdata 7", "-t"] },
];

const wrapperWords = fc.constantFrom(...WRAPPERS).chain(({ name, options, least = 0, operands }) => fc.record({
  folderOf: fc.constantFrom("", "", "/usr/bin/", "./bin/"),
  given: options.length === 0 ? fc.constant<string[]>([]) : fc.array(fc.constantFrom(...options), { minLength: least, maxLength: 2 }),
  ended: fc.boolean(),
  operand: operands === undefined ? fc.constant("") : fc.constantFrom(...operands),
}).map(({ folderOf, given, ended, operand }) => [`${folderOf}${name}`, ...given, ended && !(name === "sudo" && operand !== "") ? "--" : "", operand].filter((word) => word !== "").join(" ")));

const leading: fc.Arbitrary<Leading> = fc.oneof(
  { weight: 12, arbitrary: fc.constantFrom(...SHELL_KEYWORDS).map((before) => ({ rank: 0, before })) },
  { weight: 1, arbitrary: fc.constant({ rank: 0.5, before: coproc }) },
  { weight: 3, arbitrary: fc.constantFrom(...ASSIGNMENTS).map((word) => ({ rank: 1, before: (command: string) => `${word} ${command}` })) },
  { weight: 16, arbitrary: wrapperWords.map((words) => ({ rank: 2, before: (command: string) => `${words} ${command}` })) },
);

const cartWritten: ShellWrites = { files: [path.resolve(folder, "src/cart.ts")], interpreters: [] };

const KNOWN_WRITES: [string, ShellWrites][] = [
  ["touch src/cart.ts", cartWritten],
  ["tee src/cart.ts", cartWritten],
  ["cp a src/cart.ts", cartWritten],
  ["sed -i s/a/b/ src/cart.ts", cartWritten],
  ["sh -c 'touch src/cart.ts'", cartWritten],
  [`node -e 'require("fs").writeFileSync("src/cart.ts","")'`, { files: [], interpreters: ["node"] }],
  [`python3 -c "open('src/cart.ts','w')"`, { files: [], interpreters: ["python3"] }],
];

test("3.88 · A known write behind a random stack of shell keywords, NAME=value words and wrapper commands with their options gives the shell reader the same answer as the bare command (escape_5654dd9d8d82, escape_a1b8e8b7b77a)", async (t) => {
  for (const [bare, expected] of KNOWN_WRITES) assert.deepEqual(shellWrites(bare, folder), expected, bare);

  const led = fc.tuple(fc.constantFrom(...KNOWN_WRITES), fc.array(leading, { minLength: 1, maxLength: 4 }))
    .map(([[bare, expected], stack]) => ({ line: [...stack].sort((a, b) => a.rank - b.rank).reduceRight((command, { before }) => before(command), bare), expected }));
  await propertyCheck(t, { why: { pattern: "escape_5654dd9d8d82, escape_a1b8e8b7b77a" }, runs: 300 }, fc.property(led, ({ line, expected }) => {
    assert.deepEqual(shellWrites(line, folder), expected, line);
  }));
});
