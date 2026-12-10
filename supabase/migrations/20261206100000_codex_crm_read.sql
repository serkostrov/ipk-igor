begin;

-- Only these sections may be opened through the MCP record tools.
create function private.codex_crm_sections()
returns table (section text, entity_id text, label text, calendar_source boolean)
language sql immutable set search_path = ''
as $$
  values
    ('deals', 'entity-6a8d74cf-db2d-4374-84ae-0946f385f79e', 'Сделки', false),
    ('projects', 'entity-809a36de-97f7-4c32-9379-20dd8a8120c7', 'Проекты', false),
    ('contracts', 'entity-6359af7a-689d-483a-9913-0246302afb08', 'Договоры', false),
    ('contract_addenda', 'entity-a2f02ac6-ae29-4ca1-809f-e7a3d69e1fd2', 'Дополнительные соглашения', false),
    ('contract_stages', 'entity-ea23c3ed-31d8-477e-b60c-234f3eb8fe16', 'Этапы по договору', true),
    ('payment_details', 'entity-4c99a71f-3ec9-44f1-ac31-55a4affcad9c', 'Детали оплаты', true),
    ('work_acts', 'entity-195ed9f1-08da-45fc-a3b8-36cc0c0b1f7c', 'Акты выполненных работ', false),
    ('payment_requests', 'entity-2b29a77b-e6a5-491d-aed7-46b209f10070', 'Заявки на оплату', false),
    ('dds_operations', 'entity-e19fd935-20b0-4d13-abb2-930c7119550c', 'Операции ДДС', false),
    ('dds_articles', 'entity-ce713a04-4a4e-4438-a253-0f72d3af4cd7', 'Статьи ДДС', false),
    ('bank_accounts', 'entity-55cb4c98-fb0f-44f6-88d4-e33ef2091cf1', 'Банковские счета', false),
    ('wallets', 'entity-949c3d12-68b0-4f7a-8872-b5cc1524d264', 'Кошельки', false);
$$;

create function private.codex_crm_permissions()
returns jsonb
language sql stable set search_path = ''
as $$
  select case when role_id = 'role-system-admin'
    then '{"entities":"*","menuItemIds":"*","legalEntityIds":[]}'::jsonb
    else public.pts_role_permissions(public.app_roles_document(), role_id)
  end
  from (select public.app_current_user_role_id() as role_id) current_role_id;
$$;

create function private.codex_crm_menu(p_permissions jsonb, p_menu_id text)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(p_permissions ->> 'menuItemIds' = '*'
    or p_permissions -> 'menuItemIds' ? p_menu_id, false);
$$;

-- All/own have a server-side equivalent. Other scopes need their own
-- equivalent before these operations can return data for them.
create function private.codex_crm_read_grant(p_permissions jsonb, p_entity_id text)
returns jsonb
language sql immutable set search_path = ''
as $$
  select case
    when p_permissions is null
      or coalesce(p_permissions -> 'legalEntityIds', '[]'::jsonb) <> '[]'::jsonb then null
    when p_permissions ->> 'entities' = '*' then '{"scope":"all","fields":"*","tabs":"*"}'::jsonb
    else (
      select entry || jsonb_build_object('scope', coalesce(entry ->> 'scope', 'own'))
      from jsonb_array_elements(case when jsonb_typeof(p_permissions -> 'entities') = 'array'
        then p_permissions -> 'entities' else '[]'::jsonb end) entry
      where entry ->> 'entityId' = p_entity_id and entry -> 'read' = 'true'::jsonb
        and coalesce(entry ->> 'scope', 'own') in ('all', 'own')
      limit 1
    )
  end;
$$;

create function private.codex_crm_field_visible(p_access jsonb, p_field jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(p_field is not null
    and (p_access ->> 'fields' = '*'
      or (p_access -> 'fields' -> (p_field ->> 'id') -> 'view') = 'true'::jsonb)
    and (coalesce(p_access ->> 'tabs', '*') = '*'
      or (p_access -> 'tabs' -> coalesce(p_field ->> 'tabId', 'overview') -> 'view') = 'true'::jsonb), false);
$$;

create function private.codex_crm_visible_sections(p_permissions jsonb)
returns table (section text, entity_id text, label text, definition jsonb, access jsonb, direct_access boolean)
language sql stable set search_path = ''
as $$
  select s.section, e.id, s.label, e.definition, grant_data.access, nav.direct_access
  from private.codex_crm_sections() s
  join public.entities e on e.id = s.entity_id
  cross join lateral (select private.codex_crm_read_grant(p_permissions, e.id) as access) grant_data
  cross join lateral (select private.codex_crm_menu(p_permissions, s.entity_id) as direct_access) nav
  where grant_data.access is not null
    and (nav.direct_access
      or (s.calendar_source and private.codex_crm_menu(p_permissions, 'payment-calendar')));
$$;

create function private.codex_crm_field_value(p_permissions jsonb, p_definition jsonb, p_field jsonb, p_raw text)
returns jsonb
language sql stable set search_path = ''
as $$
  select case when p_field ->> 'type' in ('relation', 'belonging') then (
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', ref.id,
      'entityId', e.id,
      'title', case when rights.access is not null
        and (rights.access ->> 'scope' = 'all' or public.payment_allocation_record_access(r.id, 'read'))
        and private.codex_crm_field_visible(rights.access, private.codex_field(e.definition, title.id))
        then r.field_values ->> title.id end
    )) order by ref.ord)
    from (select * from unnest(public.pts_ids(p_raw)) with ordinality
      as ids(id, ord) limit 50) ref
    left join public.entity_records r on r.id = ref.id and r.entity_id = p_field ->> 'relationEntityId'
    left join public.entities e on e.id = r.entity_id
    left join lateral (select private.codex_crm_read_grant(p_permissions, e.id) as access) rights on true
    left join lateral (select public.pts_name_field(e.id) as id) title on true
  ) else private.codex_field_value(p_definition, p_field ->> 'id', p_raw) end;
$$;

create function public.codex_list_crm_sections(p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_permissions jsonb;
begin
  perform private.codex_require(p_token);
  v_permissions := private.codex_crm_permissions();
  return jsonb_build_object(
    'sections', coalesce((select jsonb_agg(jsonb_build_object(
      'section', section, 'entityId', entity_id, 'label', label
    ) order by section) from private.codex_crm_visible_sections(v_permissions)), '[]'::jsonb),
    'financeReports', to_jsonb(array(
      select report from (values ('dds', 'finance-dashboards'), ('opiu', 'opiu')) r(report, menu_id)
      where private.codex_crm_menu(v_permissions, menu_id)
    ))
  );
end;
$$;

create function public.codex_list_crm_records(
  p_token text, p_section text, p_query text, p_limit integer, p_offset integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_section record;
  v_title_id text;
  v_title_field jsonb;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_query text := nullif(btrim(p_query), '');
begin
  perform private.codex_require(p_token);
  select * into v_section from private.codex_crm_visible_sections(private.codex_crm_permissions())
  where section = p_section;
  if not found then
    raise exception 'Раздел CRM недоступен для этой роли' using errcode = '42501';
  end if;
  v_title_id := public.pts_name_field(v_section.entity_id);
  v_title_field := private.codex_field(v_section.definition, v_title_id);
  if not private.codex_crm_field_visible(v_section.access, v_title_field)
    or coalesce(v_title_field -> 'visibilityConditions', '[]'::jsonb) not in ('[]'::jsonb, 'null'::jsonb) then
    v_title_id := null;
  end if;
  return (with page as (
    select r.id, r.field_values ->> v_title_id as title, r.updated_at
    from public.entity_records r
    where r.entity_id = v_section.entity_id
      and (v_section.access ->> 'scope' = 'all' or public.payment_allocation_record_access(r.id, 'read'))
      and (v_query is null or position(lower(v_query) in lower(r.field_values ->> v_title_id)) > 0)
    order by r.updated_at desc, r.id
    limit v_limit + 1 offset v_offset
  ), items as (
    select * from page order by updated_at desc, id limit v_limit
  )
  select jsonb_build_object(
    'section', p_section, 'entityId', v_section.entity_id, 'label', v_section.label,
    'items', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', id, 'title', title, 'updatedAt', updated_at
    )) order by updated_at desc, id) from items), '[]'::jsonb),
    'nextOffset', case when (select count(*) from page) > v_limit then v_offset + v_limit end
  ));
end;
$$;

create function public.codex_get_crm_record(p_token text, p_section text, p_record_id text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_permissions jsonb;
  v_section record;
  v_record public.entity_records;
begin
  perform private.codex_require(p_token);
  v_permissions := private.codex_crm_permissions();
  select * into v_section from private.codex_crm_visible_sections(v_permissions) where section = p_section;
  if not found then
    raise exception 'Раздел CRM недоступен для этой роли' using errcode = '42501';
  end if;
  select * into v_record from public.entity_records r
  where r.entity_id = v_section.entity_id and r.id = p_record_id
    and (v_section.access ->> 'scope' = 'all' or public.payment_allocation_record_access(r.id, 'read'));
  if not found then raise exception 'Карточка не найдена или недоступна' using errcode = '22023'; end if;

  return jsonb_build_object(
    'id', v_record.id, 'section', p_section, 'entityId', v_section.entity_id, 'directAccess', v_section.direct_access,
    'createdAt', v_record.created_at, 'updatedAt', v_record.updated_at,
    'fields', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', f ->> 'name', 'type', f ->> 'type', 'value',
        private.codex_crm_field_value(v_permissions, v_section.definition, f, v_record.field_values ->> (f ->> 'id'))
      ) order by ord)
      from jsonb_array_elements(v_section.definition -> 'fields') with ordinality fields(f, ord)
      where private.codex_crm_field_visible(v_section.access, f)
        and coalesce(f -> 'visibilityConditions', '[]'::jsonb) in ('[]'::jsonb, 'null'::jsonb)
        and f ->> 'type' not in ('file', 'formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours')
        and nullif(btrim(v_record.field_values ->> (f ->> 'id')), '') is not null
    ), '[]'::jsonb)
  );
end;
$$;

-- Existing report RPCs predate the MCP. Validate every mapped source/path
-- before calling them, since they also resolve shared dictionaries and joins.
create function private.codex_crm_check_report_sources(
  p_permissions jsonb, p_config jsonb, p_sources text[]
)
returns void
language plpgsql stable set search_path = ''
as $$
declare
  v_source text;
  v_config jsonb;
  v_entity_id text;
  v_path jsonb;
  v_step record;
  v_definition jsonb;
  v_field jsonb;
begin
  foreach v_source in array p_sources loop
    v_config := p_config -> v_source;
    v_entity_id := nullif(v_config ->> 'entityId', '');
    if v_entity_id is null then continue; end if;
    if private.codex_crm_read_grant(p_permissions, v_entity_id) ->> 'scope' is distinct from 'all'
      or not private.codex_entity_access(p_permissions, v_entity_id, 'read') then
      raise exception 'Для отчёта нужны права чтения на все настроенные источники' using errcode = '42501';
    end if;
    for v_path in select value -> 'path' from jsonb_each(v_config) where jsonb_typeof(value -> 'path') = 'array' loop
      v_entity_id := v_config ->> 'entityId';
      for v_step in select id, ord from jsonb_array_elements_text(v_path) with ordinality as path(id, ord) loop
        select definition into v_definition from public.entities where id = v_entity_id;
        v_field := private.codex_field(v_definition, v_step.id);
        if private.codex_crm_read_grant(p_permissions, v_entity_id) ->> 'scope' is distinct from 'all'
          or not private.codex_crm_field_visible(private.codex_crm_read_grant(p_permissions, v_entity_id), v_field) then
          raise exception 'Одно из полей источника финансового отчёта недоступно' using errcode = '42501';
        end if;
        v_entity_id := v_field ->> 'relationEntityId';
      end loop;
    end loop;
  end loop;
end;
$$;

create function public.codex_get_finance_data(
  p_token text, p_report text, p_from date, p_to date, p_limit integer, p_offset integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_permissions jsonb := private.codex_crm_permissions();
  v_profile text := private.codex_profile_id(v_user);
  v_config jsonb;
  v_slices jsonb;
  v_sources text[];
  v_menu text;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 365 then
    raise exception 'Укажите период до 366 дней включительно' using errcode = '22023';
  end if;
  case p_report
    when 'dds' then
      v_menu := 'finance-dashboards';
      v_sources := array['operations','articles','wallets','legalEntities','projects','plannedReceipts','plannedOutflows'];
    when 'opiu' then
      v_menu := 'opiu';
      v_sources := array['operations','articles','acts'];
    else raise exception 'Выберите финансовый отчёт: dds или opiu' using errcode = '22023';
  end case;
  if v_profile is null or not private.codex_crm_menu(v_permissions, v_menu) then
    raise exception 'Финансовый отчёт недоступен для этой роли' using errcode = '42501';
  end if;
  select config into v_config from public.dds_settings where id = 'default';
  if nullif(v_config #>> '{operations,entityId}', '') is null then
    raise exception 'Настройте источники финансового отчёта в CRM' using errcode = '22023';
  end if;
  perform private.codex_crm_check_report_sources(v_permissions, v_config, v_sources);

  v_slices := case when p_report = 'dds' then public.dds_dashboard_slices(jsonb_build_object('userId', v_profile))
    else public.opiu_report_slices(jsonb_build_object('userId', v_profile)) end;
  return (with entries as materialized (
    select value as item, ord,
      value ->> 'entry_date' as day,
      (value ->> 'amount')::numeric as amount,
      value ->> 'movement' as movement
    from jsonb_array_elements(v_slices -> 'entries') with ordinality as rows(value, ord)
    where value ->> 'entry_date' between p_from::text and p_to::text
  ), page as (
    select * from entries order by day desc, item, ord limit v_limit offset v_offset
  ), totals as (
    select count(*) as count,
      coalesce(sum(amount) filter (where movement = 'Поступление' and item -> 'is_done' = 'true'::jsonb), 0) as income,
      coalesce(sum(amount) filter (where movement = 'Выбытие' and item -> 'is_done' = 'true'::jsonb), 0) as expense
    from entries
  )
  select jsonb_build_object(
    'report', p_report, 'from', p_from, 'to', p_to, 'totalOperations', totals.count,
    'nextOffset', case when totals.count > v_offset + v_limit then v_offset + v_limit end,
    'operations', coalesce((
      select jsonb_agg(jsonb_strip_nulls(item || jsonb_build_object(
        'category_name', (select c ->> 'name' from jsonb_array_elements(v_slices -> 'categories') c
          where c ->> 'id' = item ->> 'category_id' limit 1),
        'wallet_name', (select w ->> 'name' from jsonb_array_elements(v_slices -> 'wallets') w
          where w ->> 'id' = item ->> 'wallet_id' limit 1),
        'project_title', (select p ->> 'name' from jsonb_array_elements(v_slices -> 'projects') p
          where p ->> 'id' = item ->> 'project_id' limit 1)
      )) order by day desc, item, ord)
      from page
    ), '[]'::jsonb)
  ) || case when p_report = 'dds' then jsonb_build_object(
    'postedIncome', totals.income, 'postedExpense', totals.expense,
    'postedNetCashflow', totals.income - totals.expense
  ) else jsonb_build_object(
    'actRevenueWithoutVat', coalesce((select sum((a ->> 'amount_without_vat')::numeric)
      from jsonb_array_elements(v_slices -> 'acts') a
      where a ->> 'act_date' between p_from::text and p_to::text), 0)
  ) end
  from totals);
end;
$$;

create function public.codex_list_payment_allocations(
  p_token text, p_record_id text, p_limit integer, p_offset integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_permissions jsonb;
  v_dds_entity text := (select entity_id from private.codex_crm_sections() where section = 'dds_operations');
  v_stage_entity text := (select entity_id from private.codex_crm_sections() where section = 'contract_stages');
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
begin
  perform private.codex_require(p_token);
  v_permissions := private.codex_crm_permissions();
  if not private.codex_crm_menu(v_permissions, 'payment-calendar')
    or private.codex_crm_read_grant(v_permissions, v_dds_entity) is null
    or private.codex_crm_read_grant(v_permissions, v_stage_entity) is null
    or not exists (select 1 from public.entity_records r where r.id = p_record_id
      and r.entity_id in (v_dds_entity, v_stage_entity)
      and public.payment_allocation_record_access(r.id, 'read')) then
    raise exception 'Данные платёжного календаря недоступны для этой роли' using errcode = '42501';
  end if;
  return (with page as (
    select a.id, a.dds_record_id, a.stage_id, a.part_kind, a.amount, a.created_at
    from public.payment_allocations a
    join public.entity_records dds on dds.id = a.dds_record_id and dds.entity_id = v_dds_entity
    join public.entity_records stage on stage.id = a.stage_id and stage.entity_id = v_stage_entity
    where (a.dds_record_id = p_record_id or a.stage_id = p_record_id)
      and public.payment_allocation_record_access(a.dds_record_id, 'read')
      and public.payment_allocation_record_access(a.stage_id, 'read')
    order by a.created_at desc, a.id limit v_limit + 1 offset v_offset
  )
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(to_jsonb(items) order by created_at desc, id)
      from (select * from page order by created_at desc, id limit v_limit) items), '[]'::jsonb),
    'nextOffset', case when (select count(*) from page) > v_limit then v_offset + v_limit end
  ));
end;
$$;

revoke all on function private.codex_crm_sections(), private.codex_crm_permissions(),
  private.codex_crm_menu(jsonb, text), private.codex_crm_read_grant(jsonb, text),
  private.codex_crm_field_visible(jsonb, jsonb), private.codex_crm_visible_sections(jsonb),
  private.codex_crm_field_value(jsonb, jsonb, jsonb, text),
  private.codex_crm_check_report_sources(jsonb, jsonb, text[])
from public, anon, authenticated, service_role;

revoke all on function public.codex_list_crm_sections(text),
  public.codex_list_crm_records(text, text, text, integer, integer),
  public.codex_get_crm_record(text, text, text),
  public.codex_get_finance_data(text, text, date, date, integer, integer),
  public.codex_list_payment_allocations(text, text, integer, integer)
from public, anon, authenticated, service_role;

grant execute on function public.codex_list_crm_sections(text),
  public.codex_list_crm_records(text, text, text, integer, integer),
  public.codex_get_crm_record(text, text, text),
  public.codex_get_finance_data(text, text, date, date, integer, integer),
  public.codex_list_payment_allocations(text, text, integer, integer)
to service_role;

-- A worker running the previous MCP version may still offer these tools.
create or replace function public.codex_task_delete(p_token text, p_task_id text, p_request_id uuid)
returns jsonb
language plpgsql set search_path = ''
as $$
begin
  raise exception 'Удаление задач через Codex отключено' using errcode = '42501';
end;
$$;

create or replace function public.codex_feed_action(
  p_token text, p_request_id uuid, p_action text, p_id text, p_body text, p_option_ids text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_kind text := 'feed_' || p_action;
  v_result jsonb;
  v_path text;
begin
  if p_action = 'delete_post' then
    raise exception 'Удаление публикаций через Codex отключено' using errcode = '42501';
  end if;
  v_result := private.codex_feed_replay(p_request_id, v_user, v_kind);
  if v_result is not null then return v_result; end if;
  case p_action
    when 'add_comment' then
      v_result := public.feed_add_comment(p_id, p_body);
    when 'edit_comment' then
      v_result := public.feed_edit_comment(p_id, p_body);
    when 'delete_comment' then
      perform public.feed_delete_comment(p_id);
      v_result := jsonb_build_object('commentId', p_id, 'deleted', true);
    when 'vote' then
      v_result := public.feed_vote_poll(p_id, p_option_ids);
    when 'remove_attachment' then
      select a.storage_path into v_path
      from public.feed_attachments a where a.id = p_id for update;
      perform public.feed_remove_attachment(p_id);
      -- Older data can have multiple attachment rows referencing the same object.
      if exists (select 1 from public.feed_attachments where storage_path = v_path) then
        v_path := null;
      end if;
      v_result := jsonb_build_object('attachmentId', p_id, 'deleted', true, 'path', v_path);
    else
      raise exception 'Неизвестное действие ленты' using errcode = '22023';
  end case;
  return private.codex_remember(p_request_id, v_user, v_kind, v_result);
end;
$$;

notify pgrst, 'reload schema';
commit;
