create table if not exists public.payment_receipt_manual_mode (
  dds_record_id text primary key references public.entity_records (id) on delete cascade
);

-- Preserve manual handling after the final link disappears.
insert into public.payment_receipt_manual_mode (dds_record_id)
select distinct events.dds_record_id
from public.payment_allocation_events events
join public.entity_records receipt on receipt.id = events.dds_record_id
on conflict do nothing;

alter table public.payment_receipt_manual_mode enable row level security;
grant select on public.payment_receipt_manual_mode to authenticated, service_role;

-- Reuse the server-side role document. Scopes without a server equivalent
-- are denied here so a client-only restriction cannot become an unrestricted grant.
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
          coalesce(jsonb_array_length(
            case when jsonb_typeof(role.perms -> 'legalEntityIds') = 'array'
              then role.perms -> 'legalEntityIds' else '[]'::jsonb end
          ), 0) = 0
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

revoke all on function public.payment_allocation_record_access(text, text) from public, anon;
grant execute on function public.payment_allocation_record_access(text, text) to authenticated;

drop policy if exists "payment_allocations_select" on public.payment_allocations;
create policy "payment_allocations_select" on public.payment_allocations
  for select to authenticated using (
    public.payment_allocation_record_access(dds_record_id, 'read')
      and public.payment_allocation_record_access(stage_id, 'read')
  );

drop policy if exists "payment_allocation_events_select" on public.payment_allocation_events;
create policy "payment_allocation_events_select" on public.payment_allocation_events
  for select to authenticated using (
    (select public.app_current_user_role_id()) = 'role-system-admin'
    or (public.payment_allocation_record_access(dds_record_id, 'read')
      and public.payment_allocation_record_access(stage_id, 'read'))
  );

drop policy if exists "payment_receipt_manual_mode_select" on public.payment_receipt_manual_mode;
create policy "payment_receipt_manual_mode_select" on public.payment_receipt_manual_mode
  for select to authenticated using (public.payment_allocation_record_access(dds_record_id, 'read'));

-- Keep the RPC signature compatible with deployed clients. Read the amount
-- from the operation, never from p_operation_amount.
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
  v_receipt public.entity_records%rowtype;
  v_definition jsonb;
  v_amount_field text;
  v_raw_amount text;
  v_total numeric;
  v_count int;
  v_distinct int;
  v_invalid int;
  v_service boolean := coalesce(auth.role() = 'service_role', false);
begin
  if not v_service and not public.payment_allocation_record_access(p_dds_record_id, 'update') then
    raise exception 'Недостаточно прав для распределения поступления' using errcode = '42501';
  end if;

  select * into v_receipt from public.entity_records
  where id = p_dds_record_id for update;
  select definition into v_definition from public.entities where id = v_receipt.entity_id;
  if not exists (
    select 1 from unnest(array[v_receipt.entity_id, v_definition ->> 'name', v_definition ->> 'namePlural']) label
    where lower(trim(label)) in ('ддс', 'записи ддс', 'операции ддс', 'операции движения денежных средств')
      or lower(label) like '%ддс%' and (lower(label) like '%операц%' or lower(label) like '%запис%')
  ) then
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
      select 1 from public.entity_records stage
      join public.entities entity on entity.id = stage.entity_id
      where stage.id = i."stageId"
        and (lower(trim(entity.definition ->> 'name')) in ('этап по договору', 'этапы по договору')
          or lower(trim(entity.definition ->> 'namePlural')) in ('этап по договору', 'этапы по договору'))
        and (v_service or public.payment_allocation_record_access(stage.id, 'read'))
    )
  ) or (not v_service and exists (
    select 1 from public.payment_allocations pa
    where pa.dds_record_id = p_dds_record_id
      and not public.payment_allocation_record_access(pa.stage_id, 'read')
  )) then
    raise exception 'Нет доступа к одному из этапов распределения' using errcode = '42501';
  end if;

  if v_count > 0 then
    select f ->> 'id' into v_amount_field
    from jsonb_array_elements(v_definition -> 'fields') with ordinality fields(f, ord)
    where lower(trim(f ->> 'name')) in ('сумма с ндс', 'сумма', 'с ндс')
    order by array_position(array['сумма с ндс', 'сумма', 'с ндс'], lower(trim(f ->> 'name'))), ord
    limit 1;
    v_raw_amount := replace(regexp_replace(v_receipt.field_values ->> v_amount_field, '[[:space:]  ]', '', 'g'), ',', '.');
    if v_raw_amount is null or v_raw_amount !~ '^[+]?[0-9]+([.][0-9]+)?$' then
      raise exception 'Для распределения у операции ДДС нужна сохранённая положительная сумма';
    end if;
    if v_total > round(v_raw_amount::numeric, 2) then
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

  return query select * from public.payment_allocations pa where pa.dds_record_id = p_dds_record_id;
end;
$$;

revoke all on function public.replace_payment_allocations(text, numeric, jsonb) from public, anon;
grant execute on function public.replace_payment_allocations(text, numeric, jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
