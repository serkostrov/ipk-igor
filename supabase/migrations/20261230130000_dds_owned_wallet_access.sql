-- ДДС: вложенные справочники наследуют права родителя.
--
-- Кошельки живут вкладкой юрлица (`parentEntityId`), в меню их нет.
-- Клиентский ACL (`getEntityAccess`) в этом случае берёт чтение и scope
-- у юрлица. `dds_entity_allowed` / `dds_entity_scope` смотрели только
-- собственную строку роли: у ГД ЦИПК на «Кошельки» стоит read=false,
-- поэтому `dds_visible_wallets` отдавал пусто. В реестре платежей оставалась
-- строка юрлица из резерва заявки (кошелёк «—», остаток 0), без кошельков
-- второго доступного юрлица.
--
-- Решение: для сущности с родителем, не вынесенной в своё меню, права
-- действия и scope берутся у владельца ACL — как в `er_entity_access`.
-- Ограничение роли по юрлицам и уровень ДДС по-прежнему режут список.

create or replace function public.dds_acl_entity_id(p_entity text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id text := nullif(btrim(coalesce(p_entity, '')), '');
  v_parent text;
  v_menu text[] := public.er_menu_entity_ids();
  v_guard int := 0;
begin
  if v_id is null then
    return null;
  end if;

  loop
    v_guard := v_guard + 1;
    if v_guard > 8 then
      return v_id;
    end if;
    -- Своя строка меню — самостоятельные права, без наследования.
    if v_id = any (v_menu) then
      return v_id;
    end if;
    select nullif(btrim(coalesce(e.definition ->> 'parentEntityId', '')), '')
      into v_parent
    from public.entities e
    where e.id = v_id;
    if v_parent is null then
      return v_id;
    end if;
    v_id := v_parent;
  end loop;
end;
$$;

revoke all on function public.dds_acl_entity_id(text) from public, anon, authenticated;
grant execute on function public.dds_acl_entity_id(text) to service_role;

create or replace function public.dds_entity_allowed(
  p_ctx jsonb, p_entity text, p_action text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((p_ctx ->> 'allAccess')::boolean, false)
    or (p_ctx -> 'perms') -> 'entities' = '"*"'::jsonb
    or exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof((p_ctx -> 'perms') -> 'entities') = 'array'
          then (p_ctx -> 'perms') -> 'entities' else '[]'::jsonb end) e
      where e ->> 'entityId' = public.dds_acl_entity_id(p_entity)
        and coalesce((e ->> 'read')::boolean, false)
        and coalesce((e ->> p_action)::boolean, false));
$$;

create or replace function public.dds_entity_scope(
  p_all boolean, p_perms jsonb, p_entity text
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_all or p_entity is null then
      jsonb_build_object('scope', 'all', 'filter', null, 'ownFields', null)
    else coalesce((
      select jsonb_build_object(
        'scope', coalesce(e ->> 'scope', 'own'),
        'filter', case when (e ->> 'scope') = 'filter'
          then coalesce(e -> 'scopeFilter', '[]'::jsonb) else null end,
        'ownFields', case when coalesce(e ->> 'scope', 'own') = 'own'
          then e -> 'ownFieldIds' else null end)
      from jsonb_array_elements(
        case when jsonb_typeof(p_perms -> 'entities') = 'array'
          then p_perms -> 'entities' else '[]'::jsonb end) e
      where e ->> 'entityId' = public.dds_acl_entity_id(p_entity)
      limit 1
    ), jsonb_build_object('scope', 'own', 'filter', null, 'ownFields', null))
  end;
$$;
