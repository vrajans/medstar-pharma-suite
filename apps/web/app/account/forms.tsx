"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";

export interface Device { id: string; createdAt: string; lastSeenAt: string; userAgent: string | null; ip: string | null; current: boolean }
const input = "mt-1 w-full rounded border border-line px-2 py-1.5";
const when = (s: string) => new Date(s).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const device = (ua: string | null) => !ua ? "Unknown device" : /android/i.test(ua) ? "Android" : /iphone|ipad/i.test(ua) ? "iPhone / iPad" : /windows/i.test(ua) ? "Windows PC" : /mac os/i.test(ua) ? "Mac" : /linux/i.test(ua) ? "Linux" : "Browser";

export function ChangePassword() {
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form className="grid max-w-md gap-2 text-sm" onSubmit={async (e) => {
      e.preventDefault(); setMsg(null);
      if (f.next !== f.again) { setMsg({ ok: false, text: "The new passwords do not match" }); return; }
      const { error } = await api.post("/v1/auth/password/change", { current: f.current, password: f.next });
      if (error) { setMsg({ ok: false, text: error.message }); return; }
      setF({ current: "", next: "", again: "" }); setMsg({ ok: true, text: "Password changed. Other devices were signed out." });
    }}>
      <label>Current password<input type="password" required autoComplete="current-password" className={input} value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
      <label>New password (8+ characters)<input type="password" required minLength={8} autoComplete="new-password" className={input} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
      <label>New password again<input type="password" required minLength={8} autoComplete="new-password" className={input} value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></label>
      {msg && <p role="status" className={msg.ok ? "text-ok" : "text-danger"}>{msg.text}</p>}
      <button className="w-fit rounded bg-brand-700 px-3 py-1.5 text-white">Change password</button>
    </form>
  );
}

export function MobileNumber({ current, enabled }: { current: string | null; enabled: boolean }) {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!enabled) return <p className="text-sm text-muted">{current ? `Linked: +${current}. ` : ""}SMS sign-in is not switched on for this installation yet (needs a DLT-registered SMS sender).</p>;
  return (
    <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={async (e) => {
      e.preventDefault(); setMsg(null);
      const r = sent ? await api.post("/v1/auth/phone/verify", { phone, code }) : await api.post("/v1/auth/phone/request", { phone });
      if (r.error) { setMsg({ ok: false, text: r.error.message }); return; }
      if (!sent) { setSent(true); setMsg({ ok: true, text: "Enter the code sent by SMS." }); return; }
      setMsg({ ok: true, text: "Mobile number linked — you can sign in with an SMS code." }); setSent(false); setCode(""); router.refresh();
    }}>
      <p className="w-full text-muted">{current ? `Linked: +${current}` : "No mobile number linked."}</p>
      <label>Mobile<input type="tel" inputMode="numeric" required disabled={sent} className={input} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98400 12345" /></label>
      {sent && <label>Code<input inputMode="numeric" maxLength={6} required className={input} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></label>}
      <button className="rounded bg-brand-700 px-3 py-1.5 text-white">{sent ? "Confirm" : current ? "Change number" : "Link number"}</button>
      {msg && <p role="status" className={`w-full ${msg.ok ? "text-ok" : "text-danger"}`}>{msg.text}</p>}
    </form>
  );
}

export function Devices({ devices }: { devices: Device[] }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const others = devices.filter((d) => !d.current).length;
  return (
    <div className="text-sm">
      <ul className="divide-y divide-line">{devices.map((d) => (
        <li key={d.id} className="flex items-center justify-between py-1.5">
          <span>{device(d.userAgent)}{d.current && <b className="ml-1 text-ok">· this device</b>}<span className="ml-2 text-muted">last used {when(d.lastSeenAt)}{d.ip ? ` · ${d.ip}` : ""}</span></span>
          {!d.current && <button className="text-xs text-danger underline" onClick={async () => { const r = await api.del(`/v1/auth/sessions/${d.id}`); if (r.error) setErr(r.error.message); else router.refresh(); }}>Sign out</button>}
        </li>))}</ul>
      {others > 0 && <button className="mt-2 rounded border border-line px-3 py-1" onClick={async () => { const r = await api.del("/v1/auth/sessions/others"); if (r.error) setErr(r.error.message); else router.refresh(); }}>Sign out {others} other device(s)</button>}
      {err && <p className="text-danger">{err}</p>}
    </div>
  );
}
