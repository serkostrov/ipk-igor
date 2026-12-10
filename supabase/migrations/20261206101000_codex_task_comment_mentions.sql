begin;

-- Match the comment renderer's zero-based character offsets, including emoji.
create function private.codex_rebase_comment_mentions(p_before text, p_after text, p_mentions jsonb)
returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  v_before text[] := string_to_array(coalesce(p_before, ''), null);
  v_after text[] := string_to_array(coalesce(p_after, ''), null);
  v_before_count integer := cardinality(v_before);
  v_after_count integer := cardinality(v_after);
  v_shared integer := least(v_before_count, v_after_count);
  v_prefix integer := 0;
  v_suffix integer := 0;
  v_shift integer := v_after_count - v_before_count;
begin
  if jsonb_typeof(p_mentions) is distinct from 'array' or p_mentions = '[]'::jsonb then return '[]'::jsonb; end if;
  if p_before is not distinct from p_after then return p_mentions; end if;
  while v_prefix < v_shared and v_before[v_prefix + 1] = v_after[v_prefix + 1] loop
    v_prefix := v_prefix + 1;
  end loop;
  while v_suffix < v_shared - v_prefix
    and v_before[v_before_count - v_suffix] = v_after[v_after_count - v_suffix] loop
    v_suffix := v_suffix + 1;
  end loop;
  return (
    select coalesce(jsonb_agg(case when e.last <= v_prefix then e.value
      else e.value || jsonb_build_object('start', e.first + v_shift, 'end', e.last + v_shift)
      end order by e.ord), '[]'::jsonb)
    from (
      select value, ord, (value ->> 'start')::integer as first, (value ->> 'end')::integer as last
      from jsonb_array_elements(p_mentions) with ordinality as spans(value, ord)
      where value ->> 'start' ~ '^[0-9]{1,5}$' and value ->> 'end' ~ '^[0-9]{1,5}$'
    ) e
    where e.last <= v_prefix or e.first >= v_before_count - v_suffix
  );
end;
$$;

-- Build a normal comment body and resolve explicit mentions by Users record ID.
-- Inline placeholders are optional. Unplaced IDs are appended once.
create function private.codex_prepare_comment_mentions(
  p_text text, p_user_ids text[], p_mentions jsonb
)
returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_tail text := p_text;
  v_text text := '';
  v_mentions jsonb := p_mentions;
  v_users jsonb;
  v_marker text[];
  v_pos integer;
  v_id text;
  v_label text;
begin
  if cardinality(p_user_ids) > 20 or array_position(p_user_ids, null) is not null then
    raise exception 'Укажите до 20 ID сотрудников для упоминания' using errcode = '22023';
  end if;
  select coalesce(jsonb_object_agg(r.id, btrim(r.field_values ->> 'field-system-users-name')), '{}'::jsonb)
  into v_users
  from public.entity_records r
  where r.entity_id = 'entity-system-users' and r.id = any(p_user_ids)
    and nullif(btrim(r.field_values ->> 'field-system-users-name'), '') is not null;
  foreach v_id in array p_user_ids loop
    if not (v_users ? v_id) then
      raise exception 'Сотрудник для упоминания не найден: %', v_id using errcode = '22023';
    end if;
  end loop;

  loop
    v_marker := regexp_match(v_tail, '(@\[([a-zA-Z0-9._:-]{1,200})\])');
    exit when v_marker is null;
    v_id := v_marker[2];
    if not (v_users ? v_id) then
      raise exception 'Укажите ID из текста в mentionUserIds: %', v_id using errcode = '22023';
    end if;
    v_pos := strpos(v_tail, v_marker[1]);
    v_text := v_text || left(v_tail, v_pos - 1);
    v_label := '@' || (v_users ->> v_id);
    v_mentions := v_mentions || jsonb_build_array(jsonb_build_object(
      'userId', v_id, 'start', length(v_text), 'end', length(v_text) + length(v_label)
    ));
    v_text := v_text || v_label;
    v_tail := substr(v_tail, v_pos + length(v_marker[1]));
  end loop;
  v_text := v_text || v_tail;

  foreach v_id in array p_user_ids loop
    if v_mentions @> jsonb_build_array(jsonb_build_object('userId', v_id)) then continue; end if;
    if v_text <> '' then v_text := v_text || ' '; end if;
    v_label := '@' || (v_users ->> v_id);
    v_mentions := v_mentions || jsonb_build_array(jsonb_build_object(
      'userId', v_id, 'start', length(v_text), 'end', length(v_text) + length(v_label)
    ));
    v_text := v_text || v_label;
  end loop;
  return jsonb_build_object('text', v_text, 'mentions', v_mentions);
end;
$$;

create function private.codex_notify_comment_mentions(
  p_user uuid, p_entity public.entities, p_record_id text, p_text text,
  p_previous jsonb, p_mentions jsonb
)
returns void
language plpgsql set search_path = ''
as $$
begin
  perform public.create_notification(
    recipient, 'Вас упомянули', 'Упоминание ' ||
      coalesce('в «' || nullif(btrim(p_entity.definition ->> 'name'), '') || '»', 'в записи')
      || ': ' || left(p_text, 160),
    'action', null, p_entity.id, p_record_id, null, true
  )
  from (
    select distinct coalesce(r.auth_user_id::text, r.id) as recipient
    from jsonb_array_elements(p_mentions) mention
    join public.entity_records r on r.entity_id = 'entity-system-users'
      and r.id = mention ->> 'userId'
    where r.auth_user_id is distinct from p_user
      and not (p_previous @> jsonb_build_array(jsonb_build_object('userId', r.id)))
  ) recipients;
end;
$$;

-- Keep the named arguments used by previously deployed MCP workers.
drop function public.codex_task_comment_write(text, text, uuid, text, text, text, jsonb, jsonb, text[]);

create or replace function public.codex_task_comment_write(
  p_token text, p_task_id text, p_request_id uuid, p_comment_id text, p_action text,
  p_text text, p_links jsonb, p_files jsonb, p_remove_attachment_ids text[],
  p_mention_user_ids text[] default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_profile text := private.codex_profile_id(v_user);
  v_entity public.entities := private.codex_task_entity_for(p_task_id, null);
  v_record public.entity_records;
  v_key text := private.codex_task_comments_key(v_entity);
  v_comments jsonb;
  v_comment jsonb;
  v_attachments jsonb;
  v_links jsonb;
  v_body text;
  v_previous_text text;
  v_previous_mentions jsonb := '[]'::jsonb;
  v_mentions jsonb := '[]'::jsonb;
  v_mention_draft jsonb;
  v_remove text[] := coalesce(p_remove_attachment_ids, '{}'::text[]);
  v_paths jsonb := '[]'::jsonb;
  v_now text := to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_kind text := case when p_action = 'add' then 'add_comment' else 'task_comment_' || p_action end;
  v_result jsonb;
begin
  if p_request_id is null or p_action not in ('add', 'edit', 'remove') or length(coalesce(p_text, '')) > 5000 then
    raise exception 'Неверные параметры комментария' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, v_kind);
  if v_result is not null then return v_result; end if;
  select * into v_record from public.entity_records where id = p_task_id and entity_id = v_entity.id for update;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  v_comments := private.codex_comment_entries(v_record.field_values ->> v_key);
  if p_action = 'add' then
    p_comment_id := gen_random_uuid()::text;
    v_comment := jsonb_build_object('id', p_comment_id, 'authorId', v_profile, 'createdAt', v_now, 'editedAt', null);
  else
    select c into v_comment from jsonb_array_elements(v_comments) c where c ->> 'id' = p_comment_id;
    if not found then raise exception 'Комментарий не найден' using errcode = '22023'; end if;
    if v_profile is null or v_comment ->> 'authorId' is distinct from v_profile then
      raise exception 'Изменять можно только свои комментарии' using errcode = '42501';
    end if;
  end if;
  v_attachments := coalesce(nullif(v_comment -> 'attachments', 'null'), '[]');
  select coalesce(jsonb_agg(a ->> 'storagePath'), '[]'::jsonb) into v_paths
  from jsonb_array_elements(v_attachments) a
  where (p_action = 'remove' or a ->> 'id' = any(v_remove))
    and private.codex_task_owns_file_path(v_entity.id, v_record.id, a ->> 'storagePath');
  if p_action = 'remove' then
    select coalesce(jsonb_agg(c order by ord), '[]'::jsonb) into v_comments
    from jsonb_array_elements(v_comments) with ordinality as entries(c, ord) where c ->> 'id' <> p_comment_id;
  else
    select coalesce(jsonb_agg(a order by ord), '[]'::jsonb) into v_attachments
    from jsonb_array_elements(v_attachments) with ordinality as entries(a, ord) where not (a ->> 'id' = any(v_remove));
    v_attachments := v_attachments || private.codex_task_uploaded_files(v_entity.id, v_record.id, v_user, p_request_id, p_files);
    v_links := coalesce(nullif(v_comment -> 'links', 'null'), '[]');
    if p_links is not null then
      if jsonb_typeof(p_links) <> 'array' or jsonb_array_length(p_links) > 10 or exists (
        select 1 from jsonb_array_elements(p_links) l
        where coalesce(l ->> 'url', '') !~* '^https?://[^[:space:]]+$'
          or length(l ->> 'url') > 2048 or length(l ->> 'title') > 200
      ) then raise exception 'Укажите до 10 ссылок HTTP или HTTPS' using errcode = '22023'; end if;
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', gen_random_uuid(), 'url', l ->> 'url', 'title', nullif(l ->> 'title', '')
      ) order by ord), '[]'::jsonb) into v_links
      from jsonb_array_elements(p_links) with ordinality as links(l, ord);
    end if;
    v_previous_text := coalesce(v_comment ->> 'text', '');
    if jsonb_typeof(v_comment -> 'mentions') = 'array' then
      v_previous_mentions := v_comment -> 'mentions';
    end if;
    v_body := coalesce(btrim(p_text), v_previous_text);
    if p_mention_user_ids is null then
      v_mentions := private.codex_rebase_comment_mentions(v_previous_text, v_body, v_previous_mentions);
    else
      v_mention_draft := private.codex_prepare_comment_mentions(
        v_body, p_mention_user_ids, case when p_text is null then v_previous_mentions else '[]'::jsonb end
      );
      v_body := v_mention_draft ->> 'text';
      v_mentions := v_mention_draft -> 'mentions';
      if length(v_body) > 5000 or jsonb_array_length(v_mentions) > 20 then
        raise exception 'Не более 5000 символов и 20 упоминаний' using errcode = '22023';
      end if;
    end if;
    if v_body = '' and v_attachments = '[]'::jsonb and v_links = '[]'::jsonb then
      raise exception 'Введите текст, добавьте файл или ссылку' using errcode = '22023';
    end if;
    v_comment := v_comment || jsonb_build_object(
      'text', v_body, 'attachments', v_attachments, 'links', v_links, 'mentions', v_mentions
    );
    if p_action = 'add' then v_comments := jsonb_build_array(v_comment) || v_comments;
    else
      v_comment := v_comment || jsonb_build_object('editedAt', v_now);
      select jsonb_agg(case when c ->> 'id' = p_comment_id then v_comment else c end order by ord) into v_comments
      from jsonb_array_elements(v_comments) with ordinality as entries(c, ord);
    end if;
  end if;
  update public.entity_records set field_values = field_values || jsonb_build_object(v_key, v_comments::text), updated_at = now()
  where id = v_record.id returning * into v_record;
  if p_mention_user_ids is not null and p_action <> 'remove' and v_mentions <> '[]'::jsonb then
    perform private.codex_notify_comment_mentions(v_user, v_entity, v_record.id, v_body, v_previous_mentions, v_mentions);
  end if;
  select coalesce(jsonb_agg(distinct p), '[]'::jsonb) into v_paths from jsonb_array_elements_text(v_paths) p
  where not exists (select 1 from jsonb_each_text(v_record.field_values) f where strpos(f.value, p) > 0);
  return private.codex_remember(p_request_id, v_user, v_kind, jsonb_build_object(
    'taskId', v_record.id, 'entityId', v_entity.id, 'commentId', p_comment_id, 'deleted', p_action = 'remove', 'paths', v_paths
  ));
end;
$$;

create or replace function public.codex_get_task(p_token text, p_task_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_task jsonb;
  v_root public.entities := private.codex_task_entity();
  v_link jsonb := private.codex_linked_subtasks(v_root);
  v_child_field text;
  v_child_entity_id text;
  v_entity public.entities;
  v_record public.entity_records;
  v_fields jsonb;
  v_comments jsonb;
  v_parent_field text;
  v_parent jsonb;
  v_child_count integer := 0;
begin
  v_entity := private.codex_task_entity_for(p_task_id, null);
  v_record := private.codex_task_record(p_task_id);
  v_task := private.codex_task_bindings(v_entity.id, v_entity.definition);
  v_parent_field := private.codex_task_link_field(v_entity.id, v_entity.definition);
  if v_parent_field is not null then
    select private.codex_task_summary(v_root.definition, r) into v_parent
    from public.entity_records r where r.entity_id = v_root.id
      and r.id = private.codex_task_parent_id(v_record.field_values, v_parent_field);
  end if;
  if v_entity.id = v_root.id then
    v_child_entity_id := coalesce(v_link ->> 'entityId', v_root.id);
    v_child_field := coalesce(v_link ->> 'fieldId', v_parent_field);
    if v_child_field is not null then
      select count(*) into v_child_count from public.entity_records r
      where r.entity_id = v_child_entity_id and private.codex_task_parent_id(r.field_values, v_child_field) = v_record.id;
    end if;
  end if;

  select coalesce(jsonb_object_agg(f ->> 'name', v), '{}'::jsonb) into v_fields
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as s(f, ord)
  cross join lateral (
    select private.codex_field_value(v_entity.definition, f ->> 'id', v_record.field_values ->> (f ->> 'id')) as v
  ) val
  where f ->> 'type' not in ('formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours', 'file')
    and val.v is not null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c ->> 'id',
    'author', private.codex_record_title(c ->> 'authorId'),
    'canEdit', coalesce(c ->> 'authorId' = private.codex_profile_id(v_user), false),
    'createdAt', c ->> 'createdAt',
    'text', c ->> 'text', 'editedAt', c ->> 'editedAt',
    'mentions', coalesce(nullif(c -> 'mentions', 'null'), '[]'),
    'links', coalesce(nullif(c -> 'links', 'null'), '[]'),
    'attachments', (select coalesce(jsonb_agg(a - 'storagePath' - 'dataUrl' order by ord), '[]'::jsonb)
      from jsonb_array_elements(coalesce(nullif(c -> 'attachments', 'null'), '[]')) with ordinality as files(a, ord))
  )), '[]'::jsonb) into v_comments
  from (
    select c from jsonb_array_elements(private.codex_comment_entries(
      v_record.field_values ->> ('__tab_records__:' || (v_task ->> 'commentsTab'))
    )) c
    limit 30
  ) s;

  return jsonb_build_object(
    'id', v_record.id,
    'entityId', v_entity.id,
    'createdAt', v_record.created_at,
    'updatedAt', v_record.updated_at,
    'fields', v_fields,
    'parentTask', v_parent,
    'subtasksAvailable', v_child_field is not null,
    'priorityOptions', private.codex_option_names(v_entity.definition, v_task ->> 'priority'),
    'statusOptions', private.codex_option_names(v_entity.definition, v_task ->> 'status'),
    'workflow', exists (select 1 from public.automation_processes a where a.entity_id = v_entity.id
      and a.enabled and a.trigger_field_id = v_task ->> 'status'),
    'acceptor', private.codex_field_value(v_entity.definition, v_task ->> 'acceptor',
      v_record.field_values ->> (v_task ->> 'acceptor')) -> 0,
    'subtaskCount', v_child_count,
    'comments', v_comments,
    'fileTabs', private.codex_task_file_tabs(v_entity.definition, v_record.field_values),
    'actions', private.codex_task_step_buttons(v_entity.definition, v_record, v_user)
  );
end;
$$;

revoke all on function private.codex_rebase_comment_mentions(text, text, jsonb),
  private.codex_prepare_comment_mentions(text, text[], jsonb),
  private.codex_notify_comment_mentions(uuid, public.entities, text, text, jsonb, jsonb)
from public, anon, authenticated, service_role;

revoke all on function public.codex_task_comment_write(text, text, uuid, text, text, text, jsonb, jsonb, text[], text[])
from public, anon, authenticated, service_role;
grant execute on function public.codex_task_comment_write(text, text, uuid, text, text, text, jsonb, jsonb, text[], text[])
to service_role;

notify pgrst, 'reload schema';
commit;
