import { z } from "zod";
import type { Q } from "../lib/db.js";
import { forbidden } from "../lib/errors.js";
import { Registry, boolQ, id } from "../lib/route.js";
import { like } from "./org.js";

const s = (max: number) => z.string().trim().max(max);
const ns = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));

/** Product master fields an editor can set (column names as stored). */
const ProductFields = z.object({
  name: s(160).min(2), manufacturer: ns(120), composition: ns(300), dosage_form: ns(60), category: s(40),
  hsn: z.string().regex(/^[0-9]{4,8}$/, "HSN must be 4–8 digits"), schedule: s(10), rx_required: z.boolean(), habit_forming: z.boolean(),
  cold_chain: z.boolean(), pack_label: s(30), base_unit_label: s(30), units_per_pack: z.number().int().min(1).max(10000),
  allow_loose: z.boolean(), reorder_level: z.number().int().min(0).max(1_000_000), rack: ns(30),
  gst_rate_override: z.number().min(0).max(40).nullable(), listed_online: z.boolean(), is_active: z.boolean(), blocked_reason: ns(300),
});
const COLS = Object.keys(ProductFields.shape) as Array<keyof z.infer<typeof ProductFields>>;
const barcodes = z.array(z.string().trim().min(3).max(64)).max(20).default([]);

async function syncBarcodes(q: Q, orgId: string, productId: string, codes: string[]) {
  const want = [...new Set(codes)];
  await q.raw.query(`delete from product_barcodes where product_id = $1 and barcode <> all($2::text[])`, [productId, want]);
  if (want.length) await q.raw.query(
    `insert into product_barcodes (org_id, product_id, barcode) select $1, $2, b from unnest($3::text[]) b
      where not exists (select 1 from product_barcodes x where x.product_id = $2 and x.barcode = b)`, [orgId, productId, want]);
}

export function productRoutes(reg: Registry) {
  const T = "Products";

  reg.db({
    id: "products.list", method: "GET", path: "/v1/orgs/:orgId/products", tag: T, auth: "user",
    summary: "Product master with batches per store. q: name or composition · schedule · inactive: include inactive.",
    input: z.object({ orgId: id, q: s(80).optional(), schedule: s(10).optional(), inactive: boolQ, limit: z.coerce.number().int().min(1).max(3000).default(300) }),
    handler: ({ input, q }) => q.rows(
      `select p.id, p.name, p.manufacturer, p.composition, p.schedule, p.hsn, p.units_per_pack, p.pack_label, p.base_unit_label, p.reorder_level,
              p.rack, p.is_active, p.cold_chain, p.gst_rate_override, p.blocked_reason,
              (select coalesce(json_agg(json_build_object('store_id', b.store_id, 'qty_on_hand', b.qty_on_hand, 'status', b.status, 'expiry', b.expiry)), '[]'::json)
                 from batches b where b.product_id = p.id) as batches
         from products p
        where p.org_id = $1 and ($2::text is null or p.name ilike $2 or p.composition ilike $2)
          and ($3::text is null or p.schedule::text = $3) and ($4 or p.is_active)
        order by p.name limit $5`,
      [input.orgId, input.q ? like(input.q) : null, input.schedule ?? null, input.inactive, input.limit]),
  });

  reg.db({
    id: "products.codes", method: "GET", path: "/v1/orgs/:orgId/products/codes", tag: T, auth: "user",
    summary: "Every product with pack size and barcodes, for matching import files.",
    input: z.object({ orgId: id }),
    timeoutMs: 60_000,
    handler: ({ input, q }) => q.rows(
      `select p.id, p.name, p.units_per_pack,
              (select coalesce(json_agg(json_build_object('barcode', x.barcode)), '[]'::json) from product_barcodes x where x.product_id = p.id) as product_barcodes
         from products p where p.org_id = $1 order by p.name`, [input.orgId]),
  });

  reg.db({
    id: "products.get", method: "GET", path: "/v1/products/:id", tag: T, auth: "user",
    summary: "One product with barcodes and its batches at storeId.",
    input: z.object({ id, storeId: id }),
    handler: async ({ input, q }) => ({
      product: await q.one(`select * from products where id = $1`, [input.id]),
      barcodes: await q.rows(`select barcode from product_barcodes where product_id = $1 order by barcode`, [input.id]),
      batches: await q.rows(`select id, batch_no, expiry, qty_on_hand, pack_mrp_paise, cost_per_unit_paise, status from batches where product_id = $1 and store_id = $2 order by expiry`, [input.id, input.storeId]),
    }),
  });

  reg.db({
    id: "products.create", method: "POST", path: "/v1/orgs/:orgId/products", tag: T, auth: "user",
    summary: "Add a product with its barcodes.",
    input: z.object({ orgId: id, product: ProductFields, barcodes }),
    handler: async ({ input, q }) => {
      const vals = COLS.map((c) => input.product[c]);
      const r = await q.one<{ id: string }>(
        `insert into products (org_id, ${COLS.join(", ")}) values ($1, ${COLS.map((_, i) => `$${i + 2}`).join(", ")}) returning id`, [input.orgId, ...vals]);
      await syncBarcodes(q, input.orgId, r!.id, input.barcodes);
      return r;
    },
  });

  reg.db({
    id: "products.update", method: "PATCH", path: "/v1/products/:id", tag: T, auth: "user",
    summary: "Edit a product and replace its barcodes. Regulated fields are written to the audit trail by the database.",
    input: z.object({ id, product: ProductFields, barcodes }),
    handler: async ({ input, q }) => {
      const vals = COLS.map((c) => input.product[c]);
      const r = await q.one<{ id: string; org_id: string }>(
        `update products set ${COLS.map((c, i) => `${c} = $${i + 2}`).join(", ")}, updated_at = now() where id = $1 returning id, org_id`, [input.id, ...vals]);
      if (!r) throw forbidden("Not allowed to edit this product");
      await syncBarcodes(q, r.org_id, r.id, input.barcodes);
      return { id: r.id };
    },
  });

  reg.db({
    id: "products.import", method: "POST", path: "/v1/orgs/:orgId/products/import", tag: T, auth: "user",
    summary: "Bulk product import from the CSV template. dryRun validates without saving.",
    input: z.object({ orgId: id, rows: z.array(z.record(z.string(), z.unknown())).max(20_000), dryRun: z.boolean().default(true) }),
    timeoutMs: 120_000,
    handler: ({ input, q }) => q.rpc("import_products", { p_org: input.orgId, p_rows: input.rows, p_dry_run: input.dryRun }),
  });
}
