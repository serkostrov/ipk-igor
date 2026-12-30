-- Карточка проекта не показывает вкладку «Обзор»: поля графика
-- выносим в группу «Основное», чтобы они были видны над вкладками.

select public.psa_patch_project_field(
  public.psa_config() ->> 'leadingDepartmentFieldId',
  jsonb_build_object(
    'group', 'Основное',
    'tabId', 'hardcode-project-gantt',
    'showOnRecord', true
  )
);
select public.psa_patch_project_field(
  public.psa_config() ->> 'statusFieldId',
  jsonb_build_object(
    'group', 'Основное',
    'tabId', 'hardcode-project-gantt',
    'showOnRecord', true
  )
);
select public.psa_patch_project_field(
  public.psa_config() ->> 'revisionFieldId',
  jsonb_build_object(
    'group', 'Основное',
    'tabId', 'hardcode-project-gantt',
    'showOnRecord', true,
    'locked', false
  )
);
