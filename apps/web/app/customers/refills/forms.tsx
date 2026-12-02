"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { dosageText, formatDateIN } from "@medstar/core";
import { api } from "@/lib/api";
import { waLink } from "@/lib/whatsapp";
import { thCls } from "@/components/ui";

export interface Refill {
  lineId: number; billId: string; invoiceNo: string; billedAt: string; dueDate: string; customerId: string; customerName: string | null; phone: string;
  productId: string; product: string; dosage: string | null; days: number; qtyBase: number; unitsPerPack: number; baseUnitLabel: string; consent: boolean;
}

export function RefillList({ rows, today, storeName, storePhone }: { rows: Refill[]; today: string; storeName: string; storePhone: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const act = async (key: string, fn: () => Promise<{ error: { message: string } | null }>) => {
    setBusy(key); setErr(null);
    const { error } = await fn();
    setBusy(null);
    if (error) setErr(error.message); else router.refresh();
  };
  const message = (r: Refill) => [
    `Namaste${r.customerName ? ` ${r.customerName}` : ""}, this is ${storeName}.`,
    `Your ${r.product}${r.dosage ? ` (${r.dosage})` : ""} bought on ${formatDateIN(r.billedAt.slice(0, 10))} ${r.dueDate < today ? "may have run out" : `will run out around ${formatDateIN(r.dueDate)}`}.`,
    `Reply or call${storePhone ? ` ${storePhone}` : ""} and we'll keep it ready.`,
  ].join(" ");

  return (
    <div className="space-y-2">
      {err && <p className="text-sm text-danger">{err}</p>}
      <div className="overflow-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead className="bg-canvas"><tr><th className={`${thCls} px-3`}>Due</th><th className={thCls}>Customer</th><th className={thCls}>Medicine</th><th className={thCls}>Last bill</th><th className={`${thCls} pr-3 text-right`}>Follow up</th></tr></thead>
          <tbody>{rows.map((r) => {
            const k = String(r.lineId);
            return (
              <tr key={k} className="border-t border-line align-top">
                <td className={`px-3 py-1.5 ${r.dueDate < today ? "text-danger" : r.dueDate === today ? "text-warn" : ""}`}>{formatDateIN(r.dueDate)}
                  <div className="text-xs text-muted">{r.dueDate < today ? "overdue" : r.dueDate === today ? "today" : ""}</div></td>
                <td>{r.customerName ?? "—"}<div className="font-mono text-xs text-muted">{r.phone}</div></td>
                <td>{r.product}<div className="text-xs text-muted">{r.dosage ? `${r.dosage} · ${dosageText(r.dosage, "")} · ` : ""}{r.days} days · {r.qtyBase % r.unitsPerPack === 0 ? `${r.qtyBase / r.unitsPerPack} pack(s)` : `${r.qtyBase} ${r.baseUnitLabel}`}</div></td>
                <td className="font-mono text-xs">{r.invoiceNo}<div className="font-sans text-muted">{formatDateIN(r.billedAt.slice(0, 10))}</div></td>
                <td className="pr-3 text-right">
                  <div className="flex flex-wrap justify-end gap-1">
                    {r.consent
                      ? <a className="rounded bg-ok px-2 py-0.5 text-white" href={waLink(r.phone, message(r))} target="_blank" rel="noopener">WhatsApp</a>
                      : <button disabled={!!busy} title="The customer agreed (at the counter or on the phone) to refill reminders"
                          className="rounded border border-line px-2 py-0.5 disabled:opacity-50"
                          onClick={() => void act(k + "c", () => api.post(`/v1/customers/${r.customerId}/consents`, { purpose: "refill_reminders", granted: true, channel: "phone" }))}>Record consent</button>}
                    <a className="rounded border border-line px-2 py-0.5" href={`tel:${r.phone}`}>Call</a>
                    <button disabled={!!busy} className="rounded border border-line px-2 py-0.5 disabled:opacity-50"
                      onClick={() => void act(k, () => api.post(`/v1/refills/${r.lineId}`, { status: "contacted" }))}>Done</button>
                    <button disabled={!!busy} className="rounded border border-line px-2 py-0.5 text-muted disabled:opacity-50" title="Stopped the medicine / not needed"
                      onClick={() => void act(k, () => api.post(`/v1/refills/${r.lineId}`, { status: "dismissed" }))}>Dismiss</button>
                  </div>
                  {!r.consent && <div className="mt-0.5 text-xs text-muted">No reminder consent yet — call, or ask at the counter</div>}
                </td>
              </tr>);
          })}
          {!rows.length && <tr><td colSpan={5} className="p-6 text-center text-muted">No refills due in this range.</td></tr>}</tbody>
        </table>
      </div>
    </div>
  );
}
