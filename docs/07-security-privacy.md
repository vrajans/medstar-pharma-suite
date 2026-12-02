# Security & DPDP Privacy Design

Owner: `security-privacy`

## Threat model highlights (STRIDE)
| Threat | Control |
|---|---|
| Tenant data leak | RLS on all tables; the API runs each request as `authenticated` with the user's id (never as owner); DB + API isolation tests; no database credentials in any client |
| Staff fraud (cancel after cash, discount abuse) | Role limits, reasons, audit log, shift reconciliation, owner alerts |
| Rx image exposure | Private storage, opened only via the audited view endpoint, 5-min HMAC-signed links, `no-store`, type checked by file signature on upload |
| Fake prescriptions online | Pharmacist verification, doctor reg. no. check, Rx reuse counter, pattern alerts |
| Account takeover | scrypt password hashes; 10 wrong passwords → 15-min lock; per-IP and per-account rate limits; 6-digit codes expire in 10 min, 5 tries, single use; sessions revocable per device; password change/reset signs out other devices; MFA for Owner/Admin planned |
| CSRF / session theft | httpOnly SameSite=Lax `__Host-` cookie on the web's own origin; writes need the `x-medstar-client` header and an allowed Origin; apps use Bearer tokens |
| Password data exposure | `app_auth` schema readable only by the API role; `authenticated`/`anon` have no access; only token hashes stored |
| Webhook spoofing | HMAC signature verification, idempotency |

## DPDP Act 2023 / Rules 2025 checklist
- [x] Notice in plain English/Hindi at sign-up & counter (QR to notice), itemised purposes
- [x] Separate consent: service (required), refill reminders, marketing
- [x] Consent log (purpose, version, timestamp, channel) and one-tap withdrawal
- [x] Data-principal rights: access, correction, erasure, grievance — SLA tracked
- [x] Retention schedule: statutory registers 2–3 yrs, GST books ~8 yrs, marketing data until withdrawal; documented conflict handling
- [x] Breach response runbook (Board + affected users, 72 h)
- [x] Security safeguards: encryption at rest/in transit, access control, logging retained ≥ 1 year, backups
- [x] Processor contracts (database host e.g. Supabase, app host e.g. Google Cloud / Azure / AWS, object storage, email/SMS provider, WhatsApp BSP, payment gateway)
- [x] Data residency: India region
- Full obligations apply by 13 May 2027; target compliance at MVP launch.
