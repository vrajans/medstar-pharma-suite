# UAT readiness — end-to-end QA & team sign-off (19-Nov-2026)

Full report with the click-through script: Claude Doc "MedStar UAT readiness — end-to-end QA & team sign-off".

**Verdict:** ready for UAT at one Chennai branch (parallel run with the current software) once migration 0009 is applied and the
click-through script has been run once. The second branch joins after inter-branch stock transfer is built (Sprint 6). Real patient
data waits for the hosted Mumbai environment (Sprint 6); use test data on the laptop setup.

## Evidence
- DB test packs 10–70 pass on Postgres 16 (70 = UAT hardening); 66 core unit tests; typecheck + production build.
- Security audit: RLS on all 47 tables; no function executable by `anon`; role write-rights reviewed table by table.
- Real DB output → GSTR-1 JSON and Tally XML builders: well-formed (not yet loaded in GST Offline Tool / Tally).
- Live click-through: **not done** — the desktop browser pane blocks the app's calls to the local Supabase API (127.0.0.1:54321).

## Defects fixed in this round (migration 20261123000009 + web)
| ID | Sev | Problem → fix |
|---|---|---|
| SEC-03 | High | PIN hashes readable by all staff (offline brute force) → column hidden |
| SEC-02/04 | High | Billing/purchase could add a pharmacist or put one on duty → RPC + PIN only |
| SEC-01 | High | Non-owners could change store rules (presence, GST scheme, GSTIN) → owner/admin |
| ACC-01 | High | GST returns per store; branches under one GSTIN need one return → returns combine all stores sharing the GSTIN |
| PH-01 | High | Drug licence no. missing on bill (D&C r.65) → Form 20/21 numbers + phone printed |
| PM-01 | High | Online orders / Rx verification showed sample data in live mode → hidden until Sprint 7 |
| PM-02 | High | No go-live import of udhaar / supplier dues → Accounts → Opening balances (CSV, dry run, once per party) |
| SEC-05 | Med | Licences editable by billing/purchase → owner/admin |
| SEC-06 | Med | Purchase staff could edit prescription verification → pharmacist/owner/admin |
| SEC-07 | Med | No audit of schedule/HSN/GST-override changes → `product_regulated_change` audit rows |
| SEC-08 | Med | Functions callable by anon; `seed_chart_of_accounts` callable cross-tenant → revoked |
| PM-03 | Med | No duplicate bill reprint → Sales → bill → Print duplicate bill |
| UX-03 | Med | Errors showed paise → rupees via `inr()` |
| UX-04 | Low | Top menu overflow at 1366 px → scrollable |
| UX-05 | Low | Stale "Sprint 1" help text → reworded |

## Open items
1. Inter-branch stock transfer (delivery challan, batch/expiry carried, no GST under one GSTIN, controlled-drug trail) — before branch 2.
2. Live click-through (script in the report) — before UAT day 1.
3. Product master review by the pharmacist: schedules, HSN, 36 Nil-rated drugs at 0%.
4. Confirm one GSTIN for both branches vs separate registrations.
5. CA review of doc 11 assumptions, e-invoice (> ₹5 cr), TDS u/s 194Q (> ₹10 cr) — before the November GSTR-1 (11 Dec).
6. Hosting (Sprint 7.3: Azure Central India — private PostgreSQL with 14-day geo-redundant backups, Container Apps, 180-day logs; docs/13) — before real data.
7. Financial-year close — before 1 Apr 2027.
8. Counter hardware per branch (80 mm printer, scanner, silent-print shortcut).
9. Tamil on receipts — after UAT feedback.

## Sprint 7 re-test (API-first architecture, 23-Nov-2026)
Every screen now reads and writes through the MedStar API, so the whole click-through above must be repeated once on the new build.
Automated evidence:
- Database pack: 9 files incl. `90_sprint7_api_auth.sql` (sign-in tables invisible to users; API role can't read business tables) — pass.
- API pack (`apps/api/test`, 22 tests): sign-up with email code, wrong password / lockout / reset, email OTP, Bearer tokens, CSRF, bcrypt carry-over,
  device list; onboarding → product → GRN → POS sale (idempotent) → bill view → dashboard; SQLSTATE business errors; tenant isolation; invitation
  bound to the invited email; billing staff denied owner reports; uploads (type sniffing, path checks, other pharmacy denied); signed links
  (download, forgery); **every one of the 60 read endpoints and every write endpoint run against the real schema** — pass.
- Live run (API + built web app): sign-up → onboarding → data entry through `/api/v1`, then all 60 screens/tabs crawled as the owner: all 200,
  no server errors; stale cookie → sign-in page; write without header or from another origin → 403; sign-out → sign-in page.
New things to click through by hand: **Sign in** tabs (Password, Email code, Create account, Forgot password), **My account** (change
password, signed-in devices, sign out other devices), voucher bill attachment open, prescription image open, POS offline → online sync.

## Sprint 7.1 test (counter parity with Wondersoft, 23-Nov-2026)
Automated evidence:
- Database pack: 10 files incl. `95_sprint7_1_counter_parity.sql` — dose saved beside the (append-only) bill lines; refill due date = bill date + days,
  gone once contacted or re-bought, accountant denied, other pharmacy can't touch a bill's dose; substitutes match "Paracetamol IP 650 mg" to
  "Paracetamol 650mg" but not a syrup or 500 mg; short book: phone checks, phone taken from the customer, "stock arrived" after a GRN, closed is final,
  other pharmacy sees nothing; stock-take: billing staff can't start, one open count per store, blind count hides system stock from the counter
  (lines can't be read directly), **a sale during the count is not counted as a loss**, pharmacist can't post, owner posts one audit-difference
  adjustment with its journal, uncounted lines untouched, trial balance still zero; in-store barcode valid EAN-13, same code on repeat, next number
  for the next product — pass.
- Core (`packages/core`, 75 tests): dose shorthand to words, days of supply, composition key identical to the SQL one, EAN-13 check digit,
  encoder round-trip for every leading digit, SVG — pass.
- API pack (28 tests): sale with dose → refill listed with consent → contacted; consent withdrawn; substitutes; short book through to closed;
  stock-take start → count → submit → post → adjustment listed; in-store barcode found by the counter search; other pharmacy refused on each — pass.
- Live run (API + built web app): POS dose → days filled (15 tabs at 1-0-1 = 7 days) → F7 substitutes → F6 request → F10 → receipt shows the dose;
  "Dosage labels" button; refill, requests, short list, stock-take list and sheet, labels pages; all 49 screens 200, no API errors.
To click through by hand: print a dosage sticker and a shelf label on the shop's label printer (50×25 mm), scan the printed in-store barcode at the
counter, count one rack with two people while billing continues, post it as the owner and check Inventory → Adjustments.

## Sprint 7.3 test (Azure hosting, 2-Dec-2026)
Automated evidence (no Azure account was used; the first real deployment is yours):
- **Azure Blob driver:** stores, reads back with content type, returns nothing for a missing file — against Azurite (Microsoft's Blob
  emulator). The whole API pack (30 tests incl. prescription uploads and signed downloads) passes with `STORAGE_DRIVER=azure` and with `fs`.
- **Managed-Postgres permissions:** a fresh PostgreSQL 16 cluster where the administrator is *not* a superuser (as on Azure): all 12
  migrations apply, the API user is created, the API starts and signs up a user. Fix made: the bootstrap no longer needs superuser for
  the unused `service_role`.
- **Move procedure:** dump of the e2e database restored into a non-superuser target, default privileges re-created by the bootstrap; the
  fingerprint (row count of all 61 tables, stock 240 units, journal Dr = Cr 67,800 paise, last bill time) is identical; the API on the
  restored database accepts a session created before the move and serves stock-counts through RLS.
- **Scripts:** all six PowerShell scripts parse; deploy (first run and update), release, sign-up switch-off and the move script (rehearsal
  and real, including the scale-to-zero fallback) were run end-to-end against a simulated Azure CLI with real `pg_dump`/`pg_restore`:
  passwords generated once and reused from Key Vault, migrations before the switch, databases closed again in every path.
- **Bicep:** `main.bicep` compiles with no errors or linter warnings.
To check on the first real deployment: deploy completes; `/api/health` OK; API not reachable from the internet (only via web);
PostgreSQL shows "Public access: Disabled"; storage "Allow storage account key access: Disabled"; Log Analytics retention 180 days;
backup redundancy "Geo-redundant"; a prescription upload appears in the `medstar-files` container; own domain with certificate.
