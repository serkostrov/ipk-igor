-- ГИП согласовывает расчёт отдела кнопкой «Принять» / «На доработку».
-- Клиент пишет только поле «Статус» строки расчёта. У роли ГИП на проде
-- нет update на «Расчеты отделов», а задание согласования висит на разборе
-- ТКП и в config не содержит сущность расчёта — er_record_patch отвечает
-- «Insufficient permissions to update record».
-- Разрешаем запись формы задания только для той строки расчёта, которая
-- указана в маркере открытого задания «Согласовать расчет отдела».
-- Сущности и поля берутся из deptcalc_resolve_bindings(), без литералов id.

create or replace function public.deptcalc_approval_may_write_calc(
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb;
  v_calc public.entity_records%rowtype;
  v_ids text[];
  v_link text;
  v_tkp_ids text[] := array[]::text[];
  v_marker text;
begin
  if p_viewer is null
     or nullif(btrim(coalesce(p_entity_id, '')), '') is null
     or nullif(btrim(coalesce(p_record_id, '')), '') is null then
    return false;
  end if;

  v_bind := public.deptcalc_resolve_bindings();
  if v_bind ->> 'entityId' is null or p_entity_id is distinct from v_bind ->> 'entityId' then
    return false;
  end if;

  select * into v_calc
  from public.entity_records r
  where r.id = p_record_id
    and r.entity_id = p_entity_id;
  if v_calc.id is null then
    return false;
  end if;

  v_ids := public.er_viewer_identity_ids(p_viewer);
  if cardinality(v_ids) = 0 then
    return false;
  end if;

  for v_link in
    select jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  loop
    v_tkp_ids := v_tkp_ids || public.er_relation_ids(v_calc.field_values ->> v_link);
  end loop;
  if cardinality(v_tkp_ids) = 0 then
    return false;
  end if;

  v_marker := '[dept-calc:' || p_record_id || ']';
  return exists (
    select 1
    from public.automation_tasks t
    where t.status = 'pending'
      and t.assignee_user_id = any (v_ids)
      and t.record_id = any (v_tkp_ids)
      and public.deptcalc_norm(t.name) like '%согласовать расчет отдела%'
      and position(v_marker in coalesce(t.description, '')) > 0
  );
end;
$$;

create or replace function public.er_is_task_form_write_allowed(
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_options jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_task_id text := nullif(btrim(coalesce(p_options ->> 'taskId', '')), '');
  v_flag boolean := coalesce((p_options ->> 'taskFormWrite')::boolean, false);
  v_ids text[];
begin
  if v_task_id is null and not v_flag then
    return false;
  end if;
  if p_viewer is null or jsonb_typeof(p_viewer -> 'role') <> 'object' then
    return false;
  end if;
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;

  v_ids := public.er_viewer_identity_ids(p_viewer);
  if cardinality(v_ids) = 0 then
    return false;
  end if;

  if v_task_id is not null then
    return exists (
      select 1
      from public.automation_tasks t
      where t.id = v_task_id
        and t.status = 'pending'
        and (t.assignee_user_id is null or t.assignee_user_id = any(v_ids))
    );
  end if;

  if public.deptcalc_approval_may_write_calc(p_viewer, p_entity_id, p_record_id) then
    return true;
  end if;

  return exists (
    select 1
    from public.automation_tasks t
    where t.status = 'pending'
      and t.assignee_user_id = any(v_ids)
      and (
        (p_record_id is not null and t.record_id = p_record_id and t.entity_id = p_entity_id)
        or t.entity_id = p_entity_id
        or coalesce(t.config::text, '') like '%' || p_entity_id || '%'
      )
  );
end;
$$;

do $$
begin
  revoke all on function public.deptcalc_approval_may_write_calc(jsonb, text, text) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.deptcalc_approval_may_write_calc(jsonb, text, text) from anon';
  end if;
end $$;

notify pgrst, 'reload schema';
