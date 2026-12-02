import { requireArea } from "@/lib/context";
import { serverApi } from "@/lib/api-server";
import { ButtonLink, LiveOnly, PageHeader } from "@/components/ui";
import { RefillList, type Refill } from "./forms";

export const metadata = { title: "Refill reminders · MedStar" };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const istToday = () => new Date(Date.now() + 5.5 * 3600_000);
const addDays = (s: string, n: number) => iso(new Date(new Date(`${s}T00:00:00Z`).getTime() + n * 86400_000));

export default async function RefillsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const ctx = await requireArea("/customers");
  if (ctx.mode === "demo") return <div className="mx-auto max-w-6xl p-6"><PageHeader title="Refill reminders" /><LiveOnly what="Refill reminders" /></div>;
  const sp = await searchParams;
  const today = iso(istToday());
  const re = /^\d{4}-\d{2}-\d{2}$/;
  const from = sp.from && re.test(sp.from) ? sp.from : addDays(today, -7);
  const to = sp.to && re.test(sp.to) ? sp.to : addDays(today, 7);
  const allowed = ["owner", "admin", "pharmacist", "billing"].includes(ctx.org.role);
  const api = await serverApi();
  const { data, error } = allowed ? await api.get(`/v1/stores/${ctx.store.id}/refills`, { from, to }) : { data: [], error: null };
  const rows = (data ?? []) as unknown as Refill[];

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-6">
      <PageHeader title="Refill reminders" sub="Medicines billed with days of therapy that are running out. Message only customers who said yes to reminders (DPDP).">
        <ButtonLink href="/customers">Customers</ButtonLink>
        <ButtonLink href="/customers/requests">Requests</ButtonLink>
      </PageHeader>
      {!allowed && <p className="text-sm text-muted">Refill reminders are for owners, pharmacists and billing staff.</p>}
      <form className="flex flex-wrap items-end gap-2 text-sm">
        <label>Due from<input type="date" name="from" defaultValue={from} className="mt-1 block rounded border border-line bg-surface px-2 py-1" /></label>
        <label>to<input type="date" name="to" defaultValue={to} className="mt-1 block rounded border border-line bg-surface px-2 py-1" /></label>
        <button className="rounded border border-line bg-surface px-3 py-1.5">Show</button>
        <span className="text-xs text-muted">Up to two months at a time. Set the dose and days on the bill line at the counter to get reminders.</span>
      </form>
      {error && <p className="text-danger">{error.message}</p>}
      <RefillList rows={rows} today={today} storeName={ctx.store.name} storePhone={ctx.store.phone ?? null} />
    </div>
  );
}
