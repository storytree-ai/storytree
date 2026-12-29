import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { runHook, TEST_GUARD } from "./index.js";
import { isTestCode } from "./test-guard.js";
import { folder, refused, shell } from "./testing/test-guard-shell.js";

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

test("3.65 · A test-writer's shell write made inside a bare substitution, in an assignment, an argument or a redirect's target, starts in the folder an earlier cd or pushd moved to: code there is refused naming the path and the builder, test code there goes through", async () => {
  for (const harness of ["claude-code", "codex"] as const) {
    for (const command of [
      "cd src && x=$(touch cart.ts)",
      "cd src && x=`touch cart.ts`",
      "cd src && echo $(touch cart.ts)",
      "cd src && echo x > $(touch cart.ts).test.ts",
      "cd src; echo x > `touch cart.ts`.test.ts",
      "pushd src && x=$(touch cart.ts)",
      "cd src && x=$(echo $(touch cart.ts))",
    ]) {
      assert.match(refused(await shell(harness, "test-writer", command)), /src[\\/]cart\.ts is code.*\bbuilder\b/, `${harness}: ${command}`);
    }
    for (const command of [
      "cd tests && x=$(touch helper.ts)",
      "cd tests && x=`touch helper.ts`",
      "cd tests && echo $(touch helper.ts)",
      "cd tests && echo x > $(touch helper.ts).log",
      "pushd tests && x=$(touch helper.ts)",
      "cd tests && x=$(echo $(touch helper.ts))",
    ]) {
      assert.equal(await shell(harness, "test-writer", command), undefined, `${harness}: ${command} goes through`);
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
