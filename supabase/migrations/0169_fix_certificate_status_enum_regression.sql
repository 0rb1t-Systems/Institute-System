-- 0157 rewrote trg_require_settings_before_certificate and brought back the bug
-- fixed in 0066: coalesce(old.status, '') casts '' to the credential_status enum,
-- so writing an issued certificate fails with "invalid input value for enum".
-- Same rules as 0157; only the status comparison changes.

create or replace function public.trg_require_settings_before_certificate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enr_inst uuid;
begin
  if new.status is distinct from 'issued'::public.credential_status then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.status is not distinct from 'issued'::public.credential_status then
      return new;
    end if;
  end if;

  if not public.institution_settings_complete(new.institution_id) then
    raise exception 'INSTITUTION_SETTINGS_INCOMPLETE';
  end if;

  if new.enrollment_id is null then
    raise exception 'CERTIFICATE_ENROLLMENT_REQUIRED';
  end if;

  select institution_id into v_enr_inst
  from public.enrollments
  where id = new.enrollment_id;

  if v_enr_inst is null then
    raise exception 'ENROLLMENT_NOT_FOUND';
  end if;

  if v_enr_inst is distinct from new.institution_id then
    raise exception 'FORBIDDEN';
  end if;

  if tg_op = 'INSERT' and public.enrollment_has_issued_certificate(new.enrollment_id) then
    raise exception 'CERTIFICATE_ALREADY_ISSUED';
  end if;

  if not public.enrollment_grades_complete(new.enrollment_id) then
    raise exception 'GRADES_INCOMPLETE';
  end if;

  if not public.student_certificate_fee_cleared(new.enrollment_id) then
    raise exception 'CERTIFICATE_FEE_UNPAID';
  end if;

  return new;
end;
$$;
