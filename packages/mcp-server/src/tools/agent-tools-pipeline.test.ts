import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { connect } from "@storytree/library";
import { claudeCode, withAgent } from "../testing/agent.js";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { protectionThrough, storytreeRef } from "@storytree/app-setup/pipeline";
import { workRecords } from "@storytree/work-records";
import { registerPlanTools } from "./plan-tools.js";
import type { Call, Define } from "./server.js";
import { withProject } from "../testing/tool-world.js";
import { checksPlugin } from "../testing/checks-plugin.js";

test("app-setup 11.1 on GitHub, wire_pipeline writes storytree's workflow: the project's install and tests on each system chosen", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    await withAgent(folder, claudeCode("claude-1", { protection: async () => "allowed" }), async (agent) => {
      const wired = await agent.call("wire_pipeline", { install: "npm ci", test: "npm test -- --grep \"a: b\"", systems: ["linux", "windows"] });
      assert.equal(wired.isError, false, wired.text);
      const workflow = readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8");
      assert.match(workflow, /on:\n {2}pull_request:\n {2}push:\n {4}branches: \[main\]/);
      assert.match(workflow, /os: \[ubuntu-latest, windows-latest\]/);
      assert.ok(workflow.includes('- run: "npm ci"\n      - run: "npm test -- --grep \\"a: b\\""'), workflow);
      assert.match(wired.text, /\.github\/workflows\/storytree\.yml/);
      assert.match(wired.text, /on linux, windows\./);
    });
  });
});

test("app-setup 19.1 App setup's tools that write a library take the project they write to: wire_pipeline naming none, or its factory, is refused and writes no workflow; naming the folder's own project writes it (ADR-1348 D3)", async () => {
  await withProject(async ({ folder, library }) => {
    const factory = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      await (await storytree.openProject(factory)).markFactory();
      await library.recordFactory(factory);
      git(folder, "init", "-q");
      git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
      await withAgent(folder, claudeCode("claude-1", { protection: async () => "allowed" }), async (agent) => {
        for (const tool of ["take_starter_pack", "move_onto_factory", "import_project", "wire_pipeline"]) {
          assert.ok("project" in ((await agent.inputSchema(tool)).properties as object), `${tool} takes the project it writes to`);
        }
        const workflow = path.join(folder, ".github/workflows/storytree.yml");
        const unnamed = await agent.callExactly("wire_pipeline", { test: "npm test" });
        assert.equal(unnamed.isError, true);
        assert.match(unnamed.text, new RegExp(`names where it goes.*this folder's is "${library.name}"`));
        const theirs = await agent.callExactly("wire_pipeline", { test: "npm test", project: factory });
        assert.equal(theirs.isError, true);
        assert.match(theirs.text, new RegExp(`this folder's own project, "${library.name}", not "${factory}"`));
        assert.equal(existsSync(workflow), false, "a refused call writes nothing");
        const own = await agent.callExactly("wire_pipeline", { test: "npm test", project: library.name });
        assert.equal(own.isError, false, own.text);
        assert.equal(existsSync(workflow), true);
      });
    } finally {
      await storytree.close();
      await dropTestProjects([factory]);
    }
  });
});

test("app-setup 11.2 in a project not on GitHub, wire_pipeline writes nothing and gives the commands to add to the user's own pipeline", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://gitlab.com/someone/shop.git");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const wired = await agent.call("wire_pipeline", { install: "npm ci", test: "npm test" });
      assert.equal(wired.isError, false, wired.text);
      assert.equal(existsSync(path.join(folder, ".github")), false, "nothing is written");
      assert.match(wired.text, /before it merges:\n {2}npm ci\n {2}npm test\n/);
      assert.match(wired.text, /the pipeline you have/);
    });
  });
});

test("app-setup 11.3 wire_pipeline proposes branch protection as a command for the user to approve, and changes no repository setting itself", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "git@github.com:someone/shop.git");
    const gh = path.join(folder, "gh.mjs");
    writeFileSync(gh, `console.log(${JSON.stringify(JSON.stringify({ message: "Branch not protected", status: "404" }))});\nprocess.exit(1);\n`);
    await withAgent(folder, claudeCode("claude-1", { protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
      const wired = await agent.call("wire_pipeline", { test: "npm test" });
      assert.match(wired.text, /gh api -X PUT repos\/someone\/shop\/branches\/main\/protection/);
      assert.match(wired.text, /"strict":true,"contexts":\["test \(ubuntu-latest\)"\]/);
      assert.match(wired.text, /only if the user approves/);
      assert.equal((wired.data.protection as { approved: boolean }).approved, false);
    });
  });
});

test("app-setup 11.5 when GitHub refuses protection on the repository's plan (a free private repository), wire_pipeline offers merging only after every check passes instead of a command that would fail, and only reads the setting", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const gh = path.join(folder, "gh.mjs");
    const calls = path.join(folder, "gh-calls.txt");
    const refused = { message: "Upgrade to GitHub Pro or make this repository public to enable this feature.", status: "403" };
    writeFileSync(gh, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(" ") + "\\n");\nconsole.log(${JSON.stringify(JSON.stringify(refused))});\nprocess.exit(1);\n`);
    await withAgent(folder, claudeCode("claude-1", { protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
      const wired = await agent.call("wire_pipeline", { test: "npm test" });
      assert.equal(wired.isError, false, wired.text);
      assert.doesNotMatch(wired.text, /-X PUT/);
      assert.match(wired.text, /cannot have branch protection/);
      assert.match(wired.text, /merge only after every check passes \(the tests\)/);
      assert.match(wired.text, /GitHub Pro|public/);
      assert.deepEqual(wired.data.protection, { approved: false, available: false });
      assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), ["api repos/someone/shop/branches/main/protection"], "it only read the setting");
    });
  });
});

test("app-setup 11.14 where the repository can have branch protection, wire_pipeline also proposes gh repo edit --enable-auto-merge for the user to approve and agents merging with gh pr merge --auto, and only reads the setting", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const gh = path.join(folder, "gh.mjs");
    const calls = path.join(folder, "gh-calls.txt");
    const unprotected = { message: "Branch not protected", status: "404" };
    writeFileSync(gh, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(" ") + "\\n");\nconsole.log(${JSON.stringify(JSON.stringify(unprotected))});\nprocess.exit(1);\n`);
    await withAgent(folder, claudeCode("claude-1", { protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
      const wired = await agent.call("wire_pipeline", { test: "npm test" });
      assert.equal(wired.isError, false, wired.text);
      const lines = wired.text.split("\n");
      const at = lines.findIndex((line) => line.includes("--enable-auto-merge"));
      assert.notEqual(at, -1, wired.text);
      assert.match(lines[at]!, /gh repo edit/);
      assert.match(lines[at]!, /someone\/shop/);
      assert.match(lines[at - 1]!, /auto-merge[^\n]*only if the user approves\. Never run it yourself/);
      assert.match(wired.text, /gh pr merge --auto/);
      assert.equal((wired.data.protection as { approved: boolean }).approved, false);
      assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), ["api repos/someone/shop/branches/main/protection"], "it only read the setting");
    });
  });
});

test("app-setup 11.14 where GitHub refuses protection on the repository's plan, wire_pipeline proposes no auto-merge setting", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const gh = path.join(folder, "gh.mjs");
    const refused = { message: "Upgrade to GitHub Pro or make this repository public to enable this feature.", status: "403" };
    writeFileSync(gh, `console.log(${JSON.stringify(JSON.stringify(refused))});\nprocess.exit(1);\n`);
    await withAgent(folder, claudeCode("claude-1", { protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
      const wired = await agent.call("wire_pipeline", { test: "npm test" });
      assert.equal(wired.isError, false, wired.text);
      assert.match(wired.text, /cannot have branch protection/);
      assert.doesNotMatch(wired.text, /--enable-auto-merge/);
      assert.doesNotMatch(wired.text, /gh pr merge --auto/);
    });
  });
});

interface Ruleset {
  name: string;
  target: string;
  enforcement: string;
  conditions: { ref_name: { include: string[] } };
  rules: { type: string; parameters: Record<string, unknown> }[];
  bypass_actors: unknown[];
}

function rulesetProposed(text: string, repository: string): Ruleset {
  const match = new RegExp(`gh api -X POST repos/${repository}/rulesets[^\\n]*\\n(\\{[^\\n]*\\})\\nJSON`).exec(text);
  assert.ok(match, `no ruleset command for ${repository} in: ${text}`);
  return JSON.parse(match[1]!) as Ruleset;
}

function ruleOf(ruleset: Ruleset, type: string): Record<string, unknown> {
  const rule = ruleset.rules.find((candidate) => candidate.type === type);
  assert.ok(rule, `no ${type} rule in ${JSON.stringify(ruleset)}`);
  return rule.parameters;
}

test("app-setup 11.16 where the repository can have protection, wire_pipeline proposes a ruleset routing main through a merge queue, with merge commits and HEADGREEN grouping, that requires the test check on each system chosen and then verify (11.18), for the user to approve", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "git@github.com:someone/shop.git");
    const gh = path.join(folder, "gh.mjs");
    writeFileSync(gh, `console.log(${JSON.stringify(JSON.stringify({ message: "Branch not protected", status: "404" }))});\nprocess.exit(1);\n`);
    await withAgent(folder, claudeCode("claude-1", { protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
      const wired = await agent.call("wire_pipeline", { test: "npm test", systems: ["linux", "windows"] });
      assert.equal(wired.isError, false, wired.text);
      const ruleset = rulesetProposed(wired.text, "someone/shop");
      assert.equal(ruleset.name, "main merges through the merge queue");
      assert.equal(ruleset.target, "branch");
      assert.equal(ruleset.enforcement, "active");
      assert.deepEqual(ruleset.conditions.ref_name.include, ["refs/heads/main"]);
      assert.deepEqual(ruleset.rules.map((rule) => rule.type).sort(), ["merge_queue", "required_status_checks"]);
      const queue = ruleOf(ruleset, "merge_queue");
      assert.equal(queue.merge_method, "MERGE");
      assert.equal(queue.grouping_strategy, "HEADGREEN");
      const required = ruleOf(ruleset, "required_status_checks");
      assert.equal(required.strict_required_status_checks_policy, false);
      assert.deepEqual(required.required_status_checks, [{ context: "test (ubuntu-latest)" }, { context: "test (windows-latest)" }, { context: "verify" }]);
      assert.deepEqual(ruleset.bypass_actors, []);
      assert.match(wired.text, /only if the user approves/);
      assert.equal((wired.data.protection as { approved: boolean }).approved, false);
    });
  });
});

test("app-setup 11.16 the ruleset wire_pipeline proposes also requires each pipeline job the parts the server mounts contribute, after the test check, and then verify (11.18)", async () => {
  await withProject(async ({ folder, project }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    await withTempDir(async (home) => {
      checksPlugin(home);
      await approveCheckout(folder, project, home);
      const gh = path.join(home, "gh.mjs");
      writeFileSync(gh, `console.log(${JSON.stringify(JSON.stringify({ message: "Branch not protected", status: "404" }))});\nprocess.exit(1);\n`);
      await withAgent(folder, claudeCode("claude-1", { setup: { storytreeHome: home }, protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
        const wired = await agent.call("wire_pipeline", { test: "npm test" });
        assert.equal(wired.isError, false, wired.text);
        const ruleset = rulesetProposed(wired.text, "someone/shop");
        assert.deepEqual(ruleOf(ruleset, "required_status_checks").required_status_checks, [{ context: "test (ubuntu-latest)" }, { context: "my check" }, { context: "verify" }]);
      });
    });
  });
});

test("app-setup 11.15 the answer says the workflow runs on pull requests, on push to main and on the merge queue's groups, and names the checks the parts the server mounts contribute", async () => {
  await withProject(async ({ folder, project }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    await withTempDir(async (home) => {
      checksPlugin(home);
      await approveCheckout(folder, project, home);
      const gh = path.join(home, "gh.mjs");
      writeFileSync(gh, `console.log(${JSON.stringify(JSON.stringify({ message: "Branch not protected", status: "404" }))});\nprocess.exit(1);\n`);
      await withAgent(folder, claudeCode("claude-1", { setup: { storytreeHome: home }, protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
        const wired = await agent.call("wire_pipeline", { test: "npm test" });
        assert.equal(wired.isError, false, wired.text);
        assert.match(wired.text, /on every pull request, on push to main and on the merge queue's groups it runs `npm test` on linux, and my check from storytree's source at /);
      });
    });
  });
});

test("app-setup 11.17 beside the merge-queue ruleset, wire_pipeline says GitHub refuses it on a private repository on a free plan and gives the classic branch-protection command as the fallback, running neither and only reading the setting", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const gh = path.join(folder, "gh.mjs");
    const calls = path.join(folder, "gh-calls.txt");
    const unprotected = { message: "Branch not protected", status: "404" };
    writeFileSync(gh, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(" ") + "\\n");\nconsole.log(${JSON.stringify(JSON.stringify(unprotected))});\nprocess.exit(1);\n`);
    await withAgent(folder, claudeCode("claude-1", { protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
      const wired = await agent.call("wire_pipeline", { test: "npm test" });
      assert.equal(wired.isError, false, wired.text);
      const lines = wired.text.split("\n");
      const ruleset = lines.findIndex((line) => line.startsWith("gh api -X POST repos/someone/shop/rulesets"));
      const classic = lines.findIndex((line) => line.startsWith("gh api -X PUT repos/someone/shop/branches/main/protection"));
      assert.notEqual(ruleset, -1, wired.text);
      assert.ok(classic > ruleset, `the classic command follows the ruleset: ${wired.text}`);
      assert.match(lines.slice(ruleset, classic).join("\n"), /refuses[^\n]*private repository[^\n]*free plan/i);
      assert.match(lines[classic - 1]!, /refused|fallback|instead/i);
      const data = wired.data as { written: boolean; protection: { approved: boolean; command: string; fallback: string } };
      assert.equal(data.written, true);
      assert.equal(data.protection.approved, false);
      assert.ok(data.protection.command.startsWith("gh api -X POST repos/someone/shop/rulesets"), data.protection.command);
      assert.ok(data.protection.fallback.startsWith("gh api -X PUT repos/someone/shop/branches/main/protection"), data.protection.fallback);
      assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), ["api repos/someone/shop/branches/main/protection"], "it only read the setting");
    });
  });
});

test("app-setup 11.17 where GitHub refuses protection on the repository's plan, wire_pipeline proposes neither the ruleset nor the classic command, and says the merge queue is unavailable there", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const gh = path.join(folder, "gh.mjs");
    const refused = { message: "Upgrade to GitHub Pro or make this repository public to enable this feature.", status: "403" };
    writeFileSync(gh, `console.log(${JSON.stringify(JSON.stringify(refused))});\nprocess.exit(1);\n`);
    await withAgent(folder, claudeCode("claude-1", { protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
      const wired = await agent.call("wire_pipeline", { test: "npm test" });
      assert.equal(wired.isError, false, wired.text);
      assert.doesNotMatch(wired.text, /-X POST[^\n]*rulesets/);
      assert.doesNotMatch(wired.text, /-X PUT/);
      assert.match(wired.text, /merge queue[^\n]*(unavailable|not available|cannot)/i);
      assert.equal((wired.data as { written: boolean }).written, true);
    });
  });
});

test("app-setup 11.9 wire_pipeline writes, lists and proposes as status checks the pipeline jobs the parts the server mounts contribute, at this storytree's release, and none of a part not named (ADR-1170 D2)", async () => {
  await withProject(async ({ folder, project }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    await withTempDir(async (home) => {
      checksPlugin(home);
      await approveCheckout(folder, project, home);
      const gh = path.join(home, "gh.mjs");
      writeFileSync(gh, `console.log(${JSON.stringify(JSON.stringify({ message: "Branch not protected", status: "404" }))});\nprocess.exit(1);\n`);
      const wire = async () => {
        let text = "";
        await withAgent(folder, claudeCode("claude-1", { setup: { storytreeHome: home }, protection: protectionThrough(process.execPath, [gh]) }), async (agent) => {
          const wired = await agent.call("wire_pipeline", { test: "npm test" });
          assert.equal(wired.isError, false, wired.text);
          text = wired.text;
        });
        return { wired: { text }, workflow: readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8") };
      };
      const named = await wire();
      assert.ok(named.workflow.includes(`my-check --at ${storytreeRef()} "$GITHUB_WORKSPACE"`), named.workflow);
      assert.match(named.wired.text, new RegExp(`on linux, and my check from storytree's source at ${storytreeRef()}\\.`));
      assert.match(named.wired.text, /"contexts":\["test \(ubuntu-latest\)","my check"\]/);

      checksPlugin(home, false);
      const not = await wire();
      assert.match(not.workflow, /- run: "npm test"/);
      assert.doesNotMatch(not.workflow, /my-check/, not.workflow);
      assert.match(not.wired.text, /"contexts":\["test \(ubuntu-latest\)"\]/);
      assert.doesNotMatch(not.wired.text, /my check|storytree's source/);
    });
  });
});

function testJobRuns(workflow: string): string[] {
  const job = workflow.slice(workflow.indexOf("\n  test:"));
  return [...job.matchAll(/^ {6}- run: (".*")$/gm)].map((match) => JSON.parse(match[1]!) as string);
}

test("app-setup 11.6 in a project that imports a folder recorded by repository and commit, wire_pipeline's pipeline fetches it at that commit beside the checkout, where the folder sits, and installs its own dependencies, before the project's install and tests; it moves only when the folder is imported again", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const around = path.dirname(folder);
    const origin = path.join(around, "viewer-origin.git");
    git(around, "init", "-q", "--bare", origin);
    const viewer = path.join(around, "viewer");
    mkdirSync(viewer);
    git(viewer, "init", "-q");
    writeFileSync(path.join(viewer, "package.json"), JSON.stringify({ name: "viewer", version: "1.0.0" }));
    writeFileSync(path.join(viewer, "package-lock.json"), JSON.stringify({ name: "viewer", lockfileVersion: 3, packages: {} }));
    git(viewer, "add", ".");
    git(viewer, "commit", "-q", "-m", "first");
    git(viewer, "remote", "add", "origin", origin);
    git(viewer, "push", "-q", "origin", "HEAD:refs/heads/main");
    const first = git(viewer, "rev-parse", "HEAD").trim();

    await withAgent(folder, claudeCode("claude-1", { protection: async () => "allowed" }), async (agent) => {
      assert.equal((await agent.call("import_project", { folder: "../viewer" })).isError, false);
      const wired = await agent.call("wire_pipeline", { install: "npm ci", test: "npm test" });
      assert.equal(wired.isError, false, wired.text);
      const runs = testJobRuns(readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8"));
      const install = runs.indexOf("npm ci");
      assert.ok(install > 0, runs.join("\n"));
      const fetches = runs.slice(0, install);
      assert.ok(fetches.some((command) => command.includes(first)), fetches.join("\n"));
      assert.ok(fetches.some((command) => /^npm ci\b.*"\.\.\/viewer"/.test(command)), `the viewer's own dependencies are installed by its lockfile: ${fetches.join("\n")}`);
      assert.match(wired.text, new RegExp(first.slice(0, 7)));

      const ci = path.join(around, "ci");
      mkdirSync(path.join(ci, "work"), { recursive: true });
      for (const command of fetches.filter((line) => line.startsWith("git "))) execSync(command, { cwd: path.join(ci, "work"), stdio: "pipe" });
      assert.equal(git(path.join(ci, "viewer"), "rev-parse", "HEAD").trim(), first);
      assert.ok(existsSync(path.join(ci, "viewer", "package.json")));

      writeFileSync(path.join(viewer, "index.js"), "export const viewer = 2;\n");
      git(viewer, "add", ".");
      git(viewer, "commit", "-q", "-m", "second");
      git(viewer, "push", "-q", "origin", "HEAD:refs/heads/main");
      const second = git(viewer, "rev-parse", "HEAD").trim();
      await agent.call("wire_pipeline", { install: "npm ci", test: "npm test" });
      assert.ok(readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8").includes(first), "still the recorded commit");
      assert.equal((await agent.call("import_project", { folder: "../viewer" })).isError, false);
      await agent.call("wire_pipeline", { install: "npm ci", test: "npm test" });
      const moved = readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8");
      assert.ok(moved.includes(second) && !moved.includes(first), moved);
    });
  });
});

test("app-setup 11.7 an import recorded with no repository is named by wire_pipeline as one CI cannot fetch, with what the user can do, and nothing is fetched for it", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const viewer = path.join(path.dirname(folder), "viewer");
    mkdirSync(viewer);
    writeFileSync(path.join(viewer, "package.json"), JSON.stringify({ name: "viewer" }));
    await withAgent(folder, claudeCode("claude-1", { protection: async () => "allowed" }), async (agent) => {
      assert.equal((await agent.call("import_project", { folder: "../viewer" })).isError, false);
      const wired = await agent.call("wire_pipeline", { test: "npm test" });
      assert.equal(wired.isError, false, wired.text);
      assert.match(wired.text, /CI cannot fetch/);
      assert.ok(wired.text.includes(realpathSync.native(viewer)), wired.text);
      assert.match(wired.text, /import it again/);
      assert.deepEqual(testJobRuns(readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8")), ["npm test"]);
    });
  });
});

test("app-setup 11.11 in a Python project, or one importing a Python folder, wire_pipeline's test job sets up Python and uv at pinned commits, and Poetry where a poetry.lock is, before its install and tests; an imported Python folder's own dependencies are installed by its lockfile", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const around = path.dirname(folder);
    const pushed = (name: string, files: Record<string, string>): void => {
      const origin = path.join(around, `${name}-origin.git`);
      git(around, "init", "-q", "--bare", origin);
      const at = path.join(around, name);
      mkdirSync(at);
      git(at, "init", "-q");
      for (const [file, text] of Object.entries(files)) writeFileSync(path.join(at, file), text);
      git(at, "add", ".");
      git(at, "commit", "-q", "-m", "first");
      git(at, "remote", "add", "origin", origin);
      git(at, "push", "-q", "origin", "HEAD:refs/heads/main");
    };
    pushed("orders", { "pyproject.toml": '[project]\nname = "orders"\nversion = "1.0.0"\n', "uv.lock": "version = 1\n" });
    pushed("billing", { "setup.py": "from setuptools import setup\nsetup(name='billing')\n" });

    await withAgent(folder, claudeCode("claude-1", { protection: async () => "allowed" }), async (agent) => {
      assert.equal((await agent.call("import_project", { folder: "../orders" })).isError, false);
      assert.equal((await agent.call("import_project", { folder: "../billing" })).isError, false);
      assert.equal((await agent.call("wire_pipeline", { install: "npm ci", test: "npm test" })).isError, false);
      const importing = readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8");
      const steps = importing.slice(importing.indexOf("\n  test:"));
      assert.match(steps, /- uses: actions\/setup-python@[0-9a-f]{40} # v[\d.]+\n/, steps);
      assert.match(steps, /- uses: astral-sh\/setup-uv@[0-9a-f]{40} # v[\d.]+\n/, steps);
      assert.ok(steps.indexOf("setup-uv") < steps.indexOf("- run:"), "Python is set up before anything runs");
      const runs = testJobRuns(importing);
      const fetched = runs.slice(0, runs.indexOf("npm ci"));
      assert.ok(fetched.includes('uv sync --frozen --directory "../orders"'), runs.join("\n"));
      assert.ok(fetched.includes('python -m pip install "../billing"'), `a Python folder with no lockfile is installed by pip: ${runs.join("\n")}`);
      assert.doesNotMatch(importing, /poetry/, "no poetry.lock, no Poetry");

      writeFileSync(path.join(folder, "pyproject.toml"), '[tool.poetry]\nname = "shop"\n');
      writeFileSync(path.join(folder, "poetry.lock"), "");
      assert.equal((await agent.call("wire_pipeline", { install: "poetry install", test: "poetry run pytest -rA" })).isError, false);
      const poetry = testJobRuns(readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8"));
      assert.ok(poetry.indexOf("pipx install poetry") >= 0 && poetry.indexOf("pipx install poetry") < poetry.indexOf("poetry install"), poetry.join("\n"));

      git(folder, "remote", "set-url", "origin", "https://gitlab.com/someone/shop.git");
      const elsewhere = await agent.call("wire_pipeline", { install: "poetry install", test: "poetry run pytest -rA" });
      assert.equal(elsewhere.isError, false, elsewhere.text);
      assert.match(elsewhere.text, /before it merges \(Python 3 and uv for the tests\):\n {2}pipx install poetry\n/, elsewhere.text);
    });
  });
});

test("app-setup 11.12 when the test command runs pytest without -rA, wire_pipeline says CI health cannot credit its numbered tests and to wire it again with -rA", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    writeFileSync(path.join(folder, "pyproject.toml"), '[project]\nname = "shop"\n');
    await withAgent(folder, claudeCode("claude-1", { protection: async () => "allowed" }), async (agent) => {
      const bare = await agent.call("wire_pipeline", { install: "uv sync --frozen", test: "uv run pytest -q" });
      assert.equal(bare.isError, false, bare.text);
      assert.match(bare.text, /without -rA/);
      assert.match(bare.text, /call wire_pipeline again/);
      for (const test of ["uv run pytest -rA", "uv run pytest -q -rA tests", "npm test"]) {
        const wired = await agent.call("wire_pipeline", { test });
        assert.doesNotMatch(wired.text, /without -rA/, test);
      }
    });
  });
});

test("9.43 show_plan with project gives the plan of the factory's library or of a project it builds, from either folder, under that project's name; a project outside the circle is refused (ADR-1348 D2)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const [productName, outsideName] = [uniqueProjectName(), uniqueProjectName()];
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      await workRecords(product).createArc({ title: "Ricky's site goes live", intent: "Ship it", endState: "It is live" });
      await storytree.openProject(outsideName);
      const acts = new Map<string, (args: never, call: Call) => Promise<{ text: string; refused?: boolean }>>();
      registerPlanTools(((name, _description, _input, act) => acts.set(name, act as never)) as Define);
      const call = { library, log, project, folder, caller: { session: "claude-1" }, writer: {}, quietMs: 60_000, agent: "orchestrator" } as Call;
      const theirs = await acts.get("show_plan")!({ project: productName } as never, call);
      assert.match(theirs.text, new RegExp(`^project ${productName}:\\n[\\s\\S]*"Ricky's site goes live"`));
      assert.doesNotMatch((await acts.get("show_plan")!({} as never, call)).text, /Ricky's site/, "named nowhere, it is the folder's own plan");
      const fromProduct = { ...call, library: await storytree.openProject(productName), project: productName } as Call;
      assert.match((await acts.get("show_plan")!({ project } as never, fromProduct)).text, new RegExp(`^project ${project}:`));
      const outside = await acts.get("show_plan")!({ project: outsideName } as never, fromProduct);
      assert.equal(outside.refused, true);
      assert.match(outside.text, new RegExp(outsideName));
    } finally {
      await storytree.close();
      await dropTestProjects([productName, outsideName]);
    }
  });
});

test("11.1 show_plan reads every live arc's increments in one ask of the board's arcs, however many arcs the project has (ADR-0836 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    for (const title of ["Launch", "Relaunch", "Sunset"]) {
      const arc = await workRecords(library).createArc({ title, intent: "Ship signup", endState: "Visitors join" });
      await workRecords(library).addIncrement({ arc: arc.id, title: `${title} release`, objective: "Ship the form", body: "Red then green" });
    }
    const acts = new Map<string, (args: never, call: Call) => Promise<{ text: string }>>();
    registerPlanTools(((name, _description, _input, act) => acts.set(name, act as never)) as Define);
    const asked = { arcView: 0, arcViews: 0, boardArcs: 0 };
    const counted = new Proxy(library, {
      get(target, key) {
        if (key === "arcView" || key === "arcViews" || key === "boardArcs") asked[key]++;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const call = { library: counted, log, project, folder, caller: { session: "claude-1" }, writer: {}, quietMs: 60_000, agent: "orchestrator" } as Call;
    const plan = await acts.get("show_plan")!({} as never, call);
    for (const title of ["Launch", "Relaunch", "Sunset"]) assert.ok(plan.text.includes(`"${title} release"`), plan.text);
    assert.deepEqual(asked, { arcView: 0, arcViews: 0, boardArcs: 1 });
  });
});

test("app-setup 11.13 in a project whose package.json's packageManager names pnpm, wire_pipeline's test job enables pnpm through corepack before its install and tests, and a project not on GitHub is told the same command", async () => {
  await withProject(async ({ folder }) => {
    git(folder, "init", "-q");
    git(folder, "remote", "add", "origin", "https://github.com/someone/shop.git");
    const install = "pnpm install --frozen-lockfile";
    await withAgent(folder, claudeCode("claude-1", { protection: async () => "allowed" }), async (agent) => {
      writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "shop", packageManager: "npm@10.9.0" }));
      const plain = await agent.call("wire_pipeline", { install: "npm ci", test: "npm test" });
      assert.equal(plain.isError, false, plain.text);
      assert.deepEqual(testJobRuns(readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8")), ["npm ci", "npm test"]);

      writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "shop", packageManager: "pnpm@9.15.0" }));
      const wired = await agent.call("wire_pipeline", { install, test: "pnpm test" });
      assert.equal(wired.isError, false, wired.text);
      assert.deepEqual(testJobRuns(readFileSync(path.join(folder, ".github/workflows/storytree.yml"), "utf8")), ["corepack enable", install, "pnpm test"]);

      git(folder, "remote", "set-url", "origin", "https://gitlab.com/someone/shop.git");
      const elsewhere = await agent.call("wire_pipeline", { install, test: "pnpm test" });
      assert.equal(elsewhere.isError, false, elsewhere.text);
      assert.match(elsewhere.text, /corepack enable\n(?: {2}.*\n)*? {2}pnpm install --frozen-lockfile\n/, elsewhere.text);
    });
  });
});
