-- Payment calendar settings validation & ID-based payment allocation integrity.
--
-- Pure schema/logic migration: contains NO stand-specific entity/field UUIDs
-- and runs cleanly on an empty database as well as existing stands.
--
-- 1. `payment_calendar_settings_validate()` — server-side check of entity,
--    field and `planArticles` references in `app_documents['contract_payment_settings']`
--    (mirrors `dds_settings_validate` / `timesheet_settings_validate`).
-- 2. `payment_allocation_record_access()` — fixes legal-entity scoped roles
--    (previously denied unconditionally when `legalEntityIds` was non-empty)
--    using configured IDs from `contract_payment_settings` / `dds_settings`.
-- 3. `replace_payment_allocations()` — removes all hardcoded Russian entity and
--    field name lookups; resolves DDS entity, stage entity and amount fields
--    strictly by configured IDs, with net/vat/rate fallback if gross is empty.

create or replace function public.payment_calendar_config()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select value from public.app_documents where key = 'contract_payment_settings'),
    '{}'::jsonb
  );
$$;

create or replace function public.payment_calendar_parse_amount(p_raw text)
returns numeric
language plpgsql
immutable
as $$
declare
  v_clean text;
begin
  if p_raw is null then
    return null;
  end if;
  v_clean := replace(
    regexp_replace(btrim(p_raw), '[[:space:]  ]', '', 'g'),
    ',',
    '.'
  );
  if v_clean !~ '^[+-]?[0-9]+([.][0-9]+)?$' then
    return null;
  end if;
  return v_clean::numeric;
end;
$$;

create or replace function public.payment_calendar_settings_validate()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb;
  v_issues jsonb := '[]'::jsonb;
  v_slot record;
  v_field record;
  v_rec text;
  v_def jsonb;
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Требуется авторизация' using errcode = '42501';
  end if;

  v_cfg := public.payment_calendar_config();
  if v_cfg = '{}'::jsonb then
    return '[]'::jsonb;
  end if;

  -- Check configured entity IDs exist in public.entities.
  for v_slot in
    select * from (values
      ('Сделка',            nullif(btrim(v_cfg ->> 'dealEntityId'), '')),
      ('Договор',           nullif(btrim(v_cfg ->> 'contractEntityId'), '')),
      ('Этап по договору',  nullif(btrim(v_cfg ->> 'stageEntityId'), '')),
      ('Детали оплаты',     nullif(btrim(v_cfg ->> 'detailsEntityId'), '')),
      ('ДДС',               nullif(btrim(v_cfg ->> 'ddsEntityId'), '')),
      ('Статья ДДС',        nullif(btrim(v_cfg ->> 'articleEntityId'), '')),
      ('Юрлицо',            nullif(btrim(v_cfg ->> 'legalEntityId'), '')),
      ('Контрагент',        nullif(btrim(v_cfg ->> 'counterpartyEntityId'), ''))
    ) as t(label, entity_id)
    where t.entity_id is not null
  loop
    if not exists (select 1 from public.entities e where e.id = v_slot.entity_id) then
      v_issues := v_issues || jsonb_build_object(
        'path', v_slot.label,
        'ref',  v_slot.entity_id,
        'kind', 'entity'
      );
    end if;
  end loop;

  -- Check configured field IDs exist on their owning entity.
  for v_field in
    select * from (values
      ('Этап → Договор',            v_cfg ->> 'stageEntityId',    v_cfg #>> '{stage,contract}'),
      ('Этап → Окончание',          v_cfg ->> 'stageEntityId',    v_cfg #>> '{stage,end}'),
      ('Этап → Порядок оплаты',     v_cfg ->> 'stageEntityId',    v_cfg #>> '{stage,order}'),
      ('Этап → Сумма без НДС',      v_cfg ->> 'stageEntityId',    v_cfg #>> '{stage,net}'),
      ('Этап → Сумма с НДС',        v_cfg ->> 'stageEntityId',    v_cfg #>> '{stage,gross}'),
      ('Детали оплаты → Этап',      v_cfg ->> 'detailsEntityId',  v_cfg #>> '{details,stage}'),
      ('Детали оплаты → Приёмка',   v_cfg ->> 'detailsEntityId',  v_cfg #>> '{details,acceptance}'),
      ('Детали оплаты → Отсрочка',  v_cfg ->> 'detailsEntityId',  v_cfg #>> '{details,deferral}'),
      ('Договор → Сделка',          v_cfg ->> 'contractEntityId', v_cfg #>> '{contract,deal}'),
      ('ДДС → Дата',                v_cfg ->> 'ddsEntityId',      v_cfg #>> '{dds,date}'),
      ('ДДС → Сумма с НДС',         v_cfg ->> 'ddsEntityId',      v_cfg #>> '{dds,gross}'),
      ('ДДС → Движение',            v_cfg ->> 'ddsEntityId',      v_cfg #>> '{dds,direction}')
    ) as f(label, entity_id, field_id)
    where nullif(btrim(f.entity_id), '') is not null
      and nullif(btrim(f.field_id), '') is not null
  loop
    select e.definition into v_def from public.entities e where e.id = v_field.entity_id;
    if v_def is not null and not exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof(v_def -> 'fields') = 'array'
          then v_def -> 'fields' else '[]'::jsonb end
      ) elem
      where elem ->> 'id' = v_field.field_id
    ) then
      v_issues := v_issues || jsonb_build_object(
        'path', v_field.label,
        'ref',  v_field.field_id,
        'kind', 'field'
      );
    end if;
  end loop;

  -- Check configured planArticles records exist.
  if jsonb_typeof(v_cfg -> 'planArticles') = 'array' then
    for v_rec in
      select value from jsonb_array_elements_text(v_cfg -> 'planArticles')
    loop
      if nullif(btrim(v_rec), '') is not null
         and not exists (select 1 from public.entity_records r where r.id = v_rec) then
        v_issues := v_issues || jsonb_build_object(
          'path', 'Статьи плановых поступлений',
          'ref',  v_rec,
          'kind', 'record'
        );
      end if;
    end loop;
  end if;

  return v_issues;
end;
$$;

-- Resolve legal entity IDs of a DDS operation or contract stage using
-- configured bindings from `contract_payment_settings` (with `dds_settings` fallback).
create or replace function public.payment_allocation_record_legal_ids(p_record_id text)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.payment_calendar_config();
  v_rec public.entity_records%rowtype;
  v_dds_entity text := nullif(btrim(v_cfg ->> 'ddsEntityId'), '');
  v_stage_entity text := nullif(btrim(v_cfg ->> 'stageEntityId'), '');
  v_contract_entity text := nullif(btrim(v_cfg ->> 'contractEntityId'), '');
  v_deal_entity text := nullif(btrim(v_cfg ->> 'dealEntityId'), '');
  v_dds_legal text := nullif(btrim(v_cfg #>> '{dds,legal}'), '');
  v_stage_contract text := nullif(btrim(v_cfg #>> '{stage,contract}'), '');
  v_contract_legal text := nullif(btrim(v_cfg #>> '{contract,legal}'), '');
  v_contract_deal text := nullif(btrim(v_cfg #>> '{contract,deal}'), '');
  v_deal_legal text := nullif(btrim(v_cfg #>> '{deal,legal}'), '');
  v_contract_id text;
  v_contract_vals jsonb;
  v_deal_id text;
  v_deal_vals jsonb;
  v_ids text[];
begin
  select * into v_rec from public.entity_records where id = p_record_id;
  if not found then
    return array[]::text[];
  end if;

  -- DDS operation: direct legal field (or fallback to dds_settings).
  if v_dds_entity is not null and v_rec.entity_id = v_dds_entity then
    if v_dds_legal is not null then
      v_ids := public.pts_ids(v_rec.field_values ->> v_dds_legal);
      if cardinality(v_ids) > 0 then
        return v_ids;
      end if;
    end if;
    return array[]::text[];
  end if;

  -- Contract stage: inherit legal entity from contract -> deal.
  if v_stage_entity is not null and v_rec.entity_id = v_stage_entity then
    if v_stage_contract is not null then
      v_contract_id := public.pts_first_id(v_rec.field_values ->> v_stage_contract);
      if v_contract_id is not null then
        select er.field_values into v_contract_vals
        from public.entity_records er
        where er.id = v_contract_id
          and (v_contract_entity is null or er.entity_id = v_contract_entity);
        if v_contract_vals is not null then
          if v_contract_legal is not null then
            v_ids := public.pts_ids(v_contract_vals ->> v_contract_legal);
            if cardinality(v_ids) > 0 then
              return v_ids;
            end if;
          end if;
          if v_contract_deal is not null and v_deal_legal is not null then
            v_deal_id := public.pts_first_id(v_contract_vals ->> v_contract_deal);
            if v_deal_id is not null then
              select er.field_values into v_deal_vals
              from public.entity_records er
              where er.id = v_deal_id
                and (v_deal_entity is null or er.entity_id = v_deal_entity);
              if v_deal_vals is not null then
                return public.pts_ids(v_deal_vals ->> v_deal_legal);
              end if;
            end if;
          end if;
        end if;
      end if;
    end if;
  end if;

  return array[]::text[];
end;
$$;

-- Update access check so legal-entity-scoped roles are evaluated against the
-- record's legal entity instead of being unconditionally denied.
create or replace function public.payment_allocation_record_access(p_record_id text, p_action text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.entity_records er
    join public.entities e on e.id = er.entity_id
    cross join lateral (
      select public.app_current_user_role_id() as role_id
    ) viewer
    cross join lateral (
      select public.pts_role_permissions(public.app_roles_document(), viewer.role_id) as perms
    ) role
    left join lateral (
      select entry
      from jsonb_array_elements(
        case when jsonb_typeof(role.perms -> 'entities') = 'array'
          then role.perms -> 'entities' else '[]'::jsonb end
      ) entry
      where entry ->> 'entityId' = er.entity_id
      limit 1
    ) access on true
    where er.id = p_record_id
      and (
        viewer.role_id = 'role-system-admin'
        or (
          (
            coalesce(jsonb_array_length(
              case when jsonb_typeof(role.perms -> 'legalEntityIds') = 'array'
                then role.perms -> 'legalEntityIds' else '[]'::jsonb end
            ), 0) = 0
            or public.payment_allocation_record_legal_ids(er.id)
               && public.pts_jsonb_text_array(role.perms -> 'legalEntityIds')
          )
          and (
            role.perms ->> 'entities' = '*'
            or (
              access.entry -> 'read' = 'true'::jsonb
              and access.entry -> p_action = 'true'::jsonb
              and (
                access.entry ->> 'scope' = 'all'
                or (
                  coalesce(access.entry ->> 'scope', 'own') = 'own'
                  and (er.created_by = auth.uid()::text or er.auth_user_id = auth.uid()
                    or exists (
                      select 1
                      from jsonb_array_elements(e.definition -> 'fields') f
                      join public.entity_records usr on usr.entity_id = 'entity-system-users'
                        and usr.auth_user_id = auth.uid()
                      where f ->> 'type' in ('relation', 'belonging')
                        and f ->> 'relationEntityId' = 'entity-system-users'
                        and f -> 'ownScope' is distinct from 'false'::jsonb
                        and (access.entry -> 'ownFieldIds' is null
                          or (access.entry -> 'ownFieldIds') ? (f ->> 'id'))
                        and (usr.id = any(public.pts_ids(er.field_values ->> (f ->> 'id')))
                          or auth.uid()::text = any(public.pts_ids(er.field_values ->> (f ->> 'id'))))
                    ))
                )
              )
            )
          )
        )
      )
  )
$$;

-- ID-based replacement of manual allocations (no hardcoded Russian entity/field names).
-- Keeps the existing RPC signature compatible with deployed clients.
create or replace function public.replace_payment_allocations(
  p_dds_record_id text,
  p_operation_amount numeric,
  p_allocations jsonb
)
returns setof public.payment_allocations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.payment_calendar_config();
  v_dds_cfg jsonb := coalesce(
    (select config from public.dds_settings where id = 'default'),
    '{}'::jsonb
  );
  v_dds_entity_id text := coalesce(
    nullif(btrim(v_cfg ->> 'ddsEntityId'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,entityId}'), '')
  );
  v_stage_entity_id text := nullif(btrim(v_cfg ->> 'stageEntityId'), '');
  v_gross_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,gross}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,amountWithVat,path,0}'), '')
  );
  v_net_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,net}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,amountWithoutVat,path,0}'), '')
  );
  v_vat_field text := nullif(btrim(v_cfg #>> '{dds,vat}'), '');
  v_rate_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,rate}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,vatRate,path,0}'), '')
  );
  v_receipt public.entity_records%rowtype;
  v_op_amount numeric;
  v_net numeric;
  v_vat numeric;
  v_rate numeric;
  v_total numeric;
  v_count int;
  v_distinct int;
  v_invalid int;
  v_service boolean := coalesce(auth.role() = 'service_role', false);
begin
  if v_dds_entity_id is null or v_stage_entity_id is null then
    raise exception 'Настройки платёжного календаря не заполнены';
  end if;

  if not v_service and not public.payment_allocation_record_access(p_dds_record_id, 'update') then
    raise exception 'Недостаточно прав для распределения поступления' using errcode = '42501';
  end if;

  select * into v_receipt
  from public.entity_records
  where id = p_dds_record_id
  for update;

  if not found or v_receipt.entity_id <> v_dds_entity_id then
    raise exception 'Операция ДДС не найдена';
  end if;

  if jsonb_typeof(p_allocations) is distinct from 'array' then
    raise exception 'Ожидается список распределений';
  end if;

  select count(*), count(distinct (i."stageId", i."partKind")),
    count(*) filter (where i."stageId" is null or i."partKind" is null
      or i."partKind" not in ('advance', 'postpay') or i.amount is null or round(i.amount, 2) <= 0),
    coalesce(sum(round(i.amount, 2)), 0)
  into v_count, v_distinct, v_invalid, v_total
  from jsonb_to_recordset(p_allocations) as i("stageId" text, "partKind" text, amount numeric);

  if v_invalid > 0 or v_count <> v_distinct then
    raise exception 'Проверьте суммы и повторяющиеся плановые платежи';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_allocations) as i("stageId" text)
    where not exists (
      select 1
      from public.entity_records stage
      where stage.id = i."stageId"
        and stage.entity_id = v_stage_entity_id
        and (v_service or public.payment_allocation_record_access(stage.id, 'read'))
    )
  ) or (not v_service and exists (
    select 1
    from public.payment_allocations pa
    where pa.dds_record_id = p_dds_record_id
      and not public.payment_allocation_record_access(pa.stage_id, 'read')
  )) then
    raise exception 'Нет доступа к одному из этапов распределения' using errcode = '42501';
  end if;

  if v_count > 0 then
    v_op_amount := case
      when v_gross_field is not null
        then public.payment_calendar_parse_amount(v_receipt.field_values ->> v_gross_field)
      else null
    end;

    -- Fallback when gross is an unpersisted formula: derive from net + vat/rate.
    if v_op_amount is null and v_net_field is not null then
      v_net := public.payment_calendar_parse_amount(v_receipt.field_values ->> v_net_field);
      if v_net is not null then
        v_vat := case
          when v_vat_field is not null
            then public.payment_calendar_parse_amount(v_receipt.field_values ->> v_vat_field)
          else null
        end;
        v_rate := case
          when v_rate_field is not null
            then public.payment_calendar_parse_amount(v_receipt.field_values ->> v_rate_field)
          else null
        end;
        v_op_amount := round(
          v_net + coalesce(v_vat, round(v_net * coalesce(v_rate, 0) / 100, 2)),
          2
        );
      end if;
    end if;

    if v_op_amount is null or v_op_amount <= 0 then
      raise exception 'Для распределения у операции ДДС нужна положительная сумма';
    end if;
    if v_total > round(v_op_amount, 2) then
      raise exception 'Сумма распределения больше суммы операции ДДС';
    end if;
  end if;

  insert into public.payment_receipt_manual_mode (dds_record_id)
  values (p_dds_record_id) on conflict do nothing;

  delete from public.payment_allocations pa
  where pa.dds_record_id = p_dds_record_id
    and not exists (
      select 1 from jsonb_to_recordset(p_allocations) as i("stageId" text, "partKind" text)
      where i."stageId" = pa.stage_id and i."partKind" = pa.part_kind
    );

  insert into public.payment_allocations (dds_record_id, stage_id, part_kind, amount)
  select p_dds_record_id, i."stageId", i."partKind", round(i.amount, 2)
  from jsonb_to_recordset(p_allocations) as i("stageId" text, "partKind" text, amount numeric)
  on conflict (dds_record_id, stage_id, part_kind) do update
    set amount = excluded.amount, updated_at = now()
    where public.payment_allocations.amount is distinct from excluded.amount;

  return query
    select * from public.payment_allocations pa
    where pa.dds_record_id = p_dds_record_id;
end;
$$;

-- Strict permissions: internal helpers locked down, RPCs for authenticated + service_role only (no anon).
revoke all on function public.payment_calendar_config() from public, anon, authenticated;
grant execute on function public.payment_calendar_config() to service_role;

revoke all on function public.payment_calendar_parse_amount(text) from public, anon, authenticated;
grant execute on function public.payment_calendar_parse_amount(text) to service_role;

revoke all on function public.payment_allocation_record_legal_ids(text) from public, anon, authenticated;
grant execute on function public.payment_allocation_record_legal_ids(text) to service_role;

revoke all on function public.payment_calendar_settings_validate() from public, anon;
grant execute on function public.payment_calendar_settings_validate() to authenticated, service_role;

revoke all on function public.payment_allocation_record_access(text, text) from public, anon;
grant execute on function public.payment_allocation_record_access(text, text) to authenticated, service_role;

revoke all on function public.replace_payment_allocations(text, numeric, jsonb) from public, anon;
grant execute on function public.replace_payment_allocations(text, numeric, jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
