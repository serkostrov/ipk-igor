-- Bind stages, payment details and DDS for the current IPK schema by ID.
-- Keep the original record JSON for audit while removing the old edit fields.
begin;

do $migration$
declare
  cfg jsonb := $bindings${
  "dealEntityId": "entity-6a8d74cf-db2d-4374-84ae-0946f385f79e",
  "contractEntityId": "entity-6359af7a-689d-483a-9913-0246302afb08",
  "stageEntityId": "entity-ea23c3ed-31d8-477e-b60c-234f3eb8fe16",
  "detailsEntityId": "entity-4c99a71f-3ec9-44f1-ac31-55a4affcad9c",
  "ddsEntityId": "entity-e19fd935-20b0-4d13-abb2-930c7119550c",
  "articleEntityId": "entity-ce713a04-4a4e-4438-a253-0f72d3af4cd7",
  "legalEntityId": "entity-2d312b77-6580-484c-ba34-9503a192f246",
  "counterpartyEntityId": "entity-02300c84-41e0-4f71-9f37-19edef1d56e6",
  "stage": {
    "contract": "field-685a426f-84e0-48bb-8159-837f1ae90e6d",
    "start": "field-965951b8-25f7-44b1-bfb0-5486b0b51b12",
    "end": "field-4a05b870-3514-4e85-b0bb-7851c0c973d9",
    "order": "field-22175853-f788-4919-bc07-c9c227bda21b",
    "net": "field-531dc018-d474-40c1-9314-b322a8481955",
    "rate": "field-9f987b83-02ac-4d72-83b2-41c8856cc05b",
    "vat": "field-b9661de4-6bd3-43fe-9ca9-6390b12f385c",
    "gross": "field-cecc3472-55bf-4026-a8b1-2e91728da21e"
  },
  "order": {
    "advance": "list-aec02f3d-a9fd-49e4-b7cb-63a264daf20c",
    "mixed": "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45",
    "postpay": "list-bfdc1e4f-4cd3-4e10-a2a5-2805f929b3b1"
  },
  "details": {
    "stage": "field-a5749a03-2a72-440c-a889-1177cb257da6",
    "advanceNet": "field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4",
    "advanceGross": "field-1cf86dfa-efbf-4f87-be93-d0f332d31a94",
    "advanceDate": "field-29213803-faa0-452e-ab59-622e4b0ea433",
    "deferral": "field-71dcb8b7-98fd-4a5b-a8de-0f369505dcc9",
    "deferralKind": "field-60902ee3-f409-415a-90b0-2bb8913b0250",
    "businessDays": "list-a4972d99-a269-42cc-9a52-5f07e557524a"
  },
  "contract": {
    "deal": "field-0b223721-5cfc-4066-967c-433dff2b0955",
    "net": "field-78ce14ef-acae-49cf-ad21-b667970aa895",
    "gross": "field-3609bf0d-b41b-4ea6-acc7-8d922dbc9a61",
    "vat": "field-51b68e02-ca7f-40a8-afb5-61ea31f36688",
    "legal": "field-30c59ea9-e111-4b2f-95e4-a389ceb9aace",
    "counterparty": "field-424e8948-b21a-46cf-9077-211fea5bb604"
  },
  "deal": {
    "legal": "field-12917e32-da21-468f-b436-2bf0f3c8d4a7",
    "counterparty": "field-e6222363-30cf-4e84-83c9-fb29a6e22c44"
  },
  "dds": {
    "date": "field-ce56a7e3-65c4-4ec9-8665-6a55ad8824c3",
    "gross": "field-a02c2fb8-62ea-419f-a8ba-38fa77dcb300",
    "net": "field-48e70df1-69d1-4dc8-bf60-e25d7d5ccc90",
    "vat": "field-f7714fbc-894e-411d-a56a-e93e016052cb",
    "rate": "field-2aeb1f1e-81c4-4cf4-a443-3de5aa43359a",
    "deal": "field-cc8ac0c5-8df9-4362-bd83-8dc51362c20c",
    "legal": "field-ece0ce7c-1a97-4c0b-b1f1-9c8d70789082",
    "counterparty": "field-c641efdc-58c0-4759-bb81-9e647511e8ce",
    "article": "field-ac9d2a61-f791-4064-bec6-38da64664064",
    "direction": "field-3caf067b-b656-41ac-8c47-960ddfbf1a94",
    "articleDirection": "field-03738735-2f8c-4c94-a916-120a9a535a00",
    "income": "list-44b36085-3613-44b6-bb4f-1b0c98dba68e",
    "expense": "list-47cd4127-87f2-425c-be4c-22ed64d1e2a9"
  },
  "planArticles": [
    "record-edbcedee-1509-47dd-9a16-b422d54c9772"
  ]
}$bindings$::jsonb;
  patches jsonb := $fields${
  "field-a5749a03-2a72-440c-a889-1177cb257da6": {
    "required": true,
    "relationMultiple": false,
    "relationCascadeDelete": true
  },
  "field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4": {
    "type": "number",
    "lookup": null,
    "formula": null,
    "allowManualInput": false,
    "required": true,
    "hint": "Сумма частичного аванса без НДС.",
    "visibilityConditions": [
      {
        "id": "condition-field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ]
      }
    ]
  },
  "field-e4b6f255-6f27-4db5-bd1c-9bf8ad92e9a5": {
    "type": "number",
    "lookup": null,
    "formula": null,
    "allowManualInput": false,
    "hint": "При пустом поле используется ставка НДС этапа.",
    "visibilityConditions": [
      {
        "id": "condition-field-e4b6f255-6f27-4db5-bd1c-9bf8ad92e9a5",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ]
      }
    ]
  },
  "field-bd15099e-f34e-49e1-8f32-07f55fb10096": {
    "type": "formula",
    "lookup": null,
    "allowManualInput": false,
    "formula": {
      "expression": "MIN(MAX({{field-7848e223-75dc-4a3e-8145-950ee839706d}}-MIN(MAX(COALESCE({{field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4}};0);0);{{field-d6b870ef-8edd-4969-b032-f1988b179ae4}});0);ROUND(MIN(MAX(COALESCE({{field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4}};0);0);{{field-d6b870ef-8edd-4969-b032-f1988b179ae4}})*COALESCE({{field-e4b6f255-6f27-4db5-bd1c-9bf8ad92e9a5}};{{field-be0b4bc9-eb0f-4d08-b38e-97cbdb19e6e8}})/100;2))",
      "decimals": 2,
      "showOnCreate": true
    },
    "visibilityConditions": [
      {
        "id": "condition-field-bd15099e-f34e-49e1-8f32-07f55fb10096",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ]
      }
    ]
  },
  "field-1cf86dfa-efbf-4f87-be93-d0f332d31a94": {
    "type": "formula",
    "lookup": null,
    "allowManualInput": false,
    "formula": {
      "expression": "ROUND(MIN(MAX(COALESCE({{field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4}};0);0);{{field-d6b870ef-8edd-4969-b032-f1988b179ae4}})+{{field-bd15099e-f34e-49e1-8f32-07f55fb10096}};2)",
      "decimals": 2,
      "showOnCreate": true
    },
    "visibilityConditions": [
      {
        "id": "condition-field-1cf86dfa-efbf-4f87-be93-d0f332d31a94",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ]
      }
    ]
  },
  "field-96383e21-a37a-40ee-b37d-87916a7bdc1b": {
    "type": "formula",
    "lookup": null,
    "allowManualInput": false,
    "formula": {
      "expression": "ROUND({{field-d6b870ef-8edd-4969-b032-f1988b179ae4}}-MIN(MAX(COALESCE({{field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4}};0);0);{{field-d6b870ef-8edd-4969-b032-f1988b179ae4}});2)",
      "decimals": 2,
      "showOnCreate": true
    },
    "visibilityConditions": [
      {
        "id": "condition-field-96383e21-a37a-40ee-b37d-87916a7bdc1b",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ]
      }
    ]
  },
  "field-e46599f3-7654-4947-b69f-20b10823546e": {
    "type": "formula",
    "lookup": null,
    "allowManualInput": false,
    "formula": {
      "expression": "IF({{field-96383e21-a37a-40ee-b37d-87916a7bdc1b}}>0;ROUND({{field-585fd584-00e0-4b35-91f7-f64c28dd5e24}}/{{field-96383e21-a37a-40ee-b37d-87916a7bdc1b}}*100;2);0)",
      "decimals": 2,
      "showOnCreate": true
    },
    "visibilityConditions": [
      {
        "id": "condition-field-e46599f3-7654-4947-b69f-20b10823546e",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ]
      }
    ]
  },
  "field-585fd584-00e0-4b35-91f7-f64c28dd5e24": {
    "type": "formula",
    "lookup": null,
    "allowManualInput": false,
    "formula": {
      "expression": "ROUND({{field-cbf75fa1-4cc3-415f-98b8-2b825a922a1c}}-{{field-96383e21-a37a-40ee-b37d-87916a7bdc1b}};2)",
      "decimals": 2,
      "showOnCreate": true
    },
    "visibilityConditions": [
      {
        "id": "condition-field-585fd584-00e0-4b35-91f7-f64c28dd5e24",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ]
      }
    ]
  },
  "field-cbf75fa1-4cc3-415f-98b8-2b825a922a1c": {
    "type": "formula",
    "lookup": null,
    "allowManualInput": false,
    "formula": {
      "expression": "ROUND({{field-7848e223-75dc-4a3e-8145-950ee839706d}}-{{field-1cf86dfa-efbf-4f87-be93-d0f332d31a94}};2)",
      "decimals": 2,
      "showOnCreate": true
    },
    "visibilityConditions": [
      {
        "id": "condition-field-cbf75fa1-4cc3-415f-98b8-2b825a922a1c",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ]
      }
    ]
  },
  "field-29213803-faa0-452e-ab59-622e4b0ea433": {
    "type": "datetime",
    "lookup": null,
    "formula": null,
    "required": true,
    "visibilityConditions": [
      {
        "id": "condition-field-29213803-faa0-452e-ab59-622e4b0ea433",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-aec02f3d-a9fd-49e4-b7cb-63a264daf20c",
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45"
        ]
      }
    ]
  },
  "field-71dcb8b7-98fd-4a5b-a8de-0f369505dcc9": {
    "type": "number",
    "lookup": null,
    "formula": null,
    "allowManualInput": false,
    "required": true,
    "visibilityConditions": [
      {
        "id": "condition-field-71dcb8b7-98fd-4a5b-a8de-0f369505dcc9",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45",
          "list-bfdc1e4f-4cd3-4e10-a2a5-2805f929b3b1"
        ]
      }
    ]
  },
  "field-60902ee3-f409-415a-90b0-2bb8913b0250": {
    "type": "list",
    "lookup": null,
    "formula": null,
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
    "visibilityConditions": [
      {
        "id": "condition-field-60902ee3-f409-415a-90b0-2bb8913b0250",
        "fieldId": "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534",
        "operator": "in",
        "values": [
          "list-4f6a1eb4-6625-4e77-ac4f-e91708c87d45",
          "list-bfdc1e4f-4cd3-4e10-a2a5-2805f929b3b1"
        ]
      }
    ]
  }
}$fields$::jsonb;
  moves jsonb := $moves${
  "field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4": "field-0cc3f19f-eb3a-43f2-9406-2985130e1d8b",
  "field-e4b6f255-6f27-4db5-bd1c-9bf8ad92e9a5": "field-c5584ff0-ea49-46fa-adff-eac65db2ec8f",
  "field-29213803-faa0-452e-ab59-622e4b0ea433": "field-93915381-0bdd-4a82-aca5-07312ea6eca1",
  "field-71dcb8b7-98fd-4a5b-a8de-0f369505dcc9": "field-8c005bc3-4b9a-45c6-9b96-c7c49b00b00c",
  "field-60902ee3-f409-415a-90b0-2bb8913b0250": "field-1735e772-e8b1-416b-8e7a-42e4908df2ca"
}$moves$::jsonb;
  field_permissions jsonb := $permissions${
  "field-7240d682-9123-4640-a310-3c4abd5e7144": "field-981cca01-dd25-4822-8665-488d641db0dc",
  "field-a5749a03-2a72-440c-a889-1177cb257da6": "field-685a426f-84e0-48bb-8159-837f1ae90e6d",
  "field-c09fe35b-dfe6-44cd-bffb-cd367a6e1534": "field-22175853-f788-4919-bc07-c9c227bda21b",
  "field-d6b870ef-8edd-4969-b032-f1988b179ae4": "field-531dc018-d474-40c1-9314-b322a8481955",
  "field-be0b4bc9-eb0f-4d08-b38e-97cbdb19e6e8": "field-9f987b83-02ac-4d72-83b2-41c8856cc05b",
  "field-43cf6a85-26bd-445a-aa20-ef173599d2e1": "field-b9661de4-6bd3-43fe-9ca9-6390b12f385c",
  "field-7848e223-75dc-4a3e-8145-950ee839706d": "field-cecc3472-55bf-4026-a8b1-2e91728da21e",
  "field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4": "field-0cc3f19f-eb3a-43f2-9406-2985130e1d8b",
  "field-e4b6f255-6f27-4db5-bd1c-9bf8ad92e9a5": "field-c5584ff0-ea49-46fa-adff-eac65db2ec8f",
  "field-bd15099e-f34e-49e1-8f32-07f55fb10096": "field-fc400991-a707-4213-a5d9-d7a911b30eda",
  "field-1cf86dfa-efbf-4f87-be93-d0f332d31a94": "field-c9053ba5-3bc4-4780-9e80-b829dd762eff",
  "field-96383e21-a37a-40ee-b37d-87916a7bdc1b": "field-442ddb2f-6037-4319-82a4-55b53541ec1f",
  "field-e46599f3-7654-4947-b69f-20b10823546e": "field-c00a9d33-a1fb-4617-b209-64d6a42570e5",
  "field-585fd584-00e0-4b35-91f7-f64c28dd5e24": "field-69064e7a-a9f2-4744-9455-5ba871148803",
  "field-cbf75fa1-4cc3-415f-98b8-2b825a922a1c": "field-4f1678f5-e436-48e9-afdd-8db70bb100b3",
  "field-29213803-faa0-452e-ab59-622e4b0ea433": "field-93915381-0bdd-4a82-aca5-07312ea6eca1",
  "field-71dcb8b7-98fd-4a5b-a8de-0f369505dcc9": "field-8c005bc3-4b9a-45c6-9b96-c7c49b00b00c",
  "field-60902ee3-f409-415a-90b0-2bb8913b0250": "field-1735e772-e8b1-416b-8e7a-42e4908df2ca"
}$permissions$::jsonb;
  retired text[] := array['field-0cc3f19f-eb3a-43f2-9406-2985130e1d8b',
    'field-c5584ff0-ea49-46fa-adff-eac65db2ec8f',
    'field-fc400991-a707-4213-a5d9-d7a911b30eda',
    'field-c9053ba5-3bc4-4780-9e80-b829dd762eff',
    'field-442ddb2f-6037-4319-82a4-55b53541ec1f',
    'field-c00a9d33-a1fb-4617-b209-64d6a42570e5',
    'field-69064e7a-a9f2-4744-9455-5ba871148803',
    'field-4f1678f5-e436-48e9-afdd-8db70bb100b3',
    'field-93915381-0bdd-4a82-aca5-07312ea6eca1',
    'field-8c005bc3-4b9a-45c6-9b96-c7c49b00b00c',
    'field-1735e772-e8b1-416b-8e7a-42e4908df2ca'];
  stage_id text := cfg->>'stageEntityId';
  details_id text := cfg->>'detailsEntityId';
  relation_id text := cfg #>> '{details,stage}';
  details_tab text := 'tab-624667f2-be72-4342-9243-4f0f6b9eb1b3';
  title_id text := 'field-7240d682-9123-4640-a310-3c4abd5e7144';
  stage_def jsonb;
  details_def jsonb;
  roles jsonb;
  role_item jsonb;
  role_entities jsonb;
  stage_access jsonb;
  child_access jsonb;
  tab_access jsonb;
  child_fields jsonb;
  role_list jsonb := '[]'::jsonb;
begin
  if exists (select 1 from public.app_documents where key = 'contract_payment_settings') then
    return;
  end if;

  select definition into strict stage_def from public.entities where id = stage_id for update;
  select definition into strict details_def from public.entities where id = details_id for update;
  if not exists (
    select 1 from jsonb_array_elements(stage_def->'tabs') as tab
    where tab->>'id' = details_tab and tab->>'linkedEntityId' = details_id
      and tab->>'parentLinkFieldId' = relation_id and tab->>'singleRecord' = 'true'
  ) then
    raise exception 'The stage payment tab differs from the verified schema';
  end if;
  if exists (
    select 1 from public.entity_schema_versions
    where entity_id in (stage_id, details_id)
  ) then
    raise exception 'Published snapshots exist. Review the stage schema upgrade before migration.';
  end if;
  if exists (
    select 1 from public.entity_records where entity_id = details_id
  ) then
    raise exception 'Payment detail records already exist. Review them before backfill.';
  end if;
  if exists (
    select 1
    from public.entities e
    cross join unnest(retired) legacy(id)
    where e.id not in (stage_id, details_id)
      and strpos(e.definition::text, legacy.id) > 0
  ) then
    raise exception 'Another entity uses a legacy stage payment field';
  end if;

  -- Descendants have one owner so the platform can apply the stage's visibility.
  details_def := jsonb_set(details_def, '{parentEntityId}', to_jsonb(stage_id));
  details_def := jsonb_set(details_def, '{views}', '["internal"]'::jsonb);
  details_def := jsonb_set(details_def, '{fields}', (
    select jsonb_agg(field || coalesce(patches->(field->>'id'), '{}'::jsonb) order by ord)
    from jsonb_array_elements(details_def->'fields') with ordinality as source(field, ord)
  ));
  stage_def := jsonb_set(stage_def, '{fields}', (
    select jsonb_agg(field order by ord)
    from jsonb_array_elements(stage_def->'fields') with ordinality as source(field, ord)
    where field->>'id' <> all(retired)
  ));
  stage_def := jsonb_set(stage_def, '{fieldGroups}', (
    select coalesce(jsonb_agg(g order by ord), '[]'::jsonb)
    from jsonb_array_elements(stage_def->'fieldGroups') with ordinality as source(g, ord)
    where exists (
      select 1 from jsonb_array_elements(stage_def->'fields') as field
      where field->>'group' = g->>'name' and field->>'tabId' = g->>'tabId'
    )
  ));

  insert into public.entity_records (id, entity_id, field_values, schema_version, created_by)
  select 'record-payment-terms-' || gen_random_uuid()::text,
         details_id,
         jsonb_build_object(relation_id, stage_record.id, title_id, 'Условия оплаты')
           || coalesce((
             select jsonb_object_agg(slot.key, stage_record.field_values->slot.value)
             from jsonb_each_text(moves) as slot
             where nullif(btrim(stage_record.field_values->>slot.value), '') is not null
           ), '{}'::jsonb),
         details_version.published_version,
         stage_record.created_by
  from public.entity_records as stage_record
  cross join public.entities as details_version
  where stage_record.entity_id = stage_id and details_version.id = details_id
    and exists (
      select 1 from jsonb_each_text(moves) as slot
      where nullif(btrim(stage_record.field_values->>slot.value), '') is not null
    );

  update public.entities set definition = stage_def, updated_at = now() where id = stage_id;
  update public.entities set definition = details_def, updated_at = now() where id = details_id;

  select value into strict roles from public.app_documents where key = 'roles' for update;
  for role_item in select value from jsonb_array_elements(roles->'roles') loop
    role_entities := role_item #> '{permissions,entities}';
    -- "*" (full access) and roles without entity rules need no extra grant.
    if jsonb_typeof(role_entities) is distinct from 'array' then
      role_list := role_list || jsonb_build_array(role_item);
      continue;
    end if;
    select a into stage_access
    from jsonb_array_elements(role_entities) as a
    where a->>'entityId' = stage_id;
    tab_access := stage_access #> array['tabs', details_tab];
    if coalesce(stage_access->>'read' = 'true', false)
      and (stage_access->'tabs' is null or stage_access->'tabs' = '"*"'::jsonb
        or coalesce(tab_access->>'view' = 'true', false))
      and not exists (
        select 1 from jsonb_array_elements(role_entities) as a
        where a->>'entityId' = details_id
      ) then
      if stage_access->'fields' is null or stage_access->'fields' = '"*"'::jsonb then
        child_fields := '"*"'::jsonb;
      else
        select coalesce(jsonb_object_agg(pair.key, stage_access #> array['fields', pair.value]), '{}'::jsonb)
        into child_fields
        from jsonb_each_text(field_permissions) as pair
        where stage_access #> array['fields', pair.value] is not null;
      end if;
      child_access := jsonb_build_object(
        'entityId', details_id, 'read', true,
        'create', coalesce(stage_access->>'update' = 'true' and coalesce(tab_access->>'edit' = 'true', true), false),
        'update', coalesce(stage_access->>'update' = 'true' and coalesce(tab_access->>'edit' = 'true', true), false),
        'delete', false, 'scope', 'filter', 'scopeFilter', '[]'::jsonb,
        'fields', child_fields, 'tabs', '"*"'::jsonb
      );
      role_item := jsonb_set(role_item, '{permissions,entities}',
        role_entities || jsonb_build_array(child_access));
    end if;
    role_list := role_list || jsonb_build_array(role_item);
  end loop;
  update public.app_documents
  set value = jsonb_set(roles, '{roles}', role_list), updated_at = now()
  where key = 'roles';

  insert into public.app_documents (key, value)
  values ('contract_payment_settings', cfg);
end;
$migration$;

-- Single record per stage, including writes made outside the card.
create unique index if not exists entity_records_payment_details_stage_uidx
on public.entity_records (public.pts_first_id(field_values->>'field-a5749a03-2a72-440c-a889-1177cb257da6'))
where entity_id = 'entity-4c99a71f-3ec9-44f1-ac31-55a4affcad9c';

alter table public.entity_records
  add constraint entity_records_payment_details_stage_required
  check (entity_id <> 'entity-4c99a71f-3ec9-44f1-ac31-55a4affcad9c'
    or cardinality(public.pts_ids(field_values->>'field-a5749a03-2a72-440c-a889-1177cb257da6')) = 1);

create or replace function public.replace_payment_allocations(
  p_dds_record_id text,
  p_operation_amount numeric,
  p_allocations jsonb
)
returns setof public.payment_allocations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_receipt public.entity_records%rowtype;
  v_config jsonb := (select value from public.app_documents where key = 'contract_payment_settings');
  v_receipt_amount numeric;
  v_total numeric;
  v_count int;
  v_distinct int;
  v_invalid int;
  v_service boolean := coalesce(auth.role() = 'service_role', false);
begin
  if not v_service and not public.payment_allocation_record_access(p_dds_record_id, 'update') then
    raise exception 'Недостаточно прав для распределения поступления' using errcode = '42501';
  end if;

  select * into v_receipt from public.entity_records
  where id = p_dds_record_id for update;
  if v_receipt.entity_id is distinct from v_config->>'ddsEntityId' or v_receipt.id is null then
    raise exception 'Операция ДДС не найдена';
  end if;

  if jsonb_typeof(p_allocations) is distinct from 'array' then
    raise exception 'Ожидается список распределений';
  end if;

  select count(*), count(distinct (i."stageId", i."partKind")),
    count(*) filter (where i."stageId" is null or i."partKind" is null
      or i."partKind" not in ('advance', 'postpay') or i.amount is null or round(i.amount, 2) <= 0),
    coalesce(sum(round(i.amount, 2)), 0)
  into v_count, v_distinct, v_invalid, v_total
  from jsonb_to_recordset(p_allocations) as i("stageId" text, "partKind" text, amount numeric);

  if v_invalid > 0 or v_count <> v_distinct then
    raise exception 'Проверьте суммы и повторяющиеся плановые платежи';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_allocations) as i("stageId" text)
    where not exists (
      select 1 from public.entity_records stage
      where stage.id = i."stageId"
        and stage.entity_id = v_config->>'stageEntityId'
        and (v_service or public.payment_allocation_record_access(stage.id, 'read'))
    )
  ) or (not v_service and exists (
    select 1 from public.payment_allocations pa
    where pa.dds_record_id = p_dds_record_id
      and not public.payment_allocation_record_access(pa.stage_id, 'read')
  )) then
    raise exception 'Нет доступа к одному из этапов распределения' using errcode = '42501';
  end if;

  if v_count > 0 then
    v_receipt_amount := public.dds_num(v_receipt.field_values #>>
      array[v_config #>> '{dds,gross}']);
    if v_receipt_amount is null or v_receipt_amount <= 0 then
      raise exception 'Для распределения у операции ДДС нужна сохранённая положительная сумма';
    end if;
    if v_total > round(v_receipt_amount, 2) then
      raise exception 'Сумма распределения больше суммы операции ДДС';
    end if;
  end if;

  insert into public.payment_receipt_manual_mode (dds_record_id)
  values (p_dds_record_id) on conflict do nothing;

  delete from public.payment_allocations pa
  where pa.dds_record_id = p_dds_record_id
    and not exists (
      select 1 from jsonb_to_recordset(p_allocations) as i("stageId" text, "partKind" text)
      where i."stageId" = pa.stage_id and i."partKind" = pa.part_kind
    );

  insert into public.payment_allocations (dds_record_id, stage_id, part_kind, amount)
  select p_dds_record_id, i."stageId", i."partKind", round(i.amount, 2)
  from jsonb_to_recordset(p_allocations) as i("stageId" text, "partKind" text, amount numeric)
  on conflict (dds_record_id, stage_id, part_kind) do update
    set amount = excluded.amount, updated_at = now()
    where public.payment_allocations.amount is distinct from excluded.amount;

  return query select * from public.payment_allocations pa where pa.dds_record_id = p_dds_record_id;
end;
$$;

revoke all on function public.replace_payment_allocations(text, numeric, jsonb) from public, anon;
grant execute on function public.replace_payment_allocations(text, numeric, jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
