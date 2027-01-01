SELECT :'cloud_role' AS cloud_role, :'cloud_project' AS cloud_project;

DO $$
DECLARE
  owner text;
BEGIN
  SELECT pg_get_userbyid(datdba) INTO owner FROM pg_database WHERE datname = current_database();
  IF current_database() <> 'storytree-measure-readings' THEN
    RAISE EXCEPTION 'connected to %, not storytree-measure-readings: connect to the measure readings database and run this again', current_database();
  END IF;
  BEGIN
    EXECUTE format('SET ROLE %I', owner);
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE EXCEPTION '% may not act as %, the role that owns storytree-measure-readings: connect as an account that may (the box''s own account over its local socket) and run this again', session_user, owner;
  END;
END
$$;

GRANT CONNECT ON DATABASE "storytree-measure-readings" TO :"cloud_role";
GRANT USAGE ON SCHEMA public TO :"cloud_role";
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT SELECT ON storytree_setup TO :"cloud_role";
GRANT SELECT ON measure_readings TO :"cloud_role";
GRANT SELECT ON measure_recordings TO :"cloud_role";

ALTER TABLE measure_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE measure_recordings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cloud_session_project ON measure_readings;
CREATE POLICY cloud_session_project ON measure_readings FOR SELECT TO :"cloud_role"
  USING (project = :'cloud_project');
DROP POLICY IF EXISTS cloud_session_project ON measure_recordings;
CREATE POLICY cloud_session_project ON measure_recordings FOR SELECT TO :"cloud_role"
  USING (project = :'cloud_project');

RESET ROLE;

SELECT has_database_privilege(:'cloud_role', 'storytree-measure-readings', 'CONNECT') AS may_connect,
       has_table_privilege(:'cloud_role', 'storytree_setup', 'SELECT')
         AND has_table_privilege(:'cloud_role', 'measure_readings', 'SELECT')
         AND has_table_privilege(:'cloud_role', 'measure_recordings', 'SELECT') AS reads,
       has_table_privilege(:'cloud_role', 'storytree_setup', 'INSERT, UPDATE, DELETE, TRUNCATE')
         OR has_table_privilege(:'cloud_role', 'measure_readings', 'INSERT, UPDATE, DELETE, TRUNCATE')
         OR has_table_privilege(:'cloud_role', 'measure_recordings', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes,
       pg_has_role(:'cloud_role', datdba, 'SET') AS may_act_as_owner,
       has_schema_privilege(:'cloud_role', 'public', 'CREATE') AS may_create,
       (SELECT bool_and(relrowsecurity) FROM pg_class
         WHERE relname IN ('measure_readings', 'measure_recordings') AND relkind = 'r') AS rls
  FROM pg_database WHERE datname = current_database();
