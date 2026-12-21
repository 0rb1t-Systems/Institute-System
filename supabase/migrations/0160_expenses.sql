-- =====================================================================
--  0160_expenses.sql
--  Finance module upgrade — Expense register (rent/electricity/media/other)
--
--  Access (per brief's own matrix for this brand-new surface — nothing
--  pre-existing is taken from staff here, since the table is new):
--    Admin / Finance : full access to every category.
--    Staff           : may post + see their OWN media/other entries only
--                       (never rent/electricity, never other staff's rows,
--                       no edit after posting — matches "Staff can open
--                       individual authorized transactions but not finance
--                       reports or dashboard totals").
--  Recurring entries + edit history: is_recurring flag + expense_audit_log
--  populated by an AFTER UPDATE trigger.
-- =====================================================================

create type expense_category as enum ('rent', 'electricity', 'media', 'other');
create type expense_status as enum ('paid', 'due');

create table expenses (
  id              uuid primary key default gen_random_uuid(),
  institution_id  uuid not null references institutions(id) on delete cascade,
  category        expense_category not null,
  assigned_month  date not null,
  payee           text,
  amount          numeric(12,2) not null check (amount > 0),
  description     text,
  receipt_url     text,
  payment_date    date,
  status          expense_status not null default 'due',
  is_recurring    boolean not null default false,
  recorded_by     uuid references profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index idx_expenses_institution on expenses(institution_id);
create index idx_expenses_institution_month on expenses(institution_id, assigned_month);
create index idx_expenses_category on expenses(institution_id, category);

alter table expenses enable row level security;

create table expense_audit_log (
  id          uuid primary key default gen_random_uuid(),
  expense_id  uuid not null references expenses(id) on delete cascade,
  changed_by  uuid references profiles(id) on delete set null,
  changed_at  timestamptz not null default now(),
  field       text not null,
  old_value   text,
  new_value   text
);
create index idx_expense_audit_expense on expense_audit_log(expense_id);

alter table expense_audit_log enable row level security;

create or replace function public.touch_expense_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger trg_expenses_touch
before update on expenses
for each row
execute function public.touch_expense_updated_at();

create or replace function public.log_expense_edit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.amount is distinct from old.amount then
    insert into public.expense_audit_log (expense_id, changed_by, field, old_value, new_value)
    values (new.id, auth.uid(), 'amount', old.amount::text, new.amount::text);
  end if;
  if new.status is distinct from old.status then
    insert into public.expense_audit_log (expense_id, changed_by, field, old_value, new_value)
    values (new.id, auth.uid(), 'status', old.status::text, new.status::text);
  end if;
  if new.payment_date is distinct from old.payment_date then
    insert into public.expense_audit_log (expense_id, changed_by, field, old_value, new_value)
    values (new.id, auth.uid(), 'payment_date', old.payment_date::text, new.payment_date::text);
  end if;
  if new.assigned_month is distinct from old.assigned_month then
    insert into public.expense_audit_log (expense_id, changed_by, field, old_value, new_value)
    values (new.id, auth.uid(), 'assigned_month', old.assigned_month::text, new.assigned_month::text);
  end if;
  if new.description is distinct from old.description then
    insert into public.expense_audit_log (expense_id, changed_by, field, old_value, new_value)
    values (new.id, auth.uid(), 'description', old.description, new.description);
  end if;
  return new;
end;
$$;

create trigger trg_expenses_audit
after update on expenses
for each row
execute function public.log_expense_edit();


-- ---------------------------------------------------------------------
-- RLS: expenses
-- ---------------------------------------------------------------------
create policy "exp_select_admin_finance" on expenses for select
using ( institution_id = public.current_institution_id()
        and ( public.is_admin() or public.is_finance() ) );

create policy "exp_select_staff_own" on expenses for select
using ( institution_id = public.current_institution_id()
        and public.current_user_role() = 'staff'
        and category in ('media', 'other')
        and recorded_by = auth.uid() );

create policy "exp_insert_admin_finance" on expenses for insert
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) );

create policy "exp_insert_staff_media_other" on expenses for insert
with check ( institution_id = public.current_institution_id()
             and public.current_user_role() = 'staff'
             and category in ('media', 'other')
             and recorded_by = auth.uid() );

create policy "exp_update" on expenses for update
using      ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) )
with check ( institution_id = public.current_institution_id()
             and ( public.is_admin() or public.is_finance() ) );

create policy "exp_delete" on expenses for delete
using ( institution_id = public.current_institution_id()
        and ( public.is_admin() or public.is_finance() ) );


-- ---------------------------------------------------------------------
-- RLS: expense_audit_log — read-only, same visibility as the expense row
-- ---------------------------------------------------------------------
create policy "exp_audit_select" on expense_audit_log for select
using (
  exists (
    select 1 from public.expenses e
    where e.id = expense_audit_log.expense_id
      and e.institution_id = public.current_institution_id()
      and ( public.is_admin() or public.is_finance() )
  )
);
