import { NextResponse } from "next/server";
import { API_URL } from "@/lib/env";

export const dynamic = "force-dynamic";

/** Uptime check for monitors (UptimeRobot / Better Stack): web up + API and database reachable. No data is returned. */
export async function GET() {
  if (!API_URL) return NextResponse.json({ ok: false, mode: "demo" }, { status: 503 });
  const started = Date.now();
  let api = false, db = false, version: string | null = null;
  try {
    const r = await fetch(`${API_URL.replace(/\/$/, "")}/health`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; version?: string };
    api = r.status < 500 || j.ok === false; db = !!j.ok; version = j.version ?? null;
  } catch { /* unreachable */ }
  const ok = api && db;
  return NextResponse.json({ ok, api, db, apiVersion: version, ms: Date.now() - started, web: process.env.GIT_COMMIT?.slice(0, 7) ?? process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local" }, { status: ok ? 200 : 503 });
}
