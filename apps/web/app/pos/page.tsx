import { PosScreen, type PosCtx } from "@/components/pos/PosScreen";
import { requireArea } from "@/lib/context";
import { serverApi } from "@/lib/api-server";
import { DEMO_PHARMACIST } from "@/lib/demo-data";

export const metadata = { title: "POS · MedStar" };

export default async function PosPage() {
  const ctx = await requireArea("/pos");
  let store = ctx.store;
  let pharmacists: PosCtx["pharmacists"] = [{ id: DEMO_PHARMACIST.id, name: DEMO_PHARMACIST.name, regNo: DEMO_PHARMACIST.regNo }];
  if (ctx.mode === "live") {
    const api = await serverApi();
    const today = new Date().toISOString().slice(0, 10);
    const { data } = await api.get(`/v1/orgs/${ctx.org.orgId}/pharmacists`);
    pharmacists = (data ?? []).filter((p) => !p.reg_valid_to || p.reg_valid_to >= today).map((p) => ({ id: p.id, name: p.name, regNo: p.reg_no }));
    const lic = await api.get(`/v1/orgs/${ctx.org.orgId}/licences`, { storeId: ctx.store.id, kind: "Form 2" });
    store = { ...ctx.store, drugLicences: (lic.data ?? []).filter((l) => !l.valid_to || l.valid_to >= today).map((l) => l.number) };
  }
  return (
    <PosScreen
      key={ctx.store.id}
      ctx={{ mode: ctx.mode, orgId: ctx.org.orgId, orgName: ctx.org.orgName, store, maxDiscountPct: ctx.org.maxDiscountPct, pharmacists, isManager: ["owner", "admin"].includes(ctx.org.role) }}
    />
  );
}
