-- Статусы расчёта ГИПа: тот же контур, что у отделов.
-- «новый» при создании, «на утверждении ГИ» после заполнения ГИПа,
-- «утвержден» / «на доработке» по решению главного инженера.
-- Сущности, поля и варианты списка ищутся по именам, без литералов id.

do $$
declare
  v_dept_id text := public.deptcalc_resolve_bindings() ->> 'entityId';
  v_tkp_id text := public.tkp_resolve_bindings() ->> 'entityId';
  v_stage_field text := public.tkp_resolve_bindings() ->> 'stageFieldId';
  v_def jsonb;
  v_fields jsonb := '[]'::jsonb;
  v_field jsonb;
  v_status jsonb;
  v_status_id text;
  v_options jsonb;
  v_next_options jsonb := '[]'::jsonb;
  v_option jsonb;
  v_has_gi boolean := false;
  v_inserted boolean := false;
  v_next int;
  v_new_id text;
  v_await_gi_id text;
  v_rework_id text;
  v_approved_id text;
  v_row public.entity_records%rowtype;
  v_current text;
  v_known boolean;
  v_link text;
  v_tkp text;
  v_stage_name text;
  v_stage_norm text;
  v_target text;
  v_chief_outcome text;
begin
  if v_dept_id is null then
    return;
  end if;

  select definition into v_def
  from public.entities
  where id = v_dept_id
  for update;
  if v_def is null then
    return;
  end if;

  v_status := public.deptcalc_field_by_name(v_dept_id, 'Статус', 'list');
  if v_status is null then
    return;
  end if;
  v_status_id := v_status ->> 'id';
  v_options := coalesce(v_status -> 'listOptions', '[]'::jsonb);

  select exists (
    select 1
    from jsonb_array_elements(v_options) o
    where public.deptcalc_norm(o ->> 'name') = 'на утверждении ги'
  ) into v_has_gi;

  if not v_has_gi then
    for v_option in
      select o
      from jsonb_array_elements(v_options) with ordinality as t(o, n)
      order by n
    loop
      v_next_options := v_next_options || jsonb_build_array(v_option);
      if not v_inserted
         and public.deptcalc_norm(v_option ->> 'name') = 'на утверждении гипом' then
        v_next_options := v_next_options || jsonb_build_array(
          jsonb_build_object(
            'id', 'list-' || replace(gen_random_uuid()::text, '-', ''),
            'name', 'на утверждении ГИ',
            'color', '#3b82f6',
            'parentOptionId', null
          )
        );
        v_inserted := true;
      end if;
    end loop;
    if not v_inserted then
      v_next_options := v_next_options || jsonb_build_array(
        jsonb_build_object(
          'id', 'list-' || replace(gen_random_uuid()::text, '-', ''),
          'name', 'на утверждении ГИ',
          'color', '#3b82f6',
          'parentOptionId', null
        )
      );
    end if;

    for v_field in
      select f
      from jsonb_array_elements(coalesce(v_def -> 'fields', '[]'::jsonb)) with ordinality as t(f, n)
      order by n
    loop
      if v_field ->> 'id' = v_status_id then
        v_fields := v_fields || jsonb_build_array(
          v_field || jsonb_build_object('listOptions', v_next_options)
        );
      else
        v_fields := v_fields || jsonb_build_array(v_field);
      end if;
    end loop;

    v_def := jsonb_set(v_def, '{fields}', v_fields, true);
    v_next := coalesce((select published_version from public.entities where id = v_dept_id), 1) + 1;

    update public.entities
    set definition = v_def,
        published_version = v_next,
        updated_at = now()
    where id = v_dept_id;

    insert into public.entity_schema_versions (entity_id, version, definition, message)
    values (v_dept_id, v_next, v_def, 'Статус расчёта ГИПа: на утверждении ГИ')
    on conflict (entity_id, version) do nothing;
  end if;

  v_new_id := public.deptcalc_status_option_id('новый');
  v_await_gi_id := public.deptcalc_status_option_id('на утверждении ГИ');
  v_rework_id := public.deptcalc_status_option_id('на доработке');
  v_approved_id := public.deptcalc_status_option_id('утвержден');
  if v_new_id is null then
    return;
  end if;

  v_status := public.deptcalc_field_by_name(v_dept_id, 'Статус', 'list');
  v_options := coalesce(v_status -> 'listOptions', '[]'::jsonb);

  for v_row in
    select *
    from public.entity_records r
    where r.entity_id = v_dept_id
      and public.deptcalc_calc_is_gip(r)
  loop
    v_current := nullif(btrim(coalesce(v_row.field_values ->> v_status_id, '')), '');
    v_known := false;
    if v_current is not null then
      select exists (
        select 1
        from jsonb_array_elements(v_options) o
        where o ->> 'id' = v_current
      ) into v_known;
    end if;
    if v_known then
      continue;
    end if;

    v_tkp := null;
    for v_link in
      select jsonb_array_elements_text(
        coalesce(public.deptcalc_resolve_bindings() -> 'parentLinkFieldIds', '[]'::jsonb)
      )
    loop
      v_tkp := (public.er_relation_ids(v_row.field_values ->> v_link))[1];
      if v_tkp is not null
         and v_tkp_id is not null
         and exists (
           select 1
           from public.entity_records t
           where t.id = v_tkp
             and t.entity_id = v_tkp_id
         ) then
        exit;
      end if;
      v_tkp := null;
    end loop;

    v_stage_name := null;
    if v_tkp is not null and v_stage_field is not null then
      select o ->> 'name' into v_stage_name
      from public.entity_records t
      join public.entities e on e.id = t.entity_id
      cross join jsonb_array_elements(e.definition -> 'fields') f
      cross join jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
      where t.id = v_tkp
        and f ->> 'id' = v_stage_field
        and o ->> 'id' = any (public.er_relation_ids(t.field_values ->> v_stage_field))
      limit 1;
    end if;
    v_stage_norm := public.deptcalc_norm(coalesce(v_stage_name, ''));

    v_target := v_new_id;
    if v_stage_norm = 'на согласовании ги' and v_await_gi_id is not null then
      v_target := v_await_gi_id;
    elsif v_stage_norm in (
      'цена ткп',
      'на согласовании гипа',
      'на согласовании рко',
      'на согласовании гд',
      'готово к отправке заказчику',
      'отправлено заказчику',
      'согласовано заказчиком',
      'отказ заказчика'
    ) and v_approved_id is not null then
      v_target := v_approved_id;
    elsif v_stage_norm = 'на заполнении гипа' and v_rework_id is not null and v_tkp is not null then
      v_chief_outcome := null;
      select public.deptcalc_norm(o ->> 'label') into v_chief_outcome
      from public.automation_tasks task
      join public.automation_task_templates tmpl on tmpl.id = task.template_id
      cross join jsonb_array_elements(coalesce(tmpl.outcomes, '[]'::jsonb)) o
      where task.record_id = v_tkp
        and task.status = 'completed'
        and public.deptcalc_norm(tmpl.name) like '%согласовать итоговый расчет%'
        and o ->> 'id' = task.outcome_id
      order by task.completed_at desc nulls last, task.updated_at desc
      limit 1;
      if v_chief_outcome = 'не согласовано' then
        v_target := v_rework_id;
      end if;
    end if;

    update public.entity_records
    set field_values = coalesce(field_values, '{}'::jsonb) || jsonb_build_object(v_status_id, v_target),
        updated_at = now()
    where id = v_row.id;
  end loop;
end $$;

notify pgrst, 'reload schema';
