-- Sprint 7 (ADR-008): the MedStar API owns sign-in. Postgres is the only Supabase service the product uses.
--
-- app_auth holds users, sessions and one-time codes. Only the API's database role (medstar_api) can read it:
-- `authenticated` and `anon` have no access, so a query running as a signed-in user can never see a password hash.
--
-- For each request the API opens a transaction, runs `set local role authenticated` and sets
-- request.jwt.claim.sub / request.jwt.claims to the signed-in user. auth.uid() and auth.jwt() therefore keep
-- working, and every existing RLS policy and security-definer check applies unchanged.
--
-- Works on Supabase and on plain Postgres (Azure, AWS RDS, Cloud SQL, self-hosted) after db/bootstrap/plain-postgres.sql.

create schema if not exists app_auth;

-- The API's database role. Operators create a LOGIN user that is a member of it (scripts/deploy/create-api-db-user.sql).
-- On Supabase the API may instead connect as `postgres`, which can already `set role authenticated`;
-- the API checks this at startup and refuses to run if it cannot.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'medstar_api') then create role medstar_api nologin noinherit; end if;
  -- NOINHERIT: the role does not silently get `authenticated` table rights; it must `set role` (which also sets the RLS user).
  alter role medstar_api noinherit;
  begin
    if current_setting('server_version_num')::int >= 160000 then
      execute 'grant authenticated, anon to medstar_api with inherit false, set true';
    else
      execute 'grant authenticated, anon to medstar_api';   -- rolinherit = false covers older servers
    end if;
  exception when insufficient_privilege then
    raise notice 'Could not grant authenticated/anon to medstar_api (needs ADMIN on those roles); connect the API as a role that already has them.';
  end;
end $$;

create table if not exists app_auth.users (
  id                uuid primary key default gen_random_uuid(),
  email             text not null,
  phone             text,                         -- E.164 without '+', e.g. 919840012345; set after OTP verification
  password_hash     text,                         -- scrypt$… (new) or $2a$… (carried over from Supabase Auth)
  email_verified_at timestamptz,
  phone_verified_at timestamptz,
  disabled          boolean not null default false,
  failed_logins     int not null default 0,
  locked_until      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint users_email_lower check (email = lower(email)),
  constraint users_phone_digits check (phone is null or phone ~ '^[1-9][0-9]{9,14}$')
);
create unique index if not exists users_email_key on app_auth.users (email);
create unique index if not exists users_phone_key on app_auth.users (phone) where phone is not null;

create table if not exists app_auth.sessions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references app_auth.users(id) on delete cascade,
  token_hash   bytea not null unique,             -- sha256 of the opaque token; the token itself is never stored
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  user_agent   text,
  ip           text
);
create index if not exists sessions_user_idx on app_auth.sessions (user_id) where revoked_at is null;

create table if not exists app_auth.otp_codes (
  id          uuid primary key default gen_random_uuid(),
  purpose     text not null check (purpose in ('verify_email', 'login', 'reset_password', 'verify_phone')),
  channel     text not null check (channel in ('email', 'sms')),
  target      text not null,                      -- lower-case email or phone digits
  user_id     uuid references app_auth.users(id) on delete cascade,
  code_hash   bytea not null,
  attempts    int not null default 0,
  expires_at  timestamptz not null,
  consumed_at timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists otp_target_idx on app_auth.otp_codes (target, purpose, created_at desc);

-- Sign-in events (success, failure, lockout, password change) for the security review and support.
create table if not exists app_auth.events (
  id         bigserial primary key,
  user_id    uuid,
  email      text,
  kind       text not null,
  ip         text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists auth_events_user_idx on app_auth.events (user_id, created_at desc);

revoke all on schema app_auth from public;
revoke all on all tables in schema app_auth from public;
revoke all on all sequences in schema app_auth from public;
do $$
begin
  execute 'revoke all on schema app_auth from anon, authenticated';
  execute 'revoke all on all tables in schema app_auth from anon, authenticated';
  execute 'revoke all on all sequences in schema app_auth from anon, authenticated';
end $$;
grant usage on schema app_auth to medstar_api;
grant select, insert, update, delete on all tables in schema app_auth to medstar_api;
grant usage, select on all sequences in schema app_auth to medstar_api;

-- Carry existing Supabase Auth users over (same ids, so memberships, audit_log and invitations keep pointing at them).
-- Supabase stores bcrypt hashes; the API verifies them once and re-hashes with scrypt at the next sign-in.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'encrypted_password') then
    execute $q$
      insert into app_auth.users (id, email, phone, password_hash, email_verified_at, created_at)
      select u.id, lower(u.email), null, nullif(u.encrypted_password, ''), u.email_confirmed_at, coalesce(u.created_at, now())
      from auth.users u
      where u.email is not null
      on conflict do nothing $q$;
  end if;
end $$;

-- Email addresses of an org's members, for the Settings → Users screen (members only; no other user data leaves app_auth).
create or replace function app_auth.member_emails(p_user_ids uuid[]) returns table (user_id uuid, email text)
language sql stable security definer set search_path = app_auth as $$
  select id, email from app_auth.users where id = any(p_user_ids)
$$;
revoke all on function app_auth.member_emails(uuid[]) from public;
grant execute on function app_auth.member_emails(uuid[]) to medstar_api;

-- Used when self-service sign-up is off: is there an open invitation for this email?
create or replace function app_auth.invitation_open(p_token uuid, p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.invitations where token = p_token and lower(email) = lower(p_email)
                 and not revoked and accepted_at is null and expires_at > now())
$$;
revoke all on function app_auth.invitation_open(uuid, text) from public;
grant execute on function app_auth.invitation_open(uuid, text) to medstar_api;

comment on schema app_auth is 'MedStar API sign-in data. Readable only by the medstar_api role.';
