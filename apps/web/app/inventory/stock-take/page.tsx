import { requireArea } from "@/lib/context";
import { serverApi } from "@/lib/api-server";
import { formatBillTime } from "@/components/pos/Receipt";
import { ButtonLink, LiveOnly, PageHeader, thCls } from "@/components/ui";
import { StartCount } from "./forms";

export const metadata = { title: "Stock-take · MedStar" };

interface CountRow { countId: string; countNo: string; status: string; rack: string | null; blind: boolean; startedAt: string; postedAt: string | null; lines: number; counted: number }

export default async function StockTakePage() {
  const ctx = await requireArea("/inventory");
  if (ctx.mode === "demo") return <div className="mx-auto max-w-5xl p-6"><PageHeader title="Stock-take" /><LiveOnly what="Stock-take" /></div>;
  const api = await serverApi();
  const { data, error } = await api.get(`/v1/stores/${ctx.store.id}/stock-counts`);
  const rows = (data ?? []) as unknown as CountRow[];
  const open = rows.find((r) => r.status === "counting" || r.status === "submitted");
  const canStart = ["owner", "admin", "pharmacist", "purchase"].includes(ctx.org.role);
  return (
    <div className="mx-auto max-w-5xl space-y-4 p-6">
      <PageHeader title="Stock-take (physical count)" sub={`${ctx.store.code} · count the shelf, then the owner posts the differences as one audit adjustment. Billing can carry on during the count.`}>
        <ButtonLink href="/inventory/adjustments">Adjustments</ButtonLink>
        <ButtonLink href="/inventory">Inventory</ButtonLink>
      </PageHeader>
      {error && <p className="text-danger">{error.message}</p>}
      {open
        ? <p className="rounded-md border border-warn bg-warn/5 p-3 text-sm">Count <a className="font-mono text-brand-700 underline" href={`/inventory/stock-take/${open.countId}`}>{open.countNo}</a> is {open.status} ({open.counted}/{open.lines} lines counted). Finish or cancel it before starting another.</p>
        : canStart && <section className="rounded-lg border border-line bg-surface p-4"><StartCount storeId={ctx.store.id} /></section>}
      <div className="overflow-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead className="bg-canvas"><tr><th className={`${thCls} px-3`}>Count</th><th className={thCls}>Started</th><th className={thCls}>Scope</th><th className={`${thCls} text-right`}>Counted</th><th className={`${thCls} pr-3`}>Status</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.countId} className="border-t border-line">
              <td className="px-3 py-1.5"><a className="font-mono text-brand-700 underline" href={`/inventory/stock-take/${r.countId}`}>{r.countNo}</a></td>
              <td>{formatBillTime(new Date(r.startedAt))}</td>
              <td>{r.rack ? `Rack ${r.rack}…` : "Whole store"}{r.blind && <span className="ml-1 text-xs text-muted">(blind)</span>}</td>
              <td className="num text-right">{r.counted}/{r.lines}</td>
              <td className="pr-3 capitalize">{r.status}</td>
            </tr>))}
          {!rows.length && <tr><td colSpan={5} className="p-6 text-center text-muted">No counts yet. Start with one rack to try it out.</td></tr>}</tbody>
        </table>
      </div>
    </div>
  );
}
