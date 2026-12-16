"use strict";

const minimumDistinctPeople = 10;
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
  const { classification, columns, verifyPeopleRelease } = item.disclosure ?? {};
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
  if (
    classification !== "synthetic" &&
    !(classification === "non-personal" && isOperational && personLinked === false) &&
    !(classification === "people-related" && typeof verifyPeopleRelease === "function")
  ) {
    return undefined;
  }
  return Object.freeze({ classification, columns: Object.freeze([...columns]), verifyPeopleRelease });
}

function valueForRelease(value) {
  if (value instanceof Date) return Date.prototype.toISOString.call(value);
  if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return value;
  throw new Error("Invalid reporting value");
}

async function disclose({ classification, columns, verifyPeopleRelease }, rows, context, signal) {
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

  if (classification === "people-related") {
    // A trusted, template-specific verifier must cover this exact report and its
    // overlapping releases. Each count is the minimum across all values and
    // groups disclosed by its row. A verifier can decline by returning no proof.
    const proof = await verifyPeopleRelease({ report: Object.freeze(report), sourceRows: rows, ...context }, signal);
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

module.exports = { disclosureFor, disclose };
