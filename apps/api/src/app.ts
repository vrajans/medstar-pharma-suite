import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { authRoutes } from "./auth/routes.js";
import { ApiError, toApiError } from "./lib/errors.js";
import { mount, Registry, type AppEnv, type Deps } from "./lib/route.js";
import { openApi } from "./openapi.js";
import { allRoutes } from "./routes/index.js";

export const VERSION = "0.7.0";

export function buildRegistry() {
  const reg = new Registry();
  authRoutes(reg);
  allRoutes(reg);
  return reg;
}

export function createApp(deps: Deps) {
  const { cfg } = deps;
  const app = new Hono<AppEnv>();
  const reg = buildRegistry();
  const log = (level: string, o: object) => { if (cfg.NODE_ENV !== "test" || level === "error") console[level === "error" ? "error" : "log"](JSON.stringify({ level, ...o })); };

  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("reqId", c.req.header("x-request-id")?.slice(0, 64) || randomUUID());
    const fwd = cfg.TRUST_PROXY ? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() : undefined;
    c.set("ip", fwd || c.req.header("x-real-ip") || "unknown");
    const t = performance.now();
    await next();
    c.header("x-request-id", c.get("reqId"));
    if (!c.req.path.startsWith("/health")) log("info", { msg: "request", id: c.get("reqId"), method: c.req.method, path: c.req.path.replace(/\/dl\/[^/]+$/, "/dl/…"), status: c.res.status, ms: Math.round(performance.now() - t), user: c.get("user")?.id });
  });
  app.use("*", secureHeaders({ crossOriginResourcePolicy: "same-site", referrerPolicy: "no-referrer" }));
  app.use("*", cors({
    origin: (o) => (cfg.WEB_ORIGINS.includes(o) ? o : null),
    credentials: true,
    allowHeaders: ["content-type", "authorization", "x-medstar-client", "x-request-id"],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    exposeHeaders: ["x-request-id"],
    maxAge: 600,
  }));

  // who is calling
  app.use("/v1/*", async (c, next) => {
    c.set("user", null);
    c.set("authVia", null);
    const t = deps.sessions.read(c);
    if (t) {
      const u = await deps.sessions.resolve(t.token);
      if (u) { c.set("user", u); c.set("authVia", t.via); }
      else if (t.via === "bearer") throw new ApiError(401, "UNAUTHENTICATED", "Your session has expired. Please sign in again.");
    }
    // CSRF: browser requests that change data must carry our header (a cross-site form can't) and, if sent, an allowed Origin.
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.get("authVia") !== "bearer") {
      if (!c.req.header("x-medstar-client")) throw new ApiError(403, "CSRF", "Missing x-medstar-client header");
      const origin = c.req.header("origin");
      if (origin && cfg.WEB_ORIGINS.length && !cfg.WEB_ORIGINS.includes(origin)) throw new ApiError(403, "CSRF", "Origin not allowed");
    }
    await next();
  });

  app.get("/health", async (c) => {
    const db = await deps.db.ping();
    return c.json({ ok: db, db: db ? "up" : "down", version: VERSION, storage: deps.storage.driver }, db ? 200 : 503);
  });
  app.get("/v1/openapi.json", (c) => c.json(openApi(reg, VERSION)));

  mount(app, reg, deps);

  app.notFound((c) => c.json({ error: { code: "NOT_FOUND", message: `No route ${c.req.method} ${c.req.path}` } }, 404));
  app.onError((e, c) => {
    const r = toApiError(e);
    if (r.log) log("error", { msg: "request failed", id: c.get("reqId"), path: c.req.path, err: e instanceof Error ? e.message : String(e), code: (e as { code?: string }).code, stack: e instanceof Error ? e.stack?.split("\n").slice(0, 4).join(" | ") : undefined });
    if (r.status === 500) r.body.error.message += ` (ref ${c.get("reqId")})`;
    return c.json(r.body, r.status as 400);
  });

  return { app, registry: reg };
}
