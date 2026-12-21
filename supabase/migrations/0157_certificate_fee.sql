-- =====================================================================
--  0157_certificate_fee.sql
--  Finance module upgrade — Certificate fee (program-level: diploma/course)
--
--  - certificate_fee_amount on diplomas + courses (0 = disabled, like
--    registration_fee_amount already works on institutions).
--  - payments.is_certificate_fee + payments.certificate_program_id,
--    same lightweight-flag pattern as is_registration_fee.
--  - student_certificate_fee_cleared(): resolves enrollment -> class ->
--    diploma/course -> fee amount, true when 0/disabled or a completed
--    certificate-fee payment exists for that program.
--  - Certificate issuance trigger (trg_require_settings_before_certificate,
--    from 0060/0065) now ALSO requires the fee to be cleared, in addition
--    to the existing grades-complete check.
-- =====================================================================

alter table diplomas
  add column if not exists certificate_fee_amount numeric(12,2) not null default 0
  check (certificate_fee_amount >= 0);

alter table courses
  add column if not exists certificate_fee_amount numeric(12,2) not null default 0
  check (certificate_fee_amount >= 0);

alter table payments
  add column if not exists is_certificate_fee boolean not null default false;

alter table payments
  add column if not exists certificate_program_id uuid;
-- No FK: certificate_program_id may point at either diplomas.id or
-- courses.id depending on the class's program_type (same ambiguity the
-- classes table already has between course_id/diploma_id).

create index if not exists idx_payments_certificate_program
  on payments(certificate_program_id) where is_certificate_fee;


-- ---------------------------------------------------------------------
-- certificate_fee_amount for a given class (resolved from its program)
-- ---------------------------------------------------------------------
create or replace function public.class_certificate_fee_amount(p_class_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select d.certificate_fee_amount from public.classes c
       join public.diplomas d on d.id = c.diploma_id
      where c.id = p_class_id),
    (select co.certificate_fee_amount from public.classes c
       join public.courses co on co.id = c.course_id
      where c.id = p_class_id),
    0
  )
$$;

-- ---------------------------------------------------------------------
-- certificate_program_id for a given class (the diploma or course id
-- the fee is charged against)
-- ---------------------------------------------------------------------
create or replace function public.class_certificate_program_id(p_class_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select c.diploma_id from public.classes c where c.id = p_class_id and c.diploma_id is not null),
    (select c.course_id  from public.classes c where c.id = p_class_id and c.course_id  is not null)
  )
$$;

-- ---------------------------------------------------------------------
-- Has this enrollment's certificate fee been cleared?
-- ---------------------------------------------------------------------
create or replace function public.student_certificate_fee_cleared(p_enrollment_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_class_id uuid;
  v_student_id uuid;
  v_fee numeric;
  v_program_id uuid;
begin
  if p_enrollment_id is null then
    return false;
  end if;

  select class_id, student_id into v_class_id, v_student_id
  from public.enrollments
  where id = p_enrollment_id;

  if v_class_id is null then
    return false;
  end if;

  v_fee := public.class_certificate_fee_amount(v_class_id);
  if coalesce(v_fee, 0) <= 0 then
    return true; -- fee disabled for this program
  end if;

  v_program_id := public.class_certificate_program_id(v_class_id);

  return exists (
    select 1
    from public.payments p
    where p.enrollment_id = p_enrollment_id
      and coalesce(p.is_certificate_fee, false) = true
      and coalesce(p.status, 'completed') = 'completed'
      and p.certificate_program_id is not distinct from v_program_id
      and p.amount >= v_fee
  );
end;
$$;

revoke all on function public.student_certificate_fee_cleared(uuid) from public, anon;
grant execute on function public.student_certificate_fee_cleared(uuid) to authenticated, service_role;

comment on function public.student_certificate_fee_cleared(uuid) is
  'True when the enrollment''s program certificate_fee_amount is 0/disabled, or a completed certificate-fee payment covering it exists.';


-- ---------------------------------------------------------------------
-- Extend the certificate-issuance gate: grades complete AND fee cleared.
-- ---------------------------------------------------------------------
create or replace function public.trg_require_settings_before_certificate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enr_inst uuid;
begin
  if new.status = 'issued'
     and (tg_op = 'INSERT' or coalesce(old.status, '') is distinct from 'issued') then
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
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- Reflect the fee requirement in the eligibility RPCs the UI reads
-- (CertificateReport.tsx / mockup "Eligibility" column).
-- ---------------------------------------------------------------------
create or replace function public.check_enrollment_certificate_eligibility(p_enrollment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_enr public.enrollments%rowtype;
  v_caller_inst uuid := public.current_institution_id();
  v_class_finished boolean;
  v_grades_complete boolean;
  v_fully_paid boolean;
  v_fee_cleared boolean;
  v_already boolean;
  v_reasons text[] := array[]::text[];
  v_eligible boolean;
begin
  if p_enrollment_id is null then
    return jsonb_build_object(
      'eligible', false,
      'reasons', jsonb_build_array('ENROLLMENT_REQUIRED')
    );
  end if;

  select * into v_enr from public.enrollments where id = p_enrollment_id;
  if not found then
    return jsonb_build_object(
      'eligible', false,
      'reasons', jsonb_build_array('ENROLLMENT_NOT_FOUND')
    );
  end if;

  if v_caller_inst is not null
     and v_enr.institution_id is distinct from v_caller_inst
     and not public.is_super_admin() then
    raise exception 'FORBIDDEN';
  end if;

  if not (
    public.is_admin_or_staff()
    or public.is_finance()
    or public.is_registrar()
    or public.is_super_admin()
    or public.is_class_instructor(v_enr.class_id)
  ) then
    raise exception 'FORBIDDEN';
  end if;

  v_class_finished := public.enrollment_class_is_finished(p_enrollment_id);
  v_fully_paid := public.enrollment_is_fully_paid(p_enrollment_id);
  v_grades_complete := public.enrollment_grades_complete(p_enrollment_id);
  v_fee_cleared := public.student_certificate_fee_cleared(p_enrollment_id);
  v_already := public.enrollment_has_issued_certificate(p_enrollment_id);

  if v_already then
    v_reasons := array_append(v_reasons, 'CERTIFICATE_ALREADY_ISSUED');
  end if;
  if not v_grades_complete then
    v_reasons := array_append(v_reasons, 'GRADES_INCOMPLETE');
  end if;
  if not v_fee_cleared then
    v_reasons := array_append(v_reasons, 'CERTIFICATE_FEE_UNPAID');
  end if;

  v_eligible := (not v_already) and v_grades_complete and v_fee_cleared;

  return jsonb_build_object(
    'eligible', v_eligible,
    'enrollment_id', p_enrollment_id,
    'student_id', v_enr.student_id,
    'class_id', v_enr.class_id,
    'class_finished', v_class_finished,
    'grades_complete', v_grades_complete,
    'fully_paid', v_fully_paid,
    'fee_cleared', v_fee_cleared,
    'already_issued', v_already,
    'reasons', to_jsonb(v_reasons)
  );
end;
$$;

create or replace function public.list_certificate_eligible_enrollments(
  p_class_id uuid default null,
  p_student_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_inst uuid := public.current_institution_id();
  v_rows jsonb;
begin
  if v_inst is null then
    raise exception 'FORBIDDEN';
  end if;

  if not (public.is_admin_or_staff() or public.is_finance() or public.is_registrar() or public.is_super_admin()) then
    raise exception 'FORBIDDEN';
  end if;

  select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.enrolled_at desc), '[]'::jsonb)
  into v_rows
  from (
    select
      e.id as enrollment_id,
      e.student_id,
      e.class_id,
      e.enrolled_at,
      public.enrollment_class_is_finished(e.id) as class_finished,
      public.enrollment_grades_complete(e.id) as grades_complete,
      public.enrollment_is_fully_paid(e.id) as fully_paid,
      public.class_certificate_fee_amount(e.class_id) as certificate_fee_amount,
      public.student_certificate_fee_cleared(e.id) as fee_cleared,
      public.enrollment_has_issued_certificate(e.id) as already_issued,
      (
        (not public.enrollment_has_issued_certificate(e.id))
        and public.enrollment_grades_complete(e.id)
        and public.student_certificate_fee_cleared(e.id)
      ) as eligible
    from public.enrollments e
    where e.institution_id = v_inst
      and (p_class_id is null or e.class_id = p_class_id)
      and (p_student_id is null or e.student_id = p_student_id)
  ) x;

  return v_rows;
end;
$$;

-- ---------------------------------------------------------------------
-- Finance can set/edit certificate_fee_amount on diplomas/courses too
-- (dip_update/crs_update from 0004 already cover admin/staff).
-- ---------------------------------------------------------------------
create policy "dip_update_finance" on diplomas for update
using      ( institution_id = public.current_institution_id() and public.is_finance() )
with check ( institution_id = public.current_institution_id() and public.is_finance() );

create policy "crs_update_finance" on courses for update
using      ( institution_id = public.current_institution_id() and public.is_finance() )
with check ( institution_id = public.current_institution_id() and public.is_finance() );
