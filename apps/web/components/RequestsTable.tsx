"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatINR } from "@medstar/core";
import { api } from "@/lib/api";
import { waLink } from "@/lib/whatsapp";
import { thCls } from "@/components/ui";

export interface CustomerRequest {
  id: string; status: "open" | "ordered" | "arrived" | "notified" | "closed" | "cancelled"; createdAt: string; customerName: string | null; phone: string | null;
  productId: string | null; product: string | null; itemText: string | null; qtyPacks: number; note: string | null; advancePaise: number;
  poNo: string | null; qtyOnHand: number; unitsPerPack: number | null; stockArrived: boolean;
}

const NEXT: Record<string, Array<[CustomerRequest["status"], string]>> = {
  open: [["ordered", "Ordered"], ["arrived", "Arrived"], ["cancelled", "Cancel"]],
  ordered: [["arrived", "Arrived"], ["cancelled", "Cancel"]],
  arrived: [["notified", "Told customer"], ["closed", "Collected"]],
  notified: [["closed", "Collected"], ["cancelled", "Cancel"]],
};

/** Customer short book (UC-PUR-04): shared by Customers → Requests and the purchase short list. */
export function RequestsTable({ rows, storeName, compact }: { rows: CustomerRequest[]; storeName: string; compact?: boolean }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const move = async (id: string, status: string) => {
    setBusy(id); setErr(null);
    const { error } = await api.post(`/v1/customer-requests/${id}/status`, { status });
    setBusy(null);
    if (error) setErr(error.message); else router.refresh();
  };
  return (
    <div className="space-y-2">
      {err && <p className="text-sm text-danger">{err}</p>}
      <div className="overflow-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead className="bg-canvas"><tr><th className={`${thCls} px-3`}>Asked</th><th className={thCls}>Item</th><th className={`${thCls} text-right`}>Qty</th>
            <th className={thCls}>Customer</th><th className={thCls}>Stock</th><th className={thCls}>Status</th>{!compact && <th className={`${thCls} pr-3 text-right`} />}</tr></thead>
          <tbody>{rows.map((r) => {
            const item = r.product ?? r.itemText ?? "";
            const inStock = r.unitsPerPack ? Math.floor(r.qtyOnHand / r.unitsPerPack) : 0;
            const ready = r.stockArrived && inStock >= r.qtyPacks;
            return (
              <tr key={r.id} className={`border-t border-line align-top ${ready && ["open", "ordered"].includes(r.status) ? "bg-ok/5" : ""}`}>
                <td className="px-3 py-1.5">{new Date(r.createdAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" })}</td>
                <td>{item}{!r.productId && <span className="ml-1 text-xs text-warn">(not in product master)</span>}
                  {r.note && <div className="text-xs text-muted">{r.note}</div>}</td>
                <td className="num text-right">{r.qtyPacks}</td>
                <td>{r.customerName ?? "—"}{r.phone && <div className="font-mono text-xs text-muted">{r.phone}</div>}
                  {r.advancePaise > 0 && <div className="text-xs text-ok">advance {formatINR(r.advancePaise)}</div>}</td>
                <td className="text-xs">{r.productId ? <>{inStock} in stock{r.stockArrived && <div className="text-ok">stock came in ✓</div>}</> : "—"}</td>
                <td className="capitalize">{r.status}{r.poNo && <div className="font-mono text-xs text-muted">{r.poNo}</div>}</td>
                {!compact && <td className="pr-3 text-right"><div className="flex flex-wrap justify-end gap-1">
                  {r.phone && ["arrived", "open", "ordered"].includes(r.status) && ready &&
                    <a className="rounded bg-ok px-2 py-0.5 text-white" href={waLink(r.phone, `Namaste${r.customerName ? ` ${r.customerName}` : ""}, ${item} you asked for is now available at ${storeName}. We've kept ${r.qtyPacks} aside for you.`)}
                      target="_blank" rel="noopener" onClick={() => void move(r.id, r.status === "arrived" ? "notified" : "arrived")}>WhatsApp</a>}
                  {(NEXT[r.status] ?? []).map(([s, label]) => (
                    <button key={s} disabled={busy === r.id} className={`rounded border border-line px-2 py-0.5 disabled:opacity-50 ${s === "cancelled" ? "text-muted" : ""}`}
                      onClick={() => void move(r.id, s)}>{label}</button>))}
                </div></td>}
              </tr>);
          })}
          {!rows.length && <tr><td colSpan={compact ? 6 : 7} className="p-6 text-center text-muted">No open requests. At the counter, press F6 to note one.</td></tr>}</tbody>
        </table>
      </div>
    </div>
  );
}
