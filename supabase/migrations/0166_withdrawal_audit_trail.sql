-- =====================================================================
--  0166_withdrawal_audit_trail.sql
--
--  Requires every withdrawal row that is not 'pending' (approved /
--  rejected / paid) to carry who processed it and when. Closes the gap
--  where a status change could be written (e.g. a direct DB edit) with
--  processed_by/processed_at left blank, leaving no audit trail of who
--  made the decision.
--
--  This only validates new INSERTs/UPDATEs going forward — it does not
--  rewrite any existing historical row.
-- =====================================================================

create or replace function public.require_withdrawal_processed_audit()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status <> 'pending' and (new.processed_by is null or new.processed_at is null) then
    raise exception 'WITHDRAWAL_MISSING_AUDIT_FIELDS: processed_by and processed_at are required once status leaves pending';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_withdrawal_audit_trail on withdrawals;
create trigger trg_withdrawal_audit_trail
before insert or update on withdrawals
for each row execute function public.require_withdrawal_processed_audit();
