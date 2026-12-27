-- SCRUM-165: HR employee card search, preview/edit of permitted fields,
-- and idempotent upload of employment contracts, linked addenda, and HR files
-- into the employee's «Документы» tab via Codex MCP.
--
-- Security & hygiene invariants:
--   - Zero hardcoded field/tab/folder UUIDs (resolved dynamically from entities.definition).
--   - Respects caller role permissions (read, update, scope, legalEntityIds, field & tab ACL).
--   - Role field (systemKey = 'role'), computed fields, schema/settings cannot be altered.
--   - Standard EntityTabFileEntry format preserved; updates trigger entity_record_events with actor_id = auth.uid().
--   - Duplicate uploads are detected by requestId, content SHA-256, Storage eTag, and (folder, name, size).

begin;

-- ─── Metadata table for HR document links & content deduplication (private schema) ───

create table if not exists private.codex_employee_documents (
  id uuid primary key default gen_random_uuid(),
  record_id text not null,
  tab_id text not null,
  entry_id text not null,
  folder_id text,
  doc_kind text not null check (doc_kind in ('employment_contract', 'addendum', 'other')),
  contract_key text,
  contract_entry_id text,
  addendum_number text,
  addendum_date text,
  file_name text not null,
  file_size bigint not null default 0,
  mime_type text,
  content_sha256 text,
  storage_etag text,
  storage_path text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (record_id, tab_id, entry_id)
);

create index if not exists codex_employee_documents_record_idx
  on private.codex_employee_documents (record_id, tab_id);

create index if not exists codex_employee_documents_sha_idx
  on private.codex_employee_documents (record_id, content_sha256)
  where content_sha256 is not null;

revoke all on table private.codex_employee_documents from public, anon, authenticated, service_role;

-- ─── Dynamic schema & permission helpers ───────────────────────────────────────────

create or replace function private.codex_employee_entity()
returns public.entities
language sql stable set search_path = ''
as $$
  select e.*
  from public.entities e
  where coalesce(e.definition ->> 'systemKey', '') = 'users'
     or e.id = 'entity-system-users'
  order by case when coalesce(e.definition ->> 'systemKey', '') = 'users' then 0 else 1 end
  limit 1;
$$;

create or replace function private.codex_employee_grant(p_permissions jsonb, p_entity_id text)
returns jsonb
language sql immutable set search_path = ''
as $$
  select case
    when p_permissions is null then null
    when p_permissions ->> 'entities' = '*' then
      jsonb_build_object(
        'read', true,
        'create', true,
        'update', true,
        'delete', false,
        'scope', 'all',
        'fields', '*',
        'tabs', '*'
      )
    else (
      select entry || jsonb_build_object(
        'scope', coalesce(entry ->> 'scope', 'own'),
        'read', coalesce(entry -> 'read' = 'true'::jsonb, false),
        'update', coalesce(entry -> 'update' = 'true'::jsonb, false)
      )
      from jsonb_array_elements(
        case when jsonb_typeof(p_permissions -> 'entities') = 'array'
          then p_permissions -> 'entities' else '[]'::jsonb end
      ) entry
      where entry ->> 'entityId' = p_entity_id
      limit 1
    )
  end;
$$;

create or replace function private.codex_employee_field_may(
  p_grant jsonb, p_field jsonb, p_mode text
)
returns boolean
language sql immutable set search_path = ''
as $$
  select case
    when p_grant is null or p_field is null then false
    when p_mode = 'edit' then
      -- Codex must never modify role/access, auto-numbered, or computed fields.
      coalesce(p_grant -> 'update' = 'true'::jsonb, false)
      and coalesce(p_field ->> 'systemKey', '') <> 'role'
      and coalesce(p_field -> 'autoNumber' = 'true'::jsonb, false) = false
      and coalesce(p_field ->> 'type', '') not in (
        'formula', 'lookup', 'rollup', 'numberSum', 'timeHours',
        'relatedTimeHours', 'file', 'relationGroups', 'dependencies'
      )
      and (
        p_grant ->> 'fields' = '*'
        or p_grant #> array['fields', p_field ->> 'id', 'edit'] = 'true'::jsonb
      )
    else
      coalesce(p_grant -> 'read' = 'true'::jsonb, false)
      and (
        p_grant ->> 'fields' = '*'
        or p_grant #> array['fields', p_field ->> 'id', 'view'] = 'true'::jsonb
        or p_grant #> array['fields', p_field ->> 'id', 'edit'] = 'true'::jsonb
        or p_grant -> 'fields' is null
      )
  end;
$$;

create or replace function private.codex_employee_docs_tab(p_def jsonb)
returns jsonb
language sql immutable set search_path = ''
as $$
  select t
  from jsonb_array_elements(
    case when jsonb_typeof(p_def -> 'tabs') = 'array'
      then p_def -> 'tabs' else '[]'::jsonb end
  ) with ordinality as tabs(t, ord)
  where t ->> 'kind' = 'files'
  order by
    case when lower(coalesce(t ->> 'name', '')) like '%документ%' then 0 else 1 end,
    ord
  limit 1;
$$;

create or replace function private.codex_employee_tab_may(
  p_grant jsonb, p_tab_id text, p_mode text
)
returns boolean
language sql immutable set search_path = ''
as $$
  select case
    when p_grant is null or nullif(btrim(coalesce(p_tab_id, '')), '') is null then false
    when p_mode = 'edit' then
      coalesce(p_grant -> 'update' = 'true'::jsonb, false)
      and (
        p_grant ->> 'tabs' = '*'
        or p_grant #> array['tabs', p_tab_id, 'edit'] = 'true'::jsonb
      )
    else
      coalesce(p_grant -> 'read' = 'true'::jsonb, false)
      and (
        p_grant ->> 'tabs' = '*'
        or p_grant #> array['tabs', p_tab_id, 'view'] = 'true'::jsonb
        or p_grant #> array['tabs', p_tab_id, 'edit'] = 'true'::jsonb
      )
  end;
$$;

create or replace function private.codex_employee_relation_field(
  p_def jsonb, p_target_kind text
)
returns jsonb
language sql stable set search_path = ''
as $$
  with targets as (
    select e.id
    from public.entities e
    where (
      p_target_kind = 'legal'
      and (
        lower(coalesce(e.definition ->> 'name', '')) like '%юрлиц%'
        or lower(coalesce(e.definition ->> 'name', '')) like '%юр. лиц%'
        or lower(coalesce(e.definition ->> 'name', '')) like '%юридическ%'
      )
    ) or (
      p_target_kind = 'department'
      and lower(coalesce(e.definition ->> 'name', '')) like '%отдел%'
    )
  )
  select f
  from jsonb_array_elements(
    case when jsonb_typeof(p_def -> 'fields') = 'array'
      then p_def -> 'fields' else '[]'::jsonb end
  ) with ordinality as fields(f, ord)
  where f ->> 'type' in ('relation', 'belonging')
    and (
      (f ->> 'relationEntityId') in (select id from targets)
      or (p_target_kind = 'legal' and lower(coalesce(f ->> 'name', '')) like '%юрлиц%')
      or (p_target_kind = 'department' and lower(coalesce(f ->> 'name', '')) like '%отдел%')
    )
  order by ord
  limit 1;
$$;

create or replace function private.codex_employee_record_visible(
  p_permissions jsonb,
  p_grant jsonb,
  p_entity_def jsonb,
  p_record public.entity_records,
  p_user uuid
)
returns boolean
language plpgsql stable set search_path = ''
as $$
declare
  v_scope text;
  v_role_legals text[];
  v_legal_field jsonb;
  v_rec_legals text[];
  v_dept_field jsonb;
  v_user_depts text[];
  v_rec_depts text[];
begin
  if p_grant is null or coalesce(p_grant -> 'read' = 'true'::jsonb, false) = false then
    return false;
  end if;

  -- Legal-entity scoping from role permissions (if restricted).
  if jsonb_typeof(p_permissions -> 'legalEntityIds') = 'array'
    and jsonb_array_length(p_permissions -> 'legalEntityIds') > 0 then
    select array_agg(x) into v_role_legals
    from jsonb_array_elements_text(p_permissions -> 'legalEntityIds') x;

    v_legal_field := private.codex_employee_relation_field(p_entity_def, 'legal');
    if v_legal_field is not null then
      v_rec_legals := public.pts_ids(p_record.field_values ->> (v_legal_field ->> 'id'));
      if coalesce(array_length(v_rec_legals, 1), 0) > 0
        and not (v_rec_legals && v_role_legals) then
        return false;
      end if;
    end if;
  end if;

  v_scope := coalesce(p_grant ->> 'scope', 'own');
  if v_scope = 'all' then
    return true;
  end if;

  if v_scope = 'own' then
    return p_record.auth_user_id = p_user;
  end if;

  if v_scope = 'department' then
    if p_record.auth_user_id = p_user then
      return true;
    end if;
    v_dept_field := private.codex_employee_relation_field(p_entity_def, 'department');
    if v_dept_field is null then
      return false;
    end if;
    select public.pts_ids(r.field_values ->> (v_dept_field ->> 'id')) into v_user_depts
    from public.entity_records r
    where r.entity_id = p_record.entity_id and r.auth_user_id = p_user
    limit 1;
    v_rec_depts := public.pts_ids(p_record.field_values ->> (v_dept_field ->> 'id'));
    return coalesce(v_user_depts, '{}') && coalesce(v_rec_depts, '{}');
  end if;

  return false;
end;
$$;

create or replace function private.codex_employee_normalize_date(
  p_raw text, p_with_time boolean
)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  v_s text := btrim(coalesce(p_raw, ''));
  v_m text[];
begin
  if v_s = '' then return ''; end if;
  -- DD.MM.YYYY -> YYYY-MM-DD
  if v_s ~ '^\d{2}\.\d{2}\.\d{4}$' then
    v_m := regexp_match(v_s, '^(\d{2})\.(\d{2})\.(\d{4})$');
    v_s := v_m[3] || '-' || v_m[2] || '-' || v_m[1];
  elsif v_s ~ '^\d{2}\.\d{2}\.\d{4}[ T]\d{2}:\d{2}' then
    v_m := regexp_match(v_s, '^(\d{2})\.(\d{2})\.(\d{4})[ T](\d{2}:\d{2})');
    v_s := v_m[3] || '-' || v_m[2] || '-' || v_m[1] || 'T' || v_m[4];
  end if;

  if v_s ~ '^\d{4}-\d{2}-\d{2}$' then
    perform v_s::date;
    return v_s;
  end if;

  if v_s ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}' then
    perform substring(v_s from 1 for 10)::date;
    if coalesce(p_with_time, false) then
      return substring(v_s from 1 for 10) || 'T' || substring(v_s from 12 for 5);
    end if;
    return substring(v_s from 1 for 10);
  end if;

  raise exception 'Некорректная дата «%». Используйте формат YYYY-MM-DD или DD.MM.YYYY', p_raw
    using errcode = '22023';
end;
$$;

create or replace function private.codex_employee_resolve_relation_value(
  p_field jsonb, p_raw text
)
returns text
language plpgsql stable set search_path = ''
as $$
declare
  v_target_entity text := nullif(btrim(coalesce(p_field ->> 'relationEntityId', '')), '');
  v_in text := btrim(coalesce(p_raw, ''));
  v_matches text[];
  v_names text;
begin
  if v_in = '' then return ''; end if;
  if v_target_entity is null then
    raise exception 'Для поля «%» не настроена целевая сущность', p_field ->> 'name' using errcode = '22023';
  end if;

  -- Direct ID match first
  if exists (
    select 1 from public.entity_records r
    where r.id = v_in and r.entity_id = v_target_entity
  ) then
    return v_in;
  end if;

  -- Exact case-insensitive title match
  select array_agg(r.id order by r.id) into v_matches
  from public.entity_records r
  where r.entity_id = v_target_entity
    and lower(btrim(coalesce(private.codex_record_title(r.id), ''))) = lower(v_in);

  if coalesce(array_length(v_matches, 1), 0) = 1 then
    return v_matches[1];
  end if;

  if coalesce(array_length(v_matches, 1), 0) > 1 then
    raise exception 'Значение «%» для поля «%» неоднозначно (найдено % записей). Уточните ID записи.',
      v_in, p_field ->> 'name', array_length(v_matches, 1) using errcode = '22023';
  end if;

  -- Fallback: unambiguous substring match
  select array_agg(r.id order by r.id), string_agg(private.codex_record_title(r.id), ', ' order by r.id)
  into v_matches, v_names
  from public.entity_records r
  where r.entity_id = v_target_entity
    and lower(coalesce(private.codex_record_title(r.id), '')) like '%' || lower(v_in) || '%';

  if coalesce(array_length(v_matches, 1), 0) = 1 then
    return v_matches[1];
  end if;

  if coalesce(array_length(v_matches, 1), 0) > 1 then
    raise exception 'Значение «%» для поля «%» подходит к нескольким записям (%). Уточните ID.',
      v_in, p_field ->> 'name', left(coalesce(v_names, ''), 300) using errcode = '22023';
  end if;

  raise exception 'Запись «%» не найдена для поля «%»', v_in, p_field ->> 'name' using errcode = '22023';
end;
$$;

create or replace function private.codex_employee_file_prefix(
  p_entity_id text, p_record_id text, p_user uuid, p_request uuid
)
returns text
language sql immutable set search_path = ''
as $$
  select p_entity_id || '/' || p_record_id || '/codex/' || p_user || '/' || p_request || '/';
$$;

create or replace function private.codex_employee_contracts_summary(
  p_record_id text,
  p_tab jsonb,
  p_entries jsonb
)
returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_tab_id text := p_tab ->> 'id';
  v_td_root_id text;
  v_contracts jsonb := '[]'::jsonb;
  v_folder jsonb;
  v_files jsonb;
  v_contract_files jsonb;
  v_addenda jsonb;
  v_loose_files jsonb;
begin
  if v_tab_id is null then return '[]'::jsonb; end if;

  -- Find root folder «Трудовой договор»
  select e ->> 'id' into v_td_root_id
  from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) e
  where e ->> 'kind' = 'folder'
    and nullif(e ->> 'parentId', '') is null
    and lower(btrim(coalesce(e ->> 'name', ''))) like '%трудов%договор%'
  limit 1;

  if v_td_root_id is null then
    return '[]'::jsonb;
  end if;

  -- Each subfolder inside «Трудовой договор» represents a specific employment contract + its addenda.
  for v_folder in
    select e
    from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) with ordinality as items(e, ord)
    where e ->> 'kind' = 'folder'
      and e ->> 'parentId' = v_td_root_id
    order by ord
  loop
    select
      coalesce(jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object(
          'entryId', f ->> 'id',
          'fileName', f ->> 'name',
          'size', (f ->> 'size')::bigint,
          'mimeType', f ->> 'mimeType',
          'createdAt', f ->> 'createdAt',
          'docKind', coalesce(m.doc_kind, 'employment_contract'),
          'contractKey', coalesce(m.contract_key, v_folder ->> 'name'),
          'contentSha256', m.content_sha256
        )) order by ord
      ) filter (where coalesce(m.doc_kind, 'employment_contract') = 'employment_contract'), '[]'::jsonb),
      coalesce(jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object(
          'entryId', f ->> 'id',
          'fileName', f ->> 'name',
          'size', (f ->> 'size')::bigint,
          'mimeType', f ->> 'mimeType',
          'createdAt', f ->> 'createdAt',
          'docKind', 'addendum',
          'contractKey', coalesce(m.contract_key, v_folder ->> 'name'),
          'contractEntryId', m.contract_entry_id,
          'addendumNumber', m.addendum_number,
          'addendumDate', m.addendum_date,
          'contentSha256', m.content_sha256
        )) order by ord
      ) filter (where m.doc_kind = 'addendum'), '[]'::jsonb)
    into v_contract_files, v_addenda
    from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) with ordinality as files(f, ord)
    left join private.codex_employee_documents m
      on m.record_id = p_record_id and m.tab_id = v_tab_id and m.entry_id = f ->> 'id'
    where f ->> 'kind' = 'file'
      and f ->> 'parentId' = v_folder ->> 'id';

    v_contracts := v_contracts || jsonb_build_array(jsonb_build_object(
      'folderId', v_folder ->> 'id',
      'folderName', v_folder ->> 'name',
      'contractKey', v_folder ->> 'name',
      'contractFiles', v_contract_files,
      'addenda', v_addenda
    ));
  end loop;

  -- Include any direct files sitting right inside «Трудовой договор» (uploaded manually in UI).
  select coalesce(jsonb_agg(
    jsonb_strip_nulls(jsonb_build_object(
      'entryId', f ->> 'id',
      'fileName', f ->> 'name',
      'size', (f ->> 'size')::bigint,
      'mimeType', f ->> 'mimeType',
      'createdAt', f ->> 'createdAt',
      'docKind', coalesce(m.doc_kind, 'employment_contract'),
      'contractKey', m.contract_key
    )) order by ord
  ), '[]'::jsonb)
  into v_loose_files
  from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) with ordinality as files(f, ord)
  left join private.codex_employee_documents m
    on m.record_id = p_record_id and m.tab_id = v_tab_id and m.entry_id = f ->> 'id'
  where f ->> 'kind' = 'file'
    and f ->> 'parentId' = v_td_root_id;

  if jsonb_array_length(v_loose_files) > 0 then
    v_contracts := v_contracts || jsonb_build_array(jsonb_build_object(
      'folderId', v_td_root_id,
      'folderName', 'Трудовой договор (корневая папка)',
      'contractKey', null,
      'contractFiles', v_loose_files,
      'addenda', '[]'::jsonb
    ));
  end if;

  return v_contracts;
end;
$$;

-- ─── Public RPC 1: search employees by name / contract / legal entity ──────────────

create or replace function public.codex_employee_search(
  p_token text,
  p_query text default null,
  p_legal_entity text default null,
  p_status text default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_permissions jsonb := private.codex_crm_permissions();
  v_entity public.entities := private.codex_employee_entity();
  v_grant jsonb;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_q text := lower(btrim(coalesce(p_query, '')));
  v_legal_q text := lower(btrim(coalesce(p_legal_entity, '')));
  v_status_q text := lower(btrim(coalesce(p_status, '')));
  v_name_id text;
  v_email_id text;
  v_legal_field jsonb;
  v_dept_field jsonb;
  v_pos_field jsonb;
  v_contract_field jsonb;
  v_status_field jsonb;
  v_docs_tab jsonb;
  v_matched_legal_ids text[];
  v_matched_legals jsonb := '[]'::jsonb;
  v_legal_entity_id text;
  v_items jsonb := '[]'::jsonb;
  v_rec public.entity_records;
  v_rec_name text;
  v_rec_email text;
  v_rec_contract text;
  v_rec_status_name text;
  v_rec_legal_ids text[];
  v_count integer := 0;
begin
  if v_entity.id is null then
    raise exception 'Сущность сотрудников не найдена в CRM' using errcode = '22023';
  end if;

  v_grant := private.codex_employee_grant(v_permissions, v_entity.id);
  if v_grant is null or coalesce(v_grant -> 'read' = 'true'::jsonb, false) = false then
    raise exception 'У вашей роли нет доступа к карточкам сотрудников' using errcode = '42501';
  end if;

  v_name_id := public.pts_name_field(v_entity.id);
  select f ->> 'id' into v_email_id
  from jsonb_array_elements(v_entity.definition -> 'fields') f
  where f ->> 'systemKey' = 'email' or f ->> 'type' = 'email'
  limit 1;

  v_legal_field := private.codex_employee_relation_field(v_entity.definition, 'legal');
  v_dept_field := private.codex_employee_relation_field(v_entity.definition, 'department');

  select f into v_pos_field
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as fields(f, ord)
  where lower(coalesce(f ->> 'name', '')) like '%должност%'
  order by ord limit 1;

  select f into v_contract_field
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as fields(f, ord)
  where lower(coalesce(f ->> 'name', '')) like '%трудов%договор%'
  order by ord limit 1;

  select f into v_status_field
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as fields(f, ord)
  where f ->> 'type' = 'list' and lower(coalesce(f ->> 'name', '')) like '%статус%'
  order by ord limit 1;

  v_docs_tab := private.codex_employee_docs_tab(v_entity.definition);

  -- Resolve optional legal entity filter (ID or substring of legal entity name)
  if v_legal_q <> '' and v_legal_field is not null then
    v_legal_entity_id := v_legal_field ->> 'relationEntityId';
    select
      array_agg(r.id order by r.id),
      coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', private.codex_record_title(r.id)) order by r.id), '[]'::jsonb)
    into v_matched_legal_ids, v_matched_legals
    from public.entity_records r
    where r.entity_id = v_legal_entity_id
      and (
        lower(r.id) = v_legal_q
        or lower(coalesce(private.codex_record_title(r.id), '')) like '%' || v_legal_q || '%'
      );
  end if;

  for v_rec in
    select *
    from public.entity_records r
    where r.entity_id = v_entity.id
    order by lower(coalesce(r.field_values ->> v_name_id, '')), r.id
  loop
    continue when not private.codex_employee_record_visible(v_permissions, v_grant, v_entity.definition, v_rec, v_user);

    v_rec_name := coalesce(v_rec.field_values ->> v_name_id, '');
    v_rec_email := case when v_email_id is not null then coalesce(v_rec.field_values ->> v_email_id, '') else '' end;
    v_rec_contract := case
      when v_contract_field is not null and private.codex_employee_field_may(v_grant, v_contract_field, 'view')
      then coalesce(v_rec.field_values ->> (v_contract_field ->> 'id'), '')
      else ''
    end;

    if v_q <> '' then
      continue when position(v_q in lower(v_rec_name)) = 0
        and position(v_q in lower(v_rec_email)) = 0
        and (v_rec_contract = '' or position(v_q in lower(v_rec_contract)) = 0)
        and lower(v_rec.id) <> v_q;
    end if;

    if v_legal_q <> '' and v_legal_field is not null then
      if coalesce(array_length(v_matched_legal_ids, 1), 0) = 0 then
        continue;
      end if;
      v_rec_legal_ids := public.pts_ids(v_rec.field_values ->> (v_legal_field ->> 'id'));
      continue when not (coalesce(v_rec_legal_ids, '{}') && v_matched_legal_ids);
    end if;

    if v_status_field is not null and private.codex_employee_field_may(v_grant, v_status_field, 'view') then
      v_rec_status_name := coalesce(
        private.codex_field_value(v_entity.definition, v_status_field ->> 'id', v_rec.field_values ->> (v_status_field ->> 'id')) #>> '{}',
        ''
      );
    else
      v_rec_status_name := null;
    end if;

    if v_status_q <> '' then
      continue when v_rec_status_name is null or position(v_status_q in lower(v_rec_status_name)) = 0;
    end if;

    v_count := v_count + 1;
    if v_count <= v_limit then
      v_items := v_items || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'employeeId', v_rec.id,
        'entityId', v_entity.id,
        'name', v_rec_name,
        'email', case when v_email_id is not null and private.codex_employee_field_may(v_grant, private.codex_field(v_entity.definition, v_email_id), 'view')
          then nullif(v_rec_email, '') end,
        'position', case when v_pos_field is not null and private.codex_employee_field_may(v_grant, v_pos_field, 'view')
          then nullif(btrim(coalesce(v_rec.field_values ->> (v_pos_field ->> 'id'), '')), '') end,
        'legalEntity', case when v_legal_field is not null and private.codex_employee_field_may(v_grant, v_legal_field, 'view')
          then private.codex_field_value(v_entity.definition, v_legal_field ->> 'id', v_rec.field_values ->> (v_legal_field ->> 'id')) end,
        'department', case when v_dept_field is not null and private.codex_employee_field_may(v_grant, v_dept_field, 'view')
          then private.codex_field_value(v_entity.definition, v_dept_field ->> 'id', v_rec.field_values ->> (v_dept_field ->> 'id')) end,
        'contractNumber', nullif(btrim(v_rec_contract), ''),
        'status', nullif(v_rec_status_name, '')
      )));
    end if;
  end loop;

  return jsonb_build_object(
    'entityId', v_entity.id,
    'total', v_count,
    'ambiguous', v_count > 1,
    'employees', v_items,
    'matchedLegalEntities', v_matched_legals,
    'permissions', jsonb_build_object(
      'canRead', true,
      'canUpdate', coalesce(v_grant -> 'update' = 'true'::jsonb, false),
      'canViewDocuments', v_docs_tab is not null and private.codex_employee_tab_may(v_grant, v_docs_tab ->> 'id', 'view'),
      'canUploadDocuments', v_docs_tab is not null and private.codex_employee_tab_may(v_grant, v_docs_tab ->> 'id', 'edit')
    )
  );
end;
$$;

-- ─── Public RPC 2: get full employee card, editable schema & documents tree ────────

create or replace function public.codex_employee_get(
  p_token text,
  p_employee_id text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_permissions jsonb := private.codex_crm_permissions();
  v_entity public.entities := private.codex_employee_entity();
  v_grant jsonb;
  v_record public.entity_records;
  v_name_id text;
  v_fields jsonb := '[]'::jsonb;
  v_field jsonb;
  v_raw text;
  v_docs_tab jsonb;
  v_docs_can_view boolean := false;
  v_docs_can_edit boolean := false;
  v_docs_entries jsonb := '[]'::jsonb;
  v_docs_info jsonb := null;
  v_legal_field jsonb;
  v_dept_field jsonb;
  v_legals jsonb := '[]'::jsonb;
  v_depts jsonb := '[]'::jsonb;
  v_role_legals text[];
begin
  if v_entity.id is null then
    raise exception 'Сущность сотрудников не найдена в CRM' using errcode = '22023';
  end if;

  v_grant := private.codex_employee_grant(v_permissions, v_entity.id);
  if v_grant is null or coalesce(v_grant -> 'read' = 'true'::jsonb, false) = false then
    raise exception 'У вашей роли нет доступа к карточкам сотрудников' using errcode = '42501';
  end if;

  select * into v_record
  from public.entity_records r
  where r.id = p_employee_id and r.entity_id = v_entity.id;

  if not found or not private.codex_employee_record_visible(v_permissions, v_grant, v_entity.definition, v_record, v_user) then
    raise exception 'Карточка сотрудника не найдена или недоступна для вашей роли' using errcode = '42501';
  end if;

  v_name_id := public.pts_name_field(v_entity.id);

  for v_field in
    select f
    from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as fields(f, ord)
    order by ord
  loop
    continue when not private.codex_employee_field_may(v_grant, v_field, 'view');
    v_raw := v_record.field_values ->> (v_field ->> 'id');
    v_fields := v_fields || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'id', v_field ->> 'id',
      'name', v_field ->> 'name',
      'type', v_field ->> 'type',
      'required', coalesce(v_field -> 'required' = 'true'::jsonb, false),
      'editable', private.codex_employee_field_may(v_grant, v_field, 'edit'),
      'rawValue', nullif(v_raw, ''),
      'value', private.codex_field_value(v_entity.definition, v_field ->> 'id', v_raw),
      'options', case when v_field ->> 'type' = 'list' then (
        select coalesce(jsonb_agg(jsonb_build_object('id', o ->> 'id', 'name', o ->> 'name') order by opt_ord), '[]'::jsonb)
        from jsonb_array_elements(coalesce(v_field -> 'listOptions', '[]'::jsonb)) with ordinality as opts(o, opt_ord)
      ) else null end,
      'relationEntityId', case when v_field ->> 'type' in ('relation', 'belonging')
        then v_field ->> 'relationEntityId' else null end,
      'multiple', case when v_field ->> 'type' = 'relation' and v_field -> 'relationMultiple' = 'true'::jsonb then true
        when v_field ->> 'type' = 'list' and v_field -> 'listMultiple' = 'true'::jsonb then true
        else null end
    )));
  end loop;

  v_docs_tab := private.codex_employee_docs_tab(v_entity.definition);
  if v_docs_tab is not null then
    v_docs_can_view := private.codex_employee_tab_may(v_grant, v_docs_tab ->> 'id', 'view');
    v_docs_can_edit := private.codex_employee_tab_may(v_grant, v_docs_tab ->> 'id', 'edit');
    if v_docs_can_view then
      v_docs_entries := private.codex_comment_entries(
        v_record.field_values ->> ('__tab_files__:' || (v_docs_tab ->> 'id'))
      );
      v_docs_info := jsonb_build_object(
        'tabId', v_docs_tab ->> 'id',
        'tabName', v_docs_tab ->> 'name',
        'canView', v_docs_can_view,
        'canEdit', v_docs_can_edit,
        'defaultFolders', coalesce((
          select jsonb_agg(jsonb_build_object('id', df ->> 'id', 'name', df ->> 'name') order by df_ord)
          from jsonb_array_elements(coalesce(v_docs_tab -> 'defaultFolders', '[]'::jsonb)) with ordinality as dfs(df, df_ord)
        ), '[]'::jsonb),
        'folders', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', e ->> 'id',
            'name', e ->> 'name',
            'parentId', nullif(e ->> 'parentId', '')
          ) order by ord)
          from jsonb_array_elements(v_docs_entries) with ordinality as items(e, ord)
          where e ->> 'kind' = 'folder'
        ), '[]'::jsonb),
        'files', coalesce((
          select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'entryId', e ->> 'id',
            'fileName', e ->> 'name',
            'parentId', nullif(e ->> 'parentId', ''),
            'size', case when e ->> 'size' ~ '^[0-9]+$' then (e ->> 'size')::bigint else null end,
            'mimeType', e ->> 'mimeType',
            'createdAt', e ->> 'createdAt',
            'docKind', m.doc_kind,
            'contractKey', m.contract_key,
            'contractEntryId', m.contract_entry_id,
            'addendumNumber', m.addendum_number,
            'addendumDate', m.addendum_date
          )) order by ord)
          from jsonb_array_elements(v_docs_entries) with ordinality as items(e, ord)
          left join private.codex_employee_documents m
            on m.record_id = v_record.id and m.tab_id = v_docs_tab ->> 'id' and m.entry_id = e ->> 'id'
          where e ->> 'kind' = 'file'
        ), '[]'::jsonb),
        'contracts', private.codex_employee_contracts_summary(v_record.id, v_docs_tab, v_docs_entries)
      );
    else
      v_docs_info := jsonb_build_object(
        'tabId', v_docs_tab ->> 'id',
        'tabName', v_docs_tab ->> 'name',
        'canView', false,
        'canEdit', false
      );
    end if;
  end if;

  -- Reference lists (legal entities & departments) so Codex can match employer/department reliably
  if jsonb_typeof(v_permissions -> 'legalEntityIds') = 'array'
    and jsonb_array_length(v_permissions -> 'legalEntityIds') > 0 then
    select array_agg(x) into v_role_legals
    from jsonb_array_elements_text(v_permissions -> 'legalEntityIds') x;
  end if;

  v_legal_field := private.codex_employee_relation_field(v_entity.definition, 'legal');
  if v_legal_field is not null and private.codex_employee_field_may(v_grant, v_legal_field, 'view') then
    select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', private.codex_record_title(r.id)) order by private.codex_record_title(r.id)), '[]'::jsonb)
    into v_legals
    from public.entity_records r
    where r.entity_id = v_legal_field ->> 'relationEntityId'
      and (v_role_legals is null or r.id = any(v_role_legals));
  end if;

  v_dept_field := private.codex_employee_relation_field(v_entity.definition, 'department');
  if v_dept_field is not null and private.codex_employee_field_may(v_grant, v_dept_field, 'view') then
    select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', private.codex_record_title(r.id)) order by private.codex_record_title(r.id)), '[]'::jsonb)
    into v_depts
    from public.entity_records r
    where r.entity_id = v_dept_field ->> 'relationEntityId';
  end if;

  return jsonb_build_object(
    'employeeId', v_record.id,
    'entityId', v_entity.id,
    'name', coalesce(v_record.field_values ->> v_name_id, ''),
    'updatedAt', v_record.updated_at,
    'permissions', jsonb_build_object(
      'canRead', true,
      'canUpdate', coalesce(v_grant -> 'update' = 'true'::jsonb, false),
      'canViewDocuments', v_docs_can_view,
      'canUploadDocuments', v_docs_can_edit
    ),
    'fields', v_fields,
    'documentsTab', v_docs_info,
    'referenceData', jsonb_build_object(
      'legalEntities', v_legals,
      'departments', v_depts
    )
  );
end;
$$;

-- ─── Public RPC 3: preview (dryRun) or apply employee card field updates ───────────

create or replace function public.codex_employee_update(
  p_token text,
  p_employee_id text,
  p_fields jsonb,
  p_dry_run boolean default true,
  p_request_id uuid default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_permissions jsonb := private.codex_crm_permissions();
  v_entity public.entities := private.codex_employee_entity();
  v_grant jsonb;
  v_record public.entity_records;
  v_replay jsonb;
  v_kv record;
  v_target jsonb;
  v_field_id text;
  v_field_type text;
  v_old_raw text;
  v_new_raw text;
  v_opt_id text;
  v_opt_names text;
  v_multi_ids text[];
  v_item text;
  v_clean_num text;
  v_role_legals text[];
  v_legal_field jsonb;
  v_patch jsonb := '{}'::jsonb;
  v_changes jsonb := '[]'::jsonb;
  v_unchanged integer := 0;
  v_changed_count integer := 0;
  v_name_id text;
  v_result jsonb;
begin
  if v_entity.id is null then
    raise exception 'Сущность сотрудников не найдена в CRM' using errcode = '22023';
  end if;

  v_grant := private.codex_employee_grant(v_permissions, v_entity.id);
  if v_grant is null or coalesce(v_grant -> 'update' = 'true'::jsonb, false) = false then
    raise exception 'У вашей роли нет права редактировать карточки сотрудников' using errcode = '42501';
  end if;

  if p_fields is null or jsonb_typeof(p_fields) <> 'object' then
    raise exception 'Передайте объект fields с полями для обновления' using errcode = '22023';
  end if;

  if not coalesce(p_dry_run, true) then
    if p_request_id is null then
      raise exception 'Для сохранения изменений передайте requestId (UUID)' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
    v_replay := private.codex_replay(p_request_id, v_user, 'employee_update');
    if v_replay is not null then
      return v_replay;
    end if;
  end if;

  if not coalesce(p_dry_run, true) then
    select * into v_record
    from public.entity_records r
    where r.id = p_employee_id and r.entity_id = v_entity.id
    for update;
  else
    select * into v_record
    from public.entity_records r
    where r.id = p_employee_id and r.entity_id = v_entity.id;
  end if;

  if not found or not private.codex_employee_record_visible(v_permissions, v_grant, v_entity.definition, v_record, v_user) then
    raise exception 'Карточка сотрудника не найдена или недоступна для вашей роли' using errcode = '42501';
  end if;

  if jsonb_typeof(v_permissions -> 'legalEntityIds') = 'array'
    and jsonb_array_length(v_permissions -> 'legalEntityIds') > 0 then
    select array_agg(x) into v_role_legals
    from jsonb_array_elements_text(v_permissions -> 'legalEntityIds') x;
  end if;
  v_legal_field := private.codex_employee_relation_field(v_entity.definition, 'legal');

  for v_kv in select key, value from jsonb_each(p_fields) loop
    if left(v_kv.key, 2) = '__' then
      raise exception 'Системные ключи (вкладки файлов/заметок) нельзя менять через update_employee_card' using errcode = '42501';
    end if;

    select f into v_target
    from jsonb_array_elements(v_entity.definition -> 'fields') f
    where f ->> 'id' = v_kv.key
       or lower(btrim(coalesce(f ->> 'name', ''))) = lower(btrim(v_kv.key))
    limit 1;

    if v_target is null then
      raise exception 'Поле «%» не найдено в карточке сотрудника', v_kv.key using errcode = '22023';
    end if;

    if coalesce(v_target ->> 'systemKey', '') = 'role' then
      raise exception 'Изменение роли и прав доступа сотрудника через Codex запрещено' using errcode = '42501';
    end if;

    if not private.codex_employee_field_may(v_grant, v_target, 'edit') then
      raise exception 'Поле «%» недоступно для редактирования вашей ролью или является вычисляемым',
        v_target ->> 'name' using errcode = '42501';
    end if;

    v_field_id := v_target ->> 'id';
    v_field_type := coalesce(v_target ->> 'type', 'text');
    v_old_raw := coalesce(v_record.field_values ->> v_field_id, '');

    if v_kv.value is null or v_kv.value = 'null'::jsonb then
      v_new_raw := '';
    else
      case v_field_type
        when 'list' then
          if v_target -> 'listMultiple' = 'true'::jsonb and jsonb_typeof(v_kv.value) = 'array' then
            v_multi_ids := '{}';
            for v_item in select jsonb_array_elements_text(v_kv.value) loop
              continue when btrim(v_item) = '';
              v_opt_id := private.codex_resolve_list_option(v_target, v_item);
              if v_opt_id is null then
                select string_agg(o ->> 'name', ', ' order by ord) into v_opt_names
                from jsonb_array_elements(coalesce(v_target -> 'listOptions', '[]'::jsonb)) with ordinality as opts(o, ord);
                raise exception 'Неизвестный вариант «%» для поля «%». Доступные: %',
                  v_item, v_target ->> 'name', coalesce(v_opt_names, '—') using errcode = '22023';
              end if;
              v_multi_ids := array_append(v_multi_ids, v_opt_id);
            end loop;
            v_new_raw := case when coalesce(array_length(v_multi_ids, 1), 0) = 0 then '' else to_jsonb(v_multi_ids)::text end;
          else
            v_item := btrim(coalesce(v_kv.value #>> '{}', ''));
            if v_item = '' then
              v_new_raw := '';
            else
              v_opt_id := private.codex_resolve_list_option(v_target, v_item);
              if v_opt_id is null then
                select string_agg(o ->> 'name', ', ' order by ord) into v_opt_names
                from jsonb_array_elements(coalesce(v_target -> 'listOptions', '[]'::jsonb)) with ordinality as opts(o, ord);
                raise exception 'Неизвестный вариант «%» для поля «%». Доступные: %',
                  v_item, v_target ->> 'name', coalesce(v_opt_names, '—') using errcode = '22023';
              end if;
              v_new_raw := v_opt_id;
            end if;
          end if;

        when 'relation', 'belonging' then
          if v_target -> 'relationMultiple' = 'true'::jsonb and jsonb_typeof(v_kv.value) = 'array' then
            v_multi_ids := '{}';
            for v_item in select jsonb_array_elements_text(v_kv.value) loop
              continue when btrim(v_item) = '';
              v_multi_ids := array_append(v_multi_ids, private.codex_employee_resolve_relation_value(v_target, v_item));
            end loop;
            v_new_raw := case when coalesce(array_length(v_multi_ids, 1), 0) = 0 then '' else array_to_string(v_multi_ids, ',') end;
          else
            v_item := btrim(coalesce(v_kv.value #>> '{}', ''));
            v_new_raw := private.codex_employee_resolve_relation_value(v_target, v_item);
          end if;

          -- Prevent moving an employee outside caller's allowed legal entities
          if v_legal_field is not null and v_field_id = (v_legal_field ->> 'id') and v_role_legals is not null and v_new_raw <> '' then
            if not (public.pts_ids(v_new_raw) <@ v_role_legals) then
              raise exception 'У вашей роли нет доступа к указанному юрлицу' using errcode = '42501';
            end if;
          end if;

        when 'datetime' then
          v_new_raw := private.codex_employee_normalize_date(
            v_kv.value #>> '{}',
            coalesce(v_target -> 'datetimeWithTime' = 'true'::jsonb, false)
          );

        when 'number' then
          v_item := btrim(coalesce(v_kv.value #>> '{}', ''));
          if v_item = '' then
            v_new_raw := '';
          else
            -- Normalize spaces/dashes in numeric HR codes (passport, SNILS, INN) and decimal comma
            v_clean_num := regexp_replace(replace(v_item, ',', '.'), '[\s\u00A0\-]+', '', 'g');
            if v_clean_num !~ '^-?[0-9]+(\.[0-9]+)?$' then
              raise exception 'Поле «%» должно содержать число (получено «%»)',
                v_target ->> 'name', v_item using errcode = '22023';
            end if;
            v_new_raw := v_clean_num;
          end if;

        when 'boolean' then
          if jsonb_typeof(v_kv.value) = 'boolean' then
            v_new_raw := case when v_kv.value = 'true'::jsonb then 'true' else 'false' end;
          elsif lower(btrim(coalesce(v_kv.value #>> '{}', ''))) in ('true', 'да', '1') then
            v_new_raw := 'true';
          elsif lower(btrim(coalesce(v_kv.value #>> '{}', ''))) in ('false', 'нет', '0') then
            v_new_raw := 'false';
          else
            raise exception 'Для поля «%» нужно логическое значение true/false', v_target ->> 'name' using errcode = '22023';
          end if;

        else
          v_new_raw := btrim(coalesce(v_kv.value #>> '{}', ''));
      end case;
    end if;

    if v_new_raw = '' and coalesce(v_target -> 'required' = 'true'::jsonb, false) and v_old_raw <> '' then
      raise exception 'Обязательное поле «%» нельзя очистить', v_target ->> 'name' using errcode = '22023';
    end if;

    if v_new_raw is distinct from v_old_raw then
      v_patch := v_patch || jsonb_build_object(v_field_id, v_new_raw);
      v_changed_count := v_changed_count + 1;
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'fieldId', v_field_id,
        'fieldName', v_target ->> 'name',
        'oldValue', private.codex_field_value(v_entity.definition, v_field_id, v_old_raw),
        'newValue', private.codex_field_value(v_entity.definition, v_field_id, v_new_raw),
        'changed', true
      ));
    else
      v_unchanged := v_unchanged + 1;
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'fieldId', v_field_id,
        'fieldName', v_target ->> 'name',
        'oldValue', private.codex_field_value(v_entity.definition, v_field_id, v_old_raw),
        'newValue', private.codex_field_value(v_entity.definition, v_field_id, v_new_raw),
        'changed', false
      ));
    end if;
  end loop;

  v_name_id := public.pts_name_field(v_entity.id);

  if coalesce(p_dry_run, true) then
    return jsonb_build_object(
      'dryRun', true,
      'applied', false,
      'employeeId', v_record.id,
      'entityId', v_entity.id,
      'name', coalesce(v_patch ->> v_name_id, v_record.field_values ->> v_name_id, ''),
      'changedCount', v_changed_count,
      'unchangedCount', v_unchanged,
      'changes', v_changes
    );
  end if;

  if v_changed_count > 0 then
    update public.entity_records
    set field_values = coalesce(field_values, '{}'::jsonb) || v_patch,
        updated_at = now()
    where id = v_record.id
    returning * into v_record;
  end if;

  v_result := jsonb_build_object(
    'dryRun', false,
    'applied', true,
    'employeeId', v_record.id,
    'entityId', v_entity.id,
    'name', coalesce(v_record.field_values ->> v_name_id, ''),
    'changedCount', v_changed_count,
    'unchangedCount', v_unchanged,
    'changes', v_changes
  );

  return private.codex_remember(p_request_id, v_user, 'employee_update', v_result);
end;
$$;

-- ─── Public RPC 4: upload prefix for employee HR documents ─────────────────────────

create or replace function public.codex_employee_file_target(
  p_token text,
  p_employee_id text,
  p_request_id uuid
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_permissions jsonb := private.codex_crm_permissions();
  v_entity public.entities := private.codex_employee_entity();
  v_grant jsonb;
  v_docs_tab jsonb;
  v_record public.entity_records;
begin
  if p_request_id is null or v_entity.id is null then
    raise exception 'Укажите requestId (UUID)' using errcode = '22023';
  end if;

  v_grant := private.codex_employee_grant(v_permissions, v_entity.id);
  v_docs_tab := private.codex_employee_docs_tab(v_entity.definition);
  if v_docs_tab is null then
    raise exception 'Вкладка «Документы» не найдена в карточке сотрудника' using errcode = '22023';
  end if;

  if not private.codex_employee_tab_may(v_grant, v_docs_tab ->> 'id', 'edit') then
    raise exception 'У вашей роли нет права загружать кадровые документы сотрудника' using errcode = '42501';
  end if;

  select * into v_record
  from public.entity_records r
  where r.id = p_employee_id and r.entity_id = v_entity.id;

  if not found or not private.codex_employee_record_visible(v_permissions, v_grant, v_entity.definition, v_record, v_user) then
    raise exception 'Карточка сотрудника не найдена или недоступна для вашей роли' using errcode = '42501';
  end if;

  if exists (select 1 from private.codex_requests where request_id = p_request_id) then
    raise exception 'Этот requestId уже использован. Для новой загрузки передайте новый UUID' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'prefix', private.codex_employee_file_prefix(v_entity.id, v_record.id, v_user, p_request_id),
    'tabId', v_docs_tab ->> 'id'
  );
end;
$$;

-- ─── Public RPC 5: preview (dryRun) or attach HR documents with dedup & links ──────

create or replace function public.codex_employee_attach_documents(
  p_token text,
  p_employee_id text,
  p_documents jsonb,
  p_dry_run boolean default true,
  p_request_id uuid default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_permissions jsonb := private.codex_crm_permissions();
  v_entity public.entities := private.codex_employee_entity();
  v_grant jsonb;
  v_docs_tab jsonb;
  v_tab_id text;
  v_key text;
  v_record public.entity_records;
  v_entries jsonb;
  v_replay jsonb;
  v_now text := to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_prefix text;
  v_doc jsonb;
  v_doc_kind text;
  v_file_name text;
  v_upload_id text;
  v_sha text;
  v_contract_key text;
  v_contract_folder_id text;
  v_contract_entry_id text;
  v_folder_id text;
  v_folder_name text;
  v_td_root_id text;
  v_td_default_name text;
  v_target_folder_id text;
  v_target_folder_path text;
  v_path text;
  v_metadata jsonb;
  v_size bigint;
  v_mime text;
  v_etag text;
  v_total_size bigint := 0;
  v_dup_entry_id text;
  v_dup_file_name text;
  v_dup_reason text;
  v_existing_folder_matches text[];
  v_new_entry_id text;
  v_final_name text;
  v_stem text;
  v_ext text;
  v_suffix integer;
  v_plan jsonb := '[]'::jsonb;
  v_cleanup_paths jsonb := '[]'::jsonb;
  v_uploaded_count integer := 0;
  v_duplicate_count integer := 0;
  v_blocked_count integer := 0;
  v_entries_changed boolean := false;
  v_name_id text;
  v_seen_uploads text[] := '{}';
  v_result jsonb;
  v_contract_folders_map jsonb := '{}'::jsonb; -- lower(contract_key) -> folderId created/found in this batch
  v_contract_entries_map jsonb := '{}'::jsonb; -- lower(contract_key) -> contract entryId in this batch
begin
  if v_entity.id is null then
    raise exception 'Сущность сотрудников не найдена в CRM' using errcode = '22023';
  end if;

  v_grant := private.codex_employee_grant(v_permissions, v_entity.id);
  v_docs_tab := private.codex_employee_docs_tab(v_entity.definition);
  if v_docs_tab is null then
    raise exception 'Вкладка «Документы» не найдена в карточке сотрудника' using errcode = '22023';
  end if;
  v_tab_id := v_docs_tab ->> 'id';

  if not private.codex_employee_tab_may(v_grant, v_tab_id, 'edit') then
    raise exception 'У вашей роли нет права загружать кадровые документы сотрудника' using errcode = '42501';
  end if;

  if p_documents is null or jsonb_typeof(p_documents) <> 'array'
    or jsonb_array_length(p_documents) not between 1 and 20 then
    raise exception 'Передайте от 1 до 20 документов в массиве documents' using errcode = '22023';
  end if;

  if not coalesce(p_dry_run, true) then
    if p_request_id is null then
      raise exception 'Для загрузки документов передайте requestId (UUID)' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
    v_replay := private.codex_replay(p_request_id, v_user, 'employee_attach_documents');
    if v_replay is not null then
      return v_replay;
    end if;
    select * into v_record
    from public.entity_records r
    where r.id = p_employee_id and r.entity_id = v_entity.id
    for update;
  else
    select * into v_record
    from public.entity_records r
    where r.id = p_employee_id and r.entity_id = v_entity.id;
  end if;

  if not found or not private.codex_employee_record_visible(v_permissions, v_grant, v_entity.definition, v_record, v_user) then
    raise exception 'Карточка сотрудника не найдена или недоступна для вашей роли' using errcode = '42501';
  end if;

  v_key := '__tab_files__:' || v_tab_id;
  v_entries := private.codex_comment_entries(v_record.field_values ->> v_key);
  v_name_id := public.pts_name_field(v_entity.id);

  if not coalesce(p_dry_run, true) then
    v_prefix := private.codex_employee_file_prefix(v_entity.id, v_record.id, v_user, p_request_id);
  end if;

  -- Locate (or prepare to create) root «Трудовой договор» folder
  select e ->> 'id' into v_td_root_id
  from jsonb_array_elements(v_entries) e
  where e ->> 'kind' = 'folder'
    and nullif(e ->> 'parentId', '') is null
    and lower(btrim(coalesce(e ->> 'name', ''))) like '%трудов%договор%'
  limit 1;

  select df ->> 'name' into v_td_default_name
  from jsonb_array_elements(coalesce(v_docs_tab -> 'defaultFolders', '[]'::jsonb)) df
  where lower(btrim(coalesce(df ->> 'name', ''))) like '%трудов%договор%'
  limit 1;
  v_td_default_name := coalesce(v_td_default_name, 'Трудовой договор');

  -- Pre-populate map of existing contract folders inside «Трудовой договор»
  if v_td_root_id is not null then
    select coalesce(jsonb_object_agg(lower(btrim(e ->> 'name')), e ->> 'id'), '{}'::jsonb)
    into v_contract_folders_map
    from jsonb_array_elements(v_entries) e
    where e ->> 'kind' = 'folder' and e ->> 'parentId' = v_td_root_id;
  end if;

  -- Process employment contracts first, then addenda, then other files (so an addendum
  -- in the same batch can link cleanly to a contract uploaded in the same batch).
  for v_doc in
    select d
    from jsonb_array_elements(p_documents) with ordinality as docs(d, ord)
    order by
      case coalesce(d ->> 'documentKind', 'other')
        when 'employment_contract' then 0
        when 'addendum' then 1
        else 2
      end,
      ord
  loop
    v_doc_kind := coalesce(nullif(btrim(v_doc ->> 'documentKind'), ''), 'other');
    if v_doc_kind not in ('employment_contract', 'addendum', 'other') then
      raise exception 'Неизвестный тип документа «%». Используйте employment_contract, addendum или other',
        v_doc_kind using errcode = '22023';
    end if;

    v_file_name := btrim(coalesce(v_doc ->> 'fileName', ''));
    if length(v_file_name) not between 1 and 255
      or strpos(v_file_name, '/') > 0 or strpos(v_file_name, chr(92)) > 0 or v_file_name ~ '[[:cntrl:]]' then
      raise exception 'Некорректное имя файла «%»', v_file_name using errcode = '22023';
    end if;

    v_sha := nullif(lower(btrim(coalesce(v_doc ->> 'contentSha256', ''))), '');
    v_contract_key := nullif(btrim(coalesce(v_doc ->> 'contractKey', '')), '');
    v_contract_folder_id := nullif(btrim(coalesce(v_doc ->> 'contractFolderId', '')), '');
    v_contract_entry_id := nullif(btrim(coalesce(v_doc ->> 'contractEntryId', '')), '');
    v_folder_id := nullif(btrim(coalesce(v_doc ->> 'folderId', '')), '');
    v_folder_name := nullif(btrim(coalesce(v_doc ->> 'folderName', '')), '');
    v_upload_id := nullif(btrim(coalesce(v_doc ->> 'uploadId', '')), '');
    v_target_folder_id := null;
    v_target_folder_path := null;
    v_dup_entry_id := null;
    v_dup_file_name := null;
    v_dup_reason := null;
    v_path := null;
    v_etag := null;
    v_size := case when coalesce(v_doc ->> 'size', '') ~ '^[0-9]{1,10}$' then (v_doc ->> 'size')::bigint else 0 end;
    v_mime := coalesce(nullif(btrim(coalesce(v_doc ->> 'mimeType', '')), ''), 'application/octet-stream');

    -- Verify uploaded object in Storage when applying
    if not coalesce(p_dry_run, true) then
      if v_upload_id is null or v_upload_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
        raise exception 'Для файла «%» нужен корректный uploadId', v_file_name using errcode = '22023';
      end if;
      if v_upload_id = any(v_seen_uploads) then
        raise exception 'Файл с uploadId «%» указан дважды в одном запросе', v_upload_id using errcode = '22023';
      end if;
      v_seen_uploads := array_append(v_seen_uploads, v_upload_id);
      v_path := v_prefix || v_upload_id;
      select metadata into v_metadata
      from storage.objects
      where bucket_id = 'entity-files' and name = v_path;
      if not found then
        raise exception 'Файл «%» ещё не загружен в хранилище для этого сотрудника и requestId', v_file_name using errcode = '22023';
      end if;
      v_size := case when v_metadata ->> 'size' ~ '^[0-9]{1,10}$' then (v_metadata ->> 'size')::bigint else 0 end;
      if v_size not between 1 and 26214400 then
        raise exception 'Размер файла «%» должен быть от 1 байта до 25 МБ', v_file_name using errcode = '22023';
      end if;
      v_total_size := v_total_size + v_size;
      if v_total_size > 104857600 then
        raise exception 'Суммарный размер пакета файлов превышает 100 МБ' using errcode = '22023';
      end if;
      v_mime := coalesce(nullif(v_metadata ->> 'mimetype', ''), v_mime);
      v_etag := nullif(btrim(coalesce(v_metadata ->> 'eTag', '')), '');
    end if;

    -- Resolve target folder according to documentKind
    if v_doc_kind = 'employment_contract' then
      if v_contract_key is null then
        if coalesce(p_dry_run, true) then
          v_blocked_count := v_blocked_count + 1;
          v_plan := v_plan || jsonb_build_array(jsonb_build_object(
            'fileName', v_file_name,
            'documentKind', v_doc_kind,
            'status', 'needs_clarification',
            'reason', 'Укажите contractKey (например, «ТД №12 от 01.03.2026») для трудового договора'
          ));
          continue;
        else
          raise exception 'Для трудового договора «%» укажите contractKey (например, «ТД №12 от 01.03.2026»)',
            v_file_name using errcode = '22023';
        end if;
      end if;

      -- Ensure root «Трудовой договор» exists
      if v_td_root_id is null then
        v_td_root_id := gen_random_uuid()::text;
        if not coalesce(p_dry_run, true) then
          v_entries := v_entries || jsonb_build_array(jsonb_build_object(
            'id', v_td_root_id,
            'name', v_td_default_name,
            'kind', 'folder',
            'parentId', null,
            'createdAt', v_now,
            'color', '#f59e0b'
          ));
          v_entries_changed := true;
        end if;
      end if;

      -- Find or create subfolder for this contract
      v_target_folder_id := v_contract_folders_map ->> lower(v_contract_key);
      if v_target_folder_id is null then
        v_target_folder_id := gen_random_uuid()::text;
        v_contract_folders_map := v_contract_folders_map || jsonb_build_object(lower(v_contract_key), v_target_folder_id);
        if not coalesce(p_dry_run, true) then
          v_entries := v_entries || jsonb_build_array(jsonb_build_object(
            'id', v_target_folder_id,
            'name', v_contract_key,
            'kind', 'folder',
            'parentId', v_td_root_id,
            'createdAt', v_now,
            'color', '#f59e0b'
          ));
          v_entries_changed := true;
        end if;
      end if;
      v_target_folder_path := v_td_default_name || ' / ' || v_contract_key;

    elsif v_doc_kind = 'addendum' then
      -- Addendum MUST unambiguously link to an existing contract (or one in this same batch).
      if v_contract_folder_id is not null then
        select e ->> 'id', e ->> 'name' into v_target_folder_id, v_contract_key
        from jsonb_array_elements(v_entries) e
        where e ->> 'kind' = 'folder' and e ->> 'id' = v_contract_folder_id
        limit 1;
      elsif v_contract_entry_id is not null then
        select coalesce(m.folder_id, e ->> 'parentId'), coalesce(m.contract_key, pf ->> 'name')
        into v_target_folder_id, v_contract_key
        from jsonb_array_elements(v_entries) e
        left join private.codex_employee_documents m
          on m.record_id = v_record.id and m.tab_id = v_tab_id and m.entry_id = e ->> 'id'
        left join jsonb_array_elements(v_entries) pf
          on pf ->> 'kind' = 'folder' and pf ->> 'id' = e ->> 'parentId'
        where e ->> 'kind' = 'file' and e ->> 'id' = v_contract_entry_id
        limit 1;
      elsif v_contract_key is not null then
        -- Exact match first (including contracts from current batch)
        v_target_folder_id := v_contract_folders_map ->> lower(v_contract_key);
        if v_target_folder_id is null and v_td_root_id is not null then
          -- Try unambiguous substring match among existing contract folders
          select array_agg(e ->> 'id') into v_existing_folder_matches
          from jsonb_array_elements(v_entries) e
          where e ->> 'kind' = 'folder'
            and e ->> 'parentId' = v_td_root_id
            and lower(coalesce(e ->> 'name', '')) like '%' || lower(v_contract_key) || '%';
          if coalesce(array_length(v_existing_folder_matches, 1), 0) = 1 then
            v_target_folder_id := v_existing_folder_matches[1];
            select e ->> 'name' into v_contract_key
            from jsonb_array_elements(v_entries) e
            where e ->> 'id' = v_target_folder_id limit 1;
          elsif coalesce(array_length(v_existing_folder_matches, 1), 0) > 1 then
            if coalesce(p_dry_run, true) then
              v_blocked_count := v_blocked_count + 1;
              v_plan := v_plan || jsonb_build_array(jsonb_build_object(
                'fileName', v_file_name,
                'documentKind', v_doc_kind,
                'status', 'needs_clarification',
                'reason', format('Допсоглашение «%s»: по ключу «%s» найдено %s договоров — уточните contractFolderId',
                  v_file_name, v_contract_key, array_length(v_existing_folder_matches, 1))
              ));
              continue;
            else
              raise exception 'Допсоглашение «%» неоднозначно: по «%» найдено % договоров. Уточните contractFolderId.',
                v_file_name, v_contract_key, array_length(v_existing_folder_matches, 1) using errcode = '22023';
            end if;
          end if;
        end if;
      end if;

      if v_target_folder_id is null then
        if coalesce(p_dry_run, true) then
          v_blocked_count := v_blocked_count + 1;
          v_plan := v_plan || jsonb_build_array(jsonb_build_object(
            'fileName', v_file_name,
            'documentKind', v_doc_kind,
            'status', 'needs_clarification',
            'reason', format('Не найден трудовой договор для привязки допсоглашения «%s». Сначала загрузите договор или укажите contractFolderId / contractKey.', v_file_name)
          ));
          continue;
        else
          raise exception 'Невозможно прикрепить допсоглашение «%»: трудовой договор не определён однозначно. Укажите существующий contractFolderId или загрузите договор вместе с допсоглашением.',
            v_file_name using errcode = '22023';
        end if;
      end if;

      -- Resolve contract_entry_id if not passed explicitly
      if v_contract_entry_id is null and v_contract_key is not null then
        v_contract_entry_id := v_contract_entries_map ->> lower(v_contract_key);
      end if;
      if v_contract_entry_id is null then
        select m.entry_id into v_contract_entry_id
        from private.codex_employee_documents m
        where m.record_id = v_record.id
          and m.tab_id = v_tab_id
          and m.folder_id = v_target_folder_id
          and m.doc_kind = 'employment_contract'
          and exists (
            select 1 from jsonb_array_elements(v_entries) e
            where e ->> 'kind' = 'file' and e ->> 'id' = m.entry_id
          )
        order by m.created_at desc
        limit 1;
      end if;

      v_target_folder_path := v_td_default_name || ' / ' || coalesce(v_contract_key, v_target_folder_id);

    else
      -- documentKind = 'other': optional folderId or folderName (existing or defaultFolder)
      if v_folder_id is not null then
        select e ->> 'id', e ->> 'name' into v_target_folder_id, v_folder_name
        from jsonb_array_elements(v_entries) e
        where e ->> 'kind' = 'folder' and e ->> 'id' = v_folder_id
        limit 1;
        if v_target_folder_id is null then
          select df ->> 'name' into v_folder_name
          from jsonb_array_elements(coalesce(v_docs_tab -> 'defaultFolders', '[]'::jsonb)) df
          where df ->> 'id' = v_folder_id
          limit 1;
          if v_folder_name is null then
            raise exception 'Папка с ID «%» не найдена во вкладке «Документы»', v_folder_id using errcode = '22023';
          end if;
        end if;
      end if;

      if v_target_folder_id is null and v_folder_name is not null then
        select e ->> 'id', e ->> 'name' into v_target_folder_id, v_folder_name
        from jsonb_array_elements(v_entries) e
        where e ->> 'kind' = 'folder' and lower(btrim(coalesce(e ->> 'name', ''))) = lower(v_folder_name)
        limit 1;
        if v_target_folder_id is null then
          -- Match configured defaultFolders by name
          select df ->> 'name' into v_folder_name
          from jsonb_array_elements(coalesce(v_docs_tab -> 'defaultFolders', '[]'::jsonb)) df
          where lower(btrim(coalesce(df ->> 'name', ''))) = lower(v_folder_name)
          limit 1;
          if v_folder_name is null then
            raise exception 'Папка «%» не найдена среди папок вкладки «Документы»',
              coalesce(v_doc ->> 'folderName', v_folder_id) using errcode = '22023';
          end if;
          v_target_folder_id := gen_random_uuid()::text;
          if not coalesce(p_dry_run, true) then
            v_entries := v_entries || jsonb_build_array(jsonb_build_object(
              'id', v_target_folder_id,
              'name', v_folder_name,
              'kind', 'folder',
              'parentId', null,
              'createdAt', v_now,
              'color', '#f59e0b'
            ));
            v_entries_changed := true;
          end if;
        end if;
      end if;

      v_target_folder_path := coalesce(v_folder_name, v_docs_tab ->> 'name');
    end if;

    -- ── Deduplication check against LIVE entries in __tab_files__ ──
    -- 1) Exact SHA-256 match (within this employee's documents tab)
    if v_sha is not null then
      select m.entry_id, e ->> 'name'
      into v_dup_entry_id, v_dup_file_name
      from private.codex_employee_documents m
      join jsonb_array_elements(v_entries) e
        on e ->> 'kind' = 'file' and e ->> 'id' = m.entry_id
      where m.record_id = v_record.id
        and m.tab_id = v_tab_id
        and m.content_sha256 = v_sha
      limit 1;
      if v_dup_entry_id is not null then
        v_dup_reason := 'Точно такой же файл (по содержимому SHA-256) уже загружен в карточку';
      end if;
    end if;

    -- 2) Storage eTag + size match (when uploaded via PUT without explicit SHA-256)
    if v_dup_entry_id is null and v_etag is not null and v_size > 0 then
      select m.entry_id, e ->> 'name'
      into v_dup_entry_id, v_dup_file_name
      from private.codex_employee_documents m
      join jsonb_array_elements(v_entries) e
        on e ->> 'kind' = 'file' and e ->> 'id' = m.entry_id
      where m.record_id = v_record.id
        and m.tab_id = v_tab_id
        and m.storage_etag = v_etag
        and m.file_size = v_size
      limit 1;
      if v_dup_entry_id is not null then
        v_dup_reason := 'Точно такой же файл уже загружен в карточку';
      end if;
    end if;

    -- 3) Same folder + same filename + same size (also catches files uploaded manually via UI)
    if v_dup_entry_id is null and v_size > 0 then
      select e ->> 'id', e ->> 'name'
      into v_dup_entry_id, v_dup_file_name
      from jsonb_array_elements(v_entries) e
      where e ->> 'kind' = 'file'
        and nullif(e ->> 'parentId', '') is not distinct from v_target_folder_id
        and lower(btrim(coalesce(e ->> 'name', ''))) = lower(v_file_name)
        and case when e ->> 'size' ~ '^[0-9]+$' then (e ->> 'size')::bigint else -1 end = v_size
      limit 1;
      if v_dup_entry_id is not null then
        v_dup_reason := 'Файл с таким же именем и размером уже есть в целевой папке';
      end if;
    end if;

    if v_dup_entry_id is not null then
      v_duplicate_count := v_duplicate_count + 1;
      if v_path is not null then
        v_cleanup_paths := v_cleanup_paths || to_jsonb(v_path);
      end if;
      -- Remember existing contract entryId so addenda in same batch can link to it
      if v_doc_kind = 'employment_contract' and v_contract_key is not null then
        v_contract_entries_map := v_contract_entries_map || jsonb_build_object(lower(v_contract_key), v_dup_entry_id);
      end if;
      v_plan := v_plan || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'fileName', v_file_name,
        'documentKind', v_doc_kind,
        'status', 'duplicate_skipped',
        'targetFolderId', v_target_folder_id,
        'targetFolderPath', v_target_folder_path,
        'contractKey', v_contract_key,
        'existingEntryId', v_dup_entry_id,
        'existingFileName', v_dup_file_name,
        'reason', v_dup_reason
      )));
      continue;
    end if;

    if coalesce(p_dry_run, true) then
      v_uploaded_count := v_uploaded_count + 1;
      if v_doc_kind = 'employment_contract' and v_contract_key is not null then
        v_contract_entries_map := v_contract_entries_map || jsonb_build_object(lower(v_contract_key), 'planned:' || v_file_name);
      end if;
      v_plan := v_plan || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'fileName', v_file_name,
        'documentKind', v_doc_kind,
        'status', 'ready_to_upload',
        'targetFolderId', v_target_folder_id,
        'targetFolderPath', v_target_folder_path,
        'contractKey', v_contract_key,
        'linkedContractEntryId', v_contract_entry_id,
        'addendumNumber', nullif(btrim(coalesce(v_doc ->> 'addendumNumber', '')), ''),
        'addendumDate', nullif(btrim(coalesce(v_doc ->> 'addendumDate', '')), '')
      )));
      continue;
    end if;

    -- Ensure unique display filename within the target folder (never overwrites existing files!)
    v_final_name := v_file_name;
    v_ext := coalesce(substring(v_final_name from '(\.[^.]{1,16})$'), '');
    v_stem := left(v_final_name, length(v_final_name) - length(v_ext));
    if v_stem = '' then v_stem := v_final_name; v_ext := ''; end if;
    v_suffix := 2;
    while exists (
      select 1 from jsonb_array_elements(v_entries) e
      where nullif(e ->> 'parentId', '') is not distinct from v_target_folder_id
        and lower(btrim(coalesce(e ->> 'name', ''))) = lower(v_final_name)
    ) loop
      v_final_name := left(v_stem, 250 - length(v_suffix::text) - length(v_ext)) || ' ' || v_suffix || v_ext;
      v_suffix := v_suffix + 1;
    end loop;

    v_new_entry_id := gen_random_uuid()::text;
    v_entries := v_entries || jsonb_build_array(jsonb_build_object(
      'id', v_new_entry_id,
      'name', v_final_name,
      'kind', 'file',
      'parentId', v_target_folder_id,
      'createdAt', v_now,
      'mimeType', v_mime,
      'size', v_size,
      'storagePath', v_path
    ));
    v_entries_changed := true;
    v_uploaded_count := v_uploaded_count + 1;

    if v_doc_kind = 'employment_contract' and v_contract_key is not null then
      v_contract_entries_map := v_contract_entries_map || jsonb_build_object(lower(v_contract_key), v_new_entry_id);
    end if;

    insert into private.codex_employee_documents (
      record_id, tab_id, entry_id, folder_id, doc_kind,
      contract_key, contract_entry_id, addendum_number, addendum_date,
      file_name, file_size, mime_type, content_sha256, storage_etag, storage_path, created_by
    ) values (
      v_record.id, v_tab_id, v_new_entry_id, v_target_folder_id, v_doc_kind,
      v_contract_key, v_contract_entry_id,
      nullif(btrim(coalesce(v_doc ->> 'addendumNumber', '')), ''),
      nullif(btrim(coalesce(v_doc ->> 'addendumDate', '')), ''),
      v_final_name, v_size, v_mime, v_sha, v_etag, v_path, v_user
    );

    v_plan := v_plan || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'entryId', v_new_entry_id,
      'fileName', v_final_name,
      'documentKind', v_doc_kind,
      'status', 'uploaded',
      'size', v_size,
      'mimeType', v_mime,
      'targetFolderId', v_target_folder_id,
      'targetFolderPath', v_target_folder_path,
      'contractKey', v_contract_key,
      'linkedContractEntryId', v_contract_entry_id
    )));
  end loop;

  if coalesce(p_dry_run, true) then
    return jsonb_build_object(
      'dryRun', true,
      'applied', false,
      'employeeId', v_record.id,
      'entityId', v_entity.id,
      'name', coalesce(v_record.field_values ->> v_name_id, ''),
      'tabId', v_tab_id,
      'readyCount', v_uploaded_count,
      'duplicateCount', v_duplicate_count,
      'needsClarificationCount', v_blocked_count,
      'documents', v_plan
    );
  end if;

  if v_entries_changed then
    update public.entity_records
    set field_values = coalesce(field_values, '{}'::jsonb) || jsonb_build_object(v_key, v_entries::text),
        updated_at = now()
    where id = v_record.id
    returning * into v_record;
  end if;

  v_result := jsonb_build_object(
    'dryRun', false,
    'applied', true,
    'employeeId', v_record.id,
    'entityId', v_entity.id,
    'name', coalesce(v_record.field_values ->> v_name_id, ''),
    'tabId', v_tab_id,
    'uploadedCount', v_uploaded_count,
    'duplicateCount', v_duplicate_count,
    'documents', v_plan,
    'cleanupPaths', v_cleanup_paths
  );

  return private.codex_remember(p_request_id, v_user, 'employee_attach_documents', v_result);
end;
$$;

-- ─── Public RPC 6: download path for an employee document ──────────────────────────

create or replace function public.codex_employee_document_path(
  p_token text,
  p_employee_id text,
  p_entry_id text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_permissions jsonb := private.codex_crm_permissions();
  v_entity public.entities := private.codex_employee_entity();
  v_grant jsonb;
  v_docs_tab jsonb;
  v_record public.entity_records;
  v_entries jsonb;
  v_entry jsonb;
begin
  if v_entity.id is null then
    raise exception 'Сущность сотрудников не найдена в CRM' using errcode = '22023';
  end if;
  v_grant := private.codex_employee_grant(v_permissions, v_entity.id);
  v_docs_tab := private.codex_employee_docs_tab(v_entity.definition);
  if v_docs_tab is null or not private.codex_employee_tab_may(v_grant, v_docs_tab ->> 'id', 'view') then
    raise exception 'У вашей роли нет доступа к кадровым документам сотрудника' using errcode = '42501';
  end if;

  select * into v_record
  from public.entity_records r
  where r.id = p_employee_id and r.entity_id = v_entity.id;

  if not found or not private.codex_employee_record_visible(v_permissions, v_grant, v_entity.definition, v_record, v_user) then
    raise exception 'Карточка сотрудника не найдена или недоступна для вашей роли' using errcode = '42501';
  end if;

  v_entries := private.codex_comment_entries(
    v_record.field_values ->> ('__tab_files__:' || (v_docs_tab ->> 'id'))
  );

  select e into v_entry
  from jsonb_array_elements(v_entries) e
  where e ->> 'kind' = 'file' and e ->> 'id' = p_entry_id
  limit 1;

  if v_entry is null or nullif(btrim(coalesce(v_entry ->> 'storagePath', '')), '') is null then
    raise exception 'Документ не найден в карточке сотрудника' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'path', v_entry ->> 'storagePath',
    'fileName', v_entry ->> 'name'
  );
end;
$$;

-- ─── Permissions (strictly service_role for public RPCs; nothing for private) ──────

revoke all on function
  private.codex_employee_entity(),
  private.codex_employee_grant(jsonb, text),
  private.codex_employee_field_may(jsonb, jsonb, text),
  private.codex_employee_docs_tab(jsonb),
  private.codex_employee_tab_may(jsonb, text, text),
  private.codex_employee_relation_field(jsonb, text),
  private.codex_employee_record_visible(jsonb, jsonb, jsonb, public.entity_records, uuid),
  private.codex_employee_normalize_date(text, boolean),
  private.codex_employee_resolve_relation_value(jsonb, text),
  private.codex_employee_file_prefix(text, text, uuid, uuid),
  private.codex_employee_contracts_summary(text, jsonb, jsonb)
from public, anon, authenticated, service_role;

revoke all on function
  public.codex_employee_search(text, text, text, text, integer),
  public.codex_employee_get(text, text),
  public.codex_employee_update(text, text, jsonb, boolean, uuid),
  public.codex_employee_file_target(text, text, uuid),
  public.codex_employee_attach_documents(text, text, jsonb, boolean, uuid),
  public.codex_employee_document_path(text, text, text)
from public, anon, authenticated, service_role;

grant execute on function
  public.codex_employee_search(text, text, text, text, integer),
  public.codex_employee_get(text, text),
  public.codex_employee_update(text, text, jsonb, boolean, uuid),
  public.codex_employee_file_target(text, text, uuid),
  public.codex_employee_attach_documents(text, text, jsonb, boolean, uuid),
  public.codex_employee_document_path(text, text, text)
to service_role;

notify pgrst, 'reload schema';
commit;
