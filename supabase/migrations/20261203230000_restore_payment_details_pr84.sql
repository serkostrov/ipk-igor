-- Restore the payment interface that preceded the move onto the stage.
-- 20261203220000 already copied any stage payment inputs back to their child records.
begin;

do $migration$
declare
  cfg jsonb;
  stage_id text;
  tab_id constant text := 'tab-624667f2-be72-4342-9243-4f0f6b9eb1b3';
  stage_def jsonb;
  previous_stage jsonb;
  overview_fields text[];
  next_version int;
begin
  select value into strict cfg from public.app_documents
  where key = 'contract_payment_settings' for update;
  stage_id := cfg->>'stageEntityId';

  if exists (
    select 1 from public.entity_schema_versions
    where entity_id = stage_id and message = 'Восстановлены детали оплаты из PR #84'
  ) then
    return;
  end if;
  if not exists (
    select 1 from public.entity_schema_versions
    where entity_id = stage_id and message = 'Порядок оплаты во вкладке «Общее» этапа'
  ) then
    raise exception 'Apply 20261203220000 before restoring the payment details';
  end if;

  select definition into strict stage_def from public.entities
  where id = stage_id for update;

  -- The entity history captures the real configuration before 20261203210000,
  -- including the original creation flags, group assignments and tab title.
  select e.before_definition into strict previous_stage
  from public.entity_events e
  join public.entity_schema_versions v
    on v.entity_id = e.entity_id and v.definition = e.after_definition
  where e.entity_id = stage_id and e.action = 'update'
    and v.message = 'Условия оплаты перенесены в обзор этапа по договору'
    and exists (
      select 1 from jsonb_array_elements(e.before_definition->'tabs') t
      where t->>'id' = tab_id and t->>'linkedEntityId' = cfg->>'detailsEntityId'
    )
  order by e.created_at, e.id limit 1;

  select array_agg(value) into overview_fields from jsonb_each_text(cfg->'stage')
  where key in ('order', 'net', 'rate', 'vat', 'gross');

  -- Roll back the layout properties only. Keep current field definitions and
  -- every record value, including any edits made in the linked payment card.
  stage_def := jsonb_set(stage_def, '{fields}', (
    select jsonb_agg(case when old.f is null then current.f else
      (current.f - array['required','showOnCreate','showOnRecord','tabId','group','formula'])
      || (select coalesce(jsonb_object_agg(k, val), '{}'::jsonb)
          from jsonb_each(old.f) fields(k, val)
          where k in ('required','showOnCreate','showOnRecord','tabId','group'))
      || case when jsonb_typeof(current.f->'formula') = 'object'
               then jsonb_build_object('formula', ((current.f->'formula') - 'showOnCreate') ||
                  case when old.f->'formula' ? 'showOnCreate' then
                    jsonb_build_object('showOnCreate', old.f #> '{formula,showOnCreate}')
                  else '{}'::jsonb end)
               when current.f ? 'formula' then jsonb_build_object('formula', current.f->'formula')
               else '{}'::jsonb end
      end order by current.ord)
    from jsonb_array_elements(stage_def->'fields') with ordinality current(f, ord)
    left join jsonb_array_elements(previous_stage->'fields') old(f)
      on current.f->>'id' = old.f->>'id' and current.f->>'id' = any(overview_fields)
  ));
  stage_def := jsonb_set(stage_def, '{tabs}', (
    select jsonb_agg(t order by position, ord, t->>'id')
    from (
      select t, ord, case when t->>'id' = 'overview' then 0 else 1 end as position
      from jsonb_array_elements(previous_stage->'tabs') with ordinality tabs(t, ord)
      where t->>'id' in ('overview', tab_id)
      union all
      select t, ord, 1
      from jsonb_array_elements(stage_def->'tabs') with ordinality tabs(t, ord)
      where t->>'id' not in ('overview', tab_id)
    ) tabs
  ));
  stage_def := jsonb_set(stage_def, '{fieldGroups}', coalesce(previous_stage->'fieldGroups', '[]'::jsonb));
  if stage_def->>'headerFieldId' is null and previous_stage->>'headerFieldId' = any(overview_fields) then
    stage_def := jsonb_set(stage_def, '{headerFieldId}', previous_stage->'headerFieldId');
  end if;

  select greatest(coalesce(e.published_version, 1),
           coalesce((select max(v.version) from public.entity_schema_versions v
                     where v.entity_id = stage_id), 0)) + 1
  into strict next_version from public.entities e where id = stage_id;
  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (stage_id, next_version, stage_def, 'Восстановлены детали оплаты из PR #84');
  update public.entities set definition = stage_def, published_version = next_version,
    updated_at = now() where id = stage_id;
  update public.entity_records set schema_version = next_version where entity_id = stage_id;
end;
$migration$;

commit;
