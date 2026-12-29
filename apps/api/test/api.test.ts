import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PNG, browser, lastCode, setup, signUp, type Ctx } from "./helpers.js";

let ctx: Ctx;
let owner: ReturnType<typeof browser>;
let other: ReturnType<typeof browser>;
let orgId = "", storeId = "", productId = "", distributorId = "", billId = "";
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const monthStart = today.slice(0, 8) + "01";

beforeAll(async () => {
  ctx = await setup();
  await ctx.db.selfCheck();
}, 120_000);
afterAll(async () => { await ctx?.teardown(); });

describe("health and contract", () => {
  it("reports database up", async () => {
    const r = await ctx.app.request("/health");
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).db).toBe("up");
  });
  it("publishes OpenAPI for every route", async () => {
    const r: any = await (await ctx.app.request("/v1/openapi.json")).json();
    expect(r.openapi).toBe("3.1.0");
    const ops = Object.values(r.paths as Record<string, object>).reduce((n, p) => n + Object.keys(p).length, 0);
    expect(ops).toBe(ctx.registry.routes.length);
    expect(ops).toBeGreaterThan(90);
  });
  it("401 without a session, 404 JSON for unknown routes", async () => {
    expect((await ctx.app.request("/v1/me")).status).toBe(401);
    const r = await ctx.app.request("/v1/nope");
    expect(r.status).toBe(404);
    expect(((await r.json()) as any).error.code).toBe("NOT_FOUND");
  });
});

describe("sign-in", () => {
  it("sign-up needs the emailed code, then signs in with a cookie", async () => {
    owner = browser(ctx);
    const s = await owner.post("/v1/auth/signup", { email: "Owner@Chennai-Pharma.in", password: "Chennai#2026" });
    expect(s.status).toBe(200);
    expect(s.body).toEqual({ status: "verify_email", email: "owner@chennai-pharma.in" });
    expect(owner.cookie).toBe("");
    const bad = await owner.post("/v1/auth/verify-email", { email: "owner@chennai-pharma.in", code: "000000" });
    expect(bad.status).toBe(400);
    const v = await owner.post("/v1/auth/verify-email", { email: "owner@chennai-pharma.in", code: lastCode(ctx, "owner@chennai-pharma.in") });
    expect(v.status).toBe(200);
    expect(v.body.status).toBe("signed_in");
    expect(v.body.token).toBeUndefined();
    expect(owner.cookie).toMatch(/^ms_session=/);
    const me = await owner.get("/v1/auth/session");
    expect(me.body.user.email).toBe("owner@chennai-pharma.in");
    const cookieHeader = v.res.headers.getSetCookie().join(";");
    expect(cookieHeader).toMatch(/HttpOnly/i);
    expect(cookieHeader).toMatch(/SameSite=Lax/i);
  });

  it("rejects weak passwords and duplicate verified accounts", async () => {
    const b = browser(ctx);
    expect((await b.post("/v1/auth/signup", { email: "x@y.in", password: "password" })).status).toBe(400);
    expect((await b.post("/v1/auth/signup", { email: "owner@chennai-pharma.in", password: "Another#2026" })).body.error.code).toBe("ACCOUNT_EXISTS");
  });

  it("wrong password → 401; 10 failures lock the account; reset by code unlocks and signs out other devices", async () => {
    const b = browser(ctx);
    const r = await b.post("/v1/auth/login", { email: "owner@chennai-pharma.in", password: "nope-nope" });
    expect(r.status).toBe(401);
    expect(r.body.error.message).toBe("Wrong email or password");
    // the unknown-email answer is the same
    expect((await b.post("/v1/auth/login", { email: "ghost@chennai-pharma.in", password: "nope-nope" })).body.error.message).toBe("Wrong email or password");
    const victim = await signUp(ctx, "locked@chennai-pharma.in");
    for (let i = 0; i < 9; i++) await browser(ctx).post("/v1/auth/login", { email: "locked@chennai-pharma.in", password: "wrong-pass" });
    const locked = await browser(ctx).post("/v1/auth/login", { email: "locked@chennai-pharma.in", password: "wrong-pass" });
    expect(locked.status).toBe(401);
    const tenth = await browser(ctx).post("/v1/auth/login", { email: "locked@chennai-pharma.in", password: "Chennai#2026" });
    expect(tenth.body.error.code).toBe("ACCOUNT_LOCKED");
    await browser(ctx).post("/v1/auth/password/forgot", { email: "locked@chennai-pharma.in" });
    const fresh = browser(ctx);
    const reset = await fresh.post("/v1/auth/password/reset", { email: "locked@chennai-pharma.in", code: lastCode(ctx, "locked@chennai-pharma.in"), password: "NewPass#2026" });
    expect(reset.status).toBe(200);
    expect((await victim.get("/v1/auth/session")).status).toBe(401); // old device signed out
    expect((await browser(ctx).post("/v1/auth/login", { email: "locked@chennai-pharma.in", password: "NewPass#2026" })).status).toBe(200);
  });

  it("email one-time code signs in; forgot/otp never reveal unknown accounts", async () => {
    expect((await browser(ctx).post("/v1/auth/otp/request", { email: "nobody@chennai-pharma.in" })).body).toEqual({ ok: true });
    const b = browser(ctx);
    expect((await b.post("/v1/auth/otp/request", { email: "owner@chennai-pharma.in" })).status).toBe(200);
    const v = await b.post("/v1/auth/otp/verify", { email: "owner@chennai-pharma.in", code: lastCode(ctx, "owner@chennai-pharma.in") });
    expect(v.status).toBe(200);
    expect((await b.get("/v1/auth/session")).status).toBe(200);
    // a code works once
    expect((await browser(ctx).post("/v1/auth/otp/verify", { email: "owner@chennai-pharma.in", code: lastCode(ctx, "owner@chennai-pharma.in") })).status).toBe(400);
  });

  it("apps get a bearer token; writes with a bearer token need no CSRF header", async () => {
    const r = await browser(ctx).post("/v1/auth/login", { email: "owner@chennai-pharma.in", password: "Chennai#2026", client: "app" });
    expect(r.body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const me = await ctx.app.request("/v1/me", { headers: { authorization: `Bearer ${r.body.token}` } });
    expect(me.status).toBe(200);
    const out = await ctx.app.request("/v1/auth/logout", { method: "POST", headers: { authorization: `Bearer ${r.body.token}` } });
    expect(out.status).toBe(200);
    expect((await ctx.app.request("/v1/me", { headers: { authorization: `Bearer ${r.body.token}` } })).status).toBe(401);
  });

  it("cookie writes without the x-medstar-client header are refused (CSRF)", async () => {
    const r = await ctx.app.request("/v1/orgs", { method: "POST", headers: { cookie: owner.cookie, "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).error.code).toBe("CSRF");
  });

  it("Supabase bcrypt hashes carried over still sign in and are upgraded to scrypt", async () => {
    // $2a$10$ hash of "Legacy#2026"
    const bcrypt = (await import("bcryptjs")).default;
    const hash = await bcrypt.hash("Legacy#2026", 10);
    await ctx.sql(`insert into app_auth.users (email, password_hash, email_verified_at) values ('legacy@chennai-pharma.in', $1, now())`, [hash]);
    expect((await browser(ctx).post("/v1/auth/login", { email: "legacy@chennai-pharma.in", password: "Legacy#2026" })).status).toBe(200);
    const [row] = await ctx.sql(`select password_hash from app_auth.users where email = 'legacy@chennai-pharma.in'`);
    expect(row.password_hash).toMatch(/^scrypt\$/);
  });

  it("lists and revokes devices", async () => {
    const list = await owner.get("/v1/auth/sessions");
    expect(list.body.length).toBeGreaterThanOrEqual(2);
    expect(list.body.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect((await owner.del("/v1/auth/sessions/others")).status).toBe(200);
    expect((await owner.get("/v1/auth/sessions")).body).toHaveLength(1);
  });
});

describe("pharmacy flow through the API", () => {
  it("onboards a pharmacy and returns it in /v1/me", async () => {
    const r = await owner.post("/v1/orgs", { p: { legalName: "Chennai Pharma LLP", tradeName: "Chennai Pharma", pan: "ABCPC1234D",
      store: { code: "CHN1", name: "Chennai Pharma Adyar", gstScheme: "composition", stateCode: "33", address: "Adyar, Chennai", pincode: "600020" } } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    orgId = r.body.orgId; storeId = r.body.storeId;
    const me = await owner.get("/v1/me");
    expect(me.body.orgs).toHaveLength(1);
    expect(me.body.orgs[0].role).toBe("owner");
    expect(me.body.orgs[0].stores[0].id).toBe(storeId);
  });

  it("adds a second branch (owner only, unique code) and it appears in /v1/me", async () => {
    const branch = { code: "CHN2", name: "Chennai Pharma Velachery", gstScheme: "composition", stateCode: "33", address: "Velachery, Chennai", pincode: "600042" };
    const r = await owner.post(`/v1/orgs/${orgId}/stores`, { store: branch });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.storeId).toMatch(/^[0-9a-f-]{36}$/);
    const dup = await owner.post(`/v1/orgs/${orgId}/stores`, { store: { ...branch, name: "Again" } });
    expect(dup.status).toBe(409);
    expect((await owner.post(`/v1/orgs/${orgId}/stores`, { store: { ...branch, code: "x y" } })).status).toBe(400);
    const me = await owner.get("/v1/me");
    expect(me.body.orgs[0].stores.map((s: { code: string }) => s.code)).toEqual(["CHN1", "CHN2"]);
  });

  it("adds a product with barcodes, a distributor, and receives stock", async () => {
    const product = { name: "Crocin Advance Tablet", manufacturer: "GSK", composition: "Paracetamol 500mg", dosage_form: "Tablet", category: "OTC", hsn: "30049099", schedule: "OTC",
      rx_required: false, habit_forming: false, cold_chain: false, pack_label: "Strip", base_unit_label: "Tab", units_per_pack: 15, allow_loose: true, reorder_level: 2, rack: "A1",
      gst_rate_override: null, listed_online: false, is_active: true, blocked_reason: null };
    const p = await owner.post(`/v1/orgs/${orgId}/products`, { product, barcodes: ["8901571000123"] });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    productId = p.body.id;
    const upd = await owner.patch(`/v1/products/${productId}`, { product: { ...product, rack: "B2" }, barcodes: ["8901571000123", "8901571000999"] });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    const d = await owner.post(`/v1/orgs/${orgId}/distributors`, { name: "Chennai Pharma Distributors", stateCode: "33", drugLicenceNo: "TN-01-20B-1234", drugLicenceValidTo: "2028-03-31", creditDays: 30 });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    distributorId = d.body.id;
    const g = await owner.post("/v1/purchases", { p: { idempotencyKey: crypto.randomUUID(), storeId, distributorId, supplierInvoiceNo: "CPD/101", supplierInvoiceDate: today,
      lines: [{ productId, batchNo: "CR01", expiry: "2028-09-30", packMrpPaise: 2050, packRatePaise: 1500, qtyPacks: 10 }] } });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const detail = await owner.get(`/v1/products/${productId}?storeId=${storeId}`);
    expect(detail.body.product.rack).toBe("B2");
    expect(detail.body.barcodes.map((b: { barcode: string }) => b.barcode)).toEqual(["8901571000123", "8901571000999"]);
    expect(detail.body.batches[0].qty_on_hand).toBe(150);
  });

  it("finds the item at the counter by barcode and posts a bill", async () => {
    const cat = await owner.get(`/v1/stores/${storeId}/catalogue?q=8901571000123`);
    expect(cat.status).toBe(200);
    expect(cat.body[0].name).toBe("Crocin Advance Tablet");
    const full = await owner.get(`/v1/stores/${storeId}/catalogue`);
    expect(full.body).toHaveLength(1);
    const billUuid = crypto.randomUUID();
    const sale = { billUuid, storeId, deviceCode: "POS1", billedAt: new Date().toISOString(), lines: [{ productId, qtyBase: 15 }], payments: [{ mode: "cash", amountPaise: 2100 }] };
    const r = await owner.post("/v1/sales", { p: sale });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.invoiceNo).toMatch(/^CHN1\//);
    billId = r.body.billId;
    const again = await owner.post("/v1/sales", { p: sale }); // idempotent
    expect(again.body.billId).toBe(billId);
    const list = await owner.get(`/v1/stores/${storeId}/sales?date=${today}`);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].total_paise).toBeTypeOf("number");
    const bill = await owner.get(`/v1/sales/${billId}?storeId=${storeId}`);
    expect(bill.body.bill.invoice_no).toBe(r.body.invoiceNo);
    expect(bill.body.lines).toHaveLength(1);
    expect(bill.body.payments[0].mode).toBe("cash");
    const dash = await owner.get(`/v1/stores/${storeId}/dashboard`);
    expect(dash.body.billsToday).toBe(1);
    expect(dash.body.salesTodayPaise).toBe(bill.body.bill.total_paise);
  });

  it("returns business-rule errors with the SQLSTATE (overselling stock)", async () => {
    const r = await owner.post("/v1/sales", { p: { billUuid: crypto.randomUUID(), storeId, deviceCode: "POS1", billedAt: new Date().toISOString(), lines: [{ productId, qtyBase: 100000 }], payments: [{ mode: "cash", amountPaise: 100 }] } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    expect(r.body.error.code).toMatch(/^(23514|P0001)$/);
  });

  it("validates input before it reaches the database", async () => {
    const r = await owner.post("/v1/sales", { p: { billUuid: "not-a-uuid" } });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("VALIDATION");
  });
});

describe("tenant isolation through the API", () => {
  it("another pharmacy's user sees nothing and cannot write", async () => {
    other = await signUp(ctx, "rival@madurai-meds.in");
    expect((await other.get(`/v1/orgs/${orgId}/products`)).body).toEqual([]);
    expect((await other.get(`/v1/stores/${storeId}/sales`)).body).toEqual([]);
    expect((await other.get(`/v1/sales/${billId}`)).body.bill).toBeNull();
    const w = await other.post(`/v1/orgs/${orgId}/doctors`, { name: "Dr Fake" });
    expect(w.status).toBe(403);
    const sale = await other.post("/v1/sales", { p: { billUuid: crypto.randomUUID(), storeId, deviceCode: "X", billedAt: new Date().toISOString(), lines: [{ productId, qtyBase: 1 }], payments: [] } });
    expect(sale.status).toBeGreaterThanOrEqual(400);
    expect(sale.status).toBeLessThan(500);
    expect((await other.get(`/v1/orgs/${orgId}/members`)).body).toEqual([]);
    const st = await other.post(`/v1/orgs/${orgId}/stores`, { store: { code: "HACK", name: "Not mine", stateCode: "33", address: "Somewhere 1", pincode: "600001" } });
    expect(st.status).toBe(403);
  });

  it("invites a user by email; only that verified email can accept", async () => {
    const inv = await owner.post(`/v1/orgs/${orgId}/invitations`, { email: "billing@chennai-pharma.in", role: "billing", storeIds: [storeId], maxDiscountPct: 5 });
    expect(inv.status, JSON.stringify(inv.body)).toBe(200);
    expect((await other.post(`/v1/invitations/${inv.body.token}/accept`)).status).toBe(403);
    const staff = await signUp(ctx, "billing@chennai-pharma.in");
    const ok = await staff.post(`/v1/invitations/${inv.body.token}/accept`);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await staff.get("/v1/me")).body.orgs[0].role).toBe("billing");
    const members = await owner.get(`/v1/orgs/${orgId}/members`);
    expect(members.body.map((m: { email: string }) => m.email).sort()).toEqual(["billing@chennai-pharma.in", "owner@chennai-pharma.in"]);
    // billing staff cannot read the owner's reports
    expect((await staff.get(`/v1/stores/${storeId}/reports/sales?from=${monthStart}&to=${today}`)).status).toBe(403);
  });
});

describe("Sprint 7.1 counter features", () => {
  it("lets the owner reset a forgotten pharmacist PIN", async () => {
    const ph = await owner.post(`/v1/orgs/${orgId}/pharmacists`, { name: "PIN Reset Test", council: "TNPC", regNo: "TN-RST-1", pin: "1111" });
    expect(ph.status, JSON.stringify(ph.body)).toBe(200);
    expect((await owner.post(`/v1/pharmacists/${ph.body.id}/pin`, { newPin: "12" })).status).toBe(400);
    const r = await owner.post(`/v1/pharmacists/${ph.body.id}/pin`, { newPin: "2468" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await other.post(`/v1/pharmacists/${ph.body.id}/pin`, { newPin: "1357" })).status).toBe(403);
  });

  it("saves the dose with the bill and lists the refill when it falls due (consent shown)", async () => {
    const c = await owner.post(`/v1/orgs/${orgId}/customers`, { name: "Kavitha", phone: "9840022222", refillConsent: true });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const sale = { billUuid: crypto.randomUUID(), storeId, deviceCode: "POS1", billedAt: new Date().toISOString(), customerId: c.body.id,
      lines: [{ productId, qtyBase: 10, dosage: "1-0-1 AF", days: 5 }], payments: [{ mode: "cash", amountPaise: 0 }] };
    const probe = await owner.post("/v1/sales", { p: sale });
    const total = Math.round(Number(/bill total \(₹([\d.,]+)\)/.exec(probe.body.error.message)![1]!.replace(/,/g, "")) * 100);
    const r = await owner.post("/v1/sales", { p: { ...sale, payments: [{ mode: "cash", amountPaise: total }] } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const in5 = new Date(Date.now() + 5.5 * 3600_000 + 5 * 86400_000).toISOString().slice(0, 10);
    const due = await owner.get(`/v1/stores/${storeId}/refills?from=${today}&to=${in5}`);
    expect(due.status, JSON.stringify(due.body)).toBe(200);
    const row = due.body.find((x: any) => x.billId === r.body.billId);
    expect(row).toMatchObject({ dueDate: in5, dosage: "1-0-1 AF", days: 5, phone: "9840022222", consent: true, customerName: "Kavitha" });
    expect((await owner.post(`/v1/refills/${row.lineId}`, { status: "contacted" })).status).toBe(200);
    expect((await owner.get(`/v1/stores/${storeId}/refills?from=${today}&to=${in5}`)).body.find((x: any) => x.billId === r.body.billId)).toBeUndefined();
    // consent can be withdrawn
    expect((await owner.post(`/v1/customers/${c.body.id}/consents`, { purpose: "refill_reminders", granted: false })).status).toBe(200);
    expect((await other.post(`/v1/customers/${c.body.id}/consents`, { purpose: "refill_reminders", granted: true })).status).toBe(404);
    expect((await other.get(`/v1/stores/${storeId}/refills?from=${today}&to=${in5}`)).status).toBe(403);
  });

  it("finds substitutes with the same salt and strength", async () => {
    const product = { name: "Pacimol 500 Tablet", manufacturer: "Ipca", composition: "Paracetamol IP 500 mg", dosage_form: "Tablet", category: "OTC", hsn: "30049099", schedule: "OTC",
      rx_required: false, habit_forming: false, cold_chain: false, pack_label: "Strip", base_unit_label: "Tab", units_per_pack: 10, allow_loose: true, reorder_level: 0, rack: "B3",
      gst_rate_override: null, listed_online: false, is_active: true, blocked_reason: null };
    const p = await owner.post(`/v1/orgs/${orgId}/products`, { product, barcodes: [] });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const s = await owner.get(`/v1/products/${productId}/substitutes?storeId=${storeId}`);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.compositionKey).toBe("paracetamol500mg");
    expect(s.body.product.qtyOnHand).toBeGreaterThan(0);
    expect(s.body.substitutes.map((x: any) => x.name)).toEqual(["Pacimol 500 Tablet"]);
    expect((await other.get(`/v1/products/${productId}/substitutes?storeId=${storeId}`)).status).toBe(404);
  });

  it("keeps a customer short book and flags stock that has come in", async () => {
    const bad = await owner.post(`/v1/stores/${storeId}/customer-requests`, { request: { itemText: "Knee cap" } });
    expect(bad.status).toBe(422);
    const a = await owner.post(`/v1/stores/${storeId}/customer-requests`, { request: { productId, customerName: "Ravi", phone: "9876500001", qtyPacks: 2 } });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    let list = await owner.get(`/v1/stores/${storeId}/customer-requests`);
    expect(list.body.find((x: any) => x.id === a.body.requestId)).toMatchObject({ status: "open", stockArrived: false, product: "Crocin Advance Tablet" });
    const g = await owner.post("/v1/purchases", { p: { idempotencyKey: crypto.randomUUID(), storeId, distributorId, supplierInvoiceNo: "CPD/171", supplierInvoiceDate: today,
      lines: [{ productId, batchNo: "CR02", expiry: "2028-12-31", packMrpPaise: 2050, packRatePaise: 1500, qtyPacks: 5 }] } });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    list = await owner.get(`/v1/stores/${storeId}/customer-requests`);
    expect(list.body.find((x: any) => x.id === a.body.requestId).stockArrived).toBe(true);
    expect((await owner.post(`/v1/customer-requests/${a.body.requestId}/status`, { status: "notified" })).status).toBe(200);
    expect((await owner.post(`/v1/customer-requests/${a.body.requestId}/status`, { status: "closed" })).status).toBe(200);
    expect((await owner.get(`/v1/stores/${storeId}/customer-requests`)).body.find((x: any) => x.id === a.body.requestId)).toBeUndefined();
    expect((await owner.get(`/v1/stores/${storeId}/customer-requests?all=true`)).body.find((x: any) => x.id === a.body.requestId).status).toBe("closed");
    expect((await other.get(`/v1/stores/${storeId}/customer-requests`)).status).toBe(403);
  });

  it("runs a stock-take: count, post the difference, books balance", async () => {
    const st = await owner.post(`/v1/stores/${storeId}/stock-counts`, { rack: "B2" });
    expect(st.status, JSON.stringify(st.body)).toBe(200);
    expect(st.body.countNo).toMatch(/^CHNSC\//);
    expect((await owner.post(`/v1/stores/${storeId}/stock-counts`, {})).status).toBe(409);
    const sheet = await owner.get(`/v1/stock-counts/${st.body.countId}`);
    expect(sheet.body.showSystem).toBe(true);
    const line = sheet.body.lines.find((l: any) => l.batchNo === "CR01");
    expect(line.product).toBe("Crocin Advance Tablet");
    const rec = await owner.post(`/v1/stock-counts/${st.body.countId}/lines`, { lines: [{ batchId: line.batchId, countedQty: line.systemQty - 3 }] });
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    expect((await owner.post(`/v1/stock-counts/${st.body.countId}/submit`, {})).body.status).toBe("submitted");
    const post = await owner.post(`/v1/stock-counts/${st.body.countId}/post`, { note: "3 tabs missing" });
    expect(post.status, JSON.stringify(post.body)).toBe(200);
    expect(post.body).toMatchObject({ status: "posted", diffLines: 1 });
    expect(post.body.valuePaise).toBeLessThan(0);
    const after = await owner.get(`/v1/stock-counts/${st.body.countId}`);
    expect(after.body.lines.find((l: any) => l.batchId === line.batchId).diff).toBe(-3);
    const adj = await owner.get(`/v1/stores/${storeId}/stock-adjustments`);
    expect(adj.body[0]).toMatchObject({ reason: "audit_difference", status: "approved" });
    expect((await owner.get(`/v1/stores/${storeId}/stock-counts`)).body[0].status).toBe("posted");
    expect((await other.get(`/v1/stock-counts/${st.body.countId}`)).status).toBe(404);
  });

  it("issues a stable in-store barcode", async () => {
    const a = await owner.post(`/v1/products/${productId}/internal-barcode`, {});
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.barcode).toMatch(/^29\d{11}$/);
    expect((await owner.post(`/v1/products/${productId}/internal-barcode`, {})).body.barcode).toBe(a.body.barcode);
    expect((await owner.get(`/v1/stores/${storeId}/catalogue?q=${a.body.barcode}`)).body[0]?.name).toBe("Crocin Advance Tablet");
    expect((await other.post(`/v1/products/${productId}/internal-barcode`, {})).status).toBe(403);
  });
});

describe("files", () => {
  it("uploads a prescription copy for the user's pharmacy only, and checks the file type", async () => {
    const path = `${orgId}/rx/${crypto.randomUUID()}/rx.png`;
    expect((await owner.put(`/v1/files/prescriptions/${path}`, PNG, "image/png")).status).toBe(200);
    expect((await other.put(`/v1/files/prescriptions/${path}`, PNG, "image/png")).status).toBe(403);
    expect((await owner.put(`/v1/files/prescriptions/${orgId}/rx/x/evil.png`, new TextEncoder().encode("<script>alert(1)</script>"), "image/png")).status).toBe(415);
    expect((await owner.put(`/v1/files/prescriptions/${orgId}/rx/x/a.html`, PNG, "text/html")).status).toBe(415);
    expect((await owner.put(`/v1/files/prescriptions/${orgId}/../../etc/passwd`, PNG, "image/png")).status).toBeGreaterThanOrEqual(400);
  });

  it("voucher attachments: signed link downloads, expires, and can't be forged", async () => {
    const path = `${orgId}/vouchers/test-bill.png`;
    expect((await owner.put(`/v1/files/documents/${path}`, PNG, "image/png")).status).toBe(200);
    const link = await owner.post("/v1/files/link", { bucket: "documents", path });
    expect(link.status).toBe(200);
    const dl = await ctx.app.request(link.body.url);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await dl.arrayBuffer())).toEqual(PNG);
    expect((await other.post("/v1/files/link", { bucket: "documents", path })).status).toBe(403);
    const forged = link.body.url.replace(/\.[^.]+$/, ".AAAA");
    expect((await ctx.app.request(forged)).status).toBe(403);
  });
});

describe("every GET endpoint runs against the real schema", () => {
  it("returns < 500 for each read route with realistic inputs", async () => {
    const ids: Record<string, string> = { orgId, storeId, id: productId, userId: "00000000-0000-0000-0000-000000000000", partyId: distributorId, pharmacistId: "00000000-0000-0000-0000-000000000000", distributorId };
    const byRoute: Record<string, Record<string, string>> = {
      "sales.get": { id: billId }, "recalls.impact": { id: "00000000-0000-4000-8000-000000000000" }, "ledger.report": { id: "" },
    };
    const [acc] = await ctx.sql(`select id from accounts where org_id = $1 and code = (select min(code) from accounts where org_id = $1)`, [orgId]);
    byRoute["ledger.report"] = { id: acc.id };
    const failures: string[] = [];
    for (const r of ctx.registry.routes.filter((x) => x.method === "GET" && (x.auth === "user"))) {
      const shape = (r.input as unknown as { shape?: Record<string, { def?: { type?: string } }> })?.shape ?? {};
      const vals: Record<string, string> = {};
      for (const k of Object.keys(shape)) {
        if (byRoute[r.id]?.[k]) vals[k] = byRoute[r.id]![k]!;
        else if (ids[k]) vals[k] = ids[k]!;
        else if (["from", "since", "fyStart", "monthStart"].includes(k)) vals[k] = k === "since" && r.id === "orders.latest" ? new Date(Date.now() - 86400_000).toISOString() : monthStart;
        else if (["to", "today", "asOf", "date"].includes(k)) vals[k] = today;
        else if (k === "schedule") vals[k] = "H1";
      }
      let path = r.path;
      for (const [k, v] of Object.entries(vals)) if (path.includes(`:${k}`)) { path = path.replace(`:${k}`, v); delete vals[k]; }
      const qs = new URLSearchParams(vals).toString();
      const res = await owner.get(path + (qs ? `?${qs}` : ""));
      if (res.status >= 500 || res.status === 400) failures.push(`${r.id} ${path}?${qs} → ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`);
    }
    expect(failures).toEqual([]);
  });

  it("every database-function write resolves its function (bad input gives 4xx, never 'function not found')", async () => {
    const failures: string[] = [];
    for (const r of ctx.registry.routes.filter((x) => x.method !== "GET" && x.auth === "user")) {
      const path = r.path.replace(/:[A-Za-z]+(\{[^}]+\})?/g, "00000000-0000-4000-8000-000000000000");
      const body = { p: {}, reason: "test reason", approve: false, active: false, status: "sent", name: "Test", grp: "expenses", until: null, lines: [], denoms: {}, deviceCode: "T1", openingPaise: 0, kind: "cash_in", amountPaise: 100, note: "x", pharmacistId: "00000000-0000-4000-8000-000000000000", pin: "1234", email: "a@b.in", role: "billing" };
      const res = await owner.raw(r.method, path, body);
      if (res.status >= 500 || (res.status === 400 && res.body?.error?.code === "VALIDATION" && !/p\.|Invalid/.test(res.body.error.message))) failures.push(`${r.id} ${r.method} ${path} → ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`);
    }
    expect(failures).toEqual([]);
  });
});
