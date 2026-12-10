begin;

-- Build display paths from the sidebar menu document (e.g. «ИПК / Задачи»)
-- so Codex can tell apart sections with identical names without hardcoding IDs.
create or replace function private.codex_crm_menu_paths()
returns table (entity_id text, menu_path text, menu_label text)
language sql stable set search_path = ''
as $$
  with recursive walk(entry, prefix, depth) as (
    select item, ''::text, 0
    from public.app_documents d
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(d.value -> 'entries') = 'array'
        then d.value -> 'entries' else '[]'::jsonb end
    ) item
    where d.key = 'menu'
    union all
    select child,
      concat_ws(
        ' / ',
        nullif(walk.prefix, ''),
        coalesce(
          nullif(btrim(walk.entry ->> 'title'), ''),
          nullif(btrim(walk.entry ->> 'label'), '')
        )
      ),
      walk.depth + 1
    from walk
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(walk.entry -> 'entries') = 'array'
        then walk.entry -> 'entries' else '[]'::jsonb end
    ) child
    where walk.depth < 8
  )
  select distinct on (entry ->> 'id')
    entry ->> 'id' as entity_id,
    case
      when nullif(prefix, '') is not null
        then prefix || ' / ' || coalesce(nullif(btrim(entry ->> 'label'), ''), entry ->> 'id')
      else nullif(btrim(entry ->> 'label'), '')
    end as menu_path,
    nullif(btrim(entry ->> 'label'), '') as menu_label
  from walk
  where entry ->> 'type' = 'item'
    and nullif(btrim(entry ->> 'id'), '') is not null
  order by entry ->> 'id', depth;
$$;

-- Replace the hardcoded entity allowlist with dynamic discovery from entities,
-- role permissions, sidebar menu, linked tabs, and finance/calendar settings.
drop function if exists private.codex_crm_visible_sections(jsonb);
drop function if exists private.codex_crm_sections();

create function private.codex_crm_visible_sections(p_permissions jsonb)
returns table (
  section text,
  entity_id text,
  label text,
  menu_path text,
  parent_entity_id text,
  definition jsonb,
  access jsonb,
  direct_access boolean
)
language sql stable set search_path = ''
as $$
  with recursive
    menu_paths as (
      select mp.entity_id, mp.menu_path, mp.menu_label
      from private.codex_crm_menu_paths() mp
    ),
    excluded as (
      -- Protect PII in system users (passport, SNILS, INN, address) and its
      -- sub-entities (hourly rates), and skip internal time-tracking sessions.
      select e.id
      from public.entities e
      left join public.entities parent
        on parent.id = nullif(btrim(e.definition ->> 'parentEntityId'), '')
      where coalesce(e.definition ->> 'systemKey', '') = 'users'
         or e.id = 'entity-system-users'
         or coalesce(parent.definition ->> 'systemKey', '') = 'users'
         or coalesce(e.definition ->> 'parentEntityId', '') = 'entity-system-users'
         or exists (
           select 1
           from public.entities owner
           where owner.definition #>> '{timeTracking,entryEntityId}' = e.id
         )
    ),
    calendar_sources as (
      select nullif(btrim(kv.val), '') as entity_id
      from public.app_documents d
      cross join lateral jsonb_each_text(
        case when jsonb_typeof(d.value) = 'object' then d.value else '{}'::jsonb end
      ) kv(k, val)
      where d.key = 'contract_payment_settings'
        and kv.k like '%EntityId'
        and nullif(btrim(kv.val), '') is not null
        and private.codex_crm_menu(p_permissions, 'payment-calendar')
    ),
    dds_sources as (
      select nullif(btrim(kv.val ->> 'entityId'), '') as entity_id
      from public.dds_settings s
      cross join lateral jsonb_each(
        case when jsonb_typeof(s.config) = 'object' then s.config else '{}'::jsonb end
      ) kv(k, val)
      where s.id = 'default'
        and jsonb_typeof(kv.val) = 'object'
        and nullif(btrim(kv.val ->> 'entityId'), '') is not null
        and (
          private.codex_crm_menu(p_permissions, 'finance-dashboards')
          or private.codex_crm_menu(p_permissions, 'opiu')
        )
    ),
    seed_reachable as (
      select
        e.id as entity_id,
        (
          private.codex_crm_menu(p_permissions, e.id)
          and not (coalesce(e.definition -> 'views', '[]'::jsonb) ? 'internal')
          and nullif(btrim(e.definition ->> 'parentEntityId'), '') is null
        ) as direct_access
      from public.entities e
      where e.id not in (select id from excluded)
        and (
          private.codex_crm_menu(p_permissions, e.id)
          or e.id in (select cs.entity_id from calendar_sources cs)
          or e.id in (select ds.entity_id from dds_sources ds)
        )
    ),
    reachable(entity_id, direct_access, depth) as (
      select sr.entity_id, sr.direct_access, 0
      from seed_reachable sr
      union all
      select child.id, false, r.depth + 1
      from reachable r
      join public.entities parent on parent.id = r.entity_id
      join public.entities child
        on child.id not in (select id from excluded)
        and (
          nullif(btrim(child.definition ->> 'parentEntityId'), '') = parent.id
          or exists (
            select 1
            from jsonb_array_elements(
              case when jsonb_typeof(parent.definition -> 'tabs') = 'array'
                then parent.definition -> 'tabs' else '[]'::jsonb end
            ) tab
            where tab ->> 'kind' = 'entity'
              and tab ->> 'linkedEntityId' = child.id
              and coalesce(tab ->> 'showOnRecord', 'true') <> 'false'
          )
        )
      where r.depth < 2
        and private.codex_crm_read_grant(p_permissions, parent.id) is not null
    ),
    dedup_reachable as (
      select r.entity_id, bool_or(r.direct_access) as direct_access
      from reachable r
      group by r.entity_id
    )
  select
    e.id as section,
    e.id as entity_id,
    coalesce(
      mp.menu_label,
      nullif(btrim(e.definition ->> 'namePlural'), ''),
      nullif(btrim(e.definition ->> 'name'), ''),
      e.id
    ) as label,
    mp.menu_path,
    nullif(btrim(e.definition ->> 'parentEntityId'), '') as parent_entity_id,
    e.definition,
    grant_data.access,
    dr.direct_access
  from dedup_reachable dr
  join public.entities e on e.id = dr.entity_id
  left join menu_paths mp on mp.entity_id = e.id
  cross join lateral (select private.codex_crm_read_grant(p_permissions, e.id) as access) grant_data
  where grant_data.access is not null;
$$;

create or replace function public.codex_list_crm_sections(p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_permissions jsonb;
begin
  perform private.codex_require(p_token);
  v_permissions := private.codex_crm_permissions();
  return jsonb_build_object(
    'sections', coalesce((
      select jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object(
          'section', section,
          'entityId', entity_id,
          'label', label,
          'menuPath', menu_path,
          'parentEntityId', parent_entity_id
        ))
        order by coalesce(menu_path, label), label, section
      )
      from private.codex_crm_visible_sections(v_permissions)
    ), '[]'::jsonb),
    'financeReports', to_jsonb(array(
      select report from (values ('dds', 'finance-dashboards'), ('opiu', 'opiu')) r(report, menu_id)
      where private.codex_crm_menu(v_permissions, menu_id)
    ))
  );
end;
$$;

create or replace function public.codex_list_payment_allocations(
  p_token text, p_record_id text, p_limit integer, p_offset integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_permissions jsonb;
  v_cps jsonb := (select value from public.app_documents where key = 'contract_payment_settings');
  v_dds_entity text := coalesce(
    nullif(btrim(v_cps ->> 'ddsEntityId'), ''),
    (select nullif(btrim(config #>> '{operations,entityId}'), '') from public.dds_settings where id = 'default')
  );
  v_stage_entity text := nullif(btrim(v_cps ->> 'stageEntityId'), '');
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
begin
  perform private.codex_require(p_token);
  v_permissions := private.codex_crm_permissions();
  if v_dds_entity is null or v_stage_entity is null then
    raise exception 'Настройте источники платёжного календаря в CRM' using errcode = '22023';
  end if;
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

revoke all on function private.codex_crm_menu_paths(),
  private.codex_crm_visible_sections(jsonb)
from public, anon, authenticated, service_role;

revoke all on function public.codex_list_crm_sections(text),
  public.codex_list_payment_allocations(text, text, integer, integer)
from public, anon, authenticated, service_role;

grant execute on function public.codex_list_crm_sections(text),
  public.codex_list_payment_allocations(text, text, integer, integer)
to service_role;

notify pgrst, 'reload schema';
commit;
