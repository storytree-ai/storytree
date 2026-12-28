import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { saveKey } from "@storytree/keys";
import { readExperiment } from "@storytree/project-and-caller";

export interface Admin {
  query<R extends object = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

export type OnDatabase = <T>(database: string, body: (admin: Admin) => Promise<T>) => Promise<T>;

export interface SharedDatabase {
  readonly database: string;
  readonly write: boolean;
}

export const SHARED_DATABASES: readonly SharedDatabase[] = [
  { database: "storytree-activity", write: true },
  { database: "storytree-quality", write: true },
  { database: "storytree-trunks", write: false },
];

export interface SharedOptions {
  readonly onDatabase: OnDatabase;
  readonly shared?: readonly SharedDatabase[];
}

const OWN_ONLY: SharedOptions = { onDatabase: () => Promise.reject(new Error("No shared database is reached.")), shared: [] };

export interface ArmWorkspace {
  readonly role: string;
  readonly project: string;
  readonly database: string;
  readonly home: string;
}

export interface MadeArm extends ArmWorkspace {
  readonly address: string;
  readonly granted: readonly string[];
}

const WORDS = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function armWorkspace(experiment: string, arm: string, home: string): ArmWorkspace {
  if (!WORDS.test(experiment)) throw new Error(`An experiment's name is lower-case letters and digits, in words joined by single hyphens: "${experiment}" is not.`);
  if (!WORDS.test(arm)) throw new Error(`An arm's name is lower-case letters and digits, in words joined by single hyphens: "${arm}" is not.`);
  const role = `x-${experiment}-${arm}`;
  if (role.length > 40) throw new Error(`An arm's name, x-<experiment>-<arm>, is a project's name, of at most 40 characters: "${role}" has ${role.length}. Shorten the experiment's name.`);
  return { role, project: role, database: `storytree_${role}`, home: path.resolve(home) };
}

export async function makeArm(admin: Admin, server: string, experiment: string, arm: string, home: string, options: SharedOptions = OWN_ONLY): Promise<MadeArm> {
  const workspace = armWorkspace(experiment, arm, home);
  const { role, database } = workspace;
  const [found] = (await admin.query<{ roles: number; databases: number }>(
    "SELECT (SELECT count(*)::int FROM pg_roles WHERE rolname = $1) AS roles, (SELECT count(*)::int FROM pg_database WHERE datname = $2) AS databases",
    [role, database],
  )).rows;
  if (found!.roles + found!.databases > 0) throw new Error(`Arm "${arm}" of experiment "${experiment}" is already made (${role}): drop it first.`);
  if (existsSync(workspace.home)) throw new Error(`The arm's home ${workspace.home} already exists: give a folder that does not.`);

  const address = new URL(server);
  address.username = role;
  address.password = "";
  address.pathname = `/${encodeURIComponent(database)}`;
  const password = randomBytes(24).toString("hex");
  let granted: readonly string[];
  try {
    await admin.query(`CREATE ROLE ${quoted(role)} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    await admin.query(`GRANT ${quoted(role)} TO CURRENT_USER`);
    await admin.query(`CREATE DATABASE ${quoted(database)} OWNER ${quoted(role)}`);
    mkdirSync(workspace.home, { recursive: true });
    writeFileSync(
      path.join(workspace.home, "settings.json"),
      `${JSON.stringify({ library: { location: "postgres", address: address.href }, experiment: { name: experiment, arm } }, null, 2)}\n`,
    );
    saveKey("postgres", password, { home: workspace.home });
    granted = await grantShared(admin, role, options);
  } catch (error) {
    await dropMade(admin, workspace, options).catch(() => undefined);
    throw error;
  }
  return { ...workspace, address: address.href, granted };
}

export async function grantArm(admin: Admin, experiment: string, arm: string, options: SharedOptions): Promise<readonly string[]> {
  const { role } = armWorkspace(experiment, arm, ".");
  if ((await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rows.length === 0) {
    throw new Error(`Arm "${arm}" of experiment "${experiment}" is not made (no role ${role}): make it first.`);
  }
  return grantShared(admin, role, options);
}

async function grantShared(admin: Admin, role: string, { onDatabase, shared = SHARED_DATABASES }: SharedOptions): Promise<readonly string[]> {
  const held = new Map((await admin.query<{ name: string; owner: string }>(
    "SELECT datname AS name, pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = ANY($1)",
    [shared.map((one) => one.database)],
  )).rows.map((row) => [row.name, row.owner]));
  const granted: string[] = [];
  for (const { database, write } of shared) {
    const owner = held.get(database);
    if (owner === undefined) continue;
    const rights = write ? "SELECT, INSERT, UPDATE" : "SELECT";
    await onDatabase(database, async (there) => {
      await there.query(`GRANT CONNECT ON DATABASE ${quoted(database)} TO ${quoted(role)}`);
      await there.query(`GRANT ${rights} ON ALL TABLES IN SCHEMA public TO ${quoted(role)}`);
      await there.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${quoted(owner)} IN SCHEMA public GRANT ${rights} ON TABLES TO ${quoted(role)}`);
      if (write) {
        await there.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${quoted(role)}`);
        await there.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${quoted(owner)} IN SCHEMA public GRANT USAGE ON SEQUENCES TO ${quoted(role)}`);
        const setup = await there.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'storytree_setup'");
        if (setup.rows.length > 0) await there.query(`REVOKE INSERT, UPDATE ON storytree_setup FROM ${quoted(role)}`);
      }
      const secured = await there.query<{ name: string }>(
        "SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity AND a.attname = 'project' AND NOT a.attisdropped",
      );
      const policy = quoted(ownRows(role));
      const reach = write ? "FOR ALL TO" : "FOR SELECT TO";
      const check = write ? " WITH CHECK (project = current_user)" : "";
      for (const { name } of secured.rows) {
        await there.query(`DROP POLICY IF EXISTS ${policy} ON public.${quoted(name)}`);
        await there.query(`CREATE POLICY ${policy} ON public.${quoted(name)} ${reach} ${quoted(role)} USING (project = current_user)${check}`);
      }
    });
    granted.push(database);
  }
  return granted;
}

export async function dropArm(admin: Admin, experiment: string, arm: string, home: string, options: SharedOptions = OWN_ONLY): Promise<void> {
  const workspace = armWorkspace(experiment, arm, home);
  const folder = workspace.home;
  if (existsSync(folder)) {
    const named = readExperiment(folder);
    if (named?.name !== experiment || named.arm !== arm) {
      throw new Error(`${folder} is not the home of arm "${arm}" of experiment "${experiment}": its settings name ${named === undefined ? "no arm" : `arm "${named.arm}" of experiment "${named.name}"`}. Nothing was dropped.`);
    }
  }
  await dropMade(admin, workspace, options);
}

async function dropMade(admin: Admin, { role, database, home }: ArmWorkspace, { onDatabase, shared = SHARED_DATABASES }: SharedOptions): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS ${quoted(database)} WITH (FORCE)`);
  const exists = (await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rows.length > 0;
  if (exists) {
    const held = (await admin.query<{ name: string }>("SELECT datname AS name FROM pg_database WHERE datname = ANY($1)", [shared.map((one) => one.database)])).rows;
    for (const { name } of held) await onDatabase(name, (there) => there.query(`DROP OWNED BY ${quoted(role)}`));
  }
  await admin.query(`DROP ROLE IF EXISTS ${quoted(role)}`);
  rmSync(home, { recursive: true, force: true });
}

function ownRows(role: string): string {
  return `${role} own rows`;
}

function quoted(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
