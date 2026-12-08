import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { removeTemp } from '@storytree/test-waits';
import { gcloudBucket, gpgEncrypt, pullOffline } from './pull-offline.mjs';

const DBS = ['storytree_storytree', 'storytree-activity', 'storytree-trunks', 'storytree-lag', 'storytree-quality'];
const tools = ['gpg', 'tar'].every(tool => spawnSync(tool, ['--version']).status === 0);
const roundTripSkip = process.platform === 'win32' ? 'platform:linux: Windows CI\'s MSYS gpg cannot make a throwaway key'
  : !tools && 'other: no gpg or tar on this machine';
const sha = text => createHash('sha256').update(text).digest('hex');

function fakeBucket(objects) {
  const downloads = [];
  return {
    downloads,
    async list(pattern) {
      const folder = pattern.split('/').at(-2);
      return Object.entries(objects).filter(([name]) => name.startsWith(folder + '/'))
        .map(([name, o]) => ({ name, bytes: Buffer.byteLength(o.body), created: o.created }));
    },
    async download(name, file) { downloads.push(name); await writeFile(file, objects[name].body); },
  };
}
function backup(objects, prefix, created, { manifest, dump = name => `${prefix} ${name}`, dbs = DBS } = {}) {
  const databases = dbs.map(name => ({ name, file: `${name}.dump`, sha256: sha(`${prefix} ${name}`), bytes: Buffer.byteLength(`${prefix} ${name}`), rows: { 'public.record': '1' } }));
  for (const d of databases) objects[`backups/${prefix}/${d.file}`] = { body: dump(d.name), created };
  objects[`backups/${prefix}/manifest.json`] = { body: manifest ?? JSON.stringify({ format: 1, databases }), created: created + 1 };
}
function fakeEncrypt(seen) {
  return async (folder, file, recipient) => {
    seen.files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(e => e.isFile())
      .map(e => path.relative(folder, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
    seen.dump = await readFile(path.join(folder, 'backups/b-older-name/storytree-lag.dump'), 'utf8').catch(() => null);
    seen.folder = folder;
    seen.recipient = recipient;
    await writeFile(file, 'ciphertext');
  };
}

test('2.4 · pull-offline encrypts the newest backup by creation time whose manifest checks out, with the archive', async () => {
  const objects = { 'archive/storytree-pg-0.2.sql.gz': { body: 'frozen 0.2', created: 1 } };
  backup(objects, 'z-oldest-name', 100);
  backup(objects, 'b-older-name', 300);
  backup(objects, 'a-newest', 500, { manifest: '{"format":1,"databases":[]}' });
  backup(objects, 'c-half-uploaded', 400, { dump: () => 'short' });
  const bucket = fakeBucket(objects);
  const out = await mkdtemp(path.join(tmpdir(), 'offline-disk-'));
  const seen = {};
  const lines = [];
  const { target } = await pullOffline({ out, bucket, encrypt: fakeEncrypt(seen), log: line => lines.push(line), recipient: 'owner@example.com' });

  assert.deepEqual(seen.files, ['archive/storytree-pg-0.2.sql.gz', 'backups/b-older-name/manifest.json', ...DBS.map(d => `backups/b-older-name/${d}.dump`).sort()]);
  assert.equal(seen.dump, 'b-older-name storytree-lag');
  assert.equal(seen.recipient, 'owner@example.com');
  assert.equal(target, path.join(out, 'storytree-library-b-older-name.tar.gpg'));
  assert.deepEqual(await readdir(out), ['storytree-library-b-older-name.tar.gpg']);
  assert.match(lines.join('\n'), new RegExp(`Wrote ${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(10 bytes, sha256 ${sha('ciphertext')}\\)`));
  assert.ok(!bucket.downloads.some(name => name.startsWith('backups/z-oldest-name/')), 'an older backup is never fetched');
  await assert.rejects(readdir(seen.folder), /ENOENT/, 'the unencrypted staging folder is removed');

  await assert.rejects(pullOffline({ out, bucket, encrypt: fakeEncrypt({}), log: () => {} }), /already exists/);
});

test('2.4 · pull-offline accepts the newest valid four-core manifest and encrypts exactly its files without storytree-activity', async () => {
  const core = DBS.filter(name => name !== 'storytree-activity');
  const objects = { 'archive/storytree-pg-0.2.sql.gz': { body: 'frozen 0.2', created: 1 } };
  backup(objects, 'full-older', 100);
  backup(objects, 'core-newest', 200, { dbs: core });
  const bucket = fakeBucket(objects);
  const out = await mkdtemp(path.join(tmpdir(), 'offline-disk-'));
  const seen = {};
  const { prefix, target } = await pullOffline({ out, bucket, encrypt: fakeEncrypt(seen), log: () => {}, recipient: 'owner@example.com' });

  assert.equal(prefix, 'backups/core-newest');
  assert.deepEqual(seen.files, ['archive/storytree-pg-0.2.sql.gz', 'backups/core-newest/manifest.json', ...core.map(d => `backups/core-newest/${d}.dump`).sort()]);
  assert.equal(target, path.join(out, 'storytree-library-core-newest.tar.gpg'));
  assert.deepEqual(await readdir(out), ['storytree-library-core-newest.tar.gpg']);
  assert.ok(!bucket.downloads.some(name => name.startsWith('backups/full-older/')), 'the older complete backup is not fetched');
});

test('2.4 · pull-offline selects the newest monthly manifest across tiers and stages its nested path under a slash-free output name', async (t) => {
  const monthly = 'monthly/20261101T000000000Z-aaaaaaaa';
  const frequent = '20261031T000000000Z-bbbbbbbb';
  const objects = { 'archive/storytree-pg-0.2.sql.gz': { body: 'frozen 0.2', created: 1 } };
  backup(objects, 'weekly/20261025T000000000Z-cccccccc', 300);
  backup(objects, frequent, 400);
  backup(objects, monthly, 500);
  const bucket = fakeBucket(objects);
  const out = await mkdtemp(path.join(tmpdir(), 'offline-disk-'));
  t.after(() => removeTemp(out));
  const seen = {};
  const { prefix, target } = await pullOffline({ out, bucket, encrypt: fakeEncrypt(seen), log: () => {}, recipient: 'owner@example.com' });

  assert.equal(prefix, `backups/${monthly}`);
  assert.deepEqual(seen.files, ['archive/storytree-pg-0.2.sql.gz', `backups/${monthly}/manifest.json`, ...DBS.map(d => `backups/${monthly}/${d}.dump`).sort()]);
  assert.equal(target, path.join(out, 'storytree-library-20261101T000000000Z-aaaaaaaa.tar.gpg'));
  assert.deepEqual(await readdir(out), ['storytree-library-20261101T000000000Z-aaaaaaaa.tar.gpg']);
  assert.ok(!bucket.downloads.some(name => name.startsWith(`backups/${frequent}/`)), 'the older frequent backup is not fetched');
  await assert.rejects(readdir(seen.folder), /ENOENT/, 'the unencrypted staging folder is removed');
});

test('2.4 · pull-offline stops, leaving nothing unencrypted, when a dump does not match its manifest hash', async () => {
  const objects = { 'archive/a.sql.gz': { body: 'frozen', created: 1 } };
  backup(objects, 'only', 100, { dump: name => `ONLY ${name}` });
  const out = await mkdtemp(path.join(tmpdir(), 'offline-disk-'));
  let staged;
  const bucket = fakeBucket(objects);
  const download = bucket.download;
  bucket.download = async (name, file) => { staged ??= path.dirname(file); return download(name, file); };
  await assert.rejects(pullOffline({ out, bucket, encrypt: fakeEncrypt({}), log: () => {} }), /does not match its manifest/);
  assert.deepEqual(await readdir(out), []);
  await assert.rejects(readdir(staged), /ENOENT/);
});

test('2.4 · the encrypted file opens, with the owner\'s key, to exactly the staged files', { skip: roundTripSkip }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'gnupg-'));
  const previous = process.env.GNUPGHOME;
  process.env.GNUPGHOME = home;
  t.after(() => { spawnSync('gpgconf', ['--kill', 'gpg-agent']); if (previous === undefined) delete process.env.GNUPGHOME; else process.env.GNUPGHOME = previous; });
  assert.equal(spawnSync('gpg', ['--batch', '--pinentry-mode', 'loopback', '--passphrase', '', '--quick-gen-key', 'offline-test@example.invalid', 'default', 'default', 'never']).status, 0);
  const folder = await mkdtemp(path.join(tmpdir(), 'staged-'));
  await mkdir(path.join(folder, 'archive'));
  await writeFile(path.join(folder, 'archive/a.sql.gz'), 'frozen');
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'offline-disk-')), 'copy.tar.gpg');
  await gpgEncrypt(folder, file, 'offline-test@example.invalid');
  assert.ok(!(await readFile(file)).includes('frozen'), 'the file is not plaintext');
  const opened = spawnSync('gpg', ['--batch', '--pinentry-mode', 'loopback', '--quiet', '--decrypt', file]);
  assert.equal(opened.status, 0, String(opened.stderr));
  const listed = spawnSync('tar', ['-tf', '-'], { input: opened.stdout, encoding: 'utf8' });
  assert.deepEqual(listed.stdout.split('\n').filter(Boolean).map(n => n.replace(/^\.\//, '')).filter(n => n && n !== '.' && !n.endsWith('/')), ['archive/a.sql.gz']);
});

test('2.5 · the real bucket is the cloud project\'s backups bucket: the project given, else the gcloud login\'s, and none is refused', { skip: process.platform === 'win32' && 'platform:linux: the stand-in gcloud is a shell script' }, async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'pull-offline-gcloud-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const gcloud = path.join(folder, 'gcloud');
  const calls = path.join(folder, 'calls');
  await writeFile(gcloud, `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$*" in *get-value*) echo "$LOGIN_PROJECT" ;; *'objects list'*) echo '[]' ;; esac\n`);
  await chmod(gcloud, 0o755);
  const log = async () => (await readFile(calls, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);

  await gcloudBucket({ project: 'named-project', gcloud }).list('backups/**');
  assert.deepEqual(await log(), ['--quiet storage objects list gs://named-project-library-backups/backups/** --format=json']);

  await rm(calls);
  process.env.LOGIN_PROJECT = 'login-project';
  t.after(() => { delete process.env.LOGIN_PROJECT; });
  const bucket = gcloudBucket({ gcloud });
  await bucket.list('archive/**');
  await bucket.download('archive/a.sql.gz', path.join(folder, 'a'));
  assert.deepEqual(await log(), ['--quiet config get-value project', '--quiet storage objects list gs://login-project-library-backups/archive/** --format=json',
    `--quiet storage cp gs://login-project-library-backups/archive/a.sql.gz ${path.join(folder, 'a')}`], 'the login is asked once');

  process.env.LOGIN_PROJECT = '';
  await assert.rejects(gcloudBucket({ gcloud }).list('backups/**'), /No cloud project/);
});
