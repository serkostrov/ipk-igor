-- Добавление отдела к стадиям разбора ТКП не должно падать,
-- если связанные лиды на стенде ещё не установлены.
-- Когда related_leads_foreign_department_ids есть, проверка чужого отдела сохраняется.

create or replace function public.deptcalc_add_department_to_stages(
  p_tkp_record_id text,
  p_department_id text,
  p_stage_ids text[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_tkp_bind jsonb := public.tkp_resolve_bindings();
  v_tkp_entity_id text := v_tkp_bind ->> 'entityId';
  v_dept_entity_id text := v_bind ->> 'entityId';
  v_departments_entity_id text := v_bind ->> 'departmentsEntityId';
  v_groups_field_id text;
  v_tkp public.entity_records%rowtype;
  v_department public.entity_records%rowtype;
  v_raw text;
  v_nodes jsonb;
  v_next jsonb := '[]'::jsonb;
  v_node jsonb;
  v_children jsonb;
  v_child jsonb;
  v_stage_id text;
  v_has_department boolean;
  v_added text[] := array[]::text[];
  v_foreign text[] := array[]::text[];
  v_department_id text := btrim(coalesce(p_department_id, ''));
  v_tkp_id text := btrim(coalesce(p_tkp_record_id, ''));
  v_stage_ids text[] := null;
  v_known_stages text[] := array[]::text[];
  v_wanted text;
begin
  if v_tkp_entity_id is null or v_dept_entity_id is null then
    raise exception 'Не настроены «Разбор ТКП» или «Расчёты отделов»';
  end if;
  if v_tkp_id = '' or v_department_id = '' then
    raise exception 'Выберите отдел';
  end if;
  if not public.deptcalc_viewer_may_add_department(v_viewer, v_dept_entity_id) then
    raise exception 'Недостаточно прав, чтобы добавить отдел';
  end if;

  if p_stage_ids is not null then
    select coalesce(array_agg(distinct btrim(stage_id)), array[]::text[])
      into v_stage_ids
    from unnest(p_stage_ids) as stage_id
    where btrim(coalesce(stage_id, '')) <> '';
    if cardinality(v_stage_ids) = 0 then
      raise exception 'Выберите стадии';
    end if;
  end if;

  select r.* into v_tkp
  from public.entity_records r
  where r.id = v_tkp_id and r.entity_id = v_tkp_entity_id;
  if v_tkp.id is null or not public.er_record_visible(v_viewer, v_tkp) then
    raise exception 'Разбор ТКП недоступен';
  end if;
  if public.deptcalc_tkp_is_frozen(v_tkp_entity_id, v_tkp.field_values) then
    raise exception 'Зафиксированную версию расчёта менять нельзя';
  end if;

  if v_departments_entity_id is not null then
    select r.* into v_department
    from public.entity_records r
    where r.id = v_department_id and r.entity_id = v_departments_entity_id;
    if v_department.id is null then
      raise exception 'Отдел не найден';
    end if;
  end if;

  if to_regprocedure('public.related_leads_foreign_department_ids(text)') is not null then
    v_foreign := coalesce(
      public.related_leads_foreign_department_ids(v_tkp_id),
      array[]::text[]
    );
  end if;
  if v_department_id = any (v_foreign) then
    raise exception 'Этот отдел считается в связанном лиде';
  end if;

  v_groups_field_id := public.deptcalc_tkp_groups_field_id(v_tkp_entity_id);
  if v_groups_field_id is null then
    raise exception 'На разборе ТКП нет поля «Стадия/отделы»';
  end if;

  v_raw := coalesce(v_tkp.field_values ->> v_groups_field_id, '');
  begin
    v_nodes := case
      when btrim(v_raw) = '' then '[]'::jsonb
      else v_raw::jsonb
    end;
  exception when others then
    v_nodes := '[]'::jsonb;
  end;
  if jsonb_typeof(v_nodes) <> 'array' or jsonb_array_length(v_nodes) = 0 then
    raise exception 'Сначала выберите стадии расчёта';
  end if;

  for v_node in
    select value from jsonb_array_elements(v_nodes)
  loop
    v_stage_id := btrim(coalesce(v_node ->> 'id', ''));
    if v_stage_id = '' then
      continue;
    end if;
    v_known_stages := array_append(v_known_stages, v_stage_id);
    v_children := case
      when jsonb_typeof(v_node -> 'children') = 'array' then v_node -> 'children'
      else '[]'::jsonb
    end;
    if v_stage_ids is null or v_stage_id = any (v_stage_ids) then
      v_has_department := false;
      for v_child in
        select value from jsonb_array_elements(v_children)
      loop
        if btrim(coalesce(v_child ->> 'id', '')) = v_department_id then
          v_has_department := true;
          exit;
        end if;
      end loop;
      if not v_has_department then
        v_children := v_children || jsonb_build_array(
          jsonb_build_object('id', v_department_id, 'children', '[]'::jsonb)
        );
        v_added := array_append(v_added, v_stage_id);
      end if;
    end if;
    v_next := v_next || jsonb_build_array(
      jsonb_build_object(
        'id', v_stage_id,
        'children', v_children
      )
    );
  end loop;

  if jsonb_array_length(v_next) = 0 then
    raise exception 'Сначала выберите стадии расчёта';
  end if;

  if v_stage_ids is not null then
    foreach v_wanted in array v_stage_ids
    loop
      if not (v_wanted = any (v_known_stages)) then
        raise exception 'Стадия не входит в расчёт';
      end if;
    end loop;
  end if;

  if cardinality(v_added) > 0 then
    update public.entity_records
    set field_values = jsonb_set(
      coalesce(field_values, '{}'::jsonb),
      array[v_groups_field_id],
      to_jsonb(v_next::text),
      true
    )
    where id = v_tkp_id;
  end if;

  return jsonb_build_object(
    'groupsValue', v_next::text,
    'addedStageIds', to_jsonb(v_added),
    'alreadyPresent', cardinality(v_added) = 0
  );
end;
$$;

revoke all on function public.deptcalc_add_department_to_stages(text, text, text[]) from public;
grant execute on function public.deptcalc_add_department_to_stages(text, text, text[]) to authenticated;
