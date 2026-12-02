import { z } from "zod";
import { Registry, date, id, intQ } from "../lib/route.js";
import { like } from "./org.js";

const IST = (p: string) => `((${p})::date::timestamp at time zone 'Asia/Kolkata')`;

export function complianceRoutes(reg: Registry) {
  const T = "Compliance";

  reg.db({
    id: "compliance.summary", method: "GET", path: "/v1/stores/:storeId/compliance/summary", tag: T, auth: "user",
    summary: "This month: register entries per schedule, prescriptions captured, blocked batches still holding stock.",
    input: z.object({ storeId: id, orgId: id, since: date }),
    handler: async ({ input, q }) => {
      const reg = await q.rows<{ schedule: string; n: number }>(
        `select schedule::text as schedule, count(*)::int as n from schedule_register where store_id = $1 and entry_date >= $2 group by schedule`, [input.storeId, input.since]);
      const registers: Record<string, number> = {};
      for (const r of reg) registers[r.schedule] = r.n;
      return {
        registers,
        prescriptions: await q.count(`select 1 from prescriptions where org_id = $1 and created_at >= ${IST("$2")}`, [input.orgId, input.since]),
        blockedBatches: await q.count(`select 1 from batches where store_id = $1 and status in ('recalled', 'nsq', 'quarantined') and qty_on_hand > 0`, [input.storeId]),
      };
    },
  });

  reg.db({
    id: "registers.list", method: "GET", path: "/v1/stores/:storeId/schedule-register", tag: T, auth: "user",
    summary: "Schedule H1 / X / NDPS register entries for a date range. q: patient, prescriber, product or invoice.",
    input: z.object({ storeId: id, schedule: z.string().max(10), from: date, to: date, q: z.string().trim().max(80).optional() }),
    handler: ({ input, q }) => q.rows(
      `select id, entry_date, invoice_no, patient_name, patient_address, prescriber_name, prescriber_reg_no, prescriber_address, product_name, batch_no, qty_base, created_at
         from schedule_register
        where store_id = $1 and schedule::text = $2 and entry_date between $3 and $4
          and ($5::text is null or patient_name ilike $5 or prescriber_name ilike $5 or product_name ilike $5 or invoice_no ilike $5)
        order by entry_date, id limit 5000`,
      [input.storeId, input.schedule, input.from, input.to, input.q ? like(input.q) : null]),
  });

  reg.db({
    id: "controlled.summary", method: "GET", path: "/v1/stores/:storeId/controlled-stock", tag: T, auth: "user",
    summary: "Opening, received, sold and closing stock of Schedule X / NDPS items for the period.",
    input: z.object({ storeId: id, from: date, to: date }),
    handler: ({ input, q }) => q.rpc("controlled_stock_summary", { p_store: input.storeId, p_from: input.from, p_to: input.to }),
  });

  reg.db({
    id: "prescriptions.list", method: "GET", path: "/v1/orgs/:orgId/prescriptions", tag: T, auth: "user",
    summary: "Captured prescriptions. q: patient, prescriber or registration no. · from/to: IST dates.",
    input: z.object({ orgId: id, q: z.string().trim().max(80).optional(), from: date.optional(), to: date.optional(), limit: intQ(300, 3000) }),
    handler: ({ input, q }) => q.rows(
      `select r.id, r.rx_date, r.created_at, r.patient_name, r.prescriber_name, r.prescriber_reg_no, r.image_path, r.verification_status, r.times_used,
              (select json_build_object('name', p.name) from pharmacists p where p.id = r.verified_by) as pharmacists
         from prescriptions r
        where r.org_id = $1 and ($2::text is null or r.patient_name ilike $2 or r.prescriber_name ilike $2 or r.prescriber_reg_no ilike $2)
          and ($3::date is null or r.created_at >= ${IST("$3")}) and ($4::date is null or r.created_at < ${IST("$4::date + 1")})
        order by r.created_at desc limit $5`,
      [input.orgId, input.q ? like(input.q) : null, input.from ?? null, input.to ?? null, input.limit]),
  });

  reg.db({
    id: "audit.list", method: "GET", path: "/v1/orgs/:orgId/audit-log", tag: T, auth: "user",
    summary: "Audit trail (owner / admin / auditor), newest first, with the user's email.",
    input: z.object({ orgId: id, action: z.string().max(60).optional(), from: date.optional(), to: date.optional(), limit: intQ(500, 5000) }),
    handler: async ({ input, q, deps }) => {
      const rows = await q.rows<{ user_id: string | null }>(
        `select id, created_at, user_id, action, entity, entity_id, details from audit_log
          where org_id = $1 and ($2::text is null or action = $2)
            and ($3::date is null or created_at >= ${IST("$3")}) and ($4::date is null or created_at < ${IST("$4::date + 1")})
          order by id desc limit $5`,
        [input.orgId, input.action ?? null, input.from ?? null, input.to ?? null, input.limit]);
      const ids = [...new Set(rows.map((r) => r.user_id).filter((x): x is string => !!x))];
      if (!ids.length) return rows;
      // emails only for users who are (or were) members of this pharmacy
      const members = await q.rows<{ user_id: string }>(`select user_id from memberships where org_id = $1 and user_id = any($2::uuid[])`, [input.orgId, ids]);
      const emails = members.length ? (await deps.db.pool.query(`select user_id, email from app_auth.member_emails($1::uuid[])`, [members.map((m) => m.user_id)])).rows : [];
      const by = new Map(emails.map((e) => [e.user_id, e.email]));
      return rows.map((r) => ({ ...r, user_email: r.user_id ? by.get(r.user_id) ?? null : null }));
    },
  });
}
