-- =====================================================================
--  0156_finance_registrar_access.sql
--  Finance module upgrade — Qeyb 2: helper functions + RLS access
--  ee 'finance' iyo 'registrar' (roolasha lagu daray 0155).
--
--  Falsafadda: isticmaal ADDITIVE POLICIES oo keliya (ma taaban/ma
--  bedelayno xeerar jira). Postgres RLS: policies "permissive" oo isku
--  command/table ah waxay isku OR garaan si otomaatig ah, sidaas
--  darteed ku-darista policy cusub ma burinayso xeerarka hore ee
--  admin/staff/instructor/student/affiliate — Staff-ku wuxuu sii
--  haystaa 100% access-ka uu hadda leeyahay.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Helper functions
-- ---------------------------------------------------------------------
create or replace function public.is_finance()
returns boolean language sql stable security definer set search_path = public
as $$ select public.current_user_role() = 'finance' $$;

create or replace function public.is_admin_or_finance()
returns boolean language sql stable security definer set search_path = public
as $$ select public.current_user_role() in ('admin', 'finance') $$;

create or replace function public.is_registrar()
returns boolean language sql stable security definer set search_path = public
as $$ select public.current_user_role() = 'registrar' $$;


-- =====================================================================
-- FINANCE — additive access on existing finance tables
-- (collections/payments, instructor + affiliate settlements, withdrawals)
-- =====================================================================

-- payments: finance behaves like staff for collections, like admin for delete
create policy "pay_select_finance" on payments for select
using ( institution_id = public.current_institution_id() and public.is_finance() );

create policy "pay_insert_finance" on payments for insert
with check ( institution_id = public.current_institution_id() and public.is_finance() );

create policy "pay_update_finance" on payments for update
using      ( institution_id = public.current_institution_id() and public.is_finance() )
with check ( institution_id = public.current_institution_id() and public.is_finance() );

create policy "pay_delete_finance" on payments for delete
using ( institution_id = public.current_institution_id() and public.is_finance() );

-- instructor_settlements: finance sees/manages on par with admin
create policy "settle_select_finance" on instructor_settlements for select
using ( institution_id = public.current_institution_id() and public.is_finance() );

create policy "settle_insert_finance" on instructor_settlements for insert
with check ( institution_id = public.current_institution_id() and public.is_finance() );

create policy "settle_update_finance" on instructor_settlements for update
using      ( institution_id = public.current_institution_id() and public.is_finance() )
with check ( institution_id = public.current_institution_id() and public.is_finance() );

-- affiliate_settlements: SELECT only (insert/update/delete stay trigger/service-role only)
create policy "aff_settle_select_finance" on affiliate_settlements for select
using ( institution_id = public.current_institution_id() and public.is_finance() );

-- withdrawals: finance can view/process payouts (approve/reject/mark paid/delete),
-- same as admin; it does not request withdrawals on anyone's behalf.
create policy "wd_select_finance" on withdrawals for select
using ( institution_id = public.current_institution_id() and public.is_finance() );

create policy "wd_update_finance" on withdrawals for update
using      ( institution_id = public.current_institution_id() and public.is_finance() )
with check ( institution_id = public.current_institution_id() and public.is_finance() );

create policy "wd_delete_finance" on withdrawals for delete
using ( institution_id = public.current_institution_id() and public.is_finance() );


-- =====================================================================
-- REGISTRAR — additive, read/write parity with staff on ACADEMIC tables
-- only (students, enrollment, attendance, exams, grades, transcripts,
-- certificates). No access granted here to payments/settlements/
-- withdrawals/institution settings/user management — registrar stays
-- financially blind by omission (no policy = RLS default-deny).
-- =====================================================================

-- Academic catalog (read-only for registrar — set up by admin/staff)
create policy "cls_select_registrar" on classes for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "crs_select_registrar" on courses for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "dip_select_registrar" on diplomas for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "cc_select_registrar" on class_courses for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

-- Enrollments — registrar registers students into classes
create policy "enr_select_registrar" on enrollments for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "enr_insert_registrar" on enrollments for insert
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "enr_update_registrar" on enrollments for update
using      ( institution_id = public.current_institution_id() and public.is_registrar() )
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

-- Attendance
create policy "att_select_registrar" on attendance for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "att_insert_registrar" on attendance for insert
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "att_update_registrar" on attendance for update
using      ( institution_id = public.current_institution_id() and public.is_registrar() )
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

-- Exams, exam questions, exam results
create policy "exam_select_registrar" on exams for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "exam_insert_registrar" on exams for insert
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "exam_update_registrar" on exams for update
using      ( institution_id = public.current_institution_id() and public.is_registrar() )
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "eq_select_registrar" on exam_questions for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "er_select_registrar" on exam_results for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "er_insert_registrar" on exam_results for insert
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "er_update_registrar" on exam_results for update
using      ( institution_id = public.current_institution_id() and public.is_registrar() )
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

-- Assignments
create policy "asg_select_registrar" on assignments for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "asg_insert_registrar" on assignments for insert
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "asg_update_registrar" on assignments for update
using      ( institution_id = public.current_institution_id() and public.is_registrar() )
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

-- Gradebook
create policy "gb_select_registrar" on gradebook_entries for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "gb_insert_registrar" on gradebook_entries for insert
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "gb_update_registrar" on gradebook_entries for update
using      ( institution_id = public.current_institution_id() and public.is_registrar() )
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

-- Transcripts
create policy "tr_select_registrar" on transcripts for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "tr_insert_registrar" on transcripts for insert
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "tr_update_registrar" on transcripts for update
using      ( institution_id = public.current_institution_id() and public.is_registrar() )
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

-- Certificates (generation/printing) — fee + eligibility gate is enforced
-- in application logic / 0156_certificate_fee.sql, not here.
create policy "cert_select_registrar" on certificates for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "cert_insert_registrar" on certificates for insert
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

create policy "cert_update_registrar" on certificates for update
using      ( institution_id = public.current_institution_id() and public.is_registrar() )
with check ( institution_id = public.current_institution_id() and public.is_registrar() );

-- Registrar must be able to see student/instructor profile rows to do any
-- of the above (names on enrollments, grading, transcripts). profiles
-- already has a staff-visibility policy; add the registrar equivalent.
create policy "prof_select_registrar" on profiles for select
using ( institution_id = public.current_institution_id() and public.is_registrar() );
