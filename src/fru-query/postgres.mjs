import { checkServerIdentity } from "node:tls";

const timeoutMs = 5_000;

function validateReaders(entries) {
  const readers = new Map();
  const loginRoles = new Set();
  for (const { tenantId, host, port = 5432, database, user, password, ca } of entries) {
    if (
      typeof tenantId !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(tenantId) ||
      [host, database, user, password].some((value) => typeof value !== "string" || !value) ||
      host.startsWith("/") ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      (ca !== undefined && (typeof ca !== "string" || !ca)) ||
      readers.has(tenantId) ||
      loginRoles.has(user)
    )
      throw new TypeError("Invalid reporting reader configuration");
    loginRoles.add(user);
    readers.set(tenantId, {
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
  if (!readers.size) throw new TypeError("Reporting readers are not configured");
  return readers;
}

export function createPostgresExecutor(Client, tenantReaders) {
  const readers = validateReaders(tenantReaders);
  return async function execute({ tenantId, sql, params }, signal) {
    signal.throwIfAborted();
    const reader = readers.get(tenantId);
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
      ({ rows } = await client.query({ text: sql, values: [tenantId, ...params] }));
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
