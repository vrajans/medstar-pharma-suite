import { z } from "zod";
import { Registry, id, intQ, obj } from "../lib/route.js";
import { like } from "./org.js";

export function inventoryRoutes(reg: Registry) {
  const T = "Inventory";

  reg.db({
    id: "stock.list", method: "GET", path: "/v1/stores/:storeId/stock", tag: T, auth: "user",
    summary: "Stock by batch (qty > 0), earliest expiry first. view: all | 90 (expiring in 90 days) | blocked (expired / recalled / quarantined). q: product name.",
    input: z.object({ storeId: id, view: z.enum(["all", "90", "blocked"]).default("all"), q: z.string().trim().max(80).optional(), limit: intQ(1000, 5000) }),
    handler: ({ input, q }) => q.rows(
      `select name, schedule, batch_no, expiry, qty_on_hand, pack_mrp_paise, status, days_to_expiry, value_at_cost_paise
         from v_stock_by_batch
        where store_id = $1 and qty_on_hand > 0
          and ($2 <> '90' or (days_to_expiry between 0 and 90 and status = 'active'))
          and ($2 <> 'blocked' or days_to_expiry < 0 or status <> 'active')
          and ($3::text is null or name ilike $3)
        order by expiry limit $4`,
      [input.storeId, input.view, input.q ? like(input.q) : null, input.limit]),
  });

  reg.db({
    id: "stock.transferable", method: "GET", path: "/v1/stores/:storeId/transferable-batches", tag: T, auth: "user",
    summary: "Active, unexpired batches with stock, for a branch transfer.",
    input: z.object({ storeId: id }),
    handler: ({ input, q }) => q.rows(
      `select b.id, b.batch_no, b.expiry, b.qty_on_hand, b.pack_mrp_paise,
              (select json_build_object('name', p.name, 'schedule', p.schedule, 'units_per_pack', p.units_per_pack, 'pack_label', p.pack_label, 'base_unit_label', p.base_unit_label)
                 from products p where p.id = b.product_id) as products
         from batches b
        where b.store_id = $1 and b.status = 'active' and b.qty_on_hand > 0 and b.expiry >= (now() at time zone 'Asia/Kolkata')::date
        order by b.expiry limit 3000`, [input.storeId]),
  });

  reg.db({
    id: "adjustments.list", method: "GET", path: "/v1/stores/:storeId/stock-adjustments", tag: T, auth: "user",
    summary: "Stock adjustment requests and decisions.",
    input: z.object({ storeId: id, limit: intQ(50, 500) }),
    handler: ({ input, q }) => q.rows(
      `select a.id, a.adj_no, a.status, a.reason, a.note, a.requested_at, a.decided_at, a.decision_note, a.value_paise,
              (select coalesce(json_agg(json_build_object('qty_delta', l.qty_delta, 'cost_paise', l.cost_paise,
                        'batches', (select json_build_object('batch_no', b.batch_no) from batches b where b.id = l.batch_id),
                        'products', (select json_build_object('name', p.name) from products p where p.id = l.product_id)) order by l.id), '[]'::json)
                 from stock_adjustment_lines l where l.adjustment_id = a.id) as stock_adjustment_lines
         from stock_adjustments a where a.store_id = $1 order by a.requested_at desc limit $2`, [input.storeId, input.limit]),
  });

  reg.db({
    id: "adjustments.request", method: "POST", path: "/v1/stock-adjustments", tag: T, auth: "user",
    summary: "Request a stock adjustment (breakage, count difference…); owner/admin approve.",
    input: z.object({ p: obj }),
    handler: ({ input, q }) => q.rpc("request_stock_adjustment", { p: input.p }),
  });

  reg.db({
    id: "adjustments.decide", method: "POST", path: "/v1/stock-adjustments/:id/decision", tag: T, auth: "user",
    summary: "Approve or reject an adjustment.",
    input: z.object({ id, approve: z.boolean(), note: z.string().max(300).nullable().optional() }),
    handler: ({ input, q }) => q.rpc("decide_stock_adjustment", { p_id: input.id, p_approve: input.approve, p_note: input.note || null }),
  });

  reg.db({
    id: "opening.stock", method: "POST", path: "/v1/opening-stock", tag: T, auth: "user",
    summary: "Load opening stock from the import file (dryRun validates first).",
    input: z.object({ p: obj }),
    timeoutMs: 120_000,
    handler: ({ input, q }) => q.rpc("post_opening_stock", { p: input.p }),
  });

  reg.db({
    id: "recalls.list", method: "GET", path: "/v1/recalls", tag: T, auth: "user",
    summary: "Drug recalls and NSQ alerts (the user's pharmacies and global CDSCO entries).",
    input: z.object({ limit: intQ(50, 500) }),
    handler: ({ input, q }) => q.rows(`select id, product_name, manufacturer, batch_no, reason, source, created_at, org_id from recalls order by created_at desc limit $1`, [input.limit]),
  });

  reg.db({
    id: "recalls.create", method: "POST", path: "/v1/orgs/:orgId/recalls", tag: T, auth: "user",
    summary: "Record a recall / NSQ alert; matching batches are quarantined.",
    input: z.object({ orgId: id, p: obj }),
    handler: ({ input, q }) => q.rpc("create_recall", { p_org: input.orgId, p: input.p }),
  });

  reg.db({
    id: "recalls.impact", method: "GET", path: "/v1/recalls/:id/impact", tag: T, auth: "user",
    summary: "Batches in stock and customers who bought them.",
    input: z.object({ id }),
    handler: ({ input, q }) => q.rpc("recall_impact", { p_recall: input.id }),
  });

  reg.db({
    id: "batches.status", method: "POST", path: "/v1/batches/:id/status", tag: T, auth: "user",
    summary: "Release or block a batch, with a reason.",
    input: z.object({ id, status: z.string(), reason: z.string().trim().min(3).max(300) }),
    handler: ({ input, q }) => q.rpc("set_batch_status", { p_batch: input.id, p_status: input.status, p_reason: input.reason }),
  });

  reg.db({
    id: "transfers.list", method: "GET", path: "/v1/stores/:storeId/transfers", tag: T, auth: "user",
    summary: "Branch transfers in and out of this store.",
    input: z.object({ storeId: id, limit: intQ(100, 500) }),
    handler: ({ input, q }) => q.rows(
      `select t.id, t.transfer_no, t.status, t.note, t.value_paise, t.created_at, t.received_at, t.receive_note, t.cancel_reason, t.from_store_id, t.to_store_id,
              (select coalesce(json_agg(json_build_object('id', l.id, 'qty_base', l.qty_base, 'received_qty', l.received_qty, 'batch_no', l.batch_no, 'expiry', l.expiry, 'pack_mrp_paise', l.pack_mrp_paise,
                        'products', (select json_build_object('name', p.name, 'schedule', p.schedule, 'base_unit_label', p.base_unit_label) from products p where p.id = l.product_id)) order by l.id), '[]'::json)
                 from stock_transfer_lines l where l.transfer_id = t.id) as stock_transfer_lines
         from stock_transfers t where t.from_store_id = $1 or t.to_store_id = $1 order by t.created_at desc limit $2`, [input.storeId, input.limit]),
  });

  reg.db({
    id: "transfers.post", method: "POST", path: "/v1/stock-transfers", tag: T, auth: "user",
    summary: "Send stock to another branch under the same GSTIN (delivery challan).",
    input: z.object({ p: obj }),
    handler: ({ input, q }) => q.rpc("post_stock_transfer", { p: input.p }),
  });

  reg.db({
    id: "transfers.receive", method: "POST", path: "/v1/stock-transfers/:id/receive", tag: T, auth: "user",
    summary: "Receive a transfer, with quantities actually received.",
    input: z.object({ id, lines: z.array(z.object({ lineId: id, receivedQty: z.number().int().min(0) })), note: z.string().max(300).nullable().optional() }),
    handler: ({ input, q }) => q.rpc("receive_stock_transfer", { p_transfer: input.id, p_lines: input.lines, p_note: input.note || null }),
  });

  reg.db({
    id: "transfers.cancel", method: "POST", path: "/v1/stock-transfers/:id/cancel", tag: T, auth: "user",
    summary: "Cancel a transfer that has not been received.",
    input: z.object({ id, reason: z.string().trim().min(3).max(300) }),
    handler: ({ input, q }) => q.rpc("cancel_stock_transfer", { p_transfer: input.id, p_reason: input.reason }),
  });
}
