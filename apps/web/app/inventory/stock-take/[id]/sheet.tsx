"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { formatDateIN, formatINR, type DrugSchedule } from "@medstar/core";
import { api } from "@/lib/api";
import { escapeHtml as esc, printHtml } from "@/lib/print";
import { ProductPicker } from "@/components/ProductPicker";
import { ScheduleBadge } from "@/components/ScheduleBadge";
import { thCls } from "@/components/ui";

export interface SheetLine {
  lineId: number; batchId: string; productId: string; product: string; rack: string | null; schedule: DrugSchedule; batchNo: string; expiry: string;
  packMrpPaise: number; unitsPerPack: number; packLabel: string; baseUnitLabel: string;
  systemQty: number | null; countedQty: number | null; countedAt: string | null; diff: number | null; diffPaise: number | null;
}
export interface Sheet { countId: string; countNo: string; status: string; rack: string | null; blind: boolean; note: string | null; showSystem: boolean; lines: SheetLine[] }

const split = (q: number, upp: number) => ({ packs: upp > 1 ? Math.floor(q / upp) : q, loose: upp > 1 ? q % upp : 0 });

export function CountSheet({ sheet, storeId, isManager, storeName }: { sheet: Sheet; storeId: string; isManager: boolean; storeName: string }) {
  const router = useRouter();
  const counting = sheet.status === "counting";
  const [filter, setFilter] = useState("");
  const [onlyLeft, setOnlyLeft] = useState(false);
  const [edits, setEdits] = useState<Record<string, { packs: string; loose: string }>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const rows = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return sheet.lines.filter((l) => (!f || l.product.toLowerCase().includes(f) || l.batchNo.toLowerCase().includes(f) || (l.rack ?? "").toLowerCase().startsWith(f))
      && (!onlyLeft || l.countedQty === null));
  }, [sheet.lines, filter, onlyLeft]);
  const counted = sheet.lines.filter((l) => l.countedQty !== null).length;
  const diffs = sheet.lines.filter((l) => l.diff);
  const diffValue = diffs.reduce((s, l) => s + Number(l.diffPaise ?? 0), 0);
  const pending = Object.entries(edits);

  const qtyOf = (l: SheetLine, e: { packs: string; loose: string }) => {
    if (e.packs.trim() === "" && e.loose.trim() === "") return null;
    return (Math.max(0, Math.floor(Number(e.packs) || 0)) * (l.unitsPerPack > 1 ? l.unitsPerPack : 1)) + (l.unitsPerPack > 1 ? Math.max(0, Math.floor(Number(e.loose) || 0)) : 0);
  };
  const saveAll = async () => {
    if (!pending.length) return true;
    setBusy(true); setMsg(null);
    const lines = pending.map(([batchId, e]) => ({ batchId, countedQty: qtyOf(sheet.lines.find((l) => l.batchId === batchId)!, e) }));
    const { error } = await api.post(`/v1/stock-counts/${sheet.countId}/lines`, { lines });
    setBusy(false);
    if (error) { setMsg({ ok: false, text: error.message }); return false; }
    setEdits({}); setMsg({ ok: true, text: `Saved ${lines.length} line(s)` }); router.refresh();
    return true;
  };
  const call = async (path: string, body: object, done: string) => {
    if (!(await saveAll())) return;
    setBusy(true); setMsg(null);
    const { data, error } = await api.post(`/v1/stock-counts/${sheet.countId}/${path}`, body);
    setBusy(false);
    if (error) { setMsg({ ok: false, text: error.message }); return; }
    setMsg({ ok: true, text: typeof done === "string" ? done.replace("{n}", String(data?.diffLines ?? data?.uncounted ?? "")) : "" }); router.refresh();
  };
  const printSheet = () => printHtml(`Count sheet ${sheet.countNo}`,
    `<h1>${esc(storeName)} · count sheet ${esc(sheet.countNo)}${sheet.rack ? ` · rack ${esc(sheet.rack)}` : ""}</h1>
     <table><thead><tr><th>Rack</th><th>Product</th><th>Batch</th><th>Expiry</th><th class="r">MRP</th>${sheet.showSystem && !sheet.blind ? '<th class="r">System</th>' : ""}<th>Packs</th><th>Loose</th></tr></thead><tbody>
     ${sheet.lines.map((l) => `<tr><td>${esc(l.rack ?? "")}</td><td>${esc(l.product)}</td><td>${esc(l.batchNo)}</td><td>${esc(formatDateIN(l.expiry))}</td><td class="r">${esc(formatINR(l.packMrpPaise))}</td>${sheet.showSystem && !sheet.blind ? `<td class="r">${l.systemQty ?? ""}</td>` : ""}<td style="width:18mm"></td><td style="width:14mm"></td></tr>`).join("")}
     </tbody></table><div class="sign"><span>Counted by</span><span>Checked by</span></div>`, "a4-portrait");

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface p-3 text-sm">
        <span><strong>{counted}</strong>/{sheet.lines.length} lines counted</span>
        {sheet.showSystem && <span>Differences: <strong>{diffs.length}</strong> · value at cost <strong className={diffValue < 0 ? "text-danger" : diffValue > 0 ? "text-ok" : ""}>{formatINR(diffValue)}</strong></span>}
        {!sheet.showSystem && <span className="text-muted">Blind count: system stock is hidden until the owner reviews it.</span>}
        <span className="ml-auto flex flex-wrap gap-2">
          <button className="rounded border border-line px-3 py-1" onClick={printSheet}>Print sheet</button>
          {counting && <button disabled={busy || !pending.length} className="rounded bg-brand-700 px-3 py-1 text-white disabled:opacity-40" onClick={() => void saveAll()}>Save {pending.length || ""}</button>}
          {counting && <button disabled={busy} className="rounded border border-line px-3 py-1" onClick={() => void call("submit", {}, "Submitted for review ({n} line(s) not counted)")}>Counting done</button>}
          {isManager && (counting || sheet.status === "submitted") && <>
            <input aria-label="Posting note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the adjustment" className="w-48 rounded border border-line px-2 py-1" />
            <button disabled={busy} className="rounded bg-ok px-3 py-1 text-white disabled:opacity-40" onClick={() => {
              if (window.confirm(`Post ${diffs.length} difference(s) worth ${formatINR(diffValue)} to stock and the books? Uncounted lines stay as they are.`)) void call("post", { note: note.trim() || undefined }, "Posted: {n} difference line(s) adjusted");
            }}>Post differences</button></>}
          {(counting || (isManager && sheet.status === "submitted")) && <button disabled={busy} className="rounded border border-line px-3 py-1 text-muted" onClick={() => {
            if (window.confirm("Cancel this count? Nothing in stock changes.")) void call("cancel", {}, "Count cancelled");
          }}>Cancel count</button>}
        </span>
        {msg && <p role="status" className={`w-full ${msg.ok ? "text-ok" : "text-danger"}`}>{msg.text}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter: product, batch or rack" className="w-64 rounded border border-line bg-surface px-2 py-1" />
        <label className="flex items-center gap-1"><input type="checkbox" checked={onlyLeft} onChange={(e) => setOnlyLeft(e.target.checked)} /> Only not counted</label>
        {counting && <div className="w-80"><ProductPicker storeId={storeId} placeholder="Found something not on the sheet? Search it"
          onPick={(p) => {
            const b = p.batches[0];
            if (!b) { setMsg({ ok: false, text: `${p.name} has no batch at this store — receive it as a GRN or opening stock first` }); return; }
            if (sheet.lines.some((l) => l.batchId === b.id)) { setFilter(p.name); return; }
            void api.post(`/v1/stock-counts/${sheet.countId}/lines`, { lines: [{ batchId: b.id, countedQty: null }] }).then(({ error }) => {
              if (error) setMsg({ ok: false, text: error.message }); else { setFilter(p.name); router.refresh(); }
            });
          }} /></div>}
      </div>

      <div className="overflow-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead className="bg-canvas"><tr>
            <th className={`${thCls} px-3`}>Rack</th><th className={thCls}>Product</th><th className={thCls}>Batch · Exp</th><th className={`${thCls} text-right`}>MRP</th>
            {sheet.showSystem && <th className={`${thCls} text-right`}>System</th>}
            <th className={`${thCls} text-right`}>Counted</th>
            {sheet.showSystem && <th className={`${thCls} pr-3 text-right`}>Difference</th>}
          </tr></thead>
          <tbody>{rows.map((l) => {
            const e = edits[l.batchId];
            const cur = l.countedQty !== null ? split(l.countedQty, l.unitsPerPack) : null;
            const val = e ?? { packs: cur ? String(cur.packs) : "", loose: cur && l.unitsPerPack > 1 ? String(cur.loose) : "" };
            const set = (k: "packs" | "loose", v: string) => setEdits((m) => ({ ...m, [l.batchId]: { ...val, [k]: v.replace(/\D/g, "").slice(0, 6) } }));
            const sys = l.systemQty !== null ? split(l.systemQty, l.unitsPerPack) : null;
            return (
              <tr key={l.batchId} className={`border-t border-line ${e ? "bg-brand-50" : l.countedQty !== null ? "" : "bg-canvas/40"}`}>
                <td className="px-3 py-1 text-muted">{l.rack ?? ""}</td>
                <td><span className="flex items-center gap-1"><ScheduleBadge schedule={l.schedule} />{l.product}</span></td>
                <td className="font-mono text-xs">{l.batchNo} · {formatDateIN(l.expiry)}</td>
                <td className="num text-right">{formatINR(l.packMrpPaise)}</td>
                {sheet.showSystem && <td className="num text-right text-muted">{sys ? `${sys.packs}${l.unitsPerPack > 1 && sys.loose ? ` + ${sys.loose}` : ""}` : ""}</td>}
                <td className="text-right">{counting
                  ? <span className="inline-flex items-center gap-1">
                      <input aria-label={`${l.product} ${l.batchNo} packs`} inputMode="numeric" value={val.packs} onChange={(ev) => set("packs", ev.target.value)}
                        className="num w-14 rounded border border-line px-1 text-right" placeholder={l.packLabel} />
                      {l.unitsPerPack > 1 && <>+<input aria-label={`${l.product} ${l.batchNo} loose`} inputMode="numeric" value={val.loose} onChange={(ev) => set("loose", ev.target.value)}
                        className="num w-12 rounded border border-line px-1 text-right" placeholder={l.baseUnitLabel} /></>}
                    </span>
                  : cur ? `${cur.packs}${l.unitsPerPack > 1 && cur.loose ? ` + ${cur.loose}` : ""}` : <span className="text-muted">not counted</span>}</td>
                {sheet.showSystem && <td className={`num pr-3 text-right ${l.diff ? (l.diff < 0 ? "text-danger" : "text-ok") : "text-muted"}`}>
                  {l.diff !== null ? `${l.diff > 0 ? "+" : ""}${l.diff} ${l.baseUnitLabel}` : ""}{l.diffPaise ? <div className="text-xs">{formatINR(Number(l.diffPaise))}</div> : null}</td>}
              </tr>);
          })}
          {!rows.length && <tr><td colSpan={7} className="p-6 text-center text-muted">Nothing matches.</td></tr>}</tbody>
        </table>
      </div>
      {counting && <p className="text-xs text-muted">Enter full packs and loose units. Blank = not counted (left as it is when posting). Save often; several people can count different racks at the same time.</p>}
    </div>
  );
}
