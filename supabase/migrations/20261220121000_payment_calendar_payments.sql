-- Calendar planned outflows come from request payments («Оплаты»), not from
-- the parent request. Parent request still supplies article, legal entity,
-- counterparty, contract, deal and VAT rate. Payment supplies date, stage and amount.
--
-- If payment bindings are missing, the previous request rows stay as a fallback.
-- Pure schema/logic migration: NO stand-specific entity/field/option UUIDs.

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
      ('Контрагент',        nullif(btrim(v_cfg ->> 'counterpartyEntityId'), '')),
      ('Заявка на оплату',  nullif(btrim(v_cfg ->> 'requestEntityId'), '')),
      ('Оплата заявки',     nullif(btrim(v_cfg ->> 'paymentEntityId'), ''))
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
      ('ДДС → Движение',            v_cfg ->> 'ddsEntityId',      v_cfg #>> '{dds,direction}'),
      ('Заявка → Плановая дата',    v_cfg ->> 'requestEntityId',  v_cfg #>> '{request,date}'),
      ('Заявка → Стадия',           v_cfg ->> 'requestEntityId',  v_cfg #>> '{request,stage}'),
      ('Заявка → Статья затрат',    v_cfg ->> 'requestEntityId',  v_cfg #>> '{request,article}'),
      ('Заявка → Сумма без НДС',    v_cfg ->> 'requestEntityId',  v_cfg #>> '{request,net}'),
      ('Заявка → Сумма с НДС',      v_cfg ->> 'requestEntityId',  v_cfg #>> '{request,gross}'),
      ('Заявка → Юрлицо',           v_cfg ->> 'requestEntityId',  v_cfg #>> '{request,legal}'),
      ('Заявка → Контрагент',       v_cfg ->> 'requestEntityId',  v_cfg #>> '{request,counterparty}'),
      ('Оплата → Связь с заявкой',  v_cfg ->> 'paymentEntityId',  v_cfg #>> '{payment,requestLink}'),
      ('Оплата → Плановая дата',    v_cfg ->> 'paymentEntityId',  v_cfg #>> '{payment,date}'),
      ('Оплата → Стадия',           v_cfg ->> 'paymentEntityId',  v_cfg #>> '{payment,stage}'),
      ('Оплата → Сумма без НДС',    v_cfg ->> 'paymentEntityId',  v_cfg #>> '{payment,net}'),
      ('Оплата → Сумма с НДС',      v_cfg ->> 'paymentEntityId',  v_cfg #>> '{payment,gross}'),
      ('Оплата → НДС',              v_cfg ->> 'paymentEntityId',  v_cfg #>> '{payment,vat}')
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

create or replace function public.payment_calendar_slice(
  p_viewer jsonb default '{}'::jsonb,
  p_scope jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.payment_calendar_config();
  v_cal jsonb := coalesce(
    (select value from public.app_documents where key = 'work-calendar'),
    '{}'::jsonb
  );
  v_dds_cfg jsonb := coalesce(
    (select config from public.dds_settings where id = 'default'),
    '{}'::jsonb
  );

  -- Core entities from `contract_payment_settings`
  v_deal_entity text := nullif(btrim(v_cfg ->> 'dealEntityId'), '');
  v_contract_entity text := nullif(btrim(v_cfg ->> 'contractEntityId'), '');
  v_stage_entity text := nullif(btrim(v_cfg ->> 'stageEntityId'), '');
  v_details_entity text := nullif(btrim(v_cfg ->> 'detailsEntityId'), '');
  v_dds_entity text := nullif(btrim(v_cfg ->> 'ddsEntityId'), '');
  v_article_entity text := nullif(btrim(v_cfg ->> 'articleEntityId'), '');
  v_legal_entity text := nullif(btrim(v_cfg ->> 'legalEntityId'), '');
  v_cpty_entity text := nullif(btrim(v_cfg ->> 'counterpartyEntityId'), '');
  v_request_entity text := nullif(btrim(v_cfg ->> 'requestEntityId'), '');

  v_payment_entity text := nullif(btrim(v_cfg ->> 'paymentEntityId'), '');
  v_pay_link_field text := nullif(btrim(v_cfg #>> '{payment,requestLink}'), '');
  v_pay_date_field text := nullif(btrim(v_cfg #>> '{payment,date}'), '');
  v_pay_stage_field text := nullif(btrim(v_cfg #>> '{payment,stage}'), '');
  v_pay_net_field text := nullif(btrim(v_cfg #>> '{payment,net}'), '');
  v_pay_gross_field text := nullif(btrim(v_cfg #>> '{payment,gross}'), '');
  v_pay_vat_field text := nullif(btrim(v_cfg #>> '{payment,vat}'), '');
  v_pay_plan_stages text[] := coalesce(
    public.pts_jsonb_text_array(v_cfg #> '{payment,planStages}'),
    array[]::text[]
  );
  v_pay_paid_stages text[] := coalesce(
    public.pts_jsonb_text_array(v_cfg #> '{payment,paidStages}'),
    array[]::text[]
  );

  -- Scope parameters
  v_scope_deal text := nullif(btrim(p_scope ->> 'dealId'), '');
  v_scope_stage text := nullif(btrim(p_scope ->> 'stageId'), '');
  v_scope_open_dds text := nullif(btrim(p_scope ->> 'openForDdsId'), '');
  v_include_effective boolean := coalesce((p_scope ->> 'includeEffectiveIds')::boolean, false);

  -- Project "today" in Europe/Moscow
  v_today date := (now() at time zone 'Europe/Moscow')::date;
  v_today_iso text := to_char(v_today, 'YYYY-MM-DD');

  -- Viewer & role access
  v_has_dds_reg boolean := to_regprocedure('public.dds_viewer_context(jsonb,jsonb)') is not null;
  v_ctx jsonb;
  v_vuser text;
  v_vauth text;
  v_vvals jsonb;
  v_all_access boolean := false;
  v_perms jsonb;
  v_legal_ids text[] := array[]::text[];
  v_dept_ids text[] := array[]::text[];
  v_stage_access jsonb;
  v_stage_read boolean := false;
  v_stage_scope text := 'own';
  v_stage_filter jsonb;
  v_stage_own_fields jsonb;
  v_stage_urf jsonb := '[]'::jsonb;
  v_stage_dept_p jsonb;
  v_req_access jsonb;
  v_req_read boolean := false;
  v_req_scope text := 'own';
  v_req_filter jsonb;
  v_req_own_fields jsonb;
  v_req_urf jsonb := '[]'::jsonb;
  v_req_dept_p jsonb;

  -- Title field per entity (locked name field first, then first text field)
  v_title_fields jsonb := '{}'::jsonb;
  v_cluster_field text;

  -- Plan articles & activity mapping
  v_plan_articles text[] := coalesce(
    public.pts_jsonb_text_array(v_cfg -> 'planArticles'),
    array[]::text[]
  );
  v_default_article text := null;
  v_article_by_activity jsonb := '{}'::jsonb;
  v_art_movement_field text := nullif(btrim(v_cfg #>> '{dds,articleDirection}'), '');
  v_income_opt text := nullif(btrim(v_cfg #>> '{dds,income}'), '');
  v_expense_opt text := nullif(btrim(v_cfg #>> '{dds,expense}'), '');
  v_req_date_field text := nullif(btrim(v_cfg #>> '{request,date}'), '');
  v_req_stage_field text := nullif(btrim(v_cfg #>> '{request,stage}'), '');
  v_req_article_field text := nullif(btrim(v_cfg #>> '{request,article}'), '');
  v_req_net_field text := nullif(btrim(v_cfg #>> '{request,net}'), '');
  v_req_gross_field text := nullif(btrim(v_cfg #>> '{request,gross}'), '');
  v_req_vat_field text := nullif(btrim(v_cfg #>> '{request,vat}'), '');
  v_req_rate_field text := nullif(btrim(v_cfg #>> '{request,rate}'), '');
  v_req_legal_field text := nullif(btrim(v_cfg #>> '{request,legal}'), '');
  v_req_cpty_field text := nullif(btrim(v_cfg #>> '{request,counterparty}'), '');
  v_req_contract_field text := nullif(btrim(v_cfg #>> '{request,contract}'), '');
  v_req_deal_field text := nullif(btrim(v_cfg #>> '{request,deal}'), '');
  v_req_cstage_field text := nullif(btrim(v_cfg #>> '{request,contractStage}'), '');
  v_req_plan_stages text[] := coalesce(
    public.pts_jsonb_text_array(v_cfg #> '{request,planStages}'),
    array[]::text[]
  );
  v_req_paid_stages text[] := coalesce(
    public.pts_jsonb_text_array(v_cfg #> '{request,paidStages}'),
    array[]::text[]
  );
  v_req_allowed_stages text[] := array[]::text[];
  v_req_rows jsonb := '[]'::jsonb;

  -- Fact payload from `payment_calendar_dds_fact`
  v_fact jsonb;
  v_has_status boolean := false;
  v_effective_ids jsonb := null;
  v_require_date_le_today boolean := true;

  -- Working in-memory state for schedule matching
  v_parts jsonb := '[]'::jsonb;
  v_part_by_key jsonb := '{}'::jsonb;
  v_open jsonb := '{}'::jsonb;
  v_shares jsonb := '{}'::jsonb;
  v_receipts_arr jsonb := '[]'::jsonb;
  v_receipt_by_id jsonb := '{}'::jsonb;
  v_manual_rest jsonb := '{}'::jsonb;
  v_manual_ids text[] := array[]::text[];
  v_unallocated jsonb := '[]'::jsonb;

  -- Loop variables
  v_rec record;
  v_part jsonb;
  v_rcpt jsonb;
  v_key text;
  v_rest numeric;
  v_amt numeric;
  v_before numeric;
  v_share_net numeric;
  v_alloc_list jsonb;
  v_scope_kind text;
  v_cand_count int;
  v_exact_count int;
  v_cand_key text;
  v_exact_key text;
  v_p_open numeric;
  v_match_key text;

  -- Final output
  v_all_rows jsonb := '[]'::jsonb;
  v_out_rows jsonb := '[]'::jsonb;
  v_out_unallocated jsonb := '[]'::jsonb;
  v_out_receipts jsonb := '[]'::jsonb;
  v_used_receipt_ids text[] := array[]::text[];
  v_paid numeric;
  v_paid_net numeric;
  v_paid_net_ok boolean;
  v_remaining numeric;
  v_status text;
  v_overdue_days int;
  v_due_date date;
  v_share jsonb;
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Требуется авторизация' using errcode = '42501';
  end if;

  if v_deal_entity is null or v_contract_entity is null
     or v_stage_entity is null or v_details_entity is null or v_dds_entity is null then
    return jsonb_build_object('available', false);
  end if;

  if not exists (select 1 from public.entities where id = v_stage_entity)
     or not exists (select 1 from public.entities where id = v_details_entity)
     or not exists (select 1 from public.entities where id = v_dds_entity) then
    return jsonb_build_object('available', false);
  end if;

  -- 1. Resolve viewer context & stage read permissions.
  if v_has_dds_reg then
    v_ctx := public.dds_viewer_context(
      p_viewer,
      v_dds_cfg #> '{access,userDepartment,path}'
    );
    v_vuser := nullif(v_ctx ->> 'userId', '');
    v_vauth := nullif(v_ctx ->> 'auth', '');
    v_vvals := v_ctx -> 'values';
    v_all_access := coalesce((v_ctx ->> 'allAccess')::boolean, false);
    v_perms := v_ctx -> 'perms';
    v_legal_ids := coalesce(public.pts_jsonb_text_array(v_ctx -> 'legalIds'), array[]::text[]);
    v_dept_ids := coalesce(public.pts_jsonb_text_array(v_ctx -> 'deptIds'), array[]::text[]);
  else
    select er.id, er.auth_user_id::text, er.field_values
    into v_vuser, v_vauth, v_vvals
    from public.entity_records er
    where er.entity_id = 'entity-system-users'
      and er.auth_user_id = auth.uid()
    limit 1;
    v_perms := public.pts_role_permissions(
      public.app_roles_document(),
      coalesce(public.app_current_user_role_id(), 'role-system-employee')
    );
    v_all_access := (
      public.app_current_user_role_id() = 'role-system-admin'
      or v_perms is null
      or (v_perms -> 'entities') = '"*"'::jsonb
    );
    if not v_all_access then
      v_legal_ids := coalesce(public.pts_jsonb_text_array(v_perms -> 'legalEntityIds'), array[]::text[]);
    end if;
  end if;

  if v_all_access then
    v_stage_read := true;
    v_stage_scope := 'all';
  else
    select entry into v_stage_access
    from jsonb_array_elements(
      case when jsonb_typeof(v_perms -> 'entities') = 'array'
        then v_perms -> 'entities' else '[]'::jsonb end
    ) entry
    where entry ->> 'entityId' = v_stage_entity
    limit 1;
    v_stage_read := coalesce((v_stage_access ->> 'read')::boolean, false);
    v_stage_scope := coalesce(nullif(v_stage_access ->> 'scope', ''), 'own');
    v_stage_filter := v_stage_access -> 'scopeFilter';
    v_stage_own_fields := nullif(v_stage_access -> 'ownFieldIds', 'null'::jsonb);
  end if;

  if v_request_entity is not null then
    if v_all_access then
      v_req_read := true;
      v_req_scope := 'all';
    else
      select entry into v_req_access
      from jsonb_array_elements(
        case when jsonb_typeof(v_perms -> 'entities') = 'array'
          then v_perms -> 'entities' else '[]'::jsonb end
      ) entry
      where entry ->> 'entityId' = v_request_entity
      limit 1;
      v_req_read := coalesce((v_req_access ->> 'read')::boolean, false);
      v_req_scope := coalesce(nullif(v_req_access ->> 'scope', ''), 'own');
      v_req_filter := v_req_access -> 'scopeFilter';
      v_req_own_fields := nullif(v_req_access -> 'ownFieldIds', 'null'::jsonb);
    end if;
  end if;

  if v_has_dds_reg and to_regprocedure('public.dds_user_relation_fields(text)') is not null then
    v_stage_urf := public.dds_user_relation_fields(v_stage_entity);
    if v_request_entity is not null then
      v_req_urf := public.dds_user_relation_fields(v_request_entity);
    end if;
  end if;

  select coalesce(array_agg(distinct s), array[]::text[])
  into v_req_allowed_stages
  from unnest(v_req_plan_stages || v_req_paid_stages) as s
  where nullif(btrim(s), '') is not null;

  -- 2. Resolve title field IDs for relevant entities (locked name field first, then first text).
  select coalesce(jsonb_object_agg(e.id, tf.field_id), '{}'::jsonb)
  into v_title_fields
  from public.entities e
  cross join lateral (
    select f ->> 'id' as field_id
    from jsonb_array_elements(
      case when jsonb_typeof(e.definition -> 'fields') = 'array'
        then e.definition -> 'fields' else '[]'::jsonb end
    ) with ordinality as fs(f, ord)
    order by
      case
        when coalesce((f ->> 'locked')::boolean, false) then 0
        when f ->> 'type' = 'text' then 1
        else 2
      end,
      ord
    limit 1
  ) tf
  where e.id in (
    v_deal_entity, v_contract_entity, v_stage_entity, v_details_entity,
    v_dds_entity, v_article_entity, v_legal_entity, v_cpty_entity, v_request_entity,
    v_payment_entity
  );

  -- Timeline clusterFieldId on DDS entity (supports both timeline and legacy timelineSetup).
  select coalesce(
    nullif(btrim(e.definition #>> '{timeline,clusterFieldId}'), ''),
    nullif(btrim(e.definition #>> '{timelineSetup,clusterFieldId}'), '')
  )
  into v_cluster_field
  from public.entities e
  where e.id = v_dds_entity;

  -- Resolve default plan article & activity -> planArticle map.
  if v_article_entity is not null and cardinality(v_plan_articles) > 0 then
    select case when count(*) = 1 then min(r.id) else null end
    into v_default_article
    from public.entity_records r
    where r.entity_id = v_article_entity
      and r.id = any(v_plan_articles);

    if v_cluster_field is not null then
      select coalesce(jsonb_object_agg(act_id, resolved_art), '{}'::jsonb)
      into v_article_by_activity
      from (
        select
          act_id,
          case when count(distinct r.id) = 1 then min(r.id) else null end as resolved_art
        from public.entity_records r,
          lateral unnest(public.pts_ids(r.field_values ->> v_cluster_field)) as act_id
        where r.entity_id = v_article_entity
          and r.id = any(v_plan_articles)
        group by act_id
      ) mapped;
    end if;
  end if;

  -- 3. Build planned parts from visible contract stages (1-to-1 with collect.ts + plan.ts).
  if v_stage_read then
    with stage_rows as (
      select
        st.id as stage_id,
        st.field_values as st_vals,
        st.created_by as st_created_by,
        st.auth_user_id as st_auth_user_id,
        coalesce(
          nullif(btrim(st.field_values ->> (v_title_fields ->> v_stage_entity)), ''),
          st.id
        ) as stage_name,
        ct.id as contract_id,
        ct.field_values as ct_vals,
        case when ct.id is not null then
          coalesce(
            nullif(btrim(ct.field_values ->> (v_title_fields ->> v_contract_entity)), ''),
            ct.id
          )
        end as contract_name,
        dl.id as deal_id,
        dl.field_values as dl_vals,
        dt.id as detail_id,
        dt.field_values as dt_vals
      from public.entity_records st
      left join public.entity_records ct
        on ct.entity_id = v_contract_entity
        and ct.id = public.pts_first_id(st.field_values ->> (v_cfg #>> '{stage,contract}'))
      left join public.entity_records dl
        on dl.entity_id = v_deal_entity
        and ct.id is not null
        and dl.id = public.pts_first_id(ct.field_values ->> (v_cfg #>> '{contract,deal}'))
      left join lateral (
        select d.id, d.field_values
        from public.entity_records d
        where d.entity_id = v_details_entity
          and st.id = any(public.pts_ids(d.field_values ->> (v_cfg #>> '{details,stage}')))
        order by d.created_at asc, d.id asc
        limit 1
      ) dt on true
      where st.entity_id = v_stage_entity
        and (
          v_stage_scope = 'all'
          or (
            v_has_dds_reg
            and public.dds_record_visible(
              v_stage_scope, v_stage_filter, v_stage_own_fields,
              v_stage_entity, st.field_values, st.id, st.created_by, st.auth_user_id::text,
              v_vuser, v_vauth, v_vvals,
              v_stage_urf, v_stage_dept_p, v_dept_ids
            )
          )
          or (
            not v_has_dds_reg
            and v_stage_scope = 'own'
            and (st.created_by = auth.uid()::text or st.auth_user_id = auth.uid())
          )
        )
    ),
    enriched as (
      select
        sr.*,
        -- Inherited legal entity (contract -> deal)
        coalesce(
          case when sr.ct_vals is not null
            then public.pts_first_id(sr.ct_vals ->> (v_cfg #>> '{contract,legal}')) end,
          case when sr.dl_vals is not null
            then public.pts_first_id(sr.dl_vals ->> (v_cfg #>> '{deal,legal}')) end
        ) as legal_id,
        -- Inherited counterparty (contract -> deal)
        coalesce(
          case when sr.ct_vals is not null
            then public.pts_first_id(sr.ct_vals ->> (v_cfg #>> '{contract,counterparty}')) end,
          case when sr.dl_vals is not null
            then public.pts_first_id(sr.dl_vals ->> (v_cfg #>> '{deal,counterparty}')) end
        ) as cpty_id,
        -- Inherited plan article (stage -> contract -> deal)
        coalesce(
          public.pts_first_id(sr.st_vals ->> (v_cfg #>> '{stage,planArticle}')),
          case when sr.ct_vals is not null
            then public.pts_first_id(sr.ct_vals ->> (v_cfg #>> '{contract,planArticle}')) end,
          case when sr.dl_vals is not null
            then public.pts_first_id(sr.dl_vals ->> (v_cfg #>> '{deal,planArticle}')) end
        ) as raw_article_id,
        -- Inherited activity (stage -> contract -> deal)
        coalesce(
          public.pts_first_id(sr.st_vals ->> (v_cfg #>> '{stage,activity}')),
          case when sr.ct_vals is not null
            then public.pts_first_id(sr.ct_vals ->> (v_cfg #>> '{contract,activity}')) end,
          case when sr.dl_vals is not null
            then public.pts_first_id(sr.dl_vals ->> (v_cfg #>> '{deal,activity}')) end
        ) as raw_activity_id,
        -- Order condition
        case public.pts_first_id(sr.st_vals ->> (v_cfg #>> '{stage,order}'))
          when v_cfg #>> '{order,advance}' then 'advance'
          when v_cfg #>> '{order,mixed}' then 'advance-postpay'
          else 'postpay'
        end as condition,
        -- Stage numeric values
        public.payment_calendar_parse_amount(sr.st_vals ->> (v_cfg #>> '{stage,net}')) as st_net,
        public.payment_calendar_parse_amount(sr.st_vals ->> (v_cfg #>> '{stage,gross}')) as st_gross,
        public.payment_calendar_parse_amount(sr.st_vals ->> (v_cfg #>> '{stage,vat}')) as st_vat,
        public.payment_calendar_parse_rate(v_stage_entity, v_cfg #>> '{stage,rate}', sr.st_vals ->> (v_cfg #>> '{stage,rate}')) as st_rate,
        -- Details numeric & date values
        case when sr.dt_vals is not null
          then public.payment_calendar_parse_amount(sr.dt_vals ->> (v_cfg #>> '{details,advanceNet}')) end as det_adv_net,
        case when sr.dt_vals is not null
          then public.payment_calendar_parse_amount(sr.dt_vals ->> (v_cfg #>> '{details,advanceGross}')) end as det_adv_gross,
        case when sr.dt_vals is not null
          then nullif(btrim(sr.dt_vals ->> (v_cfg #>> '{details,advanceDate}')), '') end as det_adv_date,
        -- Periods (daysCount or legacy number + configured list option)
        coalesce(
          case when sr.dt_vals is not null then
            public.payment_calendar_parse_period(
              sr.dt_vals ->> (v_cfg #>> '{details,acceptance}'),
              sr.dt_vals ->> (v_cfg #>> '{details,acceptanceKind}'),
              v_cfg #>> '{details,businessAcceptance}'
            )
          end,
          public.payment_calendar_parse_period(
            sr.st_vals ->> (v_cfg #>> '{stage,acceptance}'),
            sr.st_vals ->> (v_cfg #>> '{stage,acceptanceKind}'),
            v_cfg #>> '{stage,businessAcceptance}'
          )
        ) as acc_period,
        case when sr.dt_vals is not null then
          public.payment_calendar_parse_period(
            sr.dt_vals ->> (v_cfg #>> '{details,deferral}'),
            sr.dt_vals ->> (v_cfg #>> '{details,deferralKind}'),
            v_cfg #>> '{details,businessDays}'
          )
        end as def_period
      from stage_rows sr
    ),
    scoped_stages as (
      select
        en.*,
        leg.id as leg_found_id,
        case when leg.id is not null then
          coalesce(nullif(btrim(leg.field_values ->> (v_title_fields ->> v_legal_entity)), ''), leg.id)
        end as legal_name,
        cpty.id as cpty_found_id,
        case when cpty.id is not null then
          coalesce(nullif(btrim(cpty.field_values ->> (v_title_fields ->> v_cpty_entity)), ''), cpty.id)
        end as cpty_name,
        (
          art.id is not null
          and v_art_movement_field is not null
          and v_expense_opt is not null
          and v_expense_opt = any(public.pts_ids(art.field_values ->> v_art_movement_field))
        ) as art_is_outgoing
      from enriched en
      left join public.entity_records leg on leg.id = en.legal_id
      left join public.entity_records cpty on cpty.id = en.cpty_id
      left join public.entity_records art on art.id = en.raw_article_id
      where cardinality(v_legal_ids) = 0
         or (en.legal_id is not null and en.legal_id = any(v_legal_ids))
    ),
    computed_stages as (
      select
        ss.*,
        coalesce(
          ss.st_gross,
          case when ss.st_net is not null
            then round(ss.st_net + coalesce(ss.st_vat, round(ss.st_net * coalesce(ss.st_rate, 0) / 100, 2)), 2)
          end
        ) as cost,
        coalesce(
          ss.st_net,
          case
            when ss.st_gross is not null and ss.st_vat is not null then round(ss.st_gross - ss.st_vat, 2)
            when ss.st_gross is not null and ss.st_rate is not null and ss.st_rate >= 0
              then round(ss.st_gross / (1 + ss.st_rate / 100), 2)
            else null
          end
        ) as cost_net,
        case when ss.art_is_outgoing then null else ss.raw_activity_id end as activity_id,
        coalesce(
          case when ss.art_is_outgoing then null else ss.raw_article_id end,
          case
            when not ss.art_is_outgoing and ss.raw_activity_id is not null
              then nullif(v_article_by_activity ->> ss.raw_activity_id, '')
            else v_default_article
          end
        ) as resolved_article_id,
        coalesce((ss.acc_period ->> 'days')::int, 0) as acc_days,
        coalesce(ss.acc_period ->> 'kind', 'calendar') as acc_kind,
        coalesce((ss.def_period ->> 'days')::int, 0) as def_days,
        coalesce(ss.def_period ->> 'kind', 'calendar') as def_kind,
        nullif(btrim(ss.st_vals ->> (v_cfg #>> '{stage,start}')), '') as start_raw,
        nullif(btrim(ss.st_vals ->> (v_cfg #>> '{stage,end}')), '') as end_raw
      from scoped_stages ss
    ),
    stage_amounts as (
      select
        cs.*,
        -- If `details.advanceGross` is empty (unpersisted formula in entity_records),
        -- derive it from `advanceNet` + stage VAT rate capped to stage cost.
        case
          when cs.det_adv_net is null then null
          when cs.det_adv_gross is not null then round(cs.det_adv_gross, 2)
          else round(
            least(
              cs.cost,
              greatest(0, cs.det_adv_net)
              + least(
                  greatest(0, cs.cost - greatest(0, cs.det_adv_net)),
                  round(greatest(0, cs.det_adv_net) * coalesce(cs.st_rate, 0) / 100, 2)
                )
            ),
            2
          )
        end as adv_gross_resolved,
        public.payment_calendar_next_working_day(
          public.payment_calendar_iso_date(cs.det_adv_date),
          v_cal
        ) as adv_due,
        public.payment_calendar_next_working_day(
          public.payment_calendar_shift_days(
            public.payment_calendar_shift_days(
              public.payment_calendar_iso_date(cs.end_raw),
              cs.acc_days,
              cs.acc_kind,
              v_cal
            ),
            cs.def_days,
            cs.def_kind,
            v_cal
          ),
          v_cal
        ) as postpay_due
      from computed_stages cs
      where cs.cost is not null and cs.cost > 0
    ),
    stage_split as (
      select
        sa.*,
        case
          when sa.condition = 'postpay' then 0::numeric
          when sa.condition = 'advance' then round(sa.cost, 2)
          else round(least(sa.cost, greatest(0, coalesce(sa.adv_gross_resolved, 0))), 2)
        end as adv_amt,
        case
          when sa.condition = 'advance' then 0::numeric
          when sa.condition = 'postpay' then round(sa.cost, 2)
          else round(sa.cost - round(least(sa.cost, greatest(0, coalesce(sa.adv_gross_resolved, 0))), 2), 2)
        end as postpay_amt
      from stage_amounts sa
    ),
    stage_with_net as (
      select
        sp.*,
        case
          when sp.adv_amt = 0 then 0::numeric
          when sp.adv_amt = sp.cost then sp.cost_net
          when sp.adv_amt = sp.adv_gross_resolved and sp.det_adv_net is not null then
            greatest(0, least(coalesce(sp.cost_net, sp.det_adv_net), sp.det_adv_net))
          else public.payment_calendar_split_net(sp.cost, sp.cost_net, sp.adv_amt, 0)
        end as adv_net,
        jsonb_build_object(
          'id', sp.stage_id,
          'name', sp.stage_name,
          'articleId', sp.resolved_article_id,
          'activityId', sp.activity_id,
          'contract', case when sp.contract_id is not null then jsonb_build_object(
            'id', sp.contract_id, 'name', sp.contract_name, 'entityId', v_contract_entity
          ) else null end,
          'dealId', sp.deal_id,
          'legal', case when sp.legal_id is not null then jsonb_build_object(
            'id', sp.legal_id,
            'name', coalesce(sp.legal_name, 'Запись не найдена'),
            'entityId', case when sp.leg_found_id is not null then v_legal_entity else null end
          ) else null end,
          'counterparty', case when sp.cpty_id is not null then jsonb_build_object(
            'id', sp.cpty_id,
            'name', coalesce(sp.cpty_name, 'Запись не найдена'),
            'entityId', case when sp.cpty_found_id is not null then v_cpty_entity else null end
          ) else null end,
          'startDate', sp.start_raw,
          'endDate', sp.end_raw,
          'condition', sp.condition,
          'cost', sp.cost,
          'costWithoutVat', sp.cost_net,
          'advanceAmount', sp.adv_gross_resolved,
          'advanceAmountWithoutVat', sp.det_adv_net,
          'advancePercent', null,
          'advanceDate', sp.det_adv_date,
          'acceptanceDays', sp.acc_days,
          'acceptanceKind', sp.acc_kind,
          'deferralDays', sp.def_days,
          'deferralKind', sp.def_kind
        ) as stage_obj
      from stage_split sp
    ),
    unioned_parts as (
      select
        s.stage_id || ':advance' as part_key,
        s.stage_id,
        'advance'::text as kind,
        to_char(s.adv_due, 'YYYY-MM-DD') as due_date,
        s.adv_amt as amount,
        s.adv_net as amount_net,
        s.stage_obj,
        s.contract_id,
        s.deal_id,
        s.legal_id,
        s.cpty_id
      from stage_with_net s
      where s.adv_amt > 0
      union all
      select
        s.stage_id || ':postpay' as part_key,
        s.stage_id,
        'postpay'::text as kind,
        to_char(s.postpay_due, 'YYYY-MM-DD') as due_date,
        s.postpay_amt as amount,
        case
          when s.cost_net is null or s.adv_net is null then null
          else round(s.cost_net - s.adv_net, 2)
        end as amount_net,
        s.stage_obj,
        s.contract_id,
        s.deal_id,
        s.legal_id,
        s.cpty_id
      from stage_with_net s
      where s.postpay_amt > 0
    )
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'key', u.part_key,
          'stageId', u.stage_id,
          'kind', u.kind,
          'dueDate', u.due_date,
          'amount', u.amount,
          'amountWithoutVat', u.amount_net,
          'contractId', u.contract_id,
          'dealId', u.deal_id,
          'legalId', u.legal_id,
          'counterpartyId', u.cpty_id,
          'stage', u.stage_obj
        )
        order by u.due_date asc nulls last, u.stage_id asc, u.kind asc
      ),
      '[]'::jsonb
    )
    into v_parts
    from unioned_parts u;
  end if;

  -- Index parts and open balances.
  for v_part in select * from jsonb_array_elements(v_parts)
  loop
    v_key := v_part ->> 'key';
    v_part_by_key := jsonb_set(v_part_by_key, array[v_key], v_part, true);
    v_open := jsonb_set(v_open, array[v_key], v_part -> 'amount', true);
  end loop;

  -- 4. Load effective DDS fact receipts via `payment_calendar_dds_fact` (uses `dds_registry_rows`).
  v_fact := public.payment_calendar_dds_fact(p_viewer);
  if coalesce((v_fact ->> 'available')::boolean, false) then
    v_has_status := coalesce((v_fact ->> 'hasStatusField')::boolean, false);
    v_require_date_le_today := not v_has_status;
    v_receipts_arr := coalesce(v_fact -> 'receipts', '[]'::jsonb);
    if v_include_effective then
      v_effective_ids := coalesce(v_fact -> 'effectiveIds', '[]'::jsonb);
    end if;
  else
    -- Fallback when `dds_register_rpc` is not deployed on this stand.
    return jsonb_build_object('available', false);
  end if;

  for v_rcpt in select * from jsonb_array_elements(v_receipts_arr)
  loop
    v_receipt_by_id := jsonb_set(v_receipt_by_id, array[v_rcpt ->> 'id'], v_rcpt, true);
  end loop;

  -- 5. Apply manual allocations (1-to-1 with schedule.ts).
  select coalesce(array_agg(m.dds_record_id), array[]::text[])
  into v_manual_ids
  from public.payment_receipt_manual_mode m
  where v_receipt_by_id ? m.dds_record_id;

  for v_rec in
    select pa.dds_record_id, pa.stage_id, pa.part_kind, pa.amount
    from public.payment_allocations pa
    where v_receipt_by_id ? pa.dds_record_id
    order by pa.created_at asc, pa.id asc
  loop
    v_rcpt := v_receipt_by_id -> v_rec.dds_record_id;
    if (v_rcpt ->> 'amount')::numeric <= 0
       or (v_require_date_le_today and (v_rcpt ->> 'date') > v_today_iso) then
      continue;
    end if;

    v_rest := coalesce((v_manual_rest ->> v_rec.dds_record_id)::numeric, (v_rcpt ->> 'amount')::numeric);
    v_key := v_rec.stage_id || ':' || v_rec.part_kind;
    v_amt := least(v_rest, round(v_rec.amount, 2));

    if v_part_by_key ? v_key and v_amt > 0 then
      v_before := round((v_rcpt ->> 'amount')::numeric - v_rest, 2);
      v_share_net := public.payment_calendar_split_net(
        (v_rcpt ->> 'amount')::numeric,
        case when v_rcpt ->> 'amountWithoutVat' is not null
          then (v_rcpt ->> 'amountWithoutVat')::numeric else null end,
        v_amt,
        v_before
      );
      v_alloc_list := coalesce(v_shares -> v_key, '[]'::jsonb) || jsonb_build_array(
        jsonb_build_object(
          'receiptId', v_rec.dds_record_id,
          'amount', v_amt,
          'amountWithoutVat', v_share_net,
          'manual', true
        )
      );
      v_shares := jsonb_set(v_shares, array[v_key], v_alloc_list, true);
      v_open := jsonb_set(
        v_open,
        array[v_key],
        to_jsonb(round(coalesce((v_open ->> v_key)::numeric, 0) - v_amt, 2)),
        true
      );
      v_manual_rest := jsonb_set(
        v_manual_rest,
        array[v_rec.dds_record_id],
        to_jsonb(round(v_rest - v_amt, 2)),
        true
      );
    else
      v_manual_rest := jsonb_set(
        v_manual_rest,
        array[v_rec.dds_record_id],
        to_jsonb(v_rest),
        true
      );
    end if;
  end loop;

  -- 6. Auto-allocate remaining non-manual receipts + collect unallocated.
  for v_rcpt in
    select value
    from jsonb_array_elements(v_receipts_arr) value
    where (value ->> 'amount')::numeric > 0
      and (not v_require_date_le_today or (value ->> 'date') <= v_today_iso)
    order by value ->> 'date' asc, value ->> 'id' asc
  loop
    v_key := v_rcpt ->> 'id';
    v_rest := coalesce((v_manual_rest ->> v_key)::numeric, (v_rcpt ->> 'amount')::numeric);

    if not (v_manual_rest ? v_key) and not (v_key = any(v_manual_ids)) then
      v_scope_kind := case
        when nullif(v_rcpt ->> 'stageId', '') is not null then 'stage'
        when nullif(v_rcpt ->> 'contractId', '') is not null then 'contract'
        when nullif(v_rcpt ->> 'dealId', '') is not null then 'deal'
        when nullif(v_rcpt ->> 'legalId', '') is not null
             and nullif(v_rcpt ->> 'counterpartyId', '') is not null then 'party'
        else null
      end;

      if v_scope_kind is not null then
        v_cand_count := 0;
        v_exact_count := 0;
        v_cand_key := null;
        v_exact_key := null;

        for v_part in select * from jsonb_array_elements(v_parts)
        loop
          v_p_open := coalesce((v_open ->> (v_part ->> 'key'))::numeric, 0);
          if v_p_open <= 0 then
            continue;
          end if;
          if (nullif(v_rcpt ->> 'stageId', '') is not null and (v_part ->> 'stageId') is distinct from (v_rcpt ->> 'stageId'))
             or (nullif(v_rcpt ->> 'contractId', '') is not null and (v_part ->> 'contractId') is distinct from (v_rcpt ->> 'contractId'))
             or (nullif(v_rcpt ->> 'dealId', '') is not null and (v_part ->> 'dealId') is distinct from (v_rcpt ->> 'dealId'))
             or (nullif(v_rcpt ->> 'counterpartyId', '') is not null and (v_part ->> 'counterpartyId') is distinct from (v_rcpt ->> 'counterpartyId'))
             or (nullif(v_rcpt ->> 'legalId', '') is not null and (v_part ->> 'legalId') is distinct from (v_rcpt ->> 'legalId')) then
            continue;
          end if;

          v_cand_count := v_cand_count + 1;
          v_cand_key := v_part ->> 'key';
          if v_p_open = v_rest then
            v_exact_count := v_exact_count + 1;
            v_exact_key := v_part ->> 'key';
          end if;
        end loop;

        v_match_key := case
          when v_exact_count = 1 then v_exact_key
          when v_scope_kind <> 'party' and v_cand_count = 1 then v_cand_key
          else null
        end;

        if v_match_key is not null then
          v_amt := least(v_rest, coalesce((v_open ->> v_match_key)::numeric, 0));
          if v_amt > 0 then
            v_before := round((v_rcpt ->> 'amount')::numeric - v_rest, 2);
            v_share_net := public.payment_calendar_split_net(
              (v_rcpt ->> 'amount')::numeric,
              case when v_rcpt ->> 'amountWithoutVat' is not null
                then (v_rcpt ->> 'amountWithoutVat')::numeric else null end,
              v_amt,
              v_before
            );
            v_alloc_list := coalesce(v_shares -> v_match_key, '[]'::jsonb) || jsonb_build_array(
              jsonb_build_object(
                'receiptId', v_key,
                'amount', v_amt,
                'amountWithoutVat', v_share_net,
                'manual', false
              )
            );
            v_shares := jsonb_set(v_shares, array[v_match_key], v_alloc_list, true);
            v_open := jsonb_set(
              v_open,
              array[v_match_key],
              to_jsonb(round(coalesce((v_open ->> v_match_key)::numeric, 0) - v_amt, 2)),
              true
            );
            v_rest := round(v_rest - v_amt, 2);
          end if;
        end if;
      end if;
    end if;

    if v_rest > 0 then
      v_before := round((v_rcpt ->> 'amount')::numeric - v_rest, 2);
      v_share_net := public.payment_calendar_split_net(
        (v_rcpt ->> 'amount')::numeric,
        case when v_rcpt ->> 'amountWithoutVat' is not null
          then (v_rcpt ->> 'amountWithoutVat')::numeric else null end,
        v_rest,
        v_before
      );
      v_unallocated := v_unallocated || jsonb_build_array(
        jsonb_build_object(
          'receipt', v_rcpt,
          'amount', v_rest,
          'amountWithoutVat', v_share_net
        )
      );
    end if;
  end loop;

  -- 7. Assemble PaymentRow objects with paid / remaining / status / overdueDays.
  for v_part in select * from jsonb_array_elements(v_parts)
  loop
    v_key := v_part ->> 'key';
    v_alloc_list := coalesce(v_shares -> v_key, '[]'::jsonb);
    v_paid := 0;
    v_paid_net := 0;
    v_paid_net_ok := true;

    for v_share in select * from jsonb_array_elements(v_alloc_list)
    loop
      v_paid := v_paid + coalesce((v_share ->> 'amount')::numeric, 0);
      if v_share ->> 'amountWithoutVat' is null then
        v_paid_net_ok := false;
      else
        v_paid_net := v_paid_net + (v_share ->> 'amountWithoutVat')::numeric;
      end if;
    end loop;

    v_paid := round(v_paid, 2);
    v_paid_net := case when v_paid_net_ok then round(v_paid_net, 2) else null end;
    v_amt := (v_part ->> 'amount')::numeric;
    v_remaining := round(greatest(0, v_amt - v_paid), 2);
    v_due_date := public.payment_calendar_iso_date(v_part ->> 'dueDate');

    v_status := case
      when v_paid = v_amt then 'paid'
      when v_paid > v_amt then 'overpaid'
      when v_due_date is not null and v_due_date < v_today then 'overdue'
      when v_paid > 0 then 'partial'
      else 'planned'
    end;
    v_overdue_days := case
      when v_status = 'overdue' and v_due_date is not null then (v_today - v_due_date)
      else 0
    end;

    v_all_rows := v_all_rows || jsonb_build_array(
      jsonb_build_object(
        'key', v_key,
        'stage', v_part -> 'stage',
        'kind', v_part ->> 'kind',
        'direction', 'income',
        'dueDate', v_part ->> 'dueDate',
        'amount', v_amt,
        'amountWithoutVat', v_part -> 'amountWithoutVat',
        'paid', v_paid,
        'paidWithoutVat', v_paid_net,
        'remaining', v_remaining,
        'overdueDays', v_overdue_days,
        'status', v_status,
        'receipts', v_alloc_list
      )
    );
  end loop;

  -- 7b. Append approved request payments (planned outflows) for the main calendar pool.
  -- One calendar row is one payment. Article, legal entity, counterparty, contract,
  -- deal, stage link and VAT rate are read from the parent request.
  if v_payment_entity is not null
     and v_pay_link_field is not null
     and v_pay_date_field is not null
     and v_request_entity is not null
     and v_req_read
     and v_scope_stage is null
     and v_scope_deal is null
     and v_scope_open_dds is null
     and exists (select 1 from public.entities where id = v_payment_entity)
     and exists (select 1 from public.entities where id = v_request_entity) then
    with pay_raw as (
      select
        pay.id as pay_id,
        pay.field_values as pay_vals,
        rq.id as req_id,
        rq.field_values as rq_vals,
        public.payment_calendar_iso_date(pay.field_values ->> v_pay_date_field) as due_date,
        case when v_pay_stage_field is not null
          then public.pts_first_id(pay.field_values ->> v_pay_stage_field) end as stage_opt,
        case when v_req_article_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_article_field) end as article_id,
        case when v_req_legal_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_legal_field) end as legal_id,
        case when v_req_cpty_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_cpty_field) end as cpty_id,
        case when v_req_contract_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_contract_field) end as contract_id,
        case when v_req_deal_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_deal_field) end as deal_id,
        case when v_req_cstage_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_cstage_field) end as linked_stage_id
      from public.entity_records pay
      join public.entity_records rq
        on rq.entity_id = v_request_entity
       and rq.id = public.pts_first_id(pay.field_values ->> v_pay_link_field)
      where pay.entity_id = v_payment_entity
        and (
          v_req_scope = 'all'
          or (
            v_has_dds_reg
            and public.dds_record_visible(
              v_req_scope, v_req_filter, v_req_own_fields,
              v_request_entity, rq.field_values, rq.id, rq.created_by, rq.auth_user_id::text,
              v_vuser, v_vauth, v_vvals,
              v_req_urf, v_req_dept_p, v_dept_ids
            )
          )
          or (
            not v_has_dds_reg
            and v_req_scope = 'own'
            and (rq.created_by = auth.uid()::text or rq.auth_user_id = auth.uid())
          )
        )
    ),
    pay_filtered as (
      select
        pr.*,
        case when v_pay_net_field is not null
          then public.payment_calendar_parse_amount(pr.pay_vals ->> v_pay_net_field) end as rq_net,
        case when v_pay_gross_field is not null
          then public.payment_calendar_parse_amount(pr.pay_vals ->> v_pay_gross_field) end as rq_gross,
        case when v_pay_vat_field is not null
          then public.payment_calendar_parse_amount(pr.pay_vals ->> v_pay_vat_field) end as rq_vat,
        case when v_req_rate_field is not null
          then public.payment_calendar_parse_rate(v_request_entity, v_req_rate_field, pr.rq_vals ->> v_req_rate_field) end as rq_rate,
        art.field_values as art_vals,
        ct.field_values as ct_vals,
        lg.field_values as lg_vals,
        cp.field_values as cp_vals
      from pay_raw pr
      left join public.entity_records art
        on v_article_entity is not null and art.id = pr.article_id and art.entity_id = v_article_entity
      left join public.entity_records ct
        on v_contract_entity is not null and ct.id = pr.contract_id and ct.entity_id = v_contract_entity
      left join public.entity_records lg
        on v_legal_entity is not null and lg.id = pr.legal_id and lg.entity_id = v_legal_entity
      left join public.entity_records cp
        on v_cpty_entity is not null and cp.id = pr.cpty_id and cp.entity_id = v_cpty_entity
      where pr.due_date is not null
        and (
          cardinality(case when cardinality(v_pay_plan_stages) > 0 or cardinality(v_pay_paid_stages) > 0
            then v_pay_plan_stages || v_pay_paid_stages
            else v_req_allowed_stages end) = 0
          or (
            pr.stage_opt is not null
            and pr.stage_opt = any(
              case when cardinality(v_pay_plan_stages) > 0 or cardinality(v_pay_paid_stages) > 0
                then v_pay_plan_stages || v_pay_paid_stages
                else v_req_allowed_stages end
            )
          )
        )
        and (
          v_all_access
          or cardinality(v_legal_ids) = 0
          or pr.legal_id is null
          or pr.legal_id = any(v_legal_ids)
        )
    ),
    pay_calc as (
      select
        pf.*,
        coalesce(
          pf.rq_gross,
          case when pf.rq_net is not null
            then round(pf.rq_net + coalesce(pf.rq_vat, round(pf.rq_net * coalesce(pf.rq_rate, 0) / 100, 2)), 2)
          end
        ) as amount,
        coalesce(
          pf.rq_net,
          case
            when pf.rq_gross is not null and pf.rq_vat is not null then round(pf.rq_gross - pf.rq_vat, 2)
            when pf.rq_gross is not null and pf.rq_rate is not null and pf.rq_rate >= 0
              then round(pf.rq_gross / (1 + pf.rq_rate / 100), 2)
            else null
          end
        ) as amount_net,
        (
          cardinality(case when cardinality(v_pay_paid_stages) > 0 then v_pay_paid_stages else v_req_paid_stages end) > 0
          and pf.stage_opt is not null
          and pf.stage_opt = any(case when cardinality(v_pay_paid_stages) > 0 then v_pay_paid_stages else v_req_paid_stages end)
        ) as is_paid,
        case
          when pf.art_vals is not null
               and v_art_movement_field is not null
               and v_income_opt is not null
               and v_income_opt = any(public.pts_ids(pf.art_vals ->> v_art_movement_field))
            then 'income'
          else 'expense'
        end as direction,
        case
          when pf.art_vals is not null and v_cluster_field is not null
            then public.pts_first_id(pf.art_vals ->> v_cluster_field)
          else null
        end as activity_id
      from pay_filtered pf
    ),
    pay_final as (
      select
        pc.*,
        round(pc.amount, 2) as amt_rounded,
        case when pc.amount_net is not null then round(pc.amount_net, 2) else null end as net_rounded,
        case
          when pc.is_paid then 'paid'
          when pc.due_date < v_today then 'overdue'
          else 'planned'
        end as status,
        case
          when not pc.is_paid and pc.due_date < v_today then (v_today - pc.due_date)
          else 0
        end as overdue_days,
        coalesce(
          nullif(btrim(pc.pay_vals ->> (v_title_fields ->> v_payment_entity)), ''),
          pc.pay_id
        ) as req_name,
        case when pc.contract_id is not null then
          jsonb_build_object(
            'id', pc.contract_id,
            'name', coalesce(nullif(btrim(pc.ct_vals ->> (v_title_fields ->> v_contract_entity)), ''), 'Запись не найдена'),
            'entityId', case when pc.ct_vals is not null then v_contract_entity else null end
          )
        else null end as contract_ref,
        case when pc.legal_id is not null then
          jsonb_build_object(
            'id', pc.legal_id,
            'name', coalesce(nullif(btrim(pc.lg_vals ->> (v_title_fields ->> v_legal_entity)), ''), 'Запись не найдена'),
            'entityId', case when pc.lg_vals is not null then v_legal_entity else null end
          )
        else null end as legal_ref,
        case when pc.cpty_id is not null then
          jsonb_build_object(
            'id', pc.cpty_id,
            'name', coalesce(nullif(btrim(pc.cp_vals ->> (v_title_fields ->> v_cpty_entity)), ''), 'Запись не найдена'),
            'entityId', case when pc.cp_vals is not null then v_cpty_entity else null end
          )
        else null end as cpty_ref
      from pay_calc pc
      where pc.amount is not null and pc.amount > 0
    )
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'key', 'request:' || f.pay_id,
          'kind', 'request',
          'direction', f.direction,
          'sourceEntityId', v_payment_entity,
          'sourceRecordId', f.pay_id,
          'dueDate', to_char(f.due_date, 'YYYY-MM-DD'),
          'amount', f.amt_rounded,
          'amountWithoutVat', f.net_rounded,
          'paid', case when f.is_paid then f.amt_rounded else 0 end,
          'paidWithoutVat', case
            when f.is_paid then f.net_rounded
            when f.net_rounded is not null then 0
            else null
          end,
          'remaining', case when f.is_paid then 0 else f.amt_rounded end,
          'overdueDays', f.overdue_days,
          'status', f.status,
          'receipts', '[]'::jsonb,
          'stage', jsonb_build_object(
            'id', coalesce(f.linked_stage_id, ''),
            'name', f.req_name,
            'articleId', f.article_id,
            'activityId', f.activity_id,
            'contract', f.contract_ref,
            'dealId', f.deal_id,
            'legal', f.legal_ref,
            'counterparty', f.cpty_ref,
            'startDate', null,
            'endDate', null,
            'condition', 'postpay',
            'cost', f.amt_rounded,
            'costWithoutVat', f.net_rounded,
            'advanceAmount', null,
            'advanceAmountWithoutVat', null,
            'advancePercent', null,
            'advanceDate', null,
            'acceptanceDays', 0,
            'acceptanceKind', 'calendar',
            'deferralDays', 0,
            'deferralKind', 'calendar'
          )
        )
        order by f.due_date asc, f.pay_id asc
      ),
      '[]'::jsonb
    )
    into v_req_rows
    from pay_final f;

    if jsonb_array_length(v_req_rows) > 0 then
      select coalesce(
        jsonb_agg(r order by (r ->> 'dueDate') asc nulls last, (r ->> 'key') asc),
        '[]'::jsonb
      )
      into v_all_rows
      from jsonb_array_elements(v_all_rows || v_req_rows) as r;
    end if;
  elsif v_request_entity is not null
     and v_req_read
     and v_req_date_field is not null
     and v_scope_stage is null
     and v_scope_deal is null
     and v_scope_open_dds is null
     and exists (select 1 from public.entities where id = v_request_entity) then
    with req_raw as (
      select
        rq.id as req_id,
        rq.field_values as rq_vals,
        public.payment_calendar_iso_date(rq.field_values ->> v_req_date_field) as due_date,
        case when v_req_stage_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_stage_field) end as stage_opt,
        case when v_req_article_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_article_field) end as article_id,
        case when v_req_legal_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_legal_field) end as legal_id,
        case when v_req_cpty_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_cpty_field) end as cpty_id,
        case when v_req_contract_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_contract_field) end as contract_id,
        case when v_req_deal_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_deal_field) end as deal_id,
        case when v_req_cstage_field is not null
          then public.pts_first_id(rq.field_values ->> v_req_cstage_field) end as linked_stage_id
      from public.entity_records rq
      where rq.entity_id = v_request_entity
        and (
          v_req_scope = 'all'
          or (
            v_has_dds_reg
            and public.dds_record_visible(
              v_req_scope, v_req_filter, v_req_own_fields,
              v_request_entity, rq.field_values, rq.id, rq.created_by, rq.auth_user_id::text,
              v_vuser, v_vauth, v_vvals,
              v_req_urf, v_req_dept_p, v_dept_ids
            )
          )
          or (
            not v_has_dds_reg
            and v_req_scope = 'own'
            and (rq.created_by = auth.uid()::text or rq.auth_user_id = auth.uid())
          )
        )
    ),
    req_filtered as (
      select
        rr.*,
        case when v_req_net_field is not null
          then public.payment_calendar_parse_amount(rr.rq_vals ->> v_req_net_field) end as rq_net,
        case when v_req_gross_field is not null
          then public.payment_calendar_parse_amount(rr.rq_vals ->> v_req_gross_field) end as rq_gross,
        case when v_req_vat_field is not null
          then public.payment_calendar_parse_amount(rr.rq_vals ->> v_req_vat_field) end as rq_vat,
        case when v_req_rate_field is not null
          then public.payment_calendar_parse_rate(v_request_entity, v_req_rate_field, rr.rq_vals ->> v_req_rate_field) end as rq_rate,
        art.field_values as art_vals,
        ct.field_values as ct_vals,
        lg.field_values as lg_vals,
        cp.field_values as cp_vals
      from req_raw rr
      left join public.entity_records art
        on v_article_entity is not null and art.id = rr.article_id and art.entity_id = v_article_entity
      left join public.entity_records ct
        on v_contract_entity is not null and ct.id = rr.contract_id and ct.entity_id = v_contract_entity
      left join public.entity_records lg
        on v_legal_entity is not null and lg.id = rr.legal_id and lg.entity_id = v_legal_entity
      left join public.entity_records cp
        on v_cpty_entity is not null and cp.id = rr.cpty_id and cp.entity_id = v_cpty_entity
      where rr.due_date is not null
        and (
          cardinality(v_req_allowed_stages) = 0
          or (rr.stage_opt is not null and rr.stage_opt = any(v_req_allowed_stages))
        )
        and (
          v_all_access
          or cardinality(v_legal_ids) = 0
          or rr.legal_id is null
          or rr.legal_id = any(v_legal_ids)
        )
    ),
    req_calc as (
      select
        rf.*,
        coalesce(
          rf.rq_gross,
          case when rf.rq_net is not null
            then round(rf.rq_net + coalesce(rf.rq_vat, round(rf.rq_net * coalesce(rf.rq_rate, 0) / 100, 2)), 2)
          end
        ) as amount,
        coalesce(
          rf.rq_net,
          case
            when rf.rq_gross is not null and rf.rq_vat is not null then round(rf.rq_gross - rf.rq_vat, 2)
            when rf.rq_gross is not null and rf.rq_rate is not null and rf.rq_rate >= 0
              then round(rf.rq_gross / (1 + rf.rq_rate / 100), 2)
            else null
          end
        ) as amount_net,
        (cardinality(v_req_paid_stages) > 0 and rf.stage_opt is not null and rf.stage_opt = any(v_req_paid_stages)) as is_paid,
        case
          when rf.art_vals is not null
               and v_art_movement_field is not null
               and v_income_opt is not null
               and v_income_opt = any(public.pts_ids(rf.art_vals ->> v_art_movement_field))
            then 'income'
          else 'expense'
        end as direction,
        case
          when rf.art_vals is not null and v_cluster_field is not null
            then public.pts_first_id(rf.art_vals ->> v_cluster_field)
          else null
        end as activity_id
      from req_filtered rf
    ),
    req_final as (
      select
        rc.*,
        round(rc.amount, 2) as amt_rounded,
        case when rc.amount_net is not null then round(rc.amount_net, 2) else null end as net_rounded,
        case
          when rc.is_paid then 'paid'
          when rc.due_date < v_today then 'overdue'
          else 'planned'
        end as status,
        case
          when not rc.is_paid and rc.due_date < v_today then (v_today - rc.due_date)
          else 0
        end as overdue_days,
        coalesce(
          nullif(btrim(rc.rq_vals ->> (v_title_fields ->> v_request_entity)), ''),
          rc.req_id
        ) as req_name,
        case when rc.contract_id is not null then
          jsonb_build_object(
            'id', rc.contract_id,
            'name', coalesce(nullif(btrim(rc.ct_vals ->> (v_title_fields ->> v_contract_entity)), ''), 'Запись не найдена'),
            'entityId', case when rc.ct_vals is not null then v_contract_entity else null end
          )
        else null end as contract_ref,
        case when rc.legal_id is not null then
          jsonb_build_object(
            'id', rc.legal_id,
            'name', coalesce(nullif(btrim(rc.lg_vals ->> (v_title_fields ->> v_legal_entity)), ''), 'Запись не найдена'),
            'entityId', case when rc.lg_vals is not null then v_legal_entity else null end
          )
        else null end as legal_ref,
        case when rc.cpty_id is not null then
          jsonb_build_object(
            'id', rc.cpty_id,
            'name', coalesce(nullif(btrim(rc.cp_vals ->> (v_title_fields ->> v_cpty_entity)), ''), 'Запись не найдена'),
            'entityId', case when rc.cp_vals is not null then v_cpty_entity else null end
          )
        else null end as cpty_ref
      from req_calc rc
      where rc.amount is not null and rc.amount > 0
    )
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'key', 'request:' || f.req_id,
          'kind', 'request',
          'direction', f.direction,
          'sourceEntityId', v_request_entity,
          'sourceRecordId', f.req_id,
          'dueDate', to_char(f.due_date, 'YYYY-MM-DD'),
          'amount', f.amt_rounded,
          'amountWithoutVat', f.net_rounded,
          'paid', case when f.is_paid then f.amt_rounded else 0 end,
          'paidWithoutVat', case
            when f.is_paid then f.net_rounded
            when f.net_rounded is not null then 0
            else null
          end,
          'remaining', case when f.is_paid then 0 else f.amt_rounded end,
          'overdueDays', f.overdue_days,
          'status', f.status,
          'receipts', '[]'::jsonb,
          'stage', jsonb_build_object(
            'id', coalesce(f.linked_stage_id, ''),
            'name', f.req_name,
            'articleId', f.article_id,
            'activityId', f.activity_id,
            'contract', f.contract_ref,
            'dealId', f.deal_id,
            'legal', f.legal_ref,
            'counterparty', f.cpty_ref,
            'startDate', null,
            'endDate', null,
            'condition', 'postpay',
            'cost', f.amt_rounded,
            'costWithoutVat', f.net_rounded,
            'advanceAmount', null,
            'advanceAmountWithoutVat', null,
            'advancePercent', null,
            'advanceDate', null,
            'acceptanceDays', 0,
            'acceptanceKind', 'calendar',
            'deferralDays', 0,
            'deferralKind', 'calendar'
          )
        )
        order by f.due_date asc, f.req_id asc
      ),
      '[]'::jsonb
    )
    into v_req_rows
    from req_final f;

    if jsonb_array_length(v_req_rows) > 0 then
      select coalesce(
        jsonb_agg(r order by (r ->> 'dueDate') asc nulls last, (r ->> 'key') asc),
        '[]'::jsonb
      )
      into v_all_rows
      from jsonb_array_elements(v_all_rows || v_req_rows) as r;
    end if;
  end if;

  -- 8. Filter payload strictly by requested screen scope (`p_scope`).
  if v_scope_stage is not null then
    select coalesce(jsonb_agg(r), '[]'::jsonb) into v_out_rows
    from jsonb_array_elements(v_all_rows) r
    where r #>> '{stage,id}' = v_scope_stage;

    select coalesce(jsonb_agg(u), '[]'::jsonb) into v_out_unallocated
    from jsonb_array_elements(v_unallocated) u
    where u #>> '{receipt,stageId}' = v_scope_stage;
  elsif v_scope_deal is not null then
    select coalesce(jsonb_agg(r), '[]'::jsonb) into v_out_rows
    from jsonb_array_elements(v_all_rows) r
    where r #>> '{stage,dealId}' = v_scope_deal;

    select coalesce(jsonb_agg(u), '[]'::jsonb) into v_out_unallocated
    from jsonb_array_elements(v_unallocated) u
    where u #>> '{receipt,dealId}' = v_scope_deal;
  elsif v_scope_open_dds is not null then
    select coalesce(jsonb_agg(r), '[]'::jsonb) into v_out_rows
    from jsonb_array_elements(v_all_rows) r
    where (r ->> 'remaining')::numeric > 0
       or exists (
         select 1
         from jsonb_array_elements(r -> 'receipts') sh
         where sh ->> 'receiptId' = v_scope_open_dds
       );
    v_out_unallocated := '[]'::jsonb;
  else
    v_out_rows := v_all_rows;
    v_out_unallocated := v_unallocated;
  end if;

  -- Include only receipts referenced by the scoped slice (or all receipts for the main page).
  if v_scope_stage is not null or v_scope_deal is not null or v_scope_open_dds is not null then
    select coalesce(array_agg(distinct rid), array[]::text[])
    into v_used_receipt_ids
    from (
      select sh ->> 'receiptId' as rid
      from jsonb_array_elements(v_out_rows) r,
        lateral jsonb_array_elements(r -> 'receipts') sh
      union
      select u #>> '{receipt,id}' as rid
      from jsonb_array_elements(v_out_unallocated) u
    ) ids
    where rid is not null;

    select coalesce(jsonb_agg(rc), '[]'::jsonb) into v_out_receipts
    from jsonb_array_elements(v_receipts_arr) rc
    where (rc ->> 'id') = any(v_used_receipt_ids);
  else
    v_out_receipts := v_receipts_arr;
  end if;

  return jsonb_build_object(
    'available', true,
    'today', v_today_iso,
    'hasStatusField', v_has_status,
    'effectiveIds', v_effective_ids,
    'rows', v_out_rows,
    'receipts', v_out_receipts,
    'unallocated', v_out_unallocated
  );
end;
$$;

-- Preserve strict RPC permissions (no anon access).
revoke all on function public.payment_calendar_settings_validate() from public, anon;
grant execute on function public.payment_calendar_settings_validate() to authenticated, service_role;

revoke all on function public.payment_calendar_slice(jsonb, jsonb) from public, anon;
grant execute on function public.payment_calendar_slice(jsonb, jsonb) to authenticated, service_role;
