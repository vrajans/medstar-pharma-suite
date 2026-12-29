-- PIN reset: owner resets without the old PIN (and clears a lockout); billing staff can't; a pharmacist-style change needs the old PIN.
\set ON_ERROR_STOP on
set client_min_messages = warning;
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
do $$
declare a1 uuid := '00000000-0000-0000-0000-0000000000a1'; ph uuid; ok uuid; i int;
begin
  ph := add_pharmacist('00000000-0000-0000-0000-000000000001', 'Test Pharmacist PIN', 'TNPC', 'TN-PIN-1', null, '1234');
  for i in 1..5 loop
    assert approve_rx_with_pin(a1, ph, '9999') is null, 'wrong pin accepted';
  end loop;
  begin perform approve_rx_with_pin(a1, ph, '1234'); raise exception 'expected lockout';
  exception when insufficient_privilege then null; end;
  -- owner resets without the old PIN → lockout cleared, new PIN works, old doesn't
  perform set_pharmacist_pin(ph, null, '4321');
  assert approve_rx_with_pin(a1, ph, '1234') is null, 'old pin still works';
  assert approve_rx_with_pin(a1, ph, '4321') is not null, 'new pin rejected';
  assert exists (select 1 from audit_log where action = 'pin_reset' and entity_id = ph::text), 'reset not audited';
  begin perform set_pharmacist_pin(ph, null, '12'); raise exception 'expected format check';
  exception when check_violation then null; end;
  perform set_config('t.ph', ph::text, false);
end $$;
-- billing staff: needs the current PIN
select set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', false);
do $$ declare ph uuid := current_setting('t.ph')::uuid; begin
  begin perform set_pharmacist_pin(ph, null, '5555'); raise exception 'expected billing denied';
  exception when insufficient_privilege then null; end;
  begin perform set_pharmacist_pin(ph, '0000', '5555'); raise exception 'expected wrong current pin';
  exception when insufficient_privilege then null; end;
  perform set_pharmacist_pin(ph, '4321', '5555');
  assert approve_rx_with_pin('00000000-0000-0000-0000-0000000000a1', ph, '5555') is not null, 'changed pin rejected';
end $$;
-- other pharmacy
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
do $$ begin
  perform set_pharmacist_pin(current_setting('t.ph')::uuid, null, '7777'); raise exception 'expected isolation';
exception when insufficient_privilege then null; end $$;
reset role;
select 'PHARMACIST PIN RESET TESTS PASSED' as result;
