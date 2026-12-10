-- Codex -> CRM: create requests in the «Разработчикам» section dynamically
-- without hardcoded entity/field/option UUIDs.
begin;

-- Resolve the «Разработчикам» entity from private.codex_settings.devRequest.entityId
-- if configured, otherwise by its entity name in public.entities.
create or replace function private.codex_dev_request_entity()
returns public.entities
language sql stable set search_path = ''
as $$
  select e.*
  from public.entities e
  where e.id = nullif(btrim(private.codex_config() #>> '{devRequest,entityId}'), '')
     or (
       nullif(btrim(private.codex_config() #>> '{devRequest,entityId}'), '') is null
       and (
         lower(btrim(coalesce(e.definition ->> 'name', ''))) = 'разработчикам'
         or lower(btrim(coalesce(e.definition ->> 'namePlural', ''))) = 'разработчикам'
       )
     )
  order by e.created_at asc nulls last, e.id
  limit 1;
$$;

create or replace function private.codex_dev_request_grant(
  p_permissions jsonb, p_entity_id text, p_action text
)
returns jsonb
language sql immutable set search_path = ''
as $$
  select case
    when p_permissions is null
      or coalesce(p_permissions -> 'legalEntityIds', '[]'::jsonb) <> '[]'::jsonb
      or not private.codex_crm_menu(p_permissions, p_entity_id) then null
    when p_permissions ->> 'entities' = '*' then '{"scope":"all","fields":"*","tabs":"*"}'::jsonb
    else (
      select entry || jsonb_build_object('scope', coalesce(entry ->> 'scope', 'own'))
      from jsonb_array_elements(
        case when jsonb_typeof(p_permissions -> 'entities') = 'array'
          then p_permissions -> 'entities' else '[]'::jsonb end
      ) entry
      where entry ->> 'entityId' = p_entity_id
        and entry -> 'read' = 'true'::jsonb
        and entry -> p_action = 'true'::jsonb
        and coalesce(entry ->> 'scope', 'own') in ('all', 'own')
      limit 1
    )
  end;
$$;

create or replace function private.codex_resolve_list_option(p_field jsonb, p_input text)
returns text
language sql immutable set search_path = ''
as $$
  select o ->> 'id'
  from jsonb_array_elements(coalesce(p_field -> 'listOptions', '[]'::jsonb)) o
  where o ->> 'id' = btrim(coalesce(p_input, ''))
     or lower(btrim(coalesce(o ->> 'name', ''))) = lower(btrim(coalesce(p_input, '')))
  limit 1;
$$;

-- Returns live create-form fields and list options of «Разработчикам».
create or replace function public.codex_dev_request_form(p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_permissions jsonb;
  v_entity public.entities;
  v_read_grant jsonb;
  v_create_grant jsonb;
  v_computed text[] := array['formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours', 'file'];
begin
  perform private.codex_require(p_token);
  v_permissions := private.codex_crm_permissions();
  v_entity := private.codex_dev_request_entity();
  if v_entity.id is null then
    raise exception 'Раздел «Разработчикам» не найден в CRM' using errcode = '22023';
  end if;

  v_read_grant := private.codex_dev_request_grant(v_permissions, v_entity.id, 'read');
  v_create_grant := private.codex_dev_request_grant(v_permissions, v_entity.id, 'create');
  if v_read_grant is null and v_create_grant is null then
    raise exception 'Раздел «Разработчикам» недоступен для этой роли' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'entityId', v_entity.id,
    'section', v_entity.id,
    'label', coalesce(
      nullif(btrim(v_entity.definition ->> 'namePlural'), ''),
      nullif(btrim(v_entity.definition ->> 'name'), ''),
      v_entity.id
    ),
    'canCreate', v_create_grant is not null,
    'fields', coalesce((
      select jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object(
          'id', f ->> 'id',
          'name', f ->> 'name',
          'type', f ->> 'type',
          'required', coalesce(f -> 'required' = 'true'::jsonb, false),
          'default', case
            when f #>> '{defaultValue,kind}' = 'currentUser' then to_jsonb('currentUser'::text)
            when f #>> '{defaultValue,kind}' = 'today' then to_jsonb('today'::text)
            when f #>> '{defaultValue,kind}' = 'now' then to_jsonb('now'::text)
            when f #>> '{defaultValue,kind}' = 'value'
              and jsonb_typeof(f #> '{defaultValue,value}') = 'string'
              then private.codex_field_value(v_entity.definition, f ->> 'id', f #>> '{defaultValue,value}')
            else null
          end,
          'options', case
            when f ->> 'type' = 'list' then (
              select coalesce(jsonb_agg(o ->> 'name' order by opt_ord), '[]'::jsonb)
              from jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) with ordinality as opts(o, opt_ord)
            )
            else null
          end
        ))
        order by ord
      )
      from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as fields(f, ord)
      where (f -> 'showOnCreate' = 'true'::jsonb or f -> 'required' = 'true'::jsonb)
        and not (f ->> 'type' = any(v_computed))
        and coalesce(f -> 'visibilityConditions', '[]'::jsonb) in ('[]'::jsonb, 'null'::jsonb)
        and private.codex_crm_field_visible(coalesce(v_create_grant, v_read_grant), f)
    ), '[]'::jsonb)
  );
end;
$$;

-- Creates a new request in «Разработчикам» using entity defaults + validated input.
create or replace function public.codex_create_dev_request(
  p_token text,
  p_request_id uuid,
  p_title text,
  p_description text,
  p_area text default null,
  p_problem_type text default null,
  p_fields jsonb default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_permissions jsonb := private.codex_crm_permissions();
  v_entity public.entities := private.codex_dev_request_entity();
  v_grant jsonb;
  v_replay jsonb;
  v_now timestamp := now() at time zone 'Europe/Moscow';
  v_profile text;
  v_values jsonb := '{}'::jsonb;
  v_field jsonb;
  v_default jsonb;
  v_title_id text;
  v_desc_field jsonb;
  v_problem_field jsonb;
  v_area_field jsonb;
  v_opt_id text;
  v_opt_names text;
  v_kv record;
  v_target jsonb;
  v_raw_val text;
  v_multi_ids text[];
  v_item text;
  v_missing text;
  v_record_id text;
  v_record public.entity_records;
  v_status_id text;
  v_result jsonb;
  v_computed text[] := array['formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours', 'file'];
begin
  if v_entity.id is null then
    raise exception 'Раздел «Разработчикам» не найден в CRM' using errcode = '22023';
  end if;

  v_grant := private.codex_dev_request_grant(v_permissions, v_entity.id, 'create');
  if v_grant is null then
    raise exception 'У вашей роли нет права создавать обращения в «Разработчикам»' using errcode = '42501';
  end if;

  if p_request_id is null then
    raise exception 'Нужен идентификатор запроса (UUID)' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_replay := private.codex_replay(p_request_id, v_user, 'dev_request_create');
  if v_replay is not null then
    return v_replay;
  end if;

  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 300 then
    raise exception 'Название обращения: от 1 до 300 символов' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_description, ''))) not between 1 and 10000 then
    raise exception 'Описание обращения: от 1 до 10000 символов' using errcode = '22023';
  end if;
  if p_fields is not null and jsonb_typeof(p_fields) <> 'object' then
    raise exception 'Поле fields должно быть объектом' using errcode = '22023';
  end if;

  v_profile := private.codex_profile_id(v_user);

  -- 1. Apply configured field defaults (status, currentUser author, default problem type, dates).
  for v_field in select f from jsonb_array_elements(v_entity.definition -> 'fields') f loop
    v_default := v_field -> 'defaultValue';
    continue when jsonb_typeof(v_default) is distinct from 'object'
      or (v_field ->> 'type' = any(v_computed) and v_field -> 'allowManualInput' is distinct from 'true'::jsonb);
    case v_default ->> 'kind'
      when 'value' then
        if jsonb_typeof(v_default -> 'value') = 'string' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', v_default ->> 'value');
        end if;
      when 'today' then
        if v_field ->> 'type' = 'datetime' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', to_char(v_now, 'YYYY-MM-DD'));
        end if;
      when 'now' then
        if v_field ->> 'type' = 'datetime' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', to_char(v_now, 'YYYY-MM-DD"T"HH24:MI'));
        end if;
      when 'currentUser' then
        if v_field ->> 'type' = 'relation' and v_profile is not null then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', v_profile);
        end if;
      else
        null;
    end case;
  end loop;

  -- 2. Resolve core fields dynamically from entity definition.
  v_title_id := public.pts_name_field(v_entity.id);
  if v_title_id is null then
    raise exception 'У раздела «Разработчикам» не найдено поле названия' using errcode = '22023';
  end if;
  if v_grant ->> 'fields' <> '*'
    and v_grant #> array['fields', v_title_id, 'edit'] is distinct from 'true'::jsonb then
    raise exception 'У вашей роли нет права заполнять поле названия' using errcode = '42501';
  end if;
  v_values := v_values || jsonb_build_object(v_title_id, btrim(p_title));

  select f into v_desc_field
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as fields(f, ord)
  where f ->> 'type' = 'textarea'
  order by (case when f -> 'showOnCreate' = 'true'::jsonb then 0 else 1 end), ord
  limit 1;
  if v_desc_field is null then
    raise exception 'У раздела «Разработчикам» не найдено текстовое поле описания' using errcode = '22023';
  end if;
  if v_grant ->> 'fields' <> '*'
    and v_grant #> array['fields', v_desc_field ->> 'id', 'edit'] is distinct from 'true'::jsonb then
    raise exception 'У вашей роли нет права заполнять поле «%»', v_desc_field ->> 'name' using errcode = '42501';
  end if;
  v_values := v_values || jsonb_build_object(v_desc_field ->> 'id', btrim(p_description));

  -- Locate problem-type list field (prefers showOnCreate list with «тип» in name or a default value).
  select f into v_problem_field
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as fields(f, ord)
  where f ->> 'type' = 'list'
    and f -> 'showOnCreate' = 'true'::jsonb
    and f ->> 'id' is distinct from (v_entity.definition ->> 'headerFieldId')
  order by
    (case when lower(coalesce(f ->> 'name', '')) like '%тип%' then 0 else 1 end),
    (case when jsonb_typeof(f -> 'defaultValue') = 'object' then 0 else 1 end),
    ord
  limit 1;

  -- Locate area / target entity list field (showOnCreate list other than problem-type & status).
  select f into v_area_field
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as fields(f, ord)
  where f ->> 'type' = 'list'
    and f -> 'showOnCreate' = 'true'::jsonb
    and f ->> 'id' is distinct from (v_entity.definition ->> 'headerFieldId')
    and f ->> 'id' is distinct from (v_problem_field ->> 'id')
  order by
    (case when lower(coalesce(f ->> 'name', '')) like '%сущност%'
            or lower(coalesce(f ->> 'name', '')) like '%раздел%' then 0 else 1 end),
    ord
  limit 1;

  if nullif(btrim(coalesce(p_problem_type, '')), '') is not null then
    if v_problem_field is null then
      raise exception 'В форме «Разработчикам» не найдено поле типа проблемы' using errcode = '22023';
    end if;
    if v_grant ->> 'fields' <> '*'
      and v_grant #> array['fields', v_problem_field ->> 'id', 'edit'] is distinct from 'true'::jsonb then
      raise exception 'У вашей роли нет права заполнять поле «%»', v_problem_field ->> 'name' using errcode = '42501';
    end if;
    v_opt_id := private.codex_resolve_list_option(v_problem_field, p_problem_type);
    if v_opt_id is null then
      select string_agg(o ->> 'name', ', ' order by ord) into v_opt_names
      from jsonb_array_elements(coalesce(v_problem_field -> 'listOptions', '[]'::jsonb)) with ordinality as opts(o, ord);
      raise exception 'Неизвестный вариант «%» для поля «%». Доступные: %',
        p_problem_type, v_problem_field ->> 'name', coalesce(v_opt_names, '—') using errcode = '22023';
    end if;
    v_values := v_values || jsonb_build_object(v_problem_field ->> 'id', v_opt_id);
  end if;

  if nullif(btrim(coalesce(p_area, '')), '') is not null then
    if v_area_field is null then
      raise exception 'В форме «Разработчикам» не найдено поле раздела/сущности' using errcode = '22023';
    end if;
    if v_grant ->> 'fields' <> '*'
      and v_grant #> array['fields', v_area_field ->> 'id', 'edit'] is distinct from 'true'::jsonb then
      raise exception 'У вашей роли нет права заполнять поле «%»', v_area_field ->> 'name' using errcode = '42501';
    end if;
    v_opt_id := private.codex_resolve_list_option(v_area_field, p_area);
    if v_opt_id is null then
      select string_agg(o ->> 'name', ', ' order by ord) into v_opt_names
      from jsonb_array_elements(coalesce(v_area_field -> 'listOptions', '[]'::jsonb)) with ordinality as opts(o, ord);
      raise exception 'Неизвестный вариант «%» для поля «%». Доступные: %',
        p_area, v_area_field ->> 'name', coalesce(v_opt_names, '—') using errcode = '22023';
    end if;
    v_values := v_values || jsonb_build_object(v_area_field ->> 'id', v_opt_id);
  end if;

  -- 3. Apply optional extra create-form fields by ID or exact field name.
  if p_fields is not null then
    for v_kv in select key, value from jsonb_each(p_fields) loop
      select f into v_target
      from jsonb_array_elements(v_entity.definition -> 'fields') f
      where (f ->> 'id' = v_kv.key or lower(btrim(coalesce(f ->> 'name', ''))) = lower(btrim(v_kv.key)))
        and (f -> 'showOnCreate' = 'true'::jsonb or f -> 'required' = 'true'::jsonb)
        and not (f ->> 'type' = any(v_computed))
      limit 1;
      if v_target is null then
        raise exception 'Поле «%» недоступно в форме создания обращения', v_kv.key using errcode = '22023';
      end if;
      if v_grant ->> 'fields' <> '*'
        and v_grant #> array['fields', v_target ->> 'id', 'edit'] is distinct from 'true'::jsonb then
        raise exception 'У вашей роли нет права заполнять поле «%»', v_target ->> 'name' using errcode = '42501';
      end if;

      if v_kv.value is null or v_kv.value = 'null'::jsonb then
        continue;
      end if;

      case v_target ->> 'type'
        when 'list' then
          if v_target -> 'listMultiple' = 'true'::jsonb and jsonb_typeof(v_kv.value) = 'array' then
            v_multi_ids := '{}';
            for v_item in select jsonb_array_elements_text(v_kv.value) loop
              v_opt_id := private.codex_resolve_list_option(v_target, v_item);
              if v_opt_id is null then
                raise exception 'Неизвестный вариант «%» для поля «%»', v_item, v_target ->> 'name' using errcode = '22023';
              end if;
              v_multi_ids := array_append(v_multi_ids, v_opt_id);
            end loop;
            v_values := v_values || jsonb_build_object(v_target ->> 'id', to_jsonb(v_multi_ids)::text);
          else
            v_raw_val := btrim(coalesce(v_kv.value #>> '{}', ''));
            v_opt_id := private.codex_resolve_list_option(v_target, v_raw_val);
            if v_opt_id is null then
              raise exception 'Неизвестный вариант «%» для поля «%»', v_raw_val, v_target ->> 'name' using errcode = '22023';
            end if;
            v_values := v_values || jsonb_build_object(v_target ->> 'id', v_opt_id);
          end if;
        when 'relation' then
          v_raw_val := btrim(coalesce(v_kv.value #>> '{}', ''));
          if not exists (
            select 1 from public.entity_records r
            where r.id = v_raw_val and r.entity_id = v_target ->> 'relationEntityId'
          ) then
            raise exception 'Связанная запись «%» не найдена для поля «%»', v_raw_val, v_target ->> 'name' using errcode = '22023';
          end if;
          v_values := v_values || jsonb_build_object(v_target ->> 'id', v_raw_val);
        when 'boolean' then
          if jsonb_typeof(v_kv.value) = 'boolean' then
            v_values := v_values || jsonb_build_object(v_target ->> 'id', case when v_kv.value = 'true'::jsonb then 'true' else 'false' end);
          else
            raise exception 'Для поля «%» нужно логическое значение true/false', v_target ->> 'name' using errcode = '22023';
          end if;
        else
          v_raw_val := btrim(coalesce(v_kv.value #>> '{}', ''));
          if v_raw_val <> '' then
            v_values := v_values || jsonb_build_object(v_target ->> 'id', v_raw_val);
          end if;
      end case;
    end loop;
  end if;

  -- 4. Verify all unconditional required fields are filled.
  select string_agg(f ->> 'name', ', ' order by ord) into v_missing
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as fields(f, ord)
  where f -> 'required' = 'true'::jsonb
    and not (f ->> 'type' = any(v_computed))
    and coalesce(f -> 'visibilityConditions', '[]'::jsonb) in ('[]'::jsonb, 'null'::jsonb)
    and btrim(coalesce(v_values ->> (f ->> 'id'), '')) = '';
  if v_missing is not null then
    raise exception 'Не заполнены обязательные поля обращения: %. Вызовите get_dev_request_form для списка полей и вариантов.',
      v_missing using errcode = '22023';
  end if;

  -- 5. Insert record idempotently using p_request_id.
  v_record_id := 'record-codex-' || p_request_id::text;
  insert into public.entity_records (id, entity_id, field_values, created_by, schema_version)
  values (v_record_id, v_entity.id, v_values, v_user::text, v_entity.published_version)
  on conflict (id) do nothing
  returning * into v_record;

  if not found then
    select * into v_record from public.entity_records where id = v_record_id;
    if v_record.entity_id is distinct from v_entity.id
      or v_record.created_by is distinct from v_user::text then
      raise exception 'Этот идентификатор запроса уже использован' using errcode = '23505';
    end if;
  end if;

  v_status_id := nullif(btrim(coalesce(v_entity.definition ->> 'headerFieldId', '')), '');
  v_result := jsonb_strip_nulls(jsonb_build_object(
    'recordId', v_record.id,
    'entityId', v_record.entity_id,
    'section', v_record.entity_id,
    'title', v_record.field_values ->> v_title_id,
    'status', case when v_status_id is not null
      then private.codex_field_value(v_entity.definition, v_status_id, v_record.field_values ->> v_status_id) end,
    'area', case when v_area_field is not null
      then private.codex_field_value(v_entity.definition, v_area_field ->> 'id', v_record.field_values ->> (v_area_field ->> 'id')) end,
    'problemType', case when v_problem_field is not null
      then private.codex_field_value(v_entity.definition, v_problem_field ->> 'id', v_record.field_values ->> (v_problem_field ->> 'id')) end
  ));

  return private.codex_remember(p_request_id, v_user, 'dev_request_create', v_result);
end;
$$;

revoke all on function private.codex_dev_request_entity(),
  private.codex_dev_request_grant(jsonb, text, text),
  private.codex_resolve_list_option(jsonb, text)
from public, anon, authenticated, service_role;

revoke all on function public.codex_dev_request_form(text),
  public.codex_create_dev_request(text, uuid, text, text, text, text, jsonb)
from public, anon, authenticated, service_role;

grant execute on function public.codex_dev_request_form(text),
  public.codex_create_dev_request(text, uuid, text, text, text, text, jsonb)
to service_role;

notify pgrst, 'reload schema';
commit;
