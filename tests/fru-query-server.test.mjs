import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createPostgresExecutor } from "../src/fru-query/postgres.mjs";
import { reportingTemplates } from "../src/fru-query/reporting-templates.mjs";
import { startSqlQueryServer } from "../src/fru-query/server.mjs";

test("trusted startup without a grant authority always returns a denial", async () => {
  const gateway = await startSqlQueryServer();
  const tool = gateway.bind({ token: "access-token", tenantId: "tenant-a", taskRef: "agent-task" });
  const query = { templateId: "pulse-lowest-unit-scores", params: [] };
  assert.deepEqual(await tool.execute(query), { kind: "denied" });
  await assert.rejects(tool.execute({ ...query, tenantId: "tenant-b" }), TypeError);
  await assert.rejects(tool.execute({ ...query, token: "new-token" }), TypeError);
});

test("execution selects the authorized tenant login and binds the tenant and model values separately", async () => {
  const calls = [];
  class Client extends EventEmitter {
    constructor(options) { super(); calls.push(options); }
    async connect() { calls.push("connect"); }
    async query(statement) { calls.push(statement); return { rows: [{ unit_id: "unit-a" }] }; }
    async end() { calls.push("end"); }
  }
  const a = { tenantId: "tenant-a", host: "reporting.internal", database: "reporting", user: "reader_a", password: "test-only" };
  const b = { ...a, tenantId: "tenant-b", user: "reader_b" };
  assert.throws(() => createPostgresExecutor(Client, [a, { ...b, user: a.user }]), TypeError);
  const execute = createPostgresExecutor(Client, [a, b]);
  const template = reportingTemplates.find(({ id }) => id === "pulse-unit-coverage");
  const params = ["a unit's ID"];
  const signal = new AbortController().signal;
  assert.deepEqual(await execute({ tenantId: "tenant-b", sql: template.sql, params }, signal), [{ unit_id: "unit-a" }]);
  assert.equal(calls[0].user, b.user);
  assert.equal(calls[0].ssl.rejectUnauthorized, true);
  const verify = calls[0].ssl.checkServerIdentity;
  assert.equal(verify("localhost", { subjectaltname: "DNS:reporting.internal" }), undefined);
  assert.equal(verify("localhost", { subjectaltname: "DNS:localhost" }).code, "ERR_TLS_CERT_ALTNAME_INVALID");
  assert.deepEqual(calls.slice(1), ["connect", "BEGIN READ ONLY", { text: template.sql, values: ["tenant-b", ...params] }, "COMMIT", "end"]);
  await assert.rejects(execute({ tenantId: "tenant-x", sql: template.sql, params }, signal), /unavailable/);
  assert.equal(calls.length, 6);
});

test("authorization lease expiry closes the connection and discards in-flight rows", async () => {
  const controller = new AbortController();
  const calls = [];
  class Client extends EventEmitter {
    async connect() {}
    async query(statement) {
      calls.push(typeof statement === "string" ? statement : "template");
      if (typeof statement === "object") controller.abort();
      return { rows: [{ unit_id: "unit-a" }] };
    }
    async end() { calls.push("end"); }
  }
  const execute = createPostgresExecutor(Client, [{ tenantId: "tenant-a", host: "reporting.internal", database: "reporting", user: "reader_a", password: "test-only" }]);
  await assert.rejects(execute({ tenantId: "tenant-a", sql: reportingTemplates[0].sql, params: [] }, controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, ["BEGIN READ ONLY", "template", "end"]);
});

test("authorization expiry during disconnect prevents delivery of completed query rows", async () => {
  const controller = new AbortController();
  let forceClosed = false;
  class Client extends EventEmitter {
    connection = { stream: { destroy() { forceClosed = true; } } };
    async connect() {}
    async query() { return { rows: [{ unit_id: "unit-a" }] }; }
    async end() { controller.abort(); assert.equal(forceClosed, true); }
  }
  const execute = createPostgresExecutor(Client, [{ tenantId: "tenant-a", host: "reporting.internal", database: "reporting", user: "reader_a", password: "test-only" }]);
  await assert.rejects(execute({ tenantId: "tenant-a", sql: reportingTemplates[0].sql, params: [] }, controller.signal), { name: "AbortError" });
});

test("expiry during connection setup closes once setup completes and runs no query", async () => {
  const controller = new AbortController();
  const calls = [];
  class Client extends EventEmitter {
    connection = { stream: { destroy: () => {
      calls.push("destroy");
      this.emit("socket-closed");
    } } };
    async connect() {
      calls.push("connect-start");
      controller.abort();
      await Promise.resolve();
      calls.push("connect-end");
    }
    async query() { assert.fail("expired connection must never run a query"); }
    async end() {
      calls.push("end");
      await new Promise((resolve) => this.once("socket-closed", resolve));
    }
  }
  const execute = createPostgresExecutor(Client, [{ tenantId: "tenant-a", host: "reporting.internal", database: "reporting", user: "reader_a", password: "test-only" }]);
  await assert.rejects(execute({ tenantId: "tenant-a", sql: reportingTemplates[0].sql, params: [] }, controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, ["connect-start", "connect-end", "end", "destroy"]);
});

test("live SQL requires the exact authorized tenant, person, source and organization reader", async () => {
  const clients = [];
  class Client extends EventEmitter {
    constructor(options) {
      super();
      clients.push({ options, queries: [] });
    }
    async connect() {}
    async query(statement) {
      clients.at(-1).queries.push(statement);
      return { rows: [{ activity_count: 1 }] };
    }
    async end() {}
  }
  const reader = {
    tenantId: "tenant-a", host: "reporting.internal", database: "reporting", user: "reader_a", password: "test-only",
  };
  const liveReader = { ...reader, user: "live_reader_a", personId: "user:a", sourceId: "source-a", orgId: "org-a" };
  const execute = createPostgresExecutor(Client, [reader], [liveReader]);
  const query = {
    tenantId: "tenant-a",
    sql: "SELECT activity_count FROM approved WHERE tenant_id = $1 AND source_id = $2 AND org_id = $3 AND snapshot_id = $4 AND period = $5",
    params: ["period-a"],
    liveScope: { personId: "user:a", sourceId: "source-a", orgId: "org-a", snapshotId: "snapshot-a" },
  };
  const signal = new AbortController().signal;
  assert.deepEqual(await execute(query, signal), [{ activity_count: 1 }]);
  assert.equal(clients[0].options.user, "live_reader_a");
  assert.deepEqual(clients[0].queries, [
    "BEGIN READ ONLY",
    { text: query.sql, values: ["tenant-a", "source-a", "org-a", "snapshot-a", "period-a"] },
    "COMMIT",
  ]);

  await assert.rejects(execute({ ...query, tenantId: "tenant-b" }, signal), /unavailable/);
  for (const [field, value] of Object.entries({
    personId: "user:b", sourceId: "source-b", orgId: "org-b",
  })) {
    await assert.rejects(execute({ ...query, liveScope: { ...query.liveScope, [field]: value } }, signal), /unavailable/);
  }
  assert.equal(clients.length, 1);
});
