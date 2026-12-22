const synthetic = (...columns) => Object.freeze({ classification: "synthetic", columns: Object.freeze(columns) });

// Questions about FRU workflows, read from the fru_reporting copy of Pneumatic. "person: true" makes the server
// pass the signed person as $2, after the company; it can't be sent as a parameter. person_links says who that is
// in Pneumatic, person_cases says which cases they may see, and the company's own login limits every table.
// Names are for display only. People and teams are told apart by id, so two people with one name are both listed.
const cases = `FROM public.companies co
          JOIN public.person_links l ON l.company_id = co.company_id AND l.login = $2
          JOIN public.person_cases v ON v.company_id = co.company_id AND v.person_id = l.person_id
          JOIN public.workflows w ON w.company_id = co.company_id AND w.workflow_id = v.workflow_id`;
const answer = (meaning, column) => `(SELECT string_agg(DISTINCT a.${column}, ', ') FROM public.answers a
            WHERE a.company_id = co.company_id AND a.workflow_id = w.workflow_id AND a.meaning = '${meaning}')`;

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
  Object.freeze({
    id: "workflow-open-cases",
    datasetId: "fru-workflows",
    person: true,
    params: Object.freeze([]),
    disclosure: synthetic("case_id", "case_name", "kind", "status", "started_at", "step", "waiting_for", "waiting_since", "data_as_of"),
    sql: `SELECT w.workflow_id AS case_id, w.name AS case_name, w.kind, w.status, w.started_at, s.name AS step,
            (SELECT string_agg(h.label, ', ' ORDER BY h.label, h.assignee, h.team_id) FROM (
              SELECT DISTINCT x.assignee, x.team_id, coalesce(p.name, t.name, 'Someone no longer listed') AS label FROM public.step_assignments x
              LEFT JOIN public.people p ON p.company_id = co.company_id AND p.person_id = x.assignee
              LEFT JOIN public.teams t ON t.company_id = co.company_id AND t.team_id = x.team_id
              WHERE x.company_id = co.company_id AND x.step_id = s.step_id AND x.status = 'waiting') h) AS waiting_for,
            s.started_at AS waiting_since, co.copied_at AS data_as_of, co.made_up AS test_data
          ${cases}
          LEFT JOIN public.steps s ON s.company_id = co.company_id AND s.workflow_id = w.workflow_id AND s.status IN ('waiting', 'on_hold')
          WHERE co.company_id = $1 AND co.made_up IS TRUE AND w.status IN ('running', 'on_hold')
          ORDER BY w.started_at, w.workflow_id, s.step_number
          LIMIT 50`,
  }),
  Object.freeze({
    id: "workflow-case-facts",
    datasetId: "fru-workflows",
    person: true,
    params: Object.freeze(["string"]),
    disclosure: synthetic(
      "case_id",
      "case_name",
      "kind",
      "status",
      "started_at",
      "finished_at",
      "started_by",
      "amount",
      "currency",
      "decision",
      "place",
      "reference",
      "data_as_of"
    ),
    sql: `SELECT w.workflow_id AS case_id, w.name AS case_name, w.kind, w.status, w.started_at, w.finished_at,
            (SELECT p.name FROM public.people p WHERE p.company_id = co.company_id AND p.person_id = w.started_by_id) AS started_by,
            (SELECT a.value_number::float8 FROM public.answers a WHERE a.company_id = co.company_id AND a.workflow_id = w.workflow_id
              AND a.meaning = 'amount' ORDER BY a.answer_id LIMIT 1) AS amount,
            ${answer("amount", "currency")} AS currency, ${answer("decision", "value_text")} AS decision,
            ${answer("place", "value_text")} AS place, ${answer("reference", "value_text")} AS reference,
            co.copied_at AS data_as_of, co.made_up AS test_data
          ${cases}
          WHERE co.company_id = $1 AND co.made_up IS TRUE AND w.workflow_id = $3
          LIMIT 1`,
  }),
]);
