-- Sprint 7: app_auth is invisible to signed-in users and anon; the API role can use it and can act as `authenticated`;
-- auth.uid() / auth.jwt() read the claims the API sets per transaction.
\set ON_ERROR_STOP on
set client_min_messages = warning;

insert into app_auth.users (id, email, password_hash, email_verified_at)
values ('99999999-0000-0000-0000-000000000001', 'owner@test.local', 'scrypt$x', now());

-- the claims the API sets inside each request transaction
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","email":"owner@demo.local","role":"authenticated"}', true);
do $$ begin
  assert auth.uid() = '11111111-1111-1111-1111-111111111111', 'auth.uid() from claims JSON';
  assert auth.jwt()->>'email' = 'owner@demo.local', 'auth.jwt() email';
end $$;
do $$ begin
  perform 1 from app_auth.users; raise exception 'authenticated read app_auth.users';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform 1 from app_auth.sessions; raise exception 'authenticated read app_auth.sessions';
exception when insufficient_privilege then null; end $$;
commit;

begin;
set local role anon;
do $$ begin
  perform 1 from app_auth.users; raise exception 'anon read app_auth.users';
exception when insufficient_privilege then null; end $$;
commit;

-- medstar_api: reads app_auth, but has no direct access to business tables until it switches to `authenticated`
begin;
set local role medstar_api;
do $$ begin
  assert (select count(*) from app_auth.users where email = 'owner@test.local') = 1, 'api role reads users';
  assert (select count(*) from app_auth.member_emails(array['99999999-0000-0000-0000-000000000001']::uuid[])) = 1, 'member_emails';
end $$;
do $$ begin
  perform 1 from public.sales_bills; raise exception 'api role read sales_bills without switching role';
exception when insufficient_privilege then null; end $$;
set local role authenticated;   -- allowed: medstar_api is a member of authenticated
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
do $$ begin
  assert (select count(*) from sales_bills where store_id = '00000000-0000-0000-0000-0000000000a1') = 0, 'other tenant sees no bills';
end $$;
commit;

do $$ begin
  assert not exists (select 1 from app_auth.users where email <> lower(email)), 'emails stored lower-case';
  begin
    insert into app_auth.users (email) values ('Mixed@Case.local'); raise exception 'expected lower-case check';
  exception when check_violation then null; end;
end $$;

select 'SPRINT 7 DATABASE TESTS PASSED' as result;
