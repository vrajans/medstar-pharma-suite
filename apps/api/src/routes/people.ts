import { z } from "zod";
import { forbidden } from "../lib/errors.js";
import { Registry, boolQ, id, intQ, obj } from "../lib/route.js";
import { like } from "./org.js";

const optText = (max = 300) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));

export function peopleRoutes(reg: Registry) {
  reg.db({
    id: "customers.list", method: "GET", path: "/v1/orgs/:orgId/customers", tag: "Customers", auth: "user",
    summary: "Customers with credit (udhaar) balance. q: name or phone · due: only with dues · active: only active · sort: outstanding|name.",
    input: z.object({ orgId: id, q: z.string().trim().max(60).optional(), due: boolQ, active: boolQ, withAddress: boolQ, limit: intQ(300, 3000) }),
    handler: async ({ input, q }) => {
      const rows = await q.rows<{ customer_id: string }>(
        `select v.*${input.withAddress ? ", (select c.address from customers c where c.id = v.customer_id) as address" : ""}
           from v_customer_balances v
          where v.org_id = $1 and ($2::text is null or v.name ilike $2 or v.phone ilike $2)
            and (not $3 or v.outstanding_paise > 0) and (not $4 or v.is_active)
          order by v.outstanding_paise desc limit $5`,
        [input.orgId, input.q ? like(input.q) : null, input.due, input.active, input.limit]);
      return rows;
    },
  });

  reg.db({
    id: "customers.create", method: "POST", path: "/v1/orgs/:orgId/customers", tag: "Customers", auth: "user",
    summary: "Add a customer at the counter and record their service consent (DPDP notice version).",
    input: z.object({ orgId: id, name: optText(120), phone: z.string().regex(/^\d{10}$/, "Mobile must be 10 digits"), address: optText(), gstin: optText(15), noticeVersion: z.string().max(20).default("2026-11"), refillConsent: z.boolean().default(false) }),
    handler: async ({ input, q }) => {
      const c = await q.one<{ id: string }>(
        `insert into customers (org_id, name, phone, address, gstin) values ($1, $2, $3, $4, $5) returning id, name, phone`,
        [input.orgId, input.name, input.phone, input.address, input.gstin]);
      await q.raw.query(`insert into consents (org_id, customer_id, purpose, notice_version, granted, channel) values ($1, $2, 'service', $3, true, 'counter')`, [input.orgId, c!.id, input.noticeVersion]);
      if (input.refillConsent) await q.raw.query(`insert into consents (org_id, customer_id, purpose, notice_version, granted, channel) values ($1, $2, 'refill_reminders', $3, true, 'counter')`, [input.orgId, c!.id, input.noticeVersion]);
      return c;
    },
  });

  reg.db({
    id: "customers.update", method: "PATCH", path: "/v1/customers/:id", tag: "Customers", auth: "user",
    summary: "Change a customer's credit limit.",
    input: z.object({ id, creditLimitPaise: z.number().int().min(0) }),
    handler: async ({ input, q }) => {
      const r = await q.one(`update customers set credit_limit_paise = $2 where id = $1 returning id, credit_limit_paise`, [input.id, input.creditLimitPaise]);
      if (!r) throw forbidden("Not allowed to change this customer");
      return r;
    },
  });

  reg.db({
    id: "customers.receipt", method: "POST", path: "/v1/customer-receipts", tag: "Customers", auth: "user",
    summary: "Customer pays against their credit balance (idempotent).",
    input: z.object({ p: obj }),
    handler: ({ input, q }) => q.rpc("post_customer_receipt", { p: input.p }),
  });

  reg.db({
    id: "doctors.list", method: "GET", path: "/v1/orgs/:orgId/doctors", tag: "Doctors", auth: "user",
    summary: "Prescribers. q matches name or registration number.",
    input: z.object({ orgId: id, q: z.string().trim().max(60).optional(), limit: intQ(300, 3000) }),
    handler: ({ input, q }) => q.rows(
      `select id, name, qualification, council, reg_no, address, phone from doctors
        where org_id = $1 and ($2::text is null or name ilike $2 or reg_no ilike $2) order by name limit $3`,
      [input.orgId, input.q ? like(input.q) : null, input.limit]),
  });

  reg.db({
    id: "doctors.create", method: "POST", path: "/v1/orgs/:orgId/doctors", tag: "Doctors", auth: "user",
    summary: "Add a prescriber.",
    input: z.object({ orgId: id, name: z.string().trim().min(2).max(120), qualification: optText(80), council: optText(80), regNo: optText(40), address: optText(), phone: optText(20) }),
    handler: ({ input, q }) => q.one(
      `insert into doctors (org_id, name, qualification, council, reg_no, address, phone) values ($1, $2, $3, $4, upper($5), $6, $7)
       returning id, name, reg_no, address, qualification`,
      [input.orgId, input.name, input.qualification, input.council, input.regNo, input.address, input.phone]),
  });
}
