import { checkServerIdentity } from "node:tls";
import { reportingId } from "./disclosure.cjs";

const timeoutMs = 5_000;

function validateReaders(entries, loginRoles, live = false) {
  const readers = new Map();
  for (const { tenantId, sourceId, orgId, personId, host, port = 5432, database, user, password, ca } of entries) {
    if (live && (typeof personId !== "string" || !/^user:[A-Za-z0-9_-]{1,200}$/.test(personId) || ![sourceId, orgId].every(reportingId)))
      throw new TypeError("Invalid live reporting reader scope");
    const key = live ? JSON.stringify([tenantId, personId, sourceId, orgId]) : tenantId;
    if (
      typeof tenantId !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(tenantId) ||
      [host, database, user, password].some((value) => typeof value !== "string" || !value) ||
      host.startsWith("/") ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      (ca !== undefined && (typeof ca !== "string" || !ca)) ||
      readers.has(key) ||
      loginRoles.has(user)
    )
      throw new TypeError("Invalid reporting reader configuration");
    loginRoles.add(user);
    readers.set(key, {
      host,
      port,
      database,
      user,
      password,
      ssl: { rejectUnauthorized: true, ca, checkServerIdentity: (_hostname, cert) => checkServerIdentity(host, cert) },
      connectionTimeoutMillis: timeoutMs,
      statement_timeout: timeoutMs,
      application_name: "fru-sqlchat",
    });
  }
  return readers;
}

export function createPostgresExecutor(Client, tenantReaders, liveReaders = []) {
  const loginRoles = new Set();
  const readers = validateReaders(tenantReaders ?? [], loginRoles);
  const scopedReaders = validateReaders(liveReaders, loginRoles, true);
  if (!readers.size && !scopedReaders.size) throw new TypeError("Reporting readers are not configured");
  return async function execute({ tenantId, sql, params, liveScope, personId }, signal) {
    signal.throwIfAborted();
    // A missing live enrollment must never fall back to a tenant-wide login.
    const reader = liveScope
      ? scopedReaders.get(JSON.stringify([tenantId, liveScope.personId, liveScope.sourceId, liveScope.orgId]))
      : readers.get(tenantId);
    if (!reader) throw Error("Reporting reader unavailable");
    const client = new Client(reader);
    // pg's end() waits for graceful shutdown when idle. Force its active
    // socket closed at expiry, including during end() after a completed query.
    const onAbort = () => {
      const stream = client.connection?.stream;
      if (stream && !stream.destroyed) stream.destroy();
    };
    let rows;
    try {
      // pg can leave connect() pending if end() is called during startup. The
      // configured connection timeout bounds startup independently of the lease.
      await client.connect();
      client.on("error", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      signal.throwIfAborted();
      await client.query("BEGIN READ ONLY");
      signal.throwIfAborted();
      const values = liveScope
        ? [tenantId, liveScope.sourceId, liveScope.orgId, liveScope.snapshotId, ...params]
        : [tenantId, ...(personId === undefined ? [] : [personId]), ...params];
      ({ rows } = await client.query({ text: sql, values }));
      signal.throwIfAborted();
      await client.query("COMMIT");
    } finally {
      try {
        const ended = client.end();
        // A lease that expired during connect() did not dispatch to the later
        // listener. Subscribe pg to shutdown before destroying that socket.
        if (signal.aborted) onAbort();
        await ended;
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    }
    signal.throwIfAborted();
    return rows;
  };
}
