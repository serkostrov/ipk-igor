-- Уровень ДДС роли: незаданный уровень — уровень 1.
--
-- Раньше роль без `ddsLevel` «не участвовала в уровнях» и видела всё. На
-- практике это означало, что роль, которой уровень забыли назначить, видела
-- сейфы, кошельки и операции любых уровней (случай Татьяны: уровень 1, но
-- сейфы видны). Теперь незаданный уровень приравнен к уровню 1.
--
-- Роли с полным доступом это не касается: сисадмин (по id) и роли с правами
-- без ограничений (`permissions` отсутствует или `entities = «*»`) по-прежнему
-- возвращают null — «без ограничений». Роль с явным уровнем 1/2/3 — как
-- задано. Тем самым null из этой функции означает только «полный доступ», и
-- все null-ветки вызывающих (dds_shown_safes, dds_wallet_open_to, фильтры
-- dds_registry_rows, стражи dds_caller_level) продолжают работать как раньше —
-- но только для полнодоступных ролей.
--
-- Решение 1/20 из DDS_LEVELS_PLAN.md («роль без уровня видит всё») заменено
-- этим правилом — согласовано с заказчиком через менеджера (случай Татьяны).
--
-- Restates dds_role_level (20261207200000) whole; grants stay as they are.
create or replace function public.dds_role_level(p_role_id text)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select case
    -- Полный доступ (сисадмин, права без ограничений по сущностям):
    -- уровневые ограничения не применяются, как раньше.
    when p_role_id = 'role-system-admin'
      or v_perms is null
      or v_perms -> 'entities' = '"*"'::jsonb
      then null
    -- Роль без уровня — уровень 1.
    when v_level in ('1', '2', '3') then v_level::int
    else 1
  end
  from (
    select
      public.pts_role_permissions(
        coalesce(
          (select ad.value from public.app_documents ad where ad.key = 'roles'),
          '{}'::jsonb),
        p_role_id) as v_perms,
      public.pts_role_permissions(
        coalesce(
          (select ad.value from public.app_documents ad where ad.key = 'roles'),
          '{}'::jsonb),
        p_role_id) ->> 'ddsLevel' as v_level
  ) s;
$$;
