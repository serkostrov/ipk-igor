-- Этапы проекта — те же записи, что этапы договора.
-- Договор остаётся местом создания этапа; проект получает связь автоматически.
-- На вкладке «Этапы» проекта добавление запрещено.
-- Сущности и поля ищутся по настройкам и именам, без литералов id стенда.

create or replace function public.project_stage_norm(p_text text)
returns text
language sql
immutable
as $$
  select public.er_norm_name_e(coalesce(p_text, ''));
$$;

create or replace function public.project_stage_first_id(p_raw text)
returns text
language sql
immutable
as $$
  select nullif(btrim(split_part(replace(coalesce(p_raw, ''), ';', ','), ',', 1)), '');
$$;

create or replace function public.project_stage_has_id(p_raw text, p_id text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_id, '') <> ''
    and exists (
      select 1
      from unnest(string_to_array(replace(coalesce(p_raw, ''), ';', ','), ',')) as t(part)
      where btrim(part) = p_id
    );
$$;

create or replace function public.project_stage_entity_id(p_names text[])
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id text;
begin
  select e.id into v_id
  from public.entities e
  where public.project_stage_norm(e.definition ->> 'name') = any (
      select public.project_stage_norm(n) from unnest(p_names) n
    )
    or public.project_stage_norm(e.definition ->> 'namePlural') = any (
      select public.project_stage_norm(n) from unnest(p_names) n
    )
  order by e.created_at, e.id
  limit 1;
  return v_id;
end;
$$;

create or replace function public.project_stage_field_id(
  p_entity_id text,
  p_name text,
  p_type text default null
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id text;
begin
  if p_entity_id is null then
    return null;
  end if;
  select f ->> 'id' into v_id
  from public.entities e,
    jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb))
      with ordinality as t(f, n)
  where e.id = p_entity_id
    and public.project_stage_norm(f ->> 'name') = public.project_stage_norm(p_name)
    and (p_type is null or f ->> 'type' = p_type)
  order by n
  limit 1;
  return v_id;
end;
$$;

create or replace function public.project_stage_bindings()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := coalesce(
    (select value from public.app_documents where key = 'contract_payment_settings'),
    '{}'::jsonb
  );
  v_stage_entity text := nullif(btrim(v_cfg ->> 'stageEntityId'), '');
  v_contract_entity text := nullif(btrim(v_cfg ->> 'contractEntityId'), '');
  v_deal_entity text := nullif(btrim(v_cfg ->> 'dealEntityId'), '');
  v_project_entity text := public.project_stage_entity_id(array['Проект', 'Проекты']);
  v_stage_contract text := nullif(btrim(v_cfg #>> '{stage,contract}'), '');
  v_stage_project text;
  v_contract_project text;
  v_contract_deal text;
  v_project_deal text;
  v_project_contract text;
begin
  if v_stage_entity is null then
    v_stage_entity := public.project_stage_entity_id(
      array['Этап по договору', 'Этапы по договору']
    );
  end if;
  if v_contract_entity is null then
    v_contract_entity := public.project_stage_entity_id(array['Договор', 'Договоры']);
  end if;
  if v_deal_entity is null then
    v_deal_entity := public.project_stage_entity_id(array['Сделка', 'Сделки']);
  end if;

  if v_stage_contract is null then
    v_stage_contract := public.project_stage_field_id(v_stage_entity, 'Договор', 'relation');
  end if;
  v_stage_project := public.project_stage_field_id(v_stage_entity, 'Проект', 'relation');
  v_contract_project := public.project_stage_field_id(v_contract_entity, 'Проект', 'relation');
  v_contract_deal := public.project_stage_field_id(v_contract_entity, 'Сделка', 'relation');
  v_project_deal := public.project_stage_field_id(v_project_entity, 'Сделка', 'relation');
  v_project_contract := public.project_stage_field_id(v_project_entity, 'Договор', 'relation');

  return jsonb_build_object(
    'stageEntityId', v_stage_entity,
    'contractEntityId', v_contract_entity,
    'dealEntityId', v_deal_entity,
    'projectEntityId', v_project_entity,
    'stageContractFieldId', v_stage_contract,
    'stageProjectFieldId', v_stage_project,
    'contractProjectFieldId', v_contract_project,
    'contractDealFieldId', v_contract_deal,
    'projectDealFieldId', v_project_deal,
    'projectContractFieldId', v_project_contract
  );
end;
$$;

create or replace function public.project_stage_set_relation(
  p_record_id text,
  p_field_id text,
  p_value text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_record_id is null or p_field_id is null then
    return;
  end if;
  update public.entity_records
  set field_values = jsonb_set(
        coalesce(field_values, '{}'::jsonb),
        array[p_field_id],
        to_jsonb(coalesce(p_value, '')),
        true
      ),
      updated_at = now()
  where id = p_record_id
    and coalesce(field_values ->> p_field_id, '') is distinct from coalesce(p_value, '');
end;
$$;

create or replace function public.project_stage_unique_record_id(
  p_entity_id text,
  p_field_id text,
  p_value text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ids text[];
begin
  if p_entity_id is null or p_field_id is null or coalesce(p_value, '') = '' then
    return null;
  end if;
  select array_agg(r.id order by r.id)
    into v_ids
  from public.entity_records r
  where r.entity_id = p_entity_id
    and public.project_stage_has_id(r.field_values ->> p_field_id, p_value);
  if v_ids is null or coalesce(array_length(v_ids, 1), 0) <> 1 then
    return null;
  end if;
  return v_ids[1];
end;
$$;

create or replace function public.sync_contract_stages_to_project(p_contract_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_b jsonb := public.project_stage_bindings();
  v_contract public.entity_records%rowtype;
  v_project_id text;
  v_stage record;
  v_stage_project text;
begin
  if p_contract_id is null
     or v_b ->> 'stageEntityId' is null
     or v_b ->> 'contractEntityId' is null
     or v_b ->> 'projectEntityId' is null
     or v_b ->> 'stageContractFieldId' is null
     or v_b ->> 'stageProjectFieldId' is null then
    return;
  end if;

  select * into v_contract
  from public.entity_records
  where id = p_contract_id
    and entity_id = v_b ->> 'contractEntityId';
  if not found then
    return;
  end if;

  v_project_id := public.project_stage_first_id(
    v_contract.field_values ->> (v_b ->> 'contractProjectFieldId')
  );
  if v_project_id is null and v_b ->> 'projectContractFieldId' is not null then
    v_project_id := public.project_stage_unique_record_id(
      v_b ->> 'projectEntityId',
      v_b ->> 'projectContractFieldId',
      p_contract_id
    );
  end if;

  if v_project_id is null then
    return;
  end if;
  if not exists (
    select 1
    from public.entity_records
    where id = v_project_id
      and entity_id = v_b ->> 'projectEntityId'
  ) then
    return;
  end if;

  perform set_config('project_stages.syncing', '1', true);

  for v_stage in
    select r.id, r.field_values
    from public.entity_records r
    where r.entity_id = v_b ->> 'stageEntityId'
      and public.project_stage_has_id(
        r.field_values ->> (v_b ->> 'stageContractFieldId'),
        p_contract_id
      )
  loop
    v_stage_project := public.project_stage_first_id(
      v_stage.field_values ->> (v_b ->> 'stageProjectFieldId')
    );
    if v_stage_project is null then
      perform public.project_stage_set_relation(
        v_stage.id,
        v_b ->> 'stageProjectFieldId',
        v_project_id
      );
    end if;
  end loop;
end;
$$;

create or replace function public.sync_project_stages_from_contract(p_project_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_b jsonb := public.project_stage_bindings();
  v_project public.entity_records%rowtype;
  v_contract_id text;
begin
  if p_project_id is null
     or v_b ->> 'projectEntityId' is null
     or v_b ->> 'contractEntityId' is null then
    return;
  end if;

  select * into v_project
  from public.entity_records
  where id = p_project_id
    and entity_id = v_b ->> 'projectEntityId';
  if not found then
    return;
  end if;

  if v_b ->> 'contractProjectFieldId' is not null then
    v_contract_id := public.project_stage_unique_record_id(
      v_b ->> 'contractEntityId',
      v_b ->> 'contractProjectFieldId',
      p_project_id
    );
  end if;
  if v_contract_id is null and v_b ->> 'projectContractFieldId' is not null then
    v_contract_id := public.project_stage_first_id(
      v_project.field_values ->> (v_b ->> 'projectContractFieldId')
    );
  end if;

  if v_contract_id is not null then
    perform public.sync_contract_stages_to_project(v_contract_id);
  end if;
end;
$$;

create or replace function public.project_stages_on_record_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_b jsonb := public.project_stage_bindings();
  v_contract_id text;
begin
  if current_setting('project_stages.syncing', true) = '1' then
    return new;
  end if;

  if new.entity_id = v_b ->> 'stageEntityId' then
    v_contract_id := public.project_stage_first_id(
      new.field_values ->> (v_b ->> 'stageContractFieldId')
    );
    if v_contract_id is not null then
      perform public.sync_contract_stages_to_project(v_contract_id);
    end if;
    return new;
  end if;

  if new.entity_id = v_b ->> 'contractEntityId' then
    perform public.sync_contract_stages_to_project(new.id);
    return new;
  end if;

  if new.entity_id = v_b ->> 'projectEntityId' then
    perform public.sync_project_stages_from_contract(new.id);
    return new;
  end if;

  return new;
end;
$$;

drop trigger if exists entity_records_project_stages_sync on public.entity_records;
create trigger entity_records_project_stages_sync
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.project_stages_on_record_change();

do $schema$
declare
  v_b jsonb := public.project_stage_bindings();
  v_project_id text := v_b ->> 'projectEntityId';
  v_stage_id text := v_b ->> 'stageEntityId';
  v_stage_project text := v_b ->> 'stageProjectFieldId';
  v_def jsonb;
  v_tabs jsonb := '[]'::jsonb;
  v_tab jsonb;
  v_changed boolean := false;
  v_next int;
  v_contract record;
  v_project record;
begin
  if v_project_id is not null and v_stage_id is not null then
    select definition into v_def
    from public.entities
    where id = v_project_id
    for update;

    if v_def is not null then
      for v_tab in
        select t
        from jsonb_array_elements(coalesce(v_def -> 'tabs', '[]'::jsonb))
          with ordinality as x(t, n)
        order by n
      loop
        if coalesce(v_tab ->> 'kind', '') = 'entity'
           and v_tab ->> 'linkedEntityId' = v_stage_id
           and (
             public.project_stage_norm(v_tab ->> 'name') = 'этапы'
             or (
               v_stage_project is not null
               and v_tab ->> 'parentLinkFieldId' = v_stage_project
             )
           )
           and coalesce((v_tab ->> 'disableCreate')::boolean, false) is not true then
          v_tab := v_tab || jsonb_build_object('disableCreate', true);
          v_changed := true;
        end if;
        v_tabs := v_tabs || jsonb_build_array(v_tab);
      end loop;

      if v_changed then
        v_def := jsonb_set(v_def, '{tabs}', v_tabs, true);
        v_next := coalesce(
          (select published_version from public.entities where id = v_project_id),
          1
        ) + 1;
        update public.entities
        set definition = v_def,
            published_version = v_next,
            updated_at = now()
        where id = v_project_id;
        insert into public.entity_schema_versions (entity_id, version, definition, message)
        values (
          v_project_id,
          v_next,
          v_def,
          'Этапы проекта приходят из договора, добавление на проекте запрещено'
        )
        on conflict (entity_id, version) do nothing;
      end if;
    end if;
  end if;

  if v_b ->> 'contractEntityId' is not null then
    for v_contract in
      select id
      from public.entity_records
      where entity_id = v_b ->> 'contractEntityId'
    loop
      perform public.sync_contract_stages_to_project(v_contract.id);
    end loop;
  end if;

  if v_project_id is not null then
    for v_project in
      select id
      from public.entity_records
      where entity_id = v_project_id
    loop
      perform public.sync_project_stages_from_contract(v_project.id);
    end loop;
  end if;
end;
$schema$;

revoke all on function public.project_stage_bindings() from public, anon, authenticated;
revoke all on function public.sync_contract_stages_to_project(text) from public, anon, authenticated;
revoke all on function public.sync_project_stages_from_contract(text) from public, anon, authenticated;
grant execute on function public.project_stage_bindings() to service_role;
grant execute on function public.sync_contract_stages_to_project(text) to service_role;
grant execute on function public.sync_project_stages_from_contract(text) to service_role;
