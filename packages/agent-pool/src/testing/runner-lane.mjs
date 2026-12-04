import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { removeTemp } from "@storytree/test-waits";

export const start = Date.parse("2026-10-06T00:00:00Z");
export const command = (script) => [process.execPath, "-e", script, "--"];
export const receipt = `console.log(JSON.stringify({args:process.argv.slice(1),cwd:process.cwd(),token:process.env.CLAUDE_CODE_OAUTH_TOKEN,keys:['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','ANTHROPIC_API_KEY'].filter(k=>process.env[k]),stdin:require('node:fs').readFileSync(0,'utf8')})); console.error('engine stderr');`;

export async function lane(t) {
  const home = await mkdtemp(join(tmpdir(), "lane-runner-"));
  t.after(() => removeTemp(home));
  const lanesDir = join(home, "lanes"), cwd = join(home, "worktree");
  await mkdir(lanesDir); await mkdir(cwd); await mkdir(join(home, ".storytree"));
  await writeFile(join(home, ".storytree", "secrets.json"), JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN: "test-login" }));
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ engines: { codex: { model: "codex-model" }, claude: { model: "claude-model" } },
    identity: { name: "Lane Owner", email: "owner@example.com" } }));
  const brief = join(home, "brief.md"), log = join(lanesDir, "lane.log"), err = join(lanesDir, "lane.err");
  await writeFile(brief, "Build this increment. Preserve `literal` $text and \"quotes\".\n");
  const lines = [];
  const { CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: _hooks, STORYTREE_SESSION_FILE: _file, INVOCATION_ID: _unit, ...inherited } = process.env;
  return { home, lanesDir, cwd, brief, log, err, addDirs: [join(home, "directory with spaces"), "another"],
    env: { ...inherited, LANES_DIR: lanesDir, CODEX_STOP_AT: "95", FAST_FAIL_S: "120", CLAUDE_CODE_OAUTH_TOKEN: "", OPENAI_API_KEY: "test-api", CODEX_API_KEY: "test-api", CODEX_ACCESS_TOKEN: "test-api", ANTHROPIC_API_KEY: "test-api" },
    commands: { codex: command(receipt), claude: command(receipt) }, now: () => start, say: (line) => lines.push(line), lines, failed: async () => [], exited: async () => {},
    count: async () => 0 };
}

export async function force(options, engine) {
  const file = options.env.AGENT_POOL_CONFIG || join(options.home, ".storytree", "agent-pool.json");
  const config = JSON.parse(await readFile(file, "utf8").catch(() => "{}"));
  await writeFile(file, JSON.stringify({ ...config, engines: { ...config.engines, override: engine } }));
}

export async function cutOffLane(t) {
  const options = await lane(t);
  const session = "7e1c0a55-0000-4000-8000-0000000c0ffe";
  const runs = join(options.home, "runs"), report = join(options.lanesDir, "pool-increment_abc.report.md");
  const cutOff = `console.log(JSON.stringify({type:'result',subtype:'success',is_error:true,terminal_reason:'api_error',api_error_status:null,result:"API Error: Can't reach the API server \\u2014 check your internet or DNS (ENOTFOUND)",session_id:${JSON.stringify(session)}})); process.exitCode=1;`;
  options.commands.claude = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify(process.argv.slice(1))+'\\n');`
    + ` const n=fs.readFileSync(${JSON.stringify(runs)},'utf8').trim().split('\\n').length; const what=n===1?process.env.FIRST:n===2?process.env.LATER:n===3&&process.env.THIRD||'report';`
    + ` if (n===1) console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}}));`
    + ` if (what==='cut') { ${cutOff} } else if (what==='quiet') setTimeout(()=>{}, 60_000); else if (what==='chatty') { let k=0; const t=setInterval(()=>{ console.log('working '+k); if (++k===7) { clearInterval(t); fs.writeFileSync(${JSON.stringify(report)}, 'done'); } }, 100); } else if (what==='linger') setTimeout(()=>fs.writeFileSync(${JSON.stringify(report)}, 'done'), 600); else if (what==='report') fs.writeFileSync(${JSON.stringify(report)}, 'done');`);
  options.commands.codex = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify(process.argv.slice(1))+'\\n');`
    + ` if (process.argv.includes('resume')) fs.writeFileSync(${JSON.stringify(report)}, 'done');`
    + ` else { console.log(JSON.stringify({type:'thread.started',thread_id:'codex-thread'})); console.log(JSON.stringify({type:'error',message:'stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses)'})); process.exitCode=1; }`);
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  const told = [];
  options.storytree = async (args) => { told.push(args); return args[0] === "library" ? "The breakdown." : ""; };
  const recorded = [];
  options.failed = async (failure) => (recorded.push(failure), [failure]);
  const script = { answers: [], clock: start };
  options.now = () => script.clock;
  options.sleep = async (ms) => { script.clock += ms; };
  const spoke = () => readFile(options.log, "utf8").then((text) => text.length > 0, () => false);
  const scripted = async () => (await spoke()) ? script.answers.shift() ?? true : true;
  options.reachable = scripted;
  const quiet = (quietMs) => { options.offline = { ceilingMs: 3_600_000, pollMs: 60_000, quietMs, everyMs: 20 }; };
  quiet(3_600_000);
  const calls = async () => (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const reset = async () => { await rm(runs, { force: true }); await rm(report, { force: true }); told.length = 0; recorded.length = 0; options.lines.length = 0; };
  return { options, session, runs, report, told, recorded, script, scripted, quiet, calls, reset };
}
