import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { createApp } from "../src/app.js";
import { createNotifier } from "../src/auth/notify.js";
import { Sessions } from "../src/auth/sessions.js";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/db.js";
import { migrate } from "../src/migrate.js";
import { createStorage } from "../src/storage/index.js";

const PGHOST = process.env.PGHOST ?? "/tmp";
const PGPORT = process.env.PGPORT ?? "54329";
const PGUSER = process.env.PGUSER ?? "postgres";
export const adminUrl = (db: string) => `postgresql://${PGUSER}@localhost/${db}?host=${encodeURIComponent(PGHOST)}&port=${PGPORT}`;

/** Fresh database, migrated with the API's own migrator (plain-Postgres bootstrap included), and an API login that is only a member of medstar_api. */
export async function setup(extraEnv: Record<string, string> = {}) {
  const name = `medstar_api_test_${process.pid}_${Date.now() % 100000}`;
  const admin = new pg.Client({ connectionString: adminUrl("postgres") });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  await migrate({ url: adminUrl(name), seed: join(import.meta.dirname, "../../../supabase/seed.sql"), log: () => undefined });
  const a = new pg.Client({ connectionString: adminUrl(name) });
  await a.connect();
  await a.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'medstar_api_test_login') then create role medstar_api_test_login login; end if; end $$`);
  await a.query(`alter role medstar_api_test_login password 'medstar-test-only'`); // CI Postgres uses password auth over TCP
  await a.query(`grant medstar_api to medstar_api_test_login`);
  await a.query(`grant connect on database ${name} to medstar_api_test_login`);
  await a.end();

  const cfg = loadConfig({
    NODE_ENV: "test", DATABASE_URL: `postgresql://medstar_api_test_login:medstar-test-only@localhost/${name}?host=${encodeURIComponent(PGHOST)}&port=${PGPORT}`,
    STORAGE_DRIVER: process.env.TEST_STORAGE_DRIVER === "azure" ? "azure" : "fs", STORAGE_FS_ROOT: mkdtempSync(join(tmpdir(), "medstar-files-")),
    AZURE_STORAGE_CONNECTION_STRING: process.env.TEST_AZURE_STORAGE_CONNECTION_STRING, AZURE_STORAGE_CONTAINER: "medstar-api-test", APP_SECRET: "test-secret-test-secret-test-secret-123", AUTH_RATE_LIMIT_PER_MIN: "1000", ...extraEnv,
  });
  const db = new Database(cfg);
  const notify = createNotifier(cfg);
  const deps = { cfg, db, notify, storage: createStorage(cfg), sessions: new Sessions(db, cfg) };
  const { app, registry } = createApp(deps);

  const teardown = async () => {
    await db.end();
    const c = new pg.Client({ connectionString: adminUrl("postgres") });
    await c.connect();
    await c.query(`drop database if exists ${name} with (force)`);
    await c.end();
  };
  const sql = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: adminUrl(name) });
    await c.connect();
    try { return (await c.query(text, params)).rows; } finally { await c.end(); }
  };
  return { app, registry, deps, notify, db, teardown, sql, dbName: name };
}

export type Ctx = Awaited<ReturnType<typeof setup>>;

/** A browser-like client: keeps the session cookie and sends x-medstar-client on writes. */
export function browser(ctx: Ctx) {
  let cookie = "";
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const init: RequestInit = { method, headers: { ...(cookie ? { cookie } : {}), ...(method === "GET" ? {} : { "x-medstar-client": "web" }), ...headers } };
    if (body !== undefined && !(body instanceof Uint8Array)) { init.body = JSON.stringify(body); (init.headers as Record<string, string>)["content-type"] = "application/json"; }
    if (body instanceof Uint8Array) init.body = body;
    const res = await ctx.app.request(path, init);
    const set = res.headers.getSetCookie?.() ?? [];
    for (const s of set) {
      const [pair] = s.split(";");
      const [k, v] = pair!.split("=");
      if (k?.includes("ms_session")) cookie = v && !/max-age=0/i.test(s) && !/expires=Thu, 01 Jan 1970/i.test(s) ? `${k}=${v}` : "";
    }
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, body: json, res };
  };
  return {
    get: (p: string) => call("GET", p), post: (p: string, b: unknown = {}) => call("POST", p, b), patch: (p: string, b: unknown) => call("PATCH", p, b),
    del: (p: string) => call("DELETE", p), put: (p: string, bytes: Uint8Array, type: string) => call("PUT", p, bytes, { "content-type": type }),
    raw: call, get cookie() { return cookie; }, set cookie(v: string) { cookie = v; },
  };
}

export const lastCode = (ctx: Ctx, to: string) => {
  const m = [...ctx.notify.outbox].reverse().find((x) => x.to === to);
  return m?.channel === "sms" ? m.text : m?.text.match(/\b(\d{6})\b/)?.[1];
};

/** Sign up + verify; returns a signed-in browser. */
export async function signUp(ctx: Ctx, email: string, password = "Chennai#2026") {
  const b = browser(ctx);
  const r = await b.post("/v1/auth/signup", { email, password });
  if (r.status !== 200 || r.body.status !== "verify_email") throw new Error(`signup ${r.status} ${JSON.stringify(r.body)}`);
  const v = await b.post("/v1/auth/verify-email", { email, code: lastCode(ctx, email) });
  if (v.status !== 200) throw new Error(`verify ${v.status} ${JSON.stringify(v.body)}`);
  return b;
}

export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
