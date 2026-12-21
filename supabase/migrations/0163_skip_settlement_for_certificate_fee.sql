-- =====================================================================
--  0163_skip_settlement_for_certificate_fee.sql
--  Certificate-fee payments (is_certificate_fee = true, added in 0157)
--  must NOT generate instructor/affiliate commission — same treatment
--  as registration-fee payments already get in
--  create_settlement_on_payment_from_row (0151).
-- =====================================================================

create or replace function public.create_settlement_on_payment_from_row(new public.payments)
returns void
language plpgsql
security definer
set search_path = public
as $$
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

  -- Delayed / shortened class: no instructor or affiliate commission outside window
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
     and exists (
       select 1 from public.profiles a
       where a.id = v_affiliate_id
         and a.institution_id = new.institution_id
         and a.role = 'affiliate'
         and a.status = 'approved'
     )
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
$$;
