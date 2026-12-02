import { redirect } from "next/navigation";
import type { VoucherKind } from "@medstar/core";
import { requireArea } from "@/lib/context";
import { serverApi } from "@/lib/api-server";
import { LiveOnly, PageHeader } from "@/components/ui";
import { AccountsNav } from "@/components/books";
import { VoucherForm, type LedgerOpt } from "../VoucherForm";

export const metadata = { title: "New voucher · MedStar" };

export default async function NewVoucherPage({ searchParams }: { searchParams: Promise<{ kind?: string }> }) {
  const ctx = await requireArea("/accounts");
  if (!["owner", "admin", "accountant"].includes(ctx.org.role)) redirect("/accounts/vouchers");
  const { kind } = await searchParams;
  const k = (["payment", "receipt", "contra", "journal", "expense"].includes(kind ?? "") ? kind : "expense") as VoucherKind;
  if (ctx.mode === "demo") return <div className="mx-auto max-w-5xl p-6"><PageHeader title="New voucher" /><AccountsNav active="/accounts/vouchers" /><LiveOnly what="Vouchers" /></div>;
  const api = await serverApi();
  const [acc, pp] = await Promise.all([api.get(`/v1/orgs/${ctx.org.orgId}/accounts`, { active: "true" }), api.get(`/v1/orgs/${ctx.org.orgId}/parties`)]);
  const cust = { data: (pp.data?.customers ?? []) as Array<{ id: string; name: string | null; phone: string }> }, dist = { data: (pp.data?.distributors ?? []) as Array<{ id: string; name: string }> };
  return (
    <div className="mx-auto max-w-5xl p-6">
      <PageHeader title="New voucher" sub={`${ctx.store.code} · posts straight to the books; mistakes are corrected by reversal, not edits`} />
      <AccountsNav active="/accounts/vouchers" />
      <VoucherForm orgId={ctx.org.orgId} storeId={ctx.store.id} composition={ctx.store.gstScheme === "composition"} initialKind={k}
        ledgers={(acc.data ?? []) as LedgerOpt[]}
        customers={(cust.data ?? []).map((c) => ({ id: c.id, label: `${c.name ?? "Customer"} · ${c.phone}` }))}
        suppliers={(dist.data ?? []).map((d) => ({ id: d.id, label: d.name }))} />
    </div>
  );
}
