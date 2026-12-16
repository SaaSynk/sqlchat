import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createQueryTool } from "../src/fru-agent/query-tool.mjs";
import { createSqlQueryRoute } from "../src/fru-query/http-route.mjs";
import { createReplayGuard, queryHttp } from "../src/fru-query/http-startup.mjs";
import { reportingTemplates } from "../src/fru-query/reporting-templates.mjs";
import { createTemplateExecutor } from "../src/fru-query/template-executor.cjs";

const secret = randomBytes(32);
const audience = "fru-sqlchat-query-v1:test";
const path = "/api/fru/query";
const token = "keycloak.access.token";
const input = { templateId: "pulse-lowest-unit-scores", params: [] };
const json = JSON.stringify(input);
const digest = (value) => createHash("sha256").update(value).digest("hex");

function proof(body, replacements = {}) {
  const issuedAt = Date.now();
  const payload = [
    audience,
    "POST",
    path,
    issuedAt,
    issuedAt + 10_000,
    randomBytes(16).toString("base64url"),
    "tenant-a",
    "task-opaque",
    "user:human-a",
    digest(token),
    digest(body),
  ];
  for (const [index, value] of Object.entries(replacements)) payload[index] = value;
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return encoded + "." + createHmac("sha256", secret).update(encoded).digest("base64url");
}

function request(body = json, signed = proof(body), overrides = {}) {
  return Object.assign(Readable.from([Buffer.from(body)]), {
    method: "POST",
    url: path,
    headers: { authorization: "Bearer " + token, "content-type": "application/json", "x-fru-query-context": signed },
    ...overrides,
  });
}

function response() {
  return {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("private SQL route hands only authenticated exact claims to the query gateway", async () => {
  const seen = [];
  const gateway = {
    bind(claims) {
      seen.push(claims);
      return createQueryTool({
        async execute(request) {
          seen.push(request);
          return { kind: "executed", result: [{ score: 2 }] };
        },
      });
    },
  };
  const route = createSqlQueryRoute({ gateway, audience, secret, spendNonce: () => true });
  const signed = proof(json);
  const validRequest = request(json, signed);
  validRequest.headers["x-tenant-id"] = "caller-tenant";
  validRequest.headers["x-task-ref"] = "caller-task";
  validRequest.headers["x-subject"] = "user:caller";
  const valid = await route(validRequest, response());
  assert.equal(valid.code, 200);
  assert.equal(valid.headers["Cache-Control"], "no-store");
  assert.deepEqual(valid.body, { kind: "executed", result: [{ score: 2 }] });
  assert.deepEqual(seen, [{ token, tenantId: "tenant-a", taskRef: "task-opaque", expectedPersonId: "user:human-a" }, input]);

  const replacedToken = request(json, signed);
  replacedToken.headers.authorization = "Bearer other.token";
  const missingProof = request(json, signed);
  delete missingProof.headers["x-fru-query-context"];
  for (const bad of [
    request(json, signed.slice(1)),
    request(json + " ", signed),
    request(json, proof(json, { 0: "fru-sqlchat-query-v1:other" })),
    request(json, proof(json, { 1: "GET" })),
    request(json, proof(json, { 2: "/api/connection/execute" })),
    request(json, proof(json, { 3: Date.now() - 10_001, 4: Date.now() - 1 })),
    request(json, proof(json, { 4: Date.now() + 20_000 })),
    request(json, proof(json, { 8: "agent:wrong-type" })),
    replacedToken,
    missingProof,
  ])
    assert.equal((await route(bad, response())).code, 403);
  assert.equal((await route(request(json, signed, { url: path + "?tenantId=caller" }), response())).code, 404);
  assert.equal((await route(request(json, signed, { method: "GET" }), response())).code, 405);
  assert.equal((await route(request("{", proof("{")), response())).code, 400);
  const oversized = " ".repeat(256 * 1024 + 1);
  assert.equal((await route(request(oversized), response())).code, 413);
  assert.equal(seen.length, 2);
  const withExtraSelectors = JSON.stringify({ ...input, tenantId: "caller", taskRef: "caller", token: "caller" });
  assert.equal((await route(request(withExtraSelectors), response())).code, 400);
  assert.equal(seen.length, 3);
});

test("duplicate signed context cannot enter the query gate from another SQLite connection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sqlchat-nonce-"));
  const file = join(dir, "authority.sqlite");
  const first = new DatabaseSync(file);
  const second = new DatabaseSync(file);
  try {
    let gatewayCalls = 0;
    const gateway = {
      bind() {
        gatewayCalls++;
        return { execute: async () => ({ kind: "denied" }) };
      },
    };
    const signOnce = proof(json);
    for (const db of [first, second]) {
      const route = createSqlQueryRoute({ gateway, audience, secret, spendNonce: createReplayGuard(db) });
      assert.equal((await route(request(json, signOnce), response())).code, 403);
    }
    assert.equal(gatewayCalls, 1);
    assert.equal(first.prepare("SELECT count(*) AS size FROM sqlchat_ingress_nonce").get().size, 1);
    first.exec("UPDATE sqlchat_ingress_nonce SET expires_at = 0");
    const spend = createReplayGuard(second);
    assert.equal(spend("expired", 0), false);
    assert.equal(spend("new-nonce", Date.now() + 1000), true);
    assert.equal(first.prepare("SELECT nonce FROM sqlchat_ingress_nonce").get().nonce, "new-nonce");
  } finally {
    first.close();
    second.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the private route only releases the approved projection and withholds mixed synthetic and live rows", async () => {
  const template = reportingTemplates.find(({ id }) => id === input.templateId);
  const fields = {
    source_id: "synthetic",
    org_id: "org-a",
    unit_id: "unit-a",
    score: 2,
    confidence: 1,
    run_id: "revision-1",
    data_as_of: "2026-12-16T00:00:00.000Z",
    engine_revision: "a".repeat(40),
  };
  const synthetic = { ...fields, test_data: true, person_id: "internal-id", cases: 17 };
  let rows = [synthetic];
  const gateway = {
    bind({ tenantId, ...claims }) {
      const run = createTemplateExecutor({
        catalog: [template],
        resolveTenant: () => tenantId,
        authorize: async (req, action) => ({ kind: "executed", result: await action(req, new AbortController().signal) }),
        execute: async () => rows,
      });
      return createQueryTool({ execute: (query) => run({ ...claims, ...query }) });
    },
  };
  const route = createSqlQueryRoute({ gateway, audience, secret, spendNonce: () => true });
  const approved = await route(request(), response());
  assert.equal(approved.code, 200);
  assert.deepEqual(approved.body, { kind: "executed", result: [fields] });

  rows = [synthetic, { ...synthetic, test_data: false, source_id: "live" }];
  const mixed = await route(request(), response());
  assert.equal(mixed.code, 403);
  assert.deepEqual(mixed.body, { kind: "denied" });
  assert.equal(mixed.headers["Cache-Control"], "no-store");
});

test("live handler remains unavailable without trusted startup configuration", async () => {
  const previous = process.env.FRU_SQL_QUERY_CONFIG_FILE;
  delete process.env.FRU_SQL_QUERY_CONFIG_FILE;
  try {
    const result = await queryHttp(request(), response());
    assert.equal(result.code, 503);
    assert.deepEqual(result.body, { kind: "denied" });
  } finally {
    if (previous !== undefined) process.env.FRU_SQL_QUERY_CONFIG_FILE = previous;
  }
});
