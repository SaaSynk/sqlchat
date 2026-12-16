# Synthetic SQLChat reporting isolation

The two SQLChat views expose current synthetic Pulse aggregates from `fru-insite-publication/superset-delivery/001-current-pulse-scores.sql`. They filter by the authenticated PostgreSQL login (`session_user`) and an explicitly approved combination of tenant, publication source and organisation. A login without an approved combination receives zero rows.

Apply the three numbered reader migrations (`001` through `003`) in order, after the publication database migration, as a trusted owner. The `000` fixture is for isolation tests only. Upgrading a database that already uses tenant-only readers requires re-enrolling each reviewed source and organisation combination in `reader_reporting_scope`. Leave query service disabled until migration and access verification are complete.

Provision a separate LOGIN role per tenant with NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION and NOBYPASSRLS. Ensure it is not a member of any other role, owns no objects, and cannot create in any accessible schema. Review database, schema, function and default privileges, including PUBLIC and privileges granted through defaults. Store credentials server-side. SharedIdentity authorizes the tenant before the gateway selects the login.

Use the reviewed synthetic publication registry and worker policy to provision each exact tuple. Confirm the source produces only approved synthetic data and the organisation identifier agrees with the writer. Review the scope's approved units and contributors before enrollment. Each login can read the union of its enrolled combinations, so enroll a tuple only when all authorised users of that tenant login may read its aggregate rows. The repository provides no live source or organisation assignments.

As a trusted administrator, for each role perform the equivalent of the following, with reviewed names and scope values safely quoted by the provisioning system:

```sql
INSERT INTO fru_sqlchat.reader_tenant (login_role, tenant_id)
VALUES ('fru_tenant_a', 'tenant-a');
INSERT INTO fru_sqlchat.reader_reporting_scope (login_role, tenant_id, source_id, org_id)
VALUES ('fru_tenant_a', 'tenant-a', 'synthetic-import', 'demo-org');
GRANT CONNECT ON DATABASE synthetic_reporting TO fru_tenant_a;
GRANT USAGE ON SCHEMA fru_sqlchat TO fru_tenant_a;
GRANT SELECT ON fru_sqlchat.pulse_unit_scores, fru_sqlchat.pulse_kpi_scores TO fru_tenant_a;
```

Grant no access to the `fru_reporting` schema or the two scope mapping tables. Keep the view owner's role separate from the readers. Scope mapping changes take effect after commit. This design requires connections to authenticate as their tenant login. A shared login or a pooler that uses `SET ROLE` cannot provide that identity.

Use actual login connections to verify both views across tenants and within a tenant across source and organisation combinations. Check unmapped logins, tenant mappings with no scopes, direct table and write access, switching role, and reconnect and pool reuse. The disposable PostgreSQL test covers the database view predicates and basic grants. Inclusion in an approved scope and the synthetic flag do not establish provenance on their own. Customer-facing publication still requires reviewed contributor rules and an approved small-cohort disclosure policy. Keep the route restricted to synthetic evaluation until those controls exist.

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
