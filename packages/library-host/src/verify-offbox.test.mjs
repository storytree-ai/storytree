import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, chown, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { letThrough, serverAccount } from '@storytree/local-postgres';
import pg from 'pg';
import { chainOf, checkedPrefix, nextDigest } from './host.mjs';
import { localRestore, verifyOffbox } from './verify-offbox.mjs';

const DBS = ['storytree_storytree', 'storytree-activity', 'storytree-trunks', 'storytree-lag', 'storytree-quality'];
const CORE_DBS = ['storytree_storytree', 'storytree-trunks', 'storytree-lag', 'storytree-quality'];
const sha = text => createHash('sha256').update(text).digest('hex');
const DAY = 24 * 60 * 60 * 1000;
const nameAt = (ms, tag) => new Date(ms).toISOString().replaceAll(/[-:.]/g, '') + '-' + tag;
const T0 = Date.UTC(2026, 9, 20, 0, 0, 0);

function fakeBucket(objects) {
  const downloads = [];
  return {
    downloads,
    async list(pattern) {
      const folder = pattern.split('/')[0];
      return Object.entries(objects).filter(([name]) => name.startsWith(folder + '/'))
        .map(([name, o]) => ({ name, bytes: Buffer.byteLength(o.body), created: o.created })).sort((a, b) => sha(a.name).localeCompare(sha(b.name)));
    },
    async download(name, file) { downloads.push(name); await writeFile(file, objects[name].body); },
  };
}
function backup(objects, last, at, tag, { size = 100, digest = true, alter = d => d, dbs = DBS, sizes = {}, rows = {}, tier } = {}) {
  const prefix = `${tier ? tier + '/' : ''}${nameAt(at, tag)}`;
  const databases = dbs.map(name => {
    const body = `${prefix} ${name} `.padEnd(sizes[name] ?? size, '.');
    objects[`backups/${prefix}/${name}.dump`] = { body, created: at + 60_000 };
    return { name, file: `${name}.dump`, sha256: sha(body), bytes: Buffer.byteLength(body), rows: rows[name] ?? { 'public.record': '1' } };
  });
  const manifest = JSON.stringify({ format: 1, databases }, null, 2);
  objects[`backups/${prefix}/manifest.json`] = { body: manifest, created: at + 120_000 };
  const next = nextDigest(last, prefix, sha(manifest));
  if (digest) objects[`backups/${prefix}/digest.json`] = { body: JSON.stringify(alter(next)), created: at + 121_000 };
  return { prefix, digest: next, manifestHash: sha(manifest) };
}
async function stateDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'verify-offbox-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const noRestore = async () => { throw new Error('no restore was due'); };

test('2.1 · the newest backup is verified off the box: its digest is the chain\'s tip, its manifest hash is recorded in the list a restore takes, and the chain anchors the next run', async (t) => {
  const objects = {};
  const a = backup(objects, undefined, T0, 'aaaaaaaa');
  const b = backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb');
  const c = backup(objects, b.digest, T0 + DAY / 2, 'cccccccc');
  const state = await stateDir(t);
  const lines = [];
  const now = new Date(T0 + DAY);
  const result = await verifyOffbox({ bucket: fakeBucket(objects), state, now, restore: async () => ({}), log: line => lines.push(line) });
  assert.equal(result.prefix, c.prefix);
  const verified = await readFile(path.join(state, 'verified.txt'), 'utf8');
  assert.match(verified, new RegExp(`^${c.manifestHash} ${c.prefix} `, 'm'));
  assert.doesNotThrow(() => checkedPrefix({ prefix: `gs://p-library-backups/backups/${c.prefix}`, manifestHash: c.manifestHash, verified, now,
    objects: Object.entries(objects).filter(([n]) => n.startsWith(`backups/${c.prefix}/`)).map(([name, o]) => ({ name, creation_time: new Date(o.created).toISOString() })) }));

  const d = backup(objects, c.digest, T0 + DAY * 0.75, 'dddddddd');
  const bucket = fakeBucket(objects);
  await verifyOffbox({ bucket, state, now: new Date(T0 + DAY * 1.25), restore: noRestore, log: () => {} });
  assert.ok(!bucket.downloads.some(n => n === `backups/${a.prefix}/digest.json` || n === `backups/${b.prefix}/digest.json`), bucket.downloads.join(', '));
  assert.match(await readFile(path.join(state, 'verified.txt'), 'utf8'), new RegExp(`^${d.manifestHash} ${d.prefix} `, 'm'));
  assert.equal(JSON.parse(await readFile(path.join(state, 'state.json'), 'utf8')).anchor.seq, 4);
});

test('2.1 · the newest backup is verified with all four core databases and without storytree-activity', async (t) => {
  const objects = {};
  const a = backup(objects, undefined, T0, 'aaaaaaaa', { dbs: CORE_DBS });
  const state = await stateDir(t);
  const result = await verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(T0 + DAY), restore: async () => ({}), log: () => {} });
  assert.equal(result.prefix, a.prefix);
  assert.match(await readFile(path.join(state, 'verified.txt'), 'utf8'), new RegExp(`^${a.manifestHash} ${a.prefix} `, 'm'));
});

test('2.1 · the newest monthly backup is verified through frequent and weekly digests and recorded by its tier-qualified path', async (t) => {
  const objects = {};
  const a = backup(objects, undefined, T0, 'aaaaaaaa');
  const b = backup(objects, a.digest, T0 + 5 * DAY, 'bbbbbbbb', { tier: 'weekly' });
  const c = backup(objects, b.digest, T0 + 12 * DAY, 'cccccccc', { tier: 'monthly' });
  const state = await stateDir(t);
  const now = new Date(T0 + 13 * DAY);
  const bucket = fakeBucket(objects);
  const result = await verifyOffbox({ bucket, state, now, restoreDue: false, restore: noRestore, log: () => {} });

  assert.equal(result.prefix, c.prefix);
  assert.equal(result.seq, 3);
  assert.ok(bucket.downloads.includes(`backups/${c.prefix}/digest.json`), bucket.downloads.join(', '));
  assert.ok(bucket.downloads.includes(`backups/${c.prefix}/manifest.json`), bucket.downloads.join(', '));
  const verified = await readFile(path.join(state, 'verified.txt'), 'utf8');
  assert.match(verified, new RegExp(`^${c.manifestHash} ${c.prefix} `, 'm'));
  const anchor = JSON.parse(await readFile(path.join(state, 'state.json'), 'utf8')).anchor;
  assert.equal(anchor.prefix, c.prefix);
  assert.equal(anchor.seq, 3);
  assert.doesNotThrow(() => checkedPrefix({ prefix: `gs://p-library-backups/backups/${c.prefix}`, manifestHash: c.manifestHash, verified, now,
    objects: Object.entries(objects).filter(([n]) => n.startsWith(`backups/${c.prefix}/`)).map(([name, o]) => ({ name, creation_time: new Date(o.created).toISOString() })) }));
});

const refusals = [
  ['a digest that does not link to the one before it', objects => {
    const a = backup(objects, undefined, T0, 'aaaaaaaa');
    const previous = 'f'.repeat(64);
    backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb', { alter: d => ({ ...d, previous, chain: chainOf(previous, d.seq, d.prefix, d.manifest) }) });
  }, /chain/],
  ['a missing sequence number', objects => {
    const a = backup(objects, undefined, T0, 'aaaaaaaa');
    backup(objects, { ...a.digest, seq: 2 }, T0 + DAY / 4, 'bbbbbbbb', { alter: d => ({ ...d, previous: a.digest.chain }) });
  }, /chain/],
  ['two digests with one sequence number', objects => {
    const a = backup(objects, undefined, T0, 'aaaaaaaa');
    backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb');
    backup(objects, a.digest, T0 + DAY / 2, 'cccccccc');
  }, /chain/],
  ['a digest naming another backup', objects => {
    backup(objects, undefined, T0, 'aaaaaaaa', { alter: d => ({ ...d, prefix: 'elsewhere' }) });
  }, /digest/],
  ['a newest backup with no digest', objects => {
    const a = backup(objects, undefined, T0, 'aaaaaaaa');
    backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb', { digest: false });
  }, /digest/],
  ['a newest backup whose manifest is not the one its digest names', objects => {
    const a = backup(objects, undefined, T0, 'aaaaaaaa');
    const b = backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb');
    objects[`backups/${b.prefix}/manifest.json`].body += ' ';
  }, /manifest/],
  ['a newest backup missing a dump', objects => {
    const a = backup(objects, undefined, T0, 'aaaaaaaa');
    const b = backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb');
    delete objects[`backups/${b.prefix}/storytree-lag.dump`];
  }, /dump/],
  ['a newest backup missing a core database', objects => {
    backup(objects, undefined, T0, 'aaaaaaaa', { dbs: DBS.slice(0, 4) });
  }, /core/],
  ['a dump that is not its manifest\'s size', objects => {
    const a = backup(objects, undefined, T0, 'aaaaaaaa');
    const b = backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb');
    objects[`backups/${b.prefix}/storytree-trunks.dump`].body += 'x';
  }, /dump/],
  ['a dump far smaller than the previous run\'s', objects => {
    const a = backup(objects, undefined, T0, 'aaaaaaaa', { size: 1000 });
    backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb', { size: 300 });
  }, /previous/],
  ['a newest backup whose objects were not made when its name says', objects => {
    const a = backup(objects, undefined, T0, 'aaaaaaaa');
    const b = backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb');
    objects[`backups/${b.prefix}/storytree-lag.dump`].created = T0 + DAY / 4 + 3 * 60 * 60 * 1000;
  }, /creation/],
];
for (const [what, make, error] of refusals) {
  test(`2.1 · verification refuses ${what}, and records nothing`, async (t) => {
    const objects = {};
    make(objects);
    const state = await stateDir(t);
    await assert.rejects(verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(T0 + DAY), restore: async () => ({}), log: () => {} }), error);
    assert.deepEqual(await readdir(state), []);
  });
}

for (const [what, tier, wrongPrefix] of [
  ['only its basename', 'weekly', prefix => prefix.split('/').at(-1)],
  ['the wrong tier', 'monthly', prefix => `weekly/${prefix.split('/').at(-1)}`],
]) {
  test(`2.1 · verification refuses a nested backup whose digest names ${what}, and records nothing`, async (t) => {
    const objects = {};
    const a = backup(objects, undefined, T0, 'aaaaaaaa');
    const at = tier === 'weekly' ? T0 + 5 * DAY : T0 + 12 * DAY;
    backup(objects, a.digest, at, 'bbbbbbbb', { tier, alter: d => {
      const prefix = wrongPrefix(d.prefix);
      return { ...d, prefix, chain: chainOf(d.previous, d.seq, prefix, d.manifest) };
    } });
    const state = await stateDir(t);
    await assert.rejects(verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(at + DAY), restoreDue: false, restore: noRestore, log: () => {} }), /digest/);
    assert.deepEqual(await readdir(state), []);
  });
}

test('2.1 · verification accepts a library dump shrunk by dropping public.embedding rows from the new manifest', async (t) => {
  const objects = {};
  const a = backup(objects, undefined, T0, 'aaaaaaaa', {
    sizes: { storytree_storytree: 1000 },
    rows: { storytree_storytree: { 'public.record': '1', 'public.embedding': '500' } },
  });
  const b = backup(objects, a.digest, T0 + DAY / 4, 'bbbbbbbb', { sizes: { storytree_storytree: 300 } });
  const state = await stateDir(t);
  const result = await verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(T0 + DAY), restore: async () => ({}), log: () => {} });
  assert.equal(result.prefix, b.prefix);
  assert.match(await readFile(path.join(state, 'verified.txt'), 'utf8'), new RegExp(`^${b.manifestHash} ${b.prefix} `, 'm'));
});

test('2.1 · verification refuses a chain that no longer passes through the digest the last run verified', async (t) => {
  const objects = {};
  const a = backup(objects, undefined, T0, 'aaaaaaaa');
  const state = await stateDir(t);
  await verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(T0 + DAY), restore: async () => ({}), log: () => {} });
  delete objects[`backups/${a.prefix}/digest.json`];
  const forged = backup(objects, undefined, T0 + 1000, 'ffffffff');
  backup(objects, forged.digest, T0 + DAY / 4, 'bbbbbbbb');
  const before = await readFile(path.join(state, 'verified.txt'), 'utf8');
  await assert.rejects(verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(T0 + DAY), restore: noRestore, log: () => {} }), /last verified/);
  assert.equal(await readFile(path.join(state, 'verified.txt'), 'utf8'), before);
});

test('2.2 · a weekly restore proof downloads the nested dumps and uses only the timestamp-id in its filename', async (t) => {
  const objects = {};
  const a = backup(objects, undefined, T0 + 5 * DAY, 'aaaaaaaa', { tier: 'weekly' });
  const state = await stateDir(t);
  const restored = [];
  const restore = async (directory, manifest) => {
    for (const entry of manifest.databases) restored.push(sha(await readFile(path.join(directory, entry.file))) === entry.sha256 && entry.name);
    return Object.fromEntries(manifest.databases.map(d => [d.name, d.rows]));
  };
  const bucket = fakeBucket(objects);
  const result = await verifyOffbox({ bucket, state, now: new Date(T0 + 6 * DAY), restore, log: () => {} });

  assert.equal(result.prefix, a.prefix);
  assert.equal(result.restored, true);
  assert.deepEqual(restored, DBS);
  for (const name of DBS) assert.ok(bucket.downloads.includes(`backups/${a.prefix}/${name}.dump`), bucket.downloads.join(', '));
  const proofs = (await readdir(state)).filter(f => f.startsWith('restore-'));
  assert.deepEqual(proofs, [`restore-${path.basename(a.prefix)}.json`]);
  const proof = JSON.parse(await readFile(path.join(state, proofs[0]), 'utf8'));
  assert.equal(proof.prefix, a.prefix);
  assert.equal(proof.manifest, a.manifestHash);
  assert.deepEqual(Object.keys(proof.databases), DBS);
});

test('2.2 · a restore proof is due weekly: it restores every dump checked against its manifest, records the proof, and is not repeated within the week', async (t) => {
  const objects = {};
  const a = backup(objects, undefined, T0, 'aaaaaaaa');
  const state = await stateDir(t);
  const restored = [];
  const restore = async (directory, manifest) => {
    for (const entry of manifest.databases) restored.push(sha(await readFile(path.join(directory, entry.file))) === entry.sha256 && entry.name);
    return Object.fromEntries(manifest.databases.map(d => [d.name, d.rows]));
  };
  await verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(T0 + DAY), restore, log: () => {} });
  assert.deepEqual(restored, DBS);
  const proofs = (await readdir(state)).filter(f => f.startsWith('restore-'));
  assert.equal(proofs.length, 1);
  const proof = JSON.parse(await readFile(path.join(state, proofs[0]), 'utf8'));
  assert.equal(proof.prefix, a.prefix);
  assert.equal(proof.manifest, a.manifestHash);
  assert.deepEqual(Object.keys(proof.databases), DBS);

  const b = backup(objects, a.digest, T0 + 2 * DAY, 'bbbbbbbb');
  await verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(T0 + 3 * DAY), restore: noRestore, log: () => {} });
  const c = backup(objects, b.digest, T0 + 8 * DAY, 'cccccccc');
  restored.length = 0;
  await verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(T0 + 8 * DAY + 60 * 60 * 1000), restore, log: () => {} });
  assert.deepEqual(restored, DBS, 'a week after the last proof, the next one runs');
  assert.ok((await readdir(state)).includes(`restore-${c.prefix}.json`));

  const d = backup(objects, c.digest, T0 + 16 * DAY, 'dddddddd');
  await assert.rejects(verifyOffbox({ bucket: fakeBucket(objects), state, now: new Date(T0 + 16 * DAY + 60 * 60 * 1000), restore: async () => { throw new Error('row counts differ'); }, log: () => {} }), /row counts/);
  assert.ok(!(await readFile(path.join(state, 'verified.txt'), 'utf8')).includes(d.manifestHash));
});

const pgBin = (() => {
  try {
    const bin = execFileSync('pg_config', ['--bindir'], { encoding: 'utf8' }).trim();
    return ['initdb', 'pg_ctl', 'postgres', 'pg_dump', 'pg_restore'].every(tool => existsSync(path.join(bin, tool + (process.platform === 'win32' ? '.exe' : '')))) ? bin : undefined;
  } catch { return undefined; }
})();

test('2.2 · the weekly restore puts each dump into a throwaway local server and checks its row counts against the manifest', { skip: process.platform === 'win32' ? 'platform:linux: the source server\'s socket option takes no Windows path' : !pgBin && 'other: no PostgreSQL install with a server and pg_dump on this machine' }, async (t) => {
  const work = await mkdtemp(path.join(tmpdir(), 'verify-offbox-restore-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const tool = name => path.join(pgBin, name);
  const data = path.join(work, 'source');
  const account = serverAccount();
  const asAccount = account === undefined ? {} : { uid: account.uid, gid: account.gid };
  if (account !== undefined) {
    await chown(work, account.uid, account.gid);
    letThrough(data, account);
  }
  assert.equal(spawnSync(tool('initdb'), ['-D', data, '-A', 'trust', '-U', 'postgres'], asAccount).status, 0);
  const port = await new Promise(resolve => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
  const started = spawnSync(tool('pg_ctl'), ['-D', data, '-l', path.join(work, 'source.log'), '-w', 'start', '-o', `-p ${port} -k ${work} -c listen_addresses=127.0.0.1`], asAccount);
  assert.equal(started.status, 0, String(started.stderr));
  t.after(() => spawnSync(tool('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], asAccount));
  const client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', database: 'postgres' });
  await client.connect();
  await client.query('CREATE TABLE record (id int)');
  await client.query('INSERT INTO record SELECT generate_series(1, 7)');
  await client.query('CREATE TABLE embedding (id int)');
  await client.query('INSERT INTO embedding SELECT generate_series(1, 11)');
  await client.end();
  const dumped = spawnSync(tool('pg_dump'), ['-Fc', '--no-password', '--exclude-table-data=public.embedding', '-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-f', path.join(work, 'storytree-lag.dump'), 'postgres']);
  assert.equal(dumped.status, 0, String(dumped.stderr));
  const entry = { name: 'storytree-lag', file: 'storytree-lag.dump', rows: { 'public.record': '7' } };
  const pgRestore = path.join(pgBin, 'pg_restore');
  assert.deepEqual(await localRestore(work, { databases: [entry] }, { pgRestore }), { 'storytree-lag': { 'public.record': '7' } });
  await assert.rejects(localRestore(work, { databases: [{ ...entry, rows: { 'public.record': '8' } }] }, { pgRestore }), /row counts/);
});

test('2.3 · run from the command line, it reads the cloud project and the state folder it is given, and records nothing from an empty bucket', { skip: process.platform === 'win32' && 'platform:linux: the stand-in gcloud is a shell script' }, async (t) => {
  const folder = await stateDir(t);
  const calls = path.join(folder, 'calls');
  await writeFile(path.join(folder, 'gcloud'), `#!/bin/sh\necho "$*" >> '${calls}'\necho '[]'\n`);
  await chmod(path.join(folder, 'gcloud'), 0o755);
  const state = path.join(folder, 'state');
  const script = fileURLToPath(new URL('./verify-offbox.mjs', import.meta.url));
  const run = spawnSync(process.execPath, ['--import', 'tsx', script, '--project', 'named-project', '--state', state],
    { encoding: 'utf8', env: { ...process.env, PATH: `${folder}${path.delimiter}${process.env.PATH}` } });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /No backup carries a digest/);
  assert.deepEqual((await readFile(calls, 'utf8')).trim().split('\n'), ['--quiet storage objects list gs://named-project-library-backups/backups/** --format=json']);
  assert.ok(!existsSync(state), 'nothing is recorded');
});
