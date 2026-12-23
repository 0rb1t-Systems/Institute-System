-- =====================================================================
--  0165_finance_module_fixes.sql
--  Finance module upgrade — Qeyb 3: fixes + dual-role affiliate + consultancy
--  instructor settlement.
--
--  1) Finance role was missing ANY select policy on `profiles` — this is
--     why Finance saw "Unknown" students/instructors everywhere (Cert fee
--     panel, Withdrawals payee, Consultancy instructor list). Additive
--     policy, same shape as prof_select_registrar.
--
--  2) Dual role: a `staff` or `registrar` account can be flagged
--     `is_affiliate = true` by an admin, so the SAME account keeps its
--     staff/registrar permissions but can also be picked as the referring
--     affiliate on registration and earn/withdraw affiliate commissions.
--     New helper public.is_affiliate_eligible(id) used everywhere the
--     system previously hard-checked role = 'affiliate'.
--
--  3) Consultancy engagements with an assigned instructor now settle an
--     "instructor fee" (extra pay) when a consultancy payment is recorded,
--     using the same per-instructor / institution default commission
--     rate already used for class tuition. New settlement_type
--     'consultancy', linked via a new consultancy_payment_id column
--     (payment_id stays NULL + unique, so it cannot collide with the
--     tuition-payment FK/unique constraint).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Finance can read profiles (students/instructors/affiliates) in its
--    own institution — same as registrar already can.
-- ---------------------------------------------------------------------
create policy "prof_select_finance" on profiles for select
using ( institution_id = public.current_institution_id() and public.is_finance() );


-- ---------------------------------------------------------------------
-- 2a) Dual-role affiliate column + helpers
-- ---------------------------------------------------------------------
alter table profiles
  add column if not exists is_affiliate boolean not null default false;

comment on column profiles.is_affiliate is
  'Admin-set flag: a staff/registrar account that ALSO earns/withdraws affiliate commissions, keeping its original role/permissions.';

create or replace function public.is_affiliate_eligible(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = p_id
      and status = 'approved'
      and (role = 'affiliate' or (coalesce(is_affiliate, false) and role in ('staff', 'registrar')))
  )
$$;

create or replace function public.current_user_is_affiliate_eligible()
returns boolean
language sql
stable
security definer
set search_path = public
as $$ select public.is_affiliate_eligible(auth.uid()) $$;


-- ---------------------------------------------------------------------
-- 2b) Replace the three hard role='affiliate' gates with is_affiliate_eligible
-- ---------------------------------------------------------------------

-- assign_student_affiliate: admin/staff attaches an affiliate to a student
create or replace function public.assign_student_affiliate(p_student_id uuid, p_affiliate_id uuid DEFAULT NULL::uuid)
 RETURNS profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_student public.profiles;
  v_caller_inst uuid;
  v_pay public.payments;
begin
  if auth.uid() is null then
    raise exception 'FORBIDDEN';
  end if;

  if not (public.is_admin_or_staff() or public.is_super_admin()) then
    raise exception 'FORBIDDEN';
  end if;

  select * into v_student
  from public.profiles
  where id = p_student_id
    and role = 'student'
  for update;

  if not found then
    raise exception 'STUDENT_NOT_FOUND';
  end if;

  if not public.is_super_admin() then
    v_caller_inst := public.current_institution_id();
    if v_caller_inst is null or v_caller_inst is distinct from v_student.institution_id then
      raise exception 'FORBIDDEN';
    end if;
  end if;

  if p_affiliate_id is not null then
    if not exists (
      select 1
      from public.profiles a
      where a.id = p_affiliate_id
        and a.institution_id = v_student.institution_id
    ) or not public.is_affiliate_eligible(p_affiliate_id) then
      raise exception 'INVALID_AFFILIATE';
    end if;
  end if;

  update public.profiles
  set affiliate_id = p_affiliate_id
  where id = p_student_id
  returning * into v_student;

  for v_pay in
    select p.*
    from public.payments p
    join public.enrollments e on e.id = p.enrollment_id
    where e.student_id = p_student_id
      and p.institution_id = v_student.institution_id
  loop
    perform public.create_settlement_on_payment_from_row(v_pay);
  end loop;

  return v_student;
end;
$function$;

-- create_settlement_on_payment_from_row: the live commission engine
create or replace function public.create_settlement_on_payment_from_row(new payments)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_class_id uuid;
  v_instructor_id uuid;
  v_rate numeric;
  v_model text;
  v_student_id uuid;
  v_affiliate_id uuid;
  v_aff_rate numeric;
  v_start date;
  v_end date;
begin
  if coalesce(new.is_registration_fee, false) = true
     or coalesce(new.is_certificate_fee, false) = true
     or coalesce(new.status, 'completed') <> 'completed'
     or coalesce(new.amount, 0) <= 0 then
    delete from public.instructor_settlements where payment_id = new.id;
    delete from public.affiliate_settlements where payment_id = new.id;
    return;
  end if;

  select c.id,
         c.instructor_id,
         coalesce(c.settlement_model, 'commission'),
         coalesce(
           ip.instructor_commission_rate,
           i.default_instructor_commission_rate,
           c.commission_rate,
           0
         ),
         e.student_id,
         c.start_month,
         c.end_month
    into v_class_id, v_instructor_id, v_model, v_rate, v_student_id, v_start, v_end
  from public.enrollments e
  join public.classes c on c.id = e.class_id
  join public.institutions i on i.id = c.institution_id
  left join public.profiles ip on ip.id = c.instructor_id
  where e.id = new.enrollment_id;

  if not public.payment_in_class_date_window(new.note, new.paid_at, v_start, v_end) then
    delete from public.instructor_settlements where payment_id = new.id;
    delete from public.affiliate_settlements where payment_id = new.id;
    return;
  end if;

  if coalesce(v_model, 'commission') = 'fixed_fee' then
    delete from public.instructor_settlements
    where payment_id = new.id
      and settlement_type = 'commission';
  elsif v_instructor_id is not null and v_rate > 0 then
    insert into public.instructor_settlements
      (institution_id, instructor_id, payment_id, class_id, rate, amount, settlement_type)
    values
      (new.institution_id, v_instructor_id, new.id, v_class_id, v_rate,
       round(new.amount * v_rate, 2), 'commission')
    on conflict (payment_id) do update
      set rate = excluded.rate,
          amount = excluded.amount,
          instructor_id = excluded.instructor_id,
          class_id = excluded.class_id,
          settlement_type = 'commission';
  else
    delete from public.instructor_settlements where payment_id = new.id;
  end if;

  select p.affiliate_id, coalesce(i.affiliate_commission_rate, 0)
    into v_affiliate_id, v_aff_rate
  from public.profiles p
  join public.institutions i on i.id = p.institution_id
  where p.id = v_student_id
    and p.institution_id = new.institution_id;

  if v_affiliate_id is not null
     and v_aff_rate > 0
     and exists (select 1 from public.profiles a where a.id = v_affiliate_id and a.institution_id = new.institution_id)
     and public.is_affiliate_eligible(v_affiliate_id)
  then
    insert into public.affiliate_settlements
      (institution_id, affiliate_id, payment_id, student_id, class_id, rate, amount)
    values
      (new.institution_id, v_affiliate_id, new.id, v_student_id, v_class_id, v_aff_rate,
       round(new.amount * v_aff_rate, 2))
    on conflict (payment_id) do update
      set rate = excluded.rate,
          amount = excluded.amount,
          affiliate_id = excluded.affiliate_id,
          student_id = excluded.student_id,
          class_id = excluded.class_id;
  else
    delete from public.affiliate_settlements where payment_id = new.id;
  end if;
end;
$function$;

-- submit_registration_inquiry: public self-registration with an affiliate referral code
create or replace function public.submit_registration_inquiry(p_subdomain text, p_full_name text, p_email text, p_phone text DEFAULT NULL::text, p_university text DEFAULT NULL::text, p_faculty text DEFAULT NULL::text, p_year_of_study text DEFAULT NULL::text, p_class_id uuid DEFAULT NULL::uuid, p_affiliate_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text, p_preferred_course_id uuid DEFAULT NULL::uuid, p_preferred_diploma_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_inst institutions%rowtype;
  v_aff profiles%rowtype;
  v_class classes%rowtype;
  v_id uuid;
  v_email text;
  v_phone text;
  v_month date := date_trunc('month', current_date)::date;
  v_restriction jsonb;
  v_restricted boolean;
  v_programs jsonb;
  v_pref_course uuid := p_preferred_course_id;
  v_pref_diploma uuid := p_preferred_diploma_id;
  v_class_id uuid := p_class_id;
  v_allowed boolean := false;
begin
  if p_subdomain is null or length(trim(p_subdomain)) < 1 then raise exception 'INVALID_SUBDOMAIN'; end if;
  if p_full_name is null or length(trim(p_full_name)) < 2 then raise exception 'INVALID_NAME'; end if;
  v_email := lower(trim(coalesce(p_email, '')));
  if v_email !~ '^[^@]+@[^@]+\.[^@]+$' then raise exception 'INVALID_EMAIL'; end if;

  v_phone := nullif(trim(coalesce(p_phone, '')), '');
  if v_phone is null then raise exception 'PHONE_REQUIRED'; end if;

  if v_pref_course is not null and v_pref_diploma is not null then raise exception 'INVALID_PROGRAM'; end if;

  select * into v_inst from public.institutions
  where lower(subdomain) = lower(trim(p_subdomain)) and coalesce(status, 'active') = 'active' limit 1;
  if not found then raise exception 'INSTITUTION_NOT_FOUND'; end if;

  if p_affiliate_id is not null then
    select * into v_aff from public.profiles
    where id = p_affiliate_id and institution_id = v_inst.id limit 1;
    if not found or not public.is_affiliate_eligible(p_affiliate_id) then raise exception 'INVALID_AFFILIATE'; end if;
  end if;

  v_restriction := public.registration_program_restriction(v_inst.id, p_affiliate_id);
  v_restricted := coalesce((v_restriction->>'restricted')::boolean, false);
  v_programs := coalesce(v_restriction->'programs', '[]'::jsonb);

  if v_pref_course is not null then
    if not exists (select 1 from public.courses co where co.id = v_pref_course and co.institution_id = v_inst.id) then
      raise exception 'INVALID_PROGRAM';
    end if;
    if v_restricted and not exists (
      select 1 from jsonb_array_elements(v_programs) p
      where p->>'program_type' = 'course' and (p->>'program_id')::uuid = v_pref_course
    ) then raise exception 'INVALID_PROGRAM'; end if;
    if v_class_id is null then
      select c.id into v_class_id from public.classes c
      where c.institution_id = v_inst.id and c.status = 'active' and c.program_type = 'course'
        and c.course_id = v_pref_course
        and (c.end_month is null or date_trunc('month', c.end_month)::date >= v_month)
      order by c.start_month desc nulls last, c.name limit 1;
    end if;
  end if;

  if v_pref_diploma is not null then
    if not exists (select 1 from public.diplomas d where d.id = v_pref_diploma and d.institution_id = v_inst.id) then
      raise exception 'INVALID_PROGRAM';
    end if;
    if v_restricted and not exists (
      select 1 from jsonb_array_elements(v_programs) p
      where p->>'program_type' = 'diploma' and (p->>'program_id')::uuid = v_pref_diploma
    ) then raise exception 'INVALID_PROGRAM'; end if;
    if v_class_id is null then
      select c.id into v_class_id from public.classes c
      where c.institution_id = v_inst.id and c.status = 'active' and c.program_type = 'diploma'
        and c.diploma_id = v_pref_diploma
        and (c.end_month is null or date_trunc('month', c.end_month)::date >= v_month)
      order by c.start_month desc nulls last, c.name limit 1;
    end if;
  end if;

  if v_class_id is not null then
    select * into v_class from public.classes
    where id = v_class_id and institution_id = v_inst.id and status = 'active'
      and (end_month is null or date_trunc('month', end_month)::date >= v_month) limit 1;
    if not found then raise exception 'INVALID_CLASS'; end if;
    if v_restricted then
      select exists (
        select 1 from jsonb_array_elements(v_programs) p
        where (p->>'program_type' = 'course' and v_class.program_type = 'course' and v_class.course_id = (p->>'program_id')::uuid)
           or (p->>'program_type' = 'diploma' and v_class.program_type = 'diploma' and v_class.diploma_id = (p->>'program_id')::uuid)
      ) into v_allowed;
      if not coalesce(v_allowed, false) then raise exception 'INVALID_CLASS'; end if;
    end if;
    if v_pref_course is null and v_pref_diploma is null then
      if v_class.program_type = 'course' then v_pref_course := v_class.course_id; else v_pref_diploma := v_class.diploma_id; end if;
    end if;
  end if;

  if exists (select 1 from public.profiles where institution_id = v_inst.id and lower(email) = v_email) then
    raise exception 'USER_ACCOUNT_EXISTS';
  end if;
  if exists (select 1 from public.registration_inquiries where institution_id = v_inst.id and lower(email) = v_email and status = 'pending') then
    raise exception 'DUPLICATE_INQUIRY';
  end if;
  if exists (select 1 from public.registration_inquiries where institution_id = v_inst.id and lower(email) = v_email and status = 'approved') then
    raise exception 'USER_ACCOUNT_EXISTS';
  end if;

  insert into public.registration_inquiries (
    institution_id, full_name, email, phone, university, faculty,
    year_of_study, class_id, affiliate_id, notes, preferred_course_id, preferred_diploma_id
  ) values (
    v_inst.id, trim(p_full_name), v_email,
    v_phone,
    nullif(trim(coalesce(p_university, '')), ''),
    nullif(trim(coalesce(p_faculty, '')), ''),
    nullif(trim(coalesce(p_year_of_study, '')), ''),
    v_class_id, p_affiliate_id, nullif(trim(coalesce(p_notes, '')), ''),
    v_pref_course, v_pref_diploma
  ) returning id into v_id;

  return jsonb_build_object('id', v_id, 'status', 'pending', 'institution_name', v_inst.name);
end;
$function$;


-- ---------------------------------------------------------------------
-- 2c) Withdrawals: a dual-role staff/registrar can request an affiliate
--     withdrawal on themselves, same as a dedicated affiliate account.
-- ---------------------------------------------------------------------
drop policy if exists "wd_insert" on withdrawals;
create policy "wd_insert" on withdrawals for insert
with check (
  institution_id = public.current_institution_id()
  and (
    public.is_admin()
    or (instructor_id = auth.uid() and affiliate_id is null and public.current_user_role() = 'instructor'::user_role)
    or (affiliate_id = auth.uid() and instructor_id is null and public.current_user_is_affiliate_eligible())
  )
);


-- ---------------------------------------------------------------------
-- 3) Consultancy engagements settle an instructor fee on payment
-- ---------------------------------------------------------------------
alter table instructor_settlements
  add column if not exists consultancy_payment_id uuid references consultancy_payments(id) on delete cascade;

create unique index if not exists instructor_settlements_consultancy_payment_id_key
  on instructor_settlements(consultancy_payment_id) where consultancy_payment_id is not null;

alter table instructor_settlements drop constraint if exists instructor_settlements_settlement_type_check;
alter table instructor_settlements add constraint instructor_settlements_settlement_type_check
  check (settlement_type in ('commission', 'fixed_fee', 'consultancy'));

create or replace function public.create_settlement_on_consultancy_payment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_instructor_id uuid;
  v_rate numeric;
begin
  select e.instructor_id into v_instructor_id
  from public.consultancy_engagements e
  where e.id = new.engagement_id;

  if v_instructor_id is null then
    return new;
  end if;

  select coalesce(p.instructor_commission_rate, i.default_instructor_commission_rate, 0)
    into v_rate
  from public.profiles p
  join public.institutions i on i.id = p.institution_id
  where p.id = v_instructor_id;

  if coalesce(v_rate, 0) <= 0 then
    return new;
  end if;

  insert into public.instructor_settlements
    (institution_id, instructor_id, consultancy_payment_id, rate, amount, settlement_type)
  values
    (new.institution_id, v_instructor_id, new.id, v_rate, round(new.amount * v_rate, 2), 'consultancy')
  on conflict (consultancy_payment_id) do nothing;

  return new;
end;
$$;

drop trigger if exists trg_consultancy_payment_settlement on consultancy_payments;
create trigger trg_consultancy_payment_settlement
after insert on consultancy_payments
for each row execute function public.create_settlement_on_consultancy_payment();
