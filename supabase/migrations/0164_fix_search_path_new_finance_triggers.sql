-- =====================================================================
--  0164_fix_search_path_new_finance_triggers.sql
--  Security advisor flagged compute_consultancy_total_contract() and
--  touch_expense_updated_at() (both from the finance module upgrade,
--  0158/0160) as having a mutable search_path. Pin it, matching the
--  convention every other SECURITY DEFINER function in this codebase
--  already follows.
-- =====================================================================

create or replace function public.compute_consultancy_total_contract()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_months integer;
begin
  if new.billing_type = 'fixed' then
    new.total_contract := coalesce(new.fixed_amount, 0);
  elsif new.billing_type = 'rate' then
    new.total_contract := coalesce(new.unit_rate, 0) * coalesce(new.quantity, 0);
  else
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

create or replace function public.touch_expense_updated_at()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
