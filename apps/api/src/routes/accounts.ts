import { z } from "zod";
import { Registry, boolQ, date, id, intQ, obj } from "../lib/route.js";

const range = { from: date, to: date };
const storeOpt = { storeId: id.optional() };

export function accountsRoutes(reg: Registry) {
  const T = "Accounts";

  reg.db({
    id: "accounts.list", method: "GET", path: "/v1/orgs/:orgId/accounts", tag: T, auth: "user",
    summary: "Chart of accounts (ledgers). active=true: only active ledgers.",
    input: z.object({ orgId: id, active: boolQ }),
    handler: ({ input, q }) => q.rows(`select id, code, name, type, grp, is_system, active from accounts where org_id = $1 and (not $2 or active) order by name`, [input.orgId, input.active]),
  });

  reg.db({
    id: "accounts.create", method: "POST", path: "/v1/orgs/:orgId/accounts", tag: T, auth: "user",
    summary: "Add a ledger under a group.",
    input: z.object({ orgId: id, name: z.string().trim().min(2).max(120), grp: z.string() }),
    handler: async ({ input, q }) => ({ id: await q.rpc("create_account", { p_org: input.orgId, p_name: input.name, p_grp: input.grp }) }),
  });

  reg.db({
    id: "accounts.update", method: "PATCH", path: "/v1/accounts/:id", tag: T, auth: "user",
    summary: "Rename or (de)activate a ledger.",
    input: z.object({ id, name: z.string().trim().min(2).max(120).nullable().optional(), active: z.boolean().nullable().optional() }),
    handler: ({ input, q }) => q.rpc("update_account", { p_account: input.id, p_name: input.name ?? null, p_active: input.active ?? null }),
  });

  reg.db({
    id: "accounts.summary", method: "GET", path: "/v1/orgs/:orgId/accounts/summary", tag: T, auth: "user",
    summary: "Accounts home: trial balance for the year, P&L for the month, period lock, vouchers this month.",
    input: z.object({ orgId: id, fyStart: date, monthStart: date, today: date }),
    handler: async ({ input, q }) => ({
      trialBalance: await q.rpc("trial_balance", { p_org: input.orgId, p_from: input.fyStart, p_to: input.today }),
      pnl: await q.rpc("profit_and_loss", { p_org: input.orgId, p_from: input.monthStart, p_to: input.today }),
      lockedUntil: (await q.one<{ locked_until: string }>(`select locked_until from period_locks where org_id = $1`, [input.orgId]))?.locked_until ?? null,
      vouchersThisMonth: await q.count(`select 1 from vouchers where org_id = $1 and voucher_date >= $2`, [input.orgId, input.monthStart]),
    }),
  });

  reg.db({
    id: "vouchers.list", method: "GET", path: "/v1/orgs/:orgId/vouchers", tag: T, auth: "user",
    summary: "Payment, receipt, contra, journal and expense vouchers.",
    input: z.object({ orgId: id, ...range, kind: z.string().max(20).optional(), ...storeOpt }),
    handler: ({ input, q }) => q.rows(
      `select id, voucher_no, voucher_date, kind, narration, reference, amount_paise, status, reversal_of, reverse_reason, attachment_path, store_id
         from vouchers where org_id = $1 and voucher_date between $2 and $3 and ($4::text is null or kind::text = $4) and ($5::uuid is null or store_id = $5)
        order by voucher_date desc, created_at desc limit 1000`,
      [input.orgId, input.from, input.to, input.kind ?? null, input.storeId ?? null]),
  });

  reg.db({
    id: "vouchers.post", method: "POST", path: "/v1/vouchers", tag: T, auth: "user",
    summary: "Post a voucher (idempotent). Upload any attachment first with PUT /v1/files/documents/{orgId}/vouchers/….",
    input: z.object({ p: obj }),
    handler: ({ input, q }) => q.rpc("post_voucher", { p: input.p }),
  });

  reg.db({
    id: "vouchers.reverse", method: "POST", path: "/v1/vouchers/:id/reverse", tag: T, auth: "user",
    summary: "Reverse a voucher with a reason (posts the opposite entry).",
    input: z.object({ id, reason: z.string().trim().min(3).max(300), date: date.nullable().optional() }),
    handler: ({ input, q }) => q.rpc("reverse_voucher", { p_voucher: input.id, p_reason: input.reason, p_date: input.date ?? null }),
  });

  reg.db({
    id: "daybook.list", method: "GET", path: "/v1/orgs/:orgId/daybook", tag: T, auth: "user",
    summary: "Journal entries with lines for a date range. source: sale, purchase, voucher…",
    input: z.object({ orgId: id, ...range, ...storeOpt, source: z.string().max(40).optional() }),
    handler: ({ input, q }) => q.rows(
      `select e.id, e.entry_date, e.source_type, e.narration, e.created_at,
              (select coalesce(json_agg(json_build_object('debit_paise', l.debit_paise, 'credit_paise', l.credit_paise,
                        'accounts', (select json_build_object('name', a.name) from accounts a where a.id = l.account_id)) order by l.id), '[]'::json)
                 from journal_lines l where l.entry_id = e.id) as journal_lines
         from journal_entries e
        where e.org_id = $1 and e.entry_date between $2 and $3 and ($4::uuid is null or e.store_id = $4) and ($5::text is null or e.source_type::text = $5)
        order by e.entry_date, e.created_at limit 2000`,
      [input.orgId, input.from, input.to, input.storeId ?? null, input.source ?? null]),
  });

  reg.db({
    id: "ledger.report", method: "GET", path: "/v1/accounts/:id/ledger", tag: T, auth: "user",
    summary: "Ledger account statement with opening and running balance. partyId: one customer / distributor.",
    input: z.object({ id, ...range, ...storeOpt, partyId: id.optional() }),
    handler: ({ input, q }) => q.rpc("ledger_report", { p_account: input.id, p_from: input.from, p_to: input.to, p_store: input.storeId ?? null, p_party: input.partyId ?? null }),
  });

  reg.db({
    id: "tb.report", method: "GET", path: "/v1/orgs/:orgId/trial-balance", tag: T, auth: "user",
    summary: "Trial balance.",
    input: z.object({ orgId: id, ...range, ...storeOpt }),
    handler: ({ input, q }) => q.rpc("trial_balance", { p_org: input.orgId, p_from: input.from, p_to: input.to, p_store: input.storeId ?? null }),
  });

  reg.db({
    id: "pnl.report", method: "GET", path: "/v1/orgs/:orgId/profit-and-loss", tag: T, auth: "user",
    summary: "Profit and loss.",
    input: z.object({ orgId: id, ...range, ...storeOpt }),
    handler: ({ input, q }) => q.rpc("profit_and_loss", { p_org: input.orgId, p_from: input.from, p_to: input.to, p_store: input.storeId ?? null }),
  });

  reg.db({
    id: "bs.report", method: "GET", path: "/v1/orgs/:orgId/balance-sheet", tag: T, auth: "user",
    summary: "Balance sheet as of a date.",
    input: z.object({ orgId: id, asOf: date, ...storeOpt }),
    handler: ({ input, q }) => q.rpc("balance_sheet", { p_org: input.orgId, p_as_of: input.asOf, p_store: input.storeId ?? null }),
  });

  reg.db({
    id: "margin.report", method: "GET", path: "/v1/stores/:storeId/margin", tag: T, auth: "user",
    summary: "Gross margin by product, category, manufacturer or day.",
    input: z.object({ storeId: id, ...range, by: z.string().max(20).default("product") }),
    handler: ({ input, q }) => q.rpc("margin_report", { p_store: input.storeId, p_from: input.from, p_to: input.to, p_by: input.by }),
  });

  reg.db({
    id: "lock.get", method: "GET", path: "/v1/orgs/:orgId/period-lock", tag: T, auth: "user",
    summary: "Books locked until this date, with the change history.",
    input: z.object({ orgId: id }),
    handler: async ({ input, q }) => ({
      lockedUntil: (await q.one<{ locked_until: string }>(`select locked_until from period_locks where org_id = $1`, [input.orgId]))?.locked_until ?? null,
      history: await q.rows(`select id, locked_until, previous, reason, changed_at from period_lock_history where org_id = $1 order by changed_at desc limit 50`, [input.orgId]),
    }),
  });

  reg.db({
    id: "lock.set", method: "POST", path: "/v1/orgs/:orgId/period-lock", tag: T, auth: "user",
    summary: "Lock (or, owner only, unlock) the books up to a date.",
    input: z.object({ orgId: id, until: date.nullable(), reason: z.string().max(300).nullable().optional() }),
    handler: ({ input, q }) => q.rpc("set_period_lock", { p_org: input.orgId, p_until: input.until, p_reason: input.reason || null }),
  });

  reg.db({
    id: "opening.balances", method: "POST", path: "/v1/opening-balances", tag: T, auth: "user",
    summary: "Opening ledger and party balances from the previous software (dryRun validates first).",
    input: z.object({ p: obj }),
    timeoutMs: 120_000,
    handler: ({ input, q }) => q.rpc("post_opening_balances", { p: input.p }),
  });

  reg.db({
    id: "tally.export", method: "GET", path: "/v1/orgs/:orgId/tally-export", tag: T, auth: "user",
    summary: "Vouchers for the period in Tally import form.",
    input: z.object({ orgId: id, ...range, ...storeOpt }),
    timeoutMs: 120_000,
    handler: ({ input, q }) => q.rpc("tally_export", { p_org: input.orgId, p_from: input.from, p_to: input.to, p_store: input.storeId ?? null }),
  });

  reg.db({
    id: "gst.gstr1", method: "GET", path: "/v1/stores/:storeId/gstr1", tag: "GST", auth: "user",
    summary: "GSTR-1 for the GSTIN of this store (all branches under it combined).",
    input: z.object({ storeId: id, ...range }),
    timeoutMs: 60_000,
    handler: ({ input, q }) => q.rpc("gstr1", { p_store: input.storeId, p_from: input.from, p_to: input.to }),
  });

  reg.db({
    id: "gst.gstr3b", method: "GET", path: "/v1/stores/:storeId/gstr3b", tag: "GST", auth: "user",
    summary: "GSTR-3B summary with ITC set-off.",
    input: z.object({ storeId: id, ...range }),
    timeoutMs: 60_000,
    handler: ({ input, q }) => q.rpc("gstr3b", { p_store: input.storeId, p_from: input.from, p_to: input.to }),
  });

  reg.db({
    id: "gst.composition", method: "GET", path: "/v1/stores/:storeId/composition", tag: "GST", auth: "user",
    summary: "CMP-08 for composition dealers.",
    input: z.object({ storeId: id, ...range, ratePct: z.coerce.number().min(0).max(10).optional() }),
    handler: ({ input, q }) => q.rpc("composition_summary", { p_store: input.storeId, p_from: input.from, p_to: input.to, p_rate_pct: input.ratePct }),
  });

  reg.db({
    id: "gst.rates", method: "GET", path: "/v1/tax-rates", tag: "GST", auth: "user",
    summary: "GST rates by HSN prefix with effective dates.",
    handler: ({ q }) => q.rows(`select id, hsn_prefix, rate, effective_from, effective_to, note from tax_rates order by hsn_prefix, effective_from desc`),
  });

  reg.db({
    id: "gst.overrides", method: "GET", path: "/v1/orgs/:orgId/gst-overrides", tag: "GST", auth: "user",
    summary: "Products with a product-level GST rate override.",
    input: z.object({ orgId: id, limit: intQ(500, 5000) }),
    handler: ({ input, q }) => q.rows(`select id, name, hsn, gst_rate_override from products where org_id = $1 and gst_rate_override is not null order by name limit $2`, [input.orgId, input.limit]),
  });
}
