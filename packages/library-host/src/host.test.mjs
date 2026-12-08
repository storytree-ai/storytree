import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { removeTemp } from '@storytree/test-waits';
import { bundleRuntime, checkedCounts, checkedManifest, checkedPrefix, dumpCommand, dumpRole, lastDigest, mintProject, nextDigest, restoreCommand, restorer, saveDigest, timerUnits } from './host.mjs';
import * as host from './host.mjs';

const TEST_CORE = ['storytree_storytree', 'storytree-trunks', 'storytree-lag', 'storytree-quality'];
const testSha = text => createHash('sha256').update(text).digest('hex');

async function monthlyBackup(t) {
  const at = new Date('2026-11-01T00:00:00Z');
  const id = '20261101T000000000Z-deadbeef';
  const folder = `backups/monthly/${id}`;
  const prefix = `gs://example-project-library-backups/${folder}`;
  const root = await mkdtemp(path.join(tmpdir(), 'library-host-backup-workflow-'));
  t.after(() => removeTemp(root));
  const logs = path.join(root, 'logs');
  const digests = path.join(root, 'digests');
  await mkdir(logs);
  await mkdir(digests);
  const previous = { format: 1, seq: 1, prefix: '20261031T000000000Z-aaaaaaaa', manifest: 'a'.repeat(64), previous: '0'.repeat(64), chain: 'f'.repeat(64) };
  await writeFile(path.join(digests, '00000001.json'), JSON.stringify(previous));
  const bodies = new Map(TEST_CORE.map(name => [`${name}.dump`, `${name} dump\n`]));
  const calls = [];
  let uploadedDigest;
  const result = await host.backup({
    at,
    id: 'deadbeef',
    logs,
    digests,
    entries: async (receivedAt, directory) => {
      assert.equal(receivedAt, at);
      assert.equal(directory, path.join(logs, id));
      const entries = [];
      for (const name of TEST_CORE) {
        const file = `${name}.dump`;
        const body = bodies.get(file);
        await writeFile(path.join(directory, file), body);
        entries.push({ name, file, sha256: testSha(body), bytes: Buffer.byteLength(body), rows: { 'public.record': '1' } });
      }
      return entries;
    },
    project: async () => 'example-project',
    storage: async args => {
      calls.push([...args]);
      if (args[0] === 'cp' && args[2] === `${prefix}/digest.json`) uploadedDigest = await readFile(args[1], 'utf8');
      return args[0] === 'ls' ? 'listed' : '';
    },
  });
  const manifestText = await readFile(path.join(result.directory, 'manifest.json'), 'utf8');
  const digest = JSON.parse(await readFile(path.join(result.directory, 'digest.json'), 'utf8'));
  return { result, calls, uploadedDigest, manifestText, digest, digests, previous, folder, prefix, id };
}

test('1.8 · the monthly backup workflow uploads every dump, manifest and digest exactly once into the monthly tier', async (t) => {
  assert.equal(typeof host.backup, 'function', 'backup is exported with injectable operations for its workflow');
  const run = await monthlyBackup(t);
  assert.equal(run.result.prefix, run.prefix);
  assert.equal(run.result.directory, path.join(path.dirname(run.digests), 'logs', run.id));
  const files = [...TEST_CORE.map(name => `${name}.dump`), 'manifest.json', 'digest.json'];
  const cpCalls = run.calls.filter(call => call[0] === 'cp');
  const destinations = cpCalls.map(call => call[2]);
  assert.deepEqual(destinations, files.map(file => `${run.prefix}/${file}`));
  assert.deepEqual(cpCalls.map(call => call[1]), files.map(file => path.join(run.result.directory, file)));
  assert.ok(cpCalls.every(call => call[3] === '--if-generation-match=0'));
  assert.equal(new Set(destinations).size, files.length);
  assert.deepEqual(run.calls.filter(call => call[0] !== 'cp'), [['ls', `${run.prefix}/`]]);
});

test('1.5 · the monthly backup workflow uploads and saves the next digest with its tier prefix and previous chain', async (t) => {
  assert.equal(typeof host.backup, 'function', 'backup is exported with injectable operations for its workflow');
  const run = await monthlyBackup(t);
  const manifestHash = testSha(run.manifestText);
  const prefix = run.folder.slice('backups/'.length);
  const expected = {
    format: 1,
    seq: 2,
    prefix,
    manifest: manifestHash,
    previous: run.previous.chain,
    chain: '6788c12d49c607fe7fbb0c7ddba531ddf2b4cac5f908bbcdc1ea8da21a4d0f1a',
  };
  assert.deepEqual(JSON.parse(run.uploadedDigest), expected);
  assert.deepEqual(run.digest, expected);
  assert.deepEqual(JSON.parse(await readFile(path.join(run.digests, '00000002.json'), 'utf8')), expected);
});

test('1.8 · every six-hourly backup carries the four core databases, and only midnight UTC adds storytree-activity', () => {
  const core = ['storytree_storytree', 'storytree-trunks', 'storytree-lag', 'storytree-quality'];
  assert.deepEqual(host.backedDatabases(new Date('2026-12-07T00:00:00Z')),
    ['storytree_storytree', 'storytree-activity', 'storytree-trunks', 'storytree-lag', 'storytree-quality']);
  for (const hour of ['06', '12', '18']) {
    assert.deepEqual(host.backedDatabases(new Date(`2026-12-07T${hour}:00:00Z`)), core);
  }
});

test('1.8 · month-start midnight selects monthly, other Sunday midnight weekly, and every other run the frequent path', () => {
  assert.equal(typeof host.backupFolder, 'function', 'backupFolder is exported for the backup upload path');
  const cases = [
    ['2026-11-01T00:00:00Z', 'backups/monthly/20261101T000000000Z-deadbeef'],
    ['2026-12-01T00:00:00Z', 'backups/monthly/20261201T000000000Z-deadbeef'],
    ['2026-12-06T00:00:00Z', 'backups/weekly/20261206T000000000Z-deadbeef'],
    ['2026-12-07T00:00:00Z', 'backups/20261207T000000000Z-deadbeef'],
    ['2026-12-01T06:00:00Z', 'backups/20261201T060000000Z-deadbeef'],
    ['2026-12-06T06:00:00Z', 'backups/20261206T060000000Z-deadbeef'],
    ['2026-12-06T18:00:00Z', 'backups/20261206T180000000Z-deadbeef'],
  ];
  for (const [at, expected] of cases) assert.equal(host.backupFolder(new Date(at), 'deadbeef'), expected, at);
});

test('1.8 · the 06:00 UTC backup dumps every selected core database in order and returns every entry', async () => {
  assert.equal(typeof host.backupSelected, 'function', 'backupSelected is exported for the backup loop');
  const core = ['storytree_storytree', 'storytree-trunks', 'storytree-lag', 'storytree-quality'];
  const calls = [];
  const entries = await host.backupSelected(new Date('2026-12-07T06:00:00Z'), async name => {
    calls.push(name);
    return { name, file: `${name}.dump` };
  });
  assert.deepEqual(calls, core);
  assert.deepEqual(entries, core.map(name => ({ name, file: `${name}.dump` })));
});

test('1.8 · the 06:00 UTC backup owns each 0.3 database, dumps and scratch-restores every selected entry in order, and returns them all', async () => {
  assert.equal(typeof host.backupEntries, 'function', 'backupEntries is exported for the full per-database backup loop');
  const core = ['storytree_storytree', 'storytree-trunks', 'storytree-lag', 'storytree-quality'];
  const directory = '/backups/20261207T060000000Z-deadbeef';
  const entries = core.map(name => ({ name, file: `${name}.dump`, rows: { 'public.record': '17' } }));
  const calls = [];
  const returned = await host.backupEntries(new Date('2026-12-07T06:00:00Z'), directory, {
    ownedDatabase: async name => { calls.push(['ownedDatabase', name]); },
    dump: async (name, dumpDirectory) => {
      calls.push(['dump', name, dumpDirectory]);
      return entries[core.indexOf(name)];
    },
    scratchRestore: async (restoreDirectory, entry) => { calls.push(['scratchRestore', restoreDirectory, entry]); },
    log: message => { calls.push(['log', message]); },
  });
  assert.deepEqual(calls, [
    ['ownedDatabase', 'storytree_storytree'],
    ['dump', 'storytree_storytree', directory],
    ['scratchRestore', directory, entries[0]],
    ['log', 'Dumped, restored and checked storytree_storytree'],
    ['ownedDatabase', 'storytree-trunks'],
    ['dump', 'storytree-trunks', directory],
    ['scratchRestore', directory, entries[1]],
    ['log', 'Dumped, restored and checked storytree-trunks'],
    ['dump', 'storytree-lag', directory],
    ['scratchRestore', directory, entries[2]],
    ['log', 'Dumped, restored and checked storytree-lag'],
    ['dump', 'storytree-quality', directory],
    ['scratchRestore', directory, entries[3]],
    ['log', 'Dumped, restored and checked storytree-quality'],
  ]);
  assert.deepEqual(returned, entries);
});

test('1.7 · a backup dry-run prints the four core databases at 06:00 UTC and the full five-database list at midnight UTC', async () => {
  const dryRun = async now => {
    const lines = [];
    const original = console.log;
    console.log = (...args) => { lines.push(args.join(' ')); };
    try { await host.main(['backup', '--dry-run'], now); } finally { console.log = original; }
    return lines;
  };
  const atSix = await dryRun(new Date('2026-12-07T06:00:00Z'));
  const atMidnight = await dryRun(new Date('2026-12-08T00:00:00Z'));
  assert.equal(atSix[0], "DRY RUN backup: databases storytree_storytree, storytree-trunks, storytree-lag, storytree-quality; local socket /var/run/postgresql:5432; bucket gs://<the Mint service account's project>-library-backups.");
  assert.equal(atMidnight[0], "DRY RUN backup: databases storytree_storytree, storytree-activity, storytree-trunks, storytree-lag, storytree-quality; local socket /var/run/postgresql:5432; bucket gs://<the Mint service account's project>-library-backups.");
});

test('1.1 · a backup is refused when a restore loses copied rows, adds tables, or omits tables', () => {
  const source = { 'public.record': '17', 'public.record_event': '43' };
  assert.doesNotThrow(() => checkedCounts(source, { ...source }));
  for (const restored of [{ ...source, 'public.record': '16' }, { ...source, extra: '0' }, { 'public.record': '17' }]) {
    assert.throws(() => checkedCounts(source, restored), /row counts/);
  }
});

test('1.9 · only the storytree_storytree dump excludes public.embedding rows', () => {
  const server = { host: '/var/run/postgresql', port: 5432, user: 'operator' };
  const excluded = '--exclude-table-data=public.embedding';
  const library = dumpCommand(server, 'storytree_storytree', 'snap', 'storytree_library', '/d/storytree_storytree.dump');
  assert.equal(library.args.filter(arg => arg === excluded).length, 1);
  for (const database of ['storytree-activity', 'storytree-trunks', 'storytree-lag', 'storytree-quality']) {
    assert.ok(!dumpCommand(server, database, 'snap', 'storytree_library', `/d/${database}.dump`).args.includes(excluded), database);
  }
});

test('1.9 · restore row counts ignore public.embedding on either side and still reject copied-row differences', () => {
  const copied = { 'public.record': '17' };
  assert.doesNotThrow(() => checkedCounts({ ...copied, 'public.embedding': '120' }, copied));
  assert.doesNotThrow(() => checkedCounts(copied, { ...copied, 'public.embedding': '0' }));
  assert.throws(() => checkedCounts({ ...copied, 'public.embedding': '120' }, { 'public.record': '16', 'public.embedding': '120' }), /row counts/);
});

test('1.9 · row counts omit public.embedding without querying it and still count other tables', async () => {
  const queries = [];
  const client = {
    query: async sql => {
      queries.push(sql);
      if (sql.includes('FROM pg_tables')) return { rows: [{ schemaname: 'public', tablename: 'record' }, { schemaname: 'public', tablename: 'embedding' }] };
      return { rows: [{ n: sql.includes('FROM "public"."record"') ? '17' : '120' }] };
    },
  };
  assert.deepEqual(await host.operator.counts(client), { 'public.record': '17' });
  assert.ok(!queries.some(sql => sql.includes('FROM "public"."embedding"')));
});

test('1.1 · a restore accepts only a complete manifest with safe dump names and hashes', () => {
  const databases = ['storytree_storytree', 'storytree-activity', 'storytree-trunks'];
  const good = { format: 1, databases: databases.map(name => ({ name, file: `${name}.dump`, sha256: 'a'.repeat(64), bytes: 123, rows: { 'public.record': '1' } })) };
  assert.doesNotThrow(() => checkedManifest(good));
  const core = ['storytree_storytree', 'storytree-trunks', 'storytree-lag', 'storytree-quality'];
  const current = { ...good, databases: core.map(name => ({ ...good.databases[0], name, file: `${name}.dump` })) };
  assert.doesNotThrow(() => checkedManifest(current));
  for (const name of core) {
    assert.throws(() => checkedManifest({ ...current, databases: current.databases.filter(d => d.name !== name) }), /manifest/);
  }
  const lag = { ...good.databases[0], name: 'storytree-lag', file: 'storytree-lag.dump' };
  assert.doesNotThrow(() => checkedManifest({ ...good, databases: [...good.databases, lag] }));
  assert.throws(() => checkedManifest({ ...good, databases: [...good.databases.slice(1), lag] }), /manifest/);
  const quality = { ...good.databases[0], name: 'storytree-quality', file: 'storytree-quality.dump' };
  assert.doesNotThrow(() => checkedManifest({ ...good, databases: [...good.databases, lag, quality] }));
  assert.throws(() => checkedManifest({ ...good, databases: [...good.databases, quality] }), /manifest/);
  assert.throws(() => checkedManifest({ ...good, databases: good.databases.slice(1) }), /manifest/);
  assert.throws(() => checkedManifest({ ...good, databases: [...good.databases, { ...good.databases[0], name: 'storytree', file: 'storytree.dump' }] }), /manifest/);
  assert.throws(() => checkedManifest({ ...good, databases: good.databases.map(d => ({ ...d, file: '../outside.dump' })) }), /manifest/);
  assert.throws(() => checkedManifest({ ...good, databases: good.databases.map(d => ({ ...d, sha256: 'wrong' })) }), /manifest/);
});

test('1.2 · a restore runs PostgreSQL 16 pg_restore as storytree_library over 127.0.0.1, never as the superuser', () => {
  const server = restorer('secret');
  assert.deepEqual({ host: server.host, port: server.port, user: server.user }, { host: '127.0.0.1', port: 5432, user: 'storytree_library' });
  const { command, args, env } = restoreCommand(server, 'st_verify_1', '/backups/x/storytree-lag.dump');
  assert.equal(command, '/usr/lib/postgresql/16/bin/pg_restore');
  assert.equal(env.PGHOST, '127.0.0.1');
  assert.equal(env.PGUSER, 'storytree_library');
  assert.equal(env.PGPASSWORD, 'secret');
  assert.ok(!args.some(arg => arg.includes('secret')), 'the password is never on the command line');
});

test('1.2 · a backup dumps with PostgreSQL 16 pg_dump by its absolute path', () => {
  const { command } = dumpCommand({ host: '/var/run/postgresql', port: 5432, user: 'operator' }, 'storytree-lag', 'snap', 'storytree_library', '/d/storytree-lag.dump');
  assert.equal(command, '/usr/lib/postgresql/16/bin/pg_dump');
});

test('1.2 · a backup acts as the owner unless it connected as a superuser, and is refused when it may not act as the owner', () => {
  assert.equal(dumpRole('storytree_storytree', { name: 'storytree_library', may: true, superuser: true }), undefined);
  assert.equal(dumpRole('storytree_storytree', { name: 'storytree_library', may: false, superuser: true }), undefined, 'a superuser needs no owner rights');
  assert.equal(dumpRole('storytree_storytree', { name: 'storytree_library', may: true, superuser: false }), 'storytree_library');
  assert.throws(() => dumpRole('storytree_storytree', { name: 'storytree_library', may: false, superuser: false }), /Cannot act as storytree_library/);
  const server = { host: '/var/run/postgresql', port: 5432, user: 'operator' };
  assert.ok(dumpCommand(server, 'storytree-lag', 'snap', 'storytree_library', '/d/x.dump').args.includes('--role=storytree_library'));
  assert.ok(!dumpCommand(server, 'storytree-lag', 'snap', undefined, '/d/x.dump').args.some(arg => arg.startsWith('--role')));
});

test('1.3 · a backup\'s cloud project is read from the Mint service account\'s own credentials, and other credentials or a malformed project are refused', () => {
  const adc = { type: 'service_account', project_id: 'example-project', client_email: 'storytree-mint@example-project.iam.gserviceaccount.com' };
  assert.equal(mintProject(adc), 'example-project');
  for (const other of [{ ...adc, type: 'authorized_user' }, { ...adc, client_email: 'someone@example-project.iam.gserviceaccount.com' },
    { ...adc, project_id: 'other-project' }, { ...adc, project_id: undefined },
    { ...adc, project_id: 'Example_Project', client_email: 'storytree-mint@Example_Project.iam.gserviceaccount.com' }]) {
    assert.throws(() => mintProject(other), /not the expected Mint service account/);
  }
});

test('1.1 · a restore refuses a backup the off-box check never verified, one stamped in the future, or one whose objects were not made when its name says', () => {
  const prefix = 'gs://example-project-library-backups/backups/20261023T180036163Z-9995f059';
  const hash = 'b'.repeat(64);
  const objects = [
    { name: 'backups/20261023T180036163Z-9995f059/storytree-lag.dump', creation_time: '2026-10-23T18:04:07+0000' },
    { name: 'backups/20261023T180036163Z-9995f059/manifest.json', creation_time: '2026-10-23T18:08:11+0000' },
  ];
  const good = { prefix, manifestHash: hash, verified: `# verified off the box\n${hash} ${prefix} 2026-10-23\n`, objects, now: new Date('2026-10-24T00:00:00Z') };
  assert.doesNotThrow(() => checkedPrefix(good));
  assert.throws(() => checkedPrefix({ ...good, verified: `${'c'.repeat(64)}\n` }), /not verified/);
  assert.throws(() => checkedPrefix({ ...good, verified: `# ${hash}\n` }), /not verified/);
  assert.throws(() => checkedPrefix({ ...good, now: new Date('2026-10-23T17:00:00Z') }), /future/);
  assert.throws(() => checkedPrefix({ ...good, objects: [...objects, { name: 'backups/20261023T180036163Z-9995f059/x', creation_time: '2026-10-24T02:00:00+0000' }] }), /creation/);
  assert.throws(() => checkedPrefix({ ...good, objects: [...objects, { name: 'backups/20261023T180036163Z-9995f059/x', creation_time: '2026-10-23T17:59:00+0000' }] }), /creation/);
  assert.throws(() => checkedPrefix({ ...good, objects: [] }), /creation/);
  assert.throws(() => checkedPrefix({ ...good, prefix: 'gs://example-project-library-backups/backups/latest' }), /timestamp/);
});

test('1.1 · restore-backup accepts exactly frequent, weekly and monthly bucket prefixes and rejects paths outside them', () => {
  assert.equal(typeof host.checkedRestorePrefix, 'function', 'checkedRestorePrefix is exported for the restore-backup prefix guard');
  const id = '20261023T180036163Z-9995f059';
  for (const folder of [id, `weekly/${id}`, `monthly/${id}`]) {
    const prefix = `gs://example-project-library-backups/backups/${folder}`;
    assert.equal(host.checkedRestorePrefix(prefix, 'example-project'), prefix);
  }
  for (const prefix of [
    'gs://example-project-library-backups/backups/yearly/' + id,
    'gs://example-project-library-backups/backups/weekly/monthly/' + id,
    `gs://example-project-library-backups/backups/weekly/${id}/manifest.json`,
    `gs://example-project-library-backups/backups/weekly/../${id}`,
    `gs://other-project-library-backups/backups/weekly/${id}`,
    `gs://example-project-library-backups/archive/${id}`,
  ]) assert.throws(() => host.checkedRestorePrefix(prefix, 'example-project'), /Give one backup prefix/, prefix);
});

test('1.1 · download drives a monthly restore prefix through storage and refuses an outside prefix before any storage call', async (t) => {
  assert.equal(typeof host.download, 'function', 'download is exported with injectable operations for the restore workflow');
  const id = '20261101T000000000Z-deadbeef';
  const prefix = `gs://example-project-library-backups/backups/monthly/${id}`;
  const root = await mkdtemp(path.join(tmpdir(), 'library-host-download-workflow-'));
  t.after(() => removeTemp(root));
  const logs = path.join(root, 'logs');
  await mkdir(logs);
  const bodies = new Map(TEST_CORE.map(name => [`${name}.dump`, `${name} downloaded\n`]));
  const databases = TEST_CORE.map(name => {
    const file = `${name}.dump`;
    const body = bodies.get(file);
    return { name, file, sha256: testSha(body), bytes: Buffer.byteLength(body), rows: { 'public.record': '1' } };
  });
  const manifestText = JSON.stringify({ format: 1, databases }, null, 2);
  const manifestHash = testSha(manifestText);
  const verifiedFile = path.join(root, 'verified.txt');
  await writeFile(verifiedFile, `${manifestHash} monthly/${id} 2026-11-02T00:00:00.000Z\n`);
  const objects = [...databases.map(entry => entry.file), 'manifest.json'].map(file => ({
    name: `backups/monthly/${id}/${file}`,
    creation_time: '2026-11-01T00:01:00.000Z',
  }));
  const calls = [];
  const storage = async args => {
    calls.push([...args]);
    if (args[0] === 'objects') return JSON.stringify(objects);
    assert.equal(args[0], 'cp');
    const file = args[1].split('/').at(-1);
    if (file === 'manifest.json') await writeFile(args[2], manifestText);
    else {
      assert.ok(bodies.has(file), args[1]);
      await writeFile(args[2], bodies.get(file));
    }
    return '';
  };
  const operations = { project: async () => 'example-project', storage, logs };
  const result = await host.download(prefix, verifiedFile, operations);

  assert.deepEqual(result.manifest, JSON.parse(manifestText));
  assert.deepEqual(calls, [
    ['objects', 'list', `${prefix}/*`, '--format=json(name,creation_time)'],
    ['cp', `${prefix}/manifest.json`, path.join(result.directory, 'manifest.json')],
    ...TEST_CORE.map(name => ['cp', `${prefix}/${name}.dump`, path.join(result.directory, `${name}.dump`)]),
  ]);
  for (const [file, body] of bodies) assert.equal(await readFile(path.join(result.directory, file), 'utf8'), body);

  calls.length = 0;
  const outside = `gs://example-project-library-backups/backups/yearly/${id}`;
  await assert.rejects(host.download(outside, verifiedFile, operations), /Give one backup prefix/);
  assert.deepEqual(calls, []);
});

test('1.4 · the backup timer runs on a PATH of /usr/bin and /bin alone, from a runtime that needs no node_modules', async () => {
  const { service } = timerUnits('/home/u/.storytree/library-host/runtime-x', '/home/u/code/storytree03', '/opt/node/bin/node');
  assert.match(service, /^Environment=PATH=\/usr\/bin:\/bin$/m);
  assert.match(service, /^ExecStart=\/opt\/node\/bin\/node \/home\/u\/\.storytree\/library-host\/runtime-x\/host\.mjs backup$/m);
  const runtime = await mkdtemp(path.join(tmpdir(), 'library-host-runtime-'));
  try {
    await bundleRuntime(runtime);
    assert.deepEqual(await readdir(runtime), ['host.mjs']);
    const env = { PATH: '/usr/bin:/bin', HOME: runtime };
    const link = `${runtime}-link`;
    await symlink(runtime, link, 'junction');
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(link, 'host.mjs'), 'backup', '--dry-run'], { cwd: runtime, env });
    assert.match(stdout, /DRY RUN backup/);
  } finally { await rm(runtime, { recursive: true, force: true }); await rm(`${runtime}-link`, { force: true }); }
});

test('1.5 · each backup\'s digest carries the next sequence number and a SHA-256 chained from the one before', () => {
  const first = nextDigest(undefined, '20261023T180036163Z-9995f059', 'a'.repeat(64));
  assert.equal(first.seq, 1);
  assert.equal(first.previous, '0'.repeat(64));
  assert.match(first.chain, /^[a-f0-9]{64}$/);
  const second = nextDigest(first, '20261024T000041000Z-0123abcd', 'b'.repeat(64));
  assert.equal(second.seq, 2);
  assert.equal(second.previous, first.chain);
  assert.notEqual(second.chain, first.chain);
  assert.notEqual(nextDigest(first, '20261024T000041000Z-0123abcd', 'c'.repeat(64)).chain, second.chain);
  assert.notEqual(nextDigest(first, '20261024T000041000Z-ffffffff', 'b'.repeat(64)).chain, second.chain);
});

test('1.5 · the digests folder is create-only: the last digest is the highest sequence, and a sequence is never written twice', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'library-host-digests-'));
  const folder = path.join(root, 'digests');
  try {
    assert.equal(await lastDigest(folder), undefined);
    const first = nextDigest(await lastDigest(folder), 'p1', 'a'.repeat(64));
    await saveDigest(folder, first);
    const second = nextDigest(await lastDigest(folder), 'p2', 'b'.repeat(64));
    await saveDigest(folder, second);
    assert.deepEqual(await lastDigest(folder), second);
    await assert.rejects(saveDigest(folder, second), /EEXIST/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('1.6 · a failed upload\'s cause is one fixed class read from gcloud\'s stderr, and unrecognised when no class matches', () => {
  const cases = [
    ['ERROR: (gcloud.storage.cp) HTTPError 401: Request had invalid authentication credentials.', 'credentials refused'],
    ['google.auth.exceptions.RefreshError: (\'invalid_grant: Invalid JWT Signature.\', {\'error\': \'invalid_grant\'})', 'credentials refused'],
    ['ERROR: (gcloud.storage.cp) HTTPError 403: storytree-mint@example-project.iam.gserviceaccount.com does not have storage.objects.create access to the Google Cloud Storage object.', 'permission denied'],
    ['ERROR: (gcloud.storage.cp) HTTPError 404: The specified bucket does not exist.', 'not found'],
    ['ERROR: (gcloud.storage.cp) HTTPError 412: At least one of the pre-conditions you specified did not hold.', 'object already exists'],
    ['ERROR: (gcloud.storage.cp) HTTPError 429: The rate of change requests to the object exceeds the rate limit.', 'rate limited'],
    ['ERROR: (gcloud.storage.cp) HTTPError 503: Service Unavailable', 'server error'],
    ['ERROR: (gcloud.storage.cp) HTTPError 502: Bad Gateway', 'server error'],
    ['ConnectionError: (\'Connection aborted.\', ConnectionResetError(104, \'Connection reset by peer\'))', 'network'],
    ['socket.gaierror: [Errno -3] Temporary failure in name resolution', 'network'],
    ['OSError: [Errno 28] No space left on device', 'disk full'],
    ['', 'unrecognised'],
    ['Segmentation fault (core dumped) ya29.a0SECRETTOKEN', 'unrecognised'],
  ];
  assert.deepEqual(cases.map(([stderr]) => [stderr, host.failureCause(stderr)]), cases);
});

test('1.6 · a quiet command that fails rejects with its exit code and cause class, and nothing of its stderr', async () => {
  const forbidden = host.operator.run('sh', ['-c', 'echo "ya29.a0SECRETTOKEN HTTPError 403 Forbidden" >&2; exit 1'], { quiet: true });
  const refused = await forbidden.then(() => assert.fail('the command succeeded'), error => error);
  assert.equal(refused.message, 'sh failed (1); cause: permission denied; details suppressed');
  assert.ok(!refused.message.includes('SECRETTOKEN'));
  await assert.rejects(host.operator.run('sh', ['-c', 'echo "ya29.a0OTHERTOKEN" >&2; exit 3'], { quiet: true }),
    { message: 'sh failed (3); cause: unrecognised; details suppressed' });
  await assert.rejects(host.operator.run('sh', ['-c', 'echo "HTTPError 403 boom" >&2; exit 2']),
    { message: 'sh failed (2): HTTPError 403 boom\n' });
});

test('1.6 · stranded backups are the stamped folders with no upload record that hold a dump, sorted by name with the total size of their files', async () => {
  const logs = await mkdtemp(path.join(tmpdir(), 'library-host-logs-'));
  const folder = async (name, files) => {
    await mkdir(path.join(logs, name));
    for (const [file, bytes] of Object.entries(files)) await writeFile(path.join(logs, name, file), Buffer.alloc(bytes));
  };
  try {
    await folder('20261120T180051436Z-99999999', { 'storytree-lag.dump': 1000 });
    await folder('20261114T120004902Z-1a2b3c4d', { 'storytree_storytree.dump': 100, 'manifest.json': 23 });
    await folder('20261120T120102916Z-0f0f0f0f', { 'storytree-activity.dump': 7 });
    await folder('20261121T000031433Z-aaaabbbb', { 'storytree-lag.dump': 500, 'uploaded.json': 2 });
    await folder('20261122T000031433Z-ccccdddd', {});
    await folder('20261123T000031433Z-eeeeffff', { 'manifest.json': 0 });
    await folder('20261125T000031433Z-12121212', { 'manifest.json': 2048 });
    await folder('20261126T000031433Z-34343434', { 'manifest.json': 2048, 'restore.log': 300 });
    await folder('20261115T120004902Z-ABCDEF12', { 'storytree-lag.dump': 40 });
    await folder('digests', { '000001.json': 50 });
    await folder('download-20261114T120004902Z-1a2b3c4d', { 'storytree-lag.dump': 60 });
    await writeFile(path.join(logs, '20261124T000000000Z-12345678'), Buffer.alloc(80));
    await writeFile(path.join(logs, 'timer.log'), 'gcloud failed (1); details suppressed\n');
    assert.deepEqual(await host.strandedBackups(logs), [
      { name: '20261114T120004902Z-1a2b3c4d', bytes: 123 },
      { name: '20261120T120102916Z-0f0f0f0f', bytes: 7 },
      { name: '20261120T180051436Z-99999999', bytes: 1000 },
    ]);
  } finally { await rm(logs, { recursive: true, force: true }); }
});

test('1.6 · the stranded line is empty when nothing is stranded, and otherwise counts the backups, totals their gigabytes to one decimal and names them', () => {
  assert.equal(host.strandedLine([]), '');
  const stranded = [
    { name: '20261114T120004902Z-1a2b3c4d', bytes: 3_200_000_000 },
    { name: '20261120T120102916Z-0f0f0f0f', bytes: 3_420_000_000 },
    { name: '20261120T180051436Z-99999999', bytes: 3_390_000_000 },
    { name: '20261121T000031433Z-aaaabbbb', bytes: 3_450_000_000 },
  ];
  assert.equal(host.strandedLine(stranded),
    'Not uploaded, still on the box: 4 backup(s), 13.5 GB (20261114T120004902Z-1a2b3c4d, 20261120T120102916Z-0f0f0f0f, 20261120T180051436Z-99999999, 20261121T000031433Z-aaaabbbb)');
  assert.equal(host.strandedLine([{ name: '20261114T120004902Z-1a2b3c4d', bytes: 960_000_000 }]),
    'Not uploaded, still on the box: 1 backup(s), 1.0 GB (20261114T120004902Z-1a2b3c4d)');
});

test('1.6 · a failed upload rejects with its own message followed by the stranded line, and a successful upload resolves with its value and writes nothing', async () => {
  const logs = await mkdtemp(path.join(tmpdir(), 'library-host-upload-'));
  try {
    const stamped = path.join(logs, '20261130T020004902Z-5e6f7a8b');
    await mkdir(stamped);
    await writeFile(path.join(stamped, 'storytree_storytree.dump'), '');
    await truncate(path.join(stamped, 'storytree_storytree.dump'), 260_000_000);
    await writeFile(path.join(stamped, 'manifest.json'), '{}');
    let calls = 0;
    const failed = await host.uploadOrStrand(async () => { calls += 1; throw new Error('gcloud failed (1); cause: permission denied; details suppressed'); }, logs)
      .then(() => assert.fail('the upload succeeded'), error => error);
    assert.equal(calls, 1);
    assert.ok(failed instanceof Error);
    assert.equal(failed.message,
      'gcloud failed (1); cause: permission denied; details suppressed; Not uploaded, still on the box: 1 backup(s), 0.3 GB (20261130T020004902Z-5e6f7a8b)');
    const before = (await readdir(logs, { recursive: true })).sort();
    const value = { prefix: 'gs://bucket/backups/20261130T020004902Z-5e6f7a8b' };
    assert.equal(await host.uploadOrStrand(async () => value, logs), value);
    assert.deepEqual((await readdir(logs, { recursive: true })).sort(), before);
  } finally { await rm(logs, { recursive: true, force: true }); }
});
