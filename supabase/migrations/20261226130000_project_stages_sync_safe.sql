-- Уточнение синхронизации этапов: проект берётся только из уже существующей
-- связи договора, пустое поле «Проект» у этапа заполняется, чужая связь не
-- перезаписывается. Договор со сделкой автоматически не связывается.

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

do $backfill$
declare
  v_b jsonb := public.project_stage_bindings();
  v_contract record;
begin
  if v_b ->> 'contractEntityId' is null then
    return;
  end if;
  for v_contract in
    select id
    from public.entity_records
    where entity_id = v_b ->> 'contractEntityId'
  loop
    perform public.sync_contract_stages_to_project(v_contract.id);
  end loop;
end;
$backfill$;
