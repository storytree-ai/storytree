SELECT :'cloud_role' AS cloud_role, :'cloud_project' AS cloud_project;

DO $$
DECLARE
  owner text;
BEGIN
  SELECT pg_get_userbyid(datdba) INTO owner FROM pg_database WHERE datname = current_database();
  IF current_database() <> 'storytree-quality' THEN
    RAISE EXCEPTION 'connected to %, not storytree-quality: connect to the QA ledger''s database and run this again', current_database();
  END IF;
  BEGIN
    EXECUTE format('SET ROLE %I', owner);
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE EXCEPTION '% may not act as %, the role that owns storytree-quality: connect as an account that may (the box''s own account over its local socket) and run this again', session_user, owner;
  END;
END
$$;

GRANT CONNECT ON DATABASE "storytree-quality" TO :"cloud_role";
GRANT USAGE ON SCHEMA public TO :"cloud_role";
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT SELECT ON storytree_setup TO :"cloud_role";
GRANT SELECT, INSERT ON quality_runs TO :"cloud_role";
GRANT SELECT, INSERT, UPDATE ON quality_hits TO :"cloud_role";
GRANT USAGE ON SEQUENCE quality_hits_id_seq TO :"cloud_role";
GRANT SELECT, INSERT, UPDATE ON quality_briefs TO :"cloud_role";
GRANT SELECT, INSERT, UPDATE ON quality_mutations TO :"cloud_role";
GRANT SELECT, INSERT, UPDATE ON quality_arid TO :"cloud_role";
GRANT SELECT, INSERT ON quality_kills TO :"cloud_role";
GRANT USAGE ON SEQUENCE quality_kills_id_seq TO :"cloud_role";

ALTER TABLE quality_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_hits ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_briefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_mutations ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_arid ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_kills ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cloud_session_project ON quality_runs;
CREATE POLICY cloud_session_project ON quality_runs TO :"cloud_role"
  USING (project = :'cloud_project') WITH CHECK (project = :'cloud_project');
DROP POLICY IF EXISTS cloud_session_project ON quality_hits;
CREATE POLICY cloud_session_project ON quality_hits TO :"cloud_role"
  USING (project = :'cloud_project') WITH CHECK (project = :'cloud_project');
DROP POLICY IF EXISTS cloud_session_project ON quality_briefs;
CREATE POLICY cloud_session_project ON quality_briefs TO :"cloud_role"
  USING (project = :'cloud_project') WITH CHECK (project = :'cloud_project');
DROP POLICY IF EXISTS cloud_session_project ON quality_mutations;
CREATE POLICY cloud_session_project ON quality_mutations TO :"cloud_role"
  USING (project = :'cloud_project') WITH CHECK (project = :'cloud_project');
DROP POLICY IF EXISTS cloud_session_project ON quality_arid;
CREATE POLICY cloud_session_project ON quality_arid TO :"cloud_role"
  USING (project = :'cloud_project') WITH CHECK (project = :'cloud_project');
DROP POLICY IF EXISTS cloud_session_project ON quality_kills;
CREATE POLICY cloud_session_project ON quality_kills TO :"cloud_role"
  USING (project = :'cloud_project') WITH CHECK (project = :'cloud_project');

RESET ROLE;

SELECT has_database_privilege(:'cloud_role', 'storytree-quality', 'CONNECT') AS may_connect,
       has_table_privilege(:'cloud_role', 'quality_runs', 'SELECT')
         AND has_table_privilege(:'cloud_role', 'quality_hits', 'SELECT')
         AND has_table_privilege(:'cloud_role', 'quality_kills', 'SELECT')
         AND has_table_privilege(:'cloud_role', 'storytree_setup', 'SELECT') AS reads,
       has_table_privilege(:'cloud_role', 'quality_runs', 'INSERT')
         AND has_table_privilege(:'cloud_role', 'quality_hits', 'INSERT')
         AND has_table_privilege(:'cloud_role', 'quality_kills', 'INSERT')
         AND has_sequence_privilege(:'cloud_role', 'quality_hits_id_seq', 'USAGE')
         AND has_sequence_privilege(:'cloud_role', 'quality_kills_id_seq', 'USAGE') AS records,
       has_table_privilege(:'cloud_role', 'quality_hits', 'UPDATE') AS answers,
       has_table_privilege(:'cloud_role', 'quality_briefs', 'INSERT, UPDATE')
         AND has_table_privilege(:'cloud_role', 'quality_mutations', 'INSERT, UPDATE')
         AND has_table_privilege(:'cloud_role', 'quality_arid', 'INSERT, UPDATE') AS keeps_briefs,
       has_table_privilege(:'cloud_role', 'quality_runs', 'DELETE')
         OR has_table_privilege(:'cloud_role', 'quality_hits', 'DELETE')
         OR has_table_privilege(:'cloud_role', 'quality_briefs', 'DELETE')
         OR has_table_privilege(:'cloud_role', 'quality_mutations', 'DELETE')
         OR has_table_privilege(:'cloud_role', 'quality_arid', 'DELETE')
         OR has_table_privilege(:'cloud_role', 'quality_kills', 'DELETE') AS removes,
       pg_has_role(:'cloud_role', datdba, 'SET') AS may_act_as_owner,
       has_schema_privilege(:'cloud_role', 'public', 'CREATE') AS may_create,
       (SELECT bool_and(relrowsecurity) FROM pg_class
         WHERE relname IN ('quality_runs', 'quality_hits', 'quality_briefs', 'quality_mutations', 'quality_arid', 'quality_kills') AND relkind = 'r') AS rls
  FROM pg_database WHERE datname = current_database();
