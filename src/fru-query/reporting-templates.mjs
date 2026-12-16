const synthetic = (...columns) => Object.freeze({ classification: "synthetic", columns: Object.freeze(columns) });

export const reportingTemplates = Object.freeze([
  Object.freeze({
    id: "pulse-lowest-unit-scores",
    datasetId: "pulse-unit-scores",
    params: Object.freeze([]),
    disclosure: synthetic("source_id", "org_id", "unit_id", "score", "confidence", "run_id", "data_as_of", "engine_revision"),
    sql: `SELECT source_id, org_id, unit_id, score, confidence, run_id, data_as_of, engine_revision, test_data
          FROM fru_sqlchat.pulse_unit_scores
          WHERE tenant_id = $1 AND test_data IS TRUE AND score IS NOT NULL
          ORDER BY score, source_id, org_id, unit_id
          LIMIT 10`,
  }),
  Object.freeze({
    id: "pulse-unit-coverage",
    datasetId: "pulse-unit-scores",
    params: Object.freeze(["string"]),
    disclosure: synthetic("source_id", "org_id", "unit_id", "reporting_leaves", "total_leaves", "run_id", "data_as_of", "engine_revision"),
    sql: `SELECT source_id, org_id, unit_id, reporting_leaves, total_leaves, run_id, data_as_of, engine_revision, test_data
          FROM fru_sqlchat.pulse_unit_scores
          WHERE tenant_id = $1 AND test_data IS TRUE AND unit_id = $2
          ORDER BY source_id, org_id
          LIMIT 50`,
  }),
  Object.freeze({
    id: "pulse-stale-kpis",
    datasetId: "pulse-kpi-scores",
    params: Object.freeze([]),
    disclosure: synthetic("source_id", "org_id", "unit_id", "kpi_id", "status", "run_id", "engine_revision"),
    sql: `SELECT source_id, org_id, unit_id, kpi_id, status, run_id, engine_revision, test_data
          FROM fru_sqlchat.pulse_kpi_scores
          WHERE tenant_id = $1 AND test_data IS TRUE AND fresh IS FALSE
          ORDER BY source_id, org_id, unit_id, kpi_id
          LIMIT 50`,
  }),
]);
