import { z } from "zod";
import { Registry, boolQ, date, id, intQ, obj } from "../lib/route.js";

const ns = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));

export function purchaseRoutes(reg: Registry) {
  const T = "Purchase";

  reg.db({
    id: "distributors.list", method: "GET", path: "/v1/orgs/:orgId/distributors", tag: T, auth: "user",
    summary: "Distributors (suppliers). active=true hides inactive ones.",
    input: z.object({ orgId: id, active: boolQ }),
    handler: ({ input, q }) => q.rows(
      `select id, name, gstin, state_code, phone, drug_licence_no, drug_licence_valid_to, credit_days, is_active
         from distributors where org_id = $1 and (not $2 or is_active) order by name`, [input.orgId, input.active]),
  });

  reg.db({
    id: "distributors.create", method: "POST", path: "/v1/orgs/:orgId/distributors", tag: T, auth: "user",
    summary: "Add a distributor with drug licence details.",
    input: z.object({
      orgId: id, name: z.string().trim().min(2).max(160), gstin: ns(15), stateCode: z.string().regex(/^\d{2}$/), drugLicenceNo: z.string().trim().min(1).max(120),
      drugLicenceValidTo: date.nullable().optional(), creditDays: z.number().int().min(0).max(365).default(0), phone: ns(20),
    }),
    handler: ({ input, q }) => q.one(
      `insert into distributors (org_id, name, gstin, state_code, drug_licence_no, drug_licence_valid_to, credit_days, phone)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id, name`,
      [input.orgId, input.name, input.gstin, input.stateCode, input.drugLicenceNo, input.drugLicenceValidTo ?? null, input.creditDays, input.phone]),
  });

  reg.db({
    id: "purchases.list", method: "GET", path: "/v1/stores/:storeId/purchases", tag: T, auth: "user",
    summary: "Purchase invoices (GRNs). from/to filter on the supplier invoice date (then oldest first); otherwise newest entered first.",
    input: z.object({ storeId: id, from: date.optional(), to: date.optional(), limit: intQ(50, 5000) }),
    handler: ({ input, q }) => q.rows(
      `select i.id, i.supplier_invoice_no, i.supplier_invoice_date, i.taxable_paise, i.cgst_paise, i.sgst_paise, i.igst_paise, i.total_paise,
              i.due_date, i.inter_state, i.created_at,
              (select json_build_object('name', d.name, 'gstin', d.gstin) from distributors d where d.id = i.distributor_id) as distributors
         from purchase_invoices i
        where i.store_id = $1 and ($2::date is null or i.supplier_invoice_date >= $2) and ($3::date is null or i.supplier_invoice_date <= $3)
        order by case when $2::date is null and $3::date is null then null else i.supplier_invoice_date end, i.created_at desc
        limit $4`,
      [input.storeId, input.from ?? null, input.to ?? null, input.limit]),
  });

  reg.db({
    id: "purchases.post", method: "POST", path: "/v1/purchases", tag: T, auth: "user",
    summary: "Post a goods receipt against a supplier invoice (idempotent).",
    input: z.object({ p: obj }),
    handler: ({ input, q }) => q.rpc("post_purchase", { p: input.p }),
  });

  reg.db({
    id: "suppliers.balances", method: "GET", path: "/v1/orgs/:orgId/supplier-balances", tag: T, auth: "user",
    summary: "Payables per distributor. due=true: only non-zero, oldest due first.",
    input: z.object({ orgId: id, due: boolQ }),
    handler: ({ input, q }) => q.rows(
      `select * from v_supplier_balances where org_id = $1 and (not $2 or due_paise <> 0)
        order by case when $2 then oldest_due_date end, name`, [input.orgId, input.due]),
  });

  reg.db({
    id: "suppliers.payment", method: "POST", path: "/v1/supplier-payments", tag: T, auth: "user",
    summary: "Pay a distributor (idempotent).",
    input: z.object({ p: obj }),
    handler: ({ input, q }) => q.rpc("post_supplier_payment", { p: input.p }),
  });

  reg.db({
    id: "returns.batches", method: "GET", path: "/v1/stores/:storeId/returnable-batches", tag: T, auth: "user",
    summary: "Batches that can go back to a distributor. view: expiring (≤ 90 days, default) | all · distributorId: last supplier.",
    input: z.object({ storeId: id, view: z.enum(["expiring", "all", "supplier"]).default("expiring"), distributorId: id.optional() }),
    handler: ({ input, q }) => q.rows(
      `select * from v_returnable_batches
        where store_id = $1 and ($2 <> 'expiring' or days_to_expiry <= 90) and ($3::uuid is null or $2 = 'all' or last_distributor_id = $3)
        order by expiry limit 500`, [input.storeId, input.view, input.distributorId ?? null]),
  });

  reg.db({
    id: "returns.list", method: "GET", path: "/v1/stores/:storeId/purchase-returns", tag: T, auth: "user",
    summary: "Debit notes issued to distributors.",
    input: z.object({ storeId: id, limit: intQ(30, 500) }),
    handler: ({ input, q }) => q.rows(
      `select r.id, r.debit_note_no, r.return_date, r.reason, r.total_paise,
              (select json_build_object('name', d.name) from distributors d where d.id = r.distributor_id) as distributors
         from purchase_returns r where r.store_id = $1 order by r.created_at desc limit $2`, [input.storeId, input.limit]),
  });

  reg.db({
    id: "returns.post", method: "POST", path: "/v1/purchase-returns", tag: T, auth: "user",
    summary: "Return stock to a distributor → debit note (idempotent).",
    input: z.object({ p: obj }),
    handler: ({ input, q }) => q.rpc("post_purchase_return", { p: input.p }),
  });

  reg.db({
    id: "reorder.suggestions", method: "GET", path: "/v1/stores/:storeId/reorder-suggestions", tag: T, auth: "user",
    summary: "Short list: items at or below reorder level or running out, with last supplier and rate.",
    input: z.object({ storeId: id, days: intQ(30, 365) }),
    handler: ({ input, q }) => q.rpc("reorder_suggestions", { p_store: input.storeId, p_days: input.days }),
  });

  reg.db({
    id: "po.list", method: "GET", path: "/v1/stores/:storeId/purchase-orders", tag: T, auth: "user",
    summary: "Purchase orders with lines.",
    input: z.object({ storeId: id, limit: intQ(50, 500) }),
    handler: ({ input, q }) => q.rows(
      `select o.id, o.po_no, o.status, o.created_at, o.distributor_id,
              (select coalesce(json_agg(json_build_object('qty_packs', l.qty_packs, 'expected_rate_paise', l.expected_rate_paise,
                        'products', (select json_build_object('name', p.name, 'manufacturer', p.manufacturer, 'pack_label', p.pack_label) from products p where p.id = l.product_id))
                        order by l.id), '[]'::json)
                 from purchase_order_lines l where l.po_id = o.id) as purchase_order_lines
         from purchase_orders o where o.store_id = $1 order by o.created_at desc limit $2`, [input.storeId, input.limit]),
  });

  reg.db({
    id: "po.create", method: "POST", path: "/v1/purchase-orders", tag: T, auth: "user",
    summary: "Raise a purchase order from the short list.",
    input: z.object({ p: obj }),
    handler: ({ input, q }) => q.rpc("create_purchase_order", { p: input.p }),
  });

  reg.db({
    id: "po.status", method: "POST", path: "/v1/purchase-orders/:id/status", tag: T, auth: "user",
    summary: "Mark a purchase order sent, received or cancelled.",
    input: z.object({ id, status: z.string() }),
    handler: ({ input, q }) => q.rpc("set_purchase_order_status", { p_po: input.id, p_status: input.status }),
  });
}
