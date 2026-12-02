# CTO — Architecture & Technology Decisions

Owner: `cto` · Reviewed by: `engineering-manager`, `security-privacy`

## 1. Stack (Nov 2026)
| Layer | Choice | Why |
|---|---|---|
| Monorepo | Turborepo + pnpm workspaces | Shared domain logic between POS, back-office, storefront |
| Web apps | **Next.js 16** (App Router, Turbopack, React 19, Server Actions) | One framework for back-office, POS PWA and SEO storefront |
| UI | Tailwind CSS v4 + shadcn/ui (Radix) + lucide icons | Accessible primitives, fast to build, themeable |
| Client state/data | TanStack Query, Zustand (POS cart) | Cache + optimistic UI |
| Offline POS | Service worker + **Dexie (IndexedDB)** outbox | Bill without internet; idempotent sync |
| Domain logic | `packages/core` pure TypeScript (GST, FEFO, units, schedule rules, numbering) | Same code in browser, server, tests |
| Validation | Zod (shared contracts) | One schema for UI, API (request validation + OpenAPI) and DB function input |
| Database | **PostgreSQL 16** — Azure Database for PostgreSQL Flexible Server, Central India, private endpoint, geo-backups to South India (ADR-010); any Postgres works (ADR-009) | RLS for multi-tenancy, SQL for accounting |
| API | **MedStar API** — `apps/api`: Node 22 + Hono, `pg`; 118 endpoints under `/v1`, OpenAPI at `/v1/openapi.json` | The only door to the data, for every client and any host (ADR-009) |
| Server logic | Postgres functions (atomic posting), called by the API | Transactions where data lives |
| Auth | MedStar API: email + password (scrypt), 6-digit email / SMS codes, opaque sessions (httpOnly cookie for browsers, Bearer for apps), lockout + rate limits | No vendor lock-in; users live in `app_auth`, readable only by the API role |
| Files | API file endpoints over Azure Blob Storage (managed identity, no keys) — or any S3-compatible store / local disk; short-lived signed links | |
| SQL in the API | Hand-written parameterised SQL returning `json_agg` (same JSON shape PostgREST gave) | Predictable, reviewable queries |
| Payments | Razorpay / Cashfree (UPI intent, cards), static & dynamic UPI QR at counter | |
| Messaging | WhatsApp Business Cloud API, SMS (DLT-registered templates) | |
| Hosting | Two containers (api, web) on **Azure Container Apps, Central India** (web public, API internal-only), infrastructure as code in `infra/azure` (ADR-010); still portable to any container host, a VM with `docker compose`, or a shop PC; data in an India region | One build, configured at runtime (docs/13) |
| Observability | JSON request logs with request ids, `/health` on api and web, uptime checks; Sentry later (no PHI) | |
| Testing | Vitest, Playwright, pgTAP for RLS | |
| Desktop add-on (R2) | Tauri shell for ESC/POS printing, cash drawer, weighing/scanner without browser limits | |

## 2. High-level architecture
```mermaid
flowchart LR
  subgraph Store
    POS[POS PWA\nNext.js + Dexie outbox] -->|/api/v1 same origin| WEB
    PRN[Thermal printer / scanner]
    POS --- PRN
  end
  subgraph Host["Azure Container Apps · Central India (or any container host)"]
    WEB[web — Next.js\nscreens + /api/v1 pass-through]
    API[api — MedStar API\nauth · validation · files · OpenAPI]
    WEB -->|server-to-server| API
  end
  DB[(PostgreSQL\nRLS + posting functions\napp_auth schema)]
  OBJ[(S3-compatible storage\nRx images, voucher bills)]
  API -->|set role authenticated\n+ user claims per request| DB
  API --> OBJ
  SF[Storefront] --> API
  APPS[Mobile app · rider app · Tally / partner integrations] -->|Bearer token| API
  API <--> PG[Payment gateway]
  API <--> WA[WhatsApp / SMS / email]
```


## 3. Key ADRs
- **ADR-001 Multi-tenancy**: shared schema, `org_id` on every row, RLS via `is_member(org_id)`; store-level via `has_store_access(store_id)`. Reason: cheapest to operate; Supabase-native.
- **ADR-002 Posting in Postgres**: `post_sale`, `post_purchase`, `post_return`, `post_online_order_invoice` are SQL functions that, in one transaction, allocate batches, write stock ledger, write compliance register rows, write journal lines and assign invoice number. Clients cannot insert into these tables directly.
- **ADR-003 Offline-first POS**: client generates `bill_uuid`; bill saved to Dexie outbox with provisional number `OFF-<device>-<seq>`; sync calls `post_sale(payload)` which is idempotent on `bill_uuid`. Server assigns final gap-free number; reprint shows both. Conflicts (batch sold out meanwhile) → server allocates next FEFO batch and flags the bill for review; never rejects a completed sale.
- **ADR-004 Money**: integer paise everywhere — `bigint` in DB, `number` (safe integer) in `packages/core`; no floats, no rupee decimals in storage.
- **ADR-005 Tax as data**: `tax_rates(hsn_prefix, rate, effective_from, effective_to)`; product stores HSN; rate resolved at bill date.
- **ADR-006 Append-only ledgers**: `stock_ledger`, `journal_lines`, `schedule_register`, `audit_log` have no UPDATE/DELETE grants; corrections are reversals.
- **ADR-007 Sensitive data**: Rx images stored privately under `prescriptions/{org_id}/…`; opened only through `POST /v1/prescriptions/{id}/view`, which writes `audit_log` and returns a 5-minute signed link.
- **ADR-008 No microservices** until > 5k active stores or a team > 25 engineers. (The API is one modular service; the web app is its client.)
- **ADR-009 API-first; Postgres is the only Supabase service we use** (Sprint 7, 23-Nov-2026). Every read and write goes through `apps/api`; no client talks to the database. Reasons: deploy on any cloud or on-prem, one contract for web, storefront, mobile and partner integrations, and validation/rate-limits/audit in one place.
  - *How security is kept*: for each request the API opens a transaction, runs `set local role authenticated` and sets `request.jwt.claim.sub` / `request.jwt.claims` to the signed-in user, so `auth.uid()`, every RLS policy and every security-definer check work exactly as before — a bug in the API still cannot read another pharmacy's data. The API's own login (`medstar_api`, NOINHERIT) can read only `app_auth` and has no direct rights on business tables.
  - *Sign-in* moved from Supabase Auth to the API (`app_auth.users/sessions/otp_codes/events`); Supabase users and bcrypt hashes are carried over by migration 0011 and re-hashed with scrypt at first sign-in.
  - *Files* moved from Supabase Storage to API endpoints over any S3-compatible store; *Realtime* (new-order bell) became 20-second polling.
  - *Portability*: `db/bootstrap/plain-postgres.sql` provides the roles and `auth.uid()` on non-Supabase Postgres; the migrator (`pnpm db:migrate`) runs everywhere and adopts versions applied earlier by the Supabase CLI.
- **ADR-010 Production on Azure India** (2-Dec-2026). Azure Container Apps + PostgreSQL Flexible Server + Blob + Key Vault in Central India (Pune), geo-backups in South India (Chennai), all in `infra/azure/main.bicep`. Chosen over AWS and Google Cloud on cost at pilot size (≈ ₹5.5–8.5k/month vs ₹7–12k), a 12-month free database, the only Chennai region, and no load balancer to pay for; AWS App Runner closed to new customers (Apr 2026). Start on a personal free account; one scripted, fingerprint-verified move (`scripts/azure/move-environment.ps1`) to the company's Microsoft for Startups subscription after incorporation. Supersedes the Sprint 7 Supabase + Cloud Run plan.

## 4. Scale assumptions
10k stores × 300 bills/day = 3M bills/day peak future. Partition `sales_bill_lines`, `stock_ledger`, `journal_lines` by month when > 100M rows; read replicas for reports.

## 5. Top technical risks
| Risk | Mitigation |
|---|---|
| Offline duplicate/oversell | Idempotent RPC, server re-allocation, review flag |
| Printer/scanner compatibility | Browser print first; Tauri bridge R2; certified hardware list |
| GST/regulatory change | Rates and register templates as data; SME quarterly review |
| Data migration quality | Import validators, dry-run reports |
| RLS mistakes → data leak | DB isolation tests for every table, API isolation tests, security review gate |
| API bug bypasses rules | API runs every request as `authenticated` with the user's claims, never as owner; API role has no table rights; per-route tests run every endpoint against the real schema |
