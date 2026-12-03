import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { removeTemp } from '@storytree/test-waits';

const scripts = [
  {
    name: 'verify-local.mjs',
    loader: [],
    dryRun: 'DRY RUN: create two unique, marked local fixture databases; dump/restore/check schemas, indexes, sequence state and counts; reject a bad hash; drop only those fixtures. No changes.',
    usage: 'Error: Usage: verify-local.mjs [--dry-run]',
  },
  {
    name: 'smoke.mjs',
    loader: ['--import', 'tsx'],
    dryRun: 'DRY RUN: isolated Storytree home; read the copied arcs and plan; create/claim/release/drop one throwaway project; verify tailnet address. No changes.',
    usage: 'Error: Usage: node --import tsx smoke.mjs [--dry-run]',
  },
];

async function runIn(t, script, args) {
  const home = await mkdtemp(path.join(tmpdir(), 'library-host-script-home-'));
  t.after(() => removeTemp(home));
  const file = fileURLToPath(new URL(`./${script.name}`, import.meta.url));
  const run = spawnSync(process.execPath, [...script.loader, file, ...args],
    { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  return { ...run, homeAfter: await readdir(home) };
}

for (const script of scripts) {
  test(`1.7 · ${script.name} --dry-run prints its DRY RUN line alone, exits 0 and writes nothing under the home folder`, async (t) => {
    const run = await runIn(t, script, ['--dry-run']);
    assert.equal(run.stderr, '');
    assert.equal(run.stdout, `${script.dryRun}\n`);
    assert.equal(run.status, 0);
    assert.deepEqual(run.homeAfter, []);
  });

  for (const args of [['--real'], ['--dry-run', '--force']]) {
    test(`1.7 · ${script.name} ${args.join(' ')} is refused with its usage error, prints nothing and writes nothing under the home folder`, async (t) => {
      const run = await runIn(t, script, args);
      assert.equal(run.status, 1);
      assert.ok(run.stderr.includes(script.usage), run.stderr);
      assert.equal(run.stdout, '');
      assert.deepEqual(run.homeAfter, []);
    });
  }
}

test("plugin-loader 3.3 · smoke.mjs's real branch hands Session management's friction closing step to the library before its first isolated CLI read", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'library-host-smoke-registration-'));
  t.after(() => removeTemp(home));
  const smoke = new URL('./smoke.mjs', import.meta.url).href;
  const registry = new URL('../../library/src/work/in-flight/closing-steps.ts', import.meta.url).href;
  const parts = new URL('../../session-management/src/friction/closing.ts', import.meta.url).href;
  const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
import assert from 'node:assert/strict';
try { await import(${JSON.stringify(smoke)}); }
catch {
  const [{ handedClosingSteps }, { frictionParts }] = await Promise.all([import(${JSON.stringify(registry)}), import(${JSON.stringify(parts)})]);
  assert.deepEqual(handedClosingSteps(), frictionParts.filter((part) => !('kind' in part)));
  console.log('friction closing step registered');
}
`], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home }, timeout: 30_000 });
  assert.equal(run.status, 0, run.stderr || run.error?.message);
  assert.equal(run.stdout, 'friction closing step registered\n');
});
