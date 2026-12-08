-- Merge «дней» + «тип дней» into a single `daysCount` field for
-- payment-details deferral and acceptance. Planned dates keep the same
-- calendar / business-day arithmetic; only storage and bindings change.

begin;

lock table public.entity_records in share row exclusive mode;

create or replace function public.payment_days_count_value(
  days_raw text,
  kind_raw text,
  business_option_id text,
  kind_options jsonb
) returns text
language plpgsql
immutable
as $$
declare
  days_num numeric;
  kind text := 'calendar';
  selected text;
  opt jsonb;
begin
  begin
    days_num := nullif(regexp_replace(btrim(coalesce(days_raw, '')), ',', '.', 'g'), '')::numeric;
  exception
    when others then
      days_num := null;
  end;
  if days_num is null then
    return null;
  end if;

  selected := nullif(btrim(coalesce(kind_raw, '')), '');
  if business_option_id is not null
     and selected is not null
     and (
       selected = business_option_id
       or selected like '%' || business_option_id || '%'
     )
  then
    kind := 'work';
  elsif selected is not null and jsonb_typeof(kind_options) = 'array' then
    for opt in select * from jsonb_array_elements(kind_options)
    loop
      if opt->>'id' = selected and coalesce(opt->>'name', '') ~* 'рабоч' then
        kind := 'work';
        exit;
      end if;
    end loop;
  end if;

  return jsonb_build_object(
    'days', greatest(0, trunc(days_num))::int,
    'kind', kind
  )::text;
end;
$$;

do $migration$
declare
  cfg jsonb;
  details_id text;
  details_def jsonb;
  next_version int;

  deferral_id text;
  deferral_kind_id text;
  deferral_business_id text;
  deferral_options jsonb := '[]'::jsonb;

  acceptance_id text;
  acceptance_kind_id text;
  acceptance_business_id text;
  acceptance_options jsonb := '[]'::jsonb;

  drop_ids text[];
begin
  select value into strict cfg
  from public.app_documents
  where key = 'contract_payment_settings'
  for update;

  details_id := cfg->>'detailsEntityId';
  if details_id is null or btrim(details_id) = '' then
    raise exception 'contract_payment_settings.detailsEntityId is missing';
  end if;

  select definition into strict details_def
  from public.entities
  where id = details_id
  for update;

  deferral_id := nullif(btrim(cfg #>> '{details,deferral}'), '');
  deferral_kind_id := nullif(btrim(cfg #>> '{details,deferralKind}'), '');
  deferral_business_id := nullif(btrim(cfg #>> '{details,businessDays}'), '');

  acceptance_id := nullif(btrim(cfg #>> '{details,acceptance}'), '');
  acceptance_kind_id := nullif(btrim(cfg #>> '{details,acceptanceKind}'), '');
  acceptance_business_id := nullif(
    btrim(cfg #>> '{details,businessAcceptance}'),
    ''
  );

  if deferral_kind_id is null
     and acceptance_kind_id is null
     and deferral_id is not null
     and exists (
       select 1
       from jsonb_array_elements(details_def->'fields') f
       where f->>'id' = deferral_id and f->>'type' = 'daysCount'
     )
  then
    drop function if exists public.payment_days_count_value(text, text, text, jsonb);
    return;
  end if;

  select coalesce(f->'listOptions', '[]'::jsonb)
  into deferral_options
  from jsonb_array_elements(details_def->'fields') f
  where f->>'id' = deferral_kind_id
  limit 1;

  select coalesce(f->'listOptions', '[]'::jsonb)
  into acceptance_options
  from jsonb_array_elements(details_def->'fields') f
  where f->>'id' = acceptance_kind_id
  limit 1;

  update public.entity_records r
  set
    field_values =
      (
        case
          when deferral_kind_id is null then r.field_values
          else r.field_values - deferral_kind_id
        end
      )
      || case
           when deferral_id is not null
             and left(btrim(coalesce(r.field_values->>deferral_id, '')), 1) <> '{'
             and public.payment_days_count_value(
               r.field_values->>deferral_id,
               case
                 when deferral_kind_id is null then null
                 else r.field_values->>deferral_kind_id
               end,
               deferral_business_id,
               coalesce(deferral_options, '[]'::jsonb)
             ) is not null
           then jsonb_build_object(
             deferral_id,
             public.payment_days_count_value(
               r.field_values->>deferral_id,
               case
                 when deferral_kind_id is null then null
                 else r.field_values->>deferral_kind_id
               end,
               deferral_business_id,
               coalesce(deferral_options, '[]'::jsonb)
             )
           )
           else '{}'::jsonb
         end,
    updated_at = now()
  where r.entity_id = details_id;

  update public.entity_records r
  set
    field_values =
      (
        case
          when acceptance_kind_id is null then r.field_values
          else r.field_values - acceptance_kind_id
        end
      )
      || case
           when acceptance_id is not null
             and left(btrim(coalesce(r.field_values->>acceptance_id, '')), 1) <> '{'
             and public.payment_days_count_value(
               r.field_values->>acceptance_id,
               case
                 when acceptance_kind_id is null then null
                 else r.field_values->>acceptance_kind_id
               end,
               acceptance_business_id,
               coalesce(acceptance_options, '[]'::jsonb)
             ) is not null
           then jsonb_build_object(
             acceptance_id,
             public.payment_days_count_value(
               r.field_values->>acceptance_id,
               case
                 when acceptance_kind_id is null then null
                 else r.field_values->>acceptance_kind_id
               end,
               acceptance_business_id,
               coalesce(acceptance_options, '[]'::jsonb)
             )
           )
           else '{}'::jsonb
         end,
    updated_at = now()
  where r.entity_id = details_id;

  drop_ids := array_remove(array[deferral_kind_id, acceptance_kind_id], null);

  details_def := jsonb_set(
    details_def,
    '{fields}',
    coalesce(
      (
        select jsonb_agg(
          case
            when deferral_id is not null and f->>'id' = deferral_id then
              (
                f
                || jsonb_build_object(
                  'type', 'daysCount',
                  'name', 'Отсрочка по договору',
                  'daysCount', jsonb_build_object(
                    'askDayKind', true,
                    'defaultDayKind', 'work'
                  ),
                  'decimals', 0,
                  'unitSuffix', null,
                  'listOptions', '[]'::jsonb,
                  'listFixed', false,
                  'listMultiple', false,
                  'listAllowOther', false,
                  'listSourceFieldId', null,
                  'listDependsOnFieldId', null
                )
              )
              - 'formula'
              - 'lookup'
              - 'rollup'
              - 'allowManualInput'
            when acceptance_id is not null and f->>'id' = acceptance_id then
              (
                f
                || jsonb_build_object(
                  'type', 'daysCount',
                  'name', 'Приемка этапа',
                  'daysCount', jsonb_build_object(
                    'askDayKind', true,
                    'defaultDayKind', 'work'
                  ),
                  'decimals', 0,
                  'unitSuffix', null,
                  'listOptions', '[]'::jsonb,
                  'listFixed', false,
                  'listMultiple', false,
                  'listAllowOther', false,
                  'listSourceFieldId', null,
                  'listDependsOnFieldId', null
                )
              )
              - 'formula'
              - 'lookup'
              - 'rollup'
              - 'allowManualInput'
            else f
          end
          order by ord
        )
        from jsonb_array_elements(details_def->'fields') with ordinality fs(f, ord)
        where cardinality(drop_ids) = 0
           or not (f->>'id' = any (drop_ids))
      ),
      '[]'::jsonb
    )
  );

  details_def := jsonb_set(
    details_def,
    '{fieldGroups}',
    coalesce(
      (
        select jsonb_agg(g order by ord)
        from jsonb_array_elements(details_def->'fieldGroups')
          with ordinality gs(g, ord)
        where exists (
          select 1
          from jsonb_array_elements(details_def->'fields') f
          where f->>'tabId' is not distinct from g->>'tabId'
            and f->>'group' is not distinct from g->>'name'
        )
      ),
      '[]'::jsonb
    )
  );

  update public.entities
  set definition = details_def, updated_at = now()
  where id = details_id;

  cfg := jsonb_set(
    cfg,
    '{details}',
    (cfg->'details')
      - 'deferralKind'
      - 'businessDays'
      - 'acceptanceKind'
      - 'businessAcceptance'
  );
  update public.app_documents
  set value = cfg, updated_at = now()
  where key = 'contract_payment_settings';

  select greatest(
           coalesce(e.published_version, 1),
           coalesce(
             (
               select max(v.version)
               from public.entity_schema_versions v
               where v.entity_id = details_id
             ),
             0
           )
         ) + 1
  into strict next_version
  from public.entities e
  where e.id = details_id;

  insert into public.entity_schema_versions (
    entity_id, version, definition, message
  )
  select
    id,
    next_version,
    definition,
    'Отсрочка и приёмка → тип «Количество дней»'
  from public.entities
  where id = details_id;

  update public.entities
  set published_version = next_version
  where id = details_id;

  update public.entity_records
  set schema_version = next_version
  where entity_id = details_id;

  drop function if exists public.payment_days_count_value(text, text, text, jsonb);
end;
$migration$;

commit;
