import type { Context } from "hono";
import type pg from "pg";
import { z } from "zod";
import { ApiError, badRequest, unauthenticated } from "../lib/errors.js";
import { RateLimiter } from "../lib/ratelimit.js";
import { Registry, type AppEnv, type Deps } from "../lib/route.js";
import { burnPasswordTime, hashPassword, newOtp, otpHash, passwordProblem, verifyPassword } from "./crypto.js";

const email = z.string().trim().toLowerCase().email("Enter a valid email").max(254);
const password = z.string().min(1, "Enter your password").max(128);
const code = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code");
const client = z.enum(["web", "app"]).default("web");

/** Indian mobile numbers: 98400 12345 / +91 98400 12345 / 919840012345 → 919840012345. */
export function normalizePhone(raw: string): string | null {
  const d = raw.replace(/\D/g, "");
  if (/^[6-9]\d{9}$/.test(d)) return `91${d}`;
  if (/^0[6-9]\d{9}$/.test(d)) return `91${d.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(d)) return d;
  return null;
}
const phone = z.string().transform((v, ctx) => {
  const p = normalizePhone(v);
  if (!p) { ctx.addIssue({ code: "custom", message: "Enter a 10-digit mobile number" }); return z.NEVER; }
  return p;
});

const MAX_FAILS = 10, LOCK_MINUTES = 15, OTP_MINUTES = 10, OTP_MAX_ATTEMPTS = 5, OTP_SENDS_PER_HOUR = 5;
type Purpose = "verify_email" | "login" | "reset_password" | "verify_phone";

interface UserRow { id: string; email: string; phone: string | null; password_hash: string | null; email_verified_at: Date | null; disabled: boolean; failed_logins: number; locked_until: Date | null }


function meta(c: Context<AppEnv>) { return { ip: c.get("ip"), ua: c.req.header("user-agent") }; }

async function event(c: pg.PoolClient, kind: string, m: { userId?: string | null; email?: string | null; ip?: string; ua?: string }) {
  await c.query(`insert into app_auth.events (user_id, email, kind, ip, user_agent) values ($1, $2, $3, left($4, 64), left($5, 300))`, [m.userId ?? null, m.email ?? null, kind, m.ip ?? null, m.ua ?? null]);
}

async function issueOtp(deps: Deps, c: pg.PoolClient, purpose: Purpose, channel: "email" | "sms", target: string, userId: string | null) {
  const recent = await c.query(`select count(*)::int as n from app_auth.otp_codes where target = $1 and purpose = $2 and created_at > now() - interval '1 hour'`, [target, purpose]);
  if (recent.rows[0].n >= OTP_SENDS_PER_HOUR) throw new ApiError(429, "RATE_LIMITED", "Too many codes requested. Try again in an hour.");
  const otp = newOtp();
  await c.query(`update app_auth.otp_codes set consumed_at = now() where target = $1 and purpose = $2 and consumed_at is null`, [target, purpose]);
  await c.query(
    `insert into app_auth.otp_codes (purpose, channel, target, user_id, code_hash, expires_at) values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6::int))`,
    [purpose, channel, target, userId, otpHash(deps.cfg.APP_SECRET, purpose, target, otp), OTP_MINUTES],
  );
  const what = { verify_email: "verify your email", login: "sign in", reset_password: "reset your password", verify_phone: "verify your mobile number" }[purpose];
  if (channel === "email") {
    await deps.notify.email(target, `MedStar code: ${otp}`, `Your MedStar code to ${what} is ${otp}.\n\nIt expires in ${OTP_MINUTES} minutes. If you did not ask for it, ignore this email.`);
  } else {
    await deps.notify.sms(target, otp);
  }
}

/** Returns the user id the code was issued for, or throws. Consumes the code. */
async function checkOtp(deps: Deps, c: pg.PoolClient, purpose: Purpose, target: string, otp: string): Promise<string | null> {
  const r = await c.query(
    `select id, user_id, code_hash, attempts from app_auth.otp_codes
      where target = $1 and purpose = $2 and consumed_at is null and expires_at > now() order by created_at desc limit 1 for update`,
    [target, purpose],
  );
  const row = r.rows[0];
  const bad = () => new ApiError(400, "OTP_INVALID", "That code is wrong or has expired. Ask for a new one.");
  if (!row) throw bad();
  if (row.attempts >= OTP_MAX_ATTEMPTS) { await c.query(`update app_auth.otp_codes set consumed_at = now() where id = $1`, [row.id]); throw bad(); }
  const want = otpHash(deps.cfg.APP_SECRET, purpose, target, otp);
  if (!want.equals(row.code_hash)) {
    await c.query(`update app_auth.otp_codes set attempts = attempts + 1 where id = $1`, [row.id]);
    throw bad();
  }
  await c.query(`update app_auth.otp_codes set consumed_at = now() where id = $1`, [row.id]);
  return row.user_id;
}

async function startSession(deps: Deps, c: Context<AppEnv>, userId: string, mode: "web" | "app") {
  const s = await deps.sessions.create(userId, meta(c));
  const u = await deps.db.pool.query(`select id, email, phone, email_verified_at is not null as "emailVerified" from app_auth.users where id = $1`, [userId]);
  if (mode === "web") deps.sessions.setCookie(c, s.token, s.expiresAt);
  return { status: "signed_in" as const, user: u.rows[0], expiresAt: s.expiresAt, ...(mode === "app" ? { token: s.token } : {}) };
}

export function authRoutes(reg: Registry) {
  const T = "Sign-in";
  let ipLimiter: RateLimiter | null = null, targetLimiter: RateLimiter | null = null;
  const limit = (c: Context<AppEnv>, target?: string) => {
    const per = c.get("deps").cfg.AUTH_RATE_LIMIT_PER_MIN;
    ipLimiter ??= new RateLimiter(per, 60_000);                // auth calls per IP per minute
    targetLimiter ??= new RateLimiter(20, 15 * 60_000);       // attempts per email / phone per 15 minutes
    ipLimiter.check(`ip:${c.get("ip")}`);
    if (target) targetLimiter.check(`t:${target}`);
  };

  reg.raw({
    id: "auth.signup", method: "POST", path: "/v1/auth/signup", tag: T, auth: "none",
    summary: "Create an account. Sends a 6-digit email code unless AUTH_AUTO_VERIFY_EMAIL is on.",
    input: z.object({ email, password, invitation: z.guid().optional(), client }),
    handler: async ({ input, c, deps }) => {
      limit(c, input.email);
      const problem = passwordProblem(input.password, input.email);
      if (problem) throw badRequest(problem);
      return deps.db.system(async (db) => {
        if (!deps.cfg.AUTH_ALLOW_SIGNUP) {
          const inv = input.invitation
            ? (await db.query(`select app_auth.invitation_open($1, $2) as ok`, [input.invitation, input.email])).rows[0].ok
            : false;
          if (!inv) throw new ApiError(403, "SIGNUP_CLOSED", "Sign-up is by invitation only. Ask your pharmacy owner for an invite link.");
        }
        const existing = await db.query<UserRow>(`select * from app_auth.users where email = $1 for update`, [input.email]);
        const hash = await hashPassword(input.password);
        let userId: string;
        if (existing.rows[0]) {
          if (existing.rows[0].email_verified_at) throw new ApiError(409, "ACCOUNT_EXISTS", "An account with this email already exists. Sign in instead, or reset the password.");
          userId = existing.rows[0].id;   // unverified: whoever proves the email owns the account
          await db.query(`update app_auth.users set password_hash = $2, updated_at = now() where id = $1`, [userId, hash]);
        } else {
          const r = await db.query(`insert into app_auth.users (email, password_hash) values ($1, $2) returning id`, [input.email, hash]);
          userId = r.rows[0].id;
        }
        await event(db, "signup", { userId, email: input.email, ...meta(c) });
        if (deps.cfg.AUTH_AUTO_VERIFY_EMAIL) {
          await db.query(`update app_auth.users set email_verified_at = now() where id = $1`, [userId]);
          return { signedIn: true, userId };
        }
        await issueOtp(deps, db, "verify_email", "email", input.email, userId);
        return { signedIn: false, userId };
      }).then(async (r) => (r.signedIn ? startSession(deps, c, r.userId, input.client) : { status: "verify_email" as const, email: input.email }));
    },
  });

  reg.raw({
    id: "auth.verifyEmail", method: "POST", path: "/v1/auth/verify-email", tag: T, auth: "none",
    summary: "Confirm the email with the 6-digit code and sign in.",
    input: z.object({ email, code, client }),
    handler: async ({ input, c, deps }) => {
      limit(c, input.email);
      const userId = await deps.db.system(async (db) => {
        const uid = await checkOtp(deps, db, "verify_email", input.email, input.code);
        const r = await db.query(`update app_auth.users set email_verified_at = coalesce(email_verified_at, now()), updated_at = now() where email = $1 and ($2::uuid is null or id = $2) returning id`, [input.email, uid]);
        if (!r.rows[0]) throw new ApiError(400, "OTP_INVALID", "That code is wrong or has expired.");
        await event(db, "verify_email", { userId: r.rows[0].id, email: input.email, ...meta(c) });
        return r.rows[0].id as string;
      });
      return startSession(deps, c, userId, input.client);
    },
  });

  reg.raw({
    id: "auth.resendCode", method: "POST", path: "/v1/auth/resend-code", tag: T, auth: "none",
    summary: "Send a new email verification code.",
    input: z.object({ email }),
    handler: async ({ input, c, deps }) => {
      limit(c, input.email);
      await deps.db.system(async (db) => {
        const u = await db.query<UserRow>(`select * from app_auth.users where email = $1`, [input.email]);
        if (u.rows[0] && !u.rows[0].email_verified_at) await issueOtp(deps, db, "verify_email", "email", input.email, u.rows[0].id);
      });
      return { ok: true };
    },
  });

  reg.raw({
    id: "auth.login", method: "POST", path: "/v1/auth/login", tag: T, auth: "none",
    summary: "Sign in with email and password. 10 wrong passwords lock the account for 15 minutes.",
    input: z.object({ email, password, client }),
    handler: async ({ input, c, deps }) => {
      limit(c, input.email);
      const m = meta(c);
      const res = await deps.db.system(async (db) => {
        const u = (await db.query<UserRow>(`select * from app_auth.users where email = $1 for update`, [input.email])).rows[0];
        if (!u) { await burnPasswordTime(input.password); await event(db, "login_unknown_email", { email: input.email, ...m }); return { kind: "bad" as const }; }
        if (u.disabled) return { kind: "disabled" as const };
        if (u.locked_until && u.locked_until > new Date()) return { kind: "locked" as const, until: u.locked_until };
        const v = await verifyPassword(input.password, u.password_hash);
        if (!v.ok) {
          const fails = u.failed_logins + 1;
          await db.query(`update app_auth.users set failed_logins = $2::int, locked_until = case when $5::int >= $3::int then now() + make_interval(mins => $4::int) else null end where id = $1`, [u.id, fails >= MAX_FAILS ? 0 : fails, MAX_FAILS, LOCK_MINUTES, fails]);
          await event(db, fails >= MAX_FAILS ? "login_locked" : "login_failed", { userId: u.id, email: u.email, ...m });
          return { kind: "bad" as const };
        }
        await db.query(`update app_auth.users set failed_logins = 0, locked_until = null${v.rehash ? ", password_hash = $2" : ""} where id = $1`, v.rehash ? [u.id, await hashPassword(input.password)] : [u.id]);
        if (!u.email_verified_at) {
          if (deps.cfg.AUTH_AUTO_VERIFY_EMAIL) await db.query(`update app_auth.users set email_verified_at = now() where id = $1`, [u.id]);
          else { await issueOtp(deps, db, "verify_email", "email", u.email, u.id); return { kind: "verify" as const }; }
        }
        await event(db, "login", { userId: u.id, email: u.email, ...m });
        return { kind: "ok" as const, userId: u.id };
      });
      if (res.kind === "bad") throw new ApiError(401, "INVALID_LOGIN", "Wrong email or password");
      if (res.kind === "disabled") throw new ApiError(403, "ACCOUNT_DISABLED", "This account is disabled. Contact your pharmacy owner.");
      if (res.kind === "locked") throw new ApiError(429, "ACCOUNT_LOCKED", `Too many wrong passwords. Try again after ${res.until.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} or reset your password.`);
      if (res.kind === "verify") return { status: "verify_email", email: input.email };
      return startSession(deps, c, res.userId, input.client);
    },
  });

  reg.raw({
    id: "auth.otpRequest", method: "POST", path: "/v1/auth/otp/request", tag: T, auth: "none",
    summary: "Send a one-time sign-in code by email or SMS. Always answers ok, so it does not reveal which accounts exist.",
    input: z.union([z.object({ email }), z.object({ phone })]),
    handler: async ({ input, c, deps }) => {
      const byPhone = "phone" in input;
      const target = byPhone ? input.phone : input.email;
      limit(c, target);
      if (byPhone && !deps.notify.smsEnabled) throw new ApiError(400, "SMS_DISABLED", "SMS codes are not set up yet. Use your email.");
      await deps.db.system(async (db) => {
        const u = (await db.query<UserRow>(byPhone ? `select * from app_auth.users where phone = $1 and phone_verified_at is not null` : `select * from app_auth.users where email = $1`, [target])).rows[0];
        if (u && !u.disabled) await issueOtp(deps, db, "login", byPhone ? "sms" : "email", target, u.id);
      });
      return { ok: true };
    },
  });

  reg.raw({
    id: "auth.otpVerify", method: "POST", path: "/v1/auth/otp/verify", tag: T, auth: "none",
    summary: "Sign in with the one-time code.",
    input: z.union([z.object({ email, code, client }), z.object({ phone, code, client })]),
    handler: async ({ input, c, deps }) => {
      const byPhone = "phone" in input;
      const target = byPhone ? input.phone : input.email;
      limit(c, target);
      const userId = await deps.db.system(async (db) => {
        const uid = await checkOtp(deps, db, "login", target, input.code);
        if (!uid) throw new ApiError(400, "OTP_INVALID", "That code is wrong or has expired.");
        // an emailed code proves the mailbox, so it also verifies the email
        if (!byPhone) await db.query(`update app_auth.users set email_verified_at = coalesce(email_verified_at, now()) where id = $1`, [uid]);
        const u = await db.query(`select disabled from app_auth.users where id = $1`, [uid]);
        if (u.rows[0]?.disabled) throw new ApiError(403, "ACCOUNT_DISABLED", "This account is disabled.");
        await event(db, byPhone ? "login_sms_otp" : "login_email_otp", { userId: uid, ...meta(c) });
        return uid;
      });
      return startSession(deps, c, userId, input.client);
    },
  });

  reg.raw({
    id: "auth.forgot", method: "POST", path: "/v1/auth/password/forgot", tag: T, auth: "none",
    summary: "Email a password-reset code. Always answers ok.",
    input: z.object({ email }),
    handler: async ({ input, c, deps }) => {
      limit(c, input.email);
      await deps.db.system(async (db) => {
        const u = (await db.query<UserRow>(`select * from app_auth.users where email = $1`, [input.email])).rows[0];
        if (u && !u.disabled) await issueOtp(deps, db, "reset_password", "email", input.email, u.id);
      });
      return { ok: true };
    },
  });

  reg.raw({
    id: "auth.reset", method: "POST", path: "/v1/auth/password/reset", tag: T, auth: "none",
    summary: "Set a new password with the emailed code. Signs out every other device.",
    input: z.object({ email, code, password, client }),
    handler: async ({ input, c, deps }) => {
      limit(c, input.email);
      const problem = passwordProblem(input.password, input.email);
      if (problem) throw badRequest(problem);
      const hash = await hashPassword(input.password);
      const userId = await deps.db.system(async (db) => {
        const uid = await checkOtp(deps, db, "reset_password", input.email, input.code);
        if (!uid) throw new ApiError(400, "OTP_INVALID", "That code is wrong or has expired.");
        await db.query(`update app_auth.users set password_hash = $2, email_verified_at = coalesce(email_verified_at, now()), failed_logins = 0, locked_until = null, updated_at = now() where id = $1`, [uid, hash]);
        await event(db, "password_reset", { userId: uid, email: input.email, ...meta(c) });
        return uid;
      });
      await deps.sessions.revokeAll(userId);
      return startSession(deps, c, userId, input.client);
    },
  });

  reg.raw({
    id: "auth.changePassword", method: "POST", path: "/v1/auth/password/change", tag: T, auth: "session",
    summary: "Change the password. Signs out every other device.",
    input: z.object({ current: password, password }),
    handler: async ({ input, user, c, deps }) => {
      limit(c, user!.email);
      const problem = passwordProblem(input.password, user!.email);
      if (problem) throw badRequest(problem);
      await deps.db.system(async (db) => {
        const u = (await db.query<UserRow>(`select * from app_auth.users where id = $1 for update`, [user!.id])).rows[0]!;
        if (!(await verifyPassword(input.current, u.password_hash)).ok) throw new ApiError(400, "INVALID_LOGIN", "The current password is wrong");
        await db.query(`update app_auth.users set password_hash = $2, updated_at = now() where id = $1`, [u.id, await hashPassword(input.password)]);
        await event(db, "password_change", { userId: u.id, email: u.email, ...meta(c) });
      });
      await deps.sessions.revokeAll(user!.id, user!.sessionId);
      return { ok: true };
    },
  });

  reg.raw({
    id: "auth.phoneRequest", method: "POST", path: "/v1/auth/phone/request", tag: T, auth: "session",
    summary: "Add a mobile number for SMS sign-in: sends a code to it.",
    input: z.object({ phone }),
    handler: async ({ input, user, c, deps }) => {
      limit(c, input.phone);
      if (!deps.notify.smsEnabled) throw new ApiError(400, "SMS_DISABLED", "SMS codes are not set up yet.");
      await deps.db.system(async (db) => {
        const taken = await db.query(`select 1 from app_auth.users where phone = $1 and id <> $2`, [input.phone, user!.id]);
        if (taken.rowCount) throw new ApiError(409, "PHONE_TAKEN", "This number is already linked to another account.");
        await issueOtp(deps, db, "verify_phone", "sms", input.phone, user!.id);
      });
      return { ok: true };
    },
  });

  reg.raw({
    id: "auth.phoneVerify", method: "POST", path: "/v1/auth/phone/verify", tag: T, auth: "session",
    summary: "Confirm the mobile number with the code.",
    input: z.object({ phone, code }),
    handler: async ({ input, user, c, deps }) => {
      limit(c, input.phone);
      await deps.db.system(async (db) => {
        const uid = await checkOtp(deps, db, "verify_phone", input.phone, input.code);
        if (uid !== user!.id) throw new ApiError(400, "OTP_INVALID", "That code is wrong or has expired.");
        await db.query(`update app_auth.users set phone = $2, phone_verified_at = now(), updated_at = now() where id = $1`, [user!.id, input.phone]);
        await event(db, "phone_verified", { userId: user!.id, ...meta(c) });
      });
      await deps.sessions.revokeAll(user!.id, user!.sessionId); // drop cached user objects carrying the old phone
      return { ok: true, phone: input.phone };
    },
  });

  reg.raw({
    id: "auth.session", method: "GET", path: "/v1/auth/session", tag: T, auth: "none",
    summary: "The signed-in user, or 401.",
    handler: async ({ user }) => {
      if (!user) throw unauthenticated();
      return { user: { id: user.id, email: user.email, emailVerified: user.emailVerified, phone: user.phone } };
    },
  });

  reg.raw({
    id: "auth.logout", method: "POST", path: "/v1/auth/logout", tag: T, auth: "none",
    summary: "Sign out this device.",
    handler: async ({ user, c, deps }) => {
      if (user) await deps.sessions.revoke(user.sessionId);
      deps.sessions.clearCookie(c);
      return { ok: true };
    },
  });

  reg.raw({
    id: "auth.sessions", method: "GET", path: "/v1/auth/sessions", tag: T, auth: "session",
    summary: "Devices signed in to this account.",
    handler: async ({ user, deps }) => {
      const r = await deps.db.pool.query(
        `select id, created_at as "createdAt", last_seen_at as "lastSeenAt", user_agent as "userAgent", ip, id = $2 as current
           from app_auth.sessions where user_id = $1 and revoked_at is null and expires_at > now() order by last_seen_at desc`, [user!.id, user!.sessionId]);
      return r.rows;
    },
  });

  reg.raw({
    id: "auth.revokeSession", method: "DELETE", path: "/v1/auth/sessions/:id", tag: T, auth: "session",
    summary: "Sign out one device, or all other devices with id=others.",
    input: z.object({ id: z.union([z.guid(), z.literal("others")]) }),
    handler: async ({ input, user, deps }) => {
      if (input.id === "others") { await deps.sessions.revokeAll(user!.id, user!.sessionId); return { ok: true }; }
      const r = await deps.db.pool.query(`select 1 from app_auth.sessions where id = $1 and user_id = $2`, [input.id, user!.id]);
      if (!r.rowCount) throw new ApiError(404, "NOT_FOUND", "Session not found");
      await deps.sessions.revoke(input.id);
      return { ok: true };
    },
  });
}
