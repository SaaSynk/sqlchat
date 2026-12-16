# Synthetic SQLChat reporting isolation

This evaluation migration builds on `fru-insite-publication/superset-delivery/001-current-pulse-scores.sql`. Its two current aggregate views filter results by a trusted mapping from the PostgreSQL login (`session_user`) to tenant. Source- and organisation-level access within that tenant requires separate controls.

Apply both migrations to a disposable PostgreSQL database as a trusted owner. Provision a separate LOGIN role per tenant with NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION and NOBYPASSRLS. Ensure it is not a member of any other role, owns no objects, and cannot create in any accessible schema. Review database, schema, function and default privileges, including PUBLIC. Store credentials server-side and select them only after SharedIdentity authorizes the tenant. Never accept connection details from a chat user or agent.

As a trusted administrator, for each role perform the equivalent of the following, with reviewed names/tenant values safely quoted by the provisioning system:

```sql
INSERT INTO fru_sqlchat.reader_tenant(login_role, tenant_id) VALUES ('fru_tenant_a', 'tenant-a');
GRANT CONNECT ON DATABASE synthetic_reporting TO fru_tenant_a;
GRANT USAGE ON SCHEMA fru_sqlchat TO fru_tenant_a;
GRANT SELECT ON fru_sqlchat.pulse_unit_scores, fru_sqlchat.pulse_kpi_scores TO fru_tenant_a;
```

Grant no access to `fru_reporting` or `fru_sqlchat.reader_tenant`. The view owner must retain select on the upstream views and mapping table; never grant its role to readers. Tenant mapping changes take effect for queries after commit. This design assumes each database connection authenticates as the tenant-specific role: a pooler that authenticates all tenants as one role or changes role via `SET ROLE` breaks that assumption. Do not use it with such a pooler.

Before use, perform live tests with actual login connections, two synthetic tenants and an unmapped login: both views return only the mapped tenant; base tables, mapping table and writes are denied; `SET ROLE` cannot assume another role; disconnect/reconnect and pool reuse retain correct identity. Check user-created functions, PUBLIC privileges and view ownership. PostgreSQL network restrictions and cohort disclosure policy remain separate requirements.

## Server query gateway

`src/fru-query/server.mjs` exports `startSqlQueryServer(config)` for trusted Node server startup. In its default configuration every query returns `{ kind: "denied" }`. The evaluation has no live issuer for the SQL consent or task evidence required by SharedIdentity.

An authorized integration needs the reviewed `@lcf/shared-identity` package with its `sql-query` and `audit` exports installed in the server runtime, `pg`, and the corresponding SharedIdentity Keycloak and `ACCESS_AUDIT_KEY` environment settings. The trusted startup configuration contains:

- `reader` with the Keycloak identity-lookup client ID and secret.
- `policy` with explicit subject, tenant, dataset and template rules in SharedIdentity's SQL policy format.
- `readGrant(binding, signal)` backed by authoritative, current consent and, for agents, bound task and approval evidence. Missing or mismatched evidence denies the request.
- `auditFile` with an absolute path to the process's dedicated durable audit file.
- `tenantReaders` with one TLS PostgreSQL login per tenant. Each entry supplies `tenantId`, `host`, `database`, `user`, `password`, and optionally `port` and a PEM `ca`.

Create a query tool with `gateway.bind({ token, tenantId, taskRef })`. Bind the token server-side along with a tenant selected by authenticated application state and, for an agent, the task reference from trusted task state. The model invokes only `.execute({ templateId, params })`. Results are `{ kind: "executed", result: rows }` or `{ kind: "denied" }`. Available template IDs and their parameter types are in `src/fru-query/reporting-templates.mjs`. Legacy HTTP endpoints stay disabled.
