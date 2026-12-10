DO $$
DECLARE
  owner text;
BEGIN
  SELECT pg_get_userbyid(datdba) INTO owner FROM pg_database WHERE datname = current_database();
  IF current_database() <> 'storytree-quality' THEN
    RAISE EXCEPTION 'connected to %, not storytree-quality: connect to the review ledger''s database and run this again', current_database();
  END IF;
  BEGIN
    EXECUTE format('SET ROLE %I', owner);
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE EXCEPTION '% may not act as %, the role that owns storytree-quality: sign in as an account that may and run this again', session_user, owner;
  END;
END
$$;

GRANT CONNECT ON DATABASE "storytree-quality" TO ci_plan_read;
GRANT USAGE ON SCHEMA public TO ci_plan_read;
GRANT SELECT (id, project, change, slice, check_id, file, line, found, answer, accepted) ON quality_hits TO ci_plan_read;
GRANT SELECT (project, change, taken_at) ON quality_briefs TO ci_plan_read;

ALTER TABLE quality_hits ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_briefs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ci_plan_read ON quality_hits;
CREATE POLICY ci_plan_read ON quality_hits FOR SELECT TO ci_plan_read
  USING (project = 'storytree');
DROP POLICY IF EXISTS ci_plan_read ON quality_briefs;
CREATE POLICY ci_plan_read ON quality_briefs FOR SELECT TO ci_plan_read
  USING (project = 'storytree');

RESET ROLE;

SELECT has_database_privilege('ci_plan_read', 'storytree-quality', 'CONNECT') AS may_connect,
       has_column_privilege('ci_plan_read', 'quality_hits', 'found', 'SELECT')
         AND has_column_privilege('ci_plan_read', 'quality_briefs', 'taken_at', 'SELECT') AS reads,
       has_table_privilege('ci_plan_read', 'quality_hits', 'INSERT, UPDATE, DELETE')
         OR has_table_privilege('ci_plan_read', 'quality_briefs', 'INSERT, UPDATE, DELETE') AS writes,
       has_column_privilege('ci_plan_read', 'quality_hits', 'reason', 'SELECT')
         OR has_column_privilege('ci_plan_read', 'quality_briefs', 'brief', 'SELECT') AS may_read_more,
       pg_has_role('ci_plan_read', datdba, 'SET') AS may_act_as_owner,
       has_schema_privilege('ci_plan_read', 'public', 'CREATE') AS may_create,
       (SELECT bool_and(relrowsecurity) FROM pg_class WHERE relname IN ('quality_hits', 'quality_briefs') AND relkind = 'r') AS rls
  FROM pg_database WHERE datname = current_database();
