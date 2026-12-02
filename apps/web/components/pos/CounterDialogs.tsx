"use client";
import { useEffect, useState } from "react";
import { formatINR } from "@medstar/core";
import { api } from "@/lib/api";
import { searchLocal, searchRemote, type PosProduct } from "@/lib/catalogue";
import { ScheduleBadge } from "@/components/ScheduleBadge";

interface Sub {
  productId: string; name: string; manufacturer: string | null; composition: string | null; dosageForm: string | null; schedule: string;
  unitsPerPack: number; packLabel: string; baseUnitLabel: string; qtyOnHand: number; packMrpPaise: number | null; unitMrpPaise: number | null; marginPct: number | null;
}
interface SubResult { product: Sub | null; compositionKey: string | null; substitutes: Sub[] }

/** Loads a product for the cart from the offline cache, or the server. */
export async function loadPosProduct(storeId: string, id: string, name: string): Promise<PosProduct | null> {
  const local = await searchLocal(storeId, name, 20);
  const hit = local.find((p) => p.id === id);
  if (hit) return hit;
  const remote = await searchRemote(storeId, name);
  return remote.find((p) => p.id === id) ?? null;
}

/** F7 · same salt + strength + form, with stock, MRP and margin (UC-POS-13). */
export function SubstitutesDialog({ storeId, product, onPick, onClose }: {
  storeId: string; product: { id: string; name: string; composition?: string };
  onPick: (p: PosProduct) => void; onClose: () => void;
}) {
  const [data, setData] = useState<SubResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let off = false;
    void api.get<SubResult>(`/v1/products/${product.id}/substitutes`, { storeId }).then(({ data, error }) => {
      if (off) return;
      if (error) setErr(error.status === 0 ? "Substitutes need the internet connection" : error.message); else setData(data);
    });
    return () => { off = true; };
  }, [storeId, product.id]);

  const me = data?.product;
  return (
    <div role="dialog" aria-modal="true" aria-label="Substitutes" className="fixed inset-0 z-20 flex items-center justify-center bg-black/30 print:hidden"
      onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <div className="max-h-[80vh] w-[760px] overflow-auto rounded-lg bg-surface p-4 shadow-xl">
        <div className="mb-2 flex items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold">Substitutes for {product.name}</h2>
            <p className="text-xs text-muted">Same salt(s) and strength{me?.dosageForm ? ` · ${me.dosageForm}` : ""}: {me?.composition ?? product.composition ?? "—"}.
              Confirm the switch with the customer (and with the doctor for a brand-specific prescription).</p>
          </div>
          <button className="text-muted" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        {err && <p className="text-sm text-danger">{err}</p>}
        {!data && !err && <p className="text-sm text-muted">Looking…</p>}
        {data && !data.compositionKey && <p className="text-sm text-warn">This product has no composition in the product master, so substitutes can&apos;t be matched. Add it under Products.</p>}
        {data && data.compositionKey && (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs uppercase text-muted"><th className="py-1">Product</th><th>Maker</th><th className="text-right">Stock</th><th className="text-right">MRP</th><th className="text-right">Per unit</th><th className="text-right">Margin</th><th /></tr></thead>
            <tbody>
              {me && <tr className="border-t border-line bg-canvas"><td className="py-1">{me.name} <span className="text-xs text-muted">(asked for)</span></td><td>{me.manufacturer}</td>
                <td className="num text-right">{Math.floor(me.qtyOnHand / me.unitsPerPack)} {me.packLabel}</td><td className="num text-right">{me.packMrpPaise ? formatINR(me.packMrpPaise) : "—"}</td>
                <td className="num text-right">{me.unitMrpPaise ? formatINR(me.unitMrpPaise) : "—"}</td><td className="num text-right">{me.marginPct ?? "—"}{me.marginPct !== null && "%"}</td><td /></tr>}
              {data.substitutes.map((s) => {
                const cheaper = me?.unitMrpPaise && s.unitMrpPaise ? me.unitMrpPaise - s.unitMrpPaise : null;
                return (
                  <tr key={s.productId} className="border-t border-line">
                    <td className="py-1"><span className="flex items-center gap-1"><ScheduleBadge schedule={s.schedule as never} />{s.name}</span>
                      {s.dosageForm && <span className="text-xs text-muted">{s.dosageForm}</span>}</td>
                    <td>{s.manufacturer}</td>
                    <td className={`num text-right ${s.qtyOnHand ? "" : "text-danger"}`}>{s.qtyOnHand ? `${Math.floor(s.qtyOnHand / s.unitsPerPack)} ${s.packLabel}` : "Out of stock"}</td>
                    <td className="num text-right">{s.packMrpPaise ? formatINR(s.packMrpPaise) : "—"}</td>
                    <td className="num text-right">{s.unitMrpPaise ? formatINR(s.unitMrpPaise) : "—"}
                      {cheaper !== null && cheaper > 0 && <div className="text-xs text-ok">saves {formatINR(cheaper)}/{s.baseUnitLabel}</div>}</td>
                    <td className="num text-right">{s.marginPct !== null ? `${s.marginPct}%` : "—"}</td>
                    <td className="text-right">{s.qtyOnHand > 0 && <button disabled={!!busy} className="rounded bg-brand-700 px-2 py-0.5 text-white disabled:opacity-50" onClick={async () => {
                      setBusy(s.productId);
                      const p = await loadPosProduct(storeId, s.productId, s.name);
                      setBusy(null);
                      if (p) onPick(p); else setErr(`Couldn't load ${s.name}`);
                    }}>{busy === s.productId ? "…" : "Use"}</button>}</td>
                  </tr>);
              })}
              {!data.substitutes.length && <tr><td colSpan={7} className="py-3 text-muted">No other product with the same composition in your product master.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** F6 · note an item the customer asked for that isn't in stock (customer short book, UC-PUR-04). */
export function RequestDialog({ storeId, initial, customer, onClose, onSaved }: {
  storeId: string; initial: { product?: { id: string; name: string } | null; text?: string };
  customer: { id: string; name: string | null; phone: string } | null;
  onClose: () => void; onSaved: (msg: string) => void;
}) {
  const [itemText, setItemText] = useState(initial.product ? "" : initial.text ?? "");
  const [qty, setQty] = useState("1");
  const [name, setName] = useState(customer?.name ?? "");
  const [phone, setPhone] = useState(customer?.phone ?? "");
  const [note, setNote] = useState("");
  const [advance, setAdvance] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const product = initial.product ?? null;
  const cls = "mt-0.5 w-full rounded border border-line px-2 py-1";
  return (
    <div role="dialog" aria-modal="true" aria-label="Customer request" className="fixed inset-0 z-20 flex items-center justify-center bg-black/30 print:hidden">
      <form className="w-[480px] space-y-2 rounded-lg bg-surface p-4 shadow-xl" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        const { error } = await api.post(`/v1/stores/${storeId}/customer-requests`, { request: {
          productId: product?.id, itemText: itemText.trim() || undefined, qtyPacks: Math.max(1, Math.floor(Number(qty)) || 1),
          customerId: customer?.id, customerName: name.trim() || undefined, phone: phone.trim() || undefined, note: note.trim() || undefined,
          advancePaise: Math.max(0, Math.round((Number(advance) || 0) * 100)),
        } });
        setBusy(false);
        if (error) { setErr(error.status === 0 ? "Requests need the internet connection — note it on paper for now" : error.message); return; }
        onSaved(`Noted: ${product?.name ?? itemText} for ${name || phone}`);
      }}>
        <h2 className="font-semibold">Customer request (short book)</h2>
        <p className="text-xs text-muted">For an item that&apos;s out of stock or not stocked. It shows up in Customers → Requests and on the purchase short list, and is flagged when stock arrives.</p>
        {product ? <p className="text-sm">Item: <strong>{product.name}</strong></p>
          : <label className="block text-sm">Item asked for<input autoFocus required value={itemText} onChange={(e) => setItemText(e.target.value)} className={cls} placeholder="Brand / salt / description" /></label>}
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-sm">Quantity (packs)<input type="number" min={1} max={999} value={qty} onChange={(e) => setQty(e.target.value)} className={cls} /></label>
          <label className="block text-sm">Advance paid ₹<input inputMode="decimal" value={advance} onChange={(e) => setAdvance(e.target.value)} className={cls} placeholder="0" /></label>
          <label className="block text-sm">Customer name<input value={name} onChange={(e) => setName(e.target.value)} className={cls} /></label>
          <label className="block text-sm">Mobile<input inputMode="numeric" maxLength={10} required={!customer} value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))} className={cls} /></label>
        </div>
        <label className="block text-sm">Note<input value={note} onChange={(e) => setNote(e.target.value)} className={cls} placeholder="e.g. needs by Friday, call after 6 pm" /></label>
        {err && <p className="text-sm text-danger">{err}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="rounded border border-line px-3 py-1" onClick={onClose}>Cancel</button>
          <button disabled={busy} className="rounded bg-brand-700 px-3 py-1 text-white disabled:opacity-50">{busy ? "Saving…" : "Save request"}</button>
        </div>
      </form>
    </div>
  );
}
