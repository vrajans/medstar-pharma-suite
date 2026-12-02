import { z } from "zod";
import type { Registry } from "./lib/route.js";

/** OpenAPI 3.1 description generated from the route registry and its Zod input schemas. Served at GET /v1/openapi.json. */
export function openApi(reg: Registry, version: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of reg.routes) {
    const path = r.path.replace(/:([A-Za-z_]+)(\{[^}]+\})?/g, "{$1}");
    const pathParams = [...r.path.matchAll(/:([A-Za-z_]+)/g)].map((m) => m[1]!);
    let schema: Record<string, unknown> | undefined;
    try { schema = r.input ? (z.toJSONSchema(r.input, { io: "input", unrepresentable: "any" }) as Record<string, unknown>) : undefined; } catch { schema = { type: "object" }; }
    const props = (schema?.properties ?? {}) as Record<string, unknown>;
    const required = new Set((schema?.required as string[] | undefined) ?? []);
    const op: Record<string, unknown> = {
      operationId: r.id, summary: r.summary, tags: [r.tag],
      security: r.auth === "user" || r.auth === "session" ? [{ cookie: [] }, { bearer: [] }] : [],
      responses: { 200: { description: "OK" }, 400: { $ref: "#/components/responses/Error" }, 401: { $ref: "#/components/responses/Error" }, 403: { $ref: "#/components/responses/Error" }, 422: { $ref: "#/components/responses/Error" } },
    };
    const params: Array<{ name: string; in: string; required: boolean; schema: unknown }> = pathParams.map((p) => ({ name: p, in: "path", required: true, schema: props[p] ?? { type: "string" } }));
    if (r.method === "GET" || r.method === "DELETE") {
      for (const [k, v] of Object.entries(props)) if (!pathParams.includes(k)) params.push({ name: k, in: "query", required: required.has(k), schema: v });
    } else if ("body" in r && r.body === "raw") {
      op.requestBody = { required: true, content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } };
    } else if (schema) {
      const body = { ...schema, properties: Object.fromEntries(Object.entries(props).filter(([k]) => !pathParams.includes(k))) };
      delete (body as { $schema?: string }).$schema;
      op.requestBody = { required: true, content: { "application/json": { schema: body } } };
    }
    if (params.length) op.parameters = params;
    (paths[path] ??= {})[r.method.toLowerCase()] = op;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "MedStar Pharma Suite API", version,
      description: "All reads and writes for the POS, back office and storefront. Browser clients use the session cookie and must send the x-medstar-client header on writes; apps and integrations use Authorization: Bearer <token> from POST /v1/auth/login with client=app. Database rule errors return the Postgres SQLSTATE in error.code.",
    },
    servers: [{ url: "/" }],
    components: {
      securitySchemes: { cookie: { type: "apiKey", in: "cookie", name: "__Host-ms_session" }, bearer: { type: "http", scheme: "bearer" } },
      responses: { Error: { description: "Error", content: { "application/json": { schema: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, detail: {}, hint: { type: "string" } }, required: ["code", "message"] } } } } } } },
    },
    paths,
  };
}
