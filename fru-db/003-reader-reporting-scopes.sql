-- Apply after 002-synthetic-only.sql. Existing readers need explicit scopes.
BEGIN;

ALTER TABLE fru_sqlchat.reader_tenant ADD UNIQUE (login_role, tenant_id);
CREATE TABLE fru_sqlchat.reader_reporting_scope (
  login_role name NOT NULL,
  tenant_id text NOT NULL,
  source_id text NOT NULL CHECK (length(source_id) > 0),
  org_id text NOT NULL CHECK (length(org_id) > 0),
  PRIMARY KEY (login_role, tenant_id, source_id, org_id),
  FOREIGN KEY (login_role, tenant_id)
    REFERENCES fru_sqlchat.reader_tenant (login_role, tenant_id) ON DELETE CASCADE
);
REVOKE ALL ON fru_sqlchat.reader_reporting_scope FROM PUBLIC;

CREATE OR REPLACE VIEW fru_sqlchat.pulse_unit_scores WITH (security_barrier=true) AS
SELECT s.* FROM fru_reporting.pulse_unit_scores AS s
WHERE s.test_data IS TRUE AND EXISTS (
  SELECT FROM fru_sqlchat.reader_reporting_scope AS m
  WHERE m.login_role = session_user AND m.tenant_id = s.tenant_id
    AND m.source_id = s.source_id AND m.org_id = s.org_id
);

CREATE OR REPLACE VIEW fru_sqlchat.pulse_kpi_scores WITH (security_barrier=true) AS
SELECT s.* FROM fru_reporting.pulse_kpi_scores AS s
WHERE s.test_data IS TRUE AND EXISTS (
  SELECT FROM fru_sqlchat.reader_reporting_scope AS m
  WHERE m.login_role = session_user AND m.tenant_id = s.tenant_id
    AND m.source_id = s.source_id AND m.org_id = s.org_id
);

COMMIT;
