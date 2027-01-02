-- Deleting a course or a class removes its associated records.
-- (Student and payment deletion already cascade.)
--
-- Removed with a class: enrollments, payments, instructor/affiliate settlements,
-- attendance, exams, results, assignments, gradebook entries.
-- Kept: certificates and transcripts already issued to students (they are only
-- detached from the deleted class).
-- Removed with a course: its classes, with everything listed above.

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

-- 3) Cascades bypass RLS, and only Admin may delete enrollments and payments.
--    So once students are enrolled, only Admin may delete the class or course.
create or replace function public.guard_cascading_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_has_students boolean;
begin
  -- service_role / maintenance jobs, and tenant removal by the platform
  if auth.uid() is null or public.is_super_admin() or public.is_admin() then
    return old;
  end if;

  if tg_table_name = 'classes' then
    v_has_students := exists (select 1 from public.enrollments e where e.class_id = old.id);
  else
    v_has_students := exists (
      select 1
      from public.enrollments e
      join public.classes c on c.id = e.class_id
      where c.course_id = old.id
    );
  end if;

  if v_has_students then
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
