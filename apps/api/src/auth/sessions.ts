import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Config } from "../config.js";
import type { AuthUser, Database } from "../lib/db.js";
import { newToken, sha256 } from "./crypto.js";

export const cookieName = (secure: boolean) => (secure ? "__Host-ms_session" : "ms_session");

interface Cached { user: AuthUser; at: number }

/** Opaque session tokens (32 random bytes). Only the sha256 is stored. Cookie for browsers, Bearer for apps and integrations. */
export class Sessions {
  private cache = new Map<string, Cached>();
  constructor(private db: Database, private cfg: Config) {}

  async create(userId: string, meta: { ua?: string; ip?: string }): Promise<{ token: string; id: string; expiresAt: Date }> {
    const token = newToken();
    const r = await this.db.pool.query(
      `insert into app_auth.sessions (user_id, token_hash, expires_at, user_agent, ip)
       values ($1, $2, now() + make_interval(days => $3::int), left($4, 300), left($5, 64)) returning id, expires_at`,
      [userId, sha256(token), Math.round(this.cfg.SESSION_TTL_DAYS), meta.ua ?? null, meta.ip ?? null],
    );
    return { token, id: r.rows[0].id, expiresAt: r.rows[0].expires_at };
  }

  async resolve(token: string): Promise<AuthUser | null> {
    if (!token || token.length > 200) return null;
    const key = sha256(token).toString("base64");
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 15_000) return hit.user;
    const r = await this.db.pool.query(
      `select s.id as session_id, s.last_seen_at < now() - interval '5 minutes' as stale, u.id, u.email, u.email_verified_at is not null as verified, u.phone
         from app_auth.sessions s join app_auth.users u on u.id = s.user_id
        where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now()
          and s.last_seen_at > now() - make_interval(days => $2::int) and not u.disabled`,
      [sha256(token), Math.round(this.cfg.SESSION_IDLE_DAYS)],
    );
    const row = r.rows[0];
    if (!row) { this.cache.delete(key); return null; }
    if (row.stale) await this.db.pool.query(`update app_auth.sessions set last_seen_at = now() where id = $1`, [row.session_id]);
    const user: AuthUser = { id: row.id, email: row.email, emailVerified: row.verified, phone: row.phone, sessionId: row.session_id };
    this.cache.set(key, { user, at: Date.now() });
    if (this.cache.size > 5000) this.cache.delete(this.cache.keys().next().value!);
    return user;
  }

  async revoke(sessionId: string) {
    await this.db.pool.query(`update app_auth.sessions set revoked_at = now() where id = $1 and revoked_at is null`, [sessionId]);
    this.forget((u) => u.sessionId === sessionId);
  }

  async revokeAll(userId: string, exceptSessionId?: string) {
    await this.db.pool.query(`update app_auth.sessions set revoked_at = now() where user_id = $1 and revoked_at is null and id is distinct from $2`, [userId, exceptSessionId ?? null]);
    this.forget((u) => u.id === userId && u.sessionId !== exceptSessionId);
  }

  private forget(pred: (u: AuthUser) => boolean) {
    for (const [k, v] of this.cache) if (pred(v.user)) this.cache.delete(k);
  }

  /** Token from Authorization: Bearer, else the session cookie. */
  read(c: Context): { token: string; via: "bearer" | "cookie" } | null {
    const auth = c.req.header("authorization");
    if (auth?.toLowerCase().startsWith("bearer ")) return { token: auth.slice(7).trim(), via: "bearer" };
    const t = getCookie(c, cookieName(this.cfg.cookieSecure)) ?? getCookie(c, cookieName(!this.cfg.cookieSecure));
    return t ? { token: t, via: "cookie" } : null;
  }

  setCookie(c: Context, token: string, expiresAt: Date) {
    setCookie(c, cookieName(this.cfg.cookieSecure), token, {
      httpOnly: true, secure: this.cfg.cookieSecure, sameSite: "Lax", path: "/", expires: expiresAt,
    });
  }

  clearCookie(c: Context) {
    deleteCookie(c, cookieName(this.cfg.cookieSecure), { path: "/", secure: this.cfg.cookieSecure });
  }
}
