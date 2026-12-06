-- Payment request approval tasks showed empty «Проект» because viewField
-- actions referenced the hidden tab-link field (parentLinkFieldId for
-- Проект → вкладка «Заявки») instead of the visible relation users fill in.

do $$
declare
  tab_field constant text := 'field-c900def7-f874-433e-878a-b4473b149cb5';
  custom_field constant text := 'field-171c0575-d0f8-4097-992f-e193c7a2435f';
  template_ids text[] := array[
    'atpl-c3d62f45-c3bb-4380-bea4-1e65c6a81849',
    'atpl-3ad711b1-2e98-42c2-9c76-8a3afa4d6d48',
    'atpl-0b176a65-88b7-4533-a57c-055427d6290b',
    'atpl-69af06ba-655d-4115-9726-e43b8947c457',
    'atpl-5d422466-6a4a-4e59-a1cd-56a4ce918d65',
    'atpl-8983b5f2-ebd1-402b-94bc-b9598646b667'
  ];
begin
  update public.automation_task_templates
  set
    actions = replace(actions::text, tab_field, custom_field)::jsonb,
    updated_at = now()
  where id = any (template_ids)
    and actions::text like '%' || tab_field || '%';

  -- Tasks keep a snapshot of the template; refresh open ones too.
  update public.automation_tasks
  set
    config = replace(config::text, tab_field, custom_field)::jsonb,
    updated_at = now()
  where template_id = any (template_ids)
    and status in ('pending', 'returned')
    and config::text like '%' || tab_field || '%';
end;
$$;
