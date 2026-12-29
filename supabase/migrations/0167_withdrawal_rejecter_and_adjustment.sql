-- =====================================================================
--  0167_withdrawal_rejecter_and_adjustment.sql
--  1) Record the NAME of whoever processed a withdrawal, so instructors can
--     see it without needing to read staff profiles.
--  2) Fill processed_by/processed_at from the session when a system path
--     (class reassignment auto-reject) leaves them empty. Without this,
--     0166 made those class changes fail.
--  3) Allow 'adjustment' settlement rows and correct one BRCE instructor
--     whose paid-out earnings were deleted by a class unassignment.
-- =====================================================================

alter table public.withdrawals
  add column if not exists processed_by_name text;

create or replace function public.require_withdrawal_processed_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status::text = 'pending' then
    new.processed_by_name := null;
    return new;
  end if;

  new.processed_by := coalesce(new.processed_by, auth.uid());
  new.processed_at := coalesce(new.processed_at, now());

  if new.processed_by is null then
    raise exception 'WITHDRAWAL_MISSING_AUDIT_FIELDS: processed_by and processed_at are required once status leaves pending';
  end if;

  select full_name into new.processed_by_name
  from public.profiles
  where id = new.processed_by;

  return new;
end;
$$;

revoke all on function public.require_withdrawal_processed_audit() from public, anon, authenticated;

update public.withdrawals w
set processed_by_name = p.full_name
from public.profiles p
where p.id = w.processed_by
  and w.status::text <> 'pending'
  and w.processed_by_name is null;

alter table public.instructor_settlements
  drop constraint if exists instructor_settlements_settlement_type_check;
alter table public.instructor_settlements
  add constraint instructor_settlements_settlement_type_check
  check (settlement_type in ('commission', 'fixed_fee', 'adjustment'));

-- One-off correction: +354.90 brings the balance from -194.40 to 160.50.
-- Dated at the last payout so it does not inflate December's monthly total.
insert into public.instructor_settlements
  (institution_id, instructor_id, payment_id, class_id, rate, amount, settlement_type, created_at)
select p.institution_id, p.id, null, null, 0, 354.90, 'adjustment', timestamptz '2026-11-29 18:00:00+00'
from public.profiles p
where p.id = 'fc01c567-7a73-41cd-8081-1aef63a7e0d4'
  and public.instructor_available_balance(p.id) = -194.40
  and not exists (
    select 1 from public.instructor_settlements s
    where s.instructor_id = p.id and s.settlement_type = 'adjustment'
  );
