-- Accidental duplicate processes (same entity + trigger) left an empty
-- «Основной» scenario in the UI while tasks kept firing from the older copy.
-- Disable empty duplicates so the builder picks the process with templates.

with ranked as (
  select
    p.id,
    p.entity_id,
    p.trigger_field_id,
    p.enabled,
    coalesce((
      select count(*)::int
      from public.automation_scenarios s
      join public.automation_task_templates t on t.scenario_id = s.id
      where s.process_id = p.id
    ), 0) as template_count,
    row_number() over (
      partition by p.entity_id, p.trigger_field_id
      order by
        coalesce((
          select count(*)::int
          from public.automation_scenarios s
          join public.automation_task_templates t on t.scenario_id = s.id
          where s.process_id = p.id
        ), 0) desc,
        p.created_at asc,
        p.id asc
    ) as rn
  from public.automation_processes p
)
update public.automation_processes p
set
  enabled = false,
  updated_at = now()
from ranked r
where p.id = r.id
  and r.rn > 1
  and r.template_count = 0
  and p.enabled = true;
