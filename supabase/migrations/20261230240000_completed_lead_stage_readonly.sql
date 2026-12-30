-- Завершённый лид (стадия с final=true) и данные его этапов
-- остаются только для чтения: сам лид, протокол запуска, разбор ТКП,
-- расчёты отделов. Сделка и договор при этом не блокируются.

create or replace function public.er_field_by_norm_name(
  p_def jsonb,
  p_name text,
  p_type text default null
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_f jsonb;
  v_wanted text := public.er_norm_name_e(p_name);
begin
  if p_def is null then
    return null;
  end if;
  for v_f in
    select f from jsonb_array_elements(public.er_entity_fields(p_def)) as f
  loop
    if p_type is not null and coalesce(v_f ->> 'type', '') <> p_type then
      continue;
    end if;
    if public.er_norm_name_e(coalesce(v_f ->> 'name', '')) = v_wanted then
      return v_f;
    end if;
  end loop;
  return null;
end;
$$;

create or replace function public.er_entity_name_text(p_def jsonb)
returns text
language sql
immutable
as $$
  select public.er_norm_name_e(
    coalesce(p_def ->> 'name', '') || ' ' || coalesce(p_def ->> 'namePlural', '')
  );
$$;

create or replace function public.er_is_leads_def(p_def jsonb)
returns boolean
language sql
immutable
as $$
  select public.er_entity_name_text(p_def) in ('лид', 'лиды', 'лид лиды')
      or public.er_entity_name_text(p_def) like 'лид %';
$$;

create or replace function public.er_is_lead_stage_artifact_def(p_def jsonb)
returns boolean
language sql
immutable
as $$
  select
    public.er_entity_name_text(p_def) like '%протокол запуска%'
    or (
      public.er_entity_name_text(p_def) like '%разбор%'
      and public.er_entity_name_text(p_def) like '%ткп%'
    )
    or (
      public.er_entity_name_text(p_def) like '%отдел%'
      and public.er_entity_name_text(p_def) like '%расчет%'
    );
$$;

create or replace function public.er_lead_is_closed(
  p_lead_def jsonb,
  p_values jsonb
)
returns boolean
language plpgsql
stable
as $$
declare
  v_stage jsonb;
  v_raw text;
  v_ids text[];
  v_opt jsonb;
begin
  if p_lead_def is null or not public.er_is_leads_def(p_lead_def) then
    return false;
  end if;
  v_stage := public.er_field_by_norm_name(p_lead_def, 'стадия', 'list');
  if v_stage is null then
    return false;
  end if;
  v_raw := coalesce(p_values ->> (v_stage ->> 'id'), '');
  v_ids := public.er_relation_ids(v_raw);
  if cardinality(v_ids) = 0 and btrim(v_raw) <> '' then
    v_ids := array[btrim(v_raw)];
  end if;
  if cardinality(v_ids) = 0 then
    return false;
  end if;
  for v_opt in
    select o from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb)) as o
  loop
    if coalesce(v_opt ->> 'id', '') = v_ids[1]
       and coalesce((v_opt ->> 'final')::boolean, false) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

create or replace function public.er_find_leads_def()
returns jsonb
language plpgsql
stable
as $$
declare
  v_def jsonb;
begin
  select e.definition into v_def
  from public.entities e
  where public.er_is_leads_def(e.definition)
  limit 1;
  return v_def;
end;
$$;

create or replace function public.er_record_lead_id(
  p_def jsonb,
  p_values jsonb
)
returns text
language plpgsql
stable
as $$
declare
  v_field jsonb;
  v_ids text[];
begin
  v_field := public.er_field_by_norm_name(p_def, 'лид', 'relation');
  if v_field is null then
    v_field := public.er_field_by_norm_name(p_def, 'лиды', 'relation');
  end if;
  if v_field is null then
    return null;
  end if;
  v_ids := public.er_relation_ids(coalesce(p_values ->> (v_field ->> 'id'), ''));
  if cardinality(v_ids) = 0 then
    return null;
  end if;
  return v_ids[1];
end;
$$;

create or replace function public.er_is_completed_lead_locked(
  p_entity_id text,
  p_values jsonb
)
returns boolean
language plpgsql
stable
as $$
declare
  v_def jsonb;
  v_lead_def jsonb;
  v_lead_id text;
  v_lead_values jsonb;
  v_tkp_field jsonb;
  v_tkp_id text;
  v_tkp_def jsonb;
  v_tkp_values jsonb;
begin
  v_def := public.er_entity_def(p_entity_id);
  if v_def is null then
    return false;
  end if;

  if public.er_is_leads_def(v_def) then
    return public.er_lead_is_closed(v_def, coalesce(p_values, '{}'::jsonb));
  end if;

  if not public.er_is_lead_stage_artifact_def(v_def) then
    return false;
  end if;

  v_lead_def := public.er_find_leads_def();
  if v_lead_def is null then
    return false;
  end if;

  v_lead_id := public.er_record_lead_id(v_def, coalesce(p_values, '{}'::jsonb));

  if v_lead_id is null then
    v_tkp_field := public.er_field_by_norm_name(v_def, 'разбор ткп', 'relation');
    if v_tkp_field is not null then
      v_tkp_id := (public.er_relation_ids(coalesce(p_values ->> (v_tkp_field ->> 'id'), '')))[1];
    end if;
    if v_tkp_id is not null then
      select e.definition into v_tkp_def
      from public.entities e
      where public.er_entity_name_text(e.definition) like '%разбор%'
        and public.er_entity_name_text(e.definition) like '%ткп%'
      limit 1;
      if v_tkp_def is not null then
        select r.field_values into v_tkp_values
        from public.entity_records r
        where r.id = v_tkp_id;
        v_lead_id := public.er_record_lead_id(v_tkp_def, coalesce(v_tkp_values, '{}'::jsonb));
      end if;
    end if;
  end if;

  if v_lead_id is null then
    return false;
  end if;

  select r.field_values into v_lead_values
  from public.entity_records r
  where r.id = v_lead_id;

  return public.er_lead_is_closed(v_lead_def, coalesce(v_lead_values, '{}'::jsonb));
end;
$$;

create or replace function public.er_guard_completed_lead_writes()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if public.er_is_completed_lead_locked(old.entity_id, coalesce(old.field_values, '{}'::jsonb)) then
      raise exception 'Completed lead stage data is read-only'
        using errcode = 'P0001', detail = 'er_forbidden';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    -- Новый лид можно создать сразу в финальной стадии; нельзя добавлять
    -- протокол / разбор / расчёт к уже закрытому лиду.
    if public.er_is_lead_stage_artifact_def(public.er_entity_def(new.entity_id))
       and public.er_is_completed_lead_locked(new.entity_id, coalesce(new.field_values, '{}'::jsonb)) then
      raise exception 'Completed lead stage data is read-only'
        using errcode = 'P0001', detail = 'er_forbidden';
    end if;
    return new;
  end if;

  -- UPDATE: current (old) closed state is what matters, so the closing
  -- transition itself still succeeds. Artifacts must not be attached to an
  -- already closed lead after insert.
  if public.er_is_completed_lead_locked(old.entity_id, coalesce(old.field_values, '{}'::jsonb))
     and new.field_values is distinct from old.field_values then
    raise exception 'Completed lead stage data is read-only'
      using errcode = 'P0001', detail = 'er_forbidden';
  end if;
  if public.er_is_lead_stage_artifact_def(public.er_entity_def(new.entity_id))
     and public.er_is_completed_lead_locked(new.entity_id, coalesce(new.field_values, '{}'::jsonb))
     and new.field_values is distinct from old.field_values then
    raise exception 'Completed lead stage data is read-only'
      using errcode = 'P0001', detail = 'er_forbidden';
  end if;
  return new;
end;
$$;

drop trigger if exists er_guard_completed_lead_writes on public.entity_records;
create trigger er_guard_completed_lead_writes
before insert or update or delete on public.entity_records
for each row
execute function public.er_guard_completed_lead_writes();
