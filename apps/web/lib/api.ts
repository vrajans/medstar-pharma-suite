/**
 * MedStar API client. The web app never talks to the database: every read and write goes through the API.
 * In the browser, calls go to this site's /api/v1/* route, which forwards them to the API (same origin → session cookie, no CORS).
 * Results have the same { data, error } shape the screens already use; error.code is the Postgres SQLSTATE for business rules.
 */
export interface ApiError extends Error { code: string; message: string; status: number; detail?: unknown; hint?: string }

/** An Error, so `if (error) throw error` keeps working with `e instanceof Error ? e.message : …`. */
class ApiFailure extends Error implements ApiError {
  constructor(public code: string, message: string, public status: number, public detail?: unknown, public hint?: string) { super(message); this.name = "ApiError"; }
}
export type ApiResult<T> = { data: T; error: null } | { data: null; error: ApiError };
export type Query = Record<string, string | number | boolean | null | undefined>;
/** Default result type for untyped calls: works both as a row array and as an object (like the untyped Supabase client did). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any[] & { [k: string]: any };
interface Opts { signal?: AbortSignal; timeoutMs?: number }

export function qs(query?: Query): string {
  if (!query) return "";
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export class ApiClient {
  constructor(private base: string, private headers: () => Promise<Record<string, string>> | Record<string, string> = () => ({})) {}

  async request<T>(method: string, path: string, init: { query?: Query; body?: unknown; raw?: Blob | ArrayBuffer; contentType?: string } & Opts = {}): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { accept: "application/json", "x-medstar-client": "web", ...(await this.headers()) };
    let body: BodyInit | undefined;
    if (init.raw !== undefined) { body = init.raw; headers["content-type"] = init.contentType || "application/octet-stream"; }
    else if (init.body !== undefined) { body = JSON.stringify(init.body); headers["content-type"] = "application/json"; }
    const signal = init.signal ?? (init.timeoutMs ? AbortSignal.timeout(init.timeoutMs) : undefined);
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}${qs(init.query)}`, { method, headers, body, signal, cache: "no-store", credentials: "same-origin" });
    } catch (e) {
      const timeout = e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError");
      return { data: null, error: new ApiFailure(timeout ? "TIMEOUT" : "NETWORK", timeout ? "The server took too long to answer" : "Could not reach the server — check the internet connection", 0) };
    }
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) {
      const e = (json as { error?: Partial<ApiError> } | null)?.error;
      return { data: null, error: new ApiFailure(e?.code ?? `HTTP_${res.status}`, e?.message ?? `Server error (${res.status})`, res.status, e?.detail, e?.hint) };
    }
    return { data: json as T, error: null };
  }

  get<T = Json>(path: string, query?: Query, o?: Opts) { return this.request<T>("GET", path, { query, ...o }); }
  post<T = Json>(path: string, body: unknown = {}, o?: Opts) { return this.request<T>("POST", path, { body, ...o }); }
  patch<T = Json>(path: string, body: unknown, o?: Opts) { return this.request<T>("PATCH", path, { body, ...o }); }
  del<T = Json>(path: string, query?: Query, o?: Opts) { return this.request<T>("DELETE", path, { query, ...o }); }
  /** Upload a prescription copy or voucher attachment. path = "<orgId>/…/<file>". */
  upload(bucket: "prescriptions" | "documents", path: string, file: Blob, o?: Opts) {
    return this.request<{ path: string }>("PUT", `/v1/files/${bucket}/${path.split("/").map(encodeURIComponent).join("/")}`, { raw: file, contentType: file.type || "application/octet-stream", ...o });
  }
  /** Turns a link returned by the API (e.g. /v1/files/dl/…) into one the browser can open. */
  href(apiPath: string) { return `${this.base}${apiPath}`; }
}

/** Browser client (also safe to import on the server, where it is simply unused). */
export const api = new ApiClient("/api");
