import pg from "pg";
import type { Config } from "../config.js";
import { ApiError } from "./errors.js";

export interface AuthUser { id: string; email: string; emailVerified: boolean; phone: string | null; sessionId: string }

/** Query helpers bound to one request transaction. Every helper returns JSON exactly as PostgREST did (json_agg / to_json). */
export interface Q {
  /** SELECT → array of row objects. */
  rows<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** SELECT → first row object or null. */
  one<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  /** SELECT count(*) → number. */
  count(sql: string, params?: unknown[]): Promise<number>;
  /** Call public.<fn>(name => value, …). JSON args are serialised, defaults left out. */
  rpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T>;
  raw: pg.PoolClient;
}

interface FnArg { name: string; type: string }
interface FnSig { name: string; retset: boolean; isVoid: boolean; args: FnArg[] }

const IDENT = /^[a-z_][a-z0-9_]*$/;

export class Database {
  readonly pool: pg.Pool;
  private sigs: Map<string, FnSig[]> | null = null;

  constructor(cfg: Pick<Config, "DATABASE_URL" | "DATABASE_POOL_MAX" | "DATABASE_SSL">) {
    const url = new URL(cfg.DATABASE_URL);
    const local = ["localhost", "127.0.0.1", "::1", ""].includes(url.hostname) || url.hostname.startsWith("/") || url.searchParams.has("host");
    const ssl = cfg.DATABASE_SSL === "disable" ? false : cfg.DATABASE_SSL === "require" || !local ? { rejectUnauthorized: false } : false;
    this.pool = new pg.Pool({ connectionString: cfg.DATABASE_URL, max: cfg.DATABASE_POOL_MAX, ssl, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
    this.pool.on("error", (e) => console.error(JSON.stringify({ level: "error", msg: "pg pool error", err: e.message })));
  }

  /** Checks the API can switch to the RLS roles and read app_auth; throws a readable error otherwise. */
  async selfCheck(): Promise<{ user: string; superuser: boolean; bypassRls: boolean; version: string }> {
    const r = await this.pool.query(`select current_user as "user", r.rolsuper as superuser, r.rolbypassrls as "bypassRls",
        current_setting('server_version') as version,
        pg_has_role(current_user, 'authenticated', 'MEMBER') as can_auth,
        pg_has_role(current_user, 'anon', 'MEMBER') as can_anon,
        has_schema_privilege(current_user, 'app_auth', 'USAGE') as can_app_auth,
        exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'auth' and p.proname = 'uid') as has_uid
      from pg_roles r where r.rolname = current_user`).catch((e: Error) => { throw new Error(`Database check failed: ${e.message}. Has the migration been run (pnpm --filter @medstar/api migrate)?`); });
    const row = r.rows[0];
    const missing = [
      !row.has_uid && "auth.uid() is missing — run the migrator, which installs db/bootstrap/plain-postgres.sql on plain Postgres",
      !row.can_app_auth && `role ${row.user} has no access to schema app_auth — run scripts/deploy/create-api-db-user.sql or connect as the schema owner`,
      !row.can_auth && `role ${row.user} cannot SET ROLE authenticated — grant it: grant authenticated, anon to ${row.user}`,
      !row.can_anon && `role ${row.user} cannot SET ROLE anon`,
    ].filter(Boolean);
    if (missing.length) throw new Error(`Database is not ready for the API:\n  ${missing.join("\n  ")}`);
    return { user: row.user, superuser: row.superuser, bypassRls: row.bypassRls, version: row.version };
  }

  private async loadSigs(client: pg.PoolClient) {
    const r = await client.query<{ name: string; retset: boolean; is_void: boolean; args: FnArg[] }>(`
      select p.proname as name, p.proretset as retset, p.prorettype = 'void'::regtype as is_void,
        (select coalesce(json_agg(json_build_object('name', a.name, 'type', format_type(a.typ, null)) order by a.ord), '[]'::json)
           from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[]), p.proargnames,
                       coalesce(p.proargmodes, array_fill('i'::"char", array[cardinality(p.proargtypes::oid[])]))) with ordinality a(typ, name, mode, ord)
          where a.mode in ('i', 'b', 'v')) as args
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind = 'f'`);
    const m = new Map<string, FnSig[]>();
    for (const row of r.rows) {
      const list = m.get(row.name) ?? [];
      list.push({ name: row.name, retset: row.retset, isVoid: row.is_void, args: row.args });
      m.set(row.name, list);
    }
    this.sigs = m;
  }

  private async sig(client: pg.PoolClient, fn: string, keys: string[]): Promise<FnSig> {
    if (!IDENT.test(fn)) throw new Error(`bad function name ${fn}`);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.sigs || attempt === 1) await this.loadSigs(client);
      const cands = (this.sigs!.get(fn) ?? []).filter((s) => keys.every((k) => s.args.some((a) => a.name === k)));
      cands.sort((a, b) => a.args.length - b.args.length);
      if (cands[0]) return cands[0];
    }
    throw new ApiError(500, "INTERNAL", `Database function ${fn}(${keys.join(", ")}) not found — is the database migrated?`);
  }

  private makeQ(client: pg.PoolClient): Q {
    const q: Q = {
      raw: client,
      rows: async <T>(sql: string, params: unknown[] = []) => {
        const r = await client.query(`with t as (${sql}) select coalesce(json_agg(t), '[]'::json) as r from t`, params);
        return r.rows[0].r as T[];
      },
      one: async <T>(sql: string, params: unknown[] = []) => {
        const r = await client.query(`with t as (${sql}) select row_to_json(t) as r from t limit 1`, params);
        return (r.rows[0]?.r ?? null) as T | null;
      },
      count: async (sql: string, params: unknown[] = []) => {
        const r = await client.query(`with t as (${sql}) select count(*)::int as n from t`, params);
        return r.rows[0].n as number;
      },
      rpc: async <T>(fn: string, args: Record<string, unknown> = {}) => {
        const entries = Object.entries(args).filter(([, v]) => v !== undefined);
        const s = await this.sig(client, fn, entries.map(([k]) => k));
        const params: unknown[] = [];
        const named = entries.map(([k, v]) => {
          const a = s.args.find((x) => x.name === k)!;
          const isJson = a.type === "jsonb" || a.type === "json";
          params.push(v === null ? null : isJson ? JSON.stringify(v) : a.type.endsWith("[]") ? v : typeof v === "object" ? JSON.stringify(v) : v);
          return `${k} => $${params.length}::${a.type}`;
        });
        const call = `public.${fn}(${named.join(", ")})`;
        if (s.isVoid) { await client.query(`select ${call}`, params); return null as T; }
        const sql = s.retset ? `select coalesce(json_agg(t), '[]'::json) as r from ${call} t` : `select to_json(${call}) as r`;
        const r = await client.query(sql, params);
        return r.rows[0].r as T;
      },
    };
    return q;
  }

  /**
   * Runs fn in one transaction as the signed-in user (role `authenticated`, auth.uid() = user.id) or as `anon`.
   * Row-level security and the security-definer checks in the database decide what the user may see and do.
   */
  async as<T>(user: AuthUser | null, fn: (q: Q) => Promise<T>, opts: { timeoutMs?: number } = {}): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const claims = user
        ? { sub: user.id, role: "authenticated", aud: "authenticated", ...(user.emailVerified ? { email: user.email } : {}), ...(user.phone ? { phone: user.phone } : {}), session_id: user.sessionId }
        : { role: "anon" };
      await client.query(
        `select set_config('role', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.jwt.claim.sub', $3, true),
                set_config('statement_timeout', $4, true), set_config('timezone', 'UTC', true)`,
        [user ? "authenticated" : "anon", JSON.stringify(claims), user?.id ?? "", String(opts.timeoutMs ?? 30_000)],
      );
      const out = await fn(this.makeQ(client));
      await client.query("commit");
      return out;
    } catch (e) {
      await client.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /** Runs fn as the API's own role (sign-in tables only; no access to business tables). */
  async system<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const out = await fn(client);
      await client.query("commit");
      return out;
    } catch (e) {
      await client.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<boolean> {
    try { await this.pool.query("select 1"); return true; } catch { return false; }
  }

  end() { return this.pool.end(); }
}
