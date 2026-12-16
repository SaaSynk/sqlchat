-- Apply as a trusted migration owner after 001-current-pulse-scores.sql.
-- Synthetic staging only. Reader roles must be distinct LOGIN roles, never members
-- of owner/writer/other tenant roles, and must not be superusers or BYPASSRLS.
BEGIN;
CREATE SCHEMA fru_sqlchat;
REVOKE ALL ON SCHEMA fru_sqlchat FROM PUBLIC;
CREATE TABLE fru_sqlchat.reader_tenant (
  login_role name PRIMARY KEY,
  tenant_id text NOT NULL CHECK (length(tenant_id) > 0)
);
REVOKE ALL ON fru_sqlchat.reader_tenant FROM PUBLIC;
-- View owner must own or have SELECT on the upstream views and mapping table.
-- session_user binds the mapping to the authenticated database login; it cannot
-- be supplied by SQL or by a model. Unmapped login sees zero rows.
CREATE VIEW fru_sqlchat.pulse_unit_scores WITH (security_barrier=true) AS
SELECT s.* FROM fru_reporting.pulse_unit_scores AS s
WHERE s.tenant_id = (SELECT m.tenant_id FROM fru_sqlchat.reader_tenant AS m WHERE m.login_role = session_user);
CREATE VIEW fru_sqlchat.pulse_kpi_scores WITH (security_barrier=true) AS
SELECT s.* FROM fru_reporting.pulse_kpi_scores AS s
WHERE s.tenant_id = (SELECT m.tenant_id FROM fru_sqlchat.reader_tenant AS m WHERE m.login_role = session_user);
REVOKE ALL ON ALL TABLES IN SCHEMA fru_sqlchat FROM PUBLIC;
COMMIT;
