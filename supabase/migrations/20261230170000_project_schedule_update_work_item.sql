-- Update one schedule task, then recalculate dates.
-- Idempotent: replaces project_schedule_update_work_item.

create or replace function public.project_schedule_update_work_item(
  p_project_entity_id text,
  p_project_record_id text,
  p_work_item_id uuid,
  p_name text,
  p_duration_business_days integer,
  p_stage_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item public.project_work_items%ROWTYPE;
  v_name text;
  v_duration integer;
  v_stage_code text;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;

  v_name := btrim(coalesce(p_name, ''));
  if v_name = '' then
    raise exception 'Укажите название задачи';
  end if;

  v_duration := coalesce(p_duration_business_days, 0);
  if v_duration < 1 then
    raise exception 'Длительность должна быть не меньше 1 рабочего дня';
  end if;
  if v_duration > 3650 then
    raise exception 'Длительность слишком большая';
  end if;

  select *
    into v_item
  from public.project_work_items
  where id = p_work_item_id
    and project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  if not found then
    raise exception 'Задача не найдена';
  end if;

  if p_stage_id is not null and not exists (
    select 1
    from public.project_stages
    where id = p_stage_id
      and project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
  ) then
    raise exception 'Этап не найден';
  end if;

  v_stage_code := null;
  if p_stage_id is not null then
    select wi.stage_code
      into v_stage_code
    from public.project_work_items wi
    where wi.project_entity_id = p_project_entity_id
      and wi.project_record_id = p_project_record_id
      and wi.stage_id = p_stage_id
      and wi.id <> p_work_item_id
      and nullif(btrim(wi.stage_code), '') is not null
    order by wi.row_order, wi.id
    limit 1;

    if v_stage_code is null and v_item.stage_id is not distinct from p_stage_id then
      v_stage_code := v_item.stage_code;
    end if;
  end if;

  update public.project_work_items
  set name = v_name,
      duration_business_days = v_duration,
      stage_id = p_stage_id,
      stage_code = v_stage_code,
      version = version + 1,
      updated_at = now()
  where id = v_item.id;

  perform public.project_schedule_recalc_cpm(
    p_project_entity_id,
    p_project_record_id
  );

  select *
    into v_item
  from public.project_work_items
  where id = p_work_item_id;

  return jsonb_build_object(
    'id', v_item.id,
    'name', v_item.name,
    'durationBusinessDays', v_item.duration_business_days,
    'stageId', v_item.stage_id,
    'startDate', v_item.task_start_date,
    'endDate', v_item.task_due_date
  );
end;
$$;

grant execute on function public.project_schedule_update_work_item(
  text, text, uuid, text, integer, uuid
) to authenticated, service_role;
