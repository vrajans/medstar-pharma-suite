"use client";
import { useState } from "react";
import { api } from "@/lib/api";

/** Logs the view first (audit), then opens a 5-minute signed link to the private image. */
export function ViewRx({ id }: { id: string }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <button className="text-brand-700 underline" onClick={async () => {
        setErr(null);
        const tab = window.open("about:blank", "_blank"); // open synchronously so popup blockers allow it
        const { data, error } = await api.post<{ url: string }>(`/v1/prescriptions/${id}/view`);
        if (error || !data) { tab?.close(); setErr(error?.message ?? "No image"); return; }
        if (tab) tab.location.href = api.href(data.url); else window.location.href = api.href(data.url);
      }}>View</button>
      {err && <span className="ml-1 text-xs text-danger">{err}</span>}
    </>
  );
}
