import { z } from "zod";
import { ApiError } from "../lib/errors.js";
import { Registry, date, id, obj } from "../lib/route.js";

export const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

export function orgRoutes(reg: Registry) {
  const T = "Organisation";

  reg.db({
    id: "me.context", method: "GET", path: "/v1/me", tag: T, auth: "user",
    summary: "Signed-in user with their pharmacies, stores (with pharmacists on duty) and role in each.",
    handler: async ({ q, user }) => {
      const ctx = await q.rpc<{ orgs: unknown[] }>("my_context");
      return { user: { id: user.id, email: user.email, emailVerified: user.emailVerified, phone: user.phone }, orgs: ctx?.orgs ?? [] };
    },
  });

  reg.db({
    id: "orgs.create", method: "POST", path: "/v1/orgs", tag: T, auth: "user",
    summary: "Onboarding: create a pharmacy with its first store; the caller becomes owner.",
    input: z.object({ p: obj }),
    handler: ({ input, q }) => q.rpc("create_organization", { p: input.p }),
  });

  reg.db({
    id: "invitations.accept", method: "POST", path: "/v1/invitations/:token/accept", tag: T, auth: "user",
    summary: "Join a pharmacy with an invitation sent to the signed-in user's (verified) email.",
    input: z.object({ token: id }),
    handler: async ({ input, q }) => ({ orgId: await q.rpc("accept_invitation", { p_token: input.token }) }),
  });

  reg.db({
    id: "members.list", method: "GET", path: "/v1/orgs/:orgId/members", tag: T, auth: "user",
    summary: "Users of the pharmacy with role, stores, discount limit and email.",
    input: z.object({ orgId: id }),
    handler: async ({ input, q, deps }) => {
      const rows = await q.rows<{ user_id: string }>(`select user_id, role, active, store_ids, max_discount_pct from memberships where org_id = $1 order by role, user_id`, [input.orgId]);
      if (!rows.length) return [];
      const emails = await deps.db.pool.query(`select user_id, email from app_auth.member_emails($1::uuid[])`, [rows.map((r) => r.user_id)]);
      const by = new Map(emails.rows.map((e) => [e.user_id, e.email]));
      return rows.map((r) => ({ ...r, email: by.get(r.user_id) ?? null }));
    },
  });

  reg.db({
    id: "members.setActive", method: "POST", path: "/v1/orgs/:orgId/members/:userId/active", tag: T, auth: "user",
    summary: "Deactivate or re-activate a user (owner/admin).",
    input: z.object({ orgId: id, userId: id, active: z.boolean() }),
    handler: ({ input, q }) => q.rpc("set_member_active", { p_org: input.orgId, p_user: input.userId, p_active: input.active }),
  });

  reg.db({
    id: "invitations.list", method: "GET", path: "/v1/orgs/:orgId/invitations", tag: T, auth: "user",
    input: z.object({ orgId: id }),
    summary: "Invitations sent by the pharmacy.",
    handler: ({ input, q }) => q.rows(`select id, email, role, accepted_by, accepted_at, revoked, expires_at, token from invitations where org_id = $1 order by created_at desc`, [input.orgId]),
  });

  reg.db({
    id: "invitations.create", method: "POST", path: "/v1/orgs/:orgId/invitations", tag: T, auth: "user",
    summary: "Invite a user by email; returns the invitation token for the link.",
    input: z.object({ orgId: id, email: z.string().trim().toLowerCase().email(), role: z.string(), storeIds: z.array(id).nullable().default(null), maxDiscountPct: z.number().min(0).max(100).default(0) }),
    handler: async ({ input, q }) => ({ token: await q.rpc("invite_member", { p_org: input.orgId, p_email: input.email, p_role: input.role, p_store_ids: input.storeIds, p_max_discount: input.maxDiscountPct }) }),
  });

  reg.db({
    id: "pharmacists.list", method: "GET", path: "/v1/orgs/:orgId/pharmacists", tag: T, auth: "user",
    summary: "Registered pharmacists (no PIN data).",
    input: z.object({ orgId: id }),
    handler: ({ input, q }) => q.rows(`select id, name, council, reg_no, reg_valid_to from pharmacists where org_id = $1 order by name`, [input.orgId]),
  });

  reg.db({
    id: "pharmacists.create", method: "POST", path: "/v1/orgs/:orgId/pharmacists", tag: T, auth: "user",
    summary: "Add a pharmacist with a 4–6 digit approval PIN.",
    input: z.object({ orgId: id, name: z.string().trim().min(1), council: z.string().trim().min(1), regNo: z.string().trim().min(1), regValidTo: date.nullable().optional(), pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits") }),
    handler: async ({ input, q }) => ({ id: await q.rpc("add_pharmacist", { p_org: input.orgId, p_name: input.name, p_council: input.council, p_reg_no: input.regNo, p_reg_valid_to: input.regValidTo ?? null, p_pin: input.pin }) }),
  });

  reg.db({
    id: "pharmacists.pin", method: "POST", path: "/v1/pharmacists/:id/pin", tag: T, auth: "user",
    summary: "Set a pharmacist's approval PIN. Owner/admin may reset without the current PIN (also ends a lockout); anyone else must give the current PIN. Audited.",
    input: z.object({ id, currentPin: z.string().regex(/^\d{4,6}$/).optional(), newPin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits") }),
    handler: async ({ input, q }) => {
      await q.rpc("set_pharmacist_pin", { p_pharmacist: input.id, p_old_pin: input.currentPin ?? null, p_new_pin: input.newPin });
      return { ok: true };
    },
  });

  reg.db({
    id: "licences.list", method: "GET", path: "/v1/orgs/:orgId/licences", tag: T, auth: "user",
    summary: "Drug and other licences. storeId and kind (prefix, e.g. 'Form 2') filter the list.",
    input: z.object({ orgId: id, storeId: id.optional(), kind: z.string().max(40).optional() }),
    handler: ({ input, q }) => q.rows(
      `select id, store_id, kind, number, valid_from, valid_to from licences
        where org_id = $1 and ($2::uuid is null or store_id = $2) and ($3::text is null or kind ilike $3 || '%') order by valid_to nulls last`,
      [input.orgId, input.storeId ?? null, input.kind ?? null]),
  });

  reg.db({
    id: "licences.create", method: "POST", path: "/v1/orgs/:orgId/licences", tag: T, auth: "user",
    summary: "Record a licence (owner/admin).",
    input: z.object({ orgId: id, storeId: id, kind: z.string().trim().min(1).max(80), number: z.string().trim().min(1).max(80), validFrom: date.nullable().optional(), validTo: date.nullable().optional() }),
    handler: ({ input, q }) => q.one(
      `insert into licences (org_id, store_id, kind, number, valid_from, valid_to) values ($1, $2, $3, $4, $5, $6) returning id`,
      [input.orgId, input.storeId, input.kind, input.number, input.validFrom ?? null, input.validTo ?? null]),
  });

  reg.db({
    id: "licences.alerts", method: "GET", path: "/v1/licence-alerts", tag: T, auth: "user",
    summary: "Licences and pharmacist registrations expiring soon, across the user's pharmacies.",
    handler: ({ q }) => q.rows(`select kind, name, number, valid_to, days_left, store_name from v_licence_alerts order by valid_to`),
  });

  reg.db({
    id: "stores.list", method: "GET", path: "/v1/orgs/:orgId/stores", tag: T, auth: "user",
    summary: "Branches of the pharmacy.",
    input: z.object({ orgId: id }),
    handler: ({ input, q }) => q.rows(`select id, code, name, gstin, address, state_code, gst_scheme from stores where org_id = $1 order by code`, [input.orgId]),
  });

  reg.db({
    id: "stores.create", method: "POST", path: "/v1/orgs/:orgId/stores", tag: T, auth: "user",
    summary: "Add a branch (owner/admin). Branches under the same GSTIN file one combined GST return and can transfer stock on a delivery challan.",
    input: z.object({
      orgId: id,
      store: z.object({
        code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,5}$/, "Store code: 1–5 letters/digits"),
        name: z.string().trim().min(2).max(120),
        gstScheme: z.enum(["regular", "composition"]).default("regular"),
        gstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{13}$/, "GSTIN must be 15 characters").nullable().optional(),
        stateCode: z.string().regex(/^\d{2}$/, "Choose the state"),
        address: z.string().trim().min(5).max(300),
        pincode: z.string().regex(/^\d{6}$/, "Pincode must be 6 digits"),
        phone: z.string().trim().max(20).nullable().optional(),
      }),
    }),
    handler: async ({ input, q }) => {
      const dup = await q.one(`select 1 as x from stores where org_id = $1 and code = $2`, [input.orgId, input.store.code]);
      if (dup) throw new ApiError(409, "23505", `Store code ${input.store.code} is already used — pick another (it starts every invoice number)`);
      return { storeId: await q.rpc("add_store", { p_org: input.orgId, s: { ...input.store, gstin: input.store.gstin || null, phone: input.store.phone || null } }) };
    },
  });

  reg.db({
    id: "parties.list", method: "GET", path: "/v1/orgs/:orgId/parties", tag: T, auth: "user",
    summary: "Customers and distributors for ledger and voucher pickers.",
    input: z.object({ orgId: id }),
    handler: async ({ input, q }) => ({
      customers: await q.rows(`select id, name, phone from customers where org_id = $1 order by name limit 3000`, [input.orgId]),
      distributors: await q.rows(`select id, name from distributors where org_id = $1 order by name`, [input.orgId]),
    }),
  });
}
