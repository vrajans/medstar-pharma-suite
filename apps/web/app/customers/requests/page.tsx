import { requireArea } from "@/lib/context";
import { serverApi } from "@/lib/api-server";
import { ButtonLink, LiveOnly, PageHeader } from "@/components/ui";
import { RequestsTable, type CustomerRequest } from "@/components/RequestsTable";

export const metadata = { title: "Customer requests · MedStar" };

export default async function RequestsPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const ctx = await requireArea("/customers");
  if (ctx.mode === "demo") return <div className="mx-auto max-w-6xl p-6"><PageHeader title="Customer requests" /><LiveOnly what="Customer short book" /></div>;
  const sp = await searchParams;
  const all = sp.all === "1";
  const api = await serverApi();
  const { data, error } = await api.get(`/v1/stores/${ctx.store.id}/customer-requests`, { all: all ? "true" : undefined });
  const rows = (data ?? []) as unknown as CustomerRequest[];
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-6">
      <PageHeader title="Customer requests (short book)" sub={`${ctx.store.code} · items customers asked for that weren't in stock. Rows turn green when the stock has come in.`}>
        <ButtonLink href="/customers/refills">Refill reminders</ButtonLink>
        <ButtonLink href={all ? "/customers/requests" : "/customers/requests?all=1"}>{all ? "Open only" : "Show closed too"}</ButtonLink>
      </PageHeader>
      {error && <p className="text-danger">{error.message}</p>}
      <RequestsTable rows={rows} storeName={ctx.store.name} />
    </div>
  );
}
