-- A transfer inside one wallet: safes move money between themselves.
--
-- The client moves money between the safes of one wallet (and between a safe
-- and its р/с) with a transfer whose both legs belong to the same wallet —
-- the balances do not change, only the safe analytics. The distinct-wallets
-- requirement now applies only when at least one leg names no safe: with
-- safes on both legs the same wallet is allowed (each safe is checked to
-- belong to this wallet by the per-leg guard, as before). Everything else —
-- equal amounts and dates, the transfer-kind article, the per-leg safe
-- rules — is unchanged.
--
-- Restates dds_transfer_save (20261207200000) whole; grants stay as they are.
create or replace function public.dds_transfer_save(
  p_viewer jsonb default '{}'::jsonb,
  p_link_id uuid default null,
  p_expense jsonb default '{}'::jsonb,
  p_income jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_ops_entity text := nullif(v_ops ->> 'entityId', '');
  v_leg_key text := public.dds_leaf_key(v_ops #> '{legalEntity,path}');
  v_transfer_articles text[] := coalesce(
    public.pts_jsonb_text_array(v_config #> '{articles,kinds,internalTransfer}'),
    array[]::text[]);
  -- Leaf field of the operation's safe slot: both legs of a same-wallet
  -- transfer must name their safes through it (see the check below).
  v_safe_leaf text := case
    when jsonb_typeof(v_ops #> '{safe,path}') = 'array'
      then v_ops #> '{safe,path}' ->> (jsonb_array_length(v_ops #> '{safe,path}') - 1)
  end;

  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  v_creator text := nullif(v_ctx ->> 'auth', '');
  v_wallet_ids text[] := coalesce(
    (select array(select w.id from public.dds_visible_wallets(v_ctx) w)),
    array[]::text[]);

  v_action text := case when p_link_id is null then 'create' else 'update' end;
  v_leg record;
  v_values jsonb;
  v_facts jsonb;
  v_wallet_legal text;
  v_legs jsonb := '[]'::jsonb;
  v_exp_values jsonb;
  v_exp_facts jsonb;
  v_inc_values jsonb;
  v_inc_facts jsonb;
  v_exp_id text;
  v_inc_id text;
  v_link uuid;
  v_schema_version int;
begin
  if v_ops_entity is null
     or public.dds_leaf_key(v_ops #> '{movement,path}') is null
     or nullif(v_ops ->> 'movementIncomeOption', '') is null
     or nullif(v_ops ->> 'movementExpenseOption', '') is null
     or public.dds_leaf_key(v_ops #> '{wallet,path}') is null
     or public.dds_leaf_key(v_ops #> '{date,path}') is null
     or (public.dds_leaf_key(v_ops #> '{amountWithVat,path}') is null
         and public.dds_leaf_key(v_ops #> '{amountWithoutVat,path}') is null) then
    raise exception
      'Переводы недоступны: в настройках ДДС не привязаны направление, кошелёк, дата или сумма операции';
  end if;
  if cardinality(v_transfer_articles) = 0 then
    raise exception 'Переводы недоступны: в настройках ДДС не указаны статьи переводов';
  end if;
  if not public.dds_entity_allowed(v_ctx, v_ops_entity, v_action) then
    raise exception 'Недостаточно прав для перевода' using errcode = '42501';
  end if;

  -- Which transfer is being changed (and whether the viewer may) is settled
  -- before the new values are validated.
  if p_link_id is null then
    v_exp_id := 'record-' || gen_random_uuid()::text;
    v_inc_id := 'record-' || gen_random_uuid()::text;
    select coalesce(e.published_version, 1) into v_schema_version
    from public.entities e where e.id = v_ops_entity;
  else
    select l.source_record_id, l.target_record_id into v_exp_id, v_inc_id
    from public.dds_operation_links l
    where l.id = p_link_id and l.kind = 'transfer';
    if v_exp_id is null then
      raise exception 'Перевод не найден';
    end if;
    if not public.dds_operations_allowed(v_ctx, 'update', array[v_exp_id, v_inc_id]) then
      raise exception 'Недостаточно прав для изменения этого перевода' using errcode = '42501';
    end if;
    -- A transfer is changed in place only by the level that entered it, like
    -- any record; the legs are written under the flag that stops the guard.
    if public.dds_caller_level() is not null
       and public.dds_caller_level() <> public.dds_level(v_exp_id) then
      raise exception
        'Изменить перевод на месте может только уровень, который его создал';
    end if;
  end if;

  for v_leg in
    select e.expected, e.vals, public.dds_operation_facts(e.vals) as facts
    from (values
      ('Выбытие'::text, public.dds_text_values(p_expense -> 'values')),
      ('Поступление'::text, public.dds_text_values(p_income -> 'values'))) e(expected, vals)
  loop
    v_values := v_leg.vals;
    v_facts := v_leg.facts;
    if v_facts ->> 'movement' is distinct from v_leg.expected then
      raise exception 'У операции перевода направление должно быть «%»', v_leg.expected;
    end if;
    if nullif(v_facts ->> 'wallet', '') is null
       or not ((v_facts ->> 'wallet') = any(v_wallet_ids)) then
      raise exception 'Кошелёк перевода не указан или недоступен';
    end if;
    -- Checked here and not left to the guard: the legs of a changed transfer
    -- are written under the guard's flag.
    perform public.dds_check_operation_wallet(v_values);
    if v_facts ->> 'date' is null then
      raise exception 'Укажите дату перевода';
    end if;
    if v_facts ->> 'amount' is null or (v_facts ->> 'amount')::numeric <= 0 then
      raise exception 'Сумма перевода должна быть больше нуля';
    end if;
    if nullif(v_facts ->> 'article', '') is null
       or (v_facts ->> 'article') <> all(v_transfer_articles) then
      raise exception 'Статьёй перевода должна быть статья вида «Перевод между счетами»';
    end if;

    if v_leg_key is not null then
      select w.legal_id into v_wallet_legal
      from public.dds_visible_wallets(v_ctx) w
      where w.id = v_facts ->> 'wallet';
      if v_wallet_legal is not null then
        v_values := jsonb_set(v_values, array[v_leg_key], to_jsonb(v_wallet_legal));
      end if;
    end if;

    v_legs := v_legs || jsonb_build_array(
      jsonb_build_object('values', v_values, 'facts', v_facts));
  end loop;
  v_exp_values := v_legs -> 0 -> 'values';
  v_exp_facts := v_legs -> 0 -> 'facts';
  v_inc_values := v_legs -> 1 -> 'values';
  v_inc_facts := v_legs -> 1 -> 'facts';

  -- Same wallet on both legs is allowed only as a safe-to-safe move inside
  -- one wallet: both legs must name their safes (the per-leg guard above
  -- checks each safe belongs to this wallet). The wallet's balance does not
  -- change — only the safe analytics. Without safes on both legs two
  -- different wallets are still required.
  if v_exp_facts ->> 'wallet' = v_inc_facts ->> 'wallet'
     and (
       coalesce(nullif(v_exp_values ->> v_safe_leaf, ''), '') = ''
       or coalesce(nullif(v_inc_values ->> v_safe_leaf, ''), '') = ''
     ) then
    raise exception 'Кошельки перевода должны различаться';
  end if;
  if (v_exp_facts ->> 'amount')::numeric <> (v_inc_facts ->> 'amount')::numeric
     or v_exp_facts ->> 'date' <> v_inc_facts ->> 'date' then
    raise exception 'Сумма и дата у двух операций перевода должны совпадать';
  end if;


  if p_link_id is null then
    insert into public.entity_records
      (id, entity_id, field_values, created_by, schema_version, updated_at)
    values
      (v_exp_id, v_ops_entity, v_exp_values, v_creator,
       coalesce(v_schema_version, 1), now()),
      (v_inc_id, v_ops_entity, v_inc_values, v_creator,
       coalesce(v_schema_version, 1), now());
    insert into public.dds_operation_links
      (kind, source_record_id, target_record_id, created_by)
    values ('transfer', v_exp_id, v_inc_id, v_creator);
  else
    -- The same merge RPC the record form saves through. The guard lets the
    -- legs change together only while the flag is up, so it is dropped right
    -- after the second leg instead of living to the end of the transaction.
    perform set_config('dds.links.writing', 'on', true);
    perform public.update_entity_record_values(v_exp_id, v_exp_values);
    perform public.update_entity_record_values(v_inc_id, v_inc_values);
    perform set_config('dds.links.writing', '', true);
  end if;

  select l.id into v_link
  from public.dds_operation_links l
  where l.kind = 'transfer' and l.source_record_id = v_exp_id;

  return jsonb_build_object(
    'linkId', v_link,
    'records', (
      select coalesce(jsonb_agg(to_jsonb(er) order by er.id), '[]'::jsonb)
      from public.entity_records er
      where er.id in (v_exp_id, v_inc_id)));
end;
$$;
