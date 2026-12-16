import { isAbsolute } from "node:path";
import { createQueryTool } from "../fru-agent/query-tool.mjs";
import { createTemplateExecutor } from "./template-executor.cjs";
import { createPostgresExecutor } from "./postgres.mjs";
import { reportingTemplates } from "./reporting-templates.mjs";
import { serverRequire } from "./server-require.mjs";

const denied = Object.freeze({ kind: "denied" });
const deniedTool = createQueryTool({ execute: async () => denied });
const disabled = Object.freeze({ bind: () => deniedTool });

// Call from a trusted Node server bootstrap. The authority, policy, audit and
// PostgreSQL reader provisioning must be kept outside request and tool inputs.
export async function startSqlQueryServer(config = {}) {
  const {
    readGrant,
    reader,
    auditFile,
    policy,
    tenantReaders,
    liveReaders,
    sharedIdentityRoot,
    audience,
    additionalReportingTemplates = [],
  } = config;
  if (typeof readGrant !== "function") return disabled;
  if (typeof auditFile !== "string" || !isAbsolute(auditFile)) throw new TypeError("Invalid SQL audit path");
  if (
    !Array.isArray(additionalReportingTemplates) ||
    additionalReportingTemplates.some((template) => !["non-personal", "people-related"].includes(template?.disclosure?.classification)) ||
    (additionalReportingTemplates.length > 0 &&
      (!Array.isArray(liveReaders) ||
        !liveReaders.length ||
        typeof audience !== "string" ||
        !/^fru-sqlchat-query-v1:[A-Za-z0-9_-]{1,64}$/.test(audience)))
  ) {
    throw new TypeError("Invalid live reporting configuration");
  }

  const loadIdentity = serverRequire(sharedIdentityRoot);
  const { createSqlQueryAuthorizer } = loadIdentity("@lcf/shared-identity/sql-query");
  const { createAudit, createFileSink } = loadIdentity("@lcf/shared-identity/audit");
  const { default: pg } = await import("pg");
  const execute = createPostgresExecutor(pg.Client, tenantReaders, liveReaders);
  const sink = createFileSink(auditFile);
  const audit = createAudit({ sink, pseudonymizeHumanSubjects: true });
  const authorize = await createSqlQueryAuthorizer({ readGrant, reader, audit, policy });
  const run = createTemplateExecutor({
    catalog: [...reportingTemplates, ...additionalReportingTemplates],
    resolveTenant: (_token, tenantId) => tenantId,
    authorize,
    execute,
    audience,
    requireValidDisclosure: true,
  });

  return Object.freeze({
    // Bind only a token already obtained by the server and the tenant and task
    // selected by trusted UI/session or task state. The gate verifies the token.
    bind({ token, tenantId, taskRef, expectedPersonId } = {}) {
      if (
        typeof token !== "string" ||
        !token ||
        token.length > 32_000 ||
        typeof tenantId !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(tenantId) ||
        (taskRef !== undefined && (typeof taskRef !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(taskRef))) ||
        (expectedPersonId !== undefined && (typeof expectedPersonId !== "string" || !/^user:[A-Za-z0-9_-]{1,200}$/.test(expectedPersonId)))
      )
        return deniedTool;
      return createQueryTool({
        execute: ({ templateId, params }) => run({ token, taskRef, expectedPersonId, templateId, params }, tenantId),
      });
    },
  });
}
