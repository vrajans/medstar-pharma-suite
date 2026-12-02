"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";

export function AcceptInvite({ token }: { token: string }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      {err && <p role="alert" className="mb-3 text-sm text-danger">{err}</p>}
      <button disabled={busy} className="w-full rounded-md bg-brand-700 py-2 font-medium text-white disabled:opacity-50"
        onClick={async () => {
          setBusy(true);
          const { error } = await api.post(`/v1/invitations/${token}/accept`);
          setBusy(false);
          if (error) setErr(error.message);
          else { router.replace("/"); router.refresh(); }
        }}>
        {busy ? "Joining…" : "Accept invitation"}
      </button>
    </>
  );
}
