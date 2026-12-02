-- Sprint 7.1 tests: dosage on bill lines, refill reminders, generic substitutes, customer short book,
-- stock-take (blind count, billing during the count, posting), in-store barcodes, tenant isolation.
-- Runs after 10–90. Users: 1111 owner, 6666 pharmacist, 7777 accountant, 8888 billing (demo org); 2222 owner of another org.
\set ON_ERROR_STOP on
set client_min_messages = warning;
set timezone = 'Asia/Kolkata';

-- a second paracetamol 650 brand, written differently, so it should match Dolo 650
insert into products (id, org_id, name, manufacturer, composition, hsn, schedule, units_per_pack, pack_label)
values ('00000000-0000-0000-0000-00000000b0c1', '00000000-0000-0000-0000-000000000001', 'Calpol 650 Tablet', 'GSK', 'Paracetamol IP 650 mg', '30049099', 'OTC', 15, 'Strip'),
       ('00000000-0000-0000-0000-00000000b0c2', '00000000-0000-0000-0000-000000000001', 'Paracip 650 Syrup', 'Cipla', 'Paracetamol 650mg', '30049099', 'OTC', 1, 'Bottle');
update products set dosage_form = 'Tablet' where id in ('00000000-0000-0000-0000-00000000b001', '00000000-0000-0000-0000-00000000b0c1');
update products set dosage_form = 'Syrup' where id = '00000000-0000-0000-0000-00000000b0c2';

set role authenticated;

-- Sells qty of a product and pays exactly the total (read back from the payment check).
create function pg_temp.sell(p_store uuid, p_customer uuid, p_product uuid, p_qty int) returns uuid language plpgsql as $$
declare v_total bigint; r jsonb; p jsonb;
begin
  p := jsonb_build_object('billUuid', gen_random_uuid(), 'storeId', p_store, 'deviceCode', 'POS1', 'billedAt', now(), 'customerId', p_customer,
         'lines', jsonb_build_array(jsonb_build_object('productId', p_product, 'qtyBase', p_qty)));
  begin
    perform post_sale(p || jsonb_build_object('payments', jsonb_build_array(jsonb_build_object('mode', 'cash', 'amountPaise', 0))));
  exception when others then
    v_total := round(100 * replace((regexp_match(sqlerrm, 'bill total \(₹([0-9.,]+)\)'))[1], ',', '')::numeric)::bigint;
    if v_total is null then raise; end if;
  end;
  r := post_sale(p || jsonb_build_object('payments', jsonb_build_array(jsonb_build_object('mode', 'cash', 'amountPaise', v_total))));
  return (r->>'billId')::uuid;
end $$;

-- ───────── dosage + refill reminders ─────────
select set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', false);
do $$
declare a1 uuid := '00000000-0000-0000-0000-0000000000a1'; dolo uuid := '00000000-0000-0000-0000-00000000b001';
  meena uuid := '00000000-0000-0000-0000-0000000000c1'; lakshmi uuid; b1 uuid; b2 uuid; b3 uuid; r jsonb; n int;
begin
  select id into lakshmi from customers where phone = '9840011111';
  b1 := pg_temp.sell(a1, meena, dolo, 10);
  n := set_bill_dosage(b1, jsonb_build_array(jsonb_build_object('productId', dolo, 'dosage', '1-0-1 AF', 'days', 5)));
  assert n >= 1, 'dosage lines ' || n;
  assert (select bool_and(dosage = '1-0-1 AF' and days = 5) and count(*) = (select count(*) from sales_bill_lines where bill_id = b1) from bill_line_dosage where bill_id = b1), 'dosage not stored';
  begin
    perform set_bill_dosage(b1, jsonb_build_array(jsonb_build_object('productId', dolo, 'days', 400)));
    raise exception 'expected days check';
  exception when check_violation then null; end;

  r := refill_due(a1, current_date, current_date + 10);
  assert exists (select 1 from jsonb_array_elements(r) x where (x->>'billId')::uuid = b1 and (x->>'dueDate')::date = current_date + 5
                 and x->>'phone' = '9800000001' and x->>'dosage' = '1-0-1 AF' and not (x->>'consent')::boolean), 'refill missing: ' || r::text;
  assert not exists (select 1 from jsonb_array_elements(refill_due(a1, current_date + 6, current_date + 10)) x where (x->>'billId')::uuid = b1), 'range';

  -- followed up → off the list
  perform mark_refill((select min(id) from sales_bill_lines where bill_id = b1), 'contacted', 'Called, will come Friday');
  assert not exists (select 1 from jsonb_array_elements(refill_due(a1, current_date, current_date + 10)) x where (x->>'billId')::uuid = b1), 'contacted still listed';

  -- re-bought already → off the list
  b2 := pg_temp.sell(a1, lakshmi, dolo, 5);
  perform set_bill_dosage(b2, jsonb_build_array(jsonb_build_object('productId', dolo, 'dosage', '0-0-1', 'days', 3)));
  assert exists (select 1 from jsonb_array_elements(refill_due(a1, current_date, current_date + 10)) x where (x->>'billId')::uuid = b2), 'b2 missing';
  b3 := pg_temp.sell(a1, lakshmi, dolo, 5);
  assert not exists (select 1 from jsonb_array_elements(refill_due(a1, current_date, current_date + 10)) x where (x->>'billId')::uuid = b2), 'refilled still listed';
  perform set_config('t.b1', b1::text, false);
end $$;

-- accountant can't see refill reminders (customer + medicine data)
select set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', false);
do $$ begin
  perform refill_due('00000000-0000-0000-0000-0000000000a1', current_date, current_date + 10);
  raise exception 'expected accountant denied';
exception when insufficient_privilege then null; end $$;

-- another org can't touch the dosage of our bill
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
do $$ begin
  perform set_bill_dosage(current_setting('t.b1')::uuid, '[]'::jsonb);
  raise exception 'expected not found';
exception when no_data_found then null; end $$;

-- ───────── substitutes ─────────
select set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', false);
do $$
declare r jsonb; s jsonb;
begin
  r := substitutes('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000b001');
  assert r->>'compositionKey' = 'paracetamol650mg', r::text;
  assert (r->'product'->>'qtyOnHand')::int > 0 and (r->'product'->>'marginPct') is not null, 'own row: ' || (r->'product')::text;
  select x into s from jsonb_array_elements(r->'substitutes') x where x->>'name' like 'Calpol%';
  assert s is not null and (s->>'qtyOnHand')::int = 0, 'Calpol should match: ' || r::text;
  -- a syrup is not a substitute for a tablet; a different strength is not either
  assert not exists (select 1 from jsonb_array_elements(r->'substitutes') x where x->>'name' like 'Paracip%' or x->>'name' like 'Crocin%'), 'form/strength: ' || r::text;
end $$;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
do $$ begin
  perform substitutes('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000b001');
  raise exception 'expected isolation';
exception when no_data_found then null; end $$;

-- ───────── customer short book ─────────
select set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', false);
do $$
declare a1 uuid := '00000000-0000-0000-0000-0000000000a1'; calpol uuid := '00000000-0000-0000-0000-00000000b0c1'; q uuid; free uuid; r jsonb;
begin
  begin
    perform add_customer_request(jsonb_build_object('storeId', a1, 'productId', calpol, 'phone', '12345'));
    raise exception 'expected phone check';
  exception when check_violation then null; end;
  begin
    perform add_customer_request(jsonb_build_object('storeId', a1, 'productId', calpol));
    raise exception 'expected phone or customer';
  exception when check_violation then null; end;
  q := (add_customer_request(jsonb_build_object('storeId', a1, 'productId', calpol, 'customerName', 'Ravi', 'phone', '9876543210', 'qtyPacks', 2))->>'requestId')::uuid;
  free := (add_customer_request(jsonb_build_object('storeId', a1, 'itemText', 'Liveasy knee cap XL', 'customerId', '00000000-0000-0000-0000-0000000000c1'))->>'requestId')::uuid;
  assert (select phone from customer_requests where id = free) = '9800000001', 'phone from customer';
  r := customer_requests_list(a1);
  assert exists (select 1 from jsonb_array_elements(r) x where (x->>'id')::uuid = q and not (x->>'stockArrived')::boolean and x->>'status' = 'open'), r::text;
  perform set_config('t.req', q::text, false);
  perform set_config('t.free', free::text, false);
end $$;

-- stock comes in (owner posts the purchase) → flagged as arrived
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
do $$
declare a1 uuid := '00000000-0000-0000-0000-0000000000a1'; q uuid := current_setting('t.req')::uuid; r jsonb;
begin
  perform post_purchase(jsonb_build_object('idempotencyKey', gen_random_uuid(), 'storeId', a1,
    'distributorId', '00000000-0000-0000-0000-0000000000d1', 'supplierInvoiceNo', 'SBP/7101', 'supplierInvoiceDate', current_date,
    'lines', jsonb_build_array(jsonb_build_object('productId', '00000000-0000-0000-0000-00000000b0c1', 'batchNo', 'CP2701', 'expiry', '2028-06-30',
      'packMrpPaise', 3000, 'packRatePaise', 2000, 'qtyPacks', 4))));
  r := customer_requests_list(a1);
  assert exists (select 1 from jsonb_array_elements(r) x where (x->>'id')::uuid = q and (x->>'stockArrived')::boolean and (x->>'qtyOnHand')::int = 60), r::text;
  -- and now Calpol shows in stock as a Dolo substitute, with a margin
  assert exists (select 1 from jsonb_array_elements(substitutes(a1, '00000000-0000-0000-0000-00000000b001')->'substitutes') x
                 where x->>'name' like 'Calpol%' and (x->>'qtyOnHand')::int = 60 and (x->>'marginPct')::numeric > 0), 'Calpol in stock';
  perform set_customer_request_status(q, 'notified');
  perform set_customer_request_status(q, 'closed');
  assert not exists (select 1 from jsonb_array_elements(customer_requests_list(a1)) x where (x->>'id')::uuid = q), 'closed listed';
  assert exists (select 1 from jsonb_array_elements(customer_requests_list(a1, true)) x where (x->>'id')::uuid = q), 'closed missing from all';
  begin perform set_customer_request_status(q, 'open'); raise exception 'expected closed is final';
  exception when check_violation then null; end;
end $$;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
do $$ begin
  assert (select count(*) from customer_requests) = 0, 'other org sees requests';
  begin perform set_customer_request_status(current_setting('t.free')::uuid, 'cancelled'); raise exception 'expected denied';
  exception when insufficient_privilege then null; end;
end $$;

-- ───────── stock-take ─────────
select set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', false);
do $$ begin
  perform start_stock_count('00000000-0000-0000-0000-0000000000a1');
  raise exception 'expected billing cannot start a count';
exception when insufficient_privilege then null; end $$;

select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
do $$
declare a1 uuid := '00000000-0000-0000-0000-0000000000a1'; r jsonb; k uuid; alp uuid; dolo_b uuid; dolo_sys int; sh jsonb;
begin
  r := start_stock_count(a1, null, true, 'Monthly count');
  k := (r->>'countId')::uuid;
  assert r->>'countNo' like 'BLRSC/%' and (r->>'lines')::int >= 4, r::text;
  begin perform start_stock_count(a1); raise exception 'expected one open count';
  exception when unique_violation then null; end;
  -- blind: the counter doesn't see the system quantity
  sh := stock_count_sheet(k);
  assert not (sh->>'showSystem')::boolean and not exists (select 1 from jsonb_array_elements(sh->'lines') x where x ? 'systemQty' and x->>'systemQty' is not null), 'blind leak';
  assert (select count(*) from stock_count_lines) = 0, 'lines readable directly';
  select id into alp from batches where store_id = a1 and batch_no = 'AX0912';
  select id, qty_on_hand into dolo_b, dolo_sys from batches where store_id = a1 and batch_no = 'DL2611' and qty_on_hand > 0 order by expiry, received_at limit 1;
  -- Alprax: 2 short. Dolo: 1 short, then billing goes on during the count.
  perform record_stock_count(k, jsonb_build_array(jsonb_build_object('batchId', alp, 'countedQty', (select qty_on_hand - 2 from batches where id = alp)),
                                                  jsonb_build_object('batchId', dolo_b, 'countedQty', dolo_sys - 1)));
  begin perform record_stock_count(k, jsonb_build_array(jsonb_build_object('batchId', alp, 'countedQty', -1))); raise exception 'expected negative refused';
  exception when check_violation then null; end;
  begin perform post_stock_count(k); raise exception 'expected pharmacist cannot post';
  exception when insufficient_privilege then null; end;
  perform set_config('t.count', k::text, false);
  perform set_config('t.alp', alp::text, false);
  perform set_config('t.dolob', dolo_b::text, false);
end $$;

-- a sale during the count (billing staff)
select set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', false);
do $$ begin
  perform pg_temp.sell('00000000-0000-0000-0000-0000000000a1', null, '00000000-0000-0000-0000-00000000b001', 3);
end $$;

select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
do $$ declare r jsonb; begin
  r := submit_stock_count(current_setting('t.count')::uuid);
  assert r->>'status' = 'submitted' and (r->>'uncounted')::int >= 2, r::text;
  begin perform record_stock_count(current_setting('t.count')::uuid, '[]'::jsonb); raise exception 'expected submitted is closed for counting';
  exception when check_violation then null; end;
end $$;

-- owner sees the differences and posts them
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
do $$
declare k uuid := current_setting('t.count')::uuid; alp uuid := current_setting('t.alp')::uuid; dolo_b uuid := current_setting('t.dolob')::uuid;
  o uuid := '00000000-0000-0000-0000-000000000001'; sh jsonb; r jsonb; q_alp int; q_dolo int; untouched uuid; q_un int;
begin
  sh := stock_count_sheet(k);
  assert (sh->>'showSystem')::boolean, 'owner sees system qty';
  assert exists (select 1 from jsonb_array_elements(sh->'lines') x where (x->>'batchId')::uuid = alp and (x->>'diff')::int = -2 and (x->>'diffPaise')::bigint < 0), sh::text;
  select qty_on_hand into q_alp from batches where id = alp;
  select qty_on_hand into q_dolo from batches where id = dolo_b;
  select (x->>'batchId')::uuid into untouched from jsonb_array_elements(sh->'lines') x where x->>'countedQty' is null limit 1;
  select qty_on_hand into q_un from batches where id = untouched;
  r := post_stock_count(k, 'Two Alprax strips missing');
  assert r->>'status' = 'posted' and (r->>'diffLines')::int = 2 and (r->>'valuePaise')::bigint < 0, r::text;
  assert (select reason || status from stock_adjustments where id = (r->>'adjustmentId')::uuid) = 'audit_differenceapproved', 'adjustment';
  assert (select qty_on_hand from batches where id = alp) = q_alp - 2, 'Alprax';
  -- the 3 sold during the count are not "found" or "lost" again: only the 1 counted short comes off
  assert (select qty_on_hand from batches where id = dolo_b) = q_dolo - 1, 'Dolo during-count sale';
  assert (select qty_on_hand from batches where id = untouched) = q_un, 'uncounted line changed ' || untouched || ' ' || q_un || ' -> ' || (select qty_on_hand from batches where id = untouched) || ' alp ' || alp || ' dolo ' || dolo_b;
  assert (select sum((x->>'closing')::bigint) from jsonb_array_elements(trial_balance(o, fy_start(current_date), current_date)) x) = 0, 'TB';
  begin perform post_stock_count(k); raise exception 'expected double post refused';
  exception when check_violation then null; end;
  assert exists (select 1 from jsonb_array_elements(stock_counts_list('00000000-0000-0000-0000-0000000000a1')) x where (x->>'countId')::uuid = k and x->>'status' = 'posted'), 'list';
end $$;
-- a new count can start now, and be cancelled
do $$ begin
  perform start_stock_count('00000000-0000-0000-0000-0000000000a1', 'zz-no-such-rack-', false);
  raise exception 'expected empty rack refused';
exception when check_violation then
  if sqlerrm not like 'No stock found on rack%' then raise; end if;
end $$;
do $$ declare r jsonb; begin
  r := start_stock_count('00000000-0000-0000-0000-0000000000a1', null, false);
  perform cancel_stock_count((r->>'countId')::uuid);
  assert (select status from stock_counts where id = (r->>'countId')::uuid) = 'cancelled';
end $$;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
do $$ begin
  assert (select count(*) from stock_counts) = 0, 'other org sees counts';
  begin perform stock_count_sheet(current_setting('t.count')::uuid); raise exception 'expected isolation';
  exception when no_data_found then null; end;
end $$;

-- ───────── in-store barcodes ─────────
select set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', false);
do $$ begin
  perform assign_internal_barcode('00000000-0000-0000-0000-00000000b0c1');
  raise exception 'expected billing denied';
exception when insufficient_privilege then null; end $$;
select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
do $$ declare c1 text; c2 text; begin
  c1 := assign_internal_barcode('00000000-0000-0000-0000-00000000b0c1');
  assert c1 ~ '^29[0-9]{11}$' and right(c1, 1)::int = ean13_check_digit(left(c1, 12)), c1;
  assert assign_internal_barcode('00000000-0000-0000-0000-00000000b0c1') = c1, 'same product, same code';
  c2 := assign_internal_barcode('00000000-0000-0000-0000-00000000b0c2');
  assert substr(c2, 3, 10)::bigint = substr(c1, 3, 10)::bigint + 1, c1 || ' then ' || c2;
  assert ean13_check_digit('400638133393') = 1, 'EAN check digit';
end $$;

reset role;
select 'SPRINT 7.1 DATABASE TESTS PASSED' as result;
