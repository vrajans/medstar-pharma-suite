import { PostSaleSchema } from "@medstar/core";
import { z } from "zod";
import { Registry, id, intQ, obj } from "../lib/route.js";

export function posRoutes(reg: Registry) {
  const T = "POS";

  reg.db({
    id: "pos.catalogue", method: "GET", path: "/v1/stores/:storeId/catalogue", tag: T, auth: "user",
    summary: "Sellable catalogue with FEFO batches. Without q: the full list for the offline cache; with q: ranked search by barcode, brand or salt.",
    input: z.object({ storeId: id, q: z.string().trim().max(80).optional(), limit: intQ(20, 200) }),
    timeoutMs: 60_000,
    handler: ({ input, q }) => q.rpc("pos_catalogue", input.q ? { p_store: input.storeId, p_q: input.q, p_limit: input.limit } : { p_store: input.storeId }),
  });

  reg.db({
    id: "pos.postSale", method: "POST", path: "/v1/sales", tag: T, auth: "user",
    summary: "Post a counter bill (idempotent on billUuid). Offline bills sync through the same call. Line dosage/days are saved beside the bill lines in the same transaction.",
    input: z.object({ p: PostSaleSchema }),
    handler: async ({ input, q }) => {
      const r = await q.rpc<{ billId: string; duplicate?: boolean } & Record<string, unknown>>("post_sale", { p: input.p });
      // one dose per product (a product split over two batches gets the same dose on both lines)
      const doses = new Map<string, { productId: string; dosage?: string; days?: number }>();
      for (const l of input.p.lines) if (l.dosage || l.days) doses.set(l.productId, { productId: l.productId, dosage: l.dosage, days: l.days });
      if (doses.size && r?.billId && !r.duplicate) await q.rpc("set_bill_dosage", { p_bill: r.billId, p_lines: [...doses.values()] });
      return r;
    },
  });

  reg.db({
    id: "pos.approveRx", method: "POST", path: "/v1/stores/:storeId/rx-approvals", tag: T, auth: "user",
    summary: "Pharmacist approves a prescription sale with their PIN; returns a one-time approval id.",
    input: z.object({ storeId: id, pharmacistId: id, pin: z.string().regex(/^\d{4,6}$/) }),
    handler: ({ input, q }) => q.rpc("approve_rx_with_pin", { p_store: input.storeId, p_pharmacist: input.pharmacistId, p_pin: input.pin }),
  });

  reg.db({
    id: "pos.startDuty", method: "POST", path: "/v1/stores/:storeId/pharmacist-duty", tag: T, auth: "user",
    summary: "Pharmacist goes on duty at this counter (PIN).",
    input: z.object({ storeId: id, pharmacistId: id, pin: z.string().regex(/^\d{4,6}$/) }),
    handler: ({ input, q }) => q.rpc("start_pharmacist_shift", { p_store: input.storeId, p_pharmacist: input.pharmacistId, p_pin: input.pin }),
  });

  reg.db({
    id: "pos.endDuty", method: "DELETE", path: "/v1/stores/:storeId/pharmacist-duty/:pharmacistId", tag: T, auth: "user",
    summary: "Pharmacist goes off duty.",
    input: z.object({ storeId: id, pharmacistId: id }),
    handler: ({ input, q }) => q.rpc("end_pharmacist_shift", { p_store: input.storeId, p_pharmacist: input.pharmacistId }),
  });

  reg.db({
    id: "shifts.mine", method: "GET", path: "/v1/stores/:storeId/shifts/mine", tag: T, auth: "user",
    summary: "The cashier's open cash shift at this store, if any.",
    input: z.object({ storeId: id }),
    handler: ({ input, q }) => q.rpc("my_open_shift", { p_store: input.storeId }),
  });

  reg.db({
    id: "shifts.open", method: "POST", path: "/v1/stores/:storeId/shifts", tag: T, auth: "user",
    summary: "Open a cash shift with the opening float.",
    input: z.object({ storeId: id, deviceCode: z.string().max(12), openingPaise: z.number().int().min(0) }),
    handler: ({ input, q }) => q.rpc("open_shift", { p_store: input.storeId, p_device: input.deviceCode, p_opening_paise: input.openingPaise }),
  });

  reg.db({
    id: "shifts.cash", method: "POST", path: "/v1/shifts/:shiftId/cash-movements", tag: T, auth: "user",
    summary: "Cash in / cash out / petty expense during a shift.",
    input: z.object({ shiftId: id, kind: z.string(), amountPaise: z.number().int().positive(), note: z.string().max(300) }),
    handler: ({ input, q }) => q.rpc("record_cash_movement", { p_shift: input.shiftId, p_kind: input.kind, p_amount_paise: input.amountPaise, p_note: input.note }),
  });

  reg.db({
    id: "shifts.close", method: "POST", path: "/v1/shifts/:shiftId/close", tag: T, auth: "user",
    summary: "Close the shift with the denomination count; returns the Z report.",
    input: z.object({ shiftId: id, denoms: obj, note: z.string().max(300).nullable().optional() }),
    handler: ({ input, q }) => q.rpc("close_shift", { p_shift: input.shiftId, p_denoms: input.denoms, p_note: input.note ?? null }),
  });
}
