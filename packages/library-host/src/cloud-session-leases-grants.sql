-- What the cloud sessions' own account may do in the lease database, storytree-leases
-- (ADR-1264 D1): open it through leasesPool, take, inspect and release a lease, and nothing more.
-- cloud-session-grants.sql is the project database's half; the activity and trunks databases have
-- their own files. Safe to run again. Leases' contract 1.16 runs this file as written, with only its
-- two names filled in.
--
-- RUN IT on the Mint box, connected to the database storytree-leases, as an account that may act
-- as the role that owns that database (the box's own account over the local socket), with the
-- account's name as the psql variable cloud_role:
--   psql -X -v ON_ERROR_STOP=1 -d storytree-leases -v cloud_role=storytree_cloud \
--     -f packages/library-host/src/cloud-session-leases-grants.sql
-- Without the variable, the first statement fails and nothing is changed. The first statement after
-- it takes the owner on, so everything below is granted by the owner itself.
--
-- WHAT IT GRANTS. The database lets the account in (CONNECT), the schema lets it name the tables
-- (USAGE), and it reads which table definitions are applied (storytree_setup: a database already set
-- up runs no DDL as it opens). It reads, adds, changes and removes lease tickets, and uses their
-- numbering sequence. The lease history (lease_moves) stays the owner's, and the account changes no
-- table: it neither owns the tables nor may act as their owner.

-- The cloud sessions' account, named before anything is granted, so a run without it stops here.
SELECT :'cloud_role' AS cloud_role;

DO $$
DECLARE
  owner text;
BEGIN
  SELECT pg_get_userbyid(datdba) INTO owner FROM pg_database WHERE datname = current_database();
  IF current_database() <> 'storytree-leases' THEN
    RAISE EXCEPTION 'connected to %, not storytree-leases: connect to the lease database and run this again', current_database();
  END IF;
  BEGIN
    EXECUTE format('SET ROLE %I', owner);
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE EXCEPTION '% may not act as %, the role that owns storytree-leases: connect as an account that may (the box''s own account over its local socket) and run this again', session_user, owner;
  END;
END
$$;

GRANT CONNECT ON DATABASE "storytree-leases" TO :"cloud_role";
GRANT USAGE ON SCHEMA public TO :"cloud_role";
-- From Postgres 15 only the schema's owner may create in it; said here so that holds on any version.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT SELECT ON storytree_setup TO :"cloud_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON lease_tickets TO :"cloud_role";
GRANT USAGE ON SEQUENCE lease_tickets_ticket_seq TO :"cloud_role";

RESET ROLE;

-- Check: the account's rights, as the database sees them. Expect: may_connect, reads, uses_leases
-- and uses_sequence true; uses_history, may_act_as_owner and may_create false.
SELECT has_database_privilege(:'cloud_role', 'storytree-leases', 'CONNECT') AS may_connect,
       has_table_privilege(:'cloud_role', 'storytree_setup', 'SELECT') AS reads,
       has_table_privilege(:'cloud_role', 'lease_tickets', 'SELECT, INSERT, UPDATE, DELETE') AS uses_leases,
       has_sequence_privilege(:'cloud_role', 'lease_tickets_ticket_seq', 'USAGE') AS uses_sequence,
       has_table_privilege(:'cloud_role', 'lease_moves', 'SELECT, INSERT, UPDATE, DELETE') AS uses_history,
       pg_has_role(:'cloud_role', datdba, 'SET') AS may_act_as_owner,
       has_schema_privilege(:'cloud_role', 'public', 'CREATE') AS may_create
  FROM pg_database WHERE datname = current_database();
