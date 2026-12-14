-- Сквозные вкладки «Заявки»: parentLink должен смотреть на пользовательское
-- поле связи (не скрытый tab-link-дубликат). Бэкфилл скрытого «Проект».

do $migration$
declare
  request_id constant text := 'entity-2b29a77b-e6a5-491d-aed7-46b209f10070';
  project_id constant text := 'entity-809a36de-97f7-4c32-9379-20dd8a8120c7';
  req_project_visible constant text := 'field-171c0575-d0f8-4097-992f-e193c7a2435f';
  req_project_tab_link constant text := 'field-c900def7-f874-433e-878a-b4473b149cb5';
begin
  -- 1) Проект → вкладка «Заявки»: писать/искать по видимому полю «Проект»
  update public.entities
  set
    definition = jsonb_set(
      definition,
      '{tabs}',
      (
        select coalesce(jsonb_agg(
          case
            when tab ->> 'kind' = 'entity'
              and tab ->> 'linkedEntityId' = request_id
              and tab ->> 'parentLinkFieldId' = req_project_tab_link
            then jsonb_set(tab, '{parentLinkFieldId}', to_jsonb(req_project_visible), true)
            else tab
          end
          order by ord
        ), '[]'::jsonb)
        from jsonb_array_elements(definition -> 'tabs') with ordinality as t(tab, ord)
      )
    ),
    updated_at = now()
  where id = project_id
    and exists (
      select 1
      from jsonb_array_elements(definition -> 'tabs') tab
      where tab ->> 'kind' = 'entity'
        and tab ->> 'linkedEntityId' = request_id
        and tab ->> 'parentLinkFieldId' = req_project_tab_link
    );

  -- 2) Бэкфилл: скрытый tab-link «Проект» ← видимое поле, если пуст
  update public.entity_records
  set
    field_values = jsonb_set(
      coalesce(field_values, '{}'::jsonb),
      array[req_project_tab_link],
      field_values -> req_project_visible,
      true
    ),
    updated_at = now()
  where entity_id = request_id
    and nullif(btrim(coalesce(field_values ->> req_project_visible, '')), '') is not null
    and nullif(btrim(coalesce(field_values ->> req_project_tab_link, '')), '') is null;
end;
$migration$;
