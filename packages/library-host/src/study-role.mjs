#!/usr/bin/env node
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { renameIntoPlace } from '@storytree/file-replacement';
import pg from 'pg';
import { restorer } from './host.mjs';
import { startedDirectly } from './started-directly.mjs';

const { escapeIdentifier: q, escapeLiteral: lit } = pg;

function verifierOf(password) {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, 4096, 32, 'sha256');
  const key = label => createHmac('sha256', salted).update(label).digest();
  const stored = createHash('sha256').update(key('Client Key')).digest('base64');
  return `SCRAM-SHA-256$4096:${salt.toString('base64')}$${stored}:${key('Server Key').toString('base64')}`;
}

function splitService(text, service) {
  const kept = [], values = {};
  let ours = false;
  for (const line of text.split('\n')) {
    const one = line.trim();
    if (one.startsWith('[')) ours = one === `[${service}]`;
    if (!ours || one.startsWith('#')) kept.push(line);
    else if (one.includes('=')) values[one.slice(0, one.indexOf('='))] = one.slice(one.indexOf('=') + 1);
  }
  return { kept: kept.join('\n').trimEnd(), values };
}

async function within(server, database, body) {
  const client = new pg.Client({ ...server, database });
  client.on('error', () => {});
  await client.connect();
  try { return await body(client); } finally { await client.end(); }
}

async function grantReads(client, database, role) {
  const policy = `${role}_reads`;
  await client.query('BEGIN');
  await client.query("SET LOCAL lock_timeout = '2s'");
  await client.query(`GRANT CONNECT ON DATABASE ${q(database)} TO ${q(role)}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${q(role)}`);
  await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${q(role)}`);
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${q(role)}`);
  const { rows } = await client.query(`SELECT relname AS name FROM pg_class c
    WHERE relnamespace = 'public'::regnamespace AND relrowsecurity
    AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = $1)`, [policy]);
  for (const { name } of rows) await client.query(`CREATE POLICY ${q(policy)} ON public.${q(name)} FOR SELECT TO ${q(role)} USING (true)`);
  await client.query('COMMIT');
}

export async function studyRole({ url, serviceFile, dryRun = false, role = 'storytree_study', service = 'storytree-study', log = console.log }) {
  const at = new URL(url);
  const server = { host: at.hostname.replace(/^\[|\]$/g, ''), port: Number(at.port || 5432),
    user: decodeURIComponent(at.username), password: decodeURIComponent(at.password) };
  const databases = await within(server, 'postgres', async client => (await client.query(`SELECT datname AS name FROM pg_database
    WHERE pg_get_userbyid(datdba) = current_user AND datallowconn AND datconnlimit <> -2 ORDER BY datname`)).rows.map(row => row.name));
  if (dryRun) {
    log(`DRY RUN: would make the login role ${role}, save its sign-in in ${serviceFile} as the psql service ${service}, and let it read the public schema of: ${databases.join(', ')}. No changes.`);
    return;
  }
  const held = await readFile(serviceFile, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  const { kept, values } = splitService(held, service);
  const password = (values.user === role && values.password) || randomBytes(32).toString('hex');
  const section = `[${service}]\nhost=${server.host}\nport=${server.port}\nuser=${role}\npassword=${password}\n`;
  const staged = `${serviceFile}.${randomBytes(4).toString('hex')}`;
  await writeFile(staged, kept === '' ? section : `${kept}\n\n${section}`, { flag: 'wx', mode: 0o600 });
  await renameIntoPlace(staged, serviceFile);
  log(`Saved the sign-in of ${role} in ${serviceFile} as the service ${service}`);
  await within(server, 'postgres', async client => {
    const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    if (!rowCount) await client.query(`CREATE ROLE ${q(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    await client.query(`ALTER ROLE ${q(role)} LOGIN PASSWORD ${lit(verifierOf(password))}`);
    await client.query(`ALTER ROLE ${q(role)} SET default_transaction_read_only = on`);
  });
  for (const database of databases) {
    log(`Granting ${role} reads of ${database}`);
    await within(server, database, client => grantReads(client, database, role));
  }
}

export async function main(args, { home = homedir(), server } = {}) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--dry-run')) throw new Error('Usage: study-role.mjs [--dry-run]');
  const password = (await readFile(path.join(home, '.storytree/library-host/postgres-password'), 'utf8')).trim();
  const { user, host, port } = { ...restorer(password), ...server };
  await studyRole({ url: `postgres://${user}:${encodeURIComponent(password)}@${host}:${port}/postgres`,
    serviceFile: path.join(home, '.pg_service.conf'), dryRun: args.length === 1 });
}

if (startedDirectly(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
