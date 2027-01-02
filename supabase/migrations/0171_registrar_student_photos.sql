-- The Students page lets a Registrar edit a student, but no policy allowed the
-- profile update or the photo upload, so replacing a picture failed.
-- Scope: student profiles and their photos, in the registrar's own institution.

drop policy if exists "prof_update_registrar_students" on public.profiles;
create policy "prof_update_registrar_students" on public.profiles for update
using      ( institution_id = public.current_institution_id() and public.is_registrar() and role = 'student' )
with check ( institution_id = public.current_institution_id() and public.is_registrar() and role = 'student' );

drop policy if exists "avatars_insert_registrar" on storage.objects;
create policy "avatars_insert_registrar"
  on storage.objects for insert
  with check (
    bucket_id = 'avatars'
    and public.is_registrar()
    and (storage.foldername(name))[1] = public.current_institution_id()::text
    and exists (
      select 1 from public.profiles p
      where p.id::text = (storage.foldername(name))[2]
        and p.role = 'student'
        and p.institution_id = public.current_institution_id()
    )
  );
