# Synthetic SQLChat reporting isolation

This evaluation migration builds on `fru-insite-publication/superset-delivery/001-current-pulse-scores.sql`. It exposes only the two current aggregate views, filtered by a trusted mapping from the actual PostgreSQL login (`session_user`) to tenant. It does not enforce source- or organisation-level boundaries within that tenant. It does not integrate SharedIdentity or configure credentials and is not production-ready.

Apply both migrations to a disposable PostgreSQL database as a trusted owner. Provision a separate LOGIN role per tenant with NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION and NOBYPASSRLS. Ensure it is not a member of any other role, owns no objects, and cannot create in any accessible schema. Review database, schema, function and default privileges, including PUBLIC. Store credentials server-side and select them only after SharedIdentity authorizes the tenant. Never accept connection details from a chat user or agent.

As a trusted administrator, for each role perform the equivalent of the following, with reviewed names/tenant values safely quoted by the provisioning system:

```sql
INSERT INTO fru_sqlchat.reader_tenant(login_role, tenant_id) VALUES ('fru_tenant_a', 'tenant-a');
GRANT CONNECT ON DATABASE synthetic_reporting TO fru_tenant_a;
GRANT USAGE ON SCHEMA fru_sqlchat TO fru_tenant_a;
GRANT SELECT ON fru_sqlchat.pulse_unit_scores, fru_sqlchat.pulse_kpi_scores TO fru_tenant_a;
```

Grant no access to `fru_reporting` or `fru_sqlchat.reader_tenant`. The view owner must retain select on the upstream views and mapping table; never grant its role to readers. Tenant mapping changes take effect for queries after commit. This design assumes each database connection authenticates as the tenant-specific role: a pooler that authenticates all tenants as one role or changes role via `SET ROLE` breaks that assumption. Do not use it with such a pooler.

Before use, perform live tests with actual login connections, two synthetic tenants and an unmapped login: both views return only the mapped tenant; base tables, mapping table and writes are denied; `SET ROLE` cannot assume another role; disconnect/reconnect and pool reuse retain correct identity. Check user-created functions, PUBLIC privileges and view ownership. No live database tests have yet been performed in this workspace. SQLChat agent authorization, network restrictions, audit and cohort disclosure policy remain separate requirements.
