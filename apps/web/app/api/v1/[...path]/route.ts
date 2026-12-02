import type { NextRequest } from "next/server";
import { API_URL } from "@/lib/env";

/**
 * Same-origin pass-through to the MedStar API: the browser calls /api/v1/*, this forwards to API_URL/v1/*.
 * Keeps the session cookie first-party (no CORS, no third-party cookies) and lets the API live on a private address.
 */
export const dynamic = "force-dynamic";

const REQUEST_HEADERS = ["accept", "content-type", "content-length", "cookie", "authorization", "x-medstar-client", "x-request-id", "user-agent", "origin", "if-none-match"];
const RESPONSE_HEADERS = ["content-type", "content-length", "content-disposition", "cache-control", "x-request-id", "x-content-type-options", "content-security-policy", "etag"];

async function forward(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  if (!API_URL) return Response.json({ error: { code: "DEMO_MODE", message: "Demo mode: no API configured (set API_URL)" } }, { status: 503 });
  const { path } = await ctx.params;
  const target = `${API_URL.replace(/\/$/, "")}/v1/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;
  const headers = new Headers();
  for (const h of REQUEST_HEADERS) { const v = req.headers.get(h); if (v) headers.set(h, v); }
  const ip = req.headers.get("x-forwarded-for") ?? req.headers.get("x-real-ip");
  if (ip) headers.set("x-forwarded-for", ip);
  headers.set("x-forwarded-host", req.headers.get("host") ?? "");
  headers.set("x-forwarded-proto", req.nextUrl.protocol.replace(":", ""));
  const hasBody = !["GET", "HEAD"].includes(req.method);
  let res: Response;
  try {
    res = await fetch(target, {
      method: req.method, headers, body: hasBody ? req.body : undefined, redirect: "manual", cache: "no-store",
      // @ts-expect-error — Node fetch needs duplex for a streamed request body
      duplex: hasBody ? "half" : undefined,
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    return Response.json({ error: { code: "API_UNREACHABLE", message: "The MedStar server is not reachable. Bills are kept on this device and will sync." } }, { status: 502 });
  }
  const out = new Headers();
  for (const h of RESPONSE_HEADERS) { const v = res.headers.get(h); if (v) out.set(h, v); }
  for (const c of res.headers.getSetCookie()) out.append("set-cookie", c);
  return new Response(res.body, { status: res.status, headers: out });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
