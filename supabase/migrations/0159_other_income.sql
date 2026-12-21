-- =====================================================================
--  0159_other_income.sql
--  Finance module upgrade — Other income (misc receipts not tied to
--  student fees or consultancy): source, category, amount, date, ref.
-- =====================================================================

create table other_income (
  id                uuid primary key default gen_random_uuid(),
  institution_id    uuid not null references institutions(id) on delete cascade,
  source            text not null,
  category          text,
  amount            numeric(12,2) not null check (amount > 0),
  transaction_date  date not null default current_date,
  method            payment_method not null default 'cash',
  reference         text,
  description       text,
  recorded_by       uuid references profiles(id) on delete set null,
  created_at        timestamptz not null default now()
);
create index idx_other_income_institution on other_income(institution_id);
create index idx_other_income_institution_date on other_income(institution_id, transaction_date);

alter table other_income enable row level security;

create policy "oi_select" on other_income for select
using ( institution_id = public.current_institution_id()
        and ( public.is_admin_or_staff() or public.is_finance() ) );

create policy "oi_insert" on other_income for insert
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin_or_staff() or public.is_finance() ) );

create policy "oi_update" on other_income for update
using      ( institution_id = public.current_institution_id()
             and ( public.is_admin_or_staff() or public.is_finance() ) )
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin_or_staff() or public.is_finance() ) );

create policy "oi_delete" on other_income for delete
using ( institution_id = public.current_institution_id()
        and ( public.is_admin() or public.is_finance() ) );
