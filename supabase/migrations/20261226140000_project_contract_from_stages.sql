-- Договор проекта показывается по связи «Договор → Проект».
-- Если этапы проекта однозначно принадлежат одному договору, а договор ещё
-- не привязан к другому проекту, связь восстанавливается. Чужие связи не
-- перезаписываются, договор по сделке не угадывается.

create or replace function public.project_stage_unique_ids(p_ids text[])
returns text
language sql
immutable
as $$
  select case
    when coalesce(array_length(p_ids, 1), 0) = 1 then p_ids[1]
    else null
  end;
$$;

create or replace function public.project_stage_contract_project_from_stages(
  p_contract_id text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_b jsonb := public.project_stage_bindings();
  v_ids text[];
begin
  if p_contract_id is null
     or v_b ->> 'stageEntityId' is null
     or v_b ->> 'stageContractFieldId' is null
     or v_b ->> 'stageProjectFieldId' is null then
    return null;
  end if;

  select array_agg(distinct project_id order by project_id)
    into v_ids
  from (
    select public.project_stage_first_id(
      r.field_values ->> (v_b ->> 'stageProjectFieldId')
    ) as project_id
    from public.entity_records r
    where r.entity_id = v_b ->> 'stageEntityId'
      and public.project_stage_has_id(
        r.field_values ->> (v_b ->> 'stageContractFieldId'),
        p_contract_id
      )
  ) s
  where s.project_id is not null;

  return public.project_stage_unique_ids(v_ids);
end;
$$;

create or replace function public.project_stage_project_contract_from_stages(
  p_project_id text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_b jsonb := public.project_stage_bindings();
  v_ids text[];
begin
  if p_project_id is null
     or v_b ->> 'stageEntityId' is null
     or v_b ->> 'stageContractFieldId' is null
     or v_b ->> 'stageProjectFieldId' is null then
    return null;
  end if;

  select array_agg(distinct contract_id order by contract_id)
    into v_ids
  from (
    select public.project_stage_first_id(
      r.field_values ->> (v_b ->> 'stageContractFieldId')
    ) as contract_id
    from public.entity_records r
    where r.entity_id = v_b ->> 'stageEntityId'
      and public.project_stage_has_id(
        r.field_values ->> (v_b ->> 'stageProjectFieldId'),
        p_project_id
      )
  ) s
  where s.contract_id is not null;

  return public.project_stage_unique_ids(v_ids);
end;
$$;

create or replace function public.project_stage_bind_contract_project(
  p_contract_id text,
  p_project_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_b jsonb := public.project_stage_bindings();
  v_contract public.entity_records%rowtype;
  v_project public.entity_records%rowtype;
  v_contract_project text;
  v_project_contract text;
  v_linked_contract text;
begin
  if p_contract_id is null
     or p_project_id is null
     or v_b ->> 'contractEntityId' is null
     or v_b ->> 'projectEntityId' is null then
    return false;
  end if;

  select * into v_contract
  from public.entity_records
  where id = p_contract_id
    and entity_id = v_b ->> 'contractEntityId';
  if not found then
    return false;
  end if;

  select * into v_project
  from public.entity_records
  where id = p_project_id
    and entity_id = v_b ->> 'projectEntityId';
  if not found then
    return false;
  end if;

  if v_b ->> 'contractProjectFieldId' is not null then
    v_contract_project := public.project_stage_first_id(
      v_contract.field_values ->> (v_b ->> 'contractProjectFieldId')
    );
    if v_contract_project is not null and v_contract_project <> p_project_id then
      return false;
    end if;

    v_linked_contract := public.project_stage_unique_record_id(
      v_b ->> 'contractEntityId',
      v_b ->> 'contractProjectFieldId',
      p_project_id
    );
    if v_linked_contract is not null and v_linked_contract <> p_contract_id then
      return false;
    end if;
    if v_linked_contract is null and exists (
      select 1
      from public.entity_records r
      where r.entity_id = v_b ->> 'contractEntityId'
        and r.id <> p_contract_id
        and public.project_stage_has_id(
          r.field_values ->> (v_b ->> 'contractProjectFieldId'),
          p_project_id
        )
    ) then
      return false;
    end if;
  end if;

  if v_b ->> 'projectContractFieldId' is not null then
    v_project_contract := public.project_stage_first_id(
      v_project.field_values ->> (v_b ->> 'projectContractFieldId')
    );
    if v_project_contract is not null and v_project_contract <> p_contract_id then
      return false;
    end if;
  end if;

  perform set_config('project_stages.syncing', '1', true);

  if v_b ->> 'contractProjectFieldId' is not null
     and v_contract_project is null then
    perform public.project_stage_set_relation(
      p_contract_id,
      v_b ->> 'contractProjectFieldId',
      p_project_id
    );
  end if;

  if v_b ->> 'projectContractFieldId' is not null
     and v_project_contract is null then
    perform public.project_stage_set_relation(
      p_project_id,
      v_b ->> 'projectContractFieldId',
      p_contract_id
    );
  end if;

  return true;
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
    v_project_id := public.project_stage_contract_project_from_stages(p_contract_id);
  end if;

  if v_project_id is null then
    return;
  end if;
  if not public.project_stage_bind_contract_project(p_contract_id, v_project_id) then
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
  if v_contract_id is null then
    v_contract_id := public.project_stage_project_contract_from_stages(p_project_id);
  end if;

  if v_contract_id is not null then
    perform public.sync_contract_stages_to_project(v_contract_id);
  end if;
end;
$$;

do $backfill$
declare
  v_b jsonb := public.project_stage_bindings();
  v_contract record;
  v_project record;
begin
  if v_b ->> 'contractEntityId' is not null then
    for v_contract in
      select id
      from public.entity_records
      where entity_id = v_b ->> 'contractEntityId'
    loop
      perform public.sync_contract_stages_to_project(v_contract.id);
    end loop;
  end if;

  if v_b ->> 'projectEntityId' is not null then
    for v_project in
      select id
      from public.entity_records
      where entity_id = v_b ->> 'projectEntityId'
    loop
      perform public.sync_project_stages_from_contract(v_project.id);
    end loop;
  end if;
end;
$backfill$;

revoke all on function public.project_stage_unique_ids(text[]) from public, anon, authenticated;
revoke all on function public.project_stage_contract_project_from_stages(text) from public, anon, authenticated;
revoke all on function public.project_stage_project_contract_from_stages(text) from public, anon, authenticated;
revoke all on function public.project_stage_bind_contract_project(text, text) from public, anon, authenticated;
revoke all on function public.sync_contract_stages_to_project(text) from public, anon, authenticated;
revoke all on function public.sync_project_stages_from_contract(text) from public, anon, authenticated;
grant execute on function public.project_stage_unique_ids(text[]) to service_role;
grant execute on function public.project_stage_contract_project_from_stages(text) to service_role;
grant execute on function public.project_stage_project_contract_from_stages(text) to service_role;
grant execute on function public.project_stage_bind_contract_project(text, text) to service_role;
grant execute on function public.sync_contract_stages_to_project(text) to service_role;
grant execute on function public.sync_project_stages_from_contract(text) to service_role;
