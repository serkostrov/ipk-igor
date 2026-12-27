-- Заморозка версии: запрет правок, перепись ensure/link протокола без id стенда.

create or replace function public.tkp_recalc_guard_frozen_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity text;
  v_values jsonb;
begin
  if current_setting('tkp_recalc.bypass_freeze', true) = '1' then
    if TG_OP = 'DELETE' then
      return OLD;
    end if;
    return NEW;
  end if;

  if TG_OP = 'DELETE' then
    v_entity := OLD.entity_id;
    v_values := OLD.field_values;
  else
    v_entity := NEW.entity_id;
    v_values := OLD.field_values;
  end if;

  if public.tkp_recalc_record_frozen(v_entity, v_values)
    and not public.tkp_recalc_is_admin()
  then
    raise exception 'Замороженную версию расчёта ТКП может изменить только администратор';
  end if;

  if TG_OP = 'DELETE' then
    return OLD;
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_tkp_recalc_guard_frozen on public.entity_records;
create trigger trg_tkp_recalc_guard_frozen
  before update or delete on public.entity_records
  for each row
  execute function public.tkp_recalc_guard_frozen_record();

create or replace function public.lead_ensure_launch_protocol()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_stage text;
  v_gip_stage text;
  v_lead_name text;
  v_review public.entity_records;
  v_values jsonb;
begin
  if NEW.entity_id is distinct from v_cfg ->> 'leadEntityId' then
    return NEW;
  end if;
  if v_cfg ->> 'protocolEntityId' is null then
    return NEW;
  end if;

  -- Во время открытого пересчёта протокол создаёт только назначение ГИПа.
  if exists (
    select 1 from public.tkp_calc_versions
    where lead_id = NEW.id and status = 'in_progress'
  ) then
    return NEW;
  end if;

  v_gip_stage := public.tkp_recalc_option_id(
    v_cfg ->> 'leadEntityId',
    'Стадия',
    'ГИП / ведущий отдел'
  );
  v_stage := coalesce(NEW.field_values ->> (v_cfg ->> 'leadStageFieldId'), '');
  if v_gip_stage is null or v_stage <> v_gip_stage then
    return NEW;
  end if;

  if exists (
    select 1
    from public.entity_records er
    where er.entity_id = v_cfg ->> 'protocolEntityId'
      and NEW.id = any (
        public.tkp_recalc_ids(
          coalesce(er.field_values ->> (v_cfg ->> 'protocolLeadFieldId'), '')
        )
      )
  ) then
    return NEW;
  end if;

  v_lead_name := nullif(
    btrim(coalesce(NEW.field_values ->> (v_cfg ->> 'leadNameFieldId'), '')),
    ''
  );
  v_review := public.tkp_recalc_find_review(NEW.id);
  v_values := jsonb_strip_nulls(jsonb_build_object(
    v_cfg ->> 'protocolLeadFieldId', NEW.id,
    v_cfg ->> 'protocolNameFieldId', coalesce(v_lead_name, 'Протокол запуска'),
    v_cfg ->> 'protocolTkpFieldId', v_review.id
  ));

  perform set_config('tkp_recalc.bypass_freeze', '1', true);
  insert into public.entity_records (id, entity_id, field_values)
  values (
    'record-' || gen_random_uuid()::text,
    v_cfg ->> 'protocolEntityId',
    v_values
  );
  return NEW;
end;
$$;

create or replace function public.tkp_link_launch_protocol()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_lead_id text;
  v_old_lead_id text;
  v_protocol public.entity_records;
  v_review_version text;
  v_proto_version text;
begin
  if NEW.entity_id is distinct from v_cfg ->> 'tkpEntityId' then
    return NEW;
  end if;
  if public.tkp_recalc_record_frozen(NEW.entity_id, NEW.field_values) then
    return NEW;
  end if;

  v_lead_id := coalesce(
    (public.tkp_recalc_ids(NEW.field_values ->> (v_cfg ->> 'tkpLeadFieldId')))[1],
    ''
  );
  if v_lead_id = '' then
    return NEW;
  end if;

  if TG_OP = 'UPDATE' then
    v_old_lead_id := coalesce(
      (public.tkp_recalc_ids(OLD.field_values ->> (v_cfg ->> 'tkpLeadFieldId')))[1],
      ''
    );
    if v_old_lead_id = v_lead_id
      and coalesce(
        (public.tkp_recalc_ids(
          (select field_values ->> (v_cfg ->> 'protocolTkpFieldId')
           from public.entity_records
           where id = (
             select protocol_id from public.tkp_calc_versions
             where review_id = NEW.id
             limit 1
           ))
        ))[1],
        ''
      ) = NEW.id
    then
      return NEW;
    end if;
  end if;

  v_review_version := coalesce(
    NEW.field_values ->> (v_cfg ->> 'tkpVersionNoFieldId'),
    ''
  );

  -- Связываем текущую незамороженную пару одной версии, а не последний разбор лида.
  select er.* into v_protocol
  from public.entity_records er
  where er.entity_id = v_cfg ->> 'protocolEntityId'
    and v_lead_id = any (
      public.tkp_recalc_ids(
        coalesce(er.field_values ->> (v_cfg ->> 'protocolLeadFieldId'), '')
      )
    )
    and not public.tkp_recalc_record_frozen(er.entity_id, er.field_values)
    and (
      v_review_version = ''
      or coalesce(er.field_values ->> (v_cfg ->> 'protocolVersionNoFieldId'), '')
        in ('', v_review_version)
    )
  order by er.created_at desc, er.id desc
  limit 1;

  if v_protocol.id is null then
    return NEW;
  end if;

  v_proto_version := coalesce(
    v_protocol.field_values ->> (v_cfg ->> 'protocolVersionNoFieldId'),
    ''
  );
  if v_review_version <> '' and v_proto_version <> ''
    and v_review_version <> v_proto_version
  then
    return NEW;
  end if;

  if coalesce(
    (public.tkp_recalc_ids(
      v_protocol.field_values ->> (v_cfg ->> 'protocolTkpFieldId')
    ))[1],
    ''
  ) = ''
  then
    perform public.tkp_recalc_patch_record(
      v_protocol.id,
      jsonb_build_object(v_cfg ->> 'protocolTkpFieldId', NEW.id)
    );
  end if;

  return NEW;
end;
$$;
