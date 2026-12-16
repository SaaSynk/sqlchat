-- Apply after 001-tenant-reader.sql, including on existing evaluation databases.
BEGIN;

CREATE OR REPLACE VIEW fru_sqlchat.pulse_unit_scores WITH (security_barrier=true) AS
SELECT s.* FROM fru_reporting.pulse_unit_scores AS s
WHERE s.test_data IS TRUE
  AND s.tenant_id = (SELECT m.tenant_id FROM fru_sqlchat.reader_tenant AS m WHERE m.login_role = session_user);

CREATE OR REPLACE VIEW fru_sqlchat.pulse_kpi_scores WITH (security_barrier=true) AS
SELECT s.* FROM fru_reporting.pulse_kpi_scores AS s
WHERE s.test_data IS TRUE
  AND s.tenant_id = (SELECT m.tenant_id FROM fru_sqlchat.reader_tenant AS m WHERE m.login_role = session_user);

COMMIT;
