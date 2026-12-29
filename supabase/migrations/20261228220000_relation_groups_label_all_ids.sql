-- Labels must include every stored relationGroups node, not only leaves.
-- A filled «Стадия/отделы» root is no longer a leaf; without its label the
-- picker cannot resolve the stage when the viewer cannot list that catalog.
-- Condition matching still uses leaf ids via er_condition_field_ids.

create or replace function public.er_collect_relation_group_all_ids(p_nodes jsonb)
returns text[]
language plpgsql
immutable
as $$
declare
  v_out text[] := array[]::text[];
  v_node jsonb;
  v_children jsonb;
  v_id text;
  v_sub text[];
  v_el text;
begin
  if p_nodes is null or jsonb_typeof(p_nodes) <> 'array' then
    return v_out;
  end if;
  for v_node in select n from jsonb_array_elements(p_nodes) as n loop
    if jsonb_typeof(v_node) <> 'object' then
      continue;
    end if;
    v_id := btrim(coalesce(v_node ->> 'id', ''));
    if v_id <> '' and not (v_id = any(v_out)) then
      v_out := v_out || v_id;
    end if;
    v_children := v_node -> 'children';
    if v_children is not null and jsonb_typeof(v_children) = 'array' then
      v_sub := public.er_collect_relation_group_all_ids(v_children);
      foreach v_el in array v_sub loop
        if v_el <> '' and not (v_el = any(v_out)) then
          v_out := v_out || v_el;
        end if;
      end loop;
    end if;
  end loop;
  return v_out;
end;
$$;

create or replace function public.er_collect_record_label_ref_ids(
  p_entity_def jsonb,
  p_record public.entity_records,
  p_cell_ids jsonb default null
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ids text[] := array[]::text[];
  v_field jsonb;
  v_type text;
  v_fids text[];
  v_id text;
  v_k text;
  v_arr jsonb;
  v_parsed jsonb;
begin
  if p_entity_def is not null then
    for v_field in
      select f from jsonb_array_elements(public.er_entity_fields(p_entity_def)) as f
    loop
      v_type := coalesce(v_field ->> 'type', '');
      if v_type in ('relation', 'belonging') then
        v_fids := public.er_condition_field_ids(p_record.entity_id, coalesce(p_record.field_values, '{}'::jsonb), v_field);
        foreach v_id in array v_fids loop
          if v_id <> '' and not (v_id = any(v_ids)) then
            v_ids := v_ids || v_id;
          end if;
        end loop;
      elsif v_type = 'relationGroups' then
        begin
          v_parsed := nullif(btrim(coalesce(p_record.field_values ->> (v_field ->> 'id'), '')), '')::jsonb;
        exception when others then
          v_parsed := null;
        end;
        foreach v_id in array public.er_collect_relation_group_all_ids(v_parsed) loop
          if v_id <> '' and not (v_id = any(v_ids)) then
            v_ids := v_ids || v_id;
          end if;
        end loop;
      end if;
    end loop;
  end if;

  if p_cell_ids is not null and jsonb_typeof(p_cell_ids) = 'object' then
    for v_k, v_arr in select key, value from jsonb_each(p_cell_ids) loop
      if jsonb_typeof(v_arr) = 'array' then
        for v_id in select jsonb_array_elements_text(v_arr) loop
          if v_id <> '' and not (v_id = any(v_ids)) then
            v_ids := v_ids || v_id;
          end if;
        end loop;
      end if;
    end loop;
  end if;

  if p_record.created_by is not null and btrim(p_record.created_by) <> ''
     and not (p_record.created_by = any(v_ids)) then
    v_ids := v_ids || p_record.created_by;
  end if;

  return v_ids;
end;
$$;
