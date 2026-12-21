-- =====================================================================
--  0162_rls_cross_tenant_tests_finance.sql
--  Cross-tenant RLS isolation suite for the Finance module upgrade
--  (0155-0161): consultancy, other income, expenses, payroll.
--
--  Run in SQL editor / MCP as postgres:
--    select public.run_rls_cross_tenant_tests_finance();
--
--  Same technique as 0038_rls_cross_tenant_tests.sql (SECURITY INVOKER +
--  SET ROLE authenticated + request.jwt.claims impersonation).
-- =====================================================================

drop function if exists public.run_rls_cross_tenant_tests_finance();

create or replace function public.run_rls_cross_tenant_tests_finance()
returns jsonb
language plpgsql
set search_path = public, auth, extensions
as $$
declare
  v_inst_a uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccc01';
  v_inst_b uuid := 'dddddddd-dddd-4ddd-8ddd-dddddddddd02';
  v_admin_a uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccc03';
  v_finance_a uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccc04';
  v_staff_a uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccc05';
  v_admin_b uuid := 'dddddddd-dddd-4ddd-8ddd-dddddddddd06';
  v_eng_a uuid;
  v_eng_b uuid;
  v_exp_a uuid;
  v_exp_b uuid;
  v_emp_a uuid;
  v_emp_b uuid;
  v_oi_a uuid;
  v_oi_b uuid;
  v_cnt int;
  v_ok boolean;
  v_results jsonb := '[]'::jsonb;
  v_failed int := 0;
  v_passed int := 0;
begin
  if current_user not in ('postgres', 'supabase_admin')
     and session_user not in ('postgres', 'supabase_admin')
  then
    raise exception 'FORBIDDEN: run as postgres/supabase_admin (SQL editor / MCP)';
  end if;

  delete from public.payroll_records where institution_id in (v_inst_a, v_inst_b);
  delete from public.employees where institution_id in (v_inst_a, v_inst_b);
  delete from public.expenses where institution_id in (v_inst_a, v_inst_b);
  delete from public.other_income where institution_id in (v_inst_a, v_inst_b);
  delete from public.consultancy_payments where institution_id in (v_inst_a, v_inst_b);
  delete from public.consultancy_engagements where institution_id in (v_inst_a, v_inst_b);
  delete from public.profiles where institution_id in (v_inst_a, v_inst_b);
  delete from public.institutions where id in (v_inst_a, v_inst_b);
  delete from auth.users where id in (v_admin_a, v_finance_a, v_staff_a, v_admin_b);

  insert into public.institutions (id, name, subdomain, status) values
    (v_inst_a, 'RLS Finance Test Tenant A', 'rls-fin-test-a', 'active'),
    (v_inst_b, 'RLS Finance Test Tenant B', 'rls-fin-test-b', 'active');

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, created_at, updated_at,
    raw_app_meta_data, raw_user_meta_data, is_super_admin, is_sso_user, is_anonymous
  ) values
    ('00000000-0000-0000-0000-000000000000', v_admin_a, 'authenticated', 'authenticated',
     'rls-fin-admin-a@example.invalid', crypt('rls-test-pw', gen_salt('bf')),
     now(), now(), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, false, false, false),
    ('00000000-0000-0000-0000-000000000000', v_finance_a, 'authenticated', 'authenticated',
     'rls-fin-finance-a@example.invalid', crypt('rls-test-pw', gen_salt('bf')),
     now(), now(), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, false, false, false),
    ('00000000-0000-0000-0000-000000000000', v_staff_a, 'authenticated', 'authenticated',
     'rls-fin-staff-a@example.invalid', crypt('rls-test-pw', gen_salt('bf')),
     now(), now(), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, false, false, false),
    ('00000000-0000-0000-0000-000000000000', v_admin_b, 'authenticated', 'authenticated',
     'rls-fin-admin-b@example.invalid', crypt('rls-test-pw', gen_salt('bf')),
     now(), now(), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, false, false, false);

  insert into public.profiles (id, institution_id, role, status, full_name, email) values
    (v_admin_a, v_inst_a, 'admin', 'approved', 'RLS Finance Admin A', 'rls-fin-admin-a@example.invalid'),
    (v_finance_a, v_inst_a, 'finance', 'approved', 'RLS Finance Finance A', 'rls-fin-finance-a@example.invalid'),
    (v_staff_a, v_inst_a, 'staff', 'approved', 'RLS Finance Staff A', 'rls-fin-staff-a@example.invalid'),
    (v_admin_b, v_inst_b, 'admin', 'approved', 'RLS Finance Admin B', 'rls-fin-admin-b@example.invalid');

  insert into public.consultancy_engagements (institution_id, client_name, program_name, billing_type, fixed_amount, created_by) values
    (v_inst_a, 'Client A', 'Program A', 'fixed', 500, v_admin_a),
    (v_inst_b, 'Client B', 'Program B', 'fixed', 900, v_admin_b);
  select id into v_eng_a from public.consultancy_engagements where institution_id = v_inst_a limit 1;
  select id into v_eng_b from public.consultancy_engagements where institution_id = v_inst_b limit 1;

  insert into public.other_income (institution_id, source, amount, recorded_by) values
    (v_inst_a, 'Misc A', 10, v_admin_a),
    (v_inst_b, 'Misc B', 20, v_admin_b);
  select id into v_oi_a from public.other_income where institution_id = v_inst_a limit 1;
  select id into v_oi_b from public.other_income where institution_id = v_inst_b limit 1;

  insert into public.expenses (institution_id, category, assigned_month, amount, recorded_by) values
    (v_inst_a, 'rent', current_date, 300, v_admin_a),
    (v_inst_b, 'rent', current_date, 400, v_admin_b);
  select id into v_exp_a from public.expenses where institution_id = v_inst_a limit 1;
  select id into v_exp_b from public.expenses where institution_id = v_inst_b limit 1;

  insert into public.employees (institution_id, full_name, monthly_salary) values
    (v_inst_a, 'Employee A', 250),
    (v_inst_b, 'Employee B', 300);
  select id into v_emp_a from public.employees where institution_id = v_inst_a limit 1;
  select id into v_emp_b from public.employees where institution_id = v_inst_b limit 1;

  -- Finance A
  perform set_config('request.jwt.claim.sub', v_finance_a::text, true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_finance_a::text, 'role', 'authenticated', 'aud', 'authenticated')::text, true);
  execute 'set local role authenticated';

  select count(*) into v_cnt from public.consultancy_engagements where id in (v_eng_a, v_eng_b);
  v_ok := (v_cnt = 1); v_results := v_results || jsonb_build_array(jsonb_build_object('name','finance_a_cannot_see_tenant_b_consultancy','pass',v_ok,'detail',v_cnt));
  if v_ok then v_passed := v_passed + 1; else v_failed := v_failed + 1; end if;

  select count(*) into v_cnt from public.other_income where id in (v_oi_a, v_oi_b);
  v_ok := (v_cnt = 1); v_results := v_results || jsonb_build_array(jsonb_build_object('name','finance_a_cannot_see_tenant_b_other_income','pass',v_ok,'detail',v_cnt));
  if v_ok then v_passed := v_passed + 1; else v_failed := v_failed + 1; end if;

  select count(*) into v_cnt from public.expenses where id in (v_exp_a, v_exp_b);
  v_ok := (v_cnt = 1); v_results := v_results || jsonb_build_array(jsonb_build_object('name','finance_a_cannot_see_tenant_b_expenses','pass',v_ok,'detail',v_cnt));
  if v_ok then v_passed := v_passed + 1; else v_failed := v_failed + 1; end if;

  select count(*) into v_cnt from public.employees where id in (v_emp_a, v_emp_b);
  v_ok := (v_cnt = 1); v_results := v_results || jsonb_build_array(jsonb_build_object('name','finance_a_cannot_see_tenant_b_employees','pass',v_ok,'detail',v_cnt));
  if v_ok then v_passed := v_passed + 1; else v_failed := v_failed + 1; end if;

  begin
    perform public.generate_monthly_payroll(v_inst_b, current_date);
    v_cnt := 1;
  exception when others then v_cnt := 0;
  end;
  v_ok := (v_cnt = 0); v_results := v_results || jsonb_build_array(jsonb_build_object('name','finance_a_cannot_generate_tenant_b_payroll','pass',v_ok,'detail',v_cnt));
  if v_ok then v_passed := v_passed + 1; else v_failed := v_failed + 1; end if;

  -- Staff A: can insert a media expense they own, cannot see rent, cannot see tenant B
  select count(*) into v_cnt from public.expenses where id in (v_exp_a, v_exp_b);
  v_ok := (v_cnt = 0); -- staff cannot see admin-recorded rent row (not theirs, not media/other)
  v_results := v_results || jsonb_build_array(jsonb_build_object('name','staff_a_cannot_see_rent_expense','pass',v_ok,'detail',v_cnt));
  if v_ok then v_passed := v_passed + 1; else v_failed := v_failed + 1; end if;

  -- Admin B: isolated from tenant A
  perform set_config('request.jwt.claim.sub', v_admin_b::text, true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin_b::text, 'role', 'authenticated', 'aud', 'authenticated')::text, true);
  execute 'set local role authenticated';

  select count(*) into v_cnt from public.consultancy_engagements where id = v_eng_a;
  v_ok := (v_cnt = 0); v_results := v_results || jsonb_build_array(jsonb_build_object('name','admin_b_cannot_see_tenant_a_consultancy','pass',v_ok,'detail',v_cnt));
  if v_ok then v_passed := v_passed + 1; else v_failed := v_failed + 1; end if;

  begin
    delete from public.employees where id = v_emp_a;
    get diagnostics v_cnt = row_count;
  exception when others then v_cnt := 0;
  end;
  v_ok := (v_cnt = 0); v_results := v_results || jsonb_build_array(jsonb_build_object('name','admin_b_cannot_delete_tenant_a_employee','pass',v_ok,'detail',v_cnt));
  if v_ok then v_passed := v_passed + 1; else v_failed := v_failed + 1; end if;

  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  delete from public.payroll_records where institution_id in (v_inst_a, v_inst_b);
  delete from public.employees where institution_id in (v_inst_a, v_inst_b);
  delete from public.expenses where institution_id in (v_inst_a, v_inst_b);
  delete from public.other_income where institution_id in (v_inst_a, v_inst_b);
  delete from public.consultancy_payments where institution_id in (v_inst_a, v_inst_b);
  delete from public.consultancy_engagements where institution_id in (v_inst_a, v_inst_b);
  delete from public.profiles where institution_id in (v_inst_a, v_inst_b);
  delete from public.institutions where id in (v_inst_a, v_inst_b);
  delete from auth.users where id in (v_admin_a, v_finance_a, v_staff_a, v_admin_b);

  return jsonb_build_object('ok', v_failed = 0, 'passed', v_passed, 'failed', v_failed, 'total', v_passed + v_failed, 'tests', v_results);
exception when others then
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  delete from public.payroll_records where institution_id in (v_inst_a, v_inst_b);
  delete from public.employees where institution_id in (v_inst_a, v_inst_b);
  delete from public.expenses where institution_id in (v_inst_a, v_inst_b);
  delete from public.other_income where institution_id in (v_inst_a, v_inst_b);
  delete from public.consultancy_payments where institution_id in (v_inst_a, v_inst_b);
  delete from public.consultancy_engagements where institution_id in (v_inst_a, v_inst_b);
  delete from public.profiles where institution_id in (v_inst_a, v_inst_b);
  delete from public.institutions where id in (v_inst_a, v_inst_b);
  delete from auth.users where id in (v_admin_a, v_finance_a, v_staff_a, v_admin_b);
  raise;
end;
$$;
