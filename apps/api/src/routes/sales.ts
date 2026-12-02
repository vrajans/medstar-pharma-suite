import { z } from "zod";
import { Registry, date, id, intQ, obj } from "../lib/route.js";
import { like } from "./org.js";

const IST_DAY_START = (p: string) => `((${p})::date::timestamp at time zone 'Asia/Kolkata')`;

export function salesRoutes(reg: Registry) {
  const T = "Sales";

  reg.db({
    id: "sales.list", method: "GET", path: "/v1/stores/:storeId/sales", tag: T, auth: "user",
    summary: "Bills, newest first. q matches the invoice number; date (IST) limits to one day.",
    input: z.object({ storeId: id, q: z.string().trim().max(40).optional(), date: date.optional(), limit: intQ(100, 1000) }),
    handler: ({ input, q }) => q.rows(
      `select b.id, b.invoice_no, b.provisional_no, b.billed_at, b.total_paise, b.status, b.needs_review, b.channel,
              (select json_build_object('name', c.name, 'phone', c.phone) from customers c where c.id = b.customer_id) as customers
         from sales_bills b
        where b.store_id = $1
          and ($2::text is null or b.invoice_no ilike $2)
          and ($3::date is null or (b.billed_at >= ${IST_DAY_START("$3")} and b.billed_at < ${IST_DAY_START("$3::date + 1")}))
        order by b.billed_at desc limit $4`,
      [input.storeId, input.q ? like(input.q) : null, input.date ?? null, input.limit]),
  });

  reg.db({
    id: "sales.get", method: "GET", path: "/v1/sales/:id", tag: T, auth: "user",
    summary: "One bill with lines, payments, credit notes and the HSN tax split.",
    input: z.object({ id, storeId: id.optional() }),
    handler: async ({ input, q }) => {
      const bill = await q.one(
        `select b.*,
                (select json_build_object('name', c.name, 'phone', c.phone, 'gstin', c.gstin, 'address', c.address) from customers c where c.id = b.customer_id) as customers,
                (select json_build_object('name', p.name, 'reg_no', p.reg_no) from pharmacists p where p.id = b.pharmacist_id) as pharmacists,
                (select json_build_object('patient_name', r.patient_name, 'prescriber_name', r.prescriber_name, 'prescriber_reg_no', r.prescriber_reg_no) from prescriptions r where r.id = b.prescription_id) as prescriptions
           from sales_bills b where b.id = $1 and ($2::uuid is null or b.store_id = $2)`, [input.id, input.storeId ?? null]);
      if (!bill) return { bill: null, lines: [], payments: [], returns: [], tax: [] };
      const [lines, payments, returns, tax] = await Promise.all([
        q.rows(`select * from v_bill_lines where bill_id = $1 order by id`, [input.id]),
        q.rows(`select mode, amount_paise, reference, created_at from payments where bill_id = $1 order by id`, [input.id]),
        q.rows(`select id, credit_note_no, returned_at, reason, refund_mode, total_paise from sales_returns where bill_id = $1 order by returned_at`, [input.id]),
        q.rows(`select id, hsn, gst_rate, taxable_paise, cgst_paise, sgst_paise, igst_paise from sales_bill_lines where bill_id = $1`, [input.id]),
      ]);
      return { bill, lines, payments, returns, tax };
    },
  });

  reg.db({
    id: "sales.cancel", method: "POST", path: "/v1/sales/:id/cancel", tag: T, auth: "user",
    summary: "Same-day cancellation with a reason (owner/admin, or the biller within 30 minutes).",
    input: z.object({ id, reason: z.string().trim().min(3).max(300) }),
    handler: ({ input, q }) => q.rpc("cancel_sale", { p_bill: input.id, p_reason: input.reason }),
  });

  reg.db({
    id: "sales.return", method: "POST", path: "/v1/sales/:id/returns", tag: T, auth: "user",
    summary: "Customer return against the bill → credit note.",
    input: z.object({ id, p: obj }),
    handler: ({ input, q }) => q.rpc("post_sales_return", { p: { ...input.p, billId: input.id } }),
  });

  reg.db({
    id: "dashboard.get", method: "GET", path: "/v1/stores/:storeId/dashboard", tag: "Dashboard", auth: "user",
    summary: "Today's sales (IST), stock counts and licence alerts for the home screen.",
    input: z.object({ storeId: id }),
    handler: async ({ input, q }) => {
      const sales = await q.one<{ bills: number; total: number }>(
        `select count(*)::int as bills, coalesce(sum(total_paise), 0)::bigint as total from sales_bills
          where store_id = $1 and status = 'posted' and billed_at >= ${IST_DAY_START("(now() at time zone 'Asia/Kolkata')::date")}`, [input.storeId]);
      const stock = await q.one<{ expiring: number; blocked: number; value: number }>(
        `select count(*) filter (where status = 'active' and days_to_expiry between 0 and 60)::int as expiring,
                count(*) filter (where status <> 'active' or days_to_expiry < 0)::int as blocked,
                coalesce(sum(value_at_cost_paise) filter (where status = 'active'), 0)::bigint as value
           from v_stock_by_batch where store_id = $1 and qty_on_hand > 0`, [input.storeId]);
      const alerts = await q.rows(`select kind, name, number, valid_to, days_left, store_name from v_licence_alerts order by valid_to`);
      return { billsToday: sales?.bills ?? 0, salesTodayPaise: Number(sales?.total ?? 0), expiringCount: stock?.expiring ?? 0, blockedCount: stock?.blocked ?? 0, stockValuePaise: Number(stock?.value ?? 0), alerts };
    },
  });
}
