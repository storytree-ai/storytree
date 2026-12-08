#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile, stat, unlink } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.LIBRARY_HOST_REPO ?? path.resolve(HERE, '../../..');
const ROOT = path.join(homedir(), '.storytree/library-host');
const LOGS = path.join(homedir(), 'storytree-lanes/library-backups');
const DIGESTS = path.join(LOGS, 'digests');
const ADC = path.join(homedir(), '.config/gcloud/application_default_credentials.json');
const GCLOUD = path.join(homedir(), 'google-cloud-sdk/bin/gcloud');
const bucketOf = project => `gs://${project}-library-backups`;
const ACCOUNT = userInfo().username;
const PG_BIN = '/usr/lib/postgresql/16/bin';
const LOCAL = { host: '/var/run/postgresql', port: 5432, user: ACCOUNT };
const OWNER = 'storytree_library';
const UNIT_PATH = '/usr/bin:/bin';
const UPLOAD_WINDOW_MS = 2 * 60 * 60 * 1000;
const ciRoleOf = project => `storytree-ci-health@${project}.iam`;
const DBS = ['storytree_storytree', 'storytree-activity', 'storytree-trunks'];
const BACKED = [...DBS, 'storytree-lag', 'storytree-quality'];
const CORE = ['storytree_storytree', 'storytree-trunks', 'storytree-lag', 'storytree-quality'];
export const backedDatabases = date => date.getUTCHours() === 0 ? BACKED : CORE;
export function backupFolder(date, idSuffix) {
  const id = `${date.toISOString().replaceAll(/[-:.]/g, '')}-${idSuffix}`;
  if (date.getUTCHours() === 0 && date.getUTCDate() === 1) return `backups/monthly/${id}`;
  if (date.getUTCHours() === 0 && date.getUTCDay() === 0) return `backups/weekly/${id}`;
  return `backups/${id}`;
}
export async function backupSelected(date, dumpOne) {
  const entries = [];
  for (const name of backedDatabases(date)) entries.push(await dumpOne(name));
  return entries;
}
const MARK = 'storytree library-host increment_b3ccd17ff113';
const PASSWORD = path.join(ROOT, 'postgres-password');
const CI_PASSWORD = path.join(ROOT, 'ci-health-password');
const ISOLATED = path.join(ROOT, 'smoke-home');
const q = value => '"' + value.replaceAll('"', '""') + '"';
const lit = value => "'" + value.replaceAll("'", "''") + "'";
const stamp = () => new Date().toISOString().replaceAll(/[-:.]/g, '') + '-' + randomBytes(4).toString('hex');

export function checkedCounts(source, restored) {
  const sorted = rows => JSON.stringify(Object.entries(rows).filter(([name]) => name !== 'public.embedding').sort(([a], [b]) => a.localeCompare(b)));
  if (sorted(source) !== sorted(restored)) throw new Error('Restored row counts differ from the dump snapshot; nothing will be uploaded.');
}

export function checkedManifest(manifest) {
  if (manifest?.format !== 1 || !Array.isArray(manifest.databases) ||
      ![DBS, [...DBS, 'storytree-lag'], BACKED, CORE].some(names => JSON.stringify(manifest.databases.map(d => d.name).sort()) === JSON.stringify([...names].sort())) ||
      manifest.databases.some(d => d.file !== `${d.name}.dump` || !/^[a-f0-9]{64}$/.test(d.sha256) ||
        !Number.isSafeInteger(d.bytes) || d.bytes <= 0 || !d.rows ||
        Object.values(d.rows).some(n => !/^\d+$/.test(n)))) {
    throw new Error('Invalid or incomplete backup manifest');
  }
  return manifest;
}

export function mintProject(adc) {
  const project = adc?.project_id;
  if (adc?.type !== 'service_account' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project ?? '') ||
      adc.client_email !== `storytree-mint@${project}.iam.gserviceaccount.com`) throw new Error('ADC is not the expected Mint service account');
  return project;
}

export function checkedPrefix({ prefix, manifestHash, verified, objects, now = new Date() }) {
  const listed = new Set(verified.split('\n').map(line => line.trim()).filter(line => !line.startsWith('#'))
    .map(line => line.split(/\s+/)[0]).filter(hash => /^[a-f0-9]{64}$/.test(hash)));
  if (!listed.has(manifestHash)) throw new Error('This backup\'s manifest is not verified off the box; refused before any restore');
  checkedCreation({ prefix, objects, now });
}

export function checkedCreation({ prefix, objects, now = new Date() }) {
  const name = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-[a-f0-9]{8}$/.exec(path.basename(prefix ?? ''));
  if (!name) throw new Error('The backup prefix carries no timestamp');
  const [, y, mo, d, h, mi, sec, ms] = name.map(Number);
  const at = Date.UTC(y, mo - 1, d, h, mi, sec, ms);
  if (at > now.getTime()) throw new Error('The backup prefix is stamped in the future');
  const created = objects.map(object => Date.parse(object.creation_time));
  if (!created.length || created.some(t => !(t >= Math.floor(at / 1000) * 1000 && t <= at + UPLOAD_WINDOW_MS))) {
    throw new Error('The backup\'s object creation times do not match its prefix\'s timestamp');
  }
}

export function checkedRestorePrefix(prefix, project) {
  const base = `${bucketOf(project)}/backups/`;
  const folder = typeof prefix === 'string' && prefix.startsWith(base) ? prefix.slice(base.length) : '';
  if (!/^(?:(?:weekly|monthly)\/)?\d{8}T\d{9}Z-[a-f0-9]{8}$/.test(folder)) {
    throw new Error('Give one backup prefix from this bucket');
  }
  return prefix;
}

const GENESIS = '0'.repeat(64);
export function chainOf(previous, seq, prefix, manifest) {
  return createHash('sha256').update(`${previous}\n${seq}\n${prefix}\n${manifest}`).digest('hex');
}
export function nextDigest(last, prefix, manifest) {
  const seq = (last?.seq ?? 0) + 1;
  const previous = last?.chain ?? GENESIS;
  return { format: 1, seq, prefix, manifest, previous, chain: chainOf(previous, seq, prefix, manifest) };
}
const digestFile = seq => `${String(seq).padStart(8, '0')}.json`;
export async function lastDigest(folder) {
  const files = (await readdir(folder).catch(error => { if (error.code === 'ENOENT') return []; throw error; }))
    .filter(name => /^\d{8}\.json$/.test(name)).sort();
  return files.length ? json(path.join(folder, files.at(-1))) : undefined;
}
export async function saveDigest(folder, digest) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await exclusive(path.join(folder, digestFile(digest.seq)), JSON.stringify(digest));
}

export function restorer(password) {
  return { host: '127.0.0.1', port: 5432, user: OWNER, password };
}
export function restoreCommand(server, name, file) {
  return { command: path.posix.join(PG_BIN, 'pg_restore'),
    args: ['--no-password', '--exit-on-error', '--single-transaction', '--no-owner', '--no-acl', '-d', name, file],
    env: pgEnv(server, name) };
}
export function dumpRole(database, { name, may, superuser }) {
  if (superuser) return undefined;
  if (!may) throw new Error(`Cannot act as ${name}, the owner of ${database}; refused before dumping`);
  return name;
}
export function dumpCommand(server, database, snapshot, role, file) {
  return { command: path.posix.join(PG_BIN, 'pg_dump'),
    args: ['-Fc', '--no-password', `--snapshot=${snapshot}`, ...(role ? [`--role=${role}`] : []),
      ...(database === 'storytree_storytree' ? ['--exclude-table-data=public.embedding'] : []), '-f', file], env: pgEnv(server, database) };
}

async function exclusive(file, content) {
  await writeFile(file, content, { flag: 'wx', mode: 0o600 });
}
async function json(file) { return JSON.parse(await readFile(file, 'utf8')); }
async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function environment(extra = {}) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('PG') || name.startsWith('CLOUDSDK_') || name === 'GOOGLE_APPLICATION_CREDENTIALS') delete env[name];
  return { ...env, ...extra };
}
async function run(command, args, { env = {}, input, quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: REPO, env: environment(env), stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { errors += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(output.trim()) : reject(new Error(
      `${path.basename(command)} failed (${code})${quiet ? `; cause: ${failureCause(errors)}; details suppressed` : ': ' + errors.slice(-3000)}`)));
    child.stdin.end(input);
  });
}
const CAUSES = [
  [/HTTPError 401\b|invalid authentication|RefreshError|invalid_grant/, 'credentials refused'],
  [/HTTPError 403\b/, 'permission denied'],
  [/HTTPError 404\b/, 'not found'],
  [/HTTPError 412\b/, 'object already exists'],
  [/HTTPError 429\b/, 'rate limited'],
  [/HTTPError 5\d\d\b/, 'server error'],
  [/ConnectionError|Connection reset|name resolution/, 'network'],
  [/No space left on device/, 'disk full'],
];
export function failureCause(stderr) {
  return CAUSES.find(([pattern]) => pattern.test(stderr ?? ''))?.[1] ?? 'unrecognised';
}
export async function strandedBackups(logs) {
  const stranded = [];
  for (const entry of (await readdir(logs, { withFileTypes: true })).filter(e => e.isDirectory() && /^\d{8}T\d{9}Z-[a-f0-9]{8}$/.test(e.name))) {
    const files = await readdir(path.join(logs, entry.name));
    if (files.includes('uploaded.json') || !files.some(file => file.endsWith('.dump'))) continue;
    let bytes = 0;
    for (const file of files) bytes += (await stat(path.join(logs, entry.name, file))).size;
    if (bytes > 0) stranded.push({ name: entry.name, bytes });
  }
  return stranded.sort((a, b) => a.name.localeCompare(b.name));
}
export function strandedLine(stranded) {
  if (!stranded.length) return '';
  const total = stranded.reduce((sum, { bytes }) => sum + bytes, 0);
  return `Not uploaded, still on the box: ${stranded.length} backup(s), ${(total / 1e9).toFixed(1)} GB (${stranded.map(({ name }) => name).join(', ')})`;
}
export async function uploadOrStrand(upload, logs) {
  try { return await upload(); }
  catch (error) { throw new Error(`${error.message}; ${strandedLine(await strandedBackups(logs))}`); }
}
function pgEnv(server, database, role) {
  return { PGHOST: server.host, PGPORT: String(server.port), PGUSER: server.user, PGDATABASE: database,
    PGCONNECT_TIMEOUT: '15', ...(server.password ? { PGPASSWORD: server.password } : {}),
    ...(role ? { PGOPTIONS: `-c role=${role}` } : {}) };
}
async function connect(server, database = 'postgres', role) {
  for (const name of Object.keys(process.env)) if (name.startsWith('PG')) delete process.env[name];
  const client = new pg.Client({ ...server, database, password: server.password ?? '', connectionTimeoutMillis: 15000,
    ...(role ? { options: `-c role=${role}` } : {}) });
  client.on('error', () => {});
  await client.connect();
  return client;
}
async function query(server, database, sql, params = []) {
  const client = await connect(server, database);
  try { return (await client.query(sql, params)).rows; } finally { await client.end(); }
}
async function cloudProject() { return mintProject(await json(ADC)); }
async function storage(args) {
  await cloudProject();
  return run(GCLOUD, [`--credential-file-override=${ADC}`, '--quiet', 'storage', ...args], {
    env: { CLOUDSDK_CONFIG: path.join(ROOT, 'gcloud'), CLOUDSDK_CORE_DISABLE_PROMPTS: '1' }, quiet: true,
  });
}
async function counts(client) {
  const tables = (await client.query(`SELECT schemaname, tablename FROM pg_tables
    WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY schemaname, tablename`)).rows;
  const result = {};
  for (const { schemaname, tablename } of tables) {
    if (schemaname === 'public' && tablename === 'embedding') continue;
    result[`${schemaname}.${tablename}`] = (await client.query(`SELECT count(*)::text AS n FROM ${q(schemaname)}.${q(tablename)}`)).rows[0].n;
  }
  return result;
}
async function dump(server, database, directory) {
  const client = await connect(server, database);
  const file = `${database}.dump`;
  try {
    const ownership = (await client.query(`SELECT pg_get_userbyid(datdba) AS name,
      pg_has_role(session_user, datdba, 'SET') AS may,
      (SELECT rolsuper FROM pg_roles WHERE rolname = session_user) AS superuser
      FROM pg_database WHERE datname=current_database()`)).rows[0];
    const owner = ownership.name;
    const role = dumpRole(database, ownership);
    if (role) await client.query(`SET ROLE ${q(role)}`);
    await client.query('SET row_security = off');
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const version = (await client.query('SHOW server_version')).rows[0].server_version;
    const snapshot = (await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
    const { command, args, env } = dumpCommand(server, database, snapshot, role, path.join(directory, file));
    await run(command, args, { env });
    const rows = await counts(client);
    await client.query('COMMIT');
    return { name: database, file, owner, version, snapshot, rows, bytes: (await stat(path.join(directory, file))).size, sha256: await sha256(path.join(directory, file)) };
  } finally { await client.end(); }
}
async function newDatabase(server, name, owner) {
  await query(server, 'postgres', `CREATE DATABASE ${q(name)} OWNER ${q(owner)} TEMPLATE template0`);
  await query(server, 'postgres', `COMMENT ON DATABASE ${q(name)} IS ${lit(MARK)}`);
}
async function ownedDatabase(server, name) {
  const rows = await query(server, 'postgres', `SELECT shobj_description(oid, 'pg_database') AS mark FROM pg_database WHERE datname=$1`, [name]);
  if (rows[0]?.mark !== MARK) throw new Error(`Refusing to alter unowned database ${name}`);
}
async function dropCreated(server, name) {
  await ownedDatabase(server, name);
  await query(server, 'postgres', `DROP DATABASE ${q(name)}`);
}
async function restore(name, directory, entry) {
  if (await sha256(path.join(directory, entry.file)) !== entry.sha256) throw new Error('Dump checksum mismatch');
  const server = restorer((await readFile(PASSWORD, 'utf8')).trim());
  const { command, args, env } = restoreCommand(server, name, path.join(directory, entry.file));
  await run(command, args, { env });
  const client = await connect(server, name);
  try { checkedCounts(entry.rows, await counts(client)); } finally { await client.end(); }
}
async function scratchRestore(directory, entry, name = `st_verify_${randomBytes(8).toString('hex')}`) {
  await newDatabase(LOCAL, name, OWNER);
  try { await restore(name, directory, entry); }
  finally { await dropCreated(LOCAL, name); }
}

async function provision() {
  const ci = ciRoleOf(await cloudProject());
  for (const [role, file, createdb] of [[OWNER, PASSWORD, true], [ci, CI_PASSWORD, false]]) {
    const exists = await query(LOCAL, 'postgres', 'SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
    if (exists.length) throw new Error(`Role ${role} already exists; provision never alters an existing role`);
    const password = randomBytes(32).toString('hex');
    await exclusive(file, password + '\n');
    const client = await connect(LOCAL);
    try {
      await client.query("SET log_statement = 'none'");
      await client.query("SET log_min_error_statement = 'panic'");
      await client.query('SET log_min_duration_statement = -1');
      await client.query('SET log_min_duration_sample = -1');
      await client.query('SET log_transaction_sample_rate = 0');
      await client.query('SET log_duration = off');
      await client.query(`CREATE ROLE ${q(role)} LOGIN ${createdb ? 'CREATEDB' : 'NOCREATEDB'} NOSUPERUSER NOCREATEROLE NOREPLICATION PASSWORD ${lit(password)}`);
      await client.query(`COMMENT ON ROLE ${q(role)} IS ${lit(MARK)}`);
    } catch { throw new Error(`Role provisioning failed for ${role}; details suppressed to protect the password`); }
    finally { await client.end(); }
  }
  await mkdir(ISOLATED, { mode: 0o700 });
  await run('pnpm', ['storytree', 'auth', 'set', 'postgres'], { env: { STORYTREE_HOME: ISOLATED }, input: `!cat ${PASSWORD}\n`, quiet: true });
  await run('pnpm', ['storytree', 'settings', 'set', 'library', 'postgres', `postgres://${OWNER}@127.0.0.1:5432/postgres`], { env: { STORYTREE_HOME: ISOLATED } });
  console.log('Created client and CI roles, 0600 password files, and isolated Storytree settings. Real settings unchanged.');
}
export async function backupEntries(date, directory, operations = {}) {
  const owned = operations.ownedDatabase ?? (name => ownedDatabase(LOCAL, name));
  const dumpEntry = operations.dump ?? ((name, dumpDirectory) => dump(LOCAL, name, dumpDirectory));
  const restoreEntry = operations.scratchRestore ?? scratchRestore;
  const log = operations.log ?? console.log;
  return backupSelected(date, async name => {
    if (DBS.includes(name)) await owned(name);
    const entry = await dumpEntry(name, directory);
    await restoreEntry(directory, entry);
    log(`Dumped, restored and checked ${name}`);
    return entry;
  });
}

export async function backup({ at = new Date(), id = randomBytes(4).toString('hex'), logs = LOGS, digests = DIGESTS,
  entries = backupEntries, project = cloudProject, storage: storageOperation = storage } = {}) {
  const folder = backupFolder(at, id);
  const directory = path.join(logs, path.posix.basename(folder));
  await mkdir(directory, { mode: 0o700 });
  const manifest = { format: 1, at: at.toISOString(), source: 'mint', databases: [] };
  manifest.databases = await entries(at, directory);
  checkedManifest(manifest);
  await exclusive(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const prefix = `${bucketOf(await project())}/${folder}`;
  await uploadOrStrand(async () => {
    for (const entry of manifest.databases) await storageOperation(['cp', path.join(directory, entry.file), `${prefix}/${entry.file}`, '--if-generation-match=0']);
    await storageOperation(['cp', path.join(directory, 'manifest.json'), `${prefix}/manifest.json`, '--if-generation-match=0']);
    const digest = nextDigest(await lastDigest(digests), folder.slice('backups/'.length), await sha256(path.join(directory, 'manifest.json')));
    await exclusive(path.join(directory, 'digest.json'), JSON.stringify(digest));
    await storageOperation(['cp', path.join(directory, 'digest.json'), `${prefix}/digest.json`, '--if-generation-match=0']);
    await saveDigest(digests, digest);
    console.log(await storageOperation(['ls', prefix + '/']));
    await exclusive(path.join(directory, 'uploaded.json'), JSON.stringify({ prefix, at: new Date().toISOString() }));
  }, logs);
  for (const entry of manifest.databases) await unlink(path.join(directory, entry.file));
  const stranded = strandedLine(await strandedBackups(logs));
  if (stranded) console.log(stranded);
  console.log(`Verified backup: ${prefix}`);
  return { directory, manifest, prefix };
}
export async function download(prefix, verifiedFile, { project = cloudProject, storage: storageOperation = storage, logs = LOGS } = {}) {
  checkedRestorePrefix(prefix, await project());
  if (!verifiedFile) throw new Error('Give the off-box verified list with --verified <file>');
  const verified = await readFile(verifiedFile, 'utf8');
  const directory = path.join(logs, 'download-' + stamp());
  await mkdir(directory, { mode: 0o700 });
  const objects = JSON.parse(await storageOperation(['objects', 'list', `${prefix}/*`, '--format=json(name,creation_time)']));
  await storageOperation(['cp', `${prefix}/manifest.json`, path.join(directory, 'manifest.json')]);
  checkedPrefix({ prefix, manifestHash: await sha256(path.join(directory, 'manifest.json')), verified, objects });
  const manifest = checkedManifest(await json(path.join(directory, 'manifest.json')));
  for (const entry of manifest.databases) {
    await storageOperation(['cp', `${prefix}/${entry.file}`, path.join(directory, entry.file)]);
    if ((await stat(path.join(directory, entry.file))).size !== entry.bytes || await sha256(path.join(directory, entry.file)) !== entry.sha256) throw new Error('Downloaded dump size/hash mismatch');
  }
  return { directory, manifest };
}
async function bucketRestore(prefix, verifiedFile) {
  const { directory, manifest } = await download(prefix, verifiedFile);
  for (const entry of manifest.databases) await scratchRestore(directory, entry);
  await exclusive(path.join(directory, 'local-restore-passed'), new Date().toISOString());
  console.log(`Bucket restore proof: ${directory}`);
}

export async function bundleRuntime(runtime) {
  const { build } = await import('esbuild');
  await build({ entryPoints: [path.join(HERE, 'host.mjs')], outfile: path.join(runtime, 'host.mjs'), bundle: true,
    platform: 'node', format: 'esm', external: ['pg-native', 'esbuild'], logLevel: 'error',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
}
export function timerUnits(runtime, permanent, node) {
  const service = `[Unit]\nDescription=Verified Storytree library backups\n\n[Service]\nType=oneshot\nWorkingDirectory=${permanent}\nEnvironment=PATH=${UNIT_PATH}\nEnvironment=LIBRARY_HOST_REPO=${permanent}\nExecStart=${node} ${runtime}/host.mjs backup\nUMask=0077\nStandardOutput=append:${LOGS}/timer.log\nStandardError=append:${LOGS}/timer.log\n`;
  const timer = '[Unit]\nDescription=Back up Storytree every six hours\n\n[Timer]\nOnCalendar=*-*-* 00,06,12,18:00:00 UTC\nPersistent=true\nRandomizedDelaySec=60\n\n[Install]\nWantedBy=timers.target\n';
  return { service, timer };
}

async function installTimer() {
  const linger = await run('loginctl', ['show-user', ACCOUNT, '-p', 'Linger']);
  if (linger !== 'Linger=yes') throw new Error(`Linger is off; owner must run sudo loginctl enable-linger ${ACCOUNT}`);
  const units = path.join(homedir(), '.config/systemd/user');
  await mkdir(units, { recursive: true });
  const permanent = path.join(homedir(), 'code/storytree03');
  const runtime = path.join(ROOT, 'runtime-' + stamp());
  await mkdir(runtime, { mode: 0o700 });
  await bundleRuntime(runtime);
  const { service, timer } = timerUnits(runtime, permanent, process.execPath);
  await exclusive(path.join(units, 'storytree-library-backup.service'), service);
  await exclusive(path.join(units, 'storytree-library-backup.timer'), timer);
  await run('systemctl', ['--user', 'daemon-reload']);
  await run('systemctl', ['--user', 'enable', '--now', 'storytree-library-backup.timer']);
  console.log(await run('systemctl', ['--user', 'list-timers', 'storytree-library-backup.timer', '--no-pager']));
}

const actions = ['provision', 'backup', 'restore-backup', 'install-timer'];
export async function main(args, now = new Date()) {
  const [action, ...rest] = args;
  const dry = rest.includes('--dry-run');
  const at = rest.indexOf('--verified');
  const verifiedFile = at >= 0 ? rest[at + 1] : undefined;
  const positional = rest.filter((arg, i) => arg !== '--dry-run' && (at < 0 || (i !== at && i !== at + 1)));
  if (!actions.includes(action) || positional.length > (action === 'restore-backup' ? 1 : 0) ||
      (at >= 0 && (action !== 'restore-backup' || !verifiedFile))) {
    throw new Error(`Usage: host.mjs ${actions.join('|')} [backup-prefix --verified <file>] [--dry-run]`);
  }
  if (dry) {
    console.log(`DRY RUN ${action}: databases ${backedDatabases(now).join(', ')}; local socket ${LOCAL.host}:${LOCAL.port}; bucket ${bucketOf('<the Mint service account\'s project>')}.`);
    console.log('Create-only local files/roles/databases; marked scratch databases only may be dropped; uploads require all restored row counts to match.');
    console.log(`Dumps restore as ${OWNER} over 127.0.0.1; a bucket restore takes only a prefix whose manifest is on the off-box verified list.`);
    console.log('Real Storytree settings are untouched. No subprocess, connection or write was made.');
    return;
  }
  process.umask(0o077);
  await mkdir(ROOT, { recursive: true, mode: 0o700 });
  await mkdir(LOGS, { recursive: true, mode: 0o700 });
  const lock = await operationLock();
  try {
    if (action === 'provision') await provision();
    else if (action === 'backup') await backup();
    else if (action === 'restore-backup') await bucketRestore(positional[0], verifiedFile);
    else if (action === 'install-timer') await installTimer();
  } finally { await lock.end(); }
}

async function operationLock() {
  const lock = await connect(LOCAL);
  if (!(await lock.query('SELECT pg_try_advisory_lock(928, 34390) AS held')).rows[0].held) {
    await lock.end();
    throw new Error('Another library-host operation is running');
  }
  return lock;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}

export const operator = { LOGS, LOCAL, OWNER, ISOLATED, stamp, q, exclusive, run, query, dump, newDatabase, restore, operationLock, dropCreated, counts, sha256 };
