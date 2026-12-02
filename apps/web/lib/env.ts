import "server-only";

/**
 * Where the MedStar API runs, read at runtime (not baked into the build), so one build deploys anywhere.
 * Examples: http://localhost:8080 (dev), http://api:8080 (Docker), https://medstar-api-xxxx.a.run.app (Cloud Run).
 */
export const API_URL = process.env.API_URL || process.env.MEDSTAR_API_URL || "";

/** Sample data without a server. Never in production unless MEDSTAR_DEMO=true — a real shop must not silently fall back to demo data. */
export const DEMO_MODE = !API_URL && (process.env.NODE_ENV !== "production" || process.env.MEDSTAR_DEMO === "true");

export function requireApiUrl(): string {
  if (!API_URL) throw new Error("API_URL is not set: point the web app at the MedStar API (for example http://api:8080).");
  return API_URL.replace(/\/$/, "");
}
