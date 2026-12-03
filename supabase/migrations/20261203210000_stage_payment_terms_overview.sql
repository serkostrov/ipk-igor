-- Payment terms move from the «Детали оплаты» sub-entity onto the stage
-- overview: one record per stage, no lookups, no detail record to forget.
-- The details entity stays hidden with its records; its bindings stay in the
-- settings until the old client is gone.
begin;

do $migration$
declare
  stage_id text := 'entity-ea23c3ed-31d8-477e-b60c-234f3eb8fe16';
  details_id text := 'entity-4c99a71f-3ec9-44f1-ac31-55a4affcad9c';
  details_tab text := 'tab-624667f2-be72-4342-9243-4f0f6b9eb1b3';
  relation_id text := 'field-a5749a03-2a72-440c-a889-1177cb257da6';
  new_fields jsonb := $fields$[
  {
    "id": "field-0eca9573-8cee-47c0-a377-0f05bcff08ad",
    "hint": "Сумма частичного аванса без НДС.",
    "name": "Сумма без НДС (аванса)",
    "type": "number",
    "group": "Аванс",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "rowSpan": 1,
    "decimals": 2,
    "required": true,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": "₽",
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-0eca9573-8cee-47c0-a377-0f05bcff08ad",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-2b4b7c40-4e73-4184-95ee-3111c4cfd101",
    "hint": "По умолчанию — ставка НДС этапа, можно изменить.",
    "name": "Ставка НДС (аванса)",
    "type": "formula",
    "group": "Аванс",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "formula": {
      "decimals": 2,
      "expression": "{{field-9f987b83-02ac-4d72-83b2-41c8856cc05b}}",
      "showOnCreate": true
    },
    "rowSpan": 1,
    "decimals": 2,
    "required": false,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": "%",
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "allowManualInput": true,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-2b4b7c40-4e73-4184-95ee-3111c4cfd101",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-a574173c-3c60-485f-9646-a80339e6cf9b",
    "hint": "",
    "name": "Сумма НДС (аванса)",
    "type": "formula",
    "group": "Аванс",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "formula": {
      "decimals": 2,
      "expression": "MIN(MAX({{field-cecc3472-55bf-4026-a8b1-2e91728da21e}}-MIN(MAX(COALESCE({{field-0eca9573-8cee-47c0-a377-0f05bcff08ad}};0);0);{{field-531dc018-d474-40c1-9314-b322a8481955}});0);ROUND(MIN(MAX(COALESCE({{field-0eca9573-8cee-47c0-a377-0f05bcff08ad}};0);0);{{field-531dc018-d474-40c1-9314-b322a8481955}})*COALESCE({{field-2b4b7c40-4e73-4184-95ee-3111c4cfd101}};{{field-9f987b83-02ac-4d72-83b2-41c8856cc05b}})/100;2))",
      "showOnCreate": true
    },
    "rowSpan": 1,
    "decimals": 2,
    "required": false,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": "₽",
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-a574173c-3c60-485f-9646-a80339e6cf9b",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-2d7ff651-4823-4d1a-8de5-925c4d3f511f",
    "hint": "",
    "name": "Сумма с НДС (аванса)",
    "type": "formula",
    "group": "Аванс",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "formula": {
      "decimals": 2,
      "expression": "ROUND(MIN(MAX(COALESCE({{field-0eca9573-8cee-47c0-a377-0f05bcff08ad}};0);0);{{field-531dc018-d474-40c1-9314-b322a8481955}})+{{field-a574173c-3c60-485f-9646-a80339e6cf9b}};2)",
      "showOnCreate": true
    },
    "rowSpan": 1,
    "decimals": 2,
    "required": false,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": "₽",
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-2d7ff651-4823-4d1a-8de5-925c4d3f511f",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-cd5b2ed2-fbae-4bec-bffd-18cd7da2054f",
    "hint": "",
    "name": "Дата аванса",
    "type": "datetime",
    "group": "Аванс",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "rowSpan": 1,
    "decimals": 2,
    "required": true,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": null,
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-cd5b2ed2-fbae-4bec-bffd-18cd7da2054f",
        "values": [
          "list-aec02f3d-a9fd-49e4-b7cb-63a264daf20c",
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-03129bc2-ed24-439b-aa1b-558ff17ed8e1",
    "hint": "",
    "name": "Сумма без НДС (основной платеж, част. аванс)",
    "type": "formula",
    "group": "Постоплата",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "formula": {
      "decimals": 2,
      "expression": "ROUND({{field-531dc018-d474-40c1-9314-b322a8481955}}-MIN(MAX(COALESCE({{field-0eca9573-8cee-47c0-a377-0f05bcff08ad}};0);0);{{field-531dc018-d474-40c1-9314-b322a8481955}});2)",
      "showOnCreate": true
    },
    "rowSpan": 1,
    "decimals": 2,
    "required": false,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": "₽",
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-03129bc2-ed24-439b-aa1b-558ff17ed8e1",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-4b5e4dc1-8f30-43f9-af2b-43ae0c9c9dfd",
    "hint": "",
    "name": "Ставка НДС (основной платеж, част. аванс)",
    "type": "formula",
    "group": "Постоплата",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "formula": {
      "decimals": 2,
      "expression": "IF({{field-03129bc2-ed24-439b-aa1b-558ff17ed8e1}}>0;ROUND({{field-925e7523-93d9-45b7-bc8e-e90825c52782}}/{{field-03129bc2-ed24-439b-aa1b-558ff17ed8e1}}*100;2);0)",
      "showOnCreate": true
    },
    "rowSpan": 1,
    "decimals": 2,
    "required": false,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": "%",
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-4b5e4dc1-8f30-43f9-af2b-43ae0c9c9dfd",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-925e7523-93d9-45b7-bc8e-e90825c52782",
    "hint": "",
    "name": "Сумма НДС (основной платеж, част. аванс)",
    "type": "formula",
    "group": "Постоплата",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "formula": {
      "decimals": 2,
      "expression": "ROUND({{field-bf5ade2a-f378-4483-b403-a7cad17c54f5}}-{{field-03129bc2-ed24-439b-aa1b-558ff17ed8e1}};2)",
      "showOnCreate": true
    },
    "rowSpan": 1,
    "decimals": 2,
    "required": false,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": "₽",
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-925e7523-93d9-45b7-bc8e-e90825c52782",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-bf5ade2a-f378-4483-b403-a7cad17c54f5",
    "hint": "",
    "name": "Сумма с НДС (основной платеж, част. аванс)",
    "type": "formula",
    "group": "Постоплата",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "formula": {
      "decimals": 2,
      "expression": "ROUND({{field-cecc3472-55bf-4026-a8b1-2e91728da21e}}-{{field-2d7ff651-4823-4d1a-8de5-925c4d3f511f}};2)",
      "showOnCreate": true
    },
    "rowSpan": 1,
    "decimals": 2,
    "required": false,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": "₽",
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-bf5ade2a-f378-4483-b403-a7cad17c54f5",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-26bb4228-1587-4434-896f-f4fa8b36b202",
    "hint": "",
    "name": "Отсрочка по договору, дней",
    "type": "number",
    "group": "Постоплата",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "rowSpan": 1,
    "decimals": 2,
    "required": true,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": null,
    "listOptions": [],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-26bb4228-1587-4434-896f-f4fa8b36b202",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45",
          "list-bfdc1e4f-4cd3-4e10-a2a5-2805f929b3b1"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  },
  {
    "id": "field-d208f85f-34c9-4642-829e-1c5a76d32c92",
    "hint": "",
    "name": "Тип отсрочки, дни",
    "type": "list",
    "group": "Постоплата",
    "tabId": "overview",
    "locked": false,
    "colSpan": 1,
    "rowSpan": 1,
    "decimals": 2,
    "required": false,
    "listFixed": false,
    "systemKey": null,
    "tableOrder": 0,
    "unitSuffix": null,
    "listOptions": [
      {
        "id": "list-a4972d99-a269-42cc-9a52-5f07e557524a",
        "name": "Рабочие",
        "color": "#3b82f6",
        "parentOptionId": null
      },
      {
        "id": "list-d9d6c8d8-0337-4efe-a051-8db69a0ac295",
        "name": "Календарные",
        "color": "#f59e0b",
        "parentOptionId": null
      }
    ],
    "showInTable": false,
    "sumFieldIds": [],
    "listMultiple": false,
    "showOnCreate": true,
    "showOnRecord": true,
    "booleanInline": false,
    "listUseColors": true,
    "showInFilters": false,
    "includeInTotal": false,
    "listAllowOther": false,
    "datetimeWithTime": false,
    "relationEntityId": null,
    "relationMultiple": false,
    "listSourceFieldId": null,
    "tableWidthPercent": null,
    "listShowEmptyValue": true,
    "listDependsOnFieldId": null,
    "relationSpawnPerUser": false,
    "visibilityConditions": [
      {
        "id": "condition-field-d208f85f-34c9-4642-829e-1c5a76d32c92",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45",
          "list-bfdc1e4f-4cd3-4e10-a2a5-2805f929b3b1"
        ],
        "fieldId": "field-22175853-f788-4919-bc07-c9c227bda21b",
        "operator": "in"
      }
    ],
    "relationCascadeDelete": false
  }
]$fields$::jsonb;
  -- Details field -> stage field.
  moves jsonb := $moves${
  "field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4": "field-0eca9573-8cee-47c0-a377-0f05bcff08ad",
  "field-e4b6f255-6f27-4db5-bd1c-9bf8ad92e9a5": "field-2b4b7c40-4e73-4184-95ee-3111c4cfd101",
  "field-bd15099e-f34e-49e1-8f32-07f55fb10096": "field-a574173c-3c60-485f-9646-a80339e6cf9b",
  "field-1cf86dfa-efbf-4f87-be93-d0f332d31a94": "field-2d7ff651-4823-4d1a-8de5-925c4d3f511f",
  "field-29213803-faa0-452e-ab59-622e4b0ea433": "field-cd5b2ed2-fbae-4bec-bffd-18cd7da2054f",
  "field-96383e21-a37a-40ee-b37d-87916a7bdc1b": "field-03129bc2-ed24-439b-aa1b-558ff17ed8e1",
  "field-e46599f3-7654-4947-b69f-20b10823546e": "field-4b5e4dc1-8f30-43f9-af2b-43ae0c9c9dfd",
  "field-585fd584-00e0-4b35-91f7-f64c28dd5e24": "field-925e7523-93d9-45b7-bc8e-e90825c52782",
  "field-cbf75fa1-4cc3-415f-98b8-2b825a922a1c": "field-bf5ade2a-f378-4483-b403-a7cad17c54f5",
  "field-71dcb8b7-98fd-4a5b-a8de-0f369505dcc9": "field-26bb4228-1587-4434-896f-f4fa8b36b202",
  "field-60902ee3-f409-415a-90b0-2bb8913b0250": "field-d208f85f-34c9-4642-829e-1c5a76d32c92"
}$moves$::jsonb;
  bindings jsonb := $bindings${
  "advanceNet": "field-0eca9573-8cee-47c0-a377-0f05bcff08ad",
  "advanceGross": "field-2d7ff651-4823-4d1a-8de5-925c4d3f511f",
  "advanceDate": "field-cd5b2ed2-fbae-4bec-bffd-18cd7da2054f",
  "deferral": "field-26bb4228-1587-4434-896f-f4fa8b36b202",
  "deferralKind": "field-d208f85f-34c9-4642-829e-1c5a76d32c92",
  "businessDays": "list-a4972d99-a269-42cc-9a52-5f07e557524a"
}$bindings$::jsonb;
  stage_def jsonb;
  details_def jsonb;
  settings jsonb;
  roles jsonb;
  role_item jsonb;
  role_entities jsonb;
  role_list jsonb := '[]'::jsonb;
  stage_access jsonb;
  details_access jsonb;
  granted jsonb;
  next_version int;
  entity_key text;
begin
  select definition into strict stage_def from public.entities where id = stage_id for update;
  select definition into strict details_def from public.entities where id = details_id for update;
  select value into strict settings from public.app_documents
  where key = 'contract_payment_settings' for update;

  if exists (
    select 1 from jsonb_array_elements(stage_def->'fields') f
    where f->>'id' = new_fields->0->>'id'
  ) then
    return;
  end if;
  if not exists (
    select 1 from jsonb_array_elements(stage_def->'tabs') t
    where t->>'id' = details_tab and t->>'linkedEntityId' = details_id
  ) then
    raise exception 'The stage payment tab differs from the verified schema';
  end if;
  if (select count(*) from jsonb_array_elements(details_def->'fields') f
      where moves ? (f->>'id')) <> (select count(*) from jsonb_object_keys(moves)) then
    raise exception 'Payment details fields differ from the verified schema';
  end if;
  if settings->>'detailsEntityId' is distinct from details_id
    or settings->'details'->>'advanceNet' is distinct from 'field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4' then
    raise exception 'Payment settings differ from the verified schema';
  end if;

  -- Fields and groups on the stage overview; the sub-entity tab goes away.
  stage_def := stage_def || jsonb_build_object(
    'fields', (stage_def->'fields') || new_fields,
    'fieldGroups', (stage_def->'fieldGroups') || (
      select coalesce(jsonb_agg(jsonb_build_object(
               'area', 'tab', 'name', name, 'tabId', 'overview', 'colSpan', 2)
             order by ord), '[]'::jsonb)
      from unnest(array['Аванс', 'Постоплата']) with ordinality as g(name, ord)
      where not exists (
        select 1 from jsonb_array_elements(stage_def->'fieldGroups') e
        where e->>'name' = g.name and e->>'tabId' = 'overview'
      )
    ),
    'tabs', (
      select jsonb_agg(t order by ord)
      from jsonb_array_elements(stage_def->'tabs') with ordinality as s(t, ord)
      where t->>'id' <> details_tab
    )
  );
  details_def := jsonb_set(details_def, '{views}', '["internal"]'::jsonb);

  update public.entity_records stage
  set field_values = stage.field_values || moved.vals, updated_at = now()
  from (
    select public.pts_first_id(d.field_values->>relation_id) as stage_record_id,
           jsonb_object_agg(moves->>v.key, v.value) as vals
    from public.entity_records d
    cross join jsonb_each(d.field_values) v
    where d.entity_id = details_id
      and moves ? v.key
      and nullif(btrim(v.value #>> '{}'), '') is not null
    group by 1
  ) moved
  where stage.entity_id = stage_id and stage.id = moved.stage_record_id;

  update public.entities set definition = stage_def, updated_at = now() where id = stage_id;
  update public.entities set definition = details_def, updated_at = now() where id = details_id;

  foreach entity_key in array array[stage_id, details_id] loop
    select greatest(
             coalesce(e.published_version, 1),
             coalesce((select max(v.version) from public.entity_schema_versions v
                       where v.entity_id = e.id), 0)) + 1
    into strict next_version
    from public.entities e where e.id = entity_key;
    insert into public.entity_schema_versions (entity_id, version, definition, message)
    select e.id, next_version, e.definition,
           'Условия оплаты перенесены в обзор этапа по договору'
    from public.entities e where e.id = entity_key;
    update public.entities set published_version = next_version
    where id = entity_key;
  end loop;

  update public.app_documents
  set value = jsonb_set(settings, '{stage}', (settings->'stage') || bindings),
      updated_at = now()
  where key = 'contract_payment_settings';

  -- Roles with a per-field stage matrix get the details field rights.
  select value into strict roles from public.app_documents where key = 'roles' for update;
  for role_item in select value from jsonb_array_elements(roles->'roles') loop
    role_entities := role_item #> '{permissions,entities}';
    if jsonb_typeof(role_entities) = 'array' then
      select a into stage_access from jsonb_array_elements(role_entities) a
      where a->>'entityId' = stage_id;
      select a into details_access from jsonb_array_elements(role_entities) a
      where a->>'entityId' = details_id;
      if jsonb_typeof(stage_access->'fields') = 'object' and details_access is not null then
        select coalesce(jsonb_object_agg(pair.value, case
                 when details_access->'fields' = '"*"'::jsonb then jsonb_build_object(
                   'view', coalesce(details_access->>'read' = 'true', false),
                   'edit', coalesce(details_access->>'update' = 'true', false))
                 else details_access #> array['fields', pair.key] end), '{}'::jsonb)
        into granted
        from jsonb_each_text(moves) pair
        where details_access->'fields' = '"*"'::jsonb
           or details_access #> array['fields', pair.key] is not null;
        role_entities := (
          select jsonb_agg(case when a->>'entityId' = stage_id
                   then jsonb_set(a, '{fields}', (a->'fields') || granted) else a end
                 order by ord)
          from jsonb_array_elements(role_entities) with ordinality as s(a, ord)
        );
        role_item := jsonb_set(role_item, '{permissions,entities}', role_entities);
      end if;
    end if;
    role_list := role_list || jsonb_build_array(role_item);
  end loop;
  update public.app_documents
  set value = jsonb_set(roles, '{roles}', role_list), updated_at = now()
  where key = 'roles';
end;
$migration$;

commit;
