-- Run with psql -X -v ON_ERROR_STOP=1 as a disposable-cluster superuser.
-- Apply the reporting fixture and all reader migrations first.
BEGIN;
CREATE ROLE fru_test_reader_a LOGIN NOINHERIT;
CREATE ROLE fru_test_reader_b LOGIN NOINHERIT;
CREATE ROLE fru_test_reader_no_scope LOGIN NOINHERIT;
CREATE ROLE fru_test_reader_unknown LOGIN NOINHERIT;
INSERT INTO fru_sqlchat.reader_tenant VALUES
  ('fru_test_reader_a', 'tenant-a'),
  ('fru_test_reader_b', 'tenant-b'),
  ('fru_test_reader_no_scope', 'tenant-a');
INSERT INTO fru_sqlchat.reader_reporting_scope VALUES
  ('fru_test_reader_a', 'tenant-a', 'source', 'org'),
  ('fru_test_reader_a', 'tenant-a', 'source-2', 'org-2'),
  ('fru_test_reader_a', 'tenant-a', 'source-live', 'org-live'),
  ('fru_test_reader_b', 'tenant-b', 'source', 'org');

DO $$ BEGIN
  INSERT INTO fru_sqlchat.reader_reporting_scope VALUES ('fru_test_reader_a', 'tenant-b', 'source', 'org');
  RAISE EXCEPTION 'approved scope must belong to the login tenant';
EXCEPTION WHEN foreign_key_violation THEN
  NULL;
END $$;

GRANT USAGE ON SCHEMA fru_sqlchat TO fru_test_reader_a, fru_test_reader_b, fru_test_reader_no_scope, fru_test_reader_unknown;
GRANT SELECT ON fru_sqlchat.pulse_unit_scores, fru_sqlchat.pulse_kpi_scores
  TO fru_test_reader_a, fru_test_reader_b, fru_test_reader_no_scope, fru_test_reader_unknown;

INSERT INTO fru_reporting.current_score_revision
SELECT tenant_id, source_id, org_id, now(), run_id, now(), repeat('a', 40), test_data, 0, repeat('a', 64)
FROM (VALUES
  ('tenant-a', 'source', 'org', 'run-a', true),
  ('tenant-a', 'source-2', 'org-2', 'run-a-2', true),
  ('tenant-a', 'source-2', 'org', 'run-wrong-source', true),
  ('tenant-a', 'source', 'org-2', 'run-wrong-org', true),
  ('tenant-a', 'source-live', 'org-live', 'run-live', false),
  ('tenant-b', 'source', 'org', 'run-b', true)
) AS fixture(tenant_id, source_id, org_id, run_id, test_data);
INSERT INTO fru_reporting.current_unit_score
SELECT tenant_id, source_id, org_id, run_id, NULL, 0, 1, 1, 1, 1, now()
FROM fru_reporting.current_score_revision;
INSERT INTO fru_reporting.current_kpi_score
SELECT tenant_id, source_id, org_id, unit_id, 'kpi', 'scored', 1, 1, 1, true
FROM fru_reporting.current_unit_score;

SET SESSION AUTHORIZATION fru_test_reader_a;
DO $$ BEGIN
  IF (SELECT array_agg(run_id ORDER BY run_id) FROM fru_sqlchat.pulse_unit_scores)
    IS DISTINCT FROM ARRAY['run-a', 'run-a-2'] THEN RAISE EXCEPTION 'reader A unit isolation failed'; END IF;
  IF (SELECT array_agg(run_id ORDER BY run_id) FROM fru_sqlchat.pulse_kpi_scores)
    IS DISTINCT FROM ARRAY['run-a', 'run-a-2'] THEN RAISE EXCEPTION 'reader A KPI isolation failed'; END IF;
  IF has_schema_privilege(session_user, 'fru_reporting', 'USAGE')
    OR has_table_privilege(session_user, 'fru_sqlchat.reader_tenant', 'SELECT')
    OR has_table_privilege(session_user, 'fru_sqlchat.reader_reporting_scope', 'SELECT')
    OR has_table_privilege(session_user, 'fru_sqlchat.reader_reporting_scope', 'INSERT')
    OR has_table_privilege(session_user, 'fru_sqlchat.pulse_unit_scores', 'INSERT')
    THEN RAISE EXCEPTION 'reader A excessive privilege'; END IF;
END $$;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION fru_test_reader_b;
DO $$ BEGIN
  IF (SELECT array_agg(run_id ORDER BY run_id) FROM fru_sqlchat.pulse_unit_scores)
    IS DISTINCT FROM ARRAY['run-b'] THEN RAISE EXCEPTION 'reader B unit isolation failed'; END IF;
  IF (SELECT array_agg(run_id ORDER BY run_id) FROM fru_sqlchat.pulse_kpi_scores)
    IS DISTINCT FROM ARRAY['run-b'] THEN RAISE EXCEPTION 'reader B KPI isolation failed'; END IF;
END $$;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION fru_test_reader_no_scope;
DO $$ BEGIN
  IF EXISTS (SELECT FROM fru_sqlchat.pulse_unit_scores) OR EXISTS (SELECT FROM fru_sqlchat.pulse_kpi_scores)
    THEN RAISE EXCEPTION 'tenant mapping alone granted dataset rows'; END IF;
END $$;
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION fru_test_reader_unknown;
DO $$ BEGIN
  IF EXISTS (SELECT FROM fru_sqlchat.pulse_unit_scores) OR EXISTS (SELECT FROM fru_sqlchat.pulse_kpi_scores)
    THEN RAISE EXCEPTION 'unmapped reader leak'; END IF;
END $$;
RESET SESSION AUTHORIZATION;

DELETE FROM fru_sqlchat.reader_tenant WHERE login_role = 'fru_test_reader_a';
DO $$ BEGIN
  IF EXISTS (SELECT FROM fru_sqlchat.reader_reporting_scope WHERE login_role = 'fru_test_reader_a')
    THEN RAISE EXCEPTION 'removed login retained reporting scopes'; END IF;
END $$;
ROLLBACK;
