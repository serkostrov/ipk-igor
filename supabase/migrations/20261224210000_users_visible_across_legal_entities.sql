-- Users are a shared directory. Role «вижу только» юрлица must not hide
-- people of another company: a GIP limited to ИПК / САПР still assigns work
-- to a colleague from Рискофф. Other entities keep the legal-entity gate.
-- Users entity is resolved by definition.systemKey, then viewer.systemEntityIds.

create or replace function public.er_record_matches_legal_entities_allowing_own(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_allowed text[];
  v_legal_id text := nullif(p_viewer -> 'systemEntityIds' ->> 'legalEntities', '');
  v_users_id text := nullif(p_viewer -> 'systemEntityIds' ->> 'users', '');
  v_linked text[];
  v_access jsonb;
  v_scope text;
begin
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;

  if v_users_id is not null and p_record.entity_id = v_users_id then
    return true;
  end if;
  if exists (
    select 1
    from public.entities e
    where e.id = p_record.entity_id
      and coalesce(e.definition ->> 'systemKey', '') = 'users'
  ) then
    return true;
  end if;

  select coalesce(array_agg(el), array[]::text[])
  into v_allowed
  from jsonb_array_elements_text(coalesce(p_viewer -> 'legalEntityIds', '[]'::jsonb)) as el;

  if cardinality(v_allowed) = 0 or v_legal_id is null then
    return true;
  end if;

  if not public.er_entity_can_link_to_legal_entities(p_record.entity_id, v_legal_id, 0, array[]::text[]) then
    return true;
  end if;

  v_linked := public.er_collect_record_legal_entity_ids(p_record, v_legal_id, 0, array[]::text[]);
  if cardinality(v_linked) = 0 then
    return true;
  end if;
  if v_linked && v_allowed then
    return true;
  end if;

  -- Legal gate failed: allow personal own-scope bypass ONLY when entity scope = 'own'.
  if p_viewer -> 'role' is null or jsonb_typeof(p_viewer -> 'role') <> 'object' then
    return true;
  end if;
  v_access := public.er_entity_access(p_viewer, p_record.entity_id);
  v_scope := coalesce(v_access ->> 'scope', 'own');
  if v_scope <> 'own' then
    return false;
  end if;
  return public.er_record_matches_own_scope(p_viewer, p_record);
end;
$$;
