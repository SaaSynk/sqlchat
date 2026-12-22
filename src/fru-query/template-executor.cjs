"use strict";
const { createHash } = require("node:crypto");
const { disclosureFor, disclose, reportingId } = require("./disclosure.cjs");

const personLogin = (value) => typeof value === "string" && /^user:[A-Za-z0-9_-]{1,200}$/.test(value);

// Trusted task enrollment and query execution must hash the same catalog entry.
function reportingRequestDigest(tenantId, template, params, identity = {}) {
  const { classification, columns, policyVersion, subject } = template.disclosure;
  const fields = [tenantId, template.datasetId, template.id, template.sql, params, classification, columns];
  if (template.person === true) {
    if (!personLogin(identity.personId)) throw new TypeError("Invalid reporting person");
    fields.push("person", identity.personId);
  }
  if (classification !== "synthetic") {
    const { audience, personId } = identity;
    const { sourceId, orgId, snapshotId } = template.scope ?? template.disclosure.scope ?? {};
    if (
      typeof audience !== "string" ||
      !/^fru-sqlchat-query-v1:[A-Za-z0-9_-]{1,64}$/.test(audience) ||
      typeof personId !== "string" ||
      !/^user:[A-Za-z0-9_-]{1,200}$/.test(personId) ||
      ![sourceId, orgId, snapshotId, policyVersion].every(reportingId)
    ) {
      throw new TypeError("Invalid live reporting grant scope");
    }
    fields.push(audience, personId, sourceId, orgId, snapshotId, policyVersion, subject);
  }
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

// This factory has no HTTP entry point. All dependencies and catalog data must be
// constructed by trusted server startup; do not pass request-controlled objects.
function createTemplateExecutor({ catalog, resolveTenant, authorize, execute, audience, requireValidDisclosure = false }) {
  if (!catalog || typeof resolveTenant !== "function" || typeof authorize !== "function" || typeof execute !== "function")
    throw new TypeError("Missing trusted query dependencies");
  const templates = new Map();
  for (const item of catalog) {
    if (
      !item ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(item.id) ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(item.datasetId) ||
      typeof item.sql !== "string" ||
      !item.sql.trim() ||
      !Array.isArray(item.params) ||
      item.params.some((x) => !["string", "number", "boolean"].includes(x)) ||
      ![undefined, true].includes(item.person) ||
      (item.person && item.disclosure?.classification !== "synthetic") ||
      templates.has(item.id)
    )
      throw new TypeError("Invalid catalog");
    const disclosure = disclosureFor(item);
    if (requireValidDisclosure && !disclosure) throw new TypeError("Invalid reporting disclosure policy");
    templates.set(
      item.id,
      Object.freeze({
        id: item.id,
        datasetId: item.datasetId,
        sql: item.sql,
        params: Object.freeze([...item.params]),
        person: item.person,
        disclosure,
      })
    );
  }
  return async function run({ token, templateId, params, taskRef, expectedPersonId }, trustedTenantId) {
    const deny = { kind: "denied" };
    try {
      if (typeof token !== "string" || !token || typeof templateId !== "string" || !Array.isArray(params)) return deny;
      const template = templates.get(templateId);
      if (!template?.disclosure || params.length !== template.params.length) return deny;
      const boundParams = [];
      for (let i = 0; i < params.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(params, String(i));
        if (!descriptor || !Object.hasOwn(descriptor, "value")) return deny;
        const v = descriptor.value;
        if (typeof v !== template.params[i] || (typeof v === "number" && !Number.isFinite(v)) || (typeof v === "string" && v.length > 1024))
          return deny;
        boundParams.push(v);
      }
      if (taskRef !== undefined && (typeof taskRef !== "string" || !taskRef || taskRef.length > 128)) return deny;
      const tenantId = await resolveTenant(token, trustedTenantId);
      if (typeof tenantId !== "string" || !tenantId) return deny;
      const digest = reportingRequestDigest(tenantId, template, boundParams, { audience, personId: expectedPersonId });
      const scope = template.disclosure.scope;
      // SharedIdentity checks the signed Workspace person against the current
      // grant owner before invoking the action. The actor may be an agent.
      const liveScope = scope && { ...scope, personId: expectedPersonId };
      const input = { token, tenantId, datasetId: template.datasetId, templateId: template.id, requestDigest: digest };
      if (taskRef !== undefined) input.taskRef = taskRef;
      if (expectedPersonId !== undefined) input.expectedPersonId = expectedPersonId;
      return await authorize(input, async (binding, signal) => {
        if (
          !binding ||
          binding.tenantId !== tenantId ||
          binding.datasetId !== template.datasetId ||
          binding.templateId !== template.id ||
          binding.requestDigest !== digest ||
          binding.taskRef !== (taskRef ?? null) ||
          !signal ||
          signal.aborted
        )
          throw new Error("Invalid authorization binding");
        const query = { tenantId, datasetId: template.datasetId, sql: template.sql, params: [...boundParams] };
        if (liveScope) query.liveScope = liveScope;
        // The signed person, never a request parameter. SharedIdentity has just checked them against the grant.
        if (template.person) query.personId = expectedPersonId;
        const rows = await execute(query, signal);
        signal.throwIfAborted();
        return disclose(
          template.disclosure,
          rows,
          {
            tenantId,
            datasetId: template.datasetId,
            templateId: template.id,
            params: Object.freeze(boundParams),
            requestDigest: digest,
            audience,
            scope,
            personId: expectedPersonId,
            taskRef: taskRef ?? null,
            subjectId: binding.subjectId,
            appId: binding.appId,
            policyVersion: template.disclosure.policyVersion,
          },
          signal
        );
      });
    } catch {
      return deny;
    }
  };
}
module.exports = { createTemplateExecutor, reportingRequestDigest };
