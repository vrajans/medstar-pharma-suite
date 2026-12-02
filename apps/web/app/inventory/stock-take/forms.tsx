"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";

export function StartCount({ storeId }: { storeId: string }) {
  const router = useRouter();
  const [rack, setRack] = useState("");
  const [blind, setBlind] = useState(true);
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form className="flex flex-wrap items-end gap-3 text-sm" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr(null);
      const { data, error } = await api.post(`/v1/stores/${storeId}/stock-counts`, { rack: rack.trim() || undefined, blind, note: note.trim() || undefined });
      setBusy(false);
      if (error) { setErr(error.message); return; }
      router.push(`/inventory/stock-take/${data.countId}`);
    }}>
      <label>Rack (blank = whole store)<input value={rack} onChange={(e) => setRack(e.target.value)} placeholder="e.g. A or B2" className="mt-1 block w-40 rounded border border-line px-2 py-1" /></label>
      <label>Note<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Monthly count, Nov" className="mt-1 block w-64 rounded border border-line px-2 py-1" /></label>
      <label className="flex items-center gap-1 pb-1.5"><input type="checkbox" checked={blind} onChange={(e) => setBlind(e.target.checked)} /> Blind count (counters don&apos;t see system stock)</label>
      <button disabled={busy} className="rounded-md bg-brand-700 px-4 py-1.5 text-white disabled:opacity-50">{busy ? "Starting…" : "Start count"}</button>
      {err && <p className="w-full text-danger">{err}</p>}
    </form>
  );
}
