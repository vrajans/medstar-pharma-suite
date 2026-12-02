-- Sprint 7.1: counter parity with Wondersoft (see the gap analysis doc).
-- 1. Dosage per bill line (printed on the receipt and on a dosage sticker)              UC-POS-12
-- 2. Refill reminders: bills with days of therapy that come due                         UC-CRM-03
-- 3. Generic substitutes: same salt + strength + form, with stock and margin            UC-POS-13
-- 4. Customer short book (promise orders): requests for items not in stock             UC-PUR-04
-- 5. Stock-take: count sheet, blind count, post the differences as an audit adjustment  UC-INV-08
-- 6. In-store barcodes (EAN-13, restricted-circulation prefix 29) for shelf labels      UC-INV-09
-- Functions are closed by default (migration 0009): each one gets explicit grants at the end.

-- ───────────────────────── 1. dosage on bill lines ─────────────────────────
-- Bill lines are append-only (forbid_mutation), so the dose lives beside them, one row per bill line.
create table bill_line_dosage (
  bill_line_id bigint primary key references sales_bill_lines(id),
  org_id uuid not null references orgs(id),
  bill_id uuid not null references sales_bills(id),
  dosage text check (dosage is null or char_length(dosage) <= 80),
  days int check (days is null or days between 1 and 365),
  set_by uuid,
  set_at timestamptz not null default now()
);
create index bill_line_dosage_bill on bill_line_dosage (bill_id);
create index bill_line_dosage_days on bill_line_dosage (org_id) where days is not null;
comment on column bill_line_dosage.dosage is 'Dose code as typed at the counter, e.g. "1-0-1 AF". Printed on the receipt and dosage sticker.';
comment on column bill_line_dosage.days is 'Days of therapy. Drives refill reminders (due = bill date + days).';
alter table bill_line_dosage enable row level security;
create policy bill_line_dosage_read on bill_line_dosage for select to authenticated using (is_member(org_id));
revoke insert, update, delete on bill_line_dosage from authenticated, anon;

-- Called by the API in the same transaction as post_sale, so post_sale itself is unchanged.
-- Also usable afterwards to correct a dose (until the next day; the bill itself is never edited).
create or replace function set_bill_dosage(p_bill uuid, p_lines jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare b sales_bills%rowtype; l jsonb; n int := 0; c int; v_dose text; v_days int;
begin
  select * into b from sales_bills where id = p_bill;
  if not found or not is_member(b.org_id) or not has_store_access(b.store_id) then
    raise exception 'Bill not found' using errcode = 'no_data_found';
  end if;
  if b.status <> 'posted' then raise exception 'Bill is %', b.status using errcode = 'check_violation'; end if;
  -- just posted (incl. an offline bill syncing days later), or billed today/yesterday
  if b.created_at < now() - interval '10 minutes' and (b.billed_at at time zone 'Asia/Kolkata')::date < (now() at time zone 'Asia/Kolkata')::date - 1 then
    raise exception 'Dosage can only be changed on the day of the bill' using errcode = 'check_violation';
  end if;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    v_dose := nullif(left(trim(l->>'dosage'), 80), '');
    v_days := nullif(l->>'days', '')::int;
    if v_days is not null and (v_days < 1 or v_days > 365) then
      raise exception 'Days must be between 1 and 365' using errcode = 'check_violation';
    end if;
    if v_dose is null and v_days is null then
      delete from bill_line_dosage d using sales_bill_lines l2
        where d.bill_line_id = l2.id and l2.bill_id = b.id and l2.product_id = (l->>'productId')::uuid;
      get diagnostics c = row_count;
    else
      insert into bill_line_dosage (bill_line_id, org_id, bill_id, dosage, days, set_by)
      select l2.id, b.org_id, b.id, v_dose, v_days, auth.uid() from sales_bill_lines l2
        where l2.bill_id = b.id and l2.product_id = (l->>'productId')::uuid
      on conflict (bill_line_id) do update set dosage = excluded.dosage, days = excluded.days, set_by = excluded.set_by, set_at = now();
      get diagnostics c = row_count;
    end if;
    n := n + c;
  end loop;
  return n;
end $$;

-- ───────────────────────── 2. refill reminders ─────────────────────────
create table refill_followups (
  bill_line_id bigint primary key references sales_bill_lines(id),
  org_id uuid not null references orgs(id),
  status text not null check (status in ('contacted','dismissed')),
  note text check (note is null or char_length(note) <= 200),
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table refill_followups enable row level security;
create policy refill_followups_read on refill_followups for select to authenticated using (is_member(org_id));
revoke insert, update, delete on refill_followups from authenticated, anon;

-- Lines with days of therapy whose supply runs out between p_from and p_to, for customers with a phone.
-- Left out: lines already followed up, and lines the customer has already re-bought (same product, later bill, same org).
create or replace function refill_due(p_store uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s stores%rowtype; r jsonb;
begin
  select * into s from stores where id = p_store;
  if not found or not has_store_access(s.id) or not has_role(s.org_id, array['owner','admin','pharmacist','billing']::member_role[]) then
    raise exception 'Not allowed to see refill reminders' using errcode = 'insufficient_privilege';
  end if;
  if p_to < p_from or p_to - p_from > 62 then raise exception 'Pick a range of up to two months' using errcode = 'check_violation'; end if;
  with lines as (
    select distinct on (b.id, l.product_id)
      l.id as line_id, b.id as bill_id, b.invoice_no, b.billed_at, b.customer_id, l.product_id, d.dosage, d.days,
      ((b.billed_at at time zone 'Asia/Kolkata')::date + d.days) as due_date,
      (select sum(l3.qty_base) from sales_bill_lines l3 where l3.bill_id = b.id and l3.product_id = l.product_id) as qty_base
    from bill_line_dosage d join sales_bill_lines l on l.id = d.bill_line_id join sales_bills b on b.id = d.bill_id
    where b.store_id = p_store and b.status = 'posted' and b.customer_id is not null and d.days is not null
      and (b.billed_at at time zone 'Asia/Kolkata')::date + d.days between p_from and p_to
    order by b.id, l.product_id, l.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'lineId', x.line_id, 'billId', x.bill_id, 'invoiceNo', x.invoice_no, 'billedAt', x.billed_at, 'dueDate', x.due_date,
      'customerId', c.id, 'customerName', c.name, 'phone', c.phone,
      'productId', p.id, 'product', p.name, 'dosage', x.dosage, 'days', x.days, 'qtyBase', x.qty_base,
      'unitsPerPack', p.units_per_pack, 'baseUnitLabel', p.base_unit_label,
      'consent', coalesce((select k.granted from consents k where k.customer_id = c.id and k.purpose = 'refill_reminders'
                           order by k.created_at desc, k.id desc limit 1), false))
    order by x.due_date, c.name), '[]'::jsonb) into r
  from lines x
  join customers c on c.id = x.customer_id and c.phone is not null and c.is_active
  join products p on p.id = x.product_id
  where not exists (select 1 from refill_followups f where f.bill_line_id = x.line_id)
    and not exists (select 1 from sales_bills b2 join sales_bill_lines l2 on l2.bill_id = b2.id
                    where b2.org_id = s.org_id and b2.customer_id = x.customer_id and l2.product_id = x.product_id
                      and b2.status = 'posted' and b2.billed_at >= x.billed_at and b2.id <> x.bill_id);
  return r;
end $$;

create or replace function mark_refill(p_line bigint, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare b sales_bills%rowtype;
begin
  select sb.* into b from sales_bill_lines l join sales_bills sb on sb.id = l.bill_id where l.id = p_line;
  if not found or not has_store_access(b.store_id) or not has_role(b.org_id, array['owner','admin','pharmacist','billing']::member_role[]) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_status not in ('contacted','dismissed') then raise exception 'Unknown status %', p_status using errcode = 'check_violation'; end if;
  insert into refill_followups (bill_line_id, org_id, status, note, created_by)
  values (p_line, b.org_id, p_status, nullif(left(trim(p_note), 200), ''), auth.uid())
  on conflict (bill_line_id) do update set status = excluded.status, note = excluded.note, created_by = excluded.created_by, created_at = now();
end $$;

-- ───────────────────────── 3. generic substitutes ─────────────────────────
-- "Paracetamol IP 650 mg" and "paracetamol 650mg" give the same key; multi-salt products are sorted:
-- "Levocetirizine 5mg + Montelukast 10mg" = "Montelukast 10mg/Levocetirizine 5mg".
create or replace function norm_composition(p text) returns text
language sql immutable parallel safe set search_path = pg_catalog as $$
  select nullif(string_agg(x, '+' order by x), '')
  from (
    select regexp_replace(regexp_replace(lower(part), '\m(ip|bp|usp|i\.p\.|b\.p\.)(\s|$)', ' ', 'g'), '[^a-z0-9.%]', '', 'g') as x
    from regexp_split_to_table(coalesce(p, ''), '\s*[+,&/]\s*|\s+and\s+') as part
  ) s
  where x <> ''
$$;
grant execute on function norm_composition(text) to authenticated, anon;

alter table products add column composition_key text generated always as (norm_composition(composition)) stored;
create index products_composition_key on products (org_id, composition_key) where composition_key is not null;

create or replace function substitutes(p_store uuid, p_product uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s stores%rowtype; pr products%rowtype; v_today date := (now() at time zone 'Asia/Kolkata')::date; r jsonb; me jsonb;
begin
  select * into s from stores where id = p_store;
  select * into pr from products where id = p_product and org_id = s.org_id;
  if s.id is null or pr.id is null or not has_store_access(s.id) then raise exception 'Product not found' using errcode = 'no_data_found'; end if;
  with cand as (
    select p.*, product_gst_rate(p.id, v_today) as gst
    from products p
    where p.org_id = s.org_id and p.is_active and p.blocked_reason is null
      and (p.id = pr.id or (pr.composition_key is not null and p.composition_key = pr.composition_key
        and (p.dosage_form is null or pr.dosage_form is null or lower(trim(p.dosage_form)) = lower(trim(pr.dosage_form)))))
  ), stock as (
    select c.id, coalesce(sum(b.qty_on_hand), 0)::int as qty,
      (array_agg(b.pack_mrp_paise order by b.expiry, b.received_at))[1] as pack_mrp,
      (array_agg(b.cost_per_unit_paise order by b.expiry, b.received_at))[1] as unit_cost
    from cand c left join batches b on b.product_id = c.id and b.store_id = s.id and b.status = 'active' and b.qty_on_hand > 0 and b.expiry > v_today
    group by c.id
  ), rows as (
    select c.id, jsonb_build_object(
      'productId', c.id, 'name', c.name, 'manufacturer', c.manufacturer, 'composition', c.composition, 'dosageForm', c.dosage_form,
      'schedule', c.schedule, 'unitsPerPack', c.units_per_pack, 'packLabel', c.pack_label, 'baseUnitLabel', c.base_unit_label,
      'qtyOnHand', st.qty, 'packMrpPaise', st.pack_mrp,
      'unitMrpPaise', case when st.pack_mrp is not null then round(st.pack_mrp::numeric / c.units_per_pack) end,
      -- margin on the selling price net of GST, against the landed cost of the next batch to go (FEFO)
      'marginPct', case when st.pack_mrp is not null and st.pack_mrp > 0 then
        round(100 * (st.pack_mrp / (1 + c.gst / 100) / c.units_per_pack - st.unit_cost) / (st.pack_mrp / (1 + c.gst / 100) / c.units_per_pack), 1) end
    ) as j, st.qty, c.name
    from cand c join stock st on st.id = c.id
  )
  select (select j from rows where id = pr.id),
         coalesce((select jsonb_agg(j order by (qty > 0) desc, (j->>'marginPct')::numeric desc nulls last, name) from rows where id <> pr.id), '[]'::jsonb)
    into me, r;
  return jsonb_build_object('product', me, 'compositionKey', pr.composition_key, 'substitutes', r);
end $$;

-- ───────────────────────── 4. customer short book ─────────────────────────
create table customer_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id),
  store_id uuid not null references stores(id),
  customer_id uuid references customers(id),
  customer_name text check (customer_name is null or char_length(customer_name) <= 80),
  phone text check (phone is null or phone ~ '^[0-9]{10}$'),
  product_id uuid references products(id),
  item_text text check (item_text is null or char_length(item_text) <= 120),
  qty_packs int not null default 1 check (qty_packs between 1 and 999),
  note text check (note is null or char_length(note) <= 200),
  advance_paise bigint not null default 0 check (advance_paise >= 0),
  status text not null default 'open' check (status in ('open','ordered','arrived','notified','closed','cancelled')),
  po_id uuid references purchase_orders(id),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (product_id is not null or item_text is not null),
  check (phone is not null or customer_id is not null)
);
create index customer_requests_store on customer_requests (store_id, status, created_at desc);
alter table customer_requests enable row level security;
create policy customer_requests_read on customer_requests for select to authenticated using (is_member(org_id) and has_store_access(store_id));
revoke insert, update, delete on customer_requests from authenticated, anon;

create or replace function add_customer_request(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s stores%rowtype; c customers%rowtype; v_id uuid; v_product uuid := nullif(p->>'productId', '')::uuid; v_phone text := nullif(trim(p->>'phone'), '');
begin
  select * into s from stores where id = (p->>'storeId')::uuid;
  if not found or not has_store_access(s.id) or not has_role(s.org_id, array['owner','admin','pharmacist','billing','purchase']::member_role[]) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if nullif(p->>'customerId', '') is not null then
    select * into c from customers where id = (p->>'customerId')::uuid and org_id = s.org_id;
    if not found then raise exception 'Customer not found' using errcode = 'no_data_found'; end if;
  end if;
  if v_product is not null and not exists (select 1 from products where id = v_product and org_id = s.org_id) then
    raise exception 'Product not found' using errcode = 'no_data_found';
  end if;
  if v_phone is not null and v_phone !~ '^[6-9][0-9]{9}$' then
    raise exception 'Enter a 10-digit mobile number' using errcode = 'check_violation';
  end if;
  if v_product is null and nullif(trim(p->>'itemText'), '') is null then
    raise exception 'Pick a product or type the item asked for' using errcode = 'check_violation';
  end if;
  if c.id is null and v_phone is null then
    raise exception 'Add the customer''s phone so you can tell them when it arrives' using errcode = 'check_violation';
  end if;
  insert into customer_requests (org_id, store_id, customer_id, customer_name, phone, product_id, item_text, qty_packs, note, advance_paise, created_by)
  values (s.org_id, s.id, c.id, coalesce(nullif(trim(p->>'customerName'), ''), c.name), coalesce(v_phone, c.phone), v_product,
          nullif(trim(p->>'itemText'), ''), coalesce(nullif(p->>'qtyPacks', '')::int, 1), nullif(trim(p->>'note'), ''),
          coalesce(nullif(p->>'advancePaise', '')::bigint, 0), auth.uid())
  returning id into v_id;
  return jsonb_build_object('requestId', v_id);
end $$;

create or replace function set_customer_request_status(p_id uuid, p_status text, p_po uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare r customer_requests%rowtype;
begin
  select * into r from customer_requests where id = p_id for update;
  if not found or not has_store_access(r.store_id) or not has_role(r.org_id, array['owner','admin','pharmacist','billing','purchase']::member_role[]) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_status not in ('open','ordered','arrived','notified','closed','cancelled') then
    raise exception 'Unknown status %', p_status using errcode = 'check_violation';
  end if;
  if r.status in ('closed','cancelled') then raise exception 'Request is already %', r.status using errcode = 'check_violation'; end if;
  if p_po is not null and not exists (select 1 from purchase_orders where id = p_po and store_id = r.store_id) then
    raise exception 'Purchase order not found' using errcode = 'no_data_found';
  end if;
  update customer_requests set status = p_status, po_id = coalesce(p_po, po_id), updated_at = now() where id = p_id;
end $$;

-- Open requests (or all, newest first), with current stock and whether stock has come in since the request.
create or replace function customer_requests_list(p_store uuid, p_all boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s stores%rowtype; r jsonb; v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select * into s from stores where id = p_store;
  if not found or not has_store_access(s.id) then raise exception 'Not allowed' using errcode = 'insufficient_privilege'; end if;
  select coalesce(jsonb_agg(j order by (j->>'createdAt') desc), '[]'::jsonb) into r from (
    select jsonb_build_object(
      'id', q.id, 'status', q.status, 'createdAt', q.created_at, 'updatedAt', q.updated_at,
      'customerId', q.customer_id, 'customerName', q.customer_name, 'phone', q.phone,
      'productId', q.product_id, 'product', p.name, 'itemText', q.item_text, 'qtyPacks', q.qty_packs, 'note', q.note,
      'advancePaise', q.advance_paise, 'poId', q.po_id, 'poNo', po.po_no,
      'qtyOnHand', (select coalesce(sum(b.qty_on_hand), 0) from batches b where b.store_id = q.store_id and b.product_id = q.product_id
                      and b.status = 'active' and b.expiry > v_today),
      'unitsPerPack', p.units_per_pack,
      'stockArrived', q.product_id is not null and exists (select 1 from stock_ledger sl where sl.store_id = q.store_id and sl.product_id = q.product_id
                      and sl.doc_type in ('purchase','transfer_in') and sl.qty_delta > 0 and sl.created_at > q.created_at)
    ) as j
    from customer_requests q left join products p on p.id = q.product_id left join purchase_orders po on po.id = q.po_id
    where q.store_id = p_store and (p_all or q.status not in ('closed','cancelled'))
    order by q.created_at desc
    limit 500
  ) x;
  return r;
end $$;

-- ───────────────────────── 5. stock-take ─────────────────────────
create table stock_counts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs(id),
  store_id uuid not null references stores(id),
  count_no text not null,
  status text not null default 'counting' check (status in ('counting','submitted','posted','cancelled')),
  rack text,                       -- null = whole store; otherwise products whose rack starts with this
  blind boolean not null default true,
  note text check (note is null or char_length(note) <= 200),
  started_by uuid, started_at timestamptz not null default now(),
  submitted_by uuid, submitted_at timestamptz,
  posted_by uuid, posted_at timestamptz,
  adjustment_id uuid references stock_adjustments(id),
  unique (store_id, count_no)
);
-- one open count per store keeps a batch from being counted twice
create unique index stock_counts_one_open on stock_counts (store_id) where status in ('counting','submitted');
create table stock_count_lines (
  id bigserial primary key,
  count_id uuid not null references stock_counts(id),
  org_id uuid not null references orgs(id),
  batch_id uuid not null references batches(id),
  product_id uuid not null references products(id),
  system_qty int not null,         -- stock on the system when this line was counted (or when the count started)
  counted_qty int check (counted_qty is null or counted_qty >= 0),
  counted_by uuid, counted_at timestamptz,
  unique (count_id, batch_id)
);
alter table stock_counts enable row level security;
alter table stock_count_lines enable row level security;
create policy stock_counts_read on stock_counts for select to authenticated using (is_member(org_id) and has_store_access(store_id));
-- lines are read only through stock_count_sheet(), which hides the system quantity during a blind count
create policy stock_count_lines_none on stock_count_lines for select to authenticated using (false);
revoke insert, update, delete on stock_counts, stock_count_lines from authenticated, anon;

create or replace function start_stock_count(p_store uuid, p_rack text default null, p_blind boolean default true, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s stores%rowtype; v_id uuid := gen_random_uuid(); v_no text; n int; v_rack text := nullif(trim(p_rack), '');
begin
  select * into s from stores where id = p_store;
  if not found or not has_store_access(s.id) or not has_role(s.org_id, array['owner','admin','pharmacist','purchase']::member_role[]) then
    raise exception 'Not allowed to start a stock count' using errcode = 'insufficient_privilege';
  end if;
  if exists (select 1 from stock_counts where store_id = s.id and status in ('counting','submitted')) then
    raise exception 'A stock count is already open at this store; finish or cancel it first' using errcode = 'unique_violation';
  end if;
  v_no := next_invoice_no(s.id, 'SC', (now() at time zone 'Asia/Kolkata')::date);
  insert into stock_counts (id, org_id, store_id, count_no, rack, blind, note, started_by)
  values (v_id, s.org_id, s.id, v_no, v_rack, coalesce(p_blind, true), nullif(trim(p_note), ''), auth.uid());
  insert into stock_count_lines (count_id, org_id, batch_id, product_id, system_qty)
  select v_id, s.org_id, b.id, b.product_id, b.qty_on_hand
  from batches b join products p on p.id = b.product_id
  where b.store_id = s.id and b.qty_on_hand <> 0 and (v_rack is null or p.rack ilike v_rack || '%');
  get diagnostics n = row_count;
  if n = 0 then raise exception 'No stock found%', coalesce(' on rack ' || v_rack, '') using errcode = 'check_violation'; end if;
  insert into audit_log (org_id, user_id, action, entity, entity_id, details)
  values (s.org_id, auth.uid(), 'stock_count_start', 'stock_counts', v_id::text, jsonb_build_object('countNo', v_no, 'rack', v_rack, 'lines', n));
  return jsonb_build_object('countId', v_id, 'countNo', v_no, 'lines', n);
end $$;

-- p_lines: [{batchId, countedQty}] in base units. A batch not on the sheet (found on the shelf) is added.
-- The system quantity is re-read at the moment of counting, so the shop can keep billing during the count.
create or replace function record_stock_count(p_count uuid, p_lines jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare k stock_counts%rowtype; l jsonb; bt batches%rowtype; n int := 0; v_qty int;
begin
  select * into k from stock_counts where id = p_count for update;
  if not found or not has_store_access(k.store_id) or not has_role(k.org_id, array['owner','admin','pharmacist','purchase','billing']::member_role[]) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if k.status <> 'counting' then raise exception 'Count is %', k.status using errcode = 'check_violation'; end if;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    select * into bt from batches where id = (l->>'batchId')::uuid and store_id = k.store_id;
    if not found then raise exception 'Batch not found at this store' using errcode = 'no_data_found'; end if;
    v_qty := nullif(l->>'countedQty', '')::int;
    if v_qty is not null and v_qty < 0 then raise exception 'Counted quantity cannot be negative' using errcode = 'check_violation'; end if;
    insert into stock_count_lines (count_id, org_id, batch_id, product_id, system_qty, counted_qty, counted_by, counted_at)
    values (k.id, k.org_id, bt.id, bt.product_id, bt.qty_on_hand, v_qty, auth.uid(), case when v_qty is not null then now() end)
    on conflict (count_id, batch_id) do update
      set system_qty = case when excluded.counted_qty is not null then excluded.system_qty else stock_count_lines.system_qty end,
          counted_qty = excluded.counted_qty, counted_by = excluded.counted_by, counted_at = excluded.counted_at;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function stock_count_sheet(p_count uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare k stock_counts%rowtype; v_show boolean; r jsonb;
begin
  select * into k from stock_counts where id = p_count;
  if not found or not has_store_access(k.store_id) or not is_member(k.org_id) then raise exception 'Count not found' using errcode = 'no_data_found'; end if;
  v_show := not k.blind or k.status <> 'counting' or has_role(k.org_id, array['owner','admin']::member_role[]);
  select coalesce(jsonb_agg(jsonb_build_object(
      'lineId', l.id, 'batchId', l.batch_id, 'productId', p.id, 'product', p.name, 'rack', p.rack, 'schedule', p.schedule,
      'batchNo', b.batch_no, 'expiry', b.expiry, 'packMrpPaise', b.pack_mrp_paise, 'unitsPerPack', p.units_per_pack,
      'packLabel', p.pack_label, 'baseUnitLabel', p.base_unit_label,
      'systemQty', case when v_show then l.system_qty end,
      'countedQty', l.counted_qty, 'countedAt', l.counted_at,
      'diff', case when v_show and l.counted_qty is not null then l.counted_qty - l.system_qty end,
      'diffPaise', case when v_show and l.counted_qty is not null then round((l.counted_qty - l.system_qty) * b.cost_per_unit_paise) end)
    order by p.rack nulls last, p.name, b.expiry), '[]'::jsonb) into r
  from stock_count_lines l join batches b on b.id = l.batch_id join products p on p.id = l.product_id
  where l.count_id = k.id;
  return jsonb_build_object('countId', k.id, 'countNo', k.count_no, 'status', k.status, 'rack', k.rack, 'blind', k.blind,
    'note', k.note, 'startedAt', k.started_at, 'submittedAt', k.submitted_at, 'postedAt', k.posted_at, 'adjustmentId', k.adjustment_id,
    'showSystem', v_show, 'lines', r);
end $$;

create or replace function stock_counts_list(p_store uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  if not has_store_access(p_store) then raise exception 'Not allowed' using errcode = 'insufficient_privilege'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('countId', k.id, 'countNo', k.count_no, 'status', k.status, 'rack', k.rack, 'blind', k.blind,
      'startedAt', k.started_at, 'postedAt', k.posted_at, 'adjustmentId', k.adjustment_id,
      'lines', (select count(*) from stock_count_lines l where l.count_id = k.id),
      'counted', (select count(*) from stock_count_lines l where l.count_id = k.id and l.counted_qty is not null))
    order by k.started_at desc), '[]'::jsonb) into r
  from (select * from stock_counts where store_id = p_store order by started_at desc limit 50) k;
  return r;
end $$;

create or replace function submit_stock_count(p_count uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k stock_counts%rowtype; n_left int;
begin
  select * into k from stock_counts where id = p_count for update;
  if not found or not has_store_access(k.store_id) or not has_role(k.org_id, array['owner','admin','pharmacist','purchase']::member_role[]) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if k.status <> 'counting' then raise exception 'Count is %', k.status using errcode = 'check_violation'; end if;
  select count(*) into n_left from stock_count_lines where count_id = k.id and counted_qty is null;
  update stock_counts set status = 'submitted', submitted_by = auth.uid(), submitted_at = now() where id = k.id;
  return jsonb_build_object('countId', k.id, 'status', 'submitted', 'uncounted', n_left);
end $$;

-- Owner/admin posts the differences of counted lines as one 'audit_difference' stock adjustment.
-- Uncounted lines are left as they are.
create or replace function post_stock_count(p_count uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k stock_counts%rowtype; v_adj uuid; n int; v_value bigint := 0;
begin
  select * into k from stock_counts where id = p_count for update;
  if not found or not has_role(k.org_id, array['owner','admin']::member_role[]) or not has_store_access(k.store_id) then
    raise exception 'Only an owner or admin can post a stock count' using errcode = 'insufficient_privilege';
  end if;
  if k.status not in ('counting','submitted') then raise exception 'Count is %', k.status using errcode = 'check_violation'; end if;
  select count(*) into n from stock_count_lines where count_id = k.id and counted_qty is not null and counted_qty <> system_qty;
  if n > 0 then
    v_adj := gen_random_uuid();
    insert into stock_adjustments (id, org_id, store_id, reason, note, requested_by)
    values (v_adj, k.org_id, k.store_id, 'audit_difference',
            'Stock-take ' || k.count_no || coalesce(' rack ' || k.rack, '') || coalesce(': ' || nullif(trim(p_note), ''), ''), auth.uid());
    insert into stock_adjustment_lines (adjustment_id, org_id, batch_id, product_id, qty_delta)
    select v_adj, k.org_id, l.batch_id, l.product_id, l.counted_qty - l.system_qty
    from stock_count_lines l where l.count_id = k.id and l.counted_qty is not null and l.counted_qty <> l.system_qty;
    perform _post_stock_adjustment(v_adj);
    select value_paise into v_value from stock_adjustments where id = v_adj;
  end if;
  update stock_counts set status = 'posted', posted_by = auth.uid(), posted_at = now(), adjustment_id = v_adj,
    note = coalesce(nullif(trim(p_note), ''), note) where id = k.id;
  insert into audit_log (org_id, user_id, action, entity, entity_id, details)
  values (k.org_id, auth.uid(), 'stock_count_post', 'stock_counts', k.id::text, jsonb_build_object('countNo', k.count_no, 'diffLines', n, 'valuePaise', v_value));
  return jsonb_build_object('countId', k.id, 'status', 'posted', 'diffLines', n, 'adjustmentId', v_adj, 'valuePaise', v_value);
end $$;

create or replace function cancel_stock_count(p_count uuid) returns void
language plpgsql security definer set search_path = public as $$
declare k stock_counts%rowtype;
begin
  select * into k from stock_counts where id = p_count for update;
  if not found or not has_store_access(k.store_id)
     or not (has_role(k.org_id, array['owner','admin']::member_role[]) or (k.started_by = auth.uid() and k.status = 'counting')) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  if k.status not in ('counting','submitted') then raise exception 'Count is %', k.status using errcode = 'check_violation'; end if;
  update stock_counts set status = 'cancelled' where id = k.id;
  insert into audit_log (org_id, user_id, action, entity, entity_id, details)
  values (k.org_id, auth.uid(), 'stock_count_cancel', 'stock_counts', k.id::text, jsonb_build_object('countNo', k.count_no));
end $$;

-- ───────────────────────── 6. in-store barcodes ─────────────────────────
create or replace function ean13_check_digit(p12 text) returns int
language sql immutable parallel safe set search_path = pg_catalog as $$
  select (10 - (sum(substr(p12, i, 1)::int * case when i % 2 = 0 then 3 else 1 end) % 10)) % 10
  from generate_series(1, 12) i
$$;

-- Returns the product's in-store code, creating one if it has none. Codes are 29 + 10-digit counter + check digit
-- (the 20–29 range is reserved by GS1 for restricted, in-store circulation, so it never clashes with a maker's EAN).
create or replace function assign_internal_barcode(p_product uuid) returns text
language plpgsql security definer set search_path = public as $$
declare pr products%rowtype; v_code text; v_next bigint;
begin
  select * into pr from products where id = p_product;
  if not found or not has_role(pr.org_id, array['owner','admin','pharmacist','purchase']::member_role[]) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select barcode into v_code from product_barcodes where product_id = pr.id and org_id = pr.org_id and barcode ~ '^29[0-9]{11}$' order by barcode limit 1;
  if v_code is not null then return v_code; end if;
  perform pg_advisory_xact_lock(hashtext('internal_barcode:' || pr.org_id::text));
  select coalesce(max(substr(barcode, 3, 10)::bigint), 0) + 1 into v_next
    from product_barcodes where org_id = pr.org_id and barcode ~ '^29[0-9]{11}$';
  v_code := '29' || lpad(v_next::text, 10, '0');
  v_code := v_code || ean13_check_digit(v_code)::text;
  insert into product_barcodes (barcode, org_id, product_id) values (v_code, pr.org_id, pr.id);
  return v_code;
end $$;

-- ───────────────────────── grants ─────────────────────────
grant execute on function set_bill_dosage(uuid, jsonb), refill_due(uuid, date, date), mark_refill(bigint, text, text),
  substitutes(uuid, uuid), add_customer_request(jsonb), set_customer_request_status(uuid, text, uuid), customer_requests_list(uuid, boolean),
  start_stock_count(uuid, text, boolean, text), record_stock_count(uuid, jsonb), stock_count_sheet(uuid), stock_counts_list(uuid),
  submit_stock_count(uuid), post_stock_count(uuid, text), cancel_stock_count(uuid), ean13_check_digit(text), assign_internal_barcode(uuid)
  to authenticated;
revoke execute on function set_bill_dosage(uuid, jsonb), refill_due(uuid, date, date), mark_refill(bigint, text, text),
  substitutes(uuid, uuid), add_customer_request(jsonb), set_customer_request_status(uuid, text, uuid), customer_requests_list(uuid, boolean),
  start_stock_count(uuid, text, boolean, text), record_stock_count(uuid, jsonb), stock_count_sheet(uuid), stock_counts_list(uuid),
  submit_stock_count(uuid), post_stock_count(uuid, text), cancel_stock_count(uuid), ean13_check_digit(text), assign_internal_barcode(uuid)
  from public, anon;
