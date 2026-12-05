begin;

-- Keep the previous endpoint restricted until the Edge Function with role
-- checks is deployed. The settings RPCs continue to use the personal token.
alter function public.codex_task_form(text) set schema private;
revoke all on function private.codex_task_form(text) from service_role;

create function public.codex_task_form(p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.codex_require(p_token);
  if public.app_current_user_role_id() <> 'role-system-admin' then
    raise exception 'Обновите подключение Codex' using errcode = '42501';
  end if;
  return private.codex_task_form(p_token);
end;
$$;

create function public.codex_mcp_session(p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_form jsonb := private.codex_task_form(p_token);
begin
  return v_form || jsonb_build_object('isAdmin', public.app_current_user_role_id() = 'role-system-admin');
end;
$$;

-- The task RPCs return complete records and tabs. Only use them for entities
-- whose current CRM permissions allow that complete view.
create function private.codex_entity_access(
  p_permissions jsonb, p_entity_id text, p_action text, p_fields text[] default null
)
returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(p_permissions -> 'entities' = '"*"'::jsonb or exists (
    select 1
    from jsonb_array_elements(
      case when jsonb_typeof(p_permissions -> 'entities') = 'array'
        then p_permissions -> 'entities' else '[]'::jsonb end
    ) access
    where access ->> 'entityId' = p_entity_id
      and access -> 'read' = 'true'::jsonb
      and access -> p_action = 'true'::jsonb
      and access ->> 'scope' = 'all'
      and (access -> 'fields' = '"*"'::jsonb or (
        p_fields is not null and not exists (
          select 1 from unnest(p_fields) field_id
          where access #> array['fields', field_id, 'view'] is distinct from 'true'::jsonb
        )
      ))
      and (p_fields is not null or coalesce(access -> 'tabs', '"*"'::jsonb) = '"*"'::jsonb)
  ), false);
$$;

create function public.codex_mcp_task_access(p_token text, p_rpc text, p_args jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_role text := public.app_current_user_role_id();
  v_permissions jsonb := public.pts_role_permissions(public.app_roles_document(), v_role);
  v_root public.entities := private.codex_task_entity();
  v_child text := coalesce(private.codex_linked_subtasks(v_root) ->> 'entityId', v_root.id);
  v_task_id text := p_args ->> 'p_task_id';
  v_parent_id text := coalesce(
    p_args ->> 'p_parent_task_id', p_args #>> '{p_filter,parentTaskId}',
    p_args #>> '{p_create_fields,parentTaskId}', p_args #>> '{p_changes,parentTaskId}'
  );
  v_step_id text := coalesce(p_args ->> 'p_automation_task_id', p_args ->> 'p_step_id');
  v_entity_id text := v_root.id;
  v_entity public.entities;
  v_journal text;
  v_action text;
  v_fields text[];
  v_steps jsonb;
  v_show_children boolean;
begin
  if v_role = 'role-system-admin' then return '{}'::jsonb; end if;

  if v_permissions is null
    or coalesce(v_permissions -> 'legalEntityIds', '[]'::jsonb) <> '[]'::jsonb then
    raise exception 'У вашей роли нет доступа к этой операции в Codex' using errcode = '42501';
  end if;

  if p_rpc = 'codex_task_write_result' then
    return '{}'::jsonb;
  end if;

  if v_task_id is not null then
    select entity_id into v_entity_id from public.entity_records
    where id = v_task_id and entity_id in (v_root.id, v_child);
  elsif v_parent_id is not null or p_args #>> '{p_filter,subtasksOnly}' = 'true' then
    v_entity_id := v_child;
  end if;

  if (v_entity_id <> v_root.id or v_parent_id is not null)
    and not private.codex_entity_access(v_permissions, v_root.id, 'read') then
    raise exception 'У вашей роли нет доступа к родительской задаче' using errcode = '42501';
  end if;

  case p_rpc
    when 'codex_find_users' then
      v_entity_id := 'entity-system-users';
      v_fields := array['field-system-users-name', 'field-system-users-email'];
      v_action := 'read';
    when 'codex_list_legal_entities' then
      v_entity_id := private.codex_config() #>> '{legal,entityId}';
      v_fields := array[private.codex_config() #>> '{legal,title}'];
      v_action := 'read';
    when 'codex_list_tasks', 'codex_get_task', 'codex_task_file_path', 'codex_task_history' then
      v_action := 'read';
    when 'codex_task_file_target', 'codex_task_attach_files' then
      v_action := case when v_task_id is null then 'create' else 'update' end;
    when 'codex_update_task', 'codex_task_action', 'codex_task_comment_write', 'codex_task_file_change' then
      v_action := 'update';
    when 'codex_task_journal_time', 'codex_task_time' then
      v_action := 'read';
    when 'codex_task_delete' then
      raise exception 'У вашей роли нет права удалять задачи через Codex' using errcode = '42501';
    else
      raise exception 'У вашей роли нет доступа к этой операции в Codex' using errcode = '42501';
  end case;

  if not private.codex_entity_access(v_permissions, v_entity_id, v_action, v_fields)
    or (p_rpc = 'codex_task_history' and v_permissions -> 'canAccessHistory' is distinct from 'true'::jsonb) then
    raise exception 'У вашей роли нет доступа к этой операции в Codex' using errcode = '42501';
  end if;

  if p_rpc = 'codex_task_journal_time' then
    select * into v_entity from public.entities where id = v_entity_id;
    v_journal := private.codex_time_journal_config(v_entity) ->> 'entryEntityId';
    v_action := case p_args ->> 'p_action'
      when 'list' then 'read'
      when 'start' then 'create'
      when 'add' then 'create'
      when 'remove' then 'delete'
      else 'update'
    end;
    if v_journal is not null and not private.codex_entity_access(v_permissions, v_journal, v_action) then
      raise exception 'У вашей роли нет доступа к этой операции учёта времени' using errcode = '42501';
    end if;
  end if;

  if p_rpc in ('codex_get_task', 'codex_task_time', 'codex_task_action') then
    select coalesce(jsonb_agg(t.id), '[]'::jsonb) into v_steps
    from public.automation_tasks t
    where t.record_id = v_task_id
      and v_permissions -> 'canAccessAutomationTasks' = 'true'::jsonb
      and t.assignee_user_id in (v_user::text, private.codex_profile_id(v_user))
      and (v_step_id is null or t.id = v_step_id);
    if v_step_id is not null and not (v_steps ? v_step_id) then
      raise exception 'Для вашей роли доступны только назначенные вам этапы' using errcode = '42501';
    end if;
  end if;

  v_show_children := private.codex_entity_access(v_permissions, v_child, 'read');
  return jsonb_build_object('stepIds', v_steps, 'showSubtasks', v_show_children);
end;
$$;

revoke all on function private.codex_entity_access(jsonb, text, text, text[]) from public, anon, authenticated, service_role;
revoke all on function public.codex_task_form(text), public.codex_mcp_session(text),
  public.codex_mcp_task_access(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.codex_task_form(text), public.codex_mcp_session(text),
  public.codex_mcp_task_access(text, text, jsonb) to service_role;

update private.codex_settings
set value = jsonb_set(value, '{roles}', (value -> 'roles') || '"role-d7a00690-ba19-4c81-a997-4a473e91e13b"'::jsonb)
where singleton and not (value -> 'roles' ? 'role-d7a00690-ba19-4c81-a997-4a473e91e13b');

notify pgrst, 'reload schema';
commit;
