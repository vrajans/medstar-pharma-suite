import { ApiError } from "./errors.js";

/** Fixed-window counter per key, in memory (per API instance). Account lockout in the database covers multi-instance setups. */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(private limit: number, private windowMs: number) {}

  check(key: string) {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || h.reset < now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      if (this.hits.size > 20_000) for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k);
      return;
    }
    h.n++;
    if (h.n > this.limit) throw new ApiError(429, "RATE_LIMITED", `Too many attempts. Try again in ${Math.ceil((h.reset - now) / 60_000)} minute(s).`);
  }
}
