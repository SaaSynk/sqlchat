import assert from "node:assert/strict";
import { test } from "node:test";
import { reportingTemplates } from "../src/fru-query/reporting-templates.mjs";
import { createTemplateExecutor } from "../src/fru-query/template-executor.cjs";

const denied = { kind: "denied" };

function fixture(template, rows, signal = new AbortController().signal) {
  let executed = false;
  const run = createTemplateExecutor({
    catalog: [template],
    resolveTenant: async () => "tenant-a",
    authorize: async (request, action) => ({ kind: "executed", result: await action({ ...request, taskRef: null }, signal) }),
    execute: async () => {
      executed = true;
      return rows;
    },
  });
  return {
    executed: () => executed,
    run: () => run({ token: "token", templateId: template.id, params: template.params.map(() => "unit-a") }),
  };
}

const template = {
  id: "report",
  datasetId: "group-scores",
  sql: "SELECT score FROM reporting_fixture WHERE tenant_id = $1",
  params: [],
};

const operational = { classification: "non-personal", subject: "workflow", personLinked: false, columns: ["score"] };
const people = (verifyPeopleRelease) => ({ classification: "people-related", columns: ["score"], verifyPeopleRelease });
const proof = (counts) => ({ coverageComplete: true, inferenceSafe: true, minimumDistinctPeopleByRow: counts });

test("each shipped Pulse template releases only its scoped synthetic projection", async () => {
  for (const template of reportingTemplates) {
    assert.match(template.sql, /WHERE tenant_id = \$1 AND test_data IS TRUE/);
    const fields = Object.fromEntries(template.disclosure.columns.map((name) => [name, "fixture"]));
    const row = { ...fields, test_data: true, cases: 42, person_id: "private" };
    assert.deepEqual(await fixture(template, [row]).run(), { kind: "executed", result: [fields] });
    for (const invalidRow of [fields, { ...row, test_data: false }, { ...row, test_data: "true" }, { test_data: true }]) {
      assert.deepEqual(await fixture(template, [row, invalidRow]).run(), denied);
    }
  }
});

test("explicitly unlinked transactions and workflows can release a single activity", async () => {
  for (const subject of ["transaction", "workflow"]) {
    const query = fixture({ ...template, disclosure: { ...operational, subject } }, [{ score: 1 }]);
    assert.deepEqual(await query.run(), { kind: "executed", result: [{ score: 1 }] });
  }
});

test("missing classification and linked transactions deny before SQL", async () => {
  for (const disclosure of [
    undefined,
    { ...operational, classification: "unknown" },
    { ...operational, subject: "transaction", personLinked: true },
    { ...operational, personLinked: undefined },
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
  const disclosure = people(({ report, sourceRows, tenantId, datasetId, templateId, params, requestDigest }) => {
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
