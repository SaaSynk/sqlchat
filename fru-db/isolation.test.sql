-- Run with psql -X -v ON_ERROR_STOP=1 as a disposable-cluster superuser.
-- Requires both upstream and 001-tenant-reader migrations applied first.
BEGIN;
CREATE ROLE fru_test_reader_a LOGIN NOINHERIT;
CREATE ROLE fru_test_reader_b LOGIN NOINHERIT;
CREATE ROLE fru_test_reader_unknown LOGIN NOINHERIT;
INSERT INTO fru_sqlchat.reader_tenant VALUES ('fru_test_reader_a', 'tenant-a'), ('fru_test_reader_b', 'tenant-b');
GRANT USAGE ON SCHEMA fru_sqlchat TO fru_test_reader_a, fru_test_reader_b, fru_test_reader_unknown;
GRANT SELECT ON fru_sqlchat.pulse_unit_scores, fru_sqlchat.pulse_kpi_scores TO fru_test_reader_a, fru_test_reader_b, fru_test_reader_unknown;
INSERT INTO fru_reporting.current_score_revision VALUES
('tenant-a','source','org',now(),'run-a',now(),repeat('a',40),true,0,repeat('a',64)),
('tenant-b','source','org',now(),'run-b',now(),repeat('b',40),true,0,repeat('b',64));
INSERT INTO fru_reporting.current_unit_score VALUES
('tenant-a','source','org','unit-a',NULL,0,1,1,1,1,now()),
('tenant-b','source','org','unit-b',NULL,0,1,1,1,1,now());
INSERT INTO fru_reporting.current_kpi_score VALUES
('tenant-a','source','org','unit-a','kpi-a','scored',1,1,1,true),
('tenant-b','source','org','unit-b','kpi-b','scored',1,1,1,true);
SET SESSION AUTHORIZATION fru_test_reader_a;
DO $$ BEGIN
 IF (SELECT count(*) FROM fru_sqlchat.pulse_unit_scores) <> 1 OR EXISTS (SELECT FROM fru_sqlchat.pulse_unit_scores WHERE tenant_id <> 'tenant-a') THEN RAISE EXCEPTION 'reader A unit leak'; END IF;
 IF (SELECT count(*) FROM fru_sqlchat.pulse_kpi_scores) <> 1 OR EXISTS (SELECT FROM fru_sqlchat.pulse_kpi_scores WHERE tenant_id <> 'tenant-a') THEN RAISE EXCEPTION 'reader A KPI leak'; END IF;
 IF has_table_privilege(session_user, (SELECT c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'fru_reporting' AND c.relname = 'current_unit_score'), 'SELECT') OR has_table_privilege(session_user, (SELECT c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'fru_sqlchat' AND c.relname = 'reader_tenant'), 'SELECT') OR has_table_privilege(session_user, 'fru_sqlchat.pulse_unit_scores', 'INSERT') THEN RAISE EXCEPTION 'reader A excessive privilege'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION fru_test_reader_b;
DO $$ BEGIN
 IF (SELECT count(*) FROM fru_sqlchat.pulse_unit_scores) <> 1 OR EXISTS (SELECT FROM fru_sqlchat.pulse_unit_scores WHERE tenant_id <> 'tenant-b') THEN RAISE EXCEPTION 'reader B unit leak'; END IF;
 IF (SELECT count(*) FROM fru_sqlchat.pulse_kpi_scores) <> 1 OR EXISTS (SELECT FROM fru_sqlchat.pulse_kpi_scores WHERE tenant_id <> 'tenant-b') THEN RAISE EXCEPTION 'reader B KPI leak'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION fru_test_reader_unknown;
DO $$ BEGIN
 IF EXISTS (SELECT FROM fru_sqlchat.pulse_unit_scores) OR EXISTS (SELECT FROM fru_sqlchat.pulse_kpi_scores) THEN RAISE EXCEPTION 'unmapped reader leak'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
