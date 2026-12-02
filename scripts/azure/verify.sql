-- Fingerprint of a MedStar database: row count of every table plus money and stock totals.
-- The move script runs it on the old and the new database and requires the two outputs to be identical.
-- Run as the administrator (owner of the tables, so row-level security does not hide rows).
select json_build_object(
  'schema_version', (select max(version) from medstar_meta.schema_migrations),
  'rows', (
    select json_object_agg(t.table_schema || '.' || t.table_name,
             (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text::bigint
             order by t.table_schema, t.table_name)
    from information_schema.tables t
    where t.table_schema in ('public', 'auth', 'app_auth', 'medstar_meta') and t.table_type = 'BASE TABLE'
  ),
  'stock_units', (select coalesce(sum(qty_on_hand), 0) from public.batches),
  'journal_debit_paise', (select coalesce(sum(debit_paise), 0) from public.journal_lines),
  'journal_credit_paise', (select coalesce(sum(credit_paise), 0) from public.journal_lines),
  'sales_total_paise', (select coalesce(sum(total_paise), 0) from public.sales_bills),
  'last_bill_at', (select max(billed_at) from public.sales_bills)
)::text;
