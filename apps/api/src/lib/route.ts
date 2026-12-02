import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Config } from "../config.js";
import type { Notifier } from "../auth/notify.js";
import type { Sessions } from "../auth/sessions.js";
import type { Storage } from "../storage/index.js";
import type { AuthUser, Database, Q } from "./db.js";
import { badRequest, unauthenticated } from "./errors.js";

export type AppEnv = { Variables: { user: AuthUser | null; reqId: string; authVia: "cookie" | "bearer" | null; ip: string; deps: Deps } };
export interface Deps { cfg: Config; db: Database; notify: Notifier; storage: Storage; sessions: Sessions }
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

interface Base<S extends z.ZodType> {
  id: string;
  method: Method;
  path: string;
  tag: string;
  summary: string;
  input?: S;
}
/** user: signed-in user, runs as `authenticated` · public: runs as `anon` */
export interface DbRoute<S extends z.ZodType> extends Base<S> {
  auth: "user" | "public";
  timeoutMs?: number;
  handler(a: { input: z.infer<S>; q: Q; user: AuthUser; c: Context<AppEnv>; deps: Deps }): Promise<unknown>;
}
/** Handler manages the database itself (sign-in, files). */
export interface RawRoute<S extends z.ZodType> extends Base<S> {
  auth: "none" | "session";
  /** raw: the handler reads the request body itself (file uploads); input = path params + query. */
  body?: "json" | "raw";
  handler(a: { input: z.infer<S>; user: AuthUser | null; c: Context<AppEnv>; deps: Deps }): Promise<unknown>;
}
export type AnyRoute = DbRoute<z.ZodType> | RawRoute<z.ZodType>;

export class Registry {
  readonly routes: AnyRoute[] = [];
  db<S extends z.ZodType = z.ZodObject<{}>>(r: DbRoute<S>) { this.routes.push(r as unknown as AnyRoute); return this; }
  raw<S extends z.ZodType = z.ZodObject<{}>>(r: RawRoute<S>) { this.routes.push(r as unknown as AnyRoute); return this; }
}

async function readInput(c: Context<AppEnv>, method: Method, rawBody = false): Promise<Record<string, unknown>> {
  const params = c.req.param() as Record<string, string>;
  if (method === "GET" || method === "DELETE" || rawBody) {
    const query: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(c.req.queries())) query[k] = v.length > 1 ? v : v[0];
    return { ...query, ...params };
  }
  const type = c.req.header("content-type") ?? "";
  if (!type.includes("application/json")) {
    const text = await c.req.text();
    if (!text) return { ...params };
    throw badRequest("Send JSON with Content-Type: application/json");
  }
  let body: unknown;
  try { body = await c.req.json(); } catch { throw badRequest("Request body is not valid JSON"); }
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw badRequest("Request body must be a JSON object");
  return { ...(body as Record<string, unknown>), ...params };
}

function parse<S extends z.ZodType>(schema: S | undefined, raw: Record<string, unknown>): z.infer<S> {
  if (!schema) return {} as z.infer<S>;
  const r = schema.safeParse(raw);
  if (!r.success) {
    const issues = r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    throw badRequest(`Invalid ${issues.map((i) => i.path || "input").join(", ")}: ${issues[0]?.message ?? "check the input"}`, issues);
  }
  return r.data;
}

export function mount(app: Hono<AppEnv>, reg: Registry, deps: Deps) {
  for (const r of reg.routes) {
    const method = r.method.toLowerCase() as "get" | "post" | "patch" | "put" | "delete";
    app[method](r.path, async (c) => {
      const input = parse(r.input, await readInput(c, r.method, "body" in r && r.body === "raw"));
      const user = c.get("user");
      let out: unknown;
      if (r.auth === "user" || r.auth === "public") {
        if (r.auth === "user" && !user) throw unauthenticated();
        out = await deps.db.as(r.auth === "user" ? user : null, (q) => (r as DbRoute<z.ZodType>).handler({ input, q, user: user!, c, deps }), { timeoutMs: r.timeoutMs });
      } else {
        if (r.auth === "session" && !user) throw unauthenticated();
        out = await (r as RawRoute<z.ZodType>).handler({ input, user, c, deps });
      }
      if (out instanceof Response) return out;
      return c.json(out === undefined ? null : (out as object));
    });
  }
}

// ── shared input pieces ──
export const id = z.guid("Must be an id");
export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
export const optStr = z.string().trim().max(500).optional().transform((v) => (v ? v : undefined));
export const intQ = (d: number, max = 10_000) => z.coerce.number().int().min(0).max(max).default(d);
export const boolQ = z.enum(["true", "false", "1", "0"]).optional().transform((v) => v === "true" || v === "1");
export const obj = z.record(z.string(), z.unknown());
