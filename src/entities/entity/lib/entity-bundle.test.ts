/**
 * Entities export/import bundle: structure-only export, cross-stand ID remapping,
 * target ID preservation for existing entity_records safety, merge vs replace, and validation.
 * Run: npx --yes vite-node src/entities/entity/lib/entity-bundle.test.ts
 */
import { normalizeEntity, parseEntityConfig } from "./parse-entity-config";
import { SYSTEM_USERS_ENTITY_ID } from "../model/system-entities";
import { ENTITY_OVERVIEW_TAB_ID, type Entity } from "../model/types";
import {
  ENTITY_BUNDLE_KIND,
  ENTITY_BUNDLE_VERSION,
  exportEntitiesBundle,
  parseEntitiesBundle,
  planEntitiesImport,
  type EntityBundleRoleRef,
} from "./entity-bundle";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeEntity(
  raw: Record<string, unknown>,
  records: unknown[] = [],
): Entity {
  const parsed = parseEntityConfig({ entities: [{ views: ["table"], ...raw }] })
    .entities[0]!;
  return { ...parsed, records: records as Entity["records"] };
}

function makeStandEntities(prefix: "test" | "prod"): {
  entities: Entity[];
  roles: EntityBundleRoleRef[];
} {
  const roles: EntityBundleRoleRef[] = [
    { id: `${prefix}-role-mgr`, name: "Менеджер" },
  ];

  const users = makeEntity(
    {
      id: SYSTEM_USERS_ENTITY_ID,
      name: "Сотрудник",
      namePlural: "Сотрудники",
      systemKey: "users",
      fields: [
        { id: `${prefix}-u-name`, name: "ФИО", type: "text", locked: true },
        {
          id: `${prefix}-u-region`,
          name: "Регион",
          type: "list",
          listOptions: [
            { id: `${prefix}-reg-msk`, name: "Москва" },
            { id: `${prefix}-reg-spb`, name: "СПб" },
          ],
        },
      ],
      tabs: [
        { id: ENTITY_OVERVIEW_TAB_ID, name: "Основное", kind: "overview" },
      ],
    },
    [{ id: "rec-secret-1", name: "Should never be exported", fieldValues: {} }],
  );

  const company = makeEntity(
    {
      id: `${prefix}-ent-company`,
      name: "Компания",
      namePlural: "Компании",
      fields: [
        {
          id: `${prefix}-c-name`,
          name: "Название",
          type: "text",
          locked: true,
        },
        {
          id: `${prefix}-c-region`,
          name: "Регион",
          type: "list",
          listSourceFieldId: `${prefix}-u-region`,
        },
        {
          id: `${prefix}-c-country`,
          name: "Страна",
          type: "list",
          listOptions: [
            { id: `${prefix}-country-ru`, name: "Россия" },
            { id: `${prefix}-country-by`, name: "Беларусь" },
          ],
        },
        {
          id: `${prefix}-c-city`,
          name: "Город",
          type: "list",
          listDependsOnFieldId: `${prefix}-c-country`,
          listOptions: [
            {
              id: `${prefix}-city-msk`,
              name: "Москва-Сити",
              parentOptionId: `${prefix}-country-ru`,
            },
            {
              id: `${prefix}-city-msk2`,
              name: "Минск",
              parentOptionId: `${prefix}-country-by`,
            },
          ],
        },
        { id: `${prefix}-c-inn`, name: "ИНН", type: "text" },
      ],
      tabs: [
        { id: ENTITY_OVERVIEW_TAB_ID, name: "Основное", kind: "overview" },
        {
          id: `${prefix}-c-tab-files`,
          name: "Файлы компании",
          kind: "files",
          defaultFolders: [
            { id: `${prefix}-c-fold-contracts`, name: "Договоры" },
          ],
        },
      ],
    },
    [{ id: "rec-company-1", name: "ООО Ромашка", fieldValues: {} }],
  );

  const deal = makeEntity(
    {
      id: `${prefix}-ent-deal`,
      name: "Сделка",
      namePlural: "Сделки",
      nameTemplate: `Сделка {{${prefix}-d-title}}`,
      headerFieldId: `${prefix}-d-status`,
      kanbanFieldId: `${prefix}-d-status`,
      kanbanCardFieldIds: [`${prefix}-d-amount`, `${prefix}-d-total`],
      fields: [
        {
          id: `${prefix}-d-title`,
          name: "Название",
          type: "text",
          locked: true,
        },
        {
          id: `${prefix}-d-company`,
          name: "Компания",
          type: "relation",
          relationEntityId: `${prefix}-ent-company`,
          relationFilter: {
            matches: [],
            conditions: [
              {
                fieldId: `${prefix}-c-region`,
                operator: "equalsCurrentUserField",
                value: `${prefix}-u-region`,
              },
            ],
          },
          relationAutofill: {
            mappings: [
              {
                sourceFieldId: `${prefix}-c-inn`,
                targetFieldId: `${prefix}-d-inn`,
              },
            ],
          },
        },
        {
          id: `${prefix}-d-owner`,
          name: "Ответственный",
          type: "relation",
          relationEntityId: SYSTEM_USERS_ENTITY_ID,
        },
        {
          id: `${prefix}-d-inn`,
          name: "ИНН клиента",
          type: "text",
          autofillFrom: {
            relationFieldId: `${prefix}-d-company`,
            sourceFieldId: `${prefix}-c-inn`,
          },
        },
        {
          id: `${prefix}-d-company-region`,
          name: "Регион компании",
          type: "lookup",
          lookup: {
            relationFieldId: `${prefix}-d-company`,
            targetFieldId: `${prefix}-c-region`,
          },
        },
        {
          id: `${prefix}-d-status`,
          name: "Статус",
          type: "list",
          listOptions: [
            { id: `${prefix}-st-new`, name: "Новая" },
            { id: `${prefix}-st-paid`, name: "Оплачена", isFinal: true },
          ],
          defaultValue: { kind: "value", value: `${prefix}-st-new` },
        },
        {
          id: `${prefix}-d-amount`,
          name: "Сумма",
          type: "number",
          visibilityConditions: [
            {
              fieldId: `${prefix}-d-status`,
              operator: "in",
              values: [`${prefix}-st-new`, `${prefix}-st-paid`],
            },
            {
              fieldId: `${prefix}-d-owner`,
              operator: "userRoleIn",
              values: [`${prefix}-role-mgr`],
            },
          ],
        },
        {
          id: `${prefix}-d-total`,
          name: "Итого с НДС",
          type: "formula",
          formula: {
            expression: `{{${prefix}-d-amount}} * 1.2`,
          },
        },
        {
          id: `${prefix}-d-date`,
          name: "Дата оплаты",
          type: "datetime",
        },
        {
          id: `${prefix}-d-dir`,
          name: "Направление",
          type: "list",
          listOptions: [
            { id: `${prefix}-dir-in`, name: "Приход" },
            { id: `${prefix}-dir-out`, name: "Расход" },
          ],
        },
      ],
      tabs: [
        { id: ENTITY_OVERVIEW_TAB_ID, name: "Основное", kind: "overview" },
        {
          id: `${prefix}-d-tab-files`,
          name: "Файлы сделки",
          kind: "files",
          defaultFolders: [{ id: `${prefix}-d-fold-acts`, name: "Акты" }],
        },
        {
          id: `${prefix}-d-tab-mirror`,
          name: "Договоры компании",
          kind: "mirror",
          sourceRelationFieldId: `${prefix}-d-company`,
          sourceTabId: `${prefix}-c-tab-files`,
        },
      ],
      createUpload: {
        enabled: true,
        filesTabId: `${prefix}-d-tab-files`,
        folderId: `${prefix}-d-fold-acts`,
        title: "Загрузить акт",
        buttonLabel: "Добавить",
        required: false,
      },
      timeTracking: {
        entryEntityId: `${prefix}-ent-company`,
        linkFieldId: `${prefix}-c-name`,
        employeeFieldId: `${prefix}-c-inn`,
        startFieldId: `${prefix}-c-region`,
        endFieldId: `${prefix}-c-city`,
        hoursFieldId: `${prefix}-c-inn`,
        methodFieldId: null,
        timerOptionId: null,
        manualOptionId: null,
        commentFieldId: null,
        statusFieldId: `${prefix}-d-status`,
        statusOptionIds: [`${prefix}-st-new`],
        context: [
          {
            sourceFieldId: `${prefix}-d-inn`,
            targetFieldId: `${prefix}-c-inn`,
          },
        ],
      },
      pageLayout: {
        rows: [{ id: "r1", columns: [1], panelIds: ["p1"] }],
        panels: [
          {
            id: "p1",
            type: "aggregate",
            title: "ДДС",
            groupFieldIds: [`${prefix}-d-status`],
            valueFieldIds: [`${prefix}-d-amount`],
            showRecordCount: true,
            cashFlow: {
              dateFieldId: `${prefix}-d-date`,
              directionFieldId: `${prefix}-d-dir`,
              amountFieldId: `${prefix}-d-amount`,
              incomeOptionIds: [`${prefix}-dir-in`],
              expenseOptionIds: [`${prefix}-dir-out`],
            },
          },
        ],
      },
    },
    [{ id: "rec-deal-1", name: "Secret deal record", fieldValues: {} }],
  );

  return { entities: [users, company, deal], roles };
}

// 1) Export strips records; cross-stand import remaps all refs while preserving target IDs
{
  const testStand = makeStandEntities("test");
  const prodStand = makeStandEntities("prod");

  // Mutate one formula on testStand so prodStand sees an update (not unchanged)
  const testDeal = testStand.entities.find((e) => e.id === "test-ent-deal")!;
  const testTotalField = testDeal.fields.find((f) => f.id === "test-d-total")!;
  testTotalField.formula = {
    expression: "{{test-d-amount}} * 1.22",
    decimals: 2,
  };

  const bundle = exportEntitiesBundle({
    entities: testStand.entities,
    entityIds: ["test-ent-company", "test-ent-deal"],
    roles: testStand.roles,
  });

  assert(bundle.kind === ENTITY_BUNDLE_KIND, "bundle kind");
  assert(bundle.version === ENTITY_BUNDLE_VERSION, "bundle version");
  assert(bundle.entities.length === 2, "exported 2 entities");
  const serialized = JSON.stringify(bundle);
  assert(
    !serialized.includes("Secret deal record") &&
      !serialized.includes("rec-deal-1"),
    "records must NEVER be exported",
  );

  const parsed = parseEntitiesBundle(serialized);
  assert(
    parsed.ok,
    `parseEntitiesBundle failed: ${parsed.ok ? "" : parsed.error}`,
  );

  const plan = planEntitiesImport({
    bundle: parsed.bundle,
    existingEntities: prodStand.entities,
    roles: prodStand.roles,
    syncMode: "merge",
  });

  assert(
    plan.totalErrors === 0,
    `unexpected errors: ${JSON.stringify(plan.entities.map((e) => e.issues))}`,
  );
  assert(
    plan.totalWarnings === 0,
    `unexpected warnings: ${JSON.stringify(plan.entities.map((e) => e.issues))}`,
  );

  const companyPlan = plan.entities.find(
    (e) => e.sourceEntityId === "test-ent-company",
  )!;
  const dealPlan = plan.entities.find(
    (e) => e.sourceEntityId === "test-ent-deal",
  )!;

  assert(
    companyPlan.targetEntityId === "prod-ent-company",
    "company targetEntityId preserved",
  );
  assert(
    companyPlan.kind === "unchanged",
    `expected company unchanged, got ${companyPlan.kind} (${companyPlan.changedAreas.join(", ")})`,
  );

  assert(
    dealPlan.targetEntityId === "prod-ent-deal",
    "deal targetEntityId preserved",
  );
  assert(
    dealPlan.kind === "update",
    `expected deal update, got ${dealPlan.kind}`,
  );

  const def = dealPlan.definition;
  assert(
    def.nameTemplate === "Сделка {{prod-d-title}}",
    `nameTemplate remapped: ${def.nameTemplate}`,
  );
  assert(def.headerFieldId === "prod-d-status", "headerFieldId remapped");
  assert(def.kanbanFieldId === "prod-d-status", "kanbanFieldId remapped");
  assert(
    def.kanbanCardFieldIds?.[0] === "prod-d-amount" &&
      def.kanbanCardFieldIds?.[1] === "prod-d-total",
    "kanbanCardFieldIds remapped",
  );

  const totalField = def.fields.find((f) => f.id === "prod-d-total")!;
  assert(
    totalField.formula?.expression === "{{prod-d-amount}} * 1.22",
    `formula remapped: ${totalField.formula?.expression}`,
  );

  const compField = def.fields.find((f) => f.id === "prod-d-company")!;
  assert(
    compField.relationEntityId === "prod-ent-company",
    "relationEntityId remapped",
  );
  assert(
    compField.relationFilter?.conditions[0]?.fieldId === "prod-c-region",
    "relationFilter fieldId remapped",
  );
  assert(
    compField.relationFilter?.conditions[0]?.value === "prod-u-region",
    "relationFilter userFieldId remapped",
  );
  assert(
    compField.relationAutofill?.mappings[0]?.sourceFieldId === "prod-c-inn",
    "relationAutofill sourceFieldId remapped",
  );
  assert(
    compField.relationAutofill?.mappings[0]?.targetFieldId === "prod-d-inn",
    "relationAutofill targetFieldId remapped",
  );

  const innField = def.fields.find((f) => f.id === "prod-d-inn")!;
  assert(
    innField.autofillFrom?.relationFieldId === "prod-d-company" &&
      innField.autofillFrom?.sourceFieldId === "prod-c-inn",
    "autofillFrom remapped",
  );

  const lookupField = def.fields.find((f) => f.id === "prod-d-company-region")!;
  assert(
    lookupField.lookup?.relationFieldId === "prod-d-company" &&
      lookupField.lookup?.targetFieldId === "prod-c-region",
    "lookup remapped",
  );

  const statusField = def.fields.find((f) => f.id === "prod-d-status")!;
  assert(
    statusField.defaultValue?.kind === "value" &&
      statusField.defaultValue.value === "prod-st-new",
    `defaultValue remapped: ${JSON.stringify(statusField.defaultValue)}`,
  );

  const amountField = def.fields.find((f) => f.id === "prod-d-amount")!;
  assert(
    amountField.visibilityConditions?.[0]?.values?.[0] === "prod-st-new",
    "visibilityConditions list option remapped",
  );
  assert(
    amountField.visibilityConditions?.[1]?.fieldId === "prod-d-owner" &&
      amountField.visibilityConditions?.[1]?.values?.[0] === "prod-role-mgr",
    "visibilityConditions role remapped",
  );

  const mirrorTab = def.tabs.find((t) => t.id === "prod-d-tab-mirror");
  assert(
    mirrorTab?.kind === "mirror" &&
      mirrorTab.sourceRelationFieldId === "prod-d-company" &&
      mirrorTab.sourceTabId === "prod-c-tab-files",
    "mirror tab remapped",
  );
  assert(
    def.createUpload?.filesTabId === "prod-d-tab-files" &&
      def.createUpload?.folderId === "prod-d-fold-acts",
    "createUpload remapped",
  );
  assert(
    def.timeTracking?.entryEntityId === "prod-ent-company" &&
      def.timeTracking?.linkFieldId === "prod-c-name" &&
      def.timeTracking?.statusFieldId === "prod-d-status" &&
      def.timeTracking?.statusOptionIds[0] === "prod-st-new" &&
      def.timeTracking?.context[0]?.sourceFieldId === "prod-d-inn" &&
      def.timeTracking?.context[0]?.targetFieldId === "prod-c-inn",
    "timeTracking remapped",
  );

  const firstPanel = def.pageLayout?.panels[0];
  const cf = firstPanel?.type === "aggregate" ? firstPanel.cashFlow : undefined;
  assert(
    cf?.dateFieldId === "prod-d-date" &&
      cf?.directionFieldId === "prod-d-dir" &&
      cf?.amountFieldId === "prod-d-amount" &&
      cf?.incomeOptionIds[0] === "prod-dir-in" &&
      cf?.expenseOptionIds[0] === "prod-dir-out",
    "pageLayout cashFlow remapped",
  );

  // Company listSourceFieldId + listDependsOnFieldId + parentOptionId check
  const regionField = companyPlan.definition.fields.find(
    (f) => f.id === "prod-c-region",
  )!;
  assert(
    regionField.listSourceFieldId === "prod-u-region",
    "listSourceFieldId remapped",
  );
  const cityField = companyPlan.definition.fields.find(
    (f) => f.id === "prod-c-city",
  )!;
  assert(
    cityField.listDependsOnFieldId === "prod-c-country",
    "listDependsOnFieldId remapped",
  );
  assert(
    cityField.listOptions?.[0]?.parentOptionId === "prod-country-ru",
    "parentOptionId remapped",
  );

  // Round-trip: apply dealPlan into prodStand and re-plan -> unchanged with 0 issues
  const updatedProdEntities = prodStand.entities.map((e) =>
    e.id === "prod-ent-deal"
      ? normalizeEntity({ ...dealPlan.definition, records: e.records })
      : e,
  );
  const roundTrip = planEntitiesImport({
    bundle: parsed.bundle,
    existingEntities: updatedProdEntities,
    roles: prodStand.roles,
    syncMode: "merge",
  });
  assert(
    roundTrip.entities.every((e) => e.kind === "unchanged"),
    "all unchanged on round-trip",
  );
  assert(
    roundTrip.totalErrors === 0 && roundTrip.totalWarnings === 0,
    "0 issues on round-trip",
  );
}

// 2) Merge preserves target-only fields/tabs/options; Replace removes unlocked extras while protecting locked/systemKey fields & overview tab
{
  const sourceEntity = makeEntity({
    id: "ent-src",
    name: "Проект",
    namePlural: "Проекты",
    fields: [
      { id: "f-name", name: "Название", type: "text", locked: true },
      {
        id: "f-stage",
        name: "Этап",
        type: "list",
        listOptions: [{ id: "o-1", name: "Старт" }],
      },
    ],
    tabs: [{ id: ENTITY_OVERVIEW_TAB_ID, name: "Основное", kind: "overview" }],
  });

  const targetEntity = makeEntity({
    id: "ent-src",
    name: "Проект",
    namePlural: "Проекты",
    fields: [
      { id: "f-name", name: "Название", type: "text", locked: true },
      {
        id: "f-sys",
        name: "Системный ключ",
        type: "text",
        systemKey: "custom_sys",
      },
      { id: "f-local-only", name: "Локальное поле", type: "text" },
      {
        id: "f-stage",
        name: "Этап",
        type: "list",
        listOptions: [
          { id: "o-1", name: "Старт" },
          { id: "o-local", name: "Локальный этап" },
        ],
      },
    ],
    tabs: [
      { id: ENTITY_OVERVIEW_TAB_ID, name: "Основное", kind: "overview" },
      {
        id: "t-local",
        name: "Локальная вкладка",
        kind: "files",
        defaultFolders: [],
      },
    ],
  });

  const bundle = exportEntitiesBundle({
    entities: [sourceEntity],
    entityIds: [sourceEntity.id],
  });

  const mergePlan = planEntitiesImport({
    bundle,
    existingEntities: [targetEntity],
    syncMode: "merge",
  });
  const mergeDef = mergePlan.entities[0]!.definition;
  assert(
    mergeDef.fields.some((f) => f.id === "f-local-only"),
    "merge keeps local-only field",
  );
  assert(
    mergeDef.tabs.some((t) => t.id === "t-local"),
    "merge keeps local-only tab",
  );
  const mergeStage = mergeDef.fields.find((f) => f.id === "f-stage")!;
  assert(
    mergeStage.listOptions?.some((o) => o.id === "o-local"),
    "merge keeps local-only list option",
  );

  const replacePlan = planEntitiesImport({
    bundle,
    existingEntities: [targetEntity],
    syncMode: "replace",
  });
  const replaceItem = replacePlan.entities[0]!;
  assert(
    !replaceItem.definition.fields.some((f) => f.id === "f-local-only"),
    "replace removes unlocked local-only field",
  );
  assert(
    replaceItem.definition.fields.some((f) => f.id === "f-sys"),
    "replace protects systemKey field",
  );
  assert(
    replaceItem.removedFieldNames.includes("Локальное поле"),
    "removedFieldNames reports removed field",
  );
  assert(
    !replaceItem.definition.tabs.some((t) => t.id === "t-local"),
    "replace removes local-only tab",
  );
  assert(
    replaceItem.definition.tabs.some((t) => t.id === ENTITY_OVERVIEW_TAB_ID),
    "replace keeps overview tab",
  );
  assert(
    replaceItem.removedTabNames.includes("Локальная вкладка"),
    "removedTabNames reports removed tab",
  );
}

// 3) Invalid bundles rejected cleanly
{
  assert(!parseEntitiesBundle("").ok, "empty string rejected");
  assert(!parseEntitiesBundle("{broken").ok, "invalid json rejected");
  assert(
    !parseEntitiesBundle(
      JSON.stringify({ kind: "wrong", version: 1, entities: [] }),
    ).ok,
    "wrong kind rejected",
  );
  assert(
    !parseEntitiesBundle(
      JSON.stringify({ kind: ENTITY_BUNDLE_KIND, version: 2, entities: [] }),
    ).ok,
    "wrong version rejected",
  );
  assert(
    !parseEntitiesBundle(
      JSON.stringify({
        kind: ENTITY_BUNDLE_KIND,
        version: ENTITY_BUNDLE_VERSION,
        entities: [],
      }),
    ).ok,
    "empty entities rejected",
  );
}

console.log("entity-bundle.test.ts: ALL PASSED");
