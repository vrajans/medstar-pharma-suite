"use client";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api";

type Mode = "signin" | "code" | "sms" | "signup" | "forgot";
type Step = "enter" | "verify";
const input = "mt-1 w-full rounded border border-line px-3 py-2";

/** Email + password, emailed 6-digit code, SMS code, sign-up with email verification, and password reset — all through the API. */
export function LoginForm({ sms }: { sms: boolean }) {
  const router = useRouter();
  const rawNext = useSearchParams().get("next") || "/";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";
  const invitation = next.match(/^\/invite\/([0-9a-f-]{36})/i)?.[1];
  const [mode, setMode] = useState<Mode>("signin");
  const [step, setStep] = useState<Step>("enter");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const go = (signup = false) => { router.replace(signup && next === "/" ? "/onboarding" : next); router.refresh(); };
  const switchTo = (m: Mode) => { setMode(m); setStep("enter"); setCode(""); setMsg(null); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      if (mode === "signin") {
        const r = await api.post("/v1/auth/login", { email, password });
        if (r.error) throw r.error;
        if (r.data.status === "verify_email") { setMode("signup"); setStep("verify"); setMsg({ kind: "ok", text: `Confirm your email first: we sent a 6-digit code to ${email}.` }); return; }
        go();
      } else if (mode === "signup" && step === "enter") {
        const r = await api.post("/v1/auth/signup", { email, password, invitation });
        if (r.error) throw r.error;
        if (r.data.status === "signed_in") { go(true); return; }
        setStep("verify"); setMsg({ kind: "ok", text: `We sent a 6-digit code to ${email}.` });
      } else if (mode === "signup") {
        const r = await api.post("/v1/auth/verify-email", { email, code });
        if (r.error) throw r.error;
        go(true);
      } else if ((mode === "code" || mode === "sms") && step === "enter") {
        const r = await api.post("/v1/auth/otp/request", mode === "sms" ? { phone } : { email });
        if (r.error) throw r.error;
        setStep("verify"); setMsg({ kind: "ok", text: mode === "sms" ? `If ${phone} is linked to an account, an SMS code is on its way.` : `If ${email} has an account, a 6-digit code is on its way.` });
      } else if (mode === "code" || mode === "sms") {
        const r = await api.post("/v1/auth/otp/verify", mode === "sms" ? { phone, code } : { email, code });
        if (r.error) throw r.error;
        go();
      } else if (mode === "forgot" && step === "enter") {
        const r = await api.post("/v1/auth/password/forgot", { email });
        if (r.error) throw r.error;
        setStep("verify"); setMsg({ kind: "ok", text: `If ${email} has an account, a reset code is on its way.` });
      } else {
        const r = await api.post("/v1/auth/password/reset", { email, code, password });
        if (r.error) throw r.error;
        go();
      }
    } catch (err) {
      setMsg({ kind: "err", text: (err as { message?: string }).message ?? String(err) });
    } finally {
      setBusy(false);
    }
  };

  const tabs: Array<[Mode, string]> = [["signin", "Password"], ["code", "Email code"], ...(sms ? [["sms", "Mobile OTP"] as [Mode, string]] : []), ["signup", "Create account"]];
  const needsPassword = mode === "signin" || (mode === "signup" && step === "enter") || (mode === "forgot" && step === "verify");
  const label = busy ? "Please wait…"
    : mode === "signin" ? "Sign in"
    : step === "enter" ? (mode === "signup" ? "Create account" : "Send code")
    : mode === "forgot" ? "Set new password" : mode === "signup" ? "Confirm email" : "Sign in";

  return (
    <form onSubmit={submit} className="space-y-3">
      <div role="tablist" className="flex gap-1 rounded-md bg-canvas p-1 text-sm">
        {tabs.map(([m, t]) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => switchTo(m)}
            className={`flex-1 rounded px-2 py-1 ${mode === m ? "bg-surface shadow-sm" : "text-muted"}`}>{t}</button>
        ))}
      </div>
      {mode === "sms" ? (
        <label className="block text-sm">Mobile number
          <input type="tel" inputMode="numeric" required autoComplete="tel" placeholder="98400 12345" value={phone} disabled={step === "verify"} onChange={(e) => setPhone(e.target.value)} className={input} />
        </label>
      ) : (
        <label className="block text-sm">Email
          <input type="email" required autoComplete="email" value={email} disabled={step === "verify"} onChange={(e) => setEmail(e.target.value)} className={input} />
        </label>
      )}
      {step === "verify" && (
        <label className="block text-sm">6-digit code
          <input inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="one-time-code" autoFocus value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className={`${input} tracking-[0.4em]`} />
        </label>
      )}
      {needsPassword && (
        <label className="block text-sm">{mode === "forgot" ? "New password" : "Password"}
          <input type="password" required minLength={mode === "signin" ? 1 : 8} autoComplete={mode === "signin" ? "current-password" : "new-password"} value={password}
            onChange={(e) => setPassword(e.target.value)} className={input} />
        </label>
      )}
      {msg && <p role="alert" className={`text-sm ${msg.kind === "ok" ? "text-ok" : "text-danger"}`}>{msg.text}</p>}
      <button disabled={busy} className="w-full rounded-md bg-brand-700 py-2 font-medium text-white disabled:opacity-50">{label}</button>
      <div className="flex justify-between text-xs text-muted">
        {mode === "signin" ? <button type="button" className="underline" onClick={() => switchTo("forgot")}>Forgot password?</button> : <span />}
        {step === "verify" && mode !== "sms" && (
          <button type="button" className="underline" onClick={async () => {
            const r = mode === "signup" ? await api.post("/v1/auth/resend-code", { email }) : mode === "forgot" ? await api.post("/v1/auth/password/forgot", { email }) : await api.post("/v1/auth/otp/request", { email });
            setMsg(r.error ? { kind: "err", text: r.error.message } : { kind: "ok", text: "A new code is on its way." });
          }}>Send a new code</button>
        )}
      </div>
      {mode === "signup" && step === "enter" && <p className="text-xs text-muted">Staff joining an existing pharmacy: create your account with the email your owner invited, then open the invite link.</p>}
    </form>
  );
}
