import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { createSqlQueryRoute } from "./http-route.mjs";
import { startSqlQueryServer } from "./server.mjs";
import { serverRequire } from "./server-require.mjs";

const maxLiveNonces = 20_000;
const denied = Object.freeze({ kind: "denied" });

function absolute(value) {
  if (typeof value !== "string" || !isAbsolute(value)) throw new TypeError("Invalid query service file path");
  return value;
}

export function createReplayGuard(database) {
  database.exec(`CREATE TABLE IF NOT EXISTS sqlchat_ingress_nonce (
    nonce TEXT PRIMARY KEY NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sqlchat_ingress_nonce_expiry ON sqlchat_ingress_nonce (expires_at);`);
  const prune = database.prepare("DELETE FROM sqlchat_ingress_nonce WHERE expires_at <= ?");
  const insert = database.prepare(`INSERT INTO sqlchat_ingress_nonce (nonce, expires_at)
    SELECT ?, ? WHERE (SELECT count(*) FROM sqlchat_ingress_nonce) < ?
    ON CONFLICT(nonce) DO NOTHING`);
  return (nonce, expiresAt) => {
    const now = Date.now();
    if (expiresAt <= now) return false;
    prune.run(now);
    return insert.run(nonce, expiresAt, maxLiveNonces).changes === 1;
  };
}

export async function startSqlQueryHttp(configPath) {
  const config = JSON.parse(await readFile(absolute(configPath), "utf8"));
  const { grantFile, gatewaySecretFile, reader, audience, sharedIdentityRoot, reportingCatalogFile } = config;
  if (typeof audience !== "string" || !/^fru-sqlchat-query-v1:[A-Za-z0-9_-]{1,64}$/.test(audience)) {
    throw new TypeError("Invalid SQL query audience");
  }
  const key = await readFile(absolute(gatewaySecretFile), "utf8");
  if (!/^[0-9a-fA-F]{64}(?:\r?\n)?$/.test(key)) throw new TypeError("Invalid query service signing key");
  absolute(grantFile);

  const loadIdentity = serverRequire(sharedIdentityRoot);
  const { createSqlGrantAuthority } = loadIdentity("@lcf/shared-identity/sql-query");
  const loadServerModule = serverRequire();
  const { DatabaseSync } = loadServerModule("node:sqlite");
  // This module grants deployment code authority to veto or approve a live
  // disclosure. Its path and contents are controlled by the trusted operator.
  const additionalReportingTemplates = reportingCatalogFile === undefined
    ? []
    : loadServerModule(absolute(reportingCatalogFile));
  if (!Array.isArray(additionalReportingTemplates)) throw new TypeError("Invalid live reporting catalog");
  const authority = createSqlGrantAuthority({ filename: grantFile, reader });
  let replayStore;
  try {
    const gateway = await startSqlQueryServer({
      readGrant: authority.readGrant,
      reader,
      auditFile: config.auditFile,
      policy: config.policy,
      tenantReaders: config.tenantReaders,
      liveReaders: config.liveReaders,
      sharedIdentityRoot,
      audience,
      additionalReportingTemplates,
    });
    replayStore = new DatabaseSync(grantFile, { timeout: 2000 });
    return createSqlQueryRoute({
      gateway,
      audience,
      secret: Buffer.from(key.trimEnd(), "hex"),
      spendNonce: createReplayGuard(replayStore),
    });
  } catch (error) {
    replayStore?.close();
    authority.close();
    throw error;
  }
}

let runningRoute;
export async function queryHttp(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!process.env.FRU_SQL_QUERY_CONFIG_FILE) return res.status(503).json(denied);
  runningRoute ??= startSqlQueryHttp(process.env.FRU_SQL_QUERY_CONFIG_FILE).catch(() => null);
  const route = await runningRoute;
  if (!route) return res.status(503).json(denied);
  return route(req, res);
}
