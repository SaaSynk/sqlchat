-- Descriptive snapshot from fru-insite-publication/superset-delivery/
-- 001-current-pulse-scores.sql. This is not a runnable migration or reader grant.
CREATE VIEW fru_reporting.pulse_unit_scores AS
SELECT u.tenant_id, u.source_id, u.org_id, u.unit_id, u.parent_unit_id, u.unit_level,
       u.score, u.confidence, u.reporting_leaves, u.total_leaves, u.data_as_of,
       r.run_id, r.exported_at, r.as_of, r.engine_revision, r.test_data, r.omitted_future_observations
FROM fru_reporting.current_unit_score AS u;

CREATE VIEW fru_reporting.pulse_kpi_scores AS
SELECT k.tenant_id, k.source_id, k.org_id, k.unit_id, k.kpi_id,
       k.status, k.value, k.score, k.cases, k.fresh,
       r.run_id, r.exported_at, r.as_of, r.engine_revision, r.test_data, r.omitted_future_observations
FROM fru_reporting.current_kpi_score AS k;
