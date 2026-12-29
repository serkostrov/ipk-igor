-- Align kernel create with browser insert defaults that UI create still applies:
--   * «Разбор ТКП» starts at «Создано» (`tkp_analysis_create_defaults`)
--   * a new «Встреча» starts as «Запланирована»
-- Names are resolved from entities.definition; no literal entity/field/option ids.

create or replace function public.meeting_is_def(p_def jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_def is not null
    and public.er_norm_name_e(p_def ->> 'name') = 'встреча'
    and public.er_norm_name_e(coalesce(p_def ->> 'namePlural', '')) = 'встречи';
$$;

create or replace function public.meeting_create_defaults(
  p_entity_id text,
  p_values jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_entity_id);
  v_values jsonb := coalesce(p_values, '{}'::jsonb);
  v_status jsonb;
  v_options jsonb;
  v_planned text;
  v_current text;
begin
  if not coalesce(public.meeting_is_def(v_def), false) then
    return v_values;
  end if;

  select f into v_status
  from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
  where f ->> 'type' = 'list'
    and public.er_norm_name_e(public.er_field_display_name(f)) = 'статус'
  order by n
  limit 1;
  if v_status is null then
    return v_values;
  end if;

  v_options := public.er_resolve_list_options(v_status);
  select o ->> 'id' into v_planned
  from jsonb_array_elements(v_options) with ordinality as t(o, n)
  where public.er_norm_name_e(o ->> 'name') = 'запланирована'
  order by n
  limit 1;
  if v_planned is null then
    return v_values;
  end if;

  v_current := coalesce((public.er_relation_ids(v_values ->> (v_status ->> 'id')))[1], '');
  if v_current <> '' then
    return v_values;
  end if;
  return v_values || jsonb_build_object(v_status ->> 'id', v_planned);
end;
$$;

revoke all on function public.meeting_is_def(jsonb) from public, anon;
revoke all on function public.meeting_create_defaults(text, jsonb) from public, anon, authenticated;

create or replace function public.er_record_create_internal(
  p_viewer jsonb,
  p_entity_id text,
  p_values jsonb,
  p_options jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_opts jsonb := coalesce(p_options, '{}'::jsonb);
  v_vals jsonb := coalesce(p_values, '{}'::jsonb);
  v_def jsonb;
  v_pub_ver int := 1;
  v_is_admin boolean := coalesce((p_viewer ->> 'isAdmin')::boolean, false);
  v_task_allowed boolean;
  v_k text;
  v_v jsonb;
  v_field jsonb;
  v_ftype text;
  v_clean jsonb := '{}'::jsonb;
  v_final jsonb;
  v_id text;
  v_created_by text;
begin
  if p_entity_id is null or btrim(p_entity_id) = '' then
    raise exception 'p_entity_id is required'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;
  if jsonb_typeof(v_vals) <> 'object' then
    raise exception 'p_values must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;
  if jsonb_typeof(v_opts) <> 'object' then
    raise exception 'p_options must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  select e.definition, coalesce(e.published_version, 1)
  into v_def, v_pub_ver
  from public.entities e
  where e.id = p_entity_id
  limit 1;

  if v_def is null then
    raise exception 'Entity not found: %', p_entity_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;

  v_task_allowed := public.er_is_task_form_write_allowed(p_viewer, p_entity_id, null, v_opts);

  if not v_task_allowed and not public.er_entity_may(p_viewer, p_entity_id, 'create') then
    raise exception 'Insufficient permissions to create record'
      using errcode = 'P0001', detail = 'er_forbidden';
  end if;

  for v_k, v_v in select key, value from jsonb_each(v_vals) loop
    if jsonb_typeof(v_v) = 'null' then
      continue;
    end if;

    if left(v_k, 2) <> '__' then
      v_field := public.er_field_def(v_def, v_k);
      if v_field is not null then
        v_ftype := coalesce(v_field ->> 'type', '');
        if public.er_is_computed_field_type(v_ftype)
           and not public.er_is_manual_input_enabled(v_field)
           and btrim(coalesce(v_v #>> '{}', '')) <> '' then
          raise exception 'Cannot write computed field: %', v_k
            using errcode = 'P0001', detail = 'er_validation';
        end if;
        if not v_is_admin and not v_task_allowed
           and btrim(coalesce(v_v #>> '{}', '')) <> ''
           and not public.er_field_may(p_viewer, p_entity_id, v_k, 'edit') then
          raise exception 'Insufficient permissions to edit field: %', v_k
            using errcode = 'P0001', detail = 'er_forbidden';
        end if;
      end if;
    end if;

    v_clean := v_clean || jsonb_build_object(v_k, to_jsonb(coalesce(v_v #>> '{}', '')));
  end loop;

  v_final := public.er_record_apply_create_defaults(p_viewer, p_entity_id, v_clean);
  if to_regprocedure('public.tkp_analysis_create_defaults(text,jsonb)') is not null then
    v_final := public.tkp_analysis_create_defaults(p_entity_id, v_final);
  end if;
  v_final := public.meeting_create_defaults(p_entity_id, v_final);
  v_id := coalesce(nullif(btrim(coalesce(v_opts ->> 'id', '')), ''), 'record-' || gen_random_uuid()::text);
  v_created_by := nullif(btrim(coalesce(p_viewer ->> 'authUserId', '')), '');

  insert into public.entity_records (
    id, entity_id, field_values, auth_user_id, created_by, schema_version, created_at, updated_at
  )
  values (
    v_id, p_entity_id, v_final, null, v_created_by, v_pub_ver, now(), now()
  );

  return public.er_record_get_internal(p_viewer, v_id, '{}'::jsonb);
end;
$$;
