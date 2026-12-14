-- Sequential record numbers: «ДС00001» for DDS operations, «З000001» for
-- payment requests.
--
-- The database owns the number. `entity_record_numbering` says which field of
-- which entity is numbered, with its prefix, width and counter; a trigger on
-- entity_records gives every new record the next number and keeps it on
-- update, so no client (form, copy, automation, import) can set or change it,
-- and two records created at once never share a number. Another entity gets
-- numbering by adding a row here and a field marked `autoNumber`.
--
-- The field itself is an ordinary text field flagged `autoNumber: true` in
-- the entity definition: the client shows it read-only, keeps it out of the
-- create form and out of copies. Existing records are numbered by creation
-- date; new ones continue from there.

begin;

create table if not exists public.entity_record_numbering (
  entity_id text primary key references public.entities (id) on delete cascade,
  field_id text not null,
  prefix text not null,
  width int not null check (width between 1 and 18),
  last_value bigint not null default 0 check (last_value >= 0)
);

-- Only the trigger (security definer) reads and moves the counters.
alter table public.entity_record_numbering enable row level security;

create or replace function public.entity_record_number_format(
  p_prefix text,
  p_width int,
  p_value bigint
) returns text
language sql
immutable
as $$
  -- lpad would cut a number longer than the width: keep all its digits.
  select p_prefix || case
    when length(p_value::text) >= p_width then p_value::text
    else lpad(p_value::text, p_width, '0')
  end;
$$;

create or replace function public.entity_record_number_assign()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg public.entity_record_numbering%rowtype;
  v_next bigint;
begin
  select * into v_cfg
  from public.entity_record_numbering
  where entity_id = new.entity_id;
  if not found then
    return new;
  end if;

  -- A number never changes once given.
  if tg_op = 'UPDATE' and coalesce(old.field_values ->> v_cfg.field_id, '') <> '' then
    new.field_values := coalesce(new.field_values, '{}'::jsonb)
      || jsonb_build_object(v_cfg.field_id, old.field_values -> v_cfg.field_id);
    return new;
  end if;

  -- The row lock on the counter serializes concurrent inserts.
  update public.entity_record_numbering
  set last_value = last_value + 1
  where entity_id = new.entity_id
  returning last_value into v_next;

  new.field_values := coalesce(new.field_values, '{}'::jsonb)
    || jsonb_build_object(
      v_cfg.field_id,
      public.entity_record_number_format(v_cfg.prefix, v_cfg.width, v_next)
    );
  return new;
end;
$$;

do $migration$
declare
  v_targets jsonb := jsonb_build_array(
    jsonb_build_object(
      'entityId', (
        select config #>> '{operations,entityId}'
        from public.dds_settings
        where id = 'default'
      ),
      'fieldId', 'field-e6010779-93e3-47e4-8efa-96855488f152',
      'prefix', 'ДС',
      'width', 5
    ),
    jsonb_build_object(
      'entityId', 'entity-2b29a77b-e6a5-491d-aed7-46b209f10070',
      'fieldId', 'field-0de34b6d-a960-41c4-a80f-d666e54bb197',
      'prefix', 'З',
      'width', 6
    )
  );
  v_target jsonb;
  v_entity_id text;
  v_field_id text;
  v_prefix text;
  v_width int;
  v_def jsonb;
  v_next_version int;
  v_count bigint;
begin
  -- Numbering existing records is not a user's edit: the automation and
  -- notification triggers skip writes marked like the automation executor's
  -- own (so no «recordUpdated» process fires per record). Transaction-local:
  -- reset at commit.
  perform set_config('automation.execution_depth', '1', true);

  for v_target in select * from jsonb_array_elements(v_targets)
  loop
    v_entity_id := nullif(btrim(coalesce(v_target ->> 'entityId', '')), '');
    v_field_id := v_target ->> 'fieldId';
    v_prefix := v_target ->> 'prefix';
    v_width := (v_target ->> 'width')::int;

    if v_entity_id is null then
      raise notice 'record numbering: % — entity is not configured, skipped', v_prefix;
      continue;
    end if;

    select definition into v_def
    from public.entities
    where id = v_entity_id
    for update;
    if not found then
      raise notice 'record numbering: entity % not found, skipped', v_entity_id;
      continue;
    end if;

    -- The «Номер» field, unless an earlier run added it.
    if not exists (
      select 1
      from jsonb_array_elements(coalesce(v_def -> 'fields', '[]'::jsonb)) f
      where f ->> 'id' = v_field_id
    ) then
      v_def := jsonb_set(
        v_def,
        '{fields}',
        coalesce(v_def -> 'fields', '[]'::jsonb) || jsonb_build_array(
          jsonb_build_object(
            'id', v_field_id,
            'name', 'Номер',
            'type', 'text',
            'autoNumber', true,
            'hint', 'Присваивается автоматически при создании',
            'group', '',
            'tabId', 'overview',
            'required', false,
            'locked', false,
            -- System field: no delete, no type change, layout edits only.
            'systemKey', 'recordNumber',
            'showInTable', true,
            'showInFilters', true,
            'showOnRecord', true,
            'showOnCreate', false,
            'visibilityConditions', '[]'::jsonb,
            'includeInTotal', false,
            'tableOrder', 0,
            'tableWidthPercent', null,
            'relationEntityId', null,
            'relationMultiple', false,
            'relationSpawnPerUser', false,
            'relationCascadeDelete', false,
            'unitSuffix', null,
            'decimals', 2,
            'sumFieldIds', '[]'::jsonb,
            'listOptions', '[]'::jsonb,
            'listSourceFieldId', null,
            'listFixed', false,
            'listMultiple', false,
            'listAllowOther', false,
            'listDependsOnFieldId', null,
            'listUseColors', true,
            'listShowEmptyValue', true,
            'datetimeWithTime', false,
            'booleanInline', false,
            'colSpan', 4,
            'rowSpan', 1
          )
        )
      );

      update public.entities
      set definition = v_def, updated_at = now()
      where id = v_entity_id;

      select greatest(
               coalesce(e.published_version, 1),
               coalesce(
                 (
                   select max(v.version)
                   from public.entity_schema_versions v
                   where v.entity_id = v_entity_id
                 ),
                 0
               )
             ) + 1
      into strict v_next_version
      from public.entities e
      where e.id = v_entity_id;

      insert into public.entity_schema_versions (entity_id, version, definition, message)
      values (v_entity_id, v_next_version, v_def, 'Поле «Номер» с автонумерацией');

      update public.entities
      set published_version = v_next_version
      where id = v_entity_id;

      update public.entity_records
      set schema_version = v_next_version
      where entity_id = v_entity_id;
    end if;

    insert into public.entity_record_numbering (entity_id, field_id, prefix, width)
    values (v_entity_id, v_field_id, v_prefix, v_width)
    on conflict (entity_id) do nothing;

    -- Existing records without a number, oldest first, continue the counter.
    -- Runs before the trigger exists, so these updates are not renumbered.
    with numbered as (
      select
        r.id,
        n.last_value + row_number() over (order by r.created_at, r.id) as num
      from public.entity_records r
      cross join public.entity_record_numbering n
      where r.entity_id = v_entity_id
        and n.entity_id = v_entity_id
        and coalesce(r.field_values ->> v_field_id, '') = ''
    )
    update public.entity_records r
    set field_values = r.field_values || jsonb_build_object(
      v_field_id,
      public.entity_record_number_format(v_prefix, v_width, numbered.num)
    )
    from numbered
    where r.id = numbered.id;
    get diagnostics v_count = row_count;

    update public.entity_record_numbering
    set last_value = last_value + v_count
    where entity_id = v_entity_id;

    raise notice 'record numbering: % — % existing records numbered', v_prefix, v_count;
  end loop;
end;
$migration$;

drop trigger if exists entity_records_number_assign on public.entity_records;
create trigger entity_records_number_assign
  before insert or update of field_values on public.entity_records
  for each row
  execute function public.entity_record_number_assign();

commit;
