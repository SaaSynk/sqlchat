# SQLChat reporting isolation

## FRU BI disclosure policy

Karthi approved the following direction on 16 December 2026. SQLChat supports operator-enrolled live sources under this policy. This repository ships the synthetic Pulse catalog. A deployment needs a reviewed live catalog, scoped database roles, SharedIdentity grants, and a disclosure verifier before a live source can answer.

Enable a live source only after hosted acceptance verifies the actual access scopes, publication provenance, inference controls, and every partner-facing output surface.

- People-related results include information that identifies or describes a beneficiary, customer, client, or other person directly or indirectly, including a linked transaction or workflow. Release a people-related aggregate only with verified evidence of at least **10 distinct people** in the exact authorized population, metric, filters, time window, and snapshot. Ten transactions are not ten people. Pulse denominators and `cases` are not verified distinct-person counts.
- Prevent inference from totals, complements, overlapping filters, time periods, prior answers, exports, or derived values. When safe complementary suppression cannot be established, withhold the relevant total or release group. Suppressed information must not leak through counts, labels, SQL results, metadata, exports, or generated explanations.
- A count of one is permitted for explicitly classified non-personal transaction or workflow data when the content and context cannot identify or describe a person. Unknown classification, missing evidence, or uncertain inference safety must fail closed.
- Grant each person explicit tenant, source, and organization access. An agent receives no more than the intersection of the person's access and the agent's own Casbin and Cedar permissions.

Assistant UI is the BI interaction layer. Keep reviewable evidence behind each answer: authorized source and scope, metric definition, filters, period and freshness, query or approved template and parameters, disclosure decision, and audit trail. Evidence must itself respect disclosure and access controls. These requirements do not establish anonymity or authorize live-data use by themselves. The shared standing record is [FRU BI reporting and disclosure policy](https://github.com/Lighthouse-Communities-Foundation/fru-platform-notes/blob/main/records/2026-12-16-fru-bi-reporting-disclosure-policy.md).

## Bundled synthetic Pulse catalog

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

Use actual login connections to verify both views across tenants and within a tenant across source and organisation combinations. Check unmapped logins, tenant mappings with no scopes, direct table and write access, switching role, and reconnect and pool reuse. The disposable PostgreSQL test covers the database view predicates and basic grants. Inclusion in an approved scope and the synthetic flag do not establish provenance on their own. Customer-facing publication still requires reviewed contributor rules and an approved small-cohort disclosure policy.

## Bundled synthetic workflow questions

`workflow-open-cases` and `workflow-case-facts` answer about FRU workflows from Workspace's `fru_reporting` database, which holds a copy of made-up Pneumatic data. Workspace owns that database, its schema, its logins and the copy job. Its setup and end-to-end test are in the `reporting` folder of [fru-workspace](https://github.com/Lighthouse-Communities-Foundation/fru-workspace).

- **Company:** each company has its own login, and row rules in the database limit that login to its company. The query also binds the company as `$1`.
- **Person:** these templates have `person: true`. The gateway passes the person Workspace signed, after SharedIdentity has checked them against the grant, as `$2`. The request cannot supply a person. The request digest includes the person, so a grant for one person does not fit another. `person_links` says who that person is in Pneumatic, and `person_cases` says which cases they may see.
- **Made-up data only:** `person: true` is accepted for synthetic templates only, and a row whose company is not marked as made up is never returned. For live data, use the live catalog below, with its own login for each person.
- **Limits:** open cases stop at 50 rows. Every row carries `data_as_of`, the time of the data.

## Enrolling live BI templates

1. Create dedicated reporting views over the reviewed publication with PostgreSQL-enforced tenant, source, and organization scope. Grant a distinct TLS login to each enrolled person and exact scope combination, independent of bundled Pulse logins. Grant only the scoped views with approved fields and internal evidence needed by the verifier. Keep base tables, role switching, cross-scope views, and write privileges inaccessible. Verify scope denial by connecting as the actual login. A misgranted database role can expose rows to trusted gateway code before the disclosure check.
2. Add a separate template per scope to the operator-controlled CommonJS catalog. Each entry contains a unique `id`, a scope-specific `datasetId`, constant parameterized `sql`, model parameter types in `params`, a `scope` with `sourceId`, `orgId`, and an immutable publication `snapshotId`, and a `disclosure` contract. The SQL binds tenant, source, organization, and snapshot as `$1` through `$4`, followed by model parameters. Record reviewed output names in `disclosure.columns` and give the reviewed disclosure logic a `disclosure.policyVersion`. Change the policy version when verifier behavior or disclosure policy changes.
3. Configure the exact synthetic-independent login entries under `liveReaders`. Enroll the human and agent in SharedIdentity for the scope-specific dataset and exact template. Issue the exact request grant using `reportingRequestDigest(tenantId, template, params, { audience, personId })` from `src/fru-query/template-executor.cjs`. SQLChat checks the signed Workspace person against the grant owner, then looks up their exact scope login. A missing reader or mismatched scope denies the request.
4. Implement and review the template's verifier. Its context contains the verified person, bound tenant, source, organization, snapshot, deployment audience, dataset, template, policy version, task, parameters, projected report, source rows, and digests. `requestDigest` binds the live grant to those catalog scopes and the authorized query parameters. `reportDigest` binds the proof to the ordered projected values. Both proof fields must match and `scopeConfirmed` must be `true`. A verifier must check independent evidence about the actual source rows and publication. Copying the digests and returning approval flags creates no provenance.

For `classification: "non-personal"`, set `subject` to `"transaction"` or `"workflow"`, declare `personLinked: false`, and provide `verifyNonPersonalRelease(context, signal)`. It can set `nonPersonal: true` only when the exact content and its context cannot link to or describe a person. An operational label alone cannot establish that.

For `classification: "people-related"`, provide `verifyPeopleRelease(context, signal)`. Evidence must cover each value and group in every row at the authorized metric, filters, period, and data revision. The proof must contain `coverageComplete: true`, `inferenceSafe: true`, and `minimumDistinctPeopleByRow` with one verified integer of at least ten per row. Review and record people-related release decisions atomically against overlapping answers, revisions, users, sessions, and external releases. A verifier should refuse release if that history or safe complementary suppression is unavailable. A count of ten alone leaves inference risk from comparisons.

Every live verifier must record its disclosure decision and evidence in a protected audit trail. Record a people-related approval in the overlap history before returning proof, since another request can arrive before the first release completes. Count it conservatively as a possible release even if the final authorization recheck withholds it. The gateway releases only the approved projection after a successful proof and a current authorization lease. A missing or invalid proof withholds the whole response, including metadata. The SharedIdentity authorization audit covers access decisions. The deployment verifier owns the independent disclosure evidence and release history.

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
| `reportingCatalogFile` | Optional absolute path to an operator-controlled CommonJS module exporting an array of live template objects and verifier functions |
| `liveReaders` | Optional TLS entries with the connection fields above plus exact `personId`, `sourceId`, and `orgId`. Required for a nonempty live catalog |

Set the SharedIdentity Keycloak, software policy, and `ACCESS_AUDIT_KEY` environment settings. Provision consent and task state through the authority's trusted server administration before using the route. The route returns HTTP 503 when disabled or when initialization fails. Its success response is `{ kind: "executed", result: rows }` and an authorization denial is HTTP 403 with `{ kind: "denied" }`. The gateway combines the bundled templates in `src/fru-query/reporting-templates.mjs` with the optional deployment catalog.

Use one active SQLChat writer per audit file and keep its grant and replay database on a persistent local filesystem. Keep this endpoint private to the Workspace server and use HTTPS outside loopback rehearsal. Exclude authorization and signed context headers from access logs. The legacy database and chat endpoints remain disabled.
