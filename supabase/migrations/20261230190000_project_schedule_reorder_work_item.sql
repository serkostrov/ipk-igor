-- Reorder a schedule task within its stage. Dates and links stay unchanged.
-- Idempotent: replaces project_schedule_reorder_work_item.

create or replace function public.project_schedule_reorder_work_item(
  p_project_entity_id text,
  p_project_record_id text,
  p_work_item_id uuid,
  p_direction text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item public.project_work_items%ROWTYPE;
  v_ids uuid[];
  v_idx integer;
  v_swap integer;
  v_other uuid;
  v_item_order integer;
  v_other_order integer;
  v_base integer;
  v_dupes boolean;
  i integer;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;

  if p_direction not in ('up', 'down') then
    raise exception 'Некорректное направление';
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

  select coalesce(array_agg(id order by row_order, id), array[]::uuid[])
    into v_ids
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and stage_id is not distinct from v_item.stage_id;

  select exists (
    select 1
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and stage_id is not distinct from v_item.stage_id
    group by row_order
    having count(*) > 1
  )
    into v_dupes;

  if coalesce(v_dupes, false) then
    select coalesce(min(row_order), 0)
      into v_base
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and stage_id is not distinct from v_item.stage_id;

    for i in 1..coalesce(cardinality(v_ids), 0) loop
      update public.project_work_items
      set row_order = v_base + i - 1
      where id = v_ids[i];
    end loop;
  end if;

  v_idx := array_position(v_ids, p_work_item_id);
  if v_idx is null then
    raise exception 'Задача не найдена';
  end if;

  v_swap := case when p_direction = 'up' then v_idx - 1 else v_idx + 1 end;
  if v_swap < 1 or v_swap > cardinality(v_ids) then
    return jsonb_build_object('changed', false);
  end if;

  v_other := v_ids[v_swap];

  select row_order into v_item_order
  from public.project_work_items
  where id = p_work_item_id;

  select row_order into v_other_order
  from public.project_work_items
  where id = v_other;

  update public.project_work_items
  set row_order = v_other_order,
      updated_at = now()
  where id = p_work_item_id;

  update public.project_work_items
  set row_order = v_item_order,
      updated_at = now()
  where id = v_other;

  return jsonb_build_object('changed', true);
end;
$$;

grant execute on function public.project_schedule_reorder_work_item(text, text, uuid, text)
  to authenticated;
