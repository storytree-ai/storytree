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
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT SELECT ON storytree_setup TO :"cloud_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON lease_tickets TO :"cloud_role";
GRANT USAGE ON SEQUENCE lease_tickets_ticket_seq TO :"cloud_role";

RESET ROLE;

SELECT has_database_privilege(:'cloud_role', 'storytree-leases', 'CONNECT') AS may_connect,
       has_table_privilege(:'cloud_role', 'storytree_setup', 'SELECT') AS reads,
       has_table_privilege(:'cloud_role', 'lease_tickets', 'SELECT, INSERT, UPDATE, DELETE') AS uses_leases,
       has_sequence_privilege(:'cloud_role', 'lease_tickets_ticket_seq', 'USAGE') AS uses_sequence,
       has_table_privilege(:'cloud_role', 'lease_moves', 'SELECT, INSERT, UPDATE, DELETE') AS uses_history,
       pg_has_role(:'cloud_role', datdba, 'SET') AS may_act_as_owner,
       has_schema_privilege(:'cloud_role', 'public', 'CREATE') AS may_create
  FROM pg_database WHERE datname = current_database();
