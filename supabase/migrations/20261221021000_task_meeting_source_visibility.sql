-- «Встреча-источник» on a task is shown only when the task came from a meeting.
-- The previous migration stripped this condition together with the old type rules.

do $migrate$
declare
  v_tasks public.entities;
  v_def jsonb;
  v_source_id text;
begin
  select * into v_tasks
  from public.entities
  where public.tm_norm(definition ->> 'name') = 'задачи'
    and public.tm_norm(definition ->> 'namePlural') = 'задачи'
    and public.tm_tab_id(definition, 'Подзадачи') is not null
  limit 1;

  if v_tasks.id is null then
    return;
  end if;

  v_def := v_tasks.definition;
  v_source_id := public.tm_field_id(v_def, 'Встреча-источник');
  if v_source_id is null then
    return;
  end if;

  v_def := public.tm_set_field_visibility(
    v_def,
    'Встреча-источник',
    jsonb_build_array(
      public.tm_condition('cond-meeting-source-filled', v_source_id, 'notEmpty')
    )
  );

  perform public.tm_publish_entity(
    v_tasks.id,
    v_def,
    'Встреча-источник видна только у задачи по итогам встречи'
  );
end;
$migrate$;
