import {
  getEntityDisplayName,
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  getEntityTabFilesValueKey,
  isEntityFilesTab,
  isEntityTabWithLinkedEntity,
  resolveEntityFieldSource,
  resolveEntityListFieldOptions,
  resolveEntityLookupTarget,
  type Entity,
  type EntityField,
  type EntityFieldType,
  type EntityTab,
  type EntityTabKind,
} from "@/entities/entity";
import {
  AUTOMATION_PATH_RELATED_RECORD,
  AUTOMATION_VALUE_CREATED,
  AUTOMATION_VALUE_CURRENT_RECORD,
  AUTOMATION_VALUE_CURRENT_USER,
  AUTOMATION_VALUE_NOW,
  AUTOMATION_VALUE_TIME_NOW,
  AUTOMATION_VALUE_TODAY,
  AUTOMATION_VALUE_TOMORROW,
  automationBridgeTargetEntityId,
  parseAutomationTabPathBridge,
  toAutomationTabPathBridge,
} from "../model/action-values";
import type {
  AutomationAction,
  AutomationCreateNestedSpec,
  AutomationFieldMapping,
} from "../model/actions";
import type {
  AutomationAssigneeLeafResolver,
  AutomationAssigneeResolver,
} from "../model/assignee";
import type {
  AutomationConditionNode,
  AutomationConditionRule,
  AutomationConditions,
} from "../model/conditions";
import {
  createAutomationNotificationRuleId,
  createAutomationProcessId,
  createAutomationScenarioId,
  createAutomationTemplateId,
  normalizeAutomationConfig,
  type AutomationAskRelatedField,
  type AutomationCanvasLayout,
  type AutomationConfig,
  type AutomationNotificationRule,
  type AutomationOutcome,
  type AutomationOutcomeFieldAccess,
  type AutomationProcess,
  type AutomationScenario,
  type AutomationStageTaskReleaseMap,
  type AutomationStageTransition,
  type AutomationTaskTemplate,
  type AutomationViewEntityField,
} from "../model/types";
import {
  AUTOMATION_UPLOAD_TARGET_PREFIX,
  getAutomationUploadTarget,
  setAutomationUploadTarget,
} from "./upload-target";

export const AUTOMATION_BUNDLE_KIND = "ipk-automation-bundle" as const;
export const AUTOMATION_BUNDLE_VERSION = 1 as const;

export type AutomationBundleRoleRef = {
  id: string;
  name: string;
};

export type AutomationBundleFieldMeta = {
  name: string;
  type: EntityFieldType;
  listOptions?: Record<string, { name: string }>;
};

export type AutomationBundleTabMeta = {
  name: string;
  kind: EntityTabKind;
  defaultFolders?: Record<string, { name: string }>;
};

export type AutomationBundleEntityMeta = {
  name: string;
  systemKey?: string;
  fields: Record<string, AutomationBundleFieldMeta>;
  tabs: Record<string, AutomationBundleTabMeta>;
};

export type AutomationBundleProcessMeta = {
  name: string;
  entityId: string;
  triggerFieldId: string;
};

export type AutomationBundleMeta = {
  entities: Record<string, AutomationBundleEntityMeta>;
  roles: Record<string, { name: string }>;
  processes: Record<string, AutomationBundleProcessMeta>;
};

export type AutomationExportBundle = {
  kind: typeof AUTOMATION_BUNDLE_KIND;
  version: typeof AUTOMATION_BUNDLE_VERSION;
  exportedAt: string;
  meta: AutomationBundleMeta;
  processes: AutomationProcess[];
  scenarios: AutomationScenario[];
  templates: AutomationTaskTemplate[];
  notificationRules: AutomationNotificationRule[];
};

export type AutomationImportSyncMode = "merge" | "replace";

export type AutomationImportIssueSeverity = "error" | "warning";

export type AutomationImportIssue = {
  severity: AutomationImportIssueSeverity;
  scope: string;
  message: string;
};

export type AutomationImportDiffKind = "create" | "update" | "unchanged";

export type AutomationImportTemplateDiff = {
  id: string;
  name: string;
  kind: AutomationImportDiffKind | "delete";
};

export type AutomationImportScenarioDiff = {
  id: string;
  name: string;
  kind: AutomationImportDiffKind;
  templates: AutomationImportTemplateDiff[];
  ruleChanges: { created: number; updated: number; deleted: number };
};

export type AutomationImportProcessPlan = {
  sourceProcessId: string;
  targetProcessId: string;
  processName: string;
  targetEntityName: string | null;
  targetTriggerFieldName: string | null;
  kind: AutomationImportDiffKind;
  remappedByNameCount: number;
  issues: AutomationImportIssue[];
  hasErrors: boolean;
  process: AutomationProcess;
  scenarios: AutomationScenario[];
  templates: AutomationTaskTemplate[];
  notificationRules: AutomationNotificationRule[];
  /** Existing templates/rules in updated scenarios absent from the bundle. */
  removedTemplateIds: string[];
  removedRuleIds: string[];
  scenarioDiffs: AutomationImportScenarioDiff[];
};

export type AutomationImportPlan = {
  bundle: AutomationExportBundle;
  processes: AutomationImportProcessPlan[];
  totalErrors: number;
  totalWarnings: number;
  totalRemappedByName: number;
};

const DYNAMIC_VALUE_TOKENS = new Set<string>([
  AUTOMATION_VALUE_TODAY,
  AUTOMATION_VALUE_TOMORROW,
  AUTOMATION_VALUE_NOW,
  AUTOMATION_VALUE_TIME_NOW,
  AUTOMATION_VALUE_CURRENT_USER,
  AUTOMATION_VALUE_CURRENT_RECORD,
  AUTOMATION_VALUE_CREATED,
]);

const TOKEN_RE = /\{\{([^{}]+)\}\}/g;
const TAB_FILES_VALUE_PREFIX = "__tab_files__:";
const CANVAS_STAGE_NODE_PREFIXES = ["stage:", "trigger:", "end:"] as const;

function parseTabFilesValueKey(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith(TAB_FILES_VALUE_PREFIX)) return null;
  const tabId = trimmed.slice(TAB_FILES_VALUE_PREFIX.length).trim();
  return tabId || null;
}

function normalizeLabel(value: string | undefined | null): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Effective scenario diff kind for the chosen sync mode.
 * In `replace` mode, deletions turn an otherwise `unchanged` scenario into `update`.
 */
export function effectiveScenarioImportKind(
  diff: AutomationImportScenarioDiff,
  syncMode: AutomationImportSyncMode,
): AutomationImportDiffKind {
  if (diff.kind !== "unchanged" || syncMode !== "replace") return diff.kind;
  const hasDeletes =
    diff.templates.some((t) => t.kind === "delete") ||
    diff.ruleChanges.deleted > 0;
  return hasDeletes ? "update" : "unchanged";
}

/**
 * Effective process diff kind for the chosen sync mode.
 * In `replace` mode, template/rule removals mark the process as `update`.
 */
export function effectiveProcessImportKind(
  plan: AutomationImportProcessPlan,
  syncMode: AutomationImportSyncMode,
): AutomationImportDiffKind {
  if (plan.kind !== "unchanged" || syncMode !== "replace") return plan.kind;
  if (plan.removedTemplateIds.length > 0 || plan.removedRuleIds.length > 0) {
    return "update";
  }
  return plan.scenarioDiffs.some(
    (sc) => effectiveScenarioImportKind(sc, syncMode) !== "unchanged",
  )
    ? "update"
    : "unchanged";
}

function buildEntityMeta(
  entity: Entity,
  entities: Entity[],
): AutomationBundleEntityMeta {
  const fields: Record<string, AutomationBundleFieldMeta> = {};
  for (const field of entity.fields) {
    const fieldMeta: AutomationBundleFieldMeta = {
      name: getEntityFieldDisplayName(field),
      type: field.type,
    };
    const resolvedListField =
      field.type === "list"
        ? field
        : field.type === "lookup"
          ? (() => {
              const source = resolveEntityFieldSource(entity, field, entities);
              return source?.field.type === "list" ? source.field : null;
            })()
          : null;
    if (resolvedListField) {
      const options = resolveEntityListFieldOptions(
        resolvedListField,
        entities,
      );
      if (options.length > 0) {
        const listOptions: Record<string, { name: string }> = {};
        for (const opt of options) {
          listOptions[opt.id] = { name: opt.name };
        }
        fieldMeta.listOptions = listOptions;
      }
    }
    fields[field.id] = fieldMeta;
  }

  const tabs: Record<string, AutomationBundleTabMeta> = {};
  for (const tab of entity.tabs) {
    const tabMeta: AutomationBundleTabMeta = {
      name: tab.name,
      kind: tab.kind,
    };
    if (isEntityFilesTab(tab) && tab.defaultFolders.length > 0) {
      const defaultFolders: Record<string, { name: string }> = {};
      for (const folder of tab.defaultFolders) {
        defaultFolders[folder.id] = { name: folder.name };
      }
      tabMeta.defaultFolders = defaultFolders;
    }
    tabs[tab.id] = tabMeta;
  }

  return {
    name: getEntityDisplayName(entity),
    ...(entity.systemKey ? { systemKey: entity.systemKey } : {}),
    fields,
    tabs,
  };
}

/** Collect all entity/role/process IDs referenced by a set of automations. */
function collectReferencedMeta(input: {
  processes: readonly AutomationProcess[];
  scenarios: readonly AutomationScenario[];
  templates: readonly AutomationTaskTemplate[];
  notificationRules: readonly AutomationNotificationRule[];
  allProcesses: readonly AutomationProcess[];
  entities: Entity[];
  roles: readonly AutomationBundleRoleRef[];
}): AutomationBundleMeta {
  const entityIds = new Set<string>();
  const roleIds = new Set<string>();
  const processIds = new Set<string>();

  const addEntityAndLinked = (entityId: string | undefined) => {
    const id = entityId?.trim();
    if (!id || entityIds.has(id)) return;
    entityIds.add(id);
    const entity = input.entities.find((item) => item.id === id);
    if (!entity) return;
    // Include 1-hop relation/tab targets so cross-entity paths & options can map cleanly.
    for (const field of entity.fields) {
      const relTarget = getEntityRelationTargetId(field);
      if (relTarget) entityIds.add(relTarget);
      if (field.type === "lookup") {
        const lookupTarget = resolveEntityLookupTarget(
          entity,
          field,
          input.entities,
        );
        if (lookupTarget) entityIds.add(lookupTarget.entity.id);
      }
      if (field.type === "relationGroups" || field.type === "lookup") {
        const l0 = automationBridgeTargetEntityId(
          field,
          input.entities,
          0,
          entity,
        );
        const l1 = automationBridgeTargetEntityId(
          field,
          input.entities,
          1,
          entity,
        );
        const leaf = automationBridgeTargetEntityId(
          field,
          input.entities,
          undefined,
          entity,
        );
        if (l0) entityIds.add(l0);
        if (l1) entityIds.add(l1);
        if (leaf) entityIds.add(leaf);
      }
    }
    for (const tab of entity.tabs) {
      if (isEntityTabWithLinkedEntity(tab) && tab.linkedEntityId) {
        entityIds.add(tab.linkedEntityId);
      }
    }
  };

  const followRelationPath = (
    startEntityId: string | undefined,
    relationFieldId: string,
    via: readonly string[] | undefined,
    depths: ReadonlyArray<number | undefined> | undefined,
  ) => {
    let currentId = startEntityId?.trim() ?? "";
    if (!currentId) return;
    addEntityAndLinked(currentId);
    const hops = [relationFieldId, ...(via ?? [])].filter((h) => h.trim());
    for (let idx = 0; idx < hops.length; idx += 1) {
      const host = input.entities.find((item) => item.id === currentId);
      if (!host) break;
      const hopField = host.fields.find((f) => f.id === hops[idx]);
      if (!hopField) break;
      const nextId = automationBridgeTargetEntityId(
        hopField,
        input.entities,
        depths?.[idx],
        host,
      );
      if (!nextId) break;
      addEntityAndLinked(nextId);
      currentId = nextId;
    }
  };

  const inspectAssignee = (
    resolver: AutomationAssigneeResolver,
    hostEntityId: string | undefined,
  ) => {
    if (resolver.type === "conditional") {
      for (const branch of resolver.branches) {
        inspectAssignee(branch.resolver, hostEntityId);
      }
      inspectAssignee(resolver.elseResolver, hostEntityId);
      return;
    }
    if (resolver.type === "role" && resolver.roleId) {
      roleIds.add(resolver.roleId);
    } else if (resolver.type === "relatedField") {
      const startId = resolver.linkedChild?.entityId || hostEntityId;
      if (resolver.linkedChild) {
        addEntityAndLinked(resolver.linkedChild.entityId);
      }
      followRelationPath(
        startId,
        resolver.relationFieldId,
        resolver.via,
        resolver.relationGroupsDepths,
      );
    }
  };

  const inspectAction = (
    action: AutomationAction,
    hostEntityId: string | undefined,
  ) => {
    switch (action.kind) {
      case "viewField":
        for (const ef of action.entityFields ?? []) {
          addEntityAndLinked(ef.entityId);
        }
        break;
      case "createRecord":
        addEntityAndLinked(action.entityId);
        for (const nested of action.nestedCreates ?? []) {
          addEntityAndLinked(nested.entityId);
        }
        break;
      case "updateRecords":
        addEntityAndLinked(action.entityId);
        break;
      case "startProcess":
        if (action.processId) {
          processIds.add(action.processId);
          const targetProc = input.allProcesses.find(
            (p) => p.id === action.processId,
          );
          if (targetProc) addEntityAndLinked(targetProc.entityId);
        }
        break;
      case "notify":
        inspectAssignee(action.recipient, hostEntityId);
        break;
      default:
        break;
    }
  };

  const processEntityById = new Map<string, string>();
  for (const process of input.processes) {
    processIds.add(process.id);
    processEntityById.set(process.id, process.entityId);
    addEntityAndLinked(process.entityId);
  }

  const scenarioEntityById = new Map<string, string>();
  for (const scenario of input.scenarios) {
    const eid = processEntityById.get(scenario.processId);
    if (eid) scenarioEntityById.set(scenario.id, eid);
  }

  const templateEntityById = new Map<string, string>();
  for (const template of input.templates) {
    const hostEntityId = scenarioEntityById.get(template.scenarioId);
    if (hostEntityId) templateEntityById.set(template.id, hostEntityId);
    inspectAssignee(template.assignee, hostEntityId);
    inspectAssignee(template.watchers, hostEntityId);
    for (const action of template.actions) inspectAction(action, hostEntityId);
    for (const outcome of template.outcomes) {
      for (const action of outcome.actions) inspectAction(action, hostEntityId);
    }
  }

  for (const rule of input.notificationRules) {
    inspectAssignee(rule.recipients, templateEntityById.get(rule.templateId));
  }

  const entitiesMeta: Record<string, AutomationBundleEntityMeta> = {};
  for (const entity of input.entities) {
    if (!entityIds.has(entity.id)) continue;
    entitiesMeta[entity.id] = buildEntityMeta(entity, input.entities);
  }

  const rolesMeta: Record<string, { name: string }> = {};
  for (const role of input.roles) {
    if (!roleIds.has(role.id)) continue;
    rolesMeta[role.id] = { name: role.name };
  }

  const processesMeta: Record<string, AutomationBundleProcessMeta> = {};
  for (const proc of input.allProcesses) {
    if (!processIds.has(proc.id)) continue;
    processesMeta[proc.id] = {
      name: proc.name,
      entityId: proc.entityId,
      triggerFieldId: proc.triggerFieldId,
    };
  }

  return {
    entities: entitiesMeta,
    roles: rolesMeta,
    processes: processesMeta,
  };
}

/** Build a portable JSON export bundle for the selected automation processes. */
export function exportAutomationBundle(input: {
  config: AutomationConfig;
  processIds: readonly string[];
  entities: Entity[];
  roles: readonly AutomationBundleRoleRef[];
}): AutomationExportBundle {
  const selectedIds = new Set(input.processIds);
  const processes = input.config.processes
    .filter((item) => selectedIds.has(item.id))
    .map((item) => structuredClone(item));
  const keptProcessIds = new Set(processes.map((item) => item.id));

  const scenarios = input.config.scenarios
    .filter((item) => keptProcessIds.has(item.processId))
    .map((item) => structuredClone(item));
  const keptScenarioIds = new Set(scenarios.map((item) => item.id));

  const templates = input.config.templates
    .filter((item) => keptScenarioIds.has(item.scenarioId))
    .map((item) => structuredClone(item));
  const keptTemplateIds = new Set(templates.map((item) => item.id));

  const notificationRules = input.config.notificationRules
    .filter((item) => keptTemplateIds.has(item.templateId))
    .map((item) => structuredClone(item));

  const meta = collectReferencedMeta({
    processes,
    scenarios,
    templates,
    notificationRules,
    allProcesses: input.config.processes,
    entities: input.entities,
    roles: input.roles,
  });

  return {
    kind: AUTOMATION_BUNDLE_KIND,
    version: AUTOMATION_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    meta,
    processes,
    scenarios,
    templates,
    notificationRules,
  };
}

export type ParseAutomationBundleResult =
  { ok: true; bundle: AutomationExportBundle } | { ok: false; error: string };

function normalizeMeta(raw: unknown): AutomationBundleMeta {
  const empty: AutomationBundleMeta = {
    entities: {},
    roles: {},
    processes: {},
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
  const obj = raw as Record<string, unknown>;
  const entities =
    obj.entities &&
    typeof obj.entities === "object" &&
    !Array.isArray(obj.entities)
      ? (obj.entities as AutomationBundleMeta["entities"])
      : {};
  const roles =
    obj.roles && typeof obj.roles === "object" && !Array.isArray(obj.roles)
      ? (obj.roles as AutomationBundleMeta["roles"])
      : {};
  const processes =
    obj.processes &&
    typeof obj.processes === "object" &&
    !Array.isArray(obj.processes)
      ? (obj.processes as AutomationBundleMeta["processes"])
      : {};
  return { entities, roles, processes };
}

/** Parse and validate a JSON string into a normalized AutomationExportBundle. */
export function parseAutomationBundle(
  rawJson: string,
): ParseAutomationBundleResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: "Файл или текст JSON пустой." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Некорректный JSON — проверьте формат файла." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Ожидался JSON-объект экспорта автоматизаций." };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.kind !== AUTOMATION_BUNDLE_KIND) {
    return {
      ok: false,
      error: `Неизвестный формат файла (ожидался kind = "${AUTOMATION_BUNDLE_KIND}").`,
    };
  }
  if (obj.version !== AUTOMATION_BUNDLE_VERSION) {
    return {
      ok: false,
      error: `Неподдерживаемая версия формата: ${String(obj.version)} (поддерживается v${AUTOMATION_BUNDLE_VERSION}).`,
    };
  }

  const normalized = normalizeAutomationConfig({
    processes: obj.processes,
    scenarios: obj.scenarios,
    templates: obj.templates,
    notificationRules: obj.notificationRules,
  });

  if (normalized.processes.length === 0) {
    return {
      ok: false,
      error: "В файле нет ни одного корректного процесса автоматизации.",
    };
  }

  return {
    ok: true,
    bundle: {
      kind: AUTOMATION_BUNDLE_KIND,
      version: AUTOMATION_BUNDLE_VERSION,
      exportedAt:
        typeof obj.exportedAt === "string" && obj.exportedAt.trim()
          ? obj.exportedAt
          : new Date().toISOString(),
      meta: normalizeMeta(obj.meta),
      processes: normalized.processes,
      scenarios: normalized.scenarios,
      templates: normalized.templates,
      notificationRules: normalized.notificationRules,
    },
  };
}

type RefResolution = {
  id: string;
  found: boolean;
  remappedByName: boolean;
};

type MapperContext = {
  meta: AutomationBundleMeta;
  entities: Entity[];
  roles: readonly AutomationBundleRoleRef[];
  existingConfig: AutomationConfig;
  processIdMap: Map<string, string>;
  issues: AutomationImportIssue[];
  remappedByNameCount: number;
};

function pushIssue(
  ctx: MapperContext,
  severity: AutomationImportIssueSeverity,
  scope: string,
  message: string,
) {
  const duplicate = ctx.issues.some(
    (item) =>
      item.severity === severity &&
      item.scope === scope &&
      item.message === message,
  );
  if (!duplicate) {
    ctx.issues.push({ severity, scope, message });
  }
}

function resolveEntity(
  ctx: MapperContext,
  sourceEntityId: string,
): { entity: Entity | null; remappedByName: boolean } {
  const id = sourceEntityId.trim();
  if (!id) return { entity: null, remappedByName: false };

  const byId = ctx.entities.find((item) => item.id === id);
  if (byId) return { entity: byId, remappedByName: false };

  const meta = ctx.meta.entities[id];
  if (meta?.systemKey) {
    const bySystemKey = ctx.entities.find(
      (item) => item.systemKey === meta.systemKey,
    );
    if (bySystemKey) {
      ctx.remappedByNameCount += 1;
      return { entity: bySystemKey, remappedByName: true };
    }
  }

  if (meta?.name) {
    const targetName = normalizeLabel(meta.name);
    const matches = ctx.entities.filter(
      (item) => normalizeLabel(getEntityDisplayName(item)) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return { entity: matches[0]!, remappedByName: true };
    }
  }

  return { entity: null, remappedByName: false };
}

function resolveField(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  sourceFieldId: string,
): { field: EntityField | null; remappedByName: boolean } {
  const id = sourceFieldId.trim();
  if (!id || !targetEntity) return { field: null, remappedByName: false };

  const byId = targetEntity.fields.find((item) => item.id === id);
  if (byId) return { field: byId, remappedByName: false };

  const meta = ctx.meta.entities[sourceEntityId]?.fields?.[id];
  if (meta?.name) {
    const targetName = normalizeLabel(meta.name);
    const sameType = targetEntity.fields.filter(
      (item) =>
        item.type === meta.type &&
        normalizeLabel(getEntityFieldDisplayName(item)) === targetName,
    );
    if (sameType.length === 1) {
      ctx.remappedByNameCount += 1;
      return { field: sameType[0]!, remappedByName: true };
    }
    const byName = targetEntity.fields.filter(
      (item) => normalizeLabel(getEntityFieldDisplayName(item)) === targetName,
    );
    if (byName.length === 1) {
      ctx.remappedByNameCount += 1;
      return { field: byName[0]!, remappedByName: true };
    }
  }

  return { field: null, remappedByName: false };
}

function resolveListOption(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceFieldId: string,
  targetField: EntityField | null,
  sourceOptionId: string,
): RefResolution {
  const id = sourceOptionId.trim();
  if (!id || !targetField || targetField.type !== "list") {
    return { id, found: false, remappedByName: false };
  }

  const options = resolveEntityListFieldOptions(targetField, ctx.entities);
  const byId = options.find((item) => item.id === id);
  if (byId) return { id: byId.id, found: true, remappedByName: false };

  const metaOption =
    ctx.meta.entities[sourceEntityId]?.fields?.[sourceFieldId]?.listOptions?.[
      id
    ];
  if (metaOption?.name) {
    const targetName = normalizeLabel(metaOption.name);
    const matches = options.filter(
      (item) => normalizeLabel(item.name) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return { id: matches[0]!.id, found: true, remappedByName: true };
    }
  }

  return { id, found: false, remappedByName: false };
}

function resolveTab(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  sourceTabId: string,
): { tab: EntityTab | null; remappedByName: boolean } {
  const id = sourceTabId.trim();
  if (!id || !targetEntity) return { tab: null, remappedByName: false };

  const byId = targetEntity.tabs.find((item) => item.id === id);
  if (byId) return { tab: byId, remappedByName: false };

  const metaTab = ctx.meta.entities[sourceEntityId]?.tabs?.[id];
  if (metaTab?.name) {
    const targetName = normalizeLabel(metaTab.name);
    const sameKind = targetEntity.tabs.filter(
      (item) =>
        item.kind === metaTab.kind && normalizeLabel(item.name) === targetName,
    );
    if (sameKind.length === 1) {
      ctx.remappedByNameCount += 1;
      return { tab: sameKind[0]!, remappedByName: true };
    }
  }

  return { tab: null, remappedByName: false };
}

function resolveFolder(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceTabId: string,
  targetTab: EntityTab | null,
  sourceFolderId: string,
): RefResolution {
  const id = sourceFolderId.trim();
  if (!id || !targetTab || !isEntityFilesTab(targetTab)) {
    return { id, found: false, remappedByName: false };
  }

  const byId = targetTab.defaultFolders.find((item) => item.id === id);
  if (byId) return { id: byId.id, found: true, remappedByName: false };

  const metaFolder =
    ctx.meta.entities[sourceEntityId]?.tabs?.[sourceTabId]?.defaultFolders?.[
      id
    ];
  if (metaFolder?.name) {
    const targetName = normalizeLabel(metaFolder.name);
    const matches = targetTab.defaultFolders.filter(
      (item) => normalizeLabel(item.name) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return { id: matches[0]!.id, found: true, remappedByName: true };
    }
  }

  return { id, found: false, remappedByName: false };
}

function resolveRole(ctx: MapperContext, sourceRoleId: string): RefResolution {
  const id = sourceRoleId.trim();
  if (!id) return { id, found: false, remappedByName: false };

  const byId = ctx.roles.find((item) => item.id === id);
  if (byId) return { id: byId.id, found: true, remappedByName: false };

  const metaRole = ctx.meta.roles[id];
  if (metaRole?.name) {
    const targetName = normalizeLabel(metaRole.name);
    const matches = ctx.roles.filter(
      (item) => normalizeLabel(item.name) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return { id: matches[0]!.id, found: true, remappedByName: true };
    }
  }

  return { id, found: false, remappedByName: false };
}

function resolveProcessRef(
  ctx: MapperContext,
  sourceProcessId: string,
): {
  processId: string;
  targetEntity: Entity | null;
  sourceEntityId: string;
  found: boolean;
} {
  const id = sourceProcessId.trim();
  if (!id)
    return {
      processId: "",
      targetEntity: null,
      sourceEntityId: "",
      found: false,
    };

  const importedId = ctx.processIdMap.get(id);
  const metaProc = ctx.meta.processes[id];
  if (importedId) {
    const sourceEntityId = metaProc?.entityId ?? "";
    const { entity } = resolveEntity(ctx, sourceEntityId);
    return {
      processId: importedId,
      targetEntity: entity,
      sourceEntityId,
      found: true,
    };
  }

  const byId = ctx.existingConfig.processes.find((item) => item.id === id);
  if (byId) {
    const entity = ctx.entities.find((e) => e.id === byId.entityId) ?? null;
    return {
      processId: byId.id,
      targetEntity: entity,
      sourceEntityId: metaProc?.entityId ?? byId.entityId,
      found: true,
    };
  }

  if (metaProc) {
    const { entity } = resolveEntity(ctx, metaProc.entityId);
    const { field } = resolveField(
      ctx,
      metaProc.entityId,
      entity,
      metaProc.triggerFieldId,
    );
    if (entity && field) {
      const byBinding = ctx.existingConfig.processes.find(
        (item) =>
          item.entityId === entity.id && item.triggerFieldId === field.id,
      );
      if (byBinding) {
        ctx.remappedByNameCount += 1;
        return {
          processId: byBinding.id,
          targetEntity: entity,
          sourceEntityId: metaProc.entityId,
          found: true,
        };
      }
    }
    const targetName = normalizeLabel(metaProc.name);
    const byName = ctx.existingConfig.processes.filter(
      (item) => normalizeLabel(item.name) === targetName,
    );
    if (byName.length === 1) {
      const matched = byName[0]!;
      ctx.remappedByNameCount += 1;
      return {
        processId: matched.id,
        targetEntity:
          ctx.entities.find((e) => e.id === matched.entityId) ?? null,
        sourceEntityId: metaProc.entityId,
        found: true,
      };
    }
  }

  return {
    processId: id,
    targetEntity: null,
    sourceEntityId: metaProc?.entityId ?? "",
    found: false,
  };
}

function fieldLabelHint(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceFieldId: string,
): string {
  const name = ctx.meta.entities[sourceEntityId]?.fields?.[sourceFieldId]?.name;
  return name ? `«${name}» (${sourceFieldId})` : sourceFieldId;
}

function optionLabelHint(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceFieldId: string,
  sourceOptionId: string,
): string {
  const name =
    ctx.meta.entities[sourceEntityId]?.fields?.[sourceFieldId]?.listOptions?.[
      sourceOptionId
    ]?.name;
  return name ? `«${name}» (${sourceOptionId})` : sourceOptionId;
}

function tabLabelHint(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceTabId: string,
): string {
  const name = ctx.meta.entities[sourceEntityId]?.tabs?.[sourceTabId]?.name;
  return name ? `«${name}» (${sourceTabId})` : sourceTabId;
}

function folderLabelHint(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceTabId: string,
  sourceFolderId: string,
): string {
  const name =
    ctx.meta.entities[sourceEntityId]?.tabs?.[sourceTabId]?.defaultFolders?.[
      sourceFolderId
    ]?.name;
  return name ? `«${name}» (${sourceFolderId})` : sourceFolderId;
}

function entityLabelHint(ctx: MapperContext, sourceEntityId: string): string {
  const name = ctx.meta.entities[sourceEntityId]?.name;
  return name ? `«${name}» (${sourceEntityId})` : sourceEntityId;
}

function roleLabelHint(ctx: MapperContext, sourceRoleId: string): string {
  const name = ctx.meta.roles[sourceRoleId]?.name;
  return name ? `«${name}» (${sourceRoleId})` : sourceRoleId;
}

function findEntitySourceIdForTarget(
  ctx: MapperContext,
  targetEntity: Entity | null,
): string {
  if (!targetEntity) return "";
  if (ctx.meta.entities[targetEntity.id]) return targetEntity.id;
  const targetName = normalizeLabel(getEntityDisplayName(targetEntity));
  for (const [sourceId, meta] of Object.entries(ctx.meta.entities)) {
    if (targetEntity.systemKey && meta.systemKey === targetEntity.systemKey) {
      return sourceId;
    }
    if (normalizeLabel(meta.name) === targetName) return sourceId;
  }
  return targetEntity.id;
}

function remapFieldId(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  sourceFieldId: string,
  scope: string,
): { id: string; field: EntityField | null } {
  const trimmed = sourceFieldId.trim();
  if (!trimmed) return { id: "", field: null };
  const resolved = resolveField(ctx, sourceEntityId, targetEntity, trimmed);
  if (resolved.field) {
    return { id: resolved.field.id, field: resolved.field };
  }
  if (targetEntity) {
    pushIssue(
      ctx,
      "warning",
      scope,
      `Поле ${fieldLabelHint(ctx, sourceEntityId, trimmed)} не найдено в сущности «${getEntityDisplayName(targetEntity)}».`,
    );
  }
  return { id: trimmed, field: null };
}

function remapTokenString(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  text: string,
  scope: string,
): string {
  if (!text || !text.includes("{{")) return text;
  return text.replace(TOKEN_RE, (fullMatch, rawInner: string) => {
    const inner = rawInner.trim();
    if (
      !inner ||
      inner === "created" ||
      fullMatch.trim() === AUTOMATION_VALUE_CREATED
    )
      return fullMatch;

    const dotIdx = inner.indexOf(".");
    if (dotIdx === -1) {
      const { id } = remapFieldId(
        ctx,
        sourceEntityId,
        targetEntity,
        inner,
        scope,
      );
      return `{{${id}}}`;
    }

    const leftRaw = inner.slice(0, dotIdx).trim();
    const rightRaw = inner.slice(dotIdx + 1).trim();

    const tabBridgeId = parseAutomationTabPathBridge(leftRaw);
    if (tabBridgeId) {
      const { tab } = resolveTab(
        ctx,
        sourceEntityId,
        targetEntity,
        tabBridgeId,
      );
      const mappedTabId = tab?.id ?? tabBridgeId;
      if (!tab && targetEntity) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Вкладка ${tabLabelHint(ctx, sourceEntityId, tabBridgeId)} не найдена в сущности «${getEntityDisplayName(targetEntity)}».`,
        );
      }
      if (rightRaw === AUTOMATION_PATH_RELATED_RECORD) {
        return `{{${toAutomationTabPathBridge(mappedTabId)}.${rightRaw}}}`;
      }
      const linkedEntity =
        tab && isEntityTabWithLinkedEntity(tab) && tab.linkedEntityId
          ? (ctx.entities.find((e) => e.id === tab.linkedEntityId) ?? null)
          : null;
      const linkedSourceId = findEntitySourceIdForTarget(ctx, linkedEntity);
      const { id: mappedRight } = linkedEntity
        ? remapFieldId(ctx, linkedSourceId, linkedEntity, rightRaw, scope)
        : { id: rightRaw };
      return `{{${toAutomationTabPathBridge(mappedTabId)}.${mappedRight}}}`;
    }

    const atIdx = leftRaw.indexOf("@");
    const relFieldSource =
      atIdx >= 0 ? leftRaw.slice(0, atIdx).trim() : leftRaw;
    const depthSuffix = atIdx >= 0 ? leftRaw.slice(atIdx) : "";
    const depthNum =
      atIdx >= 0 ? Number.parseInt(leftRaw.slice(atIdx + 1), 10) : undefined;

    const { id: mappedRelId, field: relField } = remapFieldId(
      ctx,
      sourceEntityId,
      targetEntity,
      relFieldSource,
      scope,
    );
    if (rightRaw === AUTOMATION_PATH_RELATED_RECORD) {
      return `{{${mappedRelId}${depthSuffix}.${rightRaw}}}`;
    }

    let nextEntityId: string | null = null;
    if (relField) {
      nextEntityId = automationBridgeTargetEntityId(
        relField,
        ctx.entities,
        depthNum,
        targetEntity ?? undefined,
      );
    }
    const nextEntity = nextEntityId
      ? (ctx.entities.find((e) => e.id === nextEntityId) ?? null)
      : null;
    const nextSourceId = findEntitySourceIdForTarget(ctx, nextEntity);
    const { id: mappedRight } = nextEntity
      ? remapFieldId(ctx, nextSourceId, nextEntity, rightRaw, scope)
      : { id: rightRaw };
    return `{{${mappedRelId}${depthSuffix}.${mappedRight}}}`;
  });
}

function remapConditionRule(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  rule: AutomationConditionRule,
  scope: string,
): AutomationConditionRule {
  const filesTabId = parseTabFilesValueKey(rule.fieldId);
  if (filesTabId) {
    const { tab } = resolveTab(ctx, sourceEntityId, targetEntity, filesTabId);
    if (!tab && targetEntity) {
      pushIssue(
        ctx,
        "warning",
        scope,
        `Вкладка файлов ${tabLabelHint(ctx, sourceEntityId, filesTabId)} не найдена в сущности «${getEntityDisplayName(targetEntity)}».`,
      );
    }
    return {
      ...rule,
      fieldId: getEntityTabFilesValueKey(tab?.id ?? filesTabId),
    };
  }

  const { id: mappedFieldId, field } = remapFieldId(
    ctx,
    sourceEntityId,
    targetEntity,
    rule.fieldId,
    scope,
  );
  const next: AutomationConditionRule = {
    ...rule,
    fieldId: mappedFieldId,
  };

  const resolvedListField =
    field?.type === "list"
      ? field
      : field?.type === "lookup" && targetEntity
        ? (() => {
            const source = resolveEntityFieldSource(
              targetEntity,
              field,
              ctx.entities,
            );
            return source?.field.type === "list" ? source.field : null;
          })()
        : null;

  if (resolvedListField && field) {
    if (rule.operator === "fieldTransition" && rule.value) {
      try {
        const parsed = JSON.parse(rule.value) as { from?: string; to?: string };
        const nextTransition: { from?: string; to?: string } = {};
        if (parsed.from) {
          const res = resolveListOption(
            ctx,
            sourceEntityId,
            rule.fieldId,
            resolvedListField,
            parsed.from,
          );
          if (!res.found) {
            pushIssue(
              ctx,
              "warning",
              scope,
              `Вариант списка ${optionLabelHint(ctx, sourceEntityId, rule.fieldId, parsed.from)} не найден в поле «${getEntityFieldDisplayName(field)}».`,
            );
          }
          nextTransition.from = res.id;
        }
        if (parsed.to) {
          const res = resolveListOption(
            ctx,
            sourceEntityId,
            rule.fieldId,
            resolvedListField,
            parsed.to,
          );
          if (!res.found) {
            pushIssue(
              ctx,
              "warning",
              scope,
              `Вариант списка ${optionLabelHint(ctx, sourceEntityId, rule.fieldId, parsed.to)} не найден в поле «${getEntityFieldDisplayName(field)}».`,
            );
          }
          nextTransition.to = res.id;
        }
        next.value = JSON.stringify(nextTransition);
      } catch {
        // Keep raw value if non-JSON
      }
    } else if (rule.value) {
      const res = resolveListOption(
        ctx,
        sourceEntityId,
        rule.fieldId,
        resolvedListField,
        rule.value,
      );
      if (!res.found) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Вариант списка ${optionLabelHint(ctx, sourceEntityId, rule.fieldId, rule.value)} не найден в поле «${getEntityFieldDisplayName(field)}».`,
        );
      }
      next.value = res.id;
    }

    if (rule.values && rule.values.length > 0) {
      next.values = rule.values.map((optId) => {
        const res = resolveListOption(
          ctx,
          sourceEntityId,
          rule.fieldId,
          resolvedListField,
          optId,
        );
        if (!res.found) {
          pushIssue(
            ctx,
            "warning",
            scope,
            `Вариант списка ${optionLabelHint(ctx, sourceEntityId, rule.fieldId, optId)} не найден в поле «${getEntityFieldDisplayName(field)}».`,
          );
        }
        return res.id;
      });
    }
  }

  return next;
}

function remapConditions(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  conditions: AutomationConditions,
  scope: string,
): AutomationConditions {
  const remapNode = (
    node: AutomationConditionNode,
  ): AutomationConditionNode => {
    if (node.kind === "group") {
      return {
        ...node,
        rules: node.rules.map((r) =>
          remapConditionRule(ctx, sourceEntityId, targetEntity, r, scope),
        ),
      };
    }
    return remapConditionRule(ctx, sourceEntityId, targetEntity, node, scope);
  };
  return {
    ...conditions,
    rules: conditions.rules.map(remapNode),
  };
}

function remapAssigneeLeaf(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  resolver: AutomationAssigneeLeafResolver,
  scope: string,
): AutomationAssigneeLeafResolver {
  switch (resolver.type) {
    case "field":
    case "relationFieldFanOut": {
      const { id } = remapFieldId(
        ctx,
        sourceEntityId,
        targetEntity,
        resolver.fieldId,
        scope,
      );
      return { ...resolver, fieldId: id };
    }
    case "role": {
      const res = resolveRole(ctx, resolver.roleId);
      if (!res.found) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Роль ${roleLabelHint(ctx, resolver.roleId)} не найдена на целевом стенде.`,
        );
      }
      return { ...resolver, roleId: res.id };
    }
    case "fixedUsers": {
      if (resolver.userIds.length > 0) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Используются конкретные пользователи (${resolver.userIds.length} ID) — проверьте, что эти ID совпадают на целевом стенде.`,
        );
      }
      return { ...resolver, userIds: [...resolver.userIds] };
    }
    case "relatedField": {
      let currentSourceEntityId = sourceEntityId;
      let currentEntity: Entity | null = targetEntity;
      let nextLinkedChild = resolver.linkedChild;

      if (resolver.linkedChild) {
        const { tab } = resolveTab(
          ctx,
          sourceEntityId,
          targetEntity,
          resolver.linkedChild.tabId,
        );
        if (!tab && targetEntity) {
          pushIssue(
            ctx,
            "warning",
            scope,
            `Связанная вкладка ${tabLabelHint(ctx, sourceEntityId, resolver.linkedChild.tabId)} не найдена.`,
          );
        }
        const { entity: childEntity } = resolveEntity(
          ctx,
          resolver.linkedChild.entityId,
        );
        if (!childEntity) {
          pushIssue(
            ctx,
            "warning",
            scope,
            `Связанная сущность ${entityLabelHint(ctx, resolver.linkedChild.entityId)} не найдена.`,
          );
        }
        const { id: mappedParentFieldId } = remapFieldId(
          ctx,
          resolver.linkedChild.entityId,
          childEntity,
          resolver.linkedChild.parentFieldId,
          scope,
        );
        nextLinkedChild = {
          tabId: tab?.id ?? resolver.linkedChild.tabId,
          entityId: childEntity?.id ?? resolver.linkedChild.entityId,
          parentFieldId: mappedParentFieldId,
        };
        currentSourceEntityId = resolver.linkedChild.entityId;
        currentEntity = childEntity;
      }

      const advanceHop = (hopFieldId: string, depth?: number): string => {
        const { id: mappedHopId, field } = remapFieldId(
          ctx,
          currentSourceEntityId,
          currentEntity,
          hopFieldId,
          scope,
        );
        if (field) {
          const nextEntityId = automationBridgeTargetEntityId(
            field,
            ctx.entities,
            depth,
            currentEntity ?? undefined,
          );
          currentEntity = nextEntityId
            ? (ctx.entities.find((e) => e.id === nextEntityId) ?? null)
            : null;
          currentSourceEntityId = findEntitySourceIdForTarget(
            ctx,
            currentEntity,
          );
        } else {
          currentEntity = null;
        }
        return mappedHopId;
      };

      const mappedRelationFieldId = resolver.relationFieldId
        ? advanceHop(
            resolver.relationFieldId,
            resolver.relationGroupsDepths?.[0],
          )
        : "";
      const mappedVia = resolver.via?.map((viaId, idx) =>
        advanceHop(viaId, resolver.relationGroupsDepths?.[idx + 1]),
      );
      const { id: mappedLeafFieldId } = remapFieldId(
        ctx,
        currentSourceEntityId,
        currentEntity,
        resolver.fieldId,
        scope,
      );

      return {
        ...resolver,
        ...(nextLinkedChild ? { linkedChild: nextLinkedChild } : {}),
        relationFieldId: mappedRelationFieldId,
        ...(mappedVia && mappedVia.length > 0 ? { via: mappedVia } : {}),
        fieldId: mappedLeafFieldId,
      };
    }
    default:
      return resolver;
  }
}

function remapAssignee(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  resolver: AutomationAssigneeResolver,
  scope: string,
): AutomationAssigneeResolver {
  if (resolver.type !== "conditional") {
    return remapAssigneeLeaf(
      ctx,
      sourceEntityId,
      targetEntity,
      resolver,
      scope,
    );
  }
  return {
    ...resolver,
    branches: resolver.branches.map((branch) => ({
      ...branch,
      conditions: remapConditions(
        ctx,
        sourceEntityId,
        targetEntity,
        branch.conditions,
        scope,
      ),
      resolver: remapAssigneeLeaf(
        ctx,
        sourceEntityId,
        targetEntity,
        branch.resolver,
        scope,
      ),
    })),
    elseResolver: remapAssigneeLeaf(
      ctx,
      sourceEntityId,
      targetEntity,
      resolver.elseResolver,
      scope,
    ),
  };
}

function remapAskRelatedField(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  item: AutomationAskRelatedField,
  scope: string,
): AutomationAskRelatedField {
  if (item.linkedTabId) {
    const { tab } = resolveTab(
      ctx,
      sourceEntityId,
      targetEntity,
      item.linkedTabId,
    );
    if (!tab && targetEntity) {
      pushIssue(
        ctx,
        "warning",
        scope,
        `Связанная вкладка ${tabLabelHint(ctx, sourceEntityId, item.linkedTabId)} не найдена.`,
      );
    }
    const linkedEntity =
      tab && isEntityTabWithLinkedEntity(tab) && tab.linkedEntityId
        ? (ctx.entities.find((e) => e.id === tab.linkedEntityId) ?? null)
        : null;
    const linkedSourceId = findEntitySourceIdForTarget(ctx, linkedEntity);
    const { id: mappedFieldId } = linkedEntity
      ? remapFieldId(ctx, linkedSourceId, linkedEntity, item.fieldId, scope)
      : { id: item.fieldId };
    return {
      ...item,
      linkedTabId: tab?.id ?? item.linkedTabId,
      fieldId: mappedFieldId,
    };
  }

  const { id: mappedRelId, field: relField } = remapFieldId(
    ctx,
    sourceEntityId,
    targetEntity,
    item.relationFieldId,
    scope,
  );
  const relTargetId = relField ? getEntityRelationTargetId(relField) : null;
  const relTarget = relTargetId
    ? (ctx.entities.find((e) => e.id === relTargetId) ?? null)
    : null;
  const relSourceId = findEntitySourceIdForTarget(ctx, relTarget);
  const { id: mappedFieldId } = relTarget
    ? remapFieldId(ctx, relSourceId, relTarget, item.fieldId, scope)
    : { id: item.fieldId };
  return {
    ...item,
    relationFieldId: mappedRelId,
    fieldId: mappedFieldId,
  };
}

function remapViewEntityField(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  item: AutomationViewEntityField,
  scope: string,
): AutomationViewEntityField {
  const { entity: viewedEntity } = resolveEntity(ctx, item.entityId);
  if (!viewedEntity) {
    pushIssue(
      ctx,
      "warning",
      scope,
      `Сущность ${entityLabelHint(ctx, item.entityId)} для просмотра поля не найдена.`,
    );
  }
  const { id: mappedFieldId } = remapFieldId(
    ctx,
    item.entityId,
    viewedEntity,
    item.fieldId,
    scope,
  );
  return {
    ...item,
    entityId: viewedEntity?.id ?? item.entityId,
    fieldId: mappedFieldId,
    matches: item.matches.map((match) => ({
      entityFieldId: remapFieldId(
        ctx,
        item.entityId,
        viewedEntity,
        match.entityFieldId,
        scope,
      ).id,
      triggerFieldId: remapFieldId(
        ctx,
        sourceEntityId,
        targetEntity,
        match.triggerFieldId,
        scope,
      ).id,
    })),
  };
}

function remapFieldValueOrToken(
  ctx: MapperContext,
  triggerSourceEntityId: string,
  triggerEntity: Entity | null,
  destSourceEntityId: string,
  destSourceFieldId: string,
  destField: EntityField | null,
  rawValue: string,
  scope: string,
): string {
  if (!rawValue) return rawValue;
  const trimmed = rawValue.trim();
  if (DYNAMIC_VALUE_TOKENS.has(trimmed)) return rawValue;
  if (rawValue.includes("{{")) {
    return remapTokenString(
      ctx,
      triggerSourceEntityId,
      triggerEntity,
      rawValue,
      scope,
    );
  }
  if (destField?.type === "list") {
    const res = resolveListOption(
      ctx,
      destSourceEntityId,
      destSourceFieldId,
      destField,
      trimmed,
    );
    if (!res.found) {
      pushIssue(
        ctx,
        "warning",
        scope,
        `Вариант списка ${optionLabelHint(ctx, destSourceEntityId, destSourceFieldId, trimmed)} не найден в поле «${getEntityFieldDisplayName(destField)}».`,
      );
    }
    return res.id;
  }
  return rawValue;
}

function remapMappings(
  ctx: MapperContext,
  triggerSourceEntityId: string,
  triggerEntity: Entity | null,
  destSourceEntityId: string,
  destEntity: Entity | null,
  mappings: readonly AutomationFieldMapping[],
  scope: string,
): AutomationFieldMapping[] {
  return mappings.map((mapping) => {
    const { id: mappedTargetId, field: targetField } = remapFieldId(
      ctx,
      destSourceEntityId,
      destEntity,
      mapping.targetFieldId,
      scope,
    );
    const mappedSource = remapFieldValueOrToken(
      ctx,
      triggerSourceEntityId,
      triggerEntity,
      destSourceEntityId,
      mapping.targetFieldId,
      targetField,
      mapping.source,
      scope,
    );
    return {
      targetFieldId: mappedTargetId,
      source: mappedSource,
    };
  });
}

function remapFieldAskOptions(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  options: AutomationOutcomeFieldAccess["fieldAskOptions"] | undefined,
  scope: string,
): AutomationOutcomeFieldAccess["fieldAskOptions"] {
  if (!options) return {};
  const next: AutomationOutcomeFieldAccess["fieldAskOptions"] = {};
  for (const [fieldId, opt] of Object.entries(options)) {
    const { id } = remapFieldId(
      ctx,
      sourceEntityId,
      targetEntity,
      fieldId,
      scope,
    );
    next[id] = { ...opt };
  }
  return next;
}

function remapNestedCreate(
  ctx: MapperContext,
  triggerSourceEntityId: string,
  triggerEntity: Entity | null,
  nested: AutomationCreateNestedSpec,
  scope: string,
): AutomationCreateNestedSpec {
  const { entity: nestedEntity } = resolveEntity(ctx, nested.entityId);
  if (!nestedEntity) {
    pushIssue(
      ctx,
      "warning",
      scope,
      `Вложенная сущность ${entityLabelHint(ctx, nested.entityId)} не найдена.`,
    );
  }
  const askFieldIds = nested.askFieldIds.map(
    (id) => remapFieldId(ctx, nested.entityId, nestedEntity, id, scope).id,
  );
  const askRequiredFieldIds = nested.askRequiredFieldIds?.map(
    (id) => remapFieldId(ctx, nested.entityId, nestedEntity, id, scope).id,
  );
  const fieldAskOptions = nested.fieldAskOptions
    ? remapFieldAskOptions(
        ctx,
        nested.entityId,
        nestedEntity,
        nested.fieldAskOptions,
        scope,
      )
    : undefined;
  const mappings = nested.mappings
    ? remapMappings(
        ctx,
        triggerSourceEntityId,
        triggerEntity,
        nested.entityId,
        nestedEntity,
        nested.mappings,
        scope,
      )
    : undefined;
  return {
    ...nested,
    entityId: nestedEntity?.id ?? nested.entityId,
    askFieldIds,
    ...(askRequiredFieldIds ? { askRequiredFieldIds } : {}),
    ...(fieldAskOptions && Object.keys(fieldAskOptions).length > 0
      ? { fieldAskOptions }
      : {}),
    ...(mappings ? { mappings } : {}),
  };
}

function remapAction(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  action: AutomationAction,
  templateIdMap: Map<string, string>,
  scope: string,
): AutomationAction {
  switch (action.kind) {
    case "noop":
      return { ...action };
    case "setField": {
      const { id, field } = remapFieldId(
        ctx,
        sourceEntityId,
        targetEntity,
        action.fieldId,
        scope,
      );
      return {
        ...action,
        fieldId: id,
        value: remapFieldValueOrToken(
          ctx,
          sourceEntityId,
          targetEntity,
          sourceEntityId,
          action.fieldId,
          field,
          action.value,
          scope,
        ),
      };
    }
    case "setFieldPrevious": {
      const { id } = remapFieldId(
        ctx,
        sourceEntityId,
        targetEntity,
        action.fieldId,
        scope,
      );
      return { ...action, fieldId: id };
    }
    case "viewField":
      return {
        ...action,
        fieldIds: action.fieldIds.map(
          (id) => remapFieldId(ctx, sourceEntityId, targetEntity, id, scope).id,
        ),
        ...(action.relatedFields
          ? {
              relatedFields: action.relatedFields.map((item) =>
                remapAskRelatedField(
                  ctx,
                  sourceEntityId,
                  targetEntity,
                  item,
                  scope,
                ),
              ),
            }
          : {}),
        ...(action.entityFields
          ? {
              entityFields: action.entityFields.map((item) =>
                remapViewEntityField(
                  ctx,
                  sourceEntityId,
                  targetEntity,
                  item,
                  scope,
                ),
              ),
            }
          : {}),
      };
    case "viewTabs": {
      const tabMap = new Map<string, EntityTab | null>();
      const tabIds = action.tabIds.map((srcTabId) => {
        const { tab } = resolveTab(ctx, sourceEntityId, targetEntity, srcTabId);
        if (!tab && targetEntity) {
          pushIssue(
            ctx,
            "warning",
            scope,
            `Вкладка ${tabLabelHint(ctx, sourceEntityId, srcTabId)} не найдена.`,
          );
        }
        tabMap.set(srcTabId, tab);
        return tab?.id ?? srcTabId;
      });
      const filesTabEntryIds: Record<string, string[]> = {};
      for (const [srcTabId, folderIds] of Object.entries(
        action.filesTabEntryIds ?? {},
      )) {
        const tab = tabMap.get(srcTabId) ?? null;
        const mappedTabId = tab?.id ?? srcTabId;
        filesTabEntryIds[mappedTabId] = folderIds.map((folderId) => {
          const res = resolveFolder(
            ctx,
            sourceEntityId,
            srcTabId,
            tab,
            folderId,
          );
          if (!res.found && tab) {
            pushIssue(
              ctx,
              "warning",
              scope,
              `Папка ${folderLabelHint(ctx, sourceEntityId, srcTabId, folderId)} не найдена во вкладке «${tab.name}».`,
            );
          }
          return res.id;
        });
      }
      return {
        ...action,
        tabIds,
        ...(Object.keys(filesTabEntryIds).length > 0
          ? { filesTabEntryIds }
          : {}),
      };
    }
    case "createRecord": {
      const { entity: createdEntity } = resolveEntity(ctx, action.entityId);
      if (!createdEntity) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Сущность ${entityLabelHint(ctx, action.entityId)} для создания записи не найдена.`,
        );
      }
      const linkBackFieldId = action.linkBackFieldId
        ? remapFieldId(
            ctx,
            sourceEntityId,
            targetEntity,
            action.linkBackFieldId,
            scope,
          ).id
        : undefined;
      const mappings = remapMappings(
        ctx,
        sourceEntityId,
        targetEntity,
        action.entityId,
        createdEntity,
        action.mappings,
        scope,
      );
      const askFieldIds = action.askFieldIds?.map(
        (id) => remapFieldId(ctx, action.entityId, createdEntity, id, scope).id,
      );
      const askRequiredFieldIds = action.askRequiredFieldIds?.map(
        (id) => remapFieldId(ctx, action.entityId, createdEntity, id, scope).id,
      );
      const fieldAskOptions = action.fieldAskOptions
        ? remapFieldAskOptions(
            ctx,
            action.entityId,
            createdEntity,
            action.fieldAskOptions,
            scope,
          )
        : undefined;
      const parentFromRelated = action.parentFromRelated?.map((item) => {
        if (item.linkedTabId) {
          const { tab } = resolveTab(
            ctx,
            sourceEntityId,
            targetEntity,
            item.linkedTabId,
          );
          if (!tab && targetEntity) {
            pushIssue(
              ctx,
              "warning",
              scope,
              `Связанная вкладка ${tabLabelHint(ctx, sourceEntityId, item.linkedTabId)} не найдена.`,
            );
          }
          return { linkedTabId: tab?.id ?? item.linkedTabId };
        }
        if (item.relationFieldId) {
          return {
            relationFieldId: remapFieldId(
              ctx,
              sourceEntityId,
              targetEntity,
              item.relationFieldId,
              scope,
            ).id,
          };
        }
        return item;
      });
      const nestedCreates = action.nestedCreates?.map((nested) =>
        remapNestedCreate(ctx, sourceEntityId, targetEntity, nested, scope),
      );
      return {
        ...action,
        entityId: createdEntity?.id ?? action.entityId,
        mappings,
        ...(linkBackFieldId ? { linkBackFieldId } : {}),
        ...(askFieldIds ? { askFieldIds } : {}),
        ...(askRequiredFieldIds ? { askRequiredFieldIds } : {}),
        ...(fieldAskOptions && Object.keys(fieldAskOptions).length > 0
          ? { fieldAskOptions }
          : {}),
        ...(parentFromRelated ? { parentFromRelated } : {}),
        ...(nestedCreates ? { nestedCreates } : {}),
      };
    }
    case "updateRecords": {
      const { entity: updatedEntity } = resolveEntity(ctx, action.entityId);
      if (!updatedEntity) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Сущность ${entityLabelHint(ctx, action.entityId)} для обновления записей не найдена.`,
        );
      }
      const linkFieldId =
        action.linkMode === "backRelation"
          ? remapFieldId(
              ctx,
              action.entityId,
              updatedEntity,
              action.linkFieldId,
              scope,
            ).id
          : remapFieldId(
              ctx,
              sourceEntityId,
              targetEntity,
              action.linkFieldId,
              scope,
            ).id;
      return {
        ...action,
        entityId: updatedEntity?.id ?? action.entityId,
        linkFieldId,
        mappings: remapMappings(
          ctx,
          sourceEntityId,
          targetEntity,
          action.entityId,
          updatedEntity,
          action.mappings,
          scope,
        ),
      };
    }
    case "copyFields": {
      let destEntity: Entity | null = targetEntity;
      let destSourceEntityId = sourceEntityId;
      let mappedTargetRel = action.targetRelationFieldId;
      if (action.targetRelationFieldId !== "self") {
        const { id, field } = remapFieldId(
          ctx,
          sourceEntityId,
          targetEntity,
          action.targetRelationFieldId,
          scope,
        );
        mappedTargetRel = id;
        const relTargetId = field ? getEntityRelationTargetId(field) : null;
        destEntity = relTargetId
          ? (ctx.entities.find((e) => e.id === relTargetId) ?? null)
          : null;
        destSourceEntityId = findEntitySourceIdForTarget(ctx, destEntity);
      }
      return {
        ...action,
        targetRelationFieldId: mappedTargetRel,
        mappings: remapMappings(
          ctx,
          sourceEntityId,
          targetEntity,
          destSourceEntityId,
          destEntity,
          action.mappings,
          scope,
        ),
      };
    }
    case "setRelation":
    case "addRelation": {
      const { id } = remapFieldId(
        ctx,
        sourceEntityId,
        targetEntity,
        action.fieldId,
        scope,
      );
      return {
        ...action,
        fieldId: id,
        value: remapTokenString(
          ctx,
          sourceEntityId,
          targetEntity,
          action.value,
          scope,
        ),
      };
    }
    case "startProcess": {
      const procRef = resolveProcessRef(ctx, action.processId);
      if (!procRef.found) {
        const procName = ctx.meta.processes[action.processId]?.name;
        pushIssue(
          ctx,
          "warning",
          scope,
          `Целевой процесс ${procName ? `«${procName}»` : action.processId} для действия «Запустить процесс» не найден.`,
        );
      }
      const targetRelationFieldId =
        action.targetRelationFieldId === "self"
          ? "self"
          : remapFieldId(
              ctx,
              sourceEntityId,
              targetEntity,
              action.targetRelationFieldId,
              scope,
            ).id;
      let enterFieldId = action.enterFieldId;
      let enterOptionId = action.enterOptionId;
      if (action.enterFieldId) {
        const resolvedEnterField = remapFieldId(
          ctx,
          procRef.sourceEntityId,
          procRef.targetEntity,
          action.enterFieldId,
          scope,
        );
        enterFieldId = resolvedEnterField.id;
        if (action.enterOptionId && resolvedEnterField.field) {
          const optRes = resolveListOption(
            ctx,
            procRef.sourceEntityId,
            action.enterFieldId,
            resolvedEnterField.field,
            action.enterOptionId,
          );
          if (!optRes.found) {
            pushIssue(
              ctx,
              "warning",
              scope,
              `Стадия ${optionLabelHint(ctx, procRef.sourceEntityId, action.enterFieldId, action.enterOptionId)} не найдена в поле «${getEntityFieldDisplayName(resolvedEnterField.field)}».`,
            );
          }
          enterOptionId = optRes.id;
        }
      }
      return {
        ...action,
        processId: procRef.processId,
        targetRelationFieldId,
        ...(enterFieldId ? { enterFieldId } : {}),
        ...(enterOptionId ? { enterOptionId } : {}),
      };
    }
    case "spawnTasks":
    case "cancelTasks":
      return {
        ...action,
        templateIds: (action.templateIds ?? []).map(
          (id) => templateIdMap.get(id) ?? id,
        ),
      };
    case "notify":
      return {
        ...action,
        message: remapTokenString(
          ctx,
          sourceEntityId,
          targetEntity,
          action.message,
          scope,
        ),
        recipient: remapAssignee(
          ctx,
          sourceEntityId,
          targetEntity,
          action.recipient,
          scope,
        ),
      };
    case "requireFields":
      return {
        ...action,
        fieldIds: action.fieldIds.map(
          (id) => remapFieldId(ctx, sourceEntityId, targetEntity, id, scope).id,
        ),
      };
    case "attachToFolder":
      return {
        ...action,
        fileFieldId: remapFieldId(
          ctx,
          sourceEntityId,
          targetEntity,
          action.fileFieldId,
          scope,
        ).id,
      };
  }
}

function remapFieldAccess(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  access: AutomationOutcomeFieldAccess,
  scope: string,
): AutomationOutcomeFieldAccess {
  const mapFieldList = (ids: readonly string[]) =>
    ids.map(
      (id) => remapFieldId(ctx, sourceEntityId, targetEntity, id, scope).id,
    );

  return {
    ...access,
    visibleFieldIds: mapFieldList(access.visibleFieldIds),
    requiredFieldIds: mapFieldList(access.requiredFieldIds),
    commentFieldIds: mapFieldList(access.commentFieldIds),
    recordFieldIds: mapFieldList(access.recordFieldIds),
    reasonFieldId: access.reasonFieldId
      ? remapFieldId(
          ctx,
          sourceEntityId,
          targetEntity,
          access.reasonFieldId,
          scope,
        ).id
      : null,
    fieldAskOptions: remapFieldAskOptions(
      ctx,
      sourceEntityId,
      targetEntity,
      access.fieldAskOptions,
      scope,
    ),
    relatedVisibleFields: access.relatedVisibleFields.map((item) =>
      remapAskRelatedField(ctx, sourceEntityId, targetEntity, item, scope),
    ),
    relatedRequiredIds: [...access.relatedRequiredIds],
    relatedCommentIds: [...access.relatedCommentIds],
    relatedRecordIds: [...access.relatedRecordIds],
  };
}

function remapMaterials(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  materials: readonly string[],
  scope: string,
): string[] {
  const list = [...materials];
  const target = getAutomationUploadTarget(list);
  if (!target) return list;

  const { tab } = resolveTab(
    ctx,
    sourceEntityId,
    targetEntity,
    target.filesTabId,
  );
  if (!tab && targetEntity) {
    pushIssue(
      ctx,
      "warning",
      scope,
      `Вкладка файлов ${tabLabelHint(ctx, sourceEntityId, target.filesTabId)} для вложения не найдена.`,
    );
  }
  let mappedFolder = "";
  if (target.folderId) {
    const folderRes = resolveFolder(
      ctx,
      sourceEntityId,
      target.filesTabId,
      tab,
      target.folderId,
    );
    if (!folderRes.found && tab) {
      pushIssue(
        ctx,
        "warning",
        scope,
        `Папка ${folderLabelHint(ctx, sourceEntityId, target.filesTabId, target.folderId)} не найдена во вкладке «${tab.name}».`,
      );
    }
    mappedFolder = folderRes.id;
  }

  const encoded = setAutomationUploadTarget([], {
    filesTabId: tab?.id ?? target.filesTabId,
    folderId: mappedFolder,
    required: target.required,
  })[0];
  if (!encoded) return list;

  // Replace uploadTarget token in place so array ordering (e.g. alongside
  // requireTimeTracking) does not drift and cause false update diffs.
  let replaced = false;
  const result: string[] = [];
  for (const item of list) {
    if (item.startsWith(AUTOMATION_UPLOAD_TARGET_PREFIX)) {
      if (!replaced) {
        result.push(encoded);
        replaced = true;
      }
    } else {
      result.push(item);
    }
  }
  if (!replaced) result.push(encoded);
  return result;
}

function remapOutcome(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  outcome: AutomationOutcome,
  templateIdMap: Map<string, string>,
  scope: string,
): AutomationOutcome {
  return {
    ...outcome,
    conditions: remapConditions(
      ctx,
      sourceEntityId,
      targetEntity,
      outcome.conditions,
      scope,
    ),
    fieldAccess: remapFieldAccess(
      ctx,
      sourceEntityId,
      targetEntity,
      outcome.fieldAccess,
      scope,
    ),
    actions: outcome.actions.map((action) =>
      remapAction(
        ctx,
        sourceEntityId,
        targetEntity,
        action,
        templateIdMap,
        scope,
      ),
    ),
  };
}

function remapStageOption(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceTriggerFieldId: string,
  targetTriggerField: EntityField | null,
  sourceOptionId: string,
  scope: string,
): string {
  const trimmed = sourceOptionId.trim();
  if (!trimmed) return "";
  const res = resolveListOption(
    ctx,
    sourceEntityId,
    sourceTriggerFieldId,
    targetTriggerField,
    trimmed,
  );
  if (!res.found && targetTriggerField) {
    pushIssue(
      ctx,
      "warning",
      scope,
      `Стадия ${optionLabelHint(ctx, sourceEntityId, sourceTriggerFieldId, trimmed)} не найдена в поле «${getEntityFieldDisplayName(targetTriggerField)}».`,
    );
  }
  return res.id;
}

function remapStageTransitions(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceTriggerFieldId: string,
  targetEntity: Entity | null,
  targetTriggerField: EntityField | null,
  transitions: readonly AutomationStageTransition[],
  scope: string,
): AutomationStageTransition[] {
  return transitions.map((transition) => ({
    ...transition,
    fromOptionId: remapStageOption(
      ctx,
      sourceEntityId,
      sourceTriggerFieldId,
      targetTriggerField,
      transition.fromOptionId,
      scope,
    ),
    elseOptionId: transition.elseOptionId
      ? remapStageOption(
          ctx,
          sourceEntityId,
          sourceTriggerFieldId,
          targetTriggerField,
          transition.elseOptionId,
          scope,
        )
      : "",
    branches: transition.branches.map((branch) => ({
      ...branch,
      toOptionId: remapStageOption(
        ctx,
        sourceEntityId,
        sourceTriggerFieldId,
        targetTriggerField,
        branch.toOptionId,
        scope,
      ),
      conditions: remapConditions(
        ctx,
        sourceEntityId,
        targetEntity,
        branch.conditions,
        scope,
      ),
    })),
  }));
}

function remapStageTaskRelease(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceTriggerFieldId: string,
  targetTriggerField: EntityField | null,
  map: AutomationStageTaskReleaseMap,
  scope: string,
): AutomationStageTaskReleaseMap {
  const next: AutomationStageTaskReleaseMap = {};
  for (const [optId, mode] of Object.entries(map)) {
    const mapped = remapStageOption(
      ctx,
      sourceEntityId,
      sourceTriggerFieldId,
      targetTriggerField,
      optId,
      scope,
    );
    if (mapped) next[mapped] = mode;
  }
  return next;
}

function remapCanvasLayout(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceTriggerFieldId: string,
  targetTriggerField: EntityField | null,
  layout: AutomationCanvasLayout,
  templateIdMap: Map<string, string>,
): AutomationCanvasLayout {
  const mapStageQuiet = (optId: string) =>
    resolveListOption(
      ctx,
      sourceEntityId,
      sourceTriggerFieldId,
      targetTriggerField,
      optId,
    ).id;

  const positions: AutomationCanvasLayout["positions"] = {};
  for (const [nodeId, pos] of Object.entries(layout.positions)) {
    const prefix = CANVAS_STAGE_NODE_PREFIXES.find((p) => nodeId.startsWith(p));
    if (prefix) {
      const stageId = nodeId.slice(prefix.length);
      positions[`${prefix}${mapStageQuiet(stageId)}`] = { ...pos };
    } else {
      positions[templateIdMap.get(nodeId) ?? nodeId] = { ...pos };
    }
  }

  return {
    positions,
    collapsedStageIds: layout.collapsedStageIds.map(mapStageQuiet),
    hiddenStageLinkKeys: [...layout.hiddenStageLinkKeys],
  };
}

function stripScenarioTimestamps(scenario: AutomationScenario) {
  const rest = { ...scenario, createdAt: "", updatedAt: "" };
  return rest;
}

function canonicalizeForCompare(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForCompare);
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      sorted[k] = canonicalizeForCompare(v);
    }
    return sorted;
  }
  return value;
}

function equalWithoutVolatile(a: unknown, b: unknown): boolean {
  return (
    JSON.stringify(canonicalizeForCompare(a)) ===
    JSON.stringify(canonicalizeForCompare(b))
  );
}

function createProbeContext(ctx: MapperContext): MapperContext {
  return {
    meta: ctx.meta,
    entities: ctx.entities,
    roles: ctx.roles,
    existingConfig: ctx.existingConfig,
    processIdMap: ctx.processIdMap,
    issues: [],
    remappedByNameCount: 0,
  };
}

/**
 * Plan importing a parsed bundle into the current stand:
 * resolves cross-stand IDs (ID first, then name fallback), collects validation
 * errors/warnings, and computes an exact per-process / scenario / template diff.
 */
export function planAutomationImport(input: {
  bundle: AutomationExportBundle;
  existingConfig: AutomationConfig;
  entities: Entity[];
  roles: readonly AutomationBundleRoleRef[];
  /**
   * Optional subset of source process IDs that will actually be imported.
   * Excluded processes are omitted from cross-process `startProcess` remapping.
   */
  includedSourceProcessIds?: ReadonlySet<string>;
}): AutomationImportPlan {
  const { bundle, existingConfig, entities, roles, includedSourceProcessIds } =
    input;

  // Pass 1: determine target process IDs for all processes in the bundle so
  // cross-process `startProcess` actions can remap cleanly without colliding
  // when multiple processes share the same (entityId, triggerFieldId) pair.
  const processIdMap = new Map<string, string>();
  const matchedExistingProcessBySource = new Map<
    string,
    AutomationProcess | null
  >();
  const targetProcessIdBySource = new Map<string, string>();
  const usedExistingProcessIds = new Set<string>();

  type ResolvedProcProbe = {
    srcProc: AutomationProcess;
    targetEntity: Entity | null;
    targetTriggerField: EntityField | null;
    valid: boolean;
  };
  const probes: ResolvedProcProbe[] = [];

  for (const srcProc of bundle.processes) {
    const probeCtx: MapperContext = {
      meta: bundle.meta,
      entities,
      roles,
      existingConfig,
      processIdMap,
      issues: [],
      remappedByNameCount: 0,
    };
    const { entity: targetEntity } = resolveEntity(probeCtx, srcProc.entityId);
    const { field: targetTriggerField } = resolveField(
      probeCtx,
      srcProc.entityId,
      targetEntity,
      srcProc.triggerFieldId,
    );
    const valid = Boolean(targetEntity && targetTriggerField?.type === "list");
    probes.push({ srcProc, targetEntity, targetTriggerField, valid });

    const exact =
      existingConfig.processes.find(
        (item) =>
          !usedExistingProcessIds.has(item.id) && item.id === srcProc.id,
      ) ?? null;
    if (exact) {
      usedExistingProcessIds.add(exact.id);
      matchedExistingProcessBySource.set(srcProc.id, exact);
    }
  }

  for (const { srcProc, targetEntity, targetTriggerField, valid } of probes) {
    let existingMatch = matchedExistingProcessBySource.get(srcProc.id) ?? null;
    if (!existingMatch && targetEntity && targetTriggerField) {
      const candidates = existingConfig.processes.filter(
        (item) =>
          !usedExistingProcessIds.has(item.id) &&
          item.entityId === targetEntity.id &&
          item.triggerFieldId === targetTriggerField.id,
      );
      const srcName = normalizeLabel(srcProc.name);
      existingMatch =
        candidates.find(
          (item) =>
            item.enabled === srcProc.enabled &&
            normalizeLabel(item.name) === srcName,
        ) ??
        candidates.find((item) => item.enabled === srcProc.enabled) ??
        candidates.find((item) => item.enabled) ??
        candidates[0] ??
        null;
      if (existingMatch) {
        usedExistingProcessIds.add(existingMatch.id);
      }
    }

    matchedExistingProcessBySource.set(srcProc.id, existingMatch);
    const targetId = existingMatch
      ? existingMatch.id
      : existingConfig.processes.some((item) => item.id === srcProc.id)
        ? createAutomationProcessId()
        : srcProc.id;
    targetProcessIdBySource.set(srcProc.id, targetId);

    const included =
      !includedSourceProcessIds || includedSourceProcessIds.has(srcProc.id);
    if (valid && included) {
      processIdMap.set(srcProc.id, targetId);
    }
  }

  const processPlans: AutomationImportProcessPlan[] = [];
  const now = new Date().toISOString();

  for (const srcProc of bundle.processes) {
    const ctx: MapperContext = {
      meta: bundle.meta,
      entities,
      roles,
      existingConfig,
      processIdMap,
      issues: [],
      remappedByNameCount: 0,
    };

    const procScope = `Процесс «${srcProc.name}»`;
    const { entity: targetEntity } = resolveEntity(ctx, srcProc.entityId);
    if (!targetEntity) {
      pushIssue(
        ctx,
        "error",
        procScope,
        `Сущность ${entityLabelHint(ctx, srcProc.entityId)} не найдена на этом стенде.`,
      );
    }

    const { field: targetTriggerField } = resolveField(
      ctx,
      srcProc.entityId,
      targetEntity,
      srcProc.triggerFieldId,
    );
    if (targetEntity && !targetTriggerField) {
      pushIssue(
        ctx,
        "error",
        procScope,
        `Поле стадии ${fieldLabelHint(ctx, srcProc.entityId, srcProc.triggerFieldId)} не найдено в сущности «${getEntityDisplayName(targetEntity)}».`,
      );
    } else if (targetTriggerField && targetTriggerField.type !== "list") {
      pushIssue(
        ctx,
        "error",
        procScope,
        `Поле «${getEntityFieldDisplayName(targetTriggerField)}» имеет тип «${targetTriggerField.type}», а для процесса нужно поле типа «Список».`,
      );
    }

    const existingProcess =
      matchedExistingProcessBySource.get(srcProc.id) ?? null;
    const targetProcessId =
      targetProcessIdBySource.get(srcProc.id) ?? srcProc.id;

    const mappedProcess: AutomationProcess = {
      ...structuredClone(srcProc),
      id: targetProcessId,
      entityId: targetEntity?.id ?? srcProc.entityId,
      triggerFieldId: targetTriggerField?.id ?? srcProc.triggerFieldId,
    };

    const existingScenarios = existingProcess
      ? existingConfig.scenarios.filter(
          (item) => item.processId === existingProcess.id,
        )
      : [];
    const srcScenarios = bundle.scenarios.filter(
      (item) => item.processId === srcProc.id,
    );

    const mappedScenarios: AutomationScenario[] = [];
    const mappedTemplates: AutomationTaskTemplate[] = [];
    const mappedRules: AutomationNotificationRule[] = [];
    const removedTemplateIds: string[] = [];
    const removedRuleIds: string[] = [];
    const scenarioDiffs: AutomationImportScenarioDiff[] = [];

    const usedExistingScenarioIds = new Set<string>();

    for (const srcScenario of srcScenarios) {
      const scenScope = `Сценарий «${srcScenario.name}»`;
      let existingScenario =
        existingScenarios.find(
          (item) =>
            !usedExistingScenarioIds.has(item.id) && item.id === srcScenario.id,
        ) ?? null;
      if (!existingScenario && srcScenario.isDefault) {
        existingScenario =
          existingScenarios.find(
            (item) => !usedExistingScenarioIds.has(item.id) && item.isDefault,
          ) ?? null;
      }
      if (!existingScenario) {
        const targetName = normalizeLabel(srcScenario.name);
        existingScenario =
          existingScenarios.find(
            (item) =>
              !usedExistingScenarioIds.has(item.id) &&
              normalizeLabel(item.name) === targetName,
          ) ?? null;
      }
      if (existingScenario) {
        usedExistingScenarioIds.add(existingScenario.id);
      }

      const targetScenarioId = existingScenario
        ? existingScenario.id
        : existingConfig.scenarios.some((item) => item.id === srcScenario.id)
          ? createAutomationScenarioId()
          : srcScenario.id;

      const existingScenarioTemplates = existingScenario
        ? existingConfig.templates.filter(
            (item) => item.scenarioId === existingScenario.id,
          )
        : [];
      const srcTemplates = bundle.templates.filter(
        (item) => item.scenarioId === srcScenario.id,
      );

      // Map template IDs before remapping actions so spawnTasks/cancelTasks work.
      const templateIdMap = new Map<string, string>();
      const matchedExistingTemplateBySource = new Map<
        string,
        AutomationTaskTemplate | null
      >();
      const usedExistingTemplateIds = new Set<string>();

      for (const srcTpl of srcTemplates) {
        const probe = createProbeContext(ctx);
        const mappedStageOptId = resolveListOption(
          probe,
          srcProc.entityId,
          srcProc.triggerFieldId,
          targetTriggerField,
          srcTpl.triggerOptionId,
        ).id;
        const mappedNameForMatch = remapTokenString(
          probe,
          srcProc.entityId,
          targetEntity,
          srcTpl.name,
          "",
        );
        let existingTpl =
          existingScenarioTemplates.find(
            (item) =>
              !usedExistingTemplateIds.has(item.id) && item.id === srcTpl.id,
          ) ?? null;
        if (!existingTpl) {
          const tplName = normalizeLabel(mappedNameForMatch);
          existingTpl =
            existingScenarioTemplates.find(
              (item) =>
                !usedExistingTemplateIds.has(item.id) &&
                item.triggerOptionId === mappedStageOptId &&
                normalizeLabel(item.name) === tplName,
            ) ?? null;
        }
        if (existingTpl) {
          usedExistingTemplateIds.add(existingTpl.id);
        }
        matchedExistingTemplateBySource.set(srcTpl.id, existingTpl);
        const targetTplId = existingTpl
          ? existingTpl.id
          : existingConfig.templates.some((item) => item.id === srcTpl.id)
            ? createAutomationTemplateId()
            : srcTpl.id;
        templateIdMap.set(srcTpl.id, targetTplId);
      }

      const templateDiffs: AutomationImportTemplateDiff[] = [];
      let rulesCreated = 0;
      let rulesUpdated = 0;
      let rulesDeleted = 0;

      for (const srcTpl of srcTemplates) {
        const tplScope = `Задача «${srcTpl.name}»`;
        const targetTplId = templateIdMap.get(srcTpl.id) ?? srcTpl.id;
        const existingTpl =
          matchedExistingTemplateBySource.get(srcTpl.id) ?? null;

        const mappedTpl: AutomationTaskTemplate = {
          ...structuredClone(srcTpl),
          id: targetTplId,
          scenarioId: targetScenarioId,
          name: remapTokenString(
            ctx,
            srcProc.entityId,
            targetEntity,
            srcTpl.name,
            tplScope,
          ),
          triggerOptionId: remapStageOption(
            ctx,
            srcProc.entityId,
            srcProc.triggerFieldId,
            targetTriggerField,
            srcTpl.triggerOptionId,
            tplScope,
          ),
          nameTemplate: remapTokenString(
            ctx,
            srcProc.entityId,
            targetEntity,
            srcTpl.nameTemplate,
            tplScope,
          ),
          description: remapTokenString(
            ctx,
            srcProc.entityId,
            targetEntity,
            srcTpl.description,
            tplScope,
          ),
          launchConditions: remapConditions(
            ctx,
            srcProc.entityId,
            targetEntity,
            srcTpl.launchConditions,
            tplScope,
          ),
          assignee: remapAssignee(
            ctx,
            srcProc.entityId,
            targetEntity,
            srcTpl.assignee,
            tplScope,
          ),
          watchers: remapAssignee(
            ctx,
            srcProc.entityId,
            targetEntity,
            srcTpl.watchers,
            tplScope,
          ),
          materials: remapMaterials(
            ctx,
            srcProc.entityId,
            targetEntity,
            srcTpl.materials,
            tplScope,
          ),
          fieldAccess: remapFieldAccess(
            ctx,
            srcProc.entityId,
            targetEntity,
            srcTpl.fieldAccess,
            tplScope,
          ),
          actions: srcTpl.actions.map((action) =>
            remapAction(
              ctx,
              srcProc.entityId,
              targetEntity,
              action,
              templateIdMap,
              tplScope,
            ),
          ),
          outcomes: srcTpl.outcomes.map((outcome) =>
            remapOutcome(
              ctx,
              srcProc.entityId,
              targetEntity,
              outcome,
              templateIdMap,
              `${tplScope} → «${outcome.label}»`,
            ),
          ),
        };

        mappedTemplates.push(mappedTpl);
        const tplDiffKind: AutomationImportDiffKind = !existingTpl
          ? "create"
          : equalWithoutVolatile(existingTpl, mappedTpl)
            ? "unchanged"
            : "update";
        templateDiffs.push({
          id: targetTplId,
          name: mappedTpl.name,
          kind: tplDiffKind,
        });

        // Map notification rules belonging to this template.
        const existingTplRules = existingConfig.notificationRules.filter(
          (item) => item.templateId === targetTplId,
        );
        const srcTplRules = bundle.notificationRules.filter(
          (item) => item.templateId === srcTpl.id,
        );
        const usedRuleIds = new Set<string>();

        for (const srcRule of srcTplRules) {
          const ruleScope = `Уведомление (${tplScope})`;
          const mappedMessageForMatch = remapTokenString(
            createProbeContext(ctx),
            srcProc.entityId,
            targetEntity,
            srcRule.messageTemplate,
            "",
          );
          let existingRule =
            existingTplRules.find(
              (item) => !usedRuleIds.has(item.id) && item.id === srcRule.id,
            ) ?? null;
          if (!existingRule) {
            existingRule =
              existingTplRules.find(
                (item) =>
                  !usedRuleIds.has(item.id) &&
                  item.event === srcRule.event &&
                  item.messageTemplate === mappedMessageForMatch,
              ) ?? null;
          }
          if (existingRule) usedRuleIds.add(existingRule.id);

          const targetRuleId = existingRule
            ? existingRule.id
            : existingConfig.notificationRules.some(
                  (item) => item.id === srcRule.id,
                )
              ? createAutomationNotificationRuleId()
              : srcRule.id;

          const mappedRule: AutomationNotificationRule = {
            ...structuredClone(srcRule),
            id: targetRuleId,
            templateId: targetTplId,
            recipients: remapAssignee(
              ctx,
              srcProc.entityId,
              targetEntity,
              srcRule.recipients,
              ruleScope,
            ),
            conditions: remapConditions(
              ctx,
              srcProc.entityId,
              targetEntity,
              srcRule.conditions,
              ruleScope,
            ),
            messageTemplate: remapTokenString(
              ctx,
              srcProc.entityId,
              targetEntity,
              srcRule.messageTemplate,
              ruleScope,
            ),
          };
          mappedRules.push(mappedRule);

          if (!existingRule) rulesCreated += 1;
          else if (!equalWithoutVolatile(existingRule, mappedRule)) {
            rulesUpdated += 1;
          }
        }

        for (const oldRule of existingTplRules) {
          if (!usedRuleIds.has(oldRule.id)) {
            removedRuleIds.push(oldRule.id);
            rulesDeleted += 1;
          }
        }
      }

      // Existing templates in this scenario that are absent from the bundle.
      for (const oldTpl of existingScenarioTemplates) {
        if (usedExistingTemplateIds.has(oldTpl.id)) continue;
        removedTemplateIds.push(oldTpl.id);
        templateDiffs.push({
          id: oldTpl.id,
          name: oldTpl.name,
          kind: "delete",
        });
        for (const oldRule of existingConfig.notificationRules) {
          if (oldRule.templateId === oldTpl.id) {
            removedRuleIds.push(oldRule.id);
            rulesDeleted += 1;
          }
        }
      }

      const mappedScenario: AutomationScenario = {
        ...structuredClone(srcScenario),
        id: targetScenarioId,
        processId: targetProcessId,
        entryConditions: remapConditions(
          ctx,
          srcProc.entityId,
          targetEntity,
          srcScenario.entryConditions,
          scenScope,
        ),
        stageTransitions: remapStageTransitions(
          ctx,
          srcProc.entityId,
          srcProc.triggerFieldId,
          targetEntity,
          targetTriggerField,
          srcScenario.stageTransitions,
          scenScope,
        ),
        stageTaskRelease: remapStageTaskRelease(
          ctx,
          srcProc.entityId,
          srcProc.triggerFieldId,
          targetTriggerField,
          srcScenario.stageTaskRelease,
          scenScope,
        ),
        canvasLayout: remapCanvasLayout(
          ctx,
          srcProc.entityId,
          srcProc.triggerFieldId,
          targetTriggerField,
          srcScenario.canvasLayout,
          templateIdMap,
        ),
        createdAt: existingScenario?.createdAt ?? srcScenario.createdAt ?? now,
        updatedAt: now,
      };
      mappedScenarios.push(mappedScenario);

      const scenarioSelfChanged =
        !existingScenario ||
        !equalWithoutVolatile(
          stripScenarioTimestamps(existingScenario),
          stripScenarioTimestamps(mappedScenario),
        );
      const anyTplChange = templateDiffs.some(
        (t) => t.kind === "create" || t.kind === "update",
      );
      const anyRuleChange = rulesCreated > 0 || rulesUpdated > 0;
      const scenKind: AutomationImportDiffKind = !existingScenario
        ? "create"
        : scenarioSelfChanged || anyTplChange || anyRuleChange
          ? "update"
          : "unchanged";

      scenarioDiffs.push({
        id: targetScenarioId,
        name: mappedScenario.name,
        kind: scenKind,
        templates: templateDiffs,
        ruleChanges: {
          created: rulesCreated,
          updated: rulesUpdated,
          deleted: rulesDeleted,
        },
      });
    }

    const processSelfChanged =
      !existingProcess || !equalWithoutVolatile(existingProcess, mappedProcess);
    const anyScenChange = scenarioDiffs.some((s) => s.kind !== "unchanged");
    const procKind: AutomationImportDiffKind = !existingProcess
      ? "create"
      : processSelfChanged || anyScenChange
        ? "update"
        : "unchanged";

    const hasErrors = ctx.issues.some((i) => i.severity === "error");

    processPlans.push({
      sourceProcessId: srcProc.id,
      targetProcessId,
      processName: mappedProcess.name,
      targetEntityName: targetEntity
        ? getEntityDisplayName(targetEntity)
        : null,
      targetTriggerFieldName: targetTriggerField
        ? getEntityFieldDisplayName(targetTriggerField)
        : null,
      kind: procKind,
      remappedByNameCount: ctx.remappedByNameCount,
      issues: ctx.issues,
      hasErrors,
      process: mappedProcess,
      scenarios: mappedScenarios,
      templates: mappedTemplates,
      notificationRules: mappedRules,
      removedTemplateIds,
      removedRuleIds,
      scenarioDiffs,
    });
  }

  let totalErrors = 0;
  let totalWarnings = 0;
  let totalRemappedByName = 0;
  for (const plan of processPlans) {
    for (const issue of plan.issues) {
      if (issue.severity === "error") totalErrors += 1;
      else totalWarnings += 1;
    }
    totalRemappedByName += plan.remappedByNameCount;
  }

  return {
    bundle,
    processes: processPlans,
    totalErrors,
    totalWarnings,
    totalRemappedByName,
  };
}
