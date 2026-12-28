-- Смежный лид: ГИ сам заполняет расчёт, поэтому задания самоутверждения
-- не создаются. Повторный «Переход к расчёту ГИПа» тоже не ставится:
-- завершение трудозатрат и последовательный шаг стадии иначе запускают его дважды.
-- Сущности и задания ищутся по именам, без литералов id стенда.

create or replace function public.related_leads_skip_related_task_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := public.related_leads_norm(new.name);
begin
  if not public.related_leads_tkp_is_related(new.record_id) then
    return new;
  end if;

  if public.related_leads_task_is_self_approval(new.record_id, new.name)
     or v_name like '%согласовать расчет отдела%' then
    return null;
  end if;

  if v_name like '%переход к расчету гипа%'
     and exists (
       select 1
       from public.automation_tasks t
       where t.record_id = new.record_id
         and t.template_id is not distinct from new.template_id
         and t.status in ('pending', 'returned', 'completed')
     ) then
    return null;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_related_leads_skip_related_task_insert on public.automation_tasks;
create trigger trg_related_leads_skip_related_task_insert
  before insert on public.automation_tasks
  for each row
  execute function public.related_leads_skip_related_task_insert();

grant execute on function public.related_leads_skip_related_task_insert() to authenticated, service_role;
