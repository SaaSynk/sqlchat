import { test } from "node:test";
import assert from "node:assert/strict";
import { createQueryTool } from "../src/fru-agent/query-tool.mjs";

test("only forwards a template and typed parameters to the required gateway", async () => {
  assert.throws(() => createQueryTool(), TypeError);
  const calls = [];
  const tool = createQueryTool({ execute: async (query) => { calls.push(query); return { rows: [] }; } });
  assert.deepEqual(await tool.execute({ templateId: "pulse-unit", params: [1, "x", true] }), { rows: [] });
  for (const input of [null, {}, { templateId: "pulse", params: [], sql: "DROP TABLE x" }, { templateId: "pulse", params: [], tenant: "other" }, { templateId: "../secret", params: [] }, { templateId: "pulse", params: [NaN] }, { templateId: "pulse", params: [{}] }, { templateId: "pulse", params: new Array(1) }]) {
    await assert.rejects(tool.execute(input), TypeError);
  }
  assert.equal(calls.length, 1);
});

test("propagates gateway denial without manufacturing an answer", async () => {
  const tool = createQueryTool({ execute: async () => { throw new Error("denied"); } });
  await assert.rejects(tool.execute({ templateId: "pulse", params: [] }), /denied/);
});
