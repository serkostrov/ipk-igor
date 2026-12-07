-- «Подзадачи задачника»: outcome «Принять в работу» on «На проверке постановщика»
-- rewrote the status to the SAME stage, so the IF/ELSE gateway never ran and
-- empty «Принимающий» never reached «Принята».
--
-- Aim the accept outcome at «Принята» (Если). The stage gate redirects to
-- «На проверке принимающего» when Принимающий is filled.

do $$
declare
  target_template_id constant text := 'atpl-dc94fb40-a133-4388-a12a-3c3ab9236b88';
  target_entity_id constant text := 'entity-cc6498a0-b906-49e2-bb5b-35300a7429fd';
  status_field constant text := 'field-b963800e-494b-4aef-be2f-960c617fd333';
  acceptor_field constant text := 'field-a77be574-c9fb-4557-82a0-b0718c90cf24';
  from_stage constant text := 'list-f7264030-f78b-4f90-a9c2-e2c2530ca7d3';
  then_stage constant text := 'list-927ee78f-d655-45cb-9225-2862b8ef7d15';
  else_stage constant text := 'list-2b6c9da5-dee7-4760-944c-ffc41603b9a0';
begin
  -- Template + pending task configs: FROM→FROM setField → FROM→THEN.
  update public.automation_task_templates t
  set
    outcomes = (
      select coalesce(jsonb_agg(
        case
          when o->>'label' in ('Принять в работу', 'Принято', 'Принять') then
            jsonb_set(
              o,
              '{actions}',
              (
                select coalesce(jsonb_agg(
                  case
                    when a->>'kind' = 'setField'
                      and a->>'fieldId' = status_field
                      and a->>'value' in (from_stage, else_stage)
                    then jsonb_set(a, '{value}', to_jsonb(then_stage))
                    else a
                  end
                ), '[]'::jsonb)
                from jsonb_array_elements(coalesce(o->'actions', '[]'::jsonb)) a
              )
            )
          else o
        end
      ), '[]'::jsonb)
      from jsonb_array_elements(coalesce(t.outcomes, '[]'::jsonb)) o
    ),
    updated_at = now()
  where t.id = target_template_id;

  update public.automation_tasks task
  set
    config = jsonb_set(
      task.config,
      '{outcomes}',
      (
        select coalesce(jsonb_agg(
          case
            when o->>'label' in ('Принять в работу', 'Принято', 'Принять') then
              jsonb_set(
                o,
                '{actions}',
                (
                  select coalesce(jsonb_agg(
                    case
                      when a->>'kind' = 'setField'
                        and a->>'fieldId' = status_field
                        and a->>'value' in (from_stage, else_stage)
                      then jsonb_set(a, '{value}', to_jsonb(then_stage))
                      else a
                    end
                  ), '[]'::jsonb)
                  from jsonb_array_elements(coalesce(o->'actions', '[]'::jsonb)) a
                )
              )
            else o
          end
        ), '[]'::jsonb)
        from jsonb_array_elements(coalesce(task.config->'outcomes', '[]'::jsonb)) o
      )
    ),
    updated_at = now()
  where task.template_id = target_template_id
    and task.status in ('pending', 'returned');

  -- Records stuck on FROM after a completed no-op accept (FROM→FROM): align by
  -- acceptor. Skip rows that still have an open accept task.
  update public.entity_records er
  set field_values = jsonb_set(
    er.field_values,
    array[status_field],
    to_jsonb(
      case
        when (
          coalesce(nullif(btrim(er.field_values->>acceptor_field), ''), '') = ''
          or er.field_values->>acceptor_field = '[]'
          or trim(both '"' from coalesce(er.field_values->>acceptor_field, '')) = ''
        ) then then_stage
        else else_stage
      end
    ),
    true
  ),
  updated_at = now()
  where er.entity_id = target_entity_id
    and er.field_values->>status_field = from_stage
    and exists (
      select 1
      from public.automation_tasks t
      where t.record_id = er.id
        and t.template_id = target_template_id
        and t.status = 'completed'
    )
    and not exists (
      select 1
      from public.automation_tasks t
      where t.record_id = er.id
        and t.template_id = target_template_id
        and t.status in ('pending', 'returned')
    );
end;
$$;
