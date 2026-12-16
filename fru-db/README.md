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

## Private Workspace query route

`POST /api/fru/query` accepts a request from the authenticated Workspace server. Workspace uses the verified human session to select a server-enrolled tenant and a task from the SQL grant authority. Its signed, one-use context binds the deployment audience, method, route, exact body, and Keycloak agent bearer to the verified human and selected task. SQLChat independently checks the agent token, the grant owner, and current consent and task authorization through SharedIdentity. The body accepts only `templateId` and `params`. The model and browser cannot select credentials, raw SQL, tenant, task, or grant owner.

Run on Node.js 24 or later with a reviewed build of `@lcf/shared-identity` that exports the SQLite SQL grant authority. Install it in the runtime or mount its absolute package directory with its runtime dependencies installed. Set `FRU_SQL_QUERY_CONFIG_FILE` to the absolute path of an operator-controlled JSON file. These settings belong to the server and must stay out of source control.

| Key | Value |
| --- | --- |
| `sharedIdentityRoot` | Optional absolute path of the mounted SharedIdentity package directory |
| `grantFile` | Absolute path of the local SQLite file maintained by the SharedIdentity SQL grant authority |
| `gatewaySecretFile` | Absolute path of a file containing 64 hexadecimal characters, shared with Workspace for this deployment only |
| `audience` | Matching Workspace audience, such as `fru-sqlchat-query-v1:synthetic` |
| `reader` | Keycloak identity lookup `clientId` and `clientSecret` |
| `policy` | Exact SharedIdentity SQL rules for the enrolled agent and consenting human |
| `auditFile` | Absolute path of the process's dedicated durable audit file |
| `tenantReaders` | One TLS login per tenant with `tenantId`, `host`, `database`, `user`, and `password`, with optional `port` and PEM `ca` |

Set the SharedIdentity Keycloak, software policy, and `ACCESS_AUDIT_KEY` environment settings. Provision consent and task state through the authority's trusted server administration before using the route. The route returns HTTP 503 when disabled or when initialization fails. Its success response is `{ kind: "executed", result: rows }` and an authorization denial is HTTP 403 with `{ kind: "denied" }`. Available templates and parameter types are defined in `src/fru-query/reporting-templates.mjs`.

Use one active SQLChat writer per audit file and keep its grant and replay database on a persistent local filesystem. Keep this endpoint private to the Workspace server and use HTTPS outside loopback rehearsal. Exclude authorization and signed context headers from access logs. The legacy database and chat endpoints remain disabled.
