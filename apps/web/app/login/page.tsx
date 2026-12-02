import { Suspense } from "react";
import { DEMO_MODE } from "@/lib/env";
import { LoginForm } from "./LoginForm";

export const metadata = { title: "Sign in · MedStar" };
export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <div className="flex min-h-[calc(100vh-3rem)] items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h1 className="mb-1 text-lg font-semibold">MedStar Pharma Suite</h1>
        <p className="mb-4 text-sm text-muted">Sign in to your pharmacy</p>
        {DEMO_MODE
          ? <p className="text-sm">Demo mode — no API configured. <a className="underline" href="/pos">Open the POS</a>.</p>
          : <Suspense><LoginForm sms={process.env.SMS_LOGIN_ENABLED === "true"} /></Suspense>}
      </div>
    </div>
  );
}
