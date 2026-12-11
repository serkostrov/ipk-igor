/**
 * Automation export/import bundle: cross-stand ID remapping, validation, and diff.
 * Run: npx --yes vite-node src/entities/automation/lib/automation-bundle.test.ts
 */
import type { Entity } from "@/entities/entity";
import { emptyAutomationConditions } from "../model/conditions";
import {
  emptyAutomationCanvasLayout,
  emptyAutomationConfig,
  emptyAutomationOutcomeFieldAccess,
  type AutomationConfig,
} from "../model/types";
import {
  AUTOMATION_BUNDLE_KIND,
  AUTOMATION_BUNDLE_VERSION,
  exportAutomationBundle,
  parseAutomationBundle,
  planAutomationImport,
} from "./automation-bundle";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeEntity(params: {
  id: string;
  name: string;
  statusFieldId: string;
  optNewId: string;
  optDoneId: string;
  titleFieldId: string;
  filesTabId: string;
  folderId: string;
}): Entity {
  return {
    id: params.id,
    name: params.name,
    namePlural: params.name,
    description: "",
    nameTemplate: "",
    views: ["table"],
    defaultView: null,
    headerFieldId: null,
    kanbanFieldId: null,
    kanbanCardFieldIds: null,
    kanbanShowFilters: true,
    tableMassSelection: false,
    tableParentFieldId: null,
    tableSubgroupFieldId: null,
    tableNestedEntityId: null,
    recordColumns: 2,
    recordsDisplay: "table",
    records: [],
    fieldGroups: [],
    parentEntityId: null,
    systemKey: null,
    locked: false,
    timeTracking: null,
    fields: [
      {
        id: params.titleFieldId,
        name: "Название",
        type: "text",
        locked: true,
        listOptions: [],
      },
      {
        id: params.statusFieldId,
        name: "Статус",
        type: "list",
        listOptions: [
          { id: params.optNewId, name: "Новая" },
          { id: params.optDoneId, name: "Готово", isFinal: true },
        ],
      },
    ],
    tabs: [
      {
        id: params.filesTabId,
        name: "Файлы",
        kind: "files",
        defaultFolders: [{ id: params.folderId, name: "Документы" }],
      },
    ],
  } as unknown as Entity;
}

// 1) Export + cross-stand name-fallback mapping when entity/field/option/tab/folder/role IDs differ
{
  const testEntity = makeEntity({
    id: "entity-test-lead",
    name: "Лид",
    statusFieldId: "field-test-status",
    optNewId: "opt-test-new",
    optDoneId: "opt-test-done",
    titleFieldId: "field-test-title",
    filesTabId: "tab-test-files",
    folderId: "folder-test-docs",
  });

  const prodEntity = makeEntity({
    id: "entity-prod-lead",
    name: "Лид",
    statusFieldId: "field-prod-status",
    optNewId: "opt-prod-new",
    optDoneId: "opt-prod-done",
    titleFieldId: "field-prod-title",
    filesTabId: "tab-prod-files",
    folderId: "folder-prod-docs",
  });

  const testConfig: AutomationConfig = {
    processes: [
      {
        id: "aproc-test-1",
        name: "Лид · автоматизация",
        description: "",
        entityId: "entity-test-lead",
        triggerFieldId: "field-test-status",
        triggerKind: "fieldEnter",
        enabled: true,
        version: 1,
      },
    ],
    scenarios: [
      {
        id: "ascen-test-1",
        processId: "aproc-test-1",
        name: "Основной",
        isDefault: true,
        entryConditions: {
          version: 1,
          match: "all",
          rules: [
            {
              kind: "rule",
              id: "r1",
              fieldId: "field-test-status",
              operator: "equals",
              value: "opt-test-new",
            },
          ],
        },
        priority: 0,
        canvasLayout: {
          positions: {
            "stage:opt-test-new": { x: 100, y: 50 },
            "atpl-test-1": { x: 100, y: 150 },
          },
          collapsedStageIds: ["opt-test-done"],
          hiddenStageLinkKeys: [],
        },
        stageTransitions: [
          {
            id: "astr-1",
            fromOptionId: "opt-test-new",
            branches: [
              {
                id: "astrb-1",
                label: "Если",
                conditions: emptyAutomationConditions(),
                toOptionId: "opt-test-done",
              },
            ],
            elseOptionId: "",
          },
        ],
        stageTaskRelease: { "opt-test-new": "sequential" },
        createdAt: "2026-12-10T00:00:00Z",
        updatedAt: "2026-12-10T00:00:00Z",
      },
    ],
    templates: [
      {
        id: "atpl-test-1",
        scenarioId: "ascen-test-1",
        name: "Проверить лид",
        nameTemplate: "Лид {{field-test-title}}",
        description: "Проверить {{field-test-title}}",
        triggerOptionId: "opt-test-new",
        stepOrder: 1,
        isBlocking: true,
        enabled: true,
        kind: "decision",
        launchPhase: "onEnter",
        launchConditions: emptyAutomationConditions(),
        assignee: { type: "role", roleId: "role-test-mgr" },
        watchers: { type: "none" },
        sla: null,
        materials: ["uploadTarget:tab-test-files:folder-test-docs:required"],
        fieldAccess: {
          ...emptyAutomationOutcomeFieldAccess(),
          visibleFieldIds: ["field-test-title"],
          requiredFieldIds: ["field-test-title"],
          recordFieldIds: ["field-test-title"],
        },
        actions: [
          {
            id: "act-vt",
            kind: "viewTabs",
            tabIds: ["tab-test-files"],
            filesTabEntryIds: { "tab-test-files": ["folder-test-docs"] },
          },
        ],
        outcomes: [
          {
            id: "out-1",
            label: "Готово",
            color: null,
            buttonMode: "auto",
            isReturn: false,
            keepFilledData: true,
            conditions: emptyAutomationConditions(),
            fieldAccess: emptyAutomationOutcomeFieldAccess(),
            actions: [
              {
                id: "act-set",
                kind: "setField",
                fieldId: "field-test-status",
                value: "opt-test-done",
              },
            ],
          },
        ],
        viewFieldsPlacement: "afterSelect",
      },
    ],
    notificationRules: [
      {
        id: "anr-test-1",
        templateId: "atpl-test-1",
        event: "assigned",
        recipients: { type: "role", roleId: "role-test-mgr" },
        conditions: emptyAutomationConditions(),
        messageTemplate: "Назначен лид {{field-test-title}}",
      },
    ],
  };

  const bundle = exportAutomationBundle({
    config: testConfig,
    processIds: ["aproc-test-1"],
    entities: [testEntity],
    roles: [{ id: "role-test-mgr", name: "Менеджер" }],
  });

  assert(bundle.kind === AUTOMATION_BUNDLE_KIND, "bundle kind");
  assert(bundle.version === AUTOMATION_BUNDLE_VERSION, "bundle version");
  assert(
    bundle.meta.entities["entity-test-lead"]?.name === "Лид",
    "entity meta",
  );
  assert(bundle.meta.roles["role-test-mgr"]?.name === "Менеджер", "role meta");

  const parsed = parseAutomationBundle(JSON.stringify(bundle));
  assert(parsed.ok, "parseAutomationBundle succeeds");

  const plan = planAutomationImport({
    bundle: parsed.bundle,
    existingConfig: emptyAutomationConfig(),
    entities: [prodEntity],
    roles: [{ id: "role-prod-mgr", name: "Менеджер" }],
  });

  assert(plan.totalErrors === 0, `expected 0 errors, got ${plan.totalErrors}`);
  assert(
    plan.totalWarnings === 0,
    `expected 0 warnings, got ${plan.totalWarnings}`,
  );
  assert(plan.totalRemappedByName > 0, "expected name-based remaps");

  const p = plan.processes[0]!;
  assert(p.kind === "create", "new process on empty prod");
  assert(p.process.entityId === "entity-prod-lead", "remapped entityId");
  assert(
    p.process.triggerFieldId === "field-prod-status",
    "remapped triggerFieldId",
  );

  const sc = p.scenarios[0]!;
  assert(
    sc.stageTaskRelease["opt-prod-new"] === "sequential",
    "remapped stageTaskRelease",
  );
  assert(
    sc.stageTransitions[0]?.fromOptionId === "opt-prod-new",
    "remapped transition from",
  );
  assert(
    sc.stageTransitions[0]?.branches[0]?.toOptionId === "opt-prod-done",
    "remapped transition to",
  );
  assert(
    sc.canvasLayout.positions["stage:opt-prod-new"]?.x === 100,
    "remapped canvas stage pos",
  );
  assert(
    sc.canvasLayout.collapsedStageIds[0] === "opt-prod-done",
    "remapped collapsed stage",
  );

  const tpl = p.templates[0]!;
  assert(
    tpl.triggerOptionId === "opt-prod-new",
    "remapped template triggerOptionId",
  );
  assert(
    tpl.nameTemplate === "Лид {{field-prod-title}}",
    "remapped token in nameTemplate",
  );
  assert(
    tpl.assignee.type === "role" && tpl.assignee.roleId === "role-prod-mgr",
    "remapped roleId",
  );
  assert(
    tpl.materials[0] ===
      "uploadTarget:tab-prod-files:folder-prod-docs:required",
    "remapped uploadTarget in materials",
  );
  assert(
    tpl.fieldAccess.visibleFieldIds[0] === "field-prod-title",
    "remapped fieldAccess",
  );
  const setAction = tpl.outcomes[0]?.actions[0];
  assert(
    setAction?.kind === "setField" &&
      setAction.fieldId === "field-prod-status" &&
      setAction.value === "opt-prod-done",
    "remapped setField list option",
  );
  assert(
    p.notificationRules[0]?.messageTemplate ===
      "Назначен лид {{field-prod-title}}",
    "remapped notification rule token",
  );

  // 2) Re-importing the already-applied plan yields "unchanged"
  const appliedConfig: AutomationConfig = {
    processes: [p.process],
    scenarios: p.scenarios,
    templates: p.templates,
    notificationRules: p.notificationRules,
  };
  const secondPlan = planAutomationImport({
    bundle: parsed.bundle,
    existingConfig: appliedConfig,
    entities: [prodEntity],
    roles: [{ id: "role-prod-mgr", name: "Менеджер" }],
  });
  assert(
    secondPlan.processes[0]?.kind === "unchanged",
    `re-import should be unchanged, got ${secondPlan.processes[0]?.kind}`,
  );
}

// 3) Missing entity blocks import with error
{
  const missingBundle = parseAutomationBundle(
    JSON.stringify({
      kind: AUTOMATION_BUNDLE_KIND,
      version: AUTOMATION_BUNDLE_VERSION,
      exportedAt: "2026-12-10T00:00:00Z",
      meta: {
        entities: {
          "entity-unknown": { name: "Несуществующая", fields: {}, tabs: {} },
        },
        roles: {},
        processes: {},
      },
      processes: [
        {
          id: "aproc-missing",
          name: "Неизвестный процесс",
          description: "",
          entityId: "entity-unknown",
          triggerFieldId: "field-unknown",
          triggerKind: "fieldEnter",
          enabled: true,
          version: 1,
        },
      ],
      scenarios: [
        {
          id: "ascen-missing",
          processId: "aproc-missing",
          name: "Основной",
          isDefault: true,
          entryConditions: emptyAutomationConditions(),
          priority: 0,
          canvasLayout: emptyAutomationCanvasLayout(),
          stageTransitions: [],
          stageTaskRelease: {},
          createdAt: "2026-12-10T00:00:00Z",
          updatedAt: "2026-12-10T00:00:00Z",
        },
      ],
      templates: [],
      notificationRules: [],
    }),
  );
  assert(missingBundle.ok, "valid structure");
  const plan = planAutomationImport({
    bundle: missingBundle.bundle,
    existingConfig: emptyAutomationConfig(),
    entities: [],
    roles: [],
  });
  assert(
    plan.totalErrors > 0 && plan.processes[0]?.hasErrors === true,
    "blocks missing entity",
  );
}

console.log("automation-bundle.test.ts PASSED");
