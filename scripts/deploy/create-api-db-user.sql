-- Creates the API's own database login (a member of medstar_api, which can only read app_auth and act as
-- `authenticated` / `anon` per request — it cannot read business tables directly and cannot bypass RLS).
-- The migrator does the same when API_DB_USER and API_DB_PASSWORD are set; use this file to do it by hand:
--   psql "<owner connection string>" -v pw="<16+ character password>" -f scripts/deploy/create-api-db-user.sql
-- Then: DATABASE_URL=postgres://medstar_app:<password>@<host>:5432/<db>
\set ON_ERROR_STOP on
select format('create role medstar_app login password %L', :'pw')
 where not exists (select 1 from pg_roles where rolname = 'medstar_app') \gexec
select format('alter role medstar_app login password %L', :'pw') \gexec
grant medstar_api to medstar_app;
select rolname, pg_has_role('medstar_app', 'authenticated', 'MEMBER') as can_act_as_user from pg_roles where rolname = 'medstar_app';
