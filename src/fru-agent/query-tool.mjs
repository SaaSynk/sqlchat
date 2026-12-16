// Server-only adapter: the injected gateway binds verified identity and tenant.
// Authorization, template selection, and database execution happen downstream.
export function createQueryTool({ execute } = {}) {
  if (typeof execute !== "function") throw new TypeError("A query gateway is required");
  return Object.freeze({
    name: "query_fru_dataset",
    description: "Run an authorized FRU reporting template using typed parameters.",
    parameters: Object.freeze({
      type: "object",
      additionalProperties: false,
      required: ["templateId", "params"],
      properties: { templateId: { type: "string" }, params: { type: "array", items: { type: ["string", "number", "boolean"] } } },
    }),
    async execute(input) {
      if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        Object.keys(input).length !== 2 ||
        !Object.hasOwn(input, "templateId") ||
        !Object.hasOwn(input, "params") ||
        typeof input.templateId !== "string" ||
        !/^[a-z][a-z0-9_-]{0,63}$/.test(input.templateId) ||
        !Array.isArray(input.params) ||
        input.params.length > 64
      )
        throw new TypeError("Invalid query request");
      const params = [];
      for (let i = 0; i < input.params.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(input.params, String(i));
        if (!descriptor || !("value" in descriptor)) throw new TypeError("Invalid query request");
        const value = descriptor.value;
        if (
          !["string", "number", "boolean"].includes(typeof value) ||
          (typeof value === "number" && !Number.isFinite(value)) ||
          (typeof value === "string" && value.length > 1024)
        )
          throw new TypeError("Invalid query request");
        params.push(value);
      }
      return await execute({ templateId: input.templateId, params });
    },
  });
}
