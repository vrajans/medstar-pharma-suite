# MedStar Pharma Suite — what it does today, where to find it, what is not there yet

For the owner, branch staff and the first customer. Version: Sprint 7.1 (Nov 2026). Share this before the parallel run so nobody is surprised.

## 1. Feature list by area
| Area | What you can do | Where |
|---|---|---|
| **Counter billing** | Keyboard billing (F2 search by brand / salt / barcode, ↑↓ Enter, F8 payment mode, F4 customer, Ctrl+R prescription, F10 save); **dose and days** per line (1-0-1 AF, SOS…; days filled from the quantity) printed on the receipt and on **dosage stickers**; **F7 substitutes** (same salt, strength and form, with stock, price per tablet and margin); **F6 customer request** for an item not in stock; strips or loose tablets; batch picked by earliest expiry (FEFO), expired / recalled batches blocked; line and bill discount within each user's limit; cash / UPI / card / credit (udhaar) / split; GST-inclusive MRP with correct CGST/SGST; 80 mm receipt with GSTIN, DL number, batch, expiry; **A4 tax invoice** for clinics; **WhatsApp bill** to the customer; works **offline** and syncs with proper numbers | POS |
| **Prescription drugs** | Schedule H / H1 / X / NDPS need a registered pharmacist on duty and their PIN; H1/X capture patient, doctor and registration number; prescription photo; 5 wrong PINs lock for 15 minutes | POS |
| **Cash shifts** | Open with float, cash in/out with reason, X report any time, close with note-by-note count; shortage over ₹100 needs a note | POS → shift panel |
| **Bills after the sale** | Search bills, **duplicate bill**, A4 invoice, WhatsApp, return items (credit note, refund mode), same-day cancel by the biller within 30 min or by the owner | Sales |
| **Customers & doctors** | Customer master with mobile, GSTIN, credit limit; udhaar receipts; doctor master; **refill reminders** — medicines running out, by due date, WhatsApp / call / done (only customers who agreed to reminders get the WhatsApp button); **customer requests (short book)** — what customers asked for, green when stock arrives, WhatsApp "it's here" | Customers, Customers → Refill reminders, Customers → Requests |
| **Products** | Product master with salt, schedule, HSN, pack/loose units, barcodes, rack, reorder level, GST override (Nil-rated drugs); CSV import with row-level errors | Products |
| **Purchases** | GRN from the supplier invoice with free quantity (scheme), discount, batch, expiry, MRP; supplier dues and payments; returns / expiry returns with debit note; **short list** of what to reorder, with open customer requests, and **purchase orders** (print / WhatsApp to the supplier) | Purchase, Purchase → Short list & orders |
| **Inventory** | Batch-wise stock with expiry colours, near-expiry and blocked views, stock adjustments with approval, recalls with the list of customers who bought the batch, opening stock import; **branch transfers** with delivery challan, in-transit, short receipt, cancel; **stock-take** — whole store or one rack, blind count, packs + loose, billing carries on, owner posts the differences in one go; **barcode & shelf labels** (50×25 / 38×25 mm) with an in-store barcode for items that have none | Inventory, Inventory → Branch transfers / Stock-take / Labels |
| **Reports** | Sales summary by day / payment mode / staff / hour; item-wise sales with margin; doctor-wise; purchase register; customer udhaar with **WhatsApp reminder**; supplier dues with overdue; stock valuation at cost and MRP; non-moving stock — all export to CSV / print | Reports |
| **Accounts** | Books kept automatically; payment / receipt / contra / journal / expense vouchers with bill photo; day book, cash and bank book, party ledgers, trial balance, P&L with margin, balance sheet; opening balances import; period lock; Tally export | Accounts |
| **GST** | GSTR-1 (portal JSON), GSTR-3B with set-off and books check, CMP-08 / GSTR-4 for composition; one combined return for branches under one GSTIN; rate table with GST 2.0 dates | GST |
| **Compliance** | H1 / X / NDPS registers (print / CSV), controlled-drug stock reconciliation, prescription archive (every view logged), audit log, licence expiry alerts on the dashboard | Compliance, Dashboard |
| **Users & branches** | Roles: owner, admin, pharmacist, billing, purchase, accountant, auditor; staff limited to their branches; invites; multiple branches with their own bill series | Settings |
| **Sign-in & your account** | Sign in with password or a 6-digit code sent to your email (mobile OTP once SMS is set up); forgot password by code; 10 wrong passwords lock the account for 15 minutes; change password, see signed-in devices and sign out lost ones | Sign-in page; your email at the top right → My account |

## 2. Not available yet — say this up front
| Not yet | Planned | What to do meanwhile |
|---|---|---|
| Online orders, customer app/website, home delivery | Sprint 8 | Phone/WhatsApp orders billed at the counter |
| Payment links / UPI QR auto-confirmation, automatic WhatsApp/SMS sending | Sprint 9 | WhatsApp buttons open the message; staff press send. UPI paid at counter, enter reference |
| Transfers between branches with **different GSTINs** (needs a tax invoice) | Later | Bill it as a B2B sale from one branch to the other |
| Import of the distributor's invoice file (CSV/Excel) into GRN; import from Wondersoft | Sprint 7.2 (needs your export files) | Type the GRN (scheme and discount fields are on the screen) |
| Year-end closing (carry forward to FY 2027-28) | Before 1 Apr 2027 | Nothing needed until March |
| Bank reconciliation, e-invoice (IRN), e-way bill | R2 | Done by the CA if needed (e-invoice only above ₹5 crore B2B turnover) |
| Loyalty points, schemes for customers | R2 | Use bill discount within limits |
| Tamil on screens and receipts | After pilot feedback | — |

## 3. One-page guides by role
**Billing staff** — Sign in → POS → if no shift is open, open it with the float. Bill with F2 → Enter → quantity → dose (e.g. 1-0-1 AF) → F10; "Dosage labels" under the bill prints stickers. Out of stock: F7 for a substitute, or F6 to note the customer's request. Prescription item: ask the pharmacist for PIN. Udhaar: F4 customer, payment mode credit. End of day: Close shift, count notes, print Z report. Lost bill: Sales → bill → Duplicate.

**Pharmacist** — Start duty in POS with your PIN at the start of your shift and end it when you leave. Approve H/H1/X/NDPS lines with your PIN only after seeing the prescription. Receive branch transfers (Inventory → Branch transfers) and check controlled-drug quantities against the challan. Daily: Customers → Refill reminders (WhatsApp or call, then Done). Weekly: Compliance → Controlled reconciliation; Reports → Non-moving stock. Monthly: Inventory → Stock-take, one rack at a time.

**Purchase** — Purchase → Short list & orders → create orders per supplier (include the customer requests listed below it, then mark them Ordered) → WhatsApp. When goods arrive: New GRN from the invoice. Expiry returns: Purchase → Returns. Keep supplier drug licences current (purchases are blocked after expiry).

**Accountant** — Daily: Reports → Sales summary vs cash in hand. Expenses as vouchers with the bill photo. Monthly: GST → GSTR-1 JSON, GSTR-3B (match with GSTR-2B), then Accounts → Period lock. Tally export for the CA.

**Owner** — Dashboard every morning (expiry, licences, today's sales). Review and post stock-takes (Inventory → Stock-take). Reports → Sales summary by staff and hour. Settings: users, roles, discount limits, branches. Only the owner can unlock a locked month.
