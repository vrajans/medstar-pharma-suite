-- Bootstrap for plain Postgres 15+ (Azure Database for PostgreSQL, AWS RDS/Aurora, Cloud SQL, self-hosted, local tests).
-- Supabase already provides all of this; the migrator (apps/api: pnpm db:migrate) runs this file only when auth.uid() is missing.
-- Creates the roles and the auth.uid() / auth.jwt() functions that RLS policies use. The MedStar API sets the claims per request.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    -- BYPASSRLS needs a superuser; managed Postgres admins (Azure, RDS, Cloud SQL) are not. MedStar never uses this role.
    begin create role service_role nologin bypassrls;
    exception when insufficient_privilege then create role service_role nologin; end;
  end if;
end $$;
create extension if not exists pgcrypto;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;
create or replace function auth.jwt() returns jsonb language sql stable as
  $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
grant usage on schema auth, public to anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant usage, select on sequences to authenticated;
