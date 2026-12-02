# Hosting runbook — Azure India (Sprint 7.3, ADR-009 / ADR-010)

Owner: `devops-engineer` · Reviewed by: `security-privacy`, `cto` · For the Chennai pilot (2 branches), the 5-branch partner and every customer after.

**Decision (ADR-010, 2 Dec 2026):** production runs on **Microsoft Azure, Central India (Pune)**, with database geo-backups in
**South India (Chennai)**. Reasons: lowest cost of the three hyperscalers for this size (≈ ₹5,500–8,500/month + GST), the free account
covers the database for 12 months, and Azure is the only one with a Chennai region. Everything is described as code
(`infra/azure/main.bicep`), so a new environment — or the move from the personal account to the company's subscription — is one script.
Supabase / Cloud Run (the Sprint 7 plan) is retired; the app itself is unchanged and still runs on any Postgres (section E).

## 1. What gets created

```
Internet ──HTTPS──▶ medstar-web (Container App, public, own domain + free certificate)
                         │ server-side
                         ▼
                    medstar-api (Container App, internal only — not reachable from the internet)
                         │ managed identity: no passwords or keys in the app
      ┌──────────────────┼────────────────────────┬─────────────────────┐
PostgreSQL 16         Blob Storage              Key Vault            Log Analytics
Flexible Server       (prescriptions,           (DB URLs, APP_SECRET,  (180 days, CERT-In)
private endpoint only  bill photos; ZRS,         SMTP)
14-day backups,        versioning, 30-day
geo copy → Chennai     soft delete; no keys)
```
Plus: a private network (VNet) for the apps and the database endpoint, a container registry, and a **migration job** that applies
database changes before each release. One resource group per environment: `rg-medstar-prod` (later `rg-medstar-staging`).

| Item | Start (2 branches) | Grow (10+ branches, online orders) |
|---|---|---|
| Database | `Standard_B1ms` Burstable, 32 GB — **free 12 months** on a new account | `Standard_B2s` → General Purpose `GP_Standard_D2ds_v5` + `-PgHighAvailability ZoneRedundant` |
| Apps | 0.5 vCPU / 1 GB each, 1 always running, up to 5 | raise `maxReplicas`; buy a 1-year savings plan after 3 steady months |
| Monthly (est.) | ≈ $60–90 (≈ ₹5,500–8,500) + 18% GST; year 1 ≈ ₹4,000–6,500 | ≈ ₹40,000–50,000 with HA database |

Resizing is a settings change (`deploy.ps1 -PgSku … -PgTier …`), never a migration.

## 2. First deployment (personal Azure account, ~1 hour)

You need: a Windows PC with **PowerShell 7** (`winget install Microsoft.PowerShell`), **Azure CLI** (`winget install Microsoft.AzureCLI`),
**Git**, and Docker Desktop (only used if Azure can't build the images itself).

1. **Azure account** — azure.microsoft.com/free with your current email. Within 30 days: **Upgrade to pay-as-you-go** (Cost Management →
   Subscriptions), otherwise the free 12-month database stops. Then Cost Management → **Budgets → ₹3,000/month** with email alerts at
   50 / 80 / 100 %. Turn on MFA for the account.
   *Do not use this Microsoft account for the Microsoft for Startups application later — the company needs a fresh one.*
2. **Sign in:** `az login` (choose the subscription when asked), then `az extension add --name containerapp --upgrade`.
3. **Deploy** from the repo folder:
   ```powershell
   pwsh scripts/azure/deploy.ps1
   ```
   It shows the subscription and asks for `yes`, then: creates everything (10–15 min, mostly PostgreSQL), **generates** the database and app
   passwords (never displayed; kept only in Key Vault), builds the two images, creates the apps, runs the migrations, and checks
   `/api/health`. It prints the address (`https://medstar-web.<…>.centralindia.azurecontainerapps.io`).
   If building in Azure is refused (some free subscriptions can't use ACR Tasks) it builds with Docker Desktop automatically.
4. **Email for sign-in codes** — any SMTP (Zoho Mail / ZeptoMail, Brevo, a Google Workspace app password):
   ```powershell
   pwsh scripts/azure/deploy.ps1 -MailDriver smtp -MailFrom "Sakthi Pharma <no-reply@sakthipharma.in>" -NoRelease
   ```
   It asks for the SMTP URL with hidden input (`smtps://user:password@smtp.zoho.in:465`). Until this is done, codes are only in the logs:
   `az containerapp logs show -g rg-medstar-prod -n medstar-api --tail 100 | Select-String 'MedStar code'`.
5. **Owner account:** open the address, sign up with your email, enter the code, set up the pharmacy and both branches (Settings → Add
   branch). Then close public sign-up — invited staff can still join:
   `pwsh scripts/azure/deploy.ps1 -AllowSignup $false -NoRelease`
6. **Your own address** (recommended before staff start, because the counters' offline data is tied to the address):
   ```powershell
   pwsh scripts/azure/bind-domain.ps1 -Domain app.sakthipharma.in
   ```
   It prints a CNAME and a TXT record to add at your registrar, waits until they're visible, adds the address, waits for the free
   certificate (5–20 min) and switches it on. Then on every billing PC open the address and **Install** the app from the browser menu.
7. **Releases from GitHub (optional, recommended):** `pwsh scripts/azure/setup-github-oidc.ps1 -Repo vrajans/medstar-pharma-suite`
   — follow what it prints (an approval-gated `production` environment and five variables; no passwords stored in GitHub), then copy
   `scripts/deploy/github-workflows/azure-release.yml` and `ci.yml` into `.github/workflows/`.
8. **Uptime alert:** UptimeRobot / Better Stack (free) on `https://app.<your-domain>/api/health`.

Settings that aren't secret are saved in `infra/azure/env/prod.settings.json` — commit it so the next person deploys the same thing.

## 3. Every release

```powershell
pwsh scripts/azure/release.ps1            # or GitHub → Actions → "Release to Azure" → Run (waits for your approval)
```
Builds both images tagged `<commit>-<time>`, runs the **migration job with the new image first**, then switches the API and web to it and
checks health. Release outside counter rush hours. Migrations are additive, so the previous version keeps working against the new schema.
**Rollback:** `pwsh scripts/azure/release.ps1 -SkipBuild -Tag <previous tag>` (tags are in `prod.settings.json` and the registry).
Infrastructure changes (`main.bicep`): `pwsh scripts/azure/deploy.ps1 -WhatIf` to preview, then `deploy.ps1`.

## 4. Moving to the company subscription (after incorporation)

Do this **early in the parallel run and before the partner's 5 branches join** — their data then starts in the company account.

1. Company Microsoft account (company email domain) → microsoft.com/startups → *Continue without a code* → verify with LinkedIn →
   create the Azure account with the company's registered name, address and (ideally) company card. Upgrade to pay-as-you-go, budget alerts, MFA.
2. Sign in to both: `az login` (personal) and `az login --tenant <company tenant id>` — the CLI keeps both.
3. Create the empty new environment **with the same code version** as the old one:
   `az account set --subscription <company-sub>` → `pwsh scripts/azure/deploy.ps1` (don't sign up there).
4. Add the new environment's TXT record now (`asuid.app` → value from `bind-domain.ps1`; a TXT name can hold both old and new values).
5. **Rehearsal** (any day, site stays online):
   ```powershell
   pwsh scripts/azure/move-environment.ps1 -SourceSubscription <personal-sub> -TargetSubscription <company-sub> -Rehearsal
   ```
   Open the new default address, sign in with your normal account, click through bills, stock, reports.
6. **Move night**, after closing, every counter online with **no pending offline bills**:
   ```powershell
   pwsh scripts/azure/move-environment.ps1 -SourceSubscription <personal-sub> -TargetSubscription <company-sub> -AllowNonEmptyTarget
   ```
   It takes the old site offline, opens both databases to your IP only, copies the database, **compares a fingerprint of both**
   (row count of every table, stock units, journal debits/credits, sales total, last bill time — it stops if anything differs), copies
   every file and compares names and sizes, starts the new API, then makes both databases private again. About an hour for a pilot-sized
   database. Logins carry over (sessions are in the database).
7. `az account set --subscription <company-sub>` → `pwsh scripts/azure/bind-domain.ps1 -Domain app.sakthipharma.in` (change the CNAME
   to the new value it shows). Short downtime while the new certificate issues — that's why it's done at night.
8. Keep the old resource group for a week (its site stays offline), then `az group delete -n rg-medstar-prod --subscription <personal-sub>`.
   Startup credits ($1,000 for 90 days, then $4,000 for 180 days after business verification) start counting from approval — apply
   when you're ready to move, not before.

## 5. Day-2 operations

| Task | How |
|---|---|
| See API errors | `az containerapp logs show -g rg-medstar-prod -n medstar-api --tail 100` or Log Analytics → `ContainerAppConsoleLogs_CL` |
| Restore the database to a point in time (last 14 days) | Portal → PostgreSQL server → **Restore** → new server; check it; then point the `database-url` / `migration-database-url` secrets at it (or copy the rows needed). Geo-restore from Chennai if Pune is down. |
| A deleted prescription file | Storage → container → **Show deleted blobs** (30 days) / previous version |
| Bigger database | `pwsh scripts/azure/deploy.ps1 -PgSku Standard_B2s -NoRelease` (a few minutes' restart; do it at night) |
| Rotate a password | `az keyvault secret set …` then restart the revision; DB passwords: change in PostgreSQL first (`alter role medstar_app password …`) |
| New staff admin on Azure | IAM on the resource group: *Reader* for viewing, *Contributor* to release. Never share the owner login. |
| Costs | Cost Management → Cost analysis, grouped by resource. Logs are capped at 2 GB/day so a bug can't run up the bill. |

## 6. Configuration reference

**API** (`apps/api/src/config.ts` validates at start-up and refuses unsafe production settings). On Azure all of these are set by `main.bicep`.

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | Postgres for the API, as `medstar_app` (member of `medstar_api`; cannot bypass RLS). Key Vault `database-url` |
| `MIGRATION_DATABASE_URL` | Administrator connection, migration job only. Key Vault `migration-database-url` |
| `DATABASE_SSL` | `require` on Azure |
| `APP_SECRET` | 40+ random characters; signs file links and one-time codes. Key Vault `app-secret` |
| `WEB_ORIGINS` | Browser origins allowed to write: the default address and your own domain |
| `STORAGE_DRIVER=azure`, `AZURE_STORAGE_ACCOUNT_URL`, `AZURE_STORAGE_CONTAINER`, `AZURE_CLIENT_ID` | Blob storage with the apps' managed identity (no keys). Local dev: `AZURE_STORAGE_CONNECTION_STRING` (Azurite). `s3` and `fs` still work elsewhere |
| `MAIL_DRIVER`, `SMTP_URL`, `MAIL_FROM` | Email codes (`console` = write to the log) |
| `SMS_DRIVER` | `none` until DLT registration, then `msg91` |
| `AUTH_ALLOW_SIGNUP` | `false` after the owner has signed up |
| `SESSION_TTL_DAYS` / `SESSION_IDLE_DAYS` | 30 / 7 |

**Web**: `API_URL` (the API's internal address, set by Bicep). No database settings at all.

## 7. Security & compliance

- **Data residency:** database, files, logs and backups in India (Pune; geo-backups Chennai). All three hyperscalers are MeitY-empanelled.
  DPDP Rules 2025 don't require localisation for a pharmacy chain of this size, but the (still draft) e-pharmacy rules do for online
  orders — this setup already meets it.
- **No public database:** PostgreSQL has no public endpoint; only the apps reach it over a private endpoint. The move script opens it to a
  single IP for the duration of a move and closes it in a `finally` block.
- **No stored keys:** storage account keys are disabled; apps use a managed identity for the registry, Key Vault and Blob. GitHub uses
  OIDC (no secret), limited to the MedStar resource group, behind a required reviewer.
- **API is internal-only;** only the web app is on the internet, with HTTPS and a managed certificate.
- Every request runs inside the database as the signed-in user, so row-level security decides what each person sees — tested in CI per
  role and per pharmacy. Sign-in data (`app_auth`) is readable only by the API's role; scrypt password hashes; session tokens stored as hashes.
- **CERT-In:** Log Analytics retention 180 days (API, web, PostgreSQL logs including connections). `audit_log` in the database is permanent.
- **People:** owner + one backup admin on Azure and GitHub, both with MFA. Staff only use the app. Key Vault has purge protection.
- **Data processing agreement** with each partner pharmacy before their data goes in (you process their customers' health data).

## E. Other ways to run it (unchanged app, for reference)

- **One machine with Docker** (shop PC, VPS): `cp .env.example .env` → edit → `docker compose up -d --build`; HTTPS via Cloudflare
  Tunnel; nightly `pg_dump` + copy of the `files` volume off the machine.
- **Any other Postgres + container host** (AWS RDS + ECS, Cloud SQL + Cloud Run, Supabase): the migrator handles plain Postgres
  (`db/bootstrap/plain-postgres.sql`), files go to any S3-compatible bucket (`STORAGE_DRIVER=s3`). The Supabase-era scripts remain in
  `scripts/deploy/` (Cloud Run deploy, smoke test, `deploy-db.yml`, `backup.yml`) but are no longer maintained.
