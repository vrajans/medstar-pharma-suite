"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";

export function ReverseVoucher({ id, no }: { id: string; no: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  if (!open) return <button className="text-xs text-danger underline" onClick={() => setOpen(true)}>Reverse</button>;
  return (
    <form className="flex flex-wrap items-center gap-1" onSubmit={async (e) => {
      e.preventDefault(); setErr(null);
      const { error } = await api.post(`/v1/vouchers/${id}/reverse`, { reason });
      if (error) { setErr(error.message); return; }
      setOpen(false); router.refresh();
    }}>
      <input aria-label={`Reason to reverse ${no}`} required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason" className="w-40 rounded border border-line px-1 py-0.5 text-xs" />
      <button className="rounded bg-danger px-2 py-0.5 text-xs text-white">Reverse</button>
      <button type="button" className="text-xs text-muted" onClick={() => setOpen(false)}>Cancel</button>
      {err && <span className="w-full text-xs text-danger">{err}</span>}
    </form>
  );
}

export function ViewAttachment({ path }: { path: string }) {
  const [err, setErr] = useState(false);
  return (
    <button className="text-xs text-brand-700 underline" onClick={async () => {
      const tab = window.open("about:blank", "_blank"); // open synchronously so popup blockers allow it
      const { data, error } = await api.post<{ url: string }>("/v1/files/link", { bucket: "documents", path });
      if (error || !data) { tab?.close(); setErr(true); return; }
      if (tab) { tab.opener = null; tab.location.href = api.href(data.url); } else window.location.href = api.href(data.url);
    }}>{err ? "unavailable" : "bill"}</button>
  );
}
