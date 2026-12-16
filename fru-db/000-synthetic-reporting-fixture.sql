BEGIN;

CREATE SCHEMA fru_reporting;
REVOKE ALL ON SCHEMA fru_reporting FROM PUBLIC;

CREATE TABLE fru_reporting.current_score_revision (
    tenant_id text NOT NULL,
    source_id text NOT NULL,
    org_id text NOT NULL,
    exported_at timestamptz NOT NULL,
    run_id text NOT NULL,
    as_of timestamptz NOT NULL CHECK (as_of >= exported_at),
    engine_revision text NOT NULL CHECK (engine_revision ~ '^[a-f0-9]{40}$'),
    test_data boolean NOT NULL CHECK (test_data IS TRUE),
    omitted_future_observations bigint NOT NULL CHECK (omitted_future_observations >= 0),
    content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
    PRIMARY KEY (tenant_id, source_id, org_id)
);

CREATE TABLE fru_reporting.current_unit_score (
    tenant_id text NOT NULL,
    source_id text NOT NULL,
    org_id text NOT NULL,
    unit_id text NOT NULL,
    parent_unit_id text,
    unit_level integer NOT NULL CHECK (unit_level >= 0),
    score double precision,
    confidence double precision CHECK (confidence BETWEEN 0 AND 1),
    reporting_leaves bigint NOT NULL CHECK (reporting_leaves >= 0),
    total_leaves bigint NOT NULL CHECK (total_leaves >= reporting_leaves),
    data_as_of timestamptz,
    PRIMARY KEY (tenant_id, source_id, org_id, unit_id),
    FOREIGN KEY (tenant_id, source_id, org_id)
        REFERENCES fru_reporting.current_score_revision (tenant_id, source_id, org_id)
);

CREATE TABLE fru_reporting.current_kpi_score (
    tenant_id text NOT NULL,
    source_id text NOT NULL,
    org_id text NOT NULL,
    unit_id text NOT NULL,
    kpi_id text NOT NULL,
    status text NOT NULL CHECK (status IN ('no_data', 'shown', 'too_small', 'collecting', 'dropped', 'scored')),
    value double precision,
    score double precision,
    cases double precision,
    fresh boolean,
    PRIMARY KEY (tenant_id, source_id, org_id, unit_id, kpi_id),
    FOREIGN KEY (tenant_id, source_id, org_id, unit_id)
        REFERENCES fru_reporting.current_unit_score (tenant_id, source_id, org_id, unit_id)
        ON DELETE CASCADE
);

CREATE VIEW fru_reporting.pulse_unit_scores AS
SELECT u.tenant_id, u.source_id, u.org_id, u.unit_id, u.parent_unit_id, u.unit_level,
       u.score, u.confidence, u.reporting_leaves, u.total_leaves, u.data_as_of,
       r.run_id, r.exported_at, r.as_of, r.engine_revision, r.test_data, r.omitted_future_observations
FROM fru_reporting.current_unit_score AS u
JOIN fru_reporting.current_score_revision AS r USING (tenant_id, source_id, org_id);

CREATE VIEW fru_reporting.pulse_kpi_scores AS
SELECT k.tenant_id, k.source_id, k.org_id, k.unit_id, k.kpi_id,
       k.status, k.value, k.score, k.cases, k.fresh,
       r.run_id, r.exported_at, r.as_of, r.engine_revision, r.test_data, r.omitted_future_observations
FROM fru_reporting.current_kpi_score AS k
JOIN fru_reporting.current_score_revision AS r USING (tenant_id, source_id, org_id);

REVOKE ALL ON ALL TABLES IN SCHEMA fru_reporting FROM PUBLIC;

COMMIT;
