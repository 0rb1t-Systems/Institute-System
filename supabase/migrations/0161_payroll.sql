-- =====================================================================
--  0161_payroll.sql
--  Finance module upgrade — Employees + monthly payroll
--
--  employees      : payroll roster (not necessarily a login/profile).
--  payroll_records: one row per employee per month, unique(employee_id,
--                   period_month) — the brief's "prevents duplicate
--                   employee-month records". net_amount is a stored
--                   generated column (brief's formula: salary + approved
--                   adjustments - deductions).
--  generate_monthly_payroll(): one RPC, admin/finance only, inserts a
--  pending record for every active employee for the given month,
--  skipping ones that already exist (on conflict do nothing) — keeps
--  "Generate payroll" idempotent/atomic instead of looped client inserts.
-- =====================================================================

create type employee_status as enum ('active', 'inactive');
create type payroll_status as enum ('pending', 'paid');

create table employees (
  id              uuid primary key default gen_random_uuid(),
  institution_id  uuid not null references institutions(id) on delete cascade,
  full_name       text not null,
  position        text,
  monthly_salary  numeric(12,2) not null default 0 check (monthly_salary >= 0),
  profile_id      uuid references profiles(id) on delete set null,
  status          employee_status not null default 'active',
  created_at      timestamptz not null default now()
);
create index idx_employees_institution on employees(institution_id);

alter table employees enable row level security;

create policy "emp_select" on employees for select
using ( institution_id = public.current_institution_id()
        and ( public.is_admin_or_staff() or public.is_finance() ) );

create policy "emp_insert" on employees for insert
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) );

create policy "emp_update" on employees for update
using      ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) )
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) );

create policy "emp_delete" on employees for delete
using ( institution_id = public.current_institution_id()
        and ( public.is_admin() or public.is_finance() ) );


create table payroll_records (
  id              uuid primary key default gen_random_uuid(),
  institution_id  uuid not null references institutions(id) on delete cascade,
  employee_id     uuid not null references employees(id) on delete cascade,
  period_month    date not null,
  base_salary     numeric(12,2) not null default 0,
  adjustments     numeric(12,2) not null default 0,
  deductions      numeric(12,2) not null default 0,
  net_amount      numeric(12,2) generated always as (base_salary + adjustments - deductions) stored,
  status          payroll_status not null default 'pending',
  payment_date    date,
  note            text,
  created_by      uuid references profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  unique (employee_id, period_month)
);
create index idx_payroll_institution on payroll_records(institution_id);
create index idx_payroll_institution_month on payroll_records(institution_id, period_month);

alter table payroll_records enable row level security;

create policy "pr_select" on payroll_records for select
using ( institution_id = public.current_institution_id()
        and ( public.is_admin() or public.is_finance() ) );

create policy "pr_insert" on payroll_records for insert
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) );

create policy "pr_update" on payroll_records for update
using      ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) )
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) );

create policy "pr_delete" on payroll_records for delete
using ( institution_id = public.current_institution_id()
        and ( public.is_admin() or public.is_finance() ) );


-- ---------------------------------------------------------------------
-- generate_monthly_payroll: one pending record per active employee for
-- the month, idempotent (re-running adds nothing new).
-- ---------------------------------------------------------------------
create or replace function public.generate_monthly_payroll(
  p_institution_id uuid,
  p_period_month date
)
returns setof payroll_records
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_institution_id is distinct from public.current_institution_id() then
    raise exception 'FORBIDDEN';
  end if;
  if not (public.is_admin() or public.is_finance()) then
    raise exception 'FORBIDDEN';
  end if;

  return query
  insert into public.payroll_records (institution_id, employee_id, period_month, base_salary, created_by)
  select p_institution_id, e.id, date_trunc('month', p_period_month)::date, e.monthly_salary, auth.uid()
  from public.employees e
  where e.institution_id = p_institution_id
    and e.status = 'active'
  on conflict (employee_id, period_month) do nothing
  returning *;
end;
$$;

revoke all on function public.generate_monthly_payroll(uuid, date) from public, anon;
grant execute on function public.generate_monthly_payroll(uuid, date) to authenticated, service_role;
