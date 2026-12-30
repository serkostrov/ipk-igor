-- C-10, PR 3: `codex_task_action` на ядре команды завершения задания.
--
-- Кнопка шага из codex теперь проходит то же ядро, что и кнопка в CRM
-- (`automation_complete_task_for`, миграции 20261231100000 / 20261231110000):
-- обязательные поля, комментарии «комм.» (+ упоминания), богатые действия
-- исхода (решение Ч-3: исполнять, как в CRM), шлюз этапа, очистка полей при
-- возврате, `complete_automation_task`, подсветка «Причина возврата».
--
-- У codex остаётся своё: идемпотентность `codex_replay` / `codex_remember`,
-- блокирующий шаг (файлы, учёт времени), только текстовые поля кнопки,
-- проверка «принимающего», запись значений в задачу до ядра (как диалог CRM
-- сохраняет форму до завершения) и ответ-сводка задачи.
--
-- Шаги, которые ядро пока не выполняет на сервере (в CRM они идут прежним
-- путём в браузере), codex не пропускает молча: ошибка просит завершить
-- задачу в CRM.

create or replace function public.codex_task_action(
  p_token text,
  p_request_id uuid,
  p_task_id text,
  p_automation_task_id text,
  p_outcome_id text,
  p_values jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity_for(p_task_id, null);
  v_record public.entity_records;
  v_auto public.automation_tasks;
  v_outcome jsonb;
  v_blocker text;
  v_allowed jsonb;
  v_values jsonb := coalesce(p_values, '{}'::jsonb);
  v_key text;
  v_patch jsonb := '{}'::jsonb;
  v_result jsonb;
begin
  if p_request_id is null then raise exception 'Нужен идентификатор запроса' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'task_action');
  if v_result is not null then
    return v_result;
  end if;
  if jsonb_typeof(v_values) <> 'object' then
    raise exception 'values — объект {id поля: текст}' using errcode = '22023';
  end if;

  v_record := private.codex_task_record(p_task_id);
  select * into v_auto from public.automation_tasks
  where id = p_automation_task_id and record_id = v_record.id
  for update;
  if not found or v_auto.status not in ('pending', 'returned') then
    raise exception 'Это действие задачи уже недоступно. Обновите карточку задачи.' using errcode = '22023';
  end if;

  select o into v_outcome
  from jsonb_array_elements(coalesce(v_auto.config -> 'outcomes', '[]'::jsonb)) o
  where o ->> 'id' = p_outcome_id;
  if v_outcome is null then
    raise exception 'Кнопка не найдена' using errcode = '22023';
  end if;
  -- Lock the record after the step, then read the current files and fields.
  select * into v_record from public.entity_records where id = p_task_id and entity_id = v_entity.id for update;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  v_blocker := private.codex_task_step_blocker(v_entity.definition, v_record, v_auto, v_outcome, v_user);
  if v_blocker is not null then
    raise exception 'Действие пока недоступно: %', v_blocker using errcode = '22023';
  end if;

  v_allowed := private.codex_outcome_fields(v_entity.definition, v_outcome);
  for v_key in select jsonb_object_keys(v_values) loop
    if not exists (select 1 from jsonb_array_elements(v_allowed) f where f ->> 'id' = v_key) then
      raise exception 'Поле % не запрашивается этой кнопкой', v_key using errcode = '22023';
    end if;
    if jsonb_typeof(v_values -> v_key) <> 'string' then
      raise exception 'Значение поля % — текст', v_key using errcode = '22023';
    end if;
    v_patch := v_patch || jsonb_build_object(v_key, btrim(v_values ->> v_key));
  end loop;

  perform private.codex_check_receiving_transition(v_entity, v_record.field_values || v_patch, v_auto, v_outcome);
  if v_patch <> '{}'::jsonb then
    update public.entity_records
    set field_values = field_values || v_patch,
        updated_at = now()
    where id = v_record.id;
  end if;

  -- Ядро — то же, что у кнопки в CRM; зритель — владелец токена
  -- (`codex_require` выставил auth.uid() на транзакцию).
  begin
    perform public.automation_complete_task_for(
      public.er_viewer_context(), v_auto.id, p_outcome_id, v_patch, v_user::text
    );
  exception when raise_exception then
    if sqlerrm like 'AUTOMATION_COMPLETE_UNSUPPORTED:%' or sqlerrm like 'AUTOMATION_RICH_UNSUPPORTED:%' then
      raise exception 'Эту кнопку пока можно нажать только в CRM — завершите задачу там (%)',
        btrim(substr(sqlerrm, strpos(sqlerrm, ':') + 1))
        using errcode = '22023';
    end if;
    raise;
  end;

  select * into v_record from public.entity_records where id = v_record.id;
  return private.codex_remember(p_request_id, v_user, 'task_action',
    private.codex_task_summary(v_entity.definition, v_record)
      || jsonb_build_object('entityId', v_entity.id, 'pressed', v_outcome ->> 'label'));
end;
$$;

revoke all on function public.codex_task_action(text, uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.codex_task_action(text, uuid, text, text, text, jsonb) to service_role;

notify pgrst, 'reload schema';
