-- C-09 п.3, шаг 2a: хардкод «Разбора ТКП» и «Расчётов отделов» для серверного
-- createRecord (`automation_apply_rich_actions`).
--
-- Порт `hardcode-tkp-gip.ts`: сущности находятся по именам, как в браузере
-- (`isTkpAnalysisEntity`, `isDeptCalculationsEntity`), без ID в SQL.
--   * `tkp_analysis_create_defaults` — `applyTkpAnalysisCreateDefaults`:
--     новый «Разбор ТКП» начинается со стадии «Создано» (умолчание сущности
--     «Выбор отделов для расчета» сразу запускало задачи руководителям).
--   * `tkp_is_dept_calculations_def` — серверный createRecord такие строки
--     не создаёт (раскладка по парам стадия×отдел — C-05 `deptcalc_fan_out`).

-- normalizeName: trim + lower + ё→е.
-- entityMatchesLoose: id / имя / мн. число совпадает с ключом или имя содержит ключ.
create or replace function public.tkp_def_matches_loose(p_def jsonb, p_keys text[])
returns boolean
language sql
immutable
set search_path = public
as $$
  select exists (
    select 1
    from unnest(p_keys) as k(key)
    cross join lateral (
      values
        (public.er_norm_name_e(p_def ->> 'id'), true),
        (public.er_norm_name_e(p_def ->> 'name'), false),
        (public.er_norm_name_e(p_def ->> 'namePlural'), false)
    ) as c(value, is_id)
    where coalesce(c.value, '') <> ''
      and (
        c.value = public.er_norm_name_e(k.key)
        or (not c.is_id and strpos(c.value, public.er_norm_name_e(k.key)) > 0)
      )
  );
$$;

create or replace function public.tkp_is_analysis_def(p_def jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_def is not null and (
    public.tkp_def_matches_loose(p_def, array['Разбор ТКП', 'Разборы ТКП'])
    or (
      strpos(public.er_norm_name_e(coalesce(p_def ->> 'name', '') || ' ' || coalesce(p_def ->> 'namePlural', '')), 'разбор') > 0
      and strpos(public.er_norm_name_e(coalesce(p_def ->> 'name', '') || ' ' || coalesce(p_def ->> 'namePlural', '')), 'ткп') > 0
    )
  );
$$;

create or replace function public.tkp_is_dept_calculations_def(p_def jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_def is not null and (
    public.tkp_def_matches_loose(p_def, array[
      'Расчёты отделов', 'Расчеты отделов', 'Расчёт отделов', 'Расчет отделов',
      'Расчёт отдела', 'Расчет отдела', 'Расчёты отдела', 'Расчеты отдела'
    ])
    or (
      strpos(public.er_norm_name_e(coalesce(p_def ->> 'name', '') || ' ' || coalesce(p_def ->> 'namePlural', '')), 'отдел') > 0
      and strpos(public.er_norm_name_e(coalesce(p_def ->> 'name', '') || ' ' || coalesce(p_def ->> 'namePlural', '')), 'расчет') > 0
    )
  );
$$;

-- applyTkpAnalysisCreateDefaults: пустая стадия или «Выбор отделов для
-- расчета» → «Создано»; явно заданная другая стадия остаётся.
create or replace function public.tkp_analysis_create_defaults(
  p_entity_id text,
  p_values jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_entity_id);
  v_values jsonb := coalesce(p_values, '{}'::jsonb);
  v_stage jsonb;
  v_options jsonb;
  v_created text;
  v_select_depts text;
  v_current text;
begin
  if not coalesce(public.tkp_is_analysis_def(v_def), false) then
    return v_values;
  end if;

  -- findTkpAnalysisStageField: список канбана, иначе список «Стадия».
  v_stage := public.er_field_def(v_def, nullif(btrim(coalesce(v_def ->> 'kanbanFieldId', '')), ''));
  if coalesce(v_stage ->> 'type', '') <> 'list' then
    select f into v_stage
    from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
    where f ->> 'type' = 'list'
      and public.er_norm_name_e(public.er_field_display_name(f)) = 'стадия'
    order by n
    limit 1;
  end if;
  if v_stage is null then
    return v_values;
  end if;

  v_options := public.er_resolve_list_options(v_stage);
  select o ->> 'id' into v_created
  from jsonb_array_elements(v_options) with ordinality as t(o, n)
  where public.er_norm_name_e(o ->> 'name') = 'создано'
     or public.er_norm_name_e(o ->> 'name') like 'создано %'
  order by n
  limit 1;
  if v_created is null then
    return v_values;
  end if;

  select o ->> 'id' into v_select_depts
  from jsonb_array_elements(v_options) with ordinality as t(o, n)
  where strpos(public.er_norm_name_e(o ->> 'name'), 'выбор отдел') > 0
    and strpos(public.er_norm_name_e(o ->> 'name'), 'расчет') > 0
  order by n
  limit 1;

  v_current := coalesce((public.er_relation_ids(v_values ->> (v_stage ->> 'id')))[1], '');
  if v_current <> '' and (v_select_depts is null or v_current <> v_select_depts) then
    return v_values;
  end if;
  return v_values || jsonb_build_object(v_stage ->> 'id', v_created);
end;
$$;

revoke all on function public.tkp_def_matches_loose(jsonb, text[]) from public, anon;
revoke all on function public.tkp_is_analysis_def(jsonb) from public, anon;
revoke all on function public.tkp_is_dept_calculations_def(jsonb) from public, anon;
revoke all on function public.tkp_analysis_create_defaults(text, jsonb) from public, anon, authenticated;
