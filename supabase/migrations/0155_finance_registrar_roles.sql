-- =====================================================================
--  0155_finance_registrar_roles.sql
--  Finance module upgrade — Qeyb 1: roolasha cusub
--
--  Ku dar laba rool oo cusub, additive oo keliya (staff lama xayirin):
--    'finance'   — shaqaale finance-ka oo dhan haysta (collections,
--                  consultancy, other income, expenses, payroll,
--                  finance reports/settlement/revenue).
--    'registrar' — Academic Registrar: akhris/qor records akhriska iyo
--                  diiwaangelinta ardayga, wax finance ah ma arko
--                  (certificate eligibility flag oo kaliya).
--
--  NOTE: ALTER TYPE ... ADD VALUE kuma shaqeyn karo isla transaction-ka
--  uu ku jiro isticmaalkeeda — sidaas darteed migration-kan waxa uu
--  kaliya KU DARAYAA qiimayaasha, isticmaalkooda (helper functions,
--  RLS) waxaa lagu sii raacayaa migration-ka xiga (0156+).
-- =====================================================================

alter type user_role add value if not exists 'finance';
alter type user_role add value if not exists 'registrar';
