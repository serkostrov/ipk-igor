-- C-06 п.6: плановые показатели ТКП → лид и сделки — на сервере, в момент изменения источника.
-- Порт `syncTkpFinanceIndicatorsToHosts` и `ensureHostFinanceFromLinkedTkp`
-- (sync-tkp-finance-indicators.ts). Источник — последняя ревизия цены ТКП
-- (`tkp_price_revisions`: снимки расчёта ГИПа и коммерческого расчёта).
--
-- Когда пишет:
--   - сохранение или правка ревизии цены → «перезапись» лида и сделок этой ТКП
--     (раньше браузер после `append/update_tkp_price_revision`);
--   - ТКП создана или сменились её связи с лидом / сделкой → «только пустые»;
--   - сделка создана или сменился её «Лид» → «только пустые» из связанной ТКП
--     (раньше — при открытии карточки сделки / лида).
-- Сумма без НДС пишется только в пустое поле. Записи с «Заморожено» не меняются,
-- вычисляемые поля — тоже. Это производные данные: пишутся системой, без прав зрителя.
-- Ошибка синхронизации не мешает сохранить источник (как и раньше в браузере).

-- normalizeName: trim, нижний регистр, ё → е, пробелы схлопнуты.
create or replace function public.tkp_fin_norm(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select regexp_replace(public.er_norm_name_e(coalesce(p_text, '')), '\s+', ' ', 'g');
$$;

-- findNamedField: по порядку имён, первое поле с таким именем.
create or replace function public.tkp_fin_named_field(p_def jsonb, p_names text[])
returns jsonb
language sql
stable
set search_path = public
as $$
  select x.f
  from unnest(p_names) with ordinality as w(name, wn)
  cross join lateral (
    select f
    from jsonb_array_elements(public.er_entity_fields(p_def)) with ordinality as t(f, n)
    where public.tkp_fin_norm(f ->> 'name') = public.tkp_fin_norm(w.name)
    order by n
    limit 1
  ) as x
  order by w.wn
  limit 1;
$$;

-- isDealsEntity: id / имя / мн. число = «Сделка» / «Сделки».
create or replace function public.tkp_fin_is_deals(p_entity_id text, p_def jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select exists (
    select 1
    from unnest(array[p_entity_id, p_def ->> 'name', p_def ->> 'namePlural']) as v
    where public.tkp_fin_norm(v) in ('сделка', 'сделки')
  );
$$;

-- Первая сущность «Сделки» (как `entities.find(isDealsEntity)`).
create or replace function public.tkp_fin_deals_entity_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select e.id
  from public.entities e
  where public.tkp_fin_is_deals(e.id, e.definition)
  order by e.created_at asc, e.id asc
  limit 1;
$$;

-- findTkpDealRelationField: связь «Сделка» / «Сделки», иначе связь на сущность сделок.
create or replace function public.tkp_fin_deal_field(p_tkp_def jsonb)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select f
      from jsonb_array_elements(public.er_entity_fields(p_tkp_def)) with ordinality as t(f, n)
      where f ->> 'type' in ('relation', 'belonging')
        and public.tkp_fin_norm(f ->> 'name') in ('сделка', 'сделки')
      order by n
      limit 1
    ),
    (
      select f
      from jsonb_array_elements(public.er_entity_fields(p_tkp_def)) with ordinality as t(f, n)
      join public.entities e on e.id = public.er_field_relation_target(t.f)
      where f ->> 'type' in ('relation', 'belonging')
        and public.tkp_fin_is_deals(e.id, e.definition)
      order by n
      limit 1
    )
  );
$$;

-- extractTkpFinanceIndicators: часы и себестоимость — из расчёта ГИПа
-- (себестоимость — иначе из коммерческого), сумма без НДС — из коммерческого.
create or replace function public.tkp_fin_extract(p_calculation jsonb, p_gip jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'plannedHours',
      case when jsonb_typeof(p_gip -> 'totalHours') = 'number' then p_gip -> 'totalHours' end,
    'plannedCost',
      case when jsonb_typeof(p_gip -> 'costWithFixed') = 'number' then p_gip -> 'costWithFixed'
           when jsonb_typeof(p_calculation -> 'costWithFixed') = 'number'
             then p_calculation -> 'costWithFixed' end,
    'amountWithoutVat',
      case when jsonb_typeof(p_calculation -> 'totalBeforeVat') = 'number'
           then p_calculation -> 'totalBeforeVat' end
  );
$$;

-- Показатели последней ревизии цены ТКП; null — ревизий нет или показателей нет.
create or replace function public.tkp_fin_latest_indicators(p_entity_id text, p_record_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select i
  from (
    select public.tkp_fin_extract(r.calculation_snapshot, r.gip_calculation_snapshot) as i
    from public.tkp_price_revisions r
    where r.entity_id = p_entity_id and r.record_id = p_record_id
    order by r.revision_number desc
    limit 1
  ) as latest
  where jsonb_typeof(i -> 'plannedHours') = 'number'
     or jsonb_typeof(i -> 'plannedCost') = 'number'
     or jsonb_typeof(i -> 'amountWithoutVat') = 'number';
$$;

-- serializeEntityDecimal: `decimals` знаков (по умолчанию 2, 0…10), запятая.
create or replace function public.tkp_fin_decimal(p_value numeric, p_decimals jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  with d as (
    select case when jsonb_typeof(p_decimals) = 'number'
                then least(10, greatest(0, floor((p_decimals #>> '{}')::numeric)))::int
                else 2 end as n
  )
  select case when d.n = 0 then floor(p_value + 0.5)::text
              else replace(round(p_value, d.n)::text, '.', ',') end
  from d;
$$;

-- buildFinancePatch: «Плановая себестоимость», «Плановые часы», «Сумма (без НДС)»
-- (сумма — только в пустое поле; в режиме fill-empty — все только в пустые).
create or replace function public.tkp_fin_patch(
  p_def jsonb,
  p_values jsonb,
  p_indicators jsonb,
  p_mode text
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_patch jsonb := '{}'::jsonb;
  v_item record;
  v_field jsonb;
  v_current text;
  v_next text;
begin
  for v_item in
    select *
    from (values
      (1, array['Плановая себестоимость'], 'plannedCost', false),
      (2, array['Плановые часы'], 'plannedHours', false),
      (3, array['Сумма (без НДС)', 'Сумма без НДС'], 'amountWithoutVat', true)
    ) as t(n, names, key, only_if_empty)
    order by n
  loop
    if jsonb_typeof(p_indicators -> v_item.key) is distinct from 'number' then
      continue;
    end if;
    v_field := public.tkp_fin_named_field(p_def, v_item.names);
    if v_field is null
       or (public.er_is_computed_field_type(coalesce(v_field ->> 'type', ''))
           and not public.er_is_manual_input_enabled(v_field)) then
      continue;
    end if;
    v_current := btrim(coalesce(p_values ->> (v_field ->> 'id'), ''));
    if (v_item.only_if_empty or p_mode = 'fill-empty') and v_current <> '' then
      continue;
    end if;
    v_next := public.tkp_fin_decimal((p_indicators ->> v_item.key)::numeric, v_field -> 'decimals');
    if v_current = v_next then
      continue;
    end if;
    v_patch := v_patch || jsonb_build_object(v_field ->> 'id', v_next);
  end loop;
  return v_patch;
end;
$$;

-- applyFinancePatch: запись сущности `p_entity_id`; false — не нашлась, заморожена
-- или менять нечего.
create or replace function public.tkp_fin_apply(
  p_entity_id text,
  p_record_id text,
  p_indicators jsonb,
  p_mode text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec public.entity_records;
  v_def jsonb;
  v_patch jsonb;
begin
  select r.* into v_rec
  from public.entity_records r
  where r.id = p_record_id and r.entity_id = p_entity_id
  for update;
  v_def := public.er_entity_def(p_entity_id);
  if v_rec.id is null or v_def is null
     or public.er_is_record_frozen(v_def, coalesce(v_rec.field_values, '{}'::jsonb)) then
    return false;
  end if;
  v_patch := public.tkp_fin_patch(v_def, coalesce(v_rec.field_values, '{}'::jsonb), p_indicators, p_mode);
  if v_patch = '{}'::jsonb then
    return false;
  end if;
  update public.entity_records
  set field_values = coalesce(field_values, '{}'::jsonb) || v_patch,
      updated_at = now()
  where id = v_rec.id;
  return true;
end;
$$;

-- syncTkpFinanceIndicatorsToHosts: лид ТКП, сделка ТКП и сделки этого лида.
create or replace function public.tkp_sync_finance_to_hosts(
  p_tkp_record_id text,
  p_mode text default 'overwrite'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp_entity_id text := public.er_system_entities() ->> 'tkpAnalysis';
  v_mode text;
  v_rec public.entity_records;
  v_def jsonb;
  v_values jsonb;
  v_indicators jsonb;
  v_lead_field jsonb;
  v_deal_field jsonb;
  v_lead_id text;
  v_deal_id text;
  v_lead_entity_id text;
  v_deal_entity_id text;
  v_deal_def jsonb;
  v_lead_on_deal jsonb;
  v_deal_ids text[] := array[]::text[];
  v_id text;
begin
  if p_mode is null or p_mode not in ('overwrite', 'fill-empty') then
    raise exception 'Invalid p_mode: %', p_mode
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;
  v_mode := p_mode;

  select r.* into v_rec
  from public.entity_records r
  where r.id = p_tkp_record_id and r.entity_id = v_tkp_entity_id;
  if v_tkp_entity_id is null or v_rec.id is null then
    return;
  end if;
  v_indicators := public.tkp_fin_latest_indicators(v_rec.entity_id, v_rec.id);
  if v_indicators is null then
    return;
  end if;

  v_def := public.er_entity_def(v_rec.entity_id);
  v_values := coalesce(v_rec.field_values, '{}'::jsonb);
  v_lead_field := public.er_tkp_lead_relation_field(v_def);
  v_deal_field := public.tkp_fin_deal_field(v_def);
  if v_lead_field is not null then
    v_lead_id := (public.er_relation_ids(v_values ->> (v_lead_field ->> 'id')))[1];
    select e.id into v_lead_entity_id
    from public.entities e
    where e.id = public.er_field_relation_target(v_lead_field);
  end if;
  if v_deal_field is not null then
    v_deal_id := (public.er_relation_ids(v_values ->> (v_deal_field ->> 'id')))[1];
  end if;
  if v_deal_field is not null and public.er_field_relation_target(v_deal_field) is not null then
    select e.id into v_deal_entity_id
    from public.entities e
    where e.id = public.er_field_relation_target(v_deal_field);
  else
    v_deal_entity_id := public.tkp_fin_deals_entity_id();
  end if;

  if v_lead_entity_id is not null and v_lead_id is not null then
    perform public.tkp_fin_apply(v_lead_entity_id, v_lead_id, v_indicators, v_mode);
  end if;

  if v_deal_id is not null then
    v_deal_ids := v_deal_ids || v_deal_id;
  end if;
  -- ТКП часто связана только с лидом; сделки висят на связи «Лид».
  if v_deal_entity_id is not null and v_lead_id is not null then
    v_deal_def := public.er_entity_def(v_deal_entity_id);
    v_lead_on_deal := public.tkp_fin_named_field(v_deal_def, array['Лид', 'Лиды']);
    if v_lead_on_deal is null and v_lead_entity_id is not null then
      select f into v_lead_on_deal
      from jsonb_array_elements(public.er_entity_fields(v_deal_def)) with ordinality as t(f, n)
      where f ->> 'type' = 'relation'
        and public.er_field_relation_target(f) = v_lead_entity_id
      order by n
      limit 1;
    end if;
    if v_lead_on_deal is not null then
      v_deal_ids := v_deal_ids || array(
        select r.id
        from public.entity_records r
        where r.entity_id = v_deal_entity_id
          and v_lead_id = any(public.er_relation_ids(r.field_values ->> (v_lead_on_deal ->> 'id')))
        order by r.created_at, r.id
      );
    end if;
  end if;

  if v_deal_entity_id is not null then
    for v_id in select distinct x from unnest(v_deal_ids) as x loop
      perform public.tkp_fin_apply(v_deal_entity_id, v_id, v_indicators, v_mode);
    end loop;
  end if;
end;
$$;

-- ensureHostFinanceFromLinkedTkp (сделка): пустые показатели из связанной ТКП —
-- по связи ТКП «Сделка», иначе по ТКП лида сделки; берётся самая новая ТКП
-- с показателями. Лид дозаполняется со стороны ТКП (смена её связи «Лид»).
create or replace function public.tkp_fin_fill_deal(p_entity_id text, p_record_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec public.entity_records;
  v_def jsonb;
  v_tkp_entity_id text;
  v_tkp_def jsonb;
  v_deal_field jsonb;
  v_lead_field jsonb;
  v_lead_on_deal jsonb;
  v_lead_id text;
  v_tkp_ids text[] := array[]::text[];
  v_id text;
  v_indicators jsonb;
begin
  select r.* into v_rec
  from public.entity_records r
  where r.id = p_record_id and r.entity_id = p_entity_id;
  v_def := public.er_entity_def(p_entity_id);
  if v_rec.id is null or v_def is null or not public.tkp_fin_is_deals(p_entity_id, v_def) then
    return;
  end if;
  v_tkp_entity_id := public.er_system_entities() ->> 'tkpAnalysis';
  v_tkp_def := public.er_entity_def(v_tkp_entity_id);
  if v_tkp_def is null then
    return;
  end if;
  v_deal_field := public.tkp_fin_deal_field(v_tkp_def);
  v_lead_field := public.er_tkp_lead_relation_field(v_tkp_def);

  if v_deal_field is not null then
    v_tkp_ids := public.tkp_fin_linked_tkp_ids(v_tkp_entity_id, v_deal_field ->> 'id', v_rec.id);
  end if;
  if cardinality(v_tkp_ids) = 0 and v_lead_field is not null then
    v_lead_on_deal := public.tkp_fin_named_field(v_def, array['Лид', 'Лиды']);
    if v_lead_on_deal is not null then
      v_lead_id := (public.er_relation_ids(v_rec.field_values ->> (v_lead_on_deal ->> 'id')))[1];
    end if;
    if v_lead_id is not null then
      v_tkp_ids := public.tkp_fin_linked_tkp_ids(v_tkp_entity_id, v_lead_field ->> 'id', v_lead_id);
    end if;
  end if;

  foreach v_id in array v_tkp_ids loop
    v_indicators := public.tkp_fin_latest_indicators(v_tkp_entity_id, v_id);
    if v_indicators is not null then
      perform public.tkp_fin_apply(p_entity_id, v_rec.id, v_indicators, 'fill-empty');
      return;
    end if;
  end loop;
end;
$$;

-- ТКП, у которых связь `p_field_id` содержит `p_target_id`; самые новые первыми.
create or replace function public.tkp_fin_linked_tkp_ids(
  p_tkp_entity_id text,
  p_field_id text,
  p_target_id text
)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(r.id order by r.created_at desc, r.id desc), array[]::text[])
  from public.entity_records r
  where r.entity_id = p_tkp_entity_id
    and p_target_id = any(public.er_relation_ids(r.field_values ->> p_field_id));
$$;

-- Триггер: ревизия цены сохранена или исправлена (её расчёты) → перезапись показателей.
create or replace function public.tkp_fin_on_price_revision()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    perform public.tkp_sync_finance_to_hosts(new.record_id, 'overwrite');
  exception when others then
    raise warning 'tkp_sync_finance_to_hosts: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists tkp_price_revisions_sync_finance on public.tkp_price_revisions;
create trigger tkp_price_revisions_sync_finance
  after insert or update of calculation_snapshot, gip_calculation_snapshot
  on public.tkp_price_revisions
  for each row
  execute function public.tkp_fin_on_price_revision();

-- Триггер: ТКП создана / сменились её связи с лидом или сделкой; сделка создана /
-- сменился её «Лид» → дозаполнить пустые показатели.
create or replace function public.tkp_fin_on_record_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(new.entity_id);
  v_field jsonb;
  v_changed boolean := tg_op = 'INSERT';
begin
  if v_def is null then
    return new;
  end if;
  if public.tkp_fin_is_deals(new.entity_id, v_def) then
    v_field := public.tkp_fin_named_field(v_def, array['Лид', 'Лиды']);
    if v_field is null then
      return new;
    end if;
    if not v_changed then
      v_changed := (old.field_values ->> (v_field ->> 'id'))
                   is distinct from (new.field_values ->> (v_field ->> 'id'));
    end if;
    if v_changed then
      begin
        perform public.tkp_fin_fill_deal(new.entity_id, new.id);
      exception when others then
        raise warning 'tkp_fin_fill_deal: %', sqlerrm;
      end;
    end if;
    return new;
  end if;

  -- Дешёвый отсев до er_system_entities(): у сущности ТКП в id / названии есть «ткп».
  if strpos(public.tkp_fin_norm(
       new.entity_id || ' ' || coalesce(v_def ->> 'name', '') || ' ' || coalesce(v_def ->> 'namePlural', '')
     ), 'ткп') = 0
     or new.entity_id is distinct from public.er_system_entities() ->> 'tkpAnalysis' then
    return new;
  end if;
  if not v_changed then
    foreach v_field in array array[
      public.er_tkp_lead_relation_field(v_def),
      public.tkp_fin_deal_field(v_def)
    ] loop
      if v_field is not null
         and (old.field_values ->> (v_field ->> 'id'))
             is distinct from (new.field_values ->> (v_field ->> 'id')) then
        v_changed := true;
      end if;
    end loop;
  end if;
  if v_changed then
    begin
      perform public.tkp_sync_finance_to_hosts(new.id, 'fill-empty');
    exception when others then
      raise warning 'tkp_sync_finance_to_hosts: %', sqlerrm;
    end;
  end if;
  return new;
end;
$$;

drop trigger if exists entity_records_tkp_finance_sync on public.entity_records;
create trigger entity_records_tkp_finance_sync
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.tkp_fin_on_record_change();

do $$
declare
  v_sig text;
begin
  foreach v_sig in array array[
    'public.tkp_fin_norm(text)',
    'public.tkp_fin_named_field(jsonb, text[])',
    'public.tkp_fin_is_deals(text, jsonb)',
    'public.tkp_fin_deals_entity_id()',
    'public.tkp_fin_deal_field(jsonb)',
    'public.tkp_fin_extract(jsonb, jsonb)',
    'public.tkp_fin_latest_indicators(text, text)',
    'public.tkp_fin_decimal(numeric, jsonb)',
    'public.tkp_fin_patch(jsonb, jsonb, jsonb, text)',
    'public.tkp_fin_apply(text, text, jsonb, text)',
    'public.tkp_sync_finance_to_hosts(text, text)',
    'public.tkp_fin_fill_deal(text, text)',
    'public.tkp_fin_linked_tkp_ids(text, text, text)',
    'public.tkp_fin_on_price_revision()',
    'public.tkp_fin_on_record_change()'
  ] loop
    execute format('revoke all on function %s from public', v_sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', v_sig);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', v_sig);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
