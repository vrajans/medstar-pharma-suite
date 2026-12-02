import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";

// scrypt N=2^15, r=8, p=1 → 32 MiB per hash, ~50–100 ms on a small cloud CPU. Stored as scrypt$N$r$p$salt$hash (base64url).
const N = 32768, R = 8, P = 1, KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;

function scryptAsync(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((res, rej) => scrypt(password.normalize("NFKC"), salt, KEYLEN, { N: n, r, p, maxmem: MAXMEM }, (e, k) => (e ? rej(e) : res(k))));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

/** Verifies scrypt hashes and bcrypt hashes carried over from Supabase Auth. `rehash` = true when the hash should be upgraded. */
export async function verifyPassword(password: string, stored: string | null): Promise<{ ok: boolean; rehash: boolean }> {
  if (!stored) return { ok: false, rehash: false };
  if (stored.startsWith("scrypt$")) {
    const [, n, r, p, salt, hash] = stored.split("$");
    if (!n || !r || !p || !salt || !hash) return { ok: false, rehash: false };
    const want = Buffer.from(hash, "base64url");
    const got = await scryptAsync(password, Buffer.from(salt, "base64url"), Number(n), Number(r), Number(p));
    const ok = got.length === want.length && timingSafeEqual(got, want);
    return { ok, rehash: ok && Number(n) < N };
  }
  if (/^\$2[aby]\$/.test(stored)) {
    const ok = await bcrypt.compare(password, stored);
    return { ok, rehash: ok };
  }
  return { ok: false, rehash: false };
}

/** Constant-time dummy work so unknown emails take as long as wrong passwords. */
let dummy: string | null = null;
export async function burnPasswordTime(password: string) {
  dummy ??= await hashPassword("not-a-real-password");
  await verifyPassword(password, dummy);
}

export const newToken = () => randomBytes(32).toString("base64url");
export const sha256 = (s: string) => createHash("sha256").update(s).digest();
export const newOtp = () => String(randomInt(0, 1_000_000)).padStart(6, "0");
export const otpHash = (secret: string, purpose: string, target: string, code: string) =>
  createHmac("sha256", secret).update(`${purpose}\n${target}\n${code}`).digest();

export function sign(secret: string, payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function verifySigned<T>(secret: string, token: string): T | null {
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const want = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try { return JSON.parse(Buffer.from(body, "base64url").toString()) as T; } catch { return null; }
}

const COMMON = new Set(["password", "password1", "12345678", "123456789", "1234567890", "qwerty123", "medstar123", "pharmacy", "pharmacy123", "admin123", "iloveyou", "11111111", "00000000", "abcd1234"]);
export function passwordProblem(pw: string, email?: string): string | null {
  if (pw.length < 8) return "Use at least 8 characters";
  if (pw.length > 128) return "Use at most 128 characters";
  if (COMMON.has(pw.toLowerCase())) return "This password is too common";
  if (email && pw.toLowerCase() === email.toLowerCase()) return "The password cannot be your email";
  return null;
}
