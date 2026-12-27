-- created_by / auth id приходят текстом, auth_user_id в entity_records — uuid.
create or replace function public.related_leads_user_name(p_user_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_users text := public.related_leads_entity_id(array['Пользователь', 'Пользователи']);
  v_name jsonb;
begin
  if p_user_id is null or v_users is null then
    return '';
  end if;
  v_name := public.related_leads_name_field(v_users);
  if v_name is null then
    return '';
  end if;
  return coalesce(
    (
      select r.field_values ->> (v_name ->> 'id')
      from public.entity_records r
      where r.entity_id = v_users
        and (r.id = p_user_id or r.auth_user_id::text = p_user_id)
      limit 1
    ),
    ''
  );
end;
$$;
