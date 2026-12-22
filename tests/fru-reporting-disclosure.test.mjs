import assert from "node:assert/strict";
import { test } from "node:test";
import { reportingTemplates } from "../src/fru-query/reporting-templates.mjs";
import { createTemplateExecutor, reportingRequestDigest } from "../src/fru-query/template-executor.cjs";

const denied = { kind: "denied" };
const scope = { sourceId: "publication-a", orgId: "org-a", snapshotId: "revision-a" };

function fixture(template, rows, signal = new AbortController().signal) {
  let executed = false;
  const run = createTemplateExecutor({
    catalog: [template],
    audience: "fru-sqlchat-query-v1:test-workspace",
    resolveTenant: async () => "tenant-a",
    authorize: async (request, action) => ({ kind: "executed", result: await action({ ...request, taskRef: request.taskRef ?? null }, signal) }),
    execute: async () => {
      executed = true;
      return rows;
    },
  });
  return {
    executed: () => executed,
    run: (overrides) => run({
      token: "token",
      templateId: template.id,
      params: template.params.map(() => "unit-a"),
      expectedPersonId: "user:operator",
      taskRef: "test-task",
      ...overrides,
    }),
  };
}

const template = {
  id: "report",
  datasetId: "group-scores",
  sql: "SELECT score FROM reporting_fixture WHERE tenant_id = $1 AND source_id = $2 AND org_id = $3 AND snapshot_id = $4",
  scope,
  params: [],
};

const binding = ({ requestDigest, reportDigest }) => ({ requestDigest, reportDigest, scopeConfirmed: true });
const operational = {
  classification: "non-personal",
  policyVersion: "operational-v1",
  subject: "workflow",
  personLinked: false,
  columns: ["score"],
  verifyNonPersonalRelease: (context) => ({
    ...binding(context),
    nonPersonal: context.report.length === 1 && context.report[0].score === 1
      && context.sourceRows[0].event === "uncrewed-landing",
  }),
};
const people = (verify) => ({
  classification: "people-related",
  policyVersion: "people-v1",
  columns: ["score"],
  verifyPeopleRelease: verify && (async (context, signal) => {
    const proof = await verify(context, signal);
    return proof && { ...binding(context), ...proof };
  }),
});
const proof = (counts) => ({ coverageComplete: true, inferenceSafe: true, minimumDistinctPeopleByRow: counts });

test("each shipped template releases only its scoped synthetic projection", async () => {
  for (const template of reportingTemplates) {
    if (template.person) assert.match(template.sql, /login = \$2[^]*WHERE co\.company_id = \$1 AND co\.made_up IS TRUE/);
    else assert.match(template.sql, /WHERE tenant_id = \$1 AND test_data IS TRUE/);
    const fields = Object.fromEntries(template.disclosure.columns.map((name) => [name, "fixture"]));
    const row = { ...fields, test_data: true, cases: 42, person_id: "private" };
    assert.deepEqual(await fixture(template, [row]).run(), { kind: "executed", result: [fields] });
    for (const invalidRow of [fields, { ...row, test_data: false }, { ...row, test_data: "true" }, { test_data: true }]) {
      assert.deepEqual(await fixture(template, [row, invalidRow]).run(), denied);
    }
  }
});

test("a question tells people and teams apart by id, never by name", () => {
  const open = reportingTemplates.find((item) => item.id === "workflow-open-cases");
  assert.match(open.sql, /SELECT DISTINCT x\.assignee, x\.team_id, coalesce\(p\.name/);
  for (const { id, sql } of reportingTemplates) assert.doesNotMatch(sql, /string_agg\(\s*DISTINCT[^,]*\b(name|label)\b/i, id);
});

test("explicitly unlinked transactions and workflows can release a single activity", async () => {
  for (const subject of ["transaction", "workflow"]) {
    const query = fixture({ ...template, disclosure: { ...operational, subject } }, [
      { score: 1, test_data: false, event: "uncrewed-landing" },
    ]);
    assert.deepEqual(await query.run(), { kind: "executed", result: [{ score: 1 }] });
  }
});

test("missing classification and linked transactions deny before SQL", async () => {
  for (const disclosure of [
    undefined,
    { ...operational, classification: "unknown" },
    { ...operational, subject: "transaction", personLinked: true },
    { ...operational, personLinked: undefined },
    { ...operational, policyVersion: undefined },
    { ...operational, verifyNonPersonalRelease: undefined },
    { ...people(() => proof([10])), policyVersion: undefined },
    people(undefined),
    { ...people(() => proof([10])), columns: ["denominator"] },
  ]) {
    const query = fixture({ ...template, disclosure }, [{ score: 1 }]);
    assert.deepEqual(await query.run(), denied);
    assert.equal(query.executed(), false);
  }
});

test("verified distinct-person evidence at ten allows the exact approved projection", async () => {
  const rows = [
    { score: 50, cases: 100, test_data: false },
    { score: 2, contributor_id: "private" },
  ];
  const disclosure = people(({ report, sourceRows, tenantId, datasetId, templateId, params, requestDigest, reportDigest,
    scope: verifiedScope, personId, audience, taskRef }) => {
    assert.deepEqual(verifiedScope, scope);
    assert.equal(personId, "user:operator");
    assert.equal(audience, "fru-sqlchat-query-v1:test-workspace");
    assert.equal(taskRef, "test-task");
    assert.match(reportDigest, /^[0-9a-f]{64}$/);
    assert.deepEqual(report, [{ score: 50 }, { score: 2 }]);
    assert.equal(Object.isFrozen(report), true);
    assert.equal(Object.isFrozen(report[0]), true);
    assert.equal(sourceRows, rows);
    assert.equal(tenantId, "tenant-a");
    assert.equal(datasetId, template.datasetId);
    assert.equal(templateId, template.id);
    assert.deepEqual(params, []);
    assert.match(requestDigest, /^[0-9a-f]{64}$/);
    return proof([10, 12]);
  });
  assert.deepEqual(await fixture({ ...template, disclosure }, rows).run(), { kind: "executed", result: [{ score: 50 }, { score: 2 }] });
});

test("small, unknown, or inferable releases are denied without partial rows or metadata", async () => {
  const rows = [
    { score: 204, cases: 100, distinct_people: 100 },
    { score: 181, cases: 99, distinct_people: 99 },
  ];
  for (const evidence of [
    undefined,
    proof([11, 9]),
    { ...proof([11, 10]), scopeConfirmed: false },
    { ...proof([11, 10]), reportDigest: "0".repeat(64) },
    { ...proof([11, 10]), requestDigest: "0".repeat(64) },
    proof([11, Infinity]),
    proof([11, NaN]),
    proof([11, 10.5]),
    proof([11, "10"]),
    proof([11]),
    proof([11, ,]),
    { ...proof([11, 10]), coverageComplete: false },
    // Both totals have ten or more people, yet comparing them could reveal one.
    { ...proof([11, 10]), inferenceSafe: false },
    { ...proof([11, 10]), inferenceSafe: "true" },
  ]) {
    assert.deepEqual(await fixture({ ...template, disclosure: people(() => evidence) }, rows).run(), denied);
  }
  assert.deepEqual(await fixture({ ...template, disclosure: people(() => undefined) }, []).run(), denied);
  assert.deepEqual(await fixture({ ...template, disclosure: people(() => proof([])) }, []).run(), denied);
});

test("verification failure or lease expiry withholds people-related results", async () => {
  const controller = new AbortController();
  const disclosure = people(async () => {
    controller.abort();
    return proof([10]);
  });
  assert.deepEqual(await fixture({ ...template, disclosure }, [{ score: 4 }], controller.signal).run(), denied);
  const failing = people(() => {
    throw new Error("private provenance error");
  });
  assert.deepEqual(await fixture({ ...template, disclosure: failing }, [{ score: 4 }]).run(), denied);
});

test("live activity with unknown scope, person or release evidence fails closed", async () => {
  const rows = [{ score: 1, test_data: false, event: "uncrewed-landing" }];
  const catalogEntry = { ...template, disclosure: operational };
  const unscoped = fixture({ ...catalogEntry, scope: undefined }, rows);
  assert.deepEqual(await unscoped.run(), denied);
  assert.equal(unscoped.executed(), false);
  const unbound = fixture(catalogEntry, rows);
  assert.deepEqual(await unbound.run({ expectedPersonId: undefined }), denied);
  assert.equal(unbound.executed(), false);
  assert.deepEqual(await fixture(catalogEntry, [{ ...rows[0], event: "unknown" }]).run(), denied);
  const wrongRelease = {
    ...operational,
    verifyNonPersonalRelease: (context) => ({
      ...binding(context), nonPersonal: true, reportDigest: "0".repeat(64),
    }),
  };
  assert.deepEqual(await fixture({ ...template, disclosure: wrongRelease }, rows).run(), denied);
});

test("ten observations from nine people fail and overlapping 10-person and 11-person totals stay private", async () => {
  // These test-only rows model repeated measurements of people in a live report.
  const observations = [1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((person) => ({
    person, value: 20 + person,
  }));
  const priorReleases = [];
  const disclosure = people(({ report, sourceRows }) => {
    const [row] = sourceRows;
    const population = new Set(row.contributor_ids);
    const inferenceSafe = priorReleases.every((prior) => {
      const added = [...population].filter((person) => !prior.has(person)).length;
      const removed = [...prior].filter((person) => !population.has(person)).length;
      // This fixture only evaluates nested cohorts. A release can reveal either difference.
      return (added === 0 || added >= 10) && (removed === 0 || removed >= 10);
    });
    if (population.size >= 10 && inferenceSafe) priorReleases.push(population);
    assert.equal(report[0].score, row.score);
    return { ...proof([population.size]), inferenceSafe };
  });
  const release = (maxPerson) => {
    const cohort = observations.filter(({ person }) => person <= maxPerson);
    const score = cohort.reduce((total, { value }) => total + value, 0);
    return fixture({ ...template, disclosure }, [{
      score, test_data: false, contributor_ids: cohort.map(({ person }) => person), cases: cohort.length,
    }]).run();
  };

  assert.deepEqual(await release(9), denied);
  assert.deepEqual(await release(10), { kind: "executed", result: [{ score: 276 }] });
  assert.deepEqual(await release(11), denied);
});

test("live grant digests are distinct across audience, person, reporting scope, filters and policy revision", () => {
  const entry = { ...template, disclosure: operational };
  const identity = { audience: "fru-sqlchat-query-v1:test-workspace", personId: "user:operator" };
  const digest = reportingRequestDigest("tenant-a", entry, [], identity);

  for (const [field, value] of Object.entries({
    sourceId: "publication-b", orgId: "org-b", snapshotId: "revision-b",
  })) {
    const otherScope = { ...scope, [field]: value };
    assert.notEqual(reportingRequestDigest("tenant-a", { ...entry, scope: otherScope }, [], identity), digest);
  }
  assert.notEqual(reportingRequestDigest("tenant-b", entry, [], identity), digest);
  assert.notEqual(reportingRequestDigest("tenant-a", entry, ["other"], identity), digest);
  assert.notEqual(reportingRequestDigest("tenant-a", entry, [], { ...identity, personId: "user:other" }), digest);
  assert.notEqual(reportingRequestDigest("tenant-a", entry, [], {
    ...identity, audience: "fru-sqlchat-query-v1:other-workspace",
  }), digest);
  assert.notEqual(reportingRequestDigest("tenant-a", {
    ...entry, disclosure: { ...operational, policyVersion: "operational-v2" },
  }, [], identity), digest);
});
