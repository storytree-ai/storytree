import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { start } from '@storytree/local-postgres';
import { dropTestDatabases } from '@storytree/local-postgres/testing';
import { removeTemp, runNode, waitUntil } from '@storytree/test-waits';
import pg from 'pg';

const OTHER_SERVICES = `[library]
host=db.example.invalid
port=6543
user=someone
password=keep-me-as-i-am

[scratch]
dbname=scratch
`;

const USAGE = /Usage: study-role\.mjs \[--dry-run\]/;

const posixOnly = process.platform === 'win32' && "platform:win32: a file has no POSIX mode on Windows";

function adminUrl() {
  const url = process.env.STORYTREE_TEST_PG_ADMIN_URL || process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, 'STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`, which starts a local Postgres');
  return url;
}

async function withClient(config, body) {
  const client = new pg.Client(config);
  client.on('error', () => {});
  await client.connect();
  try {
    return await body(client);
  } finally {
    await client.end();
  }
}

function databaseUrl(address, database) {
  const url = new URL(address);
  url.pathname = `/${encodeURIComponent(database)}`;
  return url.href;
}

const admin = (database, body) => withClient({ connectionString: databaseUrl(adminUrl(), database) }, body);

async function loadStudyRole() {
  return (await import('./study-role.mjs')).studyRole;
}

async function seed(client) {
  await client.query('CREATE TABLE record (project text, body text)');
  await client.query("INSERT INTO record VALUES ('storytree', 'first'), ('other', 'second')");
  await client.query('CREATE TABLE record_event (id bigserial PRIMARY KEY, project text)');
  await client.query('ALTER TABLE record_event ENABLE ROW LEVEL SECURITY');
  await client.query('CREATE POLICY writers ON record_event TO pg_monitor USING (true)');
  await client.query("INSERT INTO record_event (project) VALUES ('storytree'), ('other'), ('third')");
  await client.query('CREATE TABLE "Run Log" (project text) PARTITION BY LIST (project)');
  await client.query(`CREATE TABLE run_log_storytree PARTITION OF "Run Log" FOR VALUES IN ('storytree')`);
  await client.query('ALTER TABLE "Run Log" ENABLE ROW LEVEL SECURITY');
  await client.query('CREATE POLICY own ON "Run Log" USING (project = current_user)');
  await client.query(`INSERT INTO "Run Log" VALUES ('storytree')`);
  await client.query('CREATE SCHEMA invitations');
  await client.query('CREATE TABLE invitations.invitation (address text)');
  await client.query("INSERT INTO invitations.invitation VALUES ('a@example.invalid')");
}

const SEEDED = {
  record: [{ project: 'other' }, { project: 'storytree' }],
  record_event: [{ project: 'other' }, { project: 'storytree' }, { project: 'third' }],
  '"Run Log"': [{ project: 'storytree' }],
};

async function withStudyCluster(body) {
  const id = randomBytes(4).toString('hex');
  const owner = `t_${id}_owner`;
  const study = `t_${id}_study`;
  const password = randomBytes(12).toString('hex');
  const made = [];
  const dir = await mkdtemp(path.join(tmpdir(), 'library-host-study-'));
  const signedIn = new URL(databaseUrl(adminUrl(), 'postgres'));
  signedIn.username = owner;
  signedIn.password = password;
  const hadDefaultRole = await admin('postgres', async (client) => (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'storytree_study'")).rows.length > 0);
  const asOwner = (database, inside) => withClient({ connectionString: databaseUrl(signedIn.href, database) }, inside);
  const addDatabase = async (name) => {
    made.push(name);
    await asOwner('postgres', (client) => client.query(`CREATE DATABASE "${name}"`));
    await admin(name, async (client) => {
      await client.query(`REVOKE CONNECT ON DATABASE "${name}" FROM PUBLIC`);
      await client.query('REVOKE USAGE ON SCHEMA public FROM PUBLIC');
    });
    await asOwner(name, seed);
  };
  try {
    await admin('postgres', (client) => client.query(`CREATE ROLE ${owner} LOGIN CREATEDB CREATEROLE NOSUPERUSER PASSWORD '${password}'`));
    const databases = [`storytree_t-${id}-a`, `storytree-t-${id}-b`];
    for (const name of databases) await addDatabase(name);
    const others = `storytree_t-${id}-others`;
    made.push(others);
    await admin('postgres', (client) => client.query(`CREATE DATABASE "${others}"`));
    await admin(others, async (client) => {
      await client.query(`REVOKE CONNECT ON DATABASE "${others}" FROM PUBLIC`);
      await client.query('CREATE TABLE private (body text)');
    });
    const serviceFile = path.join(dir, '.pg_service.conf');
    await body({ id, owner, study, url: signedIn.href, databases, others, serviceFile, asOwner, addDatabase, made });
  } finally {
    await dropTestDatabases(made);
    await admin('postgres', async (client) => {
      await client.query(`DROP ROLE IF EXISTS ${study}`);
      if (!hadDefaultRole) await client.query('DROP ROLE IF EXISTS storytree_study');
      await client.query(`DROP ROLE IF EXISTS ${owner}`);
    });
    await removeTemp(dir);
  }
}

async function capturing(body) {
  const lines = [];
  const take = (...words) => { lines.push(words.join(' ')); };
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  const real = methods.map((name) => console[name]);
  for (const name of methods) console[name] = take;
  try {
    await body(take);
  } finally {
    methods.forEach((name, at) => { console[name] = real[at]; });
  }
  return lines.join('\n');
}

function services(text) {
  const found = {};
  let section;
  for (const line of text.split(/\r?\n/).map((one) => one.trim())) {
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      const name = line.slice(1, -1);
      assert.equal(found[name], undefined, `the service ${name} is written twice`);
      section = found[name] = {};
    } else {
      assert.ok(section, `a line outside any service: ${line.split('=')[0]}`);
      section[line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1);
    }
  }
  return found;
}

async function saved(serviceFile, service = 'storytree-study') {
  const section = services(await readFile(serviceFile, 'utf8'))[service];
  assert.ok(section, `the service file holds no [${service}]`);
  return section;
}

function asStudy(section, database, body) {
  assert.ok(section.host && section.port && section.user && section.password, 'the service holds host, port, user and password');
  return withClient({ host: section.host, port: Number(section.port), user: section.user, password: section.password, database }, body);
}

const rowsOf = async (client, table) => (await client.query(`SELECT project FROM ${table} ORDER BY project`)).rows;

async function readsSeeded(section, database) {
  await asStudy(section, database, async (client) => {
    for (const [table, rows] of Object.entries(SEEDED)) assert.deepEqual(await rowsOf(client, table), rows, `${table} of ${database}`);
  });
}

async function standing(databases, study, superuser = admin) {
  const cluster = await superuser('postgres', async (client) => ({
    role: (await client.query('SELECT rolpassword, rolcanlogin FROM pg_authid WHERE rolname = $1', [study])).rows,
    databases: (await client.query('SELECT datname, datacl::text FROM pg_database WHERE datname = ANY($1) ORDER BY 1', [databases])).rows,
  }));
  const inside = [];
  for (const database of databases) {
    inside.push(await superuser(database, async (client) => ({
      database,
      schema: (await client.query("SELECT nspacl::text FROM pg_namespace WHERE nspname = 'public'")).rows,
      tables: (await client.query("SELECT c.relname, c.relacl::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' ORDER BY 1")).rows,
      defaults: (await client.query('SELECT defaclobjtype, defaclacl::text FROM pg_default_acl ORDER BY 1, 2')).rows,
      policies: (await client.query('SELECT tablename, policyname, roles::text[], cmd, qual, with_check FROM pg_policies ORDER BY 1, 2')).rows,
    })));
  }
  return { cluster, inside };
}

async function withBox(body) {
  const dir = await mkdtemp(path.join(tmpdir(), 'library-host-study-box-'));
  const server = await start({
    dataDir: path.join(dir, 'data'),
    serverLog: path.join(dir, 'server.log'),
    toolLog: path.join(dir, 'tools.log'),
    owner: 'a library-host test',
    superuserUrl: true,
    settings: { fsync: 'off', synchronous_commit: 'off', full_page_writes: 'off' },
  });
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  try {
    const superuser = (database, inside) => withClient({ connectionString: databaseUrl(server.superuserUrl, database) }, inside);
    const password = randomBytes(12).toString('hex');
    await superuser('postgres', (client) => client.query(`CREATE ROLE storytree_library LOGIN CREATEDB CREATEROLE NOSUPERUSER PASSWORD '${password}'`));
    const signedIn = new URL(`postgres://storytree_library@127.0.0.1:${server.port}/postgres`);
    signedIn.password = password;
    const databases = ['storytree-activity', 'storytree_storytree'];
    for (const name of databases) {
      await superuser('postgres', (client) => client.query(`CREATE DATABASE "${name}" OWNER storytree_library`));
      await withClient({ connectionString: databaseUrl(signedIn.href, name) }, seed);
    }
    const home = path.join(dir, 'home');
    const decoy = path.join(dir, 'decoy');
    await mkdir(path.join(home, '.storytree', 'library-host'), { recursive: true });
    await mkdir(decoy);
    await writeFile(path.join(home, '.storytree', 'library-host', 'postgres-password'), `${password}\n`);
    process.env.HOME = decoy;
    process.env.USERPROFILE = decoy;
    await body({ home, decoy, port: server.port, password, databases, superuser, serviceFile: path.join(home, '.pg_service.conf') });
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await server.stop();
    await removeTemp(dir);
  }
}

async function loadMain() {
  const { main } = await import('./study-role.mjs');
  assert.equal(typeof main, 'function', 'study-role.mjs exports no main(args, { home, server })');
  return main;
}

const studyRoles = (superuser) => superuser('postgres', async (client) => (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'storytree_study'")).rowCount);

test("3.4 · study-role.mjs, signed in as the library's account and no superuser, makes a login role with no other right, which reads every public table, row-secured and later ones included, of every database that account owns", async () => {
  await withStudyCluster(async ({ study, url, databases, others, serviceFile, asOwner }) => {
    const studyRole = await loadStudyRole();
    await studyRole({ url, serviceFile, role: study, log: () => {} });

    assert.deepEqual(
      await admin('postgres', async (client) => (await client.query('SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = $1', [study])).rows),
      [{ rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false }],
    );
    const section = await saved(serviceFile);
    assert.equal(section.user, study);
    for (const database of databases) {
      await asStudy(section, database, async (client) => assert.deepEqual((await client.query('SELECT current_user AS who')).rows, [{ who: study }]));
      await readsSeeded(section, database);

      await asOwner(database, async (client) => {
        await client.query('CREATE TABLE later (project text)');
        await client.query("INSERT INTO later VALUES ('storytree')");
      });
      await asStudy(section, database, async (client) => assert.deepEqual(await rowsOf(client, 'later'), [{ project: 'storytree' }], 'a table made after the run'));
      await asStudy(section, database, (client) => assert.rejects(client.query('SELECT address FROM invitations.invitation'), /permission denied/));
    }
    assert.deepEqual(
      await admin(others, async (client) => (await client.query(
        "SELECT has_database_privilege($1, current_database(), 'CONNECT') AS connect, has_table_privilege($1, 'private', 'SELECT') AS read",
        [study],
      )).rows),
      [{ connect: false, read: false }],
      "another account's database is left alone",
    );
  });
});

test("3.4 · the role study-role.mjs makes can write to nothing in the databases it reads: no row added, changed, deleted or truncated, no sequence advanced, no table or schema made", async () => {
  await withStudyCluster(async ({ study, url, databases, serviceFile, asOwner }) => {
    const studyRole = await loadStudyRole();
    await studyRole({ url, serviceFile, role: study, log: () => {} });
    const section = await saved(serviceFile);
    for (const database of databases) {
      await asOwner(database, async (client) => {
        await client.query('CREATE TABLE later (project text)');
        await client.query("INSERT INTO later VALUES ('storytree')");
      });
      await asStudy(section, database, async (client) => {
        await client.query('SET default_transaction_read_only = off');
        for (const table of [...Object.keys(SEEDED), 'run_log_storytree', 'later']) {
          for (const write of [`INSERT INTO ${table} (project) VALUES ('storytree')`, `UPDATE ${table} SET project = 'forged'`, `DELETE FROM ${table}`, `TRUNCATE ${table}`]) {
            await assert.rejects(client.query(write), /permission denied/, write);
          }
        }
        for (const write of ["SELECT nextval('record_event_id_seq')", 'CREATE TABLE forged (body text)', 'CREATE SCHEMA forged']) {
          await assert.rejects(client.query(write), /permission denied/, write);
        }
      });
      await asOwner(database, async (client) => {
        for (const [table, rows] of Object.entries(SEEDED)) assert.deepEqual(await rowsOf(client, table), rows);
        assert.deepEqual(await rowsOf(client, 'later'), [{ project: 'storytree' }]);
      });
    }
  });
});

test("3.4 · study-role.mjs passes over a database Postgres marks invalid and grants the rest", async () => {
  await withStudyCluster(async ({ id, study, url, databases, serviceFile, asOwner, made }) => {
    const invalid = `storytree_t-${id}-0-invalid`;
    made.push(invalid);
    await asOwner('postgres', (client) => client.query(`CREATE DATABASE "${invalid}"`));
    await admin('postgres', (client) => client.query('UPDATE pg_database SET datconnlimit = -2 WHERE datname = $1', [invalid]));
    await assert.rejects(admin(invalid, async () => {}), /invalid database/);

    const studyRole = await loadStudyRole();
    await studyRole({ url, serviceFile, role: study, log: () => {} });

    const section = await saved(serviceFile);
    for (const database of databases) await readsSeeded(section, database);
  });
});

test('3.5 · study-role.mjs saves a sign-in that works as the psql service storytree-study, and prints no password', async () => {
  await withStudyCluster(async ({ study, url, databases, serviceFile }) => {
    const studyRole = await loadStudyRole();
    const printed = await capturing((log) => studyRole({ url, serviceFile, role: study, log }));

    const section = await saved(serviceFile);
    assert.equal(section.user, study);
    assert.equal(section.host, new URL(url).hostname);
    assert.equal(section.port, new URL(url).port);
    await readsSeeded(section, databases[0]);
    assert.ok(section.password.length >= 16, 'a password of at least 16 characters');
    assert.equal(printed.includes(section.password), false, 'the password was printed');
    assert.equal(printed.includes(new URL(url).password), false, "the library account's password was printed");
  });
});

test("3.5 · study-role.mjs keeps the other services the file already holds, adding storytree-study beside them", async () => {
  await withStudyCluster(async ({ study, url, databases, serviceFile }) => {
    await writeFile(serviceFile, OTHER_SERVICES);
    const studyRole = await loadStudyRole();
    await studyRole({ url, serviceFile, role: study, log: () => {} });

    const { 'storytree-study': added, ...others } = services(await readFile(serviceFile, 'utf8'));
    assert.deepEqual(others, services(OTHER_SERVICES));
    assert.equal(added?.user, study);
    await readsSeeded(added, databases[0]);
  });
});

test('3.5 · the file study-role.mjs saves the sign-in in can be read by its owner alone, whether it made the file or found it readable by others', { skip: posixOnly }, async () => {
  await withStudyCluster(async ({ study, url, serviceFile }) => {
    const studyRole = await loadStudyRole();
    const mask = process.umask(0o022);
    try {
      await studyRole({ url, serviceFile, role: study, log: () => {} });
      assert.equal((await stat(serviceFile)).mode & 0o777, 0o600, 'a file it made');

      await writeFile(serviceFile, OTHER_SERVICES);
      await chmod(serviceFile, 0o644);
      await studyRole({ url, serviceFile, role: study, log: () => {} });
      assert.equal((await stat(serviceFile)).mode & 0o777, 0o600, 'a file it found readable by others');
    } finally {
      process.umask(mask);
    }
  });
});

test('3.6 · study-role.mjs run again keeps the saved password and the other services, and grants a database added and a table row-secured since', async () => {
  await withStudyCluster(async ({ study, url, databases, serviceFile, asOwner, addDatabase, id }) => {
    await writeFile(serviceFile, OTHER_SERVICES);
    const studyRole = await loadStudyRole();
    await studyRole({ url, serviceFile, role: study, log: () => {} });
    const first = await saved(serviceFile);

    const added = `storytree_t-${id}-c`;
    await addDatabase(added);
    await asOwner(databases[0], (client) => client.query('ALTER TABLE record ENABLE ROW LEVEL SECURITY'));
    await asStudy(first, databases[0], async (client) => assert.deepEqual(await rowsOf(client, 'record'), [], 'row-secured since the run, not yet run again'));

    const printed = await capturing((log) => studyRole({ url, serviceFile, role: study, log }));

    const again = await saved(serviceFile);
    assert.deepEqual(again, first);
    assert.equal(printed.includes(first.password), false, 'the password was printed');
    for (const database of [...databases, added]) await readsSeeded(again, database);
    const { 'storytree-study': _study, ...others } = services(await readFile(serviceFile, 'utf8'));
    assert.deepEqual(others, services(OTHER_SERVICES));
  });
});

test('3.6 · study-role.mjs run again where the service file holds no sign-in for the role gives it a new password and saves that', async () => {
  await withStudyCluster(async ({ study, url, databases, serviceFile }) => {
    const studyRole = await loadStudyRole();
    await studyRole({ url, serviceFile, role: study, log: () => {} });
    const first = await saved(serviceFile);
    await writeFile(serviceFile, OTHER_SERVICES);

    await studyRole({ url, serviceFile, role: study, log: () => {} });

    const again = await saved(serviceFile);
    assert.equal(again.user, study);
    assert.notEqual(again.password, first.password);
    await readsSeeded(again, databases[0]);
    await assert.rejects(asStudy(first, databases[0], async () => {}), /password authentication failed/);
  });
});

test('3.6 · study-role.mjs --dry-run names the role storytree_study, the service storytree-study and each database the account owns, and changes nothing', async () => {
  await withStudyCluster(async ({ url, databases, others, serviceFile }) => {
    await writeFile(serviceFile, OTHER_SERVICES);
    const before = await standing([...databases, others], 'storytree_study');
    const studyRole = await loadStudyRole();

    const printed = await capturing((log) => studyRole({ url, serviceFile, dryRun: true, log }));

    for (const named of ['storytree_study', 'storytree-study', ...databases]) assert.ok(printed.includes(named), `the dry run does not name ${named}:\n${printed}`);
    assert.equal(printed.includes(others), false, "another account's database is named");
    assert.deepEqual(await standing([...databases, others], 'storytree_study'), before);
    assert.equal(await readFile(serviceFile, 'utf8'), OTHER_SERVICES);
  });
});

test('3.6 · study-role.mjs --dry-run after a run names a database added since and leaves the role, its password, the grants and the service file as they were', async () => {
  await withStudyCluster(async ({ study, url, databases, serviceFile, addDatabase, id }) => {
    const studyRole = await loadStudyRole();
    await studyRole({ url, serviceFile, role: study, log: () => {} });
    const added = `storytree_t-${id}-c`;
    await addDatabase(added);
    const file = await readFile(serviceFile, 'utf8');
    const before = await standing([...databases, added], study);

    const printed = await capturing((log) => studyRole({ url, serviceFile, role: study, dryRun: true, log }));

    assert.ok(printed.includes(added), `the dry run does not name ${added}:\n${printed}`);
    assert.deepEqual(await standing([...databases, added], study), before);
    assert.equal(await readFile(serviceFile, 'utf8'), file);
    assert.equal(printed.includes((await saved(serviceFile)).password), false, 'the password was printed');
  });
});

test('3.4 · study-role.mjs fails with a lock timeout while another session still holds a row-secured table, and a rerun after the release grants everything', async () => {
  await withStudyCluster(async ({ study, url, databases, serviceFile }) => {
    const studyRole = await loadStudyRole();
    const holder = new pg.Client({ connectionString: databaseUrl(url, databases[0]) });
    holder.on('error', () => {});
    await holder.connect();
    let run;
    let outcome;
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT count(*) FROM record_event');
      run = studyRole({ url, serviceFile, role: study, log: () => {} }).then(
        () => { outcome = { finished: true }; },
        (error) => { outcome = { error }; },
      );
      await waitUntil(() => outcome, 30_000, 'the run to give up on the held table');
    } finally {
      await holder.end();
      await run;
    }
    assert.equal(outcome.error?.code, '55P03', outcome.finished ? 'the run finished' : String(outcome.error?.message));

    await studyRole({ url, serviceFile, role: study, log: () => {} });
    const section = await saved(serviceFile);
    for (const database of databases) await readsSeeded(section, database);
  });
});

test('3.5 · study-role.mjs keeps every line the file holds before its first section, and adds storytree-study after what was there', async () => {
  await withStudyCluster(async ({ study, url, databases, serviceFile }) => {
    const held = `# services this computer signs in with\n\n# kept by hand\nhost=ignored.example.invalid\n\n${OTHER_SERVICES}`;
    await writeFile(serviceFile, held);
    const studyRole = await loadStudyRole();
    await studyRole({ url, serviceFile, role: study, log: () => {} });

    const written = await readFile(serviceFile, 'utf8');
    const kept = held.trimEnd();
    assert.equal(written.slice(0, kept.length), kept);
    const added = services(written.slice(kept.length));
    assert.deepEqual(Object.keys(added), ['storytree-study']);
    await readsSeeded(added['storytree-study'], databases[0]);
  });
});

test("3.5 · study-role.mjs's main, run with no argument, signs in as storytree_library with the password under the home it is given and saves storytree_study's sign-in in that home's .pg_service.conf, printing no password", async () => {
  await withBox(async ({ home, decoy, port, password, databases, serviceFile }) => {
    const main = await loadMain();
    const printed = await capturing(() => main([], { home, server: { port } }));

    const section = await saved(serviceFile);
    assert.deepEqual({ host: section.host, port: section.port, user: section.user }, { host: '127.0.0.1', port: String(port), user: 'storytree_study' });
    for (const database of databases) await readsSeeded(section, database);
    assert.equal(printed.includes(section.password), false, 'the password was printed');
    assert.equal(printed.includes(password), false, "the library account's password was printed");
    assert.deepEqual(await readdir(decoy), [], "the process's own home folder is left alone");
  });
});

test("3.6 · study-role.mjs's main, given --dry-run, names what it would do and makes no role, grant or service file", async () => {
  await withBox(async ({ home, decoy, port, databases, superuser, serviceFile }) => {
    const main = await loadMain();
    const before = await standing(databases, 'storytree_study', superuser);

    const printed = await capturing(() => main(['--dry-run'], { home, server: { port } }));

    for (const named of ['storytree_study', 'storytree-study', ...databases]) assert.ok(printed.includes(named), `the dry run does not name ${named}:\n${printed}`);
    assert.equal(await studyRoles(superuser), 0);
    assert.deepEqual(await standing(databases, 'storytree_study', superuser), before);
    await assert.rejects(readFile(serviceFile), { code: 'ENOENT' });
    assert.deepEqual(await readdir(decoy), []);
  });
});

test("3.6 · study-role.mjs's main refuses any argument but a lone --dry-run with its usage, and makes no role, grant or service file", async () => {
  await withBox(async ({ home, decoy, port, databases, superuser, serviceFile }) => {
    const main = await loadMain();
    const before = await standing(databases, 'storytree_study', superuser);

    for (const args of [['--real'], ['--dry-run', '--force'], ['--dry-run', '--dry-run']]) {
      await assert.rejects(capturing(() => main(args, { home, server: { port } })), USAGE, args.join(' '));
    }

    assert.equal(await studyRoles(superuser), 0);
    assert.deepEqual(await standing(databases, 'storytree_study', superuser), before);
    await assert.rejects(readFile(serviceFile), { code: 'ENOENT' });
    assert.deepEqual(await readdir(decoy), []);
  });
});

test('3.6 · node study-role.mjs refuses an argument that is not --dry-run with its usage, exit 1, and writes nothing under the home folder', async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'library-host-study-command-'));
  t.after(() => removeTemp(home));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.NODE_OPTIONS;

  const run = await runNode([fileURLToPath(new URL('./study-role.mjs', import.meta.url)), '--real'], { env, timeout: 30_000 });

  assert.match(run.stderr, USAGE);
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.deepEqual(await readdir(home), []);
});

test('3.5 · study-role.mjs run again keeps a service that follows storytree-study in the file, every line of it, beside the services before it', async () => {
  await withStudyCluster(async ({ study, url, databases, serviceFile }) => {
    const following = `[reporting]
# kept by hand
host=reports.example.invalid
port=6544
user=reporter
password=keep-me-too
`;
    await writeFile(serviceFile, OTHER_SERVICES);
    const studyRole = await loadStudyRole();
    await studyRole({ url, serviceFile, role: study, log: () => {} });
    const first = await saved(serviceFile);
    await writeFile(serviceFile, `${await readFile(serviceFile, 'utf8')}\n${following}`);

    await studyRole({ url, serviceFile, role: study, log: () => {} });

    const written = await readFile(serviceFile, 'utf8');
    assert.ok(written.includes(following.trimEnd()), 'the following service lost a line');
    const { 'storytree-study': again, ...others } = services(written);
    assert.deepEqual(others, services(`${OTHER_SERVICES}\n${following}`));
    assert.deepEqual(again, first);
    await readsSeeded(again, databases[0]);
  });
});
