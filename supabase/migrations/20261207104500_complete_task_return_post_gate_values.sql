-- After complete_automation_task writes field_values, stage-gateway triggers may
-- redirect the process stage (Если/Иначе). Return the post-trigger row so the
-- client mirrors the real status instead of the hard-coded outcome value.

do $$
declare
  def text;
  old_snip text := $old$
  if values_changed then
    update public.entity_records
    set field_values = rec.field_values, updated_at = now()
    where id = rec.id;
  end if;
$old$;
  new_snip text := $new$
  if values_changed then
    update public.entity_records
    set field_values = rec.field_values, updated_at = now()
    where id = rec.id;
    -- Triggers (stage gateway) may rewrite field_values; return post-trigger row.
    select field_values into rec.field_values
    from public.entity_records
    where id = rec.id;
  end if;
$new$;
begin
  def := pg_get_functiondef(
    'public.complete_automation_task(text, text, text)'::regprocedure
  );
  if def like '%Triggers (stage gateway) may rewrite field_values%' then
    return;
  end if;
  if strpos(def, old_snip) = 0 then
    raise exception
      'complete_automation_task: expected values_changed update block not found';
  end if;
  execute replace(def, old_snip, new_snip);
end;
$$;
