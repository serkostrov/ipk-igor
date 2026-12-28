-- Зафиксированную версию расчёта ТКП нельзя править: история остаётся
-- неизменной. Удаление записи историю не переписывает и нужно, чтобы
-- убрать карточку, в том числе каскадом вместе со связанными записями.

create or replace function public.tkp_recalc_guard_frozen_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if TG_OP = 'DELETE' then
    return OLD;
  end if;

  if current_setting('tkp_recalc.bypass_freeze', true) = '1' then
    return NEW;
  end if;

  if public.tkp_recalc_record_frozen(NEW.entity_id, OLD.field_values) then
    raise exception 'Зафиксированную версию расчёта ТКП нельзя изменить';
  end if;

  return NEW;
end;
$$;
