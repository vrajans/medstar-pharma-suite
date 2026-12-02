# MedStar Pharma Suite

Pharmacy POS, inventory, accounting, GST & drug-law compliance with an online order portal — built for Indian retail chemists.

```
apps/api          MedStar API — the only door to the database (Node 22 + Hono, 118 endpoints, OpenAPI)   :8080
apps/web          Back-office + POS (Next.js 16, offline-first outbox) — talks only to the API         :3000
apps/storefront   Customer ordering portal + Rx upload (Next.js 16, PWA)                              :3001
packages/core     Domain logic: GST, FEFO, schedules, invoice nos, order state machine, Zod contracts
supabase/         Migrations (schema, posting functions, RLS, sign-in tables), seed, DB test pack — plain SQL, any Postgres
db/bootstrap/     Roles + auth.uid() for non-Supabase Postgres (the migrator applies it automatically)
docs/             PRD & use cases, SME validation, architecture (ADR-009), UX, plan, QA, security, hosting
.claude/agents/   The product team as Claude Code agents
```

Architecture (ADR-009): **browser → web (`/api/v1/*`) → API → Postgres.** The API runs every request inside the database as the
signed-in user (`set local role authenticated` + the user's id), so all row-level security and posting rules apply unchanged.
Supabase is used only as a Postgres host; any Postgres 15+ works.

## Quick start (demo data, no database)
```bash
corepack enable && pnpm install
pnpm --filter @medstar/core test          # domain tests
pnpm --filter @medstar/web dev            # http://localhost:3000/pos  — demo mode when API_URL is not set
```

## Run locally (live mode)
Everything in Docker:
```bash
cp .env.example .env                      # change the CHANGE values (or keep defaults for a laptop trial)
docker compose up --build                 # Postgres + migrations + API + web → http://localhost:3000
```
Or for development with hot reload (Postgres from Docker, API and web from source):
```bash
docker compose up -d db
cp apps/api/.env.example apps/api/.env    # AUTH_AUTO_VERIFY_EMAIL=true and console mail: codes appear in the API log
MIGRATION_DATABASE_URL=postgres://postgres:medstar-local-only@localhost:55432/medstar \
  API_DB_USER=medstar_app API_DB_PASSWORD=medstar-app-local-only pnpm db:migrate -- --seed
pnpm dev:api                              # http://localhost:8080/health · /v1/openapi.json
echo "API_URL=http://localhost:8080" > apps/web/.env.local && pnpm dev:web
```
1. Open http://localhost:3000 → **Create account** (the 6-digit code is in the API log unless SMTP is set) → **Set up your pharmacy**.
2. **Settings** → add drug licences, register a pharmacist with a 4–6 digit PIN, invite staff (copy the invite link).
3. **Products → Import CSV**, add distributors under **Purchase**, then load stock with **Inventory → Load opening stock** or **Purchase → New GRN**.
4. **POS** → *Start duty* (pharmacist PIN) → bill. Online bills post immediately; offline bills print a provisional number and sync automatically.

Tests:
```bash
PGHOST=localhost PGPORT=55432 PGUSER=postgres PGPASSWORD=medstar-local-only scripts/test-db.sh   # database
PGHOST=localhost PGPORT=55432 PGUSER=postgres PGPASSWORD=medstar-local-only pnpm test:api         # API (makes its own throwaway database)
```

Deploying: **docs/13-hosting-runbook.md** — Azure Central India in one script (`pwsh scripts/azure/deploy.ps1`), plus one-machine Docker or any other Postgres + container host.

## What works today
- **packages/core** — MRP-inclusive GST back-calculation (Nil/5/18 %, CGST/SGST/IGST, composition Bill of Supply), bill round-off, HSN summary, effective-dated rate resolution, GSTIN checksum, FEFO batch allocation with expiry/recall blocking, loose-unit conversion, Schedule H/H1/X/NDPS rules for counter & online, order lifecycle guards, GST-compliant invoice numbering, Zod contracts.
- **Database** — multi-tenant schema with RLS; `post_sale` (idempotent, FEFO with row locks, compliance checks, H1/X/NDPS register, payments, balanced journal incl. COGS, gap-free invoice no.), `post_purchase` (GRN with free qty, landed cost, distributor licence check, ITC journal), `place_online_order`, `verify_online_rx`, `apply_recall`; triggers that block Rx orders skipping verification and Schedule X/NDPS/habit-forming items on delivery; append-only ledgers; trial balance & GSTR-1 HSN views. All covered by supabase/tests.
- **Sprint 1** — sign-in (moved to the MedStar API in Sprint 7), pharmacy onboarding, store switcher, role-based navigation, invitations with store scope & discount limits, pharmacist registry with hashed PINs, duty shifts, one-time PIN approvals for Rx bills (5-try lockout), licence/registration expiry alerts, private prescription storage bucket.
- **Sprint 2** — product master (add/edit, barcodes, Nil-rate GST override, block reason, reorder levels) with CSV import (dry run, all-or-nothing, rename warnings); distributors with GSTIN/licence checks and payables; GRN entry with PTR/free/discount, margin, MRP-change and short-expiry warnings and paper-total cross-check; batch-wise inventory with expiry views; opening-stock CSV import (Dr Inventory / Cr Opening balances); customers with DPDP consent, credit limits (owner/admin only), outstanding and receipts; doctor master; POS customer picker (F4), credit (udhaar) sales with limit checks, doctor lookup in the Rx dialog.
- **Sprint 3** — Sales list & bill view; returns with credit notes (partial/final, restock or damaged, cold-chain never restocked, refund by cash/UPI/card or to the customer's account, H1/X/NDPS register return rows); same-day bill cancellation (owner/admin, or own bill within 30 min); returns to distributors with debit notes at landed cost and input-GST reversal; stock adjustments with owner/admin approval (X/NDPS need a note); recalls that quarantine matching batches and list the customers who bought them.
- **Sprint 4** — cashier shifts on the POS (open with float, cash in/out, blind close by denomination, X/Z reports, shortage/excess posted to the books); offline app shell (service worker + installable app: the billing screen opens with no internet, even after a restart); silent-printing desktop shortcut (`scripts/windows/create-pos-shortcut.ps1`, see docs/10-counter-setup.md); H1/X/NDPS registers with CSV & print export; controlled-drug stock reconciliation; prescription archive with logged 5-minute image links; audit-log viewer (owner/admin/auditor only).
- **Sprint 5** — accounting & GST: chart of accounts with groups and your own ledgers; payment / receipt / contra / journal / expense vouchers (expense bills with input GST and a photo/PDF attachment, reversal instead of edits); period lock enforced on every posting path; day book, cash/bank book, party ledgers, trial balance, P&L with gross margin by product/category/manufacturer, balance sheet; GSTR-1 (B2B, B2CS, CDNR, Nil, HSN B2B/B2C, documents) with portal JSON, GSTR-3B with books check and ITC set-off, CMP-08 / GSTR-4 summary for composition stores; Tally XML export (masters + vouchers).
- **Sprint 6** — two-branch pilot: branch stock transfers (delivery challan, in transit, short receipt, cancel), short list → purchase orders (print / WhatsApp), Reports (sales by day / mode / staff / hour, item-wise, doctor-wise, purchase register, udhaar with WhatsApp reminder, supplier dues, stock valuation, non-moving), WhatsApp bill and A4 tax invoice; see docs/14-product-guide.md, docs/15-go-live-parallel-run.md.
- **POS screen** — live catalogue (server search + IndexedDB cache for offline), keyboard-first billing with FEFO batches, near-expiry warnings, loose sale, discounts, schedule badges, Rx capture & pharmacist PIN, payment modes, offline outbox with provisional numbers and idempotent sync.
- **Back-office** — dashboard, online order board (state machine), pharmacist Rx verification queue, compliance hub with H1 register.
- **Storefront** — catalogue with Rx / store-only flags, cart compliance checks, pincode serviceability, DPDP consent, prescription upload.

- **Sprint 7** — API-first architecture (ADR-009): `apps/api` with 118 endpoints and OpenAPI; own sign-in (email + password, 6-digit email/SMS codes, password reset, lockout, device list, Bearer tokens for apps); files through the API on any S3-compatible store; web app on the API with a same-origin pass-through; Docker images, `docker compose`, a migrator for any Postgres, Cloud Run deploy script — see docs/13-hosting-runbook.md.
- **Sprint 7.1** — counter parity with Wondersoft: dose and days on bill lines (receipt + 50×25 mm dosage stickers), refill reminders with DPDP consent and WhatsApp, generic substitutes by salt/strength/form with stock and margin (F7), customer short book with "stock arrived" flag (F6, also on the purchase short list), stock-take with blind count while billing continues, in-store EAN-13 barcodes and shelf labels.
- **Sprint 7.3** — Azure production hosting: Bicep infrastructure (private PostgreSQL 16, Container Apps, Blob with managed identity, Key Vault, 180-day logs, geo-backups to Chennai), Azure Blob storage driver, deploy / release / custom-domain / GitHub-OIDC scripts, and a verified move to another subscription — see docs/13-hosting-runbook.md.

## Next (see docs/05-engineering-plan.md)
Sprint 7.2 — Wondersoft import and distributor invoice file → GRN (needs the pilot's export files). Sprint 8 — online orders on live data through the API (storefront, customer OTP login, Rx upload, verification queue, delivery). Then payment gateway + WhatsApp/SMS from the API, rider PWA, year-end close.
