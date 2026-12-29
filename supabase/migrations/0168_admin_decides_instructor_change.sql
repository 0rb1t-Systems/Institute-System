-- =====================================================================
--  0168_admin_decides_instructor_change.sql
--  Marka macallin laga saaro / loo dhiibo fasal, ADMIN ayaa go'aamiya:
--    1) Macallinka HORE: intee ayuu haysanayaa (dhammaan / ilaa bil /
--       xaddi gooni ah, xitaa 0).
--    2) Macallinka CUSUB: bishee ayuu commission-ku ka bilaabanayaa, iyo
--       lacag gooni ah haddii la rabo.
--  Lacagta aan la siin macallin waxay u hartaa institution-ka.
-- =====================================================================

-- locked = admin ayaa go'aamiyay; engine-ka commission-ka ma beddeli karo
alter table public.instructor_settlements
  add column if not exists locked boolean not null default false;

-- Commission-ku wuxuu khuseeyaa bilaha >= taariikhdan (null = dhammaan)
alter table public.classes
  add column if not exists instructor_earnings_from date;

-- ---------------------------------------------------------------------
-- Engine-ka: ha taaban safafka locked, hana abuurin wax ka horreeya "from"
-- (qaybta affiliate-ku waa sidii hore)
-- ---------------------------------------------------------------------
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
  v_from date;
  v_locked boolean;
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
         c.end_month,
         c.instructor_earnings_from
    into v_class_id, v_instructor_id, v_model, v_rate, v_student_id, v_start, v_end, v_from
  from public.enrollments e
  join public.classes c on c.id = e.class_id
  join public.institutions i on i.id = c.institution_id
  left join public.profiles ip on ip.id = c.instructor_id
  where e.id = new.enrollment_id;

  select s.locked into v_locked
  from public.instructor_settlements s
  where s.payment_id = new.id;
  v_locked := coalesce(v_locked, false);

  if not public.payment_in_class_date_window(new.note, new.paid_at, v_start, v_end) then
    delete from public.instructor_settlements where payment_id = new.id and not locked;
    delete from public.affiliate_settlements where payment_id = new.id;
    return;
  end if;

  if v_locked then
    -- Macallinka iyo rate-ka way go'an yihiin; kaliya xaddiga bixinta raac
    update public.instructor_settlements
    set amount = round(new.amount * rate, 2)
    where payment_id = new.id and rate > 0;
  elsif coalesce(v_model, 'commission') = 'fixed_fee' then
    delete from public.instructor_settlements
    where payment_id = new.id
      and settlement_type = 'commission';
  elsif v_instructor_id is not null and v_rate > 0
        and (v_from is null
             or public.payment_billing_month(new.note, new.paid_at) is null
             or public.payment_billing_month(new.note, new.paid_at) >= v_from) then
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

-- Fixed fee: ha tirtirin safafka locked
create or replace function public.sync_class_fixed_fee_settlement(p_class_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inst uuid;
  v_instructor uuid;
  v_model text;
  v_fee numeric;
begin
  select institution_id, instructor_id, settlement_model, coalesce(instructor_fixed_fee, 0)
    into v_inst, v_instructor, v_model, v_fee
  from public.classes
  where id = p_class_id;

  if v_inst is null then
    return;
  end if;

  delete from public.instructor_settlements
  where class_id = p_class_id
    and settlement_type = 'fixed_fee'
    and not locked;

  if v_model = 'fixed_fee' and v_instructor is not null and v_fee > 0 then
    insert into public.instructor_settlements
      (institution_id, instructor_id, payment_id, class_id, rate, amount, settlement_type)
    values
      (v_inst, v_instructor, null, p_class_id, 0, round(v_fee, 2), 'fixed_fee');
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Trigger-kii hore (wax walba u wareejin) wuu joogsanayaa marka admin-ku
-- isticmaalo change_class_instructor().
-- Haddii instructor_id lagu beddelo waddo kale: lacagtii horey loo helay
-- macallinkii hore ayay la joogtaa; admin-ka la'aantiis waxba ma guuraan.
-- ---------------------------------------------------------------------
create or replace function public.trg_classes_transfer_instructor_settlements()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.instructor_id is distinct from new.instructor_id
     and coalesce(current_setting('app.instructor_change', true), '') <> 'on'
  then
    update public.instructor_settlements
    set locked = true,
        settlement_type = case when settlement_type = 'fixed_fee' then 'adjustment' else settlement_type end
    where class_id = new.id
      and instructor_id is distinct from new.instructor_id;

    if new.instructor_id is not null then
      perform public.backfill_class_instructor_settlements(new.id);
    end if;
  end if;
  return new;
end;
$$;

-- Trigger-ka waa inuu ka horreeyaa fixed-fee sync (alphabetical: ..._sync_ < ..._transfer_),
-- sidaas darteed fixed_fee-ga macallinka hore halkan ku ilaali ka hor sync-ga.
create or replace function public.trg_classes_keep_fixed_fee()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.instructor_id is distinct from new.instructor_id then
    -- auth.uid() null = service role / SQL editor
    if auth.uid() is not null and not coalesce(public.is_admin(), false) then
      raise exception 'NOT_ALLOWED';
    end if;

    update public.instructor_settlements
    set locked = true, settlement_type = 'adjustment'
    where class_id = new.id
      and settlement_type = 'fixed_fee'
      and instructor_id is distinct from new.instructor_id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_classes_keep_fixed_fee on public.classes;
create trigger trg_classes_keep_fixed_fee
before update of instructor_id on public.classes
for each row execute function public.trg_classes_keep_fixed_fee();

-- ---------------------------------------------------------------------
-- PREVIEW: waxa admin-ku arkayo ka hor inta uusan go'aan gaarin
-- ---------------------------------------------------------------------
create or replace function public.preview_class_instructor_change(
  p_class_id uuid,
  p_new_instructor uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_class public.classes%rowtype;
  v_old jsonb := null;
  v_months jsonb;
  v_rate numeric := 0;
  v_total numeric;
  v_balance numeric;
begin
  select * into v_class from public.classes where id = p_class_id;
  if not found
     or v_class.institution_id is distinct from public.current_institution_id()
     or not coalesce(public.is_admin(), false) then
    raise exception 'NOT_ALLOWED';
  end if;

  if v_class.instructor_id is not null then
    select coalesce(sum(amount), 0) into v_total
    from public.instructor_settlements
    where class_id = p_class_id and instructor_id = v_class.instructor_id;

    v_balance := public.instructor_available_balance(v_class.instructor_id);

    select coalesce(jsonb_agg(jsonb_build_object('month', m, 'amount', a) order by m), '[]'::jsonb)
      into v_months
    from (
      select to_char(public.payment_billing_month(p.note, p.paid_at), 'YYYY-MM') as m,
             sum(s.amount) as a
      from public.instructor_settlements s
      join public.payments p on p.id = s.payment_id
      where s.class_id = p_class_id and s.instructor_id = v_class.instructor_id
      group by 1
    ) x;

    v_old := jsonb_build_object(
      'total', v_total,
      -- wixii horey loo siiyay lagama noqon karo
      'min_keep', greatest(0, v_total - greatest(0, v_balance + coalesce((
          select sum(amount) from public.withdrawals
          where instructor_id = v_class.instructor_id and status::text = 'pending'
        ), 0))),
      'months', v_months
    );
  end if;

  select coalesce(ip.instructor_commission_rate, i.default_instructor_commission_rate,
                  v_class.commission_rate, 0)
    into v_rate
  from public.institutions i
  left join public.profiles ip on ip.id = p_new_instructor and ip.institution_id = i.id
  where i.id = v_class.institution_id;

  -- Bixinada macallinka cusub heli karo (kuwa aan locked ahayn)
  -- held = hadda waxaa haysta macallinka hore (waxay ku xiran tahay go'aanka keep)
  select coalesce(jsonb_agg(jsonb_build_object('month', m, 'held', held, 'paid', paid, 'amount', a) order by m), '[]'::jsonb)
    into v_months
  from (
    select to_char(public.payment_billing_month(p.note, p.paid_at), 'YYYY-MM') as m,
           (s.instructor_id is not null and s.instructor_id is not distinct from v_class.instructor_id) as held,
           sum(p.amount) as paid,
           sum(round(p.amount * v_rate, 2)) as a
    from public.payments p
    join public.enrollments e on e.id = p.enrollment_id
    left join public.instructor_settlements s on s.payment_id = p.id
    where e.class_id = p_class_id
      and coalesce(p.status, 'completed') = 'completed'
      and coalesce(p.is_registration_fee, false) = false
      and coalesce(p.is_certificate_fee, false) = false
      and coalesce(p.amount, 0) > 0
      and coalesce(s.locked, false) = false
      and public.payment_in_class_date_window(p.note, p.paid_at, v_class.start_month, v_class.end_month)
    group by 1, 2
  ) y;

  return jsonb_build_object('old', v_old, 'rate', v_rate, 'months', v_months);
end;
$$;

-- ---------------------------------------------------------------------
-- BEDDELKA: hal transaction, admin kaliya
--   p_keep_mode : 'all' | 'until_month' | 'amount'   (macallinka hore)
--   p_new_from  : bisha macallinka cusub ka bilaabanayo (null = dhammaan)
--   p_bonus     : lacag gooni ah oo macallinka cusub loo qoro
-- ---------------------------------------------------------------------
create or replace function public.change_class_instructor(
  p_class_id uuid,
  p_new_instructor uuid,
  p_keep_mode text default 'all',
  p_keep_until date default null,
  p_keep_amount numeric default null,
  p_new_from date default null,
  p_bonus numeric default 0,
  p_settlement_model text default 'commission',
  p_fixed_fee numeric default 0
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_class public.classes%rowtype;
  v_old uuid;
  v_total numeric := 0;
  v_keep numeric := 0;
  v_model text;
  v_dated timestamptz;
begin
  select * into v_class from public.classes where id = p_class_id for update;
  if not found
     or v_class.institution_id is distinct from public.current_institution_id()
     or not coalesce(public.is_admin(), false) then
    raise exception 'NOT_ALLOWED';
  end if;

  v_old := v_class.instructor_id;
  if v_old is not distinct from p_new_instructor then
    raise exception 'INSTRUCTOR_UNCHANGED';
  end if;

  if p_new_instructor is not null and not exists (
    select 1 from public.profiles
    where id = p_new_instructor
      and institution_id = v_class.institution_id
      and role = 'instructor'
  ) then
    raise exception 'INVALID_INSTRUCTOR';
  end if;

  if coalesce(p_bonus, 0) < 0
     or 'NaN'::numeric in (coalesce(p_bonus, 0), coalesce(p_keep_amount, 0), coalesce(p_fixed_fee, 0)) then
    raise exception 'INVALID_AMOUNT';
  end if;

  if v_old is not null then
    perform 1 from public.profiles where id = v_old for update;

    select coalesce(sum(amount), 0), coalesce(max(created_at), now()) into v_total, v_dated
    from public.instructor_settlements
    where class_id = p_class_id and instructor_id = v_old;

    if p_keep_mode = 'all' then
      v_keep := v_total;
    elsif p_keep_mode = 'until_month' then
      if p_keep_until is null then
        raise exception 'MONTH_REQUIRED';
      end if;
      -- safafka aan bil lahayn (adjustment/fixed) wuu haysanayaa
      delete from public.instructor_settlements s
      using public.payments p
      where p.id = s.payment_id
        and s.class_id = p_class_id
        and s.instructor_id = v_old
        and public.payment_billing_month(p.note, p.paid_at) > date_trunc('month', p_keep_until)::date;
      select coalesce(sum(amount), 0) into v_keep
      from public.instructor_settlements
      where class_id = p_class_id and instructor_id = v_old;
    elsif p_keep_mode = 'amount' then
      if p_keep_amount is null or p_keep_amount < 0 then
        raise exception 'INVALID_AMOUNT';
      end if;
      v_keep := round(p_keep_amount, 2);
      delete from public.instructor_settlements
      where class_id = p_class_id and instructor_id = v_old;
      if v_keep > 0 then
        insert into public.instructor_settlements
          (institution_id, instructor_id, payment_id, class_id, rate, amount, settlement_type, locked, created_at)
        values
          (v_class.institution_id, v_old, null, p_class_id, 0, v_keep, 'adjustment', true, v_dated);
      end if;
    else
      raise exception 'INVALID_KEEP_MODE';
    end if;

    update public.instructor_settlements
    set locked = true,
        settlement_type = case when settlement_type = 'fixed_fee' then 'adjustment' else settlement_type end
    where class_id = p_class_id and instructor_id = v_old;

    -- Haddii balance-ku negative noqonayo, marka hore diid codsiyada pending
    if public.instructor_available_balance(v_old) < 0 then
      update public.withdrawals
      set status = 'rejected',
          processed_at = now(),
          processed_by = auth.uid(),
          note = trim(both from concat(coalesce(note, ''),
                 E'\n[Rejected: admin changed class earnings when the instructor was changed.]'))
      where instructor_id = v_old and status::text = 'pending';
    end if;

    -- Lacag horey loo bixiyay lagama noqon karo (exception = wax walba rollback)
    if v_keep < v_total and public.instructor_available_balance(v_old) < 0 then
      raise exception 'KEEP_BELOW_PAID_OUT';
    end if;

    insert into public.instructor_payment_transfer_log
      (institution_id, class_id, settlement_id, from_instructor_id, to_instructor_id, amount, status, reason)
    values
      (v_class.institution_id, p_class_id, null, v_old, p_new_instructor, v_keep, 'transferred',
       format('Admin decision: previous instructor keeps %s of %s earned on this class.', v_keep, v_total));
  end if;

  v_model := case when p_new_instructor is not null and p_settlement_model = 'fixed_fee'
                  then 'fixed_fee' else 'commission' end;

  perform set_config('app.instructor_change', 'on', true);

  update public.classes
  set instructor_id = p_new_instructor,
      settlement_model = v_model,
      instructor_fixed_fee = case when v_model = 'fixed_fee' then greatest(0, coalesce(p_fixed_fee, 0)) else 0 end,
      instructor_earnings_from = case when p_new_instructor is null then null
                                      else date_trunc('month', p_new_from)::date end
  where id = p_class_id;

  perform set_config('app.instructor_change', '', true);

  if p_new_instructor is not null then
    perform public.resync_class_instructor_settlements(p_class_id);

    if coalesce(p_bonus, 0) > 0 then
      insert into public.instructor_settlements
        (institution_id, instructor_id, payment_id, class_id, rate, amount, settlement_type, locked)
      values
        (v_class.institution_id, p_new_instructor, null, p_class_id, 0, round(p_bonus, 2), 'adjustment', true);
    end if;
  end if;
end;
$$;

revoke all on function public.preview_class_instructor_change(uuid, uuid) from public, anon;
grant execute on function public.preview_class_instructor_change(uuid, uuid) to authenticated;
revoke all on function public.change_class_instructor(uuid, uuid, text, date, numeric, date, numeric, text, numeric) from public, anon;
grant execute on function public.change_class_instructor(uuid, uuid, text, date, numeric, date, numeric, text, numeric) to authenticated;
revoke all on function public.trg_classes_keep_fixed_fee() from public, anon, authenticated;
revoke all on function public.trg_classes_transfer_instructor_settlements() from public, anon, authenticated;

-- Function-kii hore ee wax walba wareejiya lama isticmaalo; yaan cidi wici karin
revoke all on function public.transfer_class_instructor_settlements(uuid, uuid, uuid) from public, anon, authenticated;

-- AMAAN: function-nadan (security definer, hubin la'aan) anon xitaa wuu wici karay.
-- Trigger-yada kaliya ayaa isticmaala, markaa API-ga waa laga xirayaa.
revoke all on function public.backfill_class_instructor_settlements(uuid) from public, anon, authenticated;
revoke all on function public.resync_class_instructor_settlements(uuid) from public, anon, authenticated;
revoke all on function public.resync_instructor_settlements_for_profile(uuid) from public, anon, authenticated;
