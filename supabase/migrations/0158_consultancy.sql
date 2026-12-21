-- =====================================================================
--  0158_consultancy.sql
--  Finance module upgrade — Consultancy income
--
--  consultancy_engagements: training contract (client/program/instructor,
--  billing type, dates). total_contract is computed server-side from
--  billing_type so the three billing rules from the brief are enforced
--  in one place, not duplicated in the frontend:
--    fixed   = agreed fee
--    monthly = rate x billed months (inclusive, start_month..end_month)
--    rate    = unit rate x quantity
--
--  consultancy_payments: cash received against an engagement. Balance
--  (total_contract - sum(payments)) is derived, never stored.
-- =====================================================================

create type consultancy_billing_type as enum ('monthly', 'fixed', 'rate');
create type consultancy_status as enum ('active', 'completed', 'cancelled');

create table consultancy_engagements (
  id              uuid primary key default gen_random_uuid(),
  institution_id  uuid not null references institutions(id) on delete cascade,
  client_name     text not null,
  program_name    text not null,
  instructor_id   uuid references profiles(id) on delete set null,
  billing_type    consultancy_billing_type not null default 'monthly',
  monthly_rate    numeric(12,2) not null default 0 check (monthly_rate >= 0),
  unit_rate       numeric(12,2) not null default 0 check (unit_rate >= 0),
  quantity        numeric(12,2) not null default 0 check (quantity >= 0),
  fixed_amount    numeric(12,2) not null default 0 check (fixed_amount >= 0),
  total_contract  numeric(12,2) not null default 0 check (total_contract >= 0),
  start_month     date,
  end_month       date,
  status          consultancy_status not null default 'active',
  notes           text,
  created_by      uuid references profiles(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index idx_consultancy_engagements_institution on consultancy_engagements(institution_id);
create index idx_consultancy_engagements_instructor on consultancy_engagements(institution_id, instructor_id);

alter table consultancy_engagements enable row level security;

create or replace function public.compute_consultancy_total_contract()
returns trigger
language plpgsql
as $$
declare
  v_months integer;
begin
  if new.billing_type = 'fixed' then
    new.total_contract := coalesce(new.fixed_amount, 0);
  elsif new.billing_type = 'rate' then
    new.total_contract := coalesce(new.unit_rate, 0) * coalesce(new.quantity, 0);
  else -- 'monthly'
    if new.start_month is null or new.end_month is null then
      v_months := 1;
    else
      v_months := greatest(
        1,
        (extract(year from age(date_trunc('month', new.end_month), date_trunc('month', new.start_month))) * 12
         + extract(month from age(date_trunc('month', new.end_month), date_trunc('month', new.start_month))) + 1)::integer
      );
    end if;
    new.total_contract := coalesce(new.monthly_rate, 0) * v_months;
  end if;
  return new;
end;
$$;

create trigger trg_consultancy_total_contract
before insert or update on consultancy_engagements
for each row
execute function public.compute_consultancy_total_contract();

create policy "cons_eng_select" on consultancy_engagements for select
using ( institution_id = public.current_institution_id()
        and ( public.is_admin_or_staff() or public.is_finance()
              or instructor_id = auth.uid() ) );

create policy "cons_eng_insert" on consultancy_engagements for insert
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin_or_staff() or public.is_finance() ) );

create policy "cons_eng_update" on consultancy_engagements for update
using      ( institution_id = public.current_institution_id()
             and ( public.is_admin_or_staff() or public.is_finance() ) )
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin_or_staff() or public.is_finance() ) );

create policy "cons_eng_delete" on consultancy_engagements for delete
using ( institution_id = public.current_institution_id()
        and ( public.is_admin() or public.is_finance() ) );


create table consultancy_payments (
  id              uuid primary key default gen_random_uuid(),
  institution_id  uuid not null references institutions(id) on delete cascade,
  engagement_id   uuid not null references consultancy_engagements(id) on delete cascade,
  amount          numeric(12,2) not null check (amount > 0),
  method          payment_method not null default 'cash',
  note            text,
  recorded_by     uuid references profiles(id) on delete set null,
  paid_at         timestamptz not null default now()
);
create index idx_consultancy_payments_institution on consultancy_payments(institution_id);
create index idx_consultancy_payments_engagement on consultancy_payments(engagement_id);

alter table consultancy_payments enable row level security;

create policy "cons_pay_select" on consultancy_payments for select
using ( institution_id = public.current_institution_id()
        and ( public.is_admin_or_staff() or public.is_finance() ) );

create policy "cons_pay_insert" on consultancy_payments for insert
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin_or_staff() or public.is_finance() ) );

create policy "cons_pay_update" on consultancy_payments for update
using      ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) )
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) );

create policy "cons_pay_delete" on consultancy_payments for delete
using ( institution_id = public.current_institution_id()
        and ( public.is_admin() or public.is_finance() ) );
