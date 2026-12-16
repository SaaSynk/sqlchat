import { isAbsolute } from "node:path";
import { createQueryTool } from "../fru-agent/query-tool.mjs";
import { createTemplateExecutor } from "./template-executor.cjs";
import { createPostgresExecutor } from "./postgres.mjs";
import { reportingTemplates } from "./reporting-templates.mjs";

const denied = Object.freeze({ kind: "denied" });
const deniedTool = createQueryTool({ execute: async () => denied });
const disabled = Object.freeze({ bind: () => deniedTool });

// Call from a trusted Node server bootstrap. The authority, policy, audit and
// PostgreSQL reader provisioning must be kept outside request and tool inputs.
export async function startSqlQueryServer(config = {}) {
  const { readGrant, reader, auditFile, policy, tenantReaders } = config;
  if (typeof readGrant !== "function") return disabled;
  if (typeof auditFile !== "string" || !isAbsolute(auditFile)) throw new TypeError("Invalid SQL audit path");

  const [{ createSqlQueryAuthorizer }, { createAudit, createFileSink }, { default: pg }] = await Promise.all([
    import("@lcf/shared-identity/sql-query"),
    import("@lcf/shared-identity/audit"),
    import("pg"),
  ]);
  const execute = createPostgresExecutor(pg.Client, tenantReaders);
  const sink = createFileSink(auditFile);
  const audit = createAudit({ sink, pseudonymizeHumanSubjects: true });
  const authorize = await createSqlQueryAuthorizer({ readGrant, reader, audit, policy });

  return Object.freeze({
    // Bind only a token already obtained by the server and the tenant and task
    // selected by trusted UI/session or task state. The gate verifies the token.
    bind({ token, tenantId, taskRef } = {}) {
      if (
        typeof token !== "string" ||
        !token ||
        token.length > 32_000 ||
        typeof tenantId !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(tenantId) ||
        (taskRef !== undefined && (typeof taskRef !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(taskRef)))
      )
        return deniedTool;
      const run = createTemplateExecutor({ catalog: reportingTemplates, resolveTenant: () => tenantId, authorize, execute });
      return createQueryTool({ execute: ({ templateId, params }) => run({ token, taskRef, templateId, params }) });
    },
  });
}
