import { requireArea } from "@/lib/context";
import { serverApi } from "@/lib/api-server";
import { ButtonLink, LiveOnly, PageHeader } from "@/components/ui";
import { CountSheet, type Sheet } from "./sheet";

export const metadata = { title: "Count sheet · MedStar" };

export default async function CountSheetPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireArea("/inventory");
  if (ctx.mode === "demo") return <div className="mx-auto max-w-6xl p-6"><PageHeader title="Count sheet" /><LiveOnly what="Stock-take" /></div>;
  const { id } = await params;
  const api = await serverApi();
  const { data, error } = /^[0-9a-f-]{36}$/i.test(id) ? await api.get(`/v1/stock-counts/${id}`) : { data: null, error: { message: "Count not found" } };
  const sheet = data as unknown as Sheet | null;
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-6">
      <PageHeader title={sheet ? `Count ${sheet.countNo}` : "Count sheet"} sub={sheet ? `${sheet.rack ? `Rack ${sheet.rack}…` : "Whole store"} · ${sheet.status}${sheet.blind ? " · blind" : ""}${sheet.note ? ` · ${sheet.note}` : ""}` : undefined}>
        <ButtonLink href="/inventory/stock-take">All counts</ButtonLink>
      </PageHeader>
      {error && <p className="text-danger">{error.message}</p>}
      {sheet && <CountSheet sheet={sheet} storeId={ctx.store.id} isManager={["owner", "admin"].includes(ctx.org.role)} storeName={ctx.store.name} />}
    </div>
  );
}
