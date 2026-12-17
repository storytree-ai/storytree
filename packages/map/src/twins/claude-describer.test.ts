import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { claudeDescriber } from "./claude-describer.js";

const posixOnly = process.platform === "win32" ? "platform:win32: the stand-in claude is an executable script, which Windows does not run" : false;

const STAND_IN = `
const fs = require("node:fs");
const stdin = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.RECORD_TO, JSON.stringify({
  argv: process.argv.slice(2),
  token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null,
  key: process.env.ANTHROPIC_API_KEY ?? null,
  cwd: fs.realpathSync(process.cwd()),
  stdin,
}));
if (process.env.STAND_IN_MODE === "fail") {
  process.stderr.write("the lane is out of tokens\\n");
  process.exit(3);
}
const ids = [...stdin.matchAll(/^### (\\S+)/gm)].map((match) => match[1]);
const lines = ids.map((id) => JSON.stringify({ id, d: "does " + id }));
process.stdout.write("Here are the descriptions:\\n\`\`\`json\\n" + lines.join("\\n") + "\\n" + JSON.stringify({ id: "zz", d: "not asked" }) + "\\nnot json at all\\n\`\`\`\\n");
`;

interface Recorded { argv: string[]; token: string | null; key: string | null; cwd: string; stdin: string }

async function standIn(): Promise<{ folder: string; command: string; record: string; read(): Promise<Recorded> }> {
  const folder = await mkdtemp(path.join(tmpdir(), "twins-claude-"));
  const command = path.join(folder, "claude");
  await writeFile(command, `#!${process.execPath}\n${STAND_IN}`);
  await chmod(command, 0o755);
  const record = path.join(folder, "recorded.json");
  return { folder, command, record, read: async () => JSON.parse(await readFile(record, "utf8")) as Recorded };
}

const BATCH = [{ id: "q1", code: "function one() { return 1; }" }, { id: "q2", code: "function two() { return 2; }" }];

test("11.3 · the describer runs claude -p --model haiku in a fresh folder with the batch on stdin under its ids, the lane token set and the API key removed, and keeps only answers for ids it sent", { skip: posixOnly }, async () => {
  const fake = await standIn();
  try {
    const describer = claudeDescriber({ env: { ...process.env, STORYTREE_DESCRIBER_COMMAND: fake.command, RECORD_TO: fake.record, CLAUDE_CODE_OAUTH_TOKEN: "lane-token", ANTHROPIC_API_KEY: "sk-secret" } });

    const answers = await describer(BATCH);

    assert.deepEqual([...answers], [["q1", "does q1"], ["q2", "does q2"]]);
    const seen = await fake.read();
    assert.deepEqual(seen.argv, ["-p", "--model", "haiku", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"]);
    assert.equal(seen.token, "lane-token");
    assert.equal(seen.key, null);
    assert.notEqual(seen.cwd, realpathSync(process.cwd()));
    assert.ok(seen.cwd.startsWith(realpathSync(tmpdir())), seen.cwd);
    assert.match(seen.stdin, /^### q1\nfunction one\(\) \{ return 1; \}\s*^### q2\nfunction two\(\) \{ return 2; \}/m);
  } finally {
    await removeTemp(fake.folder);
  }
});

test("11.3 · without a token in the environment the describer takes the lane token from storytree's secrets, and the environment's wins when both are set", { skip: posixOnly }, async () => {
  const fake = await standIn();
  try {
    const home = path.join(fake.folder, "home");
    await mkdir(path.join(home, ".storytree"), { recursive: true });
    await writeFile(path.join(home, ".storytree", "secrets.json"), JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN: "from-secrets" }));
    const base = { PATH: process.env.PATH ?? "", STORYTREE_DESCRIBER_COMMAND: fake.command, RECORD_TO: fake.record };

    await claudeDescriber({ env: base, home })(BATCH);
    assert.equal((await fake.read()).token, "from-secrets");

    await claudeDescriber({ env: { ...base, CLAUDE_CODE_OAUTH_TOKEN: "from-env" }, home })(BATCH);
    assert.equal((await fake.read()).token, "from-env");
  } finally {
    await removeTemp(fake.folder);
  }
});

test("11.3 · a command that exits non-zero rejects with its stderr, and no token at all rejects saying so", { skip: posixOnly }, async () => {
  const fake = await standIn();
  try {
    const env = { PATH: process.env.PATH ?? "", STORYTREE_DESCRIBER_COMMAND: fake.command, RECORD_TO: fake.record, STAND_IN_MODE: "fail", CLAUDE_CODE_OAUTH_TOKEN: "lane-token" };
    await assert.rejects(claudeDescriber({ env })(BATCH), /the lane is out of tokens/);

    const empty = path.join(fake.folder, "empty-home");
    await mkdir(empty, { recursive: true });
    await assert.rejects(claudeDescriber({ env: { PATH: env.PATH, STORYTREE_DESCRIBER_COMMAND: fake.command, RECORD_TO: fake.record }, home: empty })(BATCH), /CLAUDE_CODE_OAUTH_TOKEN/);
  } finally {
    await removeTemp(fake.folder);
  }
});

test("11.3 · the command option wins over the environment's, and with neither the command is claude", { skip: posixOnly }, async () => {
  const fake = await standIn();
  try {
    const env = { PATH: "/nonexistent", STORYTREE_DESCRIBER_COMMAND: "/nonexistent/other", RECORD_TO: fake.record, CLAUDE_CODE_OAUTH_TOKEN: "lane-token" };
    assert.deepEqual([...(await claudeDescriber({ command: fake.command, env })(BATCH)).keys()], ["q1", "q2"]);

    await assert.rejects(claudeDescriber({ env: { PATH: "/nonexistent", RECORD_TO: fake.record, CLAUDE_CODE_OAUTH_TOKEN: "lane-token" } })(BATCH), /claude/);
  } finally {
    await removeTemp(fake.folder);
  }
});
