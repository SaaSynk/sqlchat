"use strict";

const { createHash } = require("node:crypto");
const minimumDistinctPeople = 10;
const reportingId = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const privateColumns = new Set([
  "test_data",
  "constructor",
  "person_id",
  "contributor_id",
  "contributor_ids",
  "distinct_people",
  "minimum_distinct_people",
]);
const privatePeopleColumns = new Set(["cases", "numerator", "denominator", "num", "den"]);

function disclosureFor(item) {
  const { classification, columns, policyVersion, verifyNonPersonalRelease, verifyPeopleRelease } = item.disclosure ?? {};
  if (
    !Array.isArray(columns) ||
    !columns.length ||
    new Set(columns).size !== columns.length ||
    [...columns].some(
      (name) =>
        typeof name !== "string" ||
        !/^[a-z][a-z0-9_]*$/.test(name) ||
        privateColumns.has(name) ||
        (classification === "people-related" && privatePeopleColumns.has(name))
    )
  ) {
    return undefined;
  }
  const { subject, personLinked } = item.disclosure;
  const isOperational = subject === "transaction" || subject === "workflow";
  const { sourceId, orgId, snapshotId } = item.scope ?? {};
  if (
    classification !== "synthetic" &&
    (![sourceId, orgId, snapshotId, policyVersion].every(reportingId) ||
      (!(classification === "non-personal" && isOperational && personLinked === false && typeof verifyNonPersonalRelease === "function") &&
        !(classification === "people-related" && typeof verifyPeopleRelease === "function")))
  ) {
    return undefined;
  }
  const scope = classification === "synthetic" ? undefined : Object.freeze({ sourceId, orgId, snapshotId });
  return Object.freeze({
    classification,
    columns: Object.freeze([...columns]),
    scope,
    policyVersion,
    subject,
    verifyNonPersonalRelease,
    verifyPeopleRelease,
  });
}

function valueForRelease(value) {
  if (value instanceof Date) return Date.prototype.toISOString.call(value);
  if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return value;
  throw new Error("Invalid reporting value");
}

async function disclose({ classification, columns, verifyNonPersonalRelease, verifyPeopleRelease }, rows, context, signal) {
  if (!Array.isArray(rows)) throw new Error("Invalid reporting result");
  const report = [];
  for (const row of rows) {
    if (
      !row ||
      typeof row !== "object" ||
      Array.isArray(row) ||
      (classification === "synthetic" && Object.getOwnPropertyDescriptor(row, "test_data")?.value !== true)
    ) {
      throw new Error("Reporting disclosure denied");
    }
    const visible = {};
    for (const column of columns) {
      const descriptor = Object.getOwnPropertyDescriptor(row, column);
      if (!descriptor || !Object.hasOwn(descriptor, "value")) throw new Error("Invalid reporting result");
      visible[column] = valueForRelease(descriptor.value);
    }
    report.push(Object.freeze(visible));
  }

  if (classification !== "synthetic") {
    // An empty people report can disclose the absence of a group without
    // supplying any releasable cohort. Give it the usual denial response.
    if (classification === "people-related" && report.length === 0) throw new Error("Reporting disclosure denied");

    // Bind trusted evidence to the exact request and projected output. Overlap
    // and other releases can expose a person even when every individual answer
    // passes its cohort threshold. The deployment verifier owns that assessment.
    const reportDigest = createHash("sha256").update(JSON.stringify(report)).digest("hex");
    const verify = classification === "people-related" ? verifyPeopleRelease : verifyNonPersonalRelease;
    const proof = await verify({ ...context, report: Object.freeze(report), sourceRows: rows, reportDigest }, signal);
    if (
      !proof ||
      Object.getOwnPropertyDescriptor(proof, "requestDigest")?.value !== context.requestDigest ||
      Object.getOwnPropertyDescriptor(proof, "reportDigest")?.value !== reportDigest ||
      Object.getOwnPropertyDescriptor(proof, "scopeConfirmed")?.value !== true
    ) {
      throw new Error("Reporting disclosure denied");
    }
    if (classification === "non-personal") {
      // This certifies the content and context are non-linkable, not merely
      // that the template was labeled as an operational source.
      if (Object.getOwnPropertyDescriptor(proof, "nonPersonal")?.value !== true) throw new Error("Reporting disclosure denied");
      signal.throwIfAborted();
      return report;
    }

    // Each count is the minimum across all values and groups disclosed by a row.
    const counts = proof && Object.getOwnPropertyDescriptor(proof, "minimumDistinctPeopleByRow")?.value;
    if (
      !Array.isArray(counts) ||
      counts.length !== report.length ||
      Object.getOwnPropertyDescriptor(proof, "coverageComplete")?.value !== true ||
      Object.getOwnPropertyDescriptor(proof, "inferenceSafe")?.value !== true
    ) {
      throw new Error("Reporting disclosure denied");
    }
    for (let i = 0; i < report.length; i++) {
      const count = Object.getOwnPropertyDescriptor(counts, String(i))?.value;
      if (!Number.isSafeInteger(count) || count < minimumDistinctPeople) throw new Error("Reporting disclosure denied");
    }
  }
  signal.throwIfAborted();
  return report;
}

module.exports = { disclosureFor, disclose, reportingId };
