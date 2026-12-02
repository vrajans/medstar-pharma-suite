import { requireArea } from "@/lib/context";
import { ButtonLink, LiveOnly, PageHeader } from "@/components/ui";
import { LabelMaker } from "./forms";

export const metadata = { title: "Labels · MedStar" };

export default async function LabelsPage() {
  const ctx = await requireArea("/inventory");
  if (ctx.mode === "demo") return <div className="mx-auto max-w-5xl p-6"><PageHeader title="Labels" /><LiveOnly what="Barcode labels" /></div>;
  return (
    <div className="mx-auto max-w-5xl space-y-4 p-6">
      <PageHeader title="Barcode & shelf labels" sub="Price labels for strips, bottles and shelves. Products without the maker's barcode get an in-store code (starts with 29) the counter scanner reads.">
        <ButtonLink href="/inventory">Inventory</ButtonLink>
      </PageHeader>
      <LabelMaker storeId={ctx.store.id} storeName={ctx.store.name} />
    </div>
  );
}
