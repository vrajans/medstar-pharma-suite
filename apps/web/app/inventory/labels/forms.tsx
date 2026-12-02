"use client";
import { useState } from "react";
import { ean13Svg, formatDateIN, formatINR, isValidEan13 } from "@medstar/core";
import { api } from "@/lib/api";
import type { PosProduct } from "@/lib/catalogue";
import { printShelfLabels, type ShelfLabel } from "@/lib/labels";
import { ProductPicker } from "@/components/ProductPicker";

interface Row { key: string; product: PosProduct; batchId: string; copies: string; barcode: string | null }

export function LabelMaker({ storeId, storeName }: { storeId: string; storeName: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [size, setSize] = useState<"50x25" | "38x25">("50x25");
  const [showBatch, setShowBatch] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const ensureCode = async (r: Row): Promise<string | null> => {
    if (r.barcode && isValidEan13(r.barcode)) return r.barcode;
    const { data, error } = await api.post<{ barcode: string }>(`/v1/products/${r.product.id}/internal-barcode`, {});
    if (error) throw new Error(`${r.product.name}: ${error.message}`);
    set(r.key, { barcode: data.barcode });
    return data.barcode;
  };

  const print = async () => {
    setBusy(true); setErr(null);
    try {
      const labels: ShelfLabel[] = [];
      for (const r of rows) {
        const code = await ensureCode(r);
        const b = r.product.batches.find((x) => x.id === r.batchId);
        const n = Math.min(500, Math.max(1, Math.floor(Number(r.copies)) || 1));
        for (let i = 0; i < n; i++) labels.push({
          storeName, product: r.product.name, barcode: code, rack: r.product.rack ?? null, packLabel: r.product.packLabel,
          batchNo: showBatch ? b?.batchNo : undefined, expiry: showBatch ? b?.expiry : undefined, packMrpPaise: b?.packMrpPaise,
        });
      }
      printShelfLabels(labels, size);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const total = rows.reduce((s, r) => s + (Math.max(1, Math.floor(Number(r.copies)) || 1)), 0);
  return (
    <div className="space-y-3 text-sm">
      <section className="space-y-3 rounded-lg border border-line bg-surface p-4">
        <ProductPicker storeId={storeId} placeholder="Add a product (name, salt or barcode)"
          onPick={(p) => setRows((rs) => [...rs, { key: crypto.randomUUID(), product: p, batchId: p.batches[0]?.id ?? "", copies: "1", barcode: isValidEan13(p.barcode) ? p.barcode : null }])} />
        {rows.map((r) => (
          <div key={r.key} className="flex flex-wrap items-center gap-2">
            <span className="w-64 truncate">{r.product.name}</span>
            <select aria-label="Batch" value={r.batchId} onChange={(e) => set(r.key, { batchId: e.target.value })} className="rounded border border-line px-1 py-0.5">
              {!r.product.batches.length && <option value="">No batch (MRP left off)</option>}
              {r.product.batches.map((b) => <option key={b.id} value={b.id}>{b.batchNo} · exp {formatDateIN(b.expiry)} · MRP {formatINR(b.packMrpPaise)}</option>)}
            </select>
            <label className="flex items-center gap-1">Copies<input aria-label="Copies" inputMode="numeric" value={r.copies} onChange={(e) => set(r.key, { copies: e.target.value.replace(/\D/g, "").slice(0, 3) })}
              className="num w-14 rounded border border-line px-1 py-0.5 text-right" /></label>
            <span className="font-mono text-xs text-muted">{r.barcode ?? (r.product.barcode ? `${r.product.barcode} (not EAN-13 → in-store code)` : "in-store code on print")}</span>
            <button className="text-muted" aria-label="Remove" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>✕</button>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <label>Label size<select value={size} onChange={(e) => setSize(e.target.value as "50x25" | "38x25")} className="ml-1 rounded border border-line px-2 py-1">
            <option value="50x25">50 × 25 mm</option><option value="38x25">38 × 25 mm</option></select></label>
          <label className="flex items-center gap-1"><input type="checkbox" checked={showBatch} onChange={(e) => setShowBatch(e.target.checked)} /> Batch & expiry on label</label>
          <button disabled={busy || !rows.length} className="rounded-md bg-brand-700 px-4 py-1.5 text-white disabled:opacity-40" onClick={() => void print()}>{busy ? "Preparing…" : `Print ${total || ""} label(s)`}</button>
        </div>
        {err && <p className="text-danger">{err}</p>}
        <p className="text-xs text-muted">Set the label printer (TSC / Zebra / Godex, etc.) as the printer in the print dialog, with the paper size matching the roll and margins at none.</p>
      </section>
      {rows[0] && (rows[0].barcode) && (
        <section className="rounded-lg border border-line bg-surface p-4">
          <h2 className="mb-2 font-semibold">Preview</h2>
          <div className="inline-block rounded border border-dashed border-line bg-white p-2 text-black" style={{ width: size === "50x25" ? "50mm" : "38mm" }}>
            <div className="text-[8px]">{storeName}</div>
            <div className="text-[10px] font-bold">{rows[0].product.name}</div>
            <div dangerouslySetInnerHTML={{ __html: ean13Svg(rows[0].barcode, { widthMm: size === "50x25" ? 46 : 34, heightMm: 8 }) }} />
          </div>
        </section>
      )}
    </div>
  );
}
