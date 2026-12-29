-- Pharmacist PIN reset (2-Dec-2026, found in owner testing: a forgotten PIN had no way back).
-- • Owner/admin can set a new PIN without the old one; a pharmacist changes their own with the current PIN.
-- • Every change is audited ('pin_reset' by owner/admin, 'pin_changed' with the old PIN).
-- • A reset or change ends any 15-minute lockout: failed attempts count only after the last PIN change.
-- PINs are bcrypt hashes and are never readable, so "show PIN" is impossible by design.

create or replace function set_pharmacist_pin(p_pharmacist uuid, p_old_pin text, p_new_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare ph pharmacists%rowtype; v_admin boolean;
begin
  select * into ph from pharmacists where id = p_pharmacist;
  if not found or not is_member(ph.org_id) then raise exception 'Not allowed' using errcode = 'insufficient_privilege'; end if;
  v_admin := has_role(ph.org_id, array['owner','admin']::member_role[]);
  if not v_admin and (p_old_pin is null or ph.pin_hash is null or ph.pin_hash <> crypt(p_old_pin, ph.pin_hash)) then
    insert into audit_log (org_id, user_id, action, entity, entity_id) values (ph.org_id, auth.uid(), 'pin_failed', 'pharmacists', p_pharmacist::text);
    raise exception 'Current PIN is wrong' using errcode = 'insufficient_privilege';
  end if;
  if p_new_pin is null or p_new_pin !~ '^[0-9]{4,6}$' then raise exception 'PIN must be 4–6 digits' using errcode = 'check_violation'; end if;
  update pharmacists set pin_hash = crypt(p_new_pin, gen_salt('bf')) where id = p_pharmacist;
  insert into audit_log (org_id, user_id, action, entity, entity_id, details)
  values (ph.org_id, auth.uid(), case when v_admin and p_old_pin is null then 'pin_reset' else 'pin_changed' end, 'pharmacists', p_pharmacist::text,
          jsonb_build_object('name', ph.name));
end $$;

create or replace function _check_pin(p_store uuid, p_pharmacist uuid, p_pin text) returns pharmacists
language plpgsql security definer set search_path = public, extensions as $$
declare ph pharmacists%rowtype; v_fail int; v_since timestamptz;
begin
  select * into ph from pharmacists where id = p_pharmacist;
  if not found or not has_store_access(p_store) or ph.org_id <> (select org_id from stores where id = p_store) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  select max(created_at) into v_since from audit_log
   where action in ('pin_reset', 'pin_changed') and entity_id = p_pharmacist::text;
  select count(*) into v_fail from audit_log
   where action = 'pin_failed' and entity_id = p_pharmacist::text
     and created_at > greatest(now() - interval '15 minutes', coalesce(v_since, '-infinity'));
  if v_fail >= 5 then raise exception 'PIN locked for 15 minutes after repeated failures' using errcode = 'insufficient_privilege'; end if;
  if ph.pin_hash is null or ph.pin_hash <> crypt(p_pin, ph.pin_hash) then
    insert into audit_log (org_id, user_id, action, entity, entity_id) values (ph.org_id, auth.uid(), 'pin_failed', 'pharmacists', p_pharmacist::text);
    return null;
  end if;
  if ph.reg_valid_to is not null and ph.reg_valid_to < current_date then raise exception 'Pharmacist registration expired on %', ph.reg_valid_to; end if;
  return ph;
end $$;
revoke all on function _check_pin(uuid, uuid, text) from public, anon, authenticated;
grant execute on function set_pharmacist_pin(uuid, text, text) to authenticated;
revoke execute on function set_pharmacist_pin(uuid, text, text) from public, anon;
