-- Deleting a course or a class.
--
-- A class with NO money on it is removed with everything under it.
-- A class with payments or instructor earnings is ARCHIVED instead: it leaves
-- every class list, but payments, who paid and who did not, and the
-- instructor's approved earnings stay. The admin decides whether the
-- instructor keeps what was not yet withdrawn.
-- Certificates and transcripts already issued are always kept.
-- A course whose classes carry money cannot be deleted.
-- 1) Grades stay protected from a direct enrollment delete (0110), but the check
--    now runs at commit, so a class/student delete that removes the grades and
--    the enrollment together is allowed.
alter table public.gradebook_entries
  drop constraint if exists gradebook_entries_enrollment_id_fkey;

alter table public.gradebook_entries
  add constraint gradebook_entries_enrollment_id_fkey
  foreign key (enrollment_id) references public.enrollments(id)
  on delete no action
  deferrable initially deferred;

-- 2) A course takes its classes with it.
alter table public.classes
  drop constraint if exists classes_course_id_fkey;

alter table public.classes
  add constraint classes_course_id_fkey
  foreign key (course_id) references public.courses(id)
  on delete cascade;

-- 3) Archive marker
alter table public.classes
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by uuid references public.profiles(id) on delete set null;

create or replace function public.class_has_money(p_class_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
           select 1 from public.payments p
           join public.enrollments e on e.id = p.enrollment_id
           where e.class_id = p_class_id)
      or exists (
           select 1 from public.instructor_settlements s where s.class_id = p_class_id)
$$;

-- Direct deletes (also course cascades) can never destroy money records, and
-- only Admin may remove a class that has students (cascades bypass RLS).
create or replace function public.guard_cascading_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_has_students boolean;
  v_has_money boolean;
begin
  -- service_role / maintenance jobs, and tenant removal by the platform
  if auth.uid() is null or public.is_super_admin() then
    return old;
  end if;

  if tg_table_name = 'classes' then
    v_has_money := old.archived_at is not null or public.class_has_money(old.id);
    v_has_students := exists (select 1 from public.enrollments e where e.class_id = old.id);
  else
    v_has_money := exists (
      select 1 from public.classes c
      where c.course_id = old.id
        and (c.archived_at is not null or public.class_has_money(c.id)));
    v_has_students := exists (
      select 1
      from public.enrollments e
      join public.classes c on c.id = e.class_id
      where c.course_id = old.id);
  end if;

  if v_has_money then
    raise exception 'HAS_PAYMENT_RECORDS';
  end if;

  if v_has_students and not public.is_admin() then
    raise exception 'DELETE_REQUIRES_ADMIN' using errcode = '42501';
  end if;

  return old;
end;
$$;

drop trigger if exists trg_guard_class_delete on public.classes;
create trigger trg_guard_class_delete
  before delete on public.classes
  for each row execute function public.guard_cascading_delete();

drop trigger if exists trg_guard_course_delete on public.courses;
create trigger trg_guard_course_delete
  before delete on public.courses
  for each row execute function public.guard_cascading_delete();

-- An archived class earns nothing new, even if a late payment is recorded.
create or replace function public.trg_no_earnings_for_archived_class()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.classes c
             where c.id = new.class_id and c.archived_at is not null) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_no_earnings_for_archived_class on public.instructor_settlements;
create trigger trg_no_earnings_for_archived_class
  before insert on public.instructor_settlements
  for each row execute function public.trg_no_earnings_for_archived_class();

-- Nobody joins an archived class.
create or replace function public.trg_no_enrollment_in_archived_class()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.classes c
             where c.id = new.class_id and c.archived_at is not null)
     and new.status = 'active' then
    raise exception 'CLASS_DELETED';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_no_enrollment_in_archived_class on public.enrollments;
create trigger trg_no_enrollment_in_archived_class
  before insert or update of class_id, status on public.enrollments
  for each row execute function public.trg_no_enrollment_in_archived_class();

-- The one way the app deletes a class.
--   p_confirm_name     : the class name, typed again by the user
--   p_instructor_keeps : required when the class has instructor earnings.
--                        false = the instructor keeps only what was already paid out.
create or replace function public.delete_class(
  p_class_id uuid,
  p_confirm_name text,
  p_instructor_keeps boolean default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_class public.classes%rowtype;
  v_total numeric;
  v_must_keep numeric;
begin
  select * into v_class from public.classes where id = p_class_id for update;
  if not found
     or v_class.institution_id is distinct from public.current_institution_id()
     or not coalesce(public.is_admin_or_staff(), false)
     or v_class.archived_at is not null then
    raise exception 'NOT_ALLOWED';
  end if;

  if lower(trim(coalesce(p_confirm_name, ''))) <> lower(trim(v_class.name)) then
    raise exception 'CONFIRM_NAME_MISMATCH';
  end if;

  if not public.class_has_money(p_class_id) then
    delete from public.classes where id = p_class_id;  -- guarded by the trigger
    return 'deleted';
  end if;

  if not public.is_admin() then
    raise exception 'DELETE_REQUIRES_ADMIN' using errcode = '42501';
  end if;

  select coalesce(sum(amount), 0) into v_total
  from public.instructor_settlements
  where class_id = p_class_id;

  if v_total > 0 and p_instructor_keeps is null then
    raise exception 'INSTRUCTOR_DECISION_REQUIRED';
  end if;

  if v_total > 0 and not p_instructor_keeps then
    declare
      r record;
    begin
      for r in
        select instructor_id, sum(amount) as earned, max(created_at) as dated
        from public.instructor_settlements
        where class_id = p_class_id
        group by instructor_id
      loop
        perform 1 from public.profiles where id = r.instructor_id for update;

        -- what was already paid out cannot be taken back
        v_must_keep := least(r.earned, greatest(0, r.earned - greatest(0,
          public.instructor_available_balance(r.instructor_id) + coalesce((
            select sum(amount) from public.withdrawals
            where instructor_id = r.instructor_id and status::text = 'pending'), 0))));

        delete from public.instructor_settlements
        where class_id = p_class_id and instructor_id = r.instructor_id;

        if v_must_keep > 0 then
          insert into public.instructor_settlements
            (institution_id, instructor_id, payment_id, class_id, rate, amount, settlement_type, locked, created_at)
          values
            (v_class.institution_id, r.instructor_id, null, p_class_id, 0, v_must_keep, 'adjustment', true, r.dated);
        end if;

        if public.instructor_available_balance(r.instructor_id) < 0 then
          update public.withdrawals
          set status = 'rejected',
              processed_at = now(),
              processed_by = auth.uid(),
              note = trim(both from concat(coalesce(note, ''),
                     E'\n[Rejected: admin removed the earnings of a deleted class.]'))
          where instructor_id = r.instructor_id and status::text = 'pending';
        end if;

        insert into public.instructor_payment_transfer_log
          (institution_id, class_id, settlement_id, from_instructor_id, to_instructor_id, amount, status, reason)
        values
          (v_class.institution_id, p_class_id, null, r.instructor_id, null, v_must_keep, 'transferred',
           format('Class deleted: admin gave 0. Earned %s, already withdrawn part kept %s.', r.earned, v_must_keep));
      end loop;
    end;
  end if;

  if v_total > 0 and p_instructor_keeps then
    insert into public.instructor_payment_transfer_log
      (institution_id, class_id, settlement_id, from_instructor_id, to_instructor_id, amount, status, reason)
    select v_class.institution_id, p_class_id, null, s.instructor_id, null, sum(s.amount), 'transferred',
           'Class deleted: admin let the instructor keep the earnings.'
    from public.instructor_settlements s
    where s.class_id = p_class_id
    group by s.instructor_id;
  end if;

  -- freeze what the instructor keeps
  update public.instructor_settlements
  set locked = true,
      settlement_type = case when settlement_type = 'fixed_fee' then 'adjustment' else settlement_type end
  where class_id = p_class_id;

  update public.classes
  set archived_at = now(), archived_by = auth.uid(), status = 'inactive'
  where id = p_class_id;

  update public.enrollments
  set status = 'inactive'
  where class_id = p_class_id and status = 'active';

  return 'archived';
end;
$$;

revoke all on function public.delete_class(uuid, text, boolean) from public, anon;
grant execute on function public.delete_class(uuid, text, boolean) to authenticated;
revoke all on function public.class_has_money(uuid) from public, anon, authenticated;
-- 4) A plan without the transcripts/certificates add-on must not block deleting a
--    class, course or student that still has old certificates or transcripts.
create or replace function public.trg_require_transcripts_certificates_entitlement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new jsonb;
  v_old jsonb;
begin
  if tg_op = 'UPDATE' then
    v_new := to_jsonb(new);
    v_old := to_jsonb(old);
    -- the database detaching a row from a deleted class / enrollment
    if (v_new - array['class_id', 'enrollment_id', 'updated_at'])
         = (v_old - array['class_id', 'enrollment_id', 'updated_at'])
       and (v_new->>'class_id' is null or v_new->>'class_id' = v_old->>'class_id')
       and (v_new->>'enrollment_id' is null or v_new->>'enrollment_id' = v_old->>'enrollment_id')
    then
      return new;
    end if;
  elsif tg_op = 'DELETE' then
    v_old := to_jsonb(old);
    -- the parent row is already gone: this is a cascade
    if (v_old->>'student_id' is not null and not exists (
          select 1 from public.profiles where id = (v_old->>'student_id')::uuid))
       or (v_old->>'course_id' is not null and not exists (
          select 1 from public.courses where id = (v_old->>'course_id')::uuid))
    then
      return old;
    end if;
  end if;

  perform public.require_transcripts_certificates_entitlement();
  return coalesce(new, old);
end;
$$;
