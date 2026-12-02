import { z } from "zod";
import { notFound } from "../lib/errors.js";
import { Registry, boolQ, date, id } from "../lib/route.js";

// Sprint 7.1: counter parity with Wondersoft — refill reminders, substitutes, customer short book, stock-take, in-store barcodes.
// (Dosage is saved by POST /v1/sales in pos.ts, in the same transaction as the bill.)
export function counterRoutes(reg: Registry) {
  reg.db({
    id: "refills.due", method: "GET", path: "/v1/stores/:storeId/refills", tag: "Customers", auth: "user",
    summary: "Refill reminders: bill lines with days of therapy that run out between from and to (max two months), not yet re-bought or followed up. consent = latest refill-reminder consent.",
    input: z.object({ storeId: id, from: date, to: date }),
    handler: ({ input, q }) => q.rpc("refill_due", { p_store: input.storeId, p_from: input.from, p_to: input.to }),
  });

  reg.db({
    id: "refills.mark", method: "POST", path: "/v1/refills/:lineId", tag: "Customers", auth: "user",
    summary: "Mark a refill reminder as contacted or dismissed (takes it off the list).",
    input: z.object({ lineId: z.coerce.number().int().positive(), status: z.enum(["contacted", "dismissed"]), note: z.string().trim().max(200).optional() }),
    handler: ({ input, q }) => q.rpc("mark_refill", { p_line: input.lineId, p_status: input.status, p_note: input.note ?? null }),
  });

  reg.db({
    id: "customers.consent", method: "POST", path: "/v1/customers/:id/consents", tag: "Customers", auth: "user",
    summary: "Record a customer's yes/no for refill reminders or marketing messages (DPDP: latest answer wins; history is kept).",
    input: z.object({ id, purpose: z.enum(["refill_reminders", "marketing"]), granted: z.boolean(), noticeVersion: z.string().max(20).default("2026-11"),
      channel: z.enum(["counter", "phone", "whatsapp", "online"]).default("counter") }),
    handler: async ({ input, q }) => {
      const r = await q.one<{ id: number }>(
        `insert into consents (org_id, customer_id, purpose, notice_version, granted, channel)
         select org_id, id, $2, $3, $4, $5 from customers where id = $1 returning id`,
        [input.id, input.purpose, input.noticeVersion, input.granted, input.channel]);
      if (!r) throw notFound("Customer not found");
      return { ok: true };
    },
  });

  reg.db({
    id: "products.substitutes", method: "GET", path: "/v1/products/:id/substitutes", tag: "Products", auth: "user",
    summary: "Generic substitutes at a store: same salts and strength (and dosage form when both are set), with stock, FEFO MRP and margin.",
    input: z.object({ id, storeId: id }),
    handler: ({ input, q }) => q.rpc("substitutes", { p_store: input.storeId, p_product: input.id }),
  });

  reg.db({
    id: "products.internalBarcode", method: "POST", path: "/v1/products/:id/internal-barcode", tag: "Products", auth: "user",
    summary: "The product's in-store EAN-13 (prefix 29), created on first use. For products without a maker's barcode.",
    input: z.object({ id }),
    handler: async ({ input, q }) => ({ barcode: await q.rpc<string>("assign_internal_barcode", { p_product: input.id }) }),
  });

  reg.db({
    id: "requests.list", method: "GET", path: "/v1/stores/:storeId/customer-requests", tag: "Purchase", auth: "user",
    summary: "Customer short book: items customers asked for that were not in stock. Open ones by default; all=true includes closed. stockArrived = a purchase or transfer came in after the request.",
    input: z.object({ storeId: id, all: boolQ }),
    handler: ({ input, q }) => q.rpc("customer_requests_list", { p_store: input.storeId, p_all: input.all }),
  });

  reg.db({
    id: "requests.add", method: "POST", path: "/v1/stores/:storeId/customer-requests", tag: "Purchase", auth: "user",
    summary: "Note a customer request (product or free text, qty, phone or customer, optional advance).",
    input: z.object({
      storeId: id,
      request: z.object({
        customerId: id.optional(), customerName: z.string().trim().max(80).optional(), phone: z.string().trim().max(10).optional(),
        productId: id.optional(), itemText: z.string().trim().max(120).optional(), qtyPacks: z.number().int().min(1).max(999).default(1),
        note: z.string().trim().max(200).optional(), advancePaise: z.number().int().min(0).default(0),
      }),
    }),
    handler: ({ input, q }) => q.rpc("add_customer_request", { p: { ...input.request, storeId: input.storeId } }),
  });

  reg.db({
    id: "requests.status", method: "POST", path: "/v1/customer-requests/:id/status", tag: "Purchase", auth: "user",
    summary: "Move a request along: ordered (optionally with the purchase order), arrived, notified, closed or cancelled.",
    input: z.object({ id, status: z.enum(["open", "ordered", "arrived", "notified", "closed", "cancelled"]), poId: id.optional() }),
    handler: ({ input, q }) => q.rpc("set_customer_request_status", { p_id: input.id, p_status: input.status, p_po: input.poId ?? null }),
  });

  const C = "Stock-take";
  reg.db({
    id: "counts.list", method: "GET", path: "/v1/stores/:storeId/stock-counts", tag: C, auth: "user",
    summary: "Recent stock counts at a store with progress.",
    input: z.object({ storeId: id }),
    handler: ({ input, q }) => q.rpc("stock_counts_list", { p_store: input.storeId }),
  });

  reg.db({
    id: "counts.start", method: "POST", path: "/v1/stores/:storeId/stock-counts", tag: C, auth: "user",
    summary: "Start a stock count for the whole store or one rack (prefix match). Blind by default: counters don't see system stock.",
    input: z.object({ storeId: id, rack: z.string().trim().max(20).optional(), blind: z.boolean().default(true), note: z.string().trim().max(200).optional() }),
    handler: ({ input, q }) => q.rpc("start_stock_count", { p_store: input.storeId, p_rack: input.rack ?? null, p_blind: input.blind, p_note: input.note ?? null }),
  });

  reg.db({
    id: "counts.sheet", method: "GET", path: "/v1/stock-counts/:id", tag: C, auth: "user",
    summary: "Count sheet. System stock and differences are hidden from counters during a blind count.",
    input: z.object({ id }),
    handler: ({ input, q }) => q.rpc("stock_count_sheet", { p_count: input.id }),
  });

  reg.db({
    id: "counts.record", method: "POST", path: "/v1/stock-counts/:id/lines", tag: C, auth: "user",
    summary: "Record counted quantities (base units) for batches; a batch found on the shelf but not on the sheet is added. countedQty null clears a line.",
    input: z.object({ id, lines: z.array(z.object({ batchId: id, countedQty: z.number().int().min(0).max(1_000_000).nullable() })).min(1).max(500) }),
    handler: ({ input, q }) => q.rpc("record_stock_count", { p_count: input.id, p_lines: input.lines }),
  });

  reg.db({
    id: "counts.submit", method: "POST", path: "/v1/stock-counts/:id/submit", tag: C, auth: "user",
    summary: "Counting done; hand over to the owner for review.",
    input: z.object({ id }),
    handler: ({ input, q }) => q.rpc("submit_stock_count", { p_count: input.id }),
  });

  reg.db({
    id: "counts.post", method: "POST", path: "/v1/stock-counts/:id/post", tag: C, auth: "user",
    summary: "Owner/admin: post the differences of counted lines as one audit-difference stock adjustment (with its journal).",
    input: z.object({ id, note: z.string().trim().max(200).optional() }),
    handler: ({ input, q }) => q.rpc("post_stock_count", { p_count: input.id, p_note: input.note ?? null }),
  });

  reg.db({
    id: "counts.cancel", method: "POST", path: "/v1/stock-counts/:id/cancel", tag: C, auth: "user",
    summary: "Cancel an open count (owner/admin, or the person who started it while still counting). Stock is not touched.",
    input: z.object({ id }),
    handler: ({ input, q }) => q.rpc("cancel_stock_count", { p_count: input.id }),
  });
}
