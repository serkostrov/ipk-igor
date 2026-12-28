-- Stale browser tabs still upsert app_documents.menu via POST on_conflict=key.
-- Current clients PATCH with an updated_at lock. Reject unlocked menu writes
-- from authenticated sessions so an old tab cannot flatten folders again.

create or replace function public.guard_menu_document_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_method text := upper(coalesce(current_setting('request.method', true), ''));
  v_role text := coalesce(auth.role(), '');
  v_key text := coalesce(new.key, old.key);
begin
  if v_key is distinct from 'menu' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  -- Direct SQL (migrations / restore) has no PostgREST method.
  -- service_role is reserved for maintenance tools.
  if v_method = '' or v_role = 'service_role' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    raise exception 'Нельзя удалить документ меню';
  end if;

  if tg_op = 'INSERT' or v_method <> 'PATCH' then
    raise exception 'Меню можно сохранить только из актуальной версии приложения';
  end if;

  return new;
end;
$$;

drop trigger if exists app_documents_guard_menu_write on public.app_documents;

create trigger app_documents_guard_menu_write
before insert or update or delete on public.app_documents
for each row execute function public.guard_menu_document_write();
