import { normalizeEntityConditions } from "../model/condition";
import { defaultEntityConfig } from "../model/defaults";
import {
  isEntityComputedFieldType,
  isEntityUnitFieldType,
  normalizeEntityNumberDecimals,
} from "../model/field";
import {
  createDefaultDaysCountConfig,
  normalizeDaysCountConfig,
  parseEntityDaysCount,
} from "../model/field";
import { normalizeEntityRelationGroupsConfig } from "../model/relation-groups";
import type {
  Entity,
  EntityBrowseView,
  EntityConfig,
  EntityDeadlineConfig,
  EntityDatetimeRestrictionsConfig,
  EntityNumberRestrictionsConfig,
  EntityDependenciesConfig,
  EntityField,
  EntityFieldDefaultValue,
  EntityFieldGroup,
  EntityFieldType,
  EntityFormulaConfig,
  EntityCreatedAtSettings,
  EntityLabels,
  EntityListOption,
  EntityLookupConfig,
  EntityNumberDecimals,
  EntityNumberSignColor,
  EntityRecord,
  EntityRelatedTimeHoursConfig,
  EntityFieldAutofillFrom,
  EntityRelationAutofillConfig,
  EntityRelationFilter,
  EntityRelationGroupsConfig,
  EntityRollupConfig,
  EntityTab,
  EntityTimelineConfig,
  EntityTimeTracking,
  EntityView,
} from "../model/types";
import { ENTITY_ROLLUP_AGGREGATIONS, isEntityBrowseView } from "../model/types";
import { normalizeEntityPageLayout } from "../model/page-layout";
import { isEntityTableParentField } from "../model/table-hierarchy";
import { SYSTEM_USERS_ENTITY_ID } from "../model/system-entities";
import { resolveEntityCreateUpload } from "./files-upload-target";
import {
  ENTITY_OVERVIEW_TAB_ID,
  ensureEntityFieldGroups,
  ensureEntityNameField,
  ensureEntityTabs,
  getEntityFieldTabId,
  getEntityFieldsHostTabIds,
  getEntityHomeFieldsTabId,
  isEntityFieldType,
  isEntityNameField,
  normalizeEntityDefaultView,
  normalizeEntityFieldGroup,
  normalizeEntityKanbanCardFieldIds,
  normalizeEntityRecordColumns,
  normalizeEntityRecordsDisplay,
  normalizeEntityTab,
  normalizeEntityTabKind,
  normalizeEntitySumFieldIds,
  normalizeEntityUnitSuffix,
  normalizeListColor,
  resolveEntityKanbanSumFieldId,
  resolveEntityListDependencies,
  resolveEntitySumFieldIds,
} from "../model/types";

const LEGACY_FIELD_TYPE_MAP: Record<string, EntityFieldType> = {
  date: "datetime",
  select: "text",
  status: "list",
  price: "number",
  numberUnit: "number",
  /** Removed field type — keep stored values as a plain relation. */
  template: "relation",
  /** Merged into `timeHours` (journal + automation-task sessions). */
  automationTimeHours: "timeHours",
};

const VIEW_TYPES = new Set<EntityView>([
  "table",
  "kanban",
  "timeline",
  "internal",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntityFieldType(value: unknown): EntityFieldType {
  if (typeof value === "string" && value in LEGACY_FIELD_TYPE_MAP) {
    return LEGACY_FIELD_TYPE_MAP[value];
  }
  if (isEntityFieldType(value)) return value;
  return "text";
}

function isEntityView(value: unknown): value is EntityView {
  return typeof value === "string" && VIEW_TYPES.has(value as EntityView);
}

export function normalizeEntityViews(views: EntityView[]): EntityView[] {
  if (views.includes("internal")) return ["internal"];

  const unique: EntityView[] = [];
  for (const view of views) {
    if (view === "internal") continue;
    if (!VIEW_TYPES.has(view) || unique.includes(view)) continue;
    unique.push(view);
  }
  return unique.length > 0 ? unique : ["table"];
}

function normalizeSystemKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** The interface captions of an entity as stored; null when none is set. */
export function normalizeEntityLabels(value: unknown): EntityLabels | null {
  if (!isRecord(value)) return null;
  const caption = (text: unknown): string | undefined =>
    typeof text === "string" && text.trim() ? text.trim() : undefined;

  const rawViews = isRecord(value.views) ? value.views : {};
  const viewEntries = (
    ["table", "kanban", "timeline"] satisfies EntityBrowseView[]
  ).flatMap((view) => {
    const text = caption(rawViews[view]);
    return text ? [[view, text] as const] : [];
  });

  const rawRecord = isRecord(value.record) ? value.record : {};
  const record = {
    create: caption(rawRecord.create),
    edit: caption(rawRecord.edit),
    fields: caption(rawRecord.fields),
  };

  const labels: EntityLabels = {};
  if (viewEntries.length > 0) {
    labels.views = Object.fromEntries(viewEntries);
  }
  const timelineRows = caption(value.timelineRows);
  if (timelineRows) labels.timelineRows = timelineRows;
  if (record.create || record.edit || record.fields) labels.record = record;
  return Object.keys(labels).length > 0 ? labels : null;
}

/** System creation-time stamp / filter settings for an entity. */
export function normalizeEntityCreatedAtSettings(
  value: unknown,
): EntityCreatedAtSettings {
  const raw = isRecord(value) ? value : {};
  return {
    label: typeof raw.label === "string" ? raw.label.trim() : "",
    showOnRecord: raw.showOnRecord !== false,
    showInFilters: raw.showInFilters === true,
  };
}

/** Unique non-empty string ids (order preserved). */
function normalizeStringIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter((item) => item.length > 0),
    ),
  ];
}

function normalizeFieldListOptions(value: unknown): EntityListOption[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is EntityListOption =>
        isRecord(item) &&
        typeof item.id === "string" &&
        item.id.trim().length > 0 &&
        typeof item.name === "string",
    )
    .map((item) =>
      normalizeEntityListOption({
        ...item,
        color: typeof item.color === "string" ? item.color : "#3b82f6",
        parentOptionId:
          typeof item.parentOptionId === "string" &&
          item.parentOptionId.trim().length > 0
            ? item.parentOptionId.trim()
            : null,
      }),
    );
}

function normalizeId(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function normalizeDecimals(value: unknown): EntityNumberDecimals {
  return normalizeEntityNumberDecimals(value);
}

function normalizeFormulaResultType(
  value: unknown,
): EntityFormulaConfig["resultType"] {
  return value === "date" || value === "text" ? value : undefined;
}

function normalizeFormulaConfig(
  value: unknown,
): EntityFormulaConfig | undefined {
  if (!isRecord(value)) return undefined;
  return {
    expression: typeof value.expression === "string" ? value.expression : "",
    decimals: normalizeDecimals(value.decimals),
    resultType: normalizeFormulaResultType(value.resultType),
    showOnCreate: value.showOnCreate === true ? true : undefined,
  };
}

function normalizeRollupConfig(value: unknown): EntityRollupConfig | undefined {
  if (!isRecord(value)) return undefined;
  const sourceEntityId = normalizeId(value.sourceEntityId);
  const linkFieldId = normalizeId(value.linkFieldId);
  if (!sourceEntityId || !linkFieldId) return undefined;
  const aggregation = ENTITY_ROLLUP_AGGREGATIONS.includes(
    value.aggregation as EntityRollupConfig["aggregation"],
  )
    ? (value.aggregation as EntityRollupConfig["aggregation"])
    : "count";
  return {
    sourceEntityId,
    linkFieldId,
    aggregation,
    valueFieldId:
      aggregation === "count" ? null : normalizeId(value.valueFieldId),
    conditions: normalizeEntityConditions(value.conditions),
    decimals: normalizeDecimals(value.decimals),
  };
}

function normalizeLookupDepth(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function normalizeLookupConfig(value: unknown): EntityLookupConfig | undefined {
  if (!isRecord(value)) return undefined;
  const relationFieldId = normalizeId(value.relationFieldId);
  const targetFieldId = normalizeId(value.targetFieldId);
  if (!relationFieldId || !targetFieldId) return undefined;
  const relationGroupsDepth = normalizeLookupDepth(value.relationGroupsDepth);
  const viaFieldId = normalizeId(value.viaFieldId);
  const viaRelationGroupsDepth = normalizeLookupDepth(
    value.viaRelationGroupsDepth,
  );
  return {
    relationFieldId,
    targetFieldId,
    ...(relationGroupsDepth != null ? { relationGroupsDepth } : {}),
    ...(viaFieldId ? { viaFieldId } : {}),
    ...(viaFieldId && viaRelationGroupsDepth != null
      ? { viaRelationGroupsDepth }
      : {}),
  };
}

function normalizeDependenciesConfig(value: unknown): EntityDependenciesConfig {
  return {
    sameFieldId: isRecord(value) ? normalizeId(value.sameFieldId) : null,
  };
}

function normalizeRelationGroupsConfig(
  value: unknown,
): EntityRelationGroupsConfig {
  return normalizeEntityRelationGroupsConfig(value);
}

function normalizeDefaultValue(
  value: unknown,
  type: EntityFieldType,
): EntityFieldDefaultValue | undefined {
  if (!isRecord(value)) return undefined;
  // Computed fields may store a manual create-default when allowManualInput
  // is on (cleared in normalizeEntityField when the toggle is off).
  if (value.kind === "today") {
    return type === "datetime" || type === "formula" || type === "lookup"
      ? { kind: "today" }
      : undefined;
  }
  if (value.kind === "now") {
    return type === "datetime" ||
      type === "time" ||
      type === "formula" ||
      type === "lookup"
      ? { kind: "now" }
      : undefined;
  }
  if (value.kind === "currentUser") {
    return type === "relation" || type === "lookup"
      ? { kind: "currentUser" }
      : undefined;
  }
  if (
    value.kind === "value" &&
    typeof value.value === "string" &&
    value.value.length > 0
  ) {
    if (type === "file" || type === "dependencies") return undefined;
    if (type === "relationGroups") {
      // Keep only if it parses to at least one group.
      try {
        const parsed = JSON.parse(value.value) as unknown;
        if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
      } catch {
        return undefined;
      }
    }
    if (type === "period") {
      try {
        const parsed = JSON.parse(value.value) as unknown;
        if (!parsed || typeof parsed !== "object") return undefined;
        const record = parsed as Record<string, unknown>;
        if (
          typeof record.start !== "string" ||
          typeof record.end !== "string"
        ) {
          return undefined;
        }
      } catch {
        return undefined;
      }
    }
    if (type === "daysCount" && !parseEntityDaysCount(value.value)) {
      return undefined;
    }
    return { kind: "value", value: value.value };
  }
  return undefined;
}

function normalizeRelationFilter(
  value: unknown,
): EntityRelationFilter | undefined {
  if (!isRecord(value)) return undefined;
  const matches = Array.isArray(value.matches)
    ? value.matches.flatMap((item) => {
        if (!isRecord(item)) return [];
        const targetFieldId = normalizeId(item.targetFieldId);
        const sourceFieldId = normalizeId(item.sourceFieldId);
        return targetFieldId && sourceFieldId
          ? [{ targetFieldId, sourceFieldId }]
          : [];
      })
    : [];
  const conditions = normalizeEntityConditions(value.conditions);
  if (matches.length === 0 && conditions.length === 0) return undefined;
  return { matches, conditions };
}

function normalizeRelationAutofill(
  value: unknown,
): EntityRelationAutofillConfig | undefined {
  if (!isRecord(value)) return undefined;
  const raw = Array.isArray(value.mappings) ? value.mappings : [];
  const mappings = raw.flatMap((item) => {
    if (!isRecord(item)) return [];
    const sourceFieldId = normalizeId(item.sourceFieldId);
    const targetFieldId = normalizeId(item.targetFieldId);
    return sourceFieldId && targetFieldId
      ? [{ sourceFieldId, targetFieldId }]
      : [];
  });
  if (mappings.length === 0) return undefined;
  return { mappings };
}

function normalizeAutofillFrom(
  value: unknown,
): EntityFieldAutofillFrom | undefined {
  if (!isRecord(value)) return undefined;
  const relationFieldId = normalizeId(value.relationFieldId);
  const sourceFieldId = normalizeId(value.sourceFieldId);
  if (!relationFieldId || !sourceFieldId) return undefined;
  return { relationFieldId, sourceFieldId };
}

function normalizeDeadline(value: unknown): EntityDeadlineConfig | undefined {
  if (!isRecord(value)) return undefined;
  return {
    doneListFieldId: normalizeId(value.doneListFieldId),
    doneBooleanFieldId: normalizeId(value.doneBooleanFieldId),
    preliminaryFieldId: normalizeId(value.preliminaryFieldId),
  };
}

function normalizeDatetimeRestrictions(
  value: unknown,
): EntityDatetimeRestrictionsConfig | undefined {
  if (!isRecord(value)) return undefined;
  const rawRules = Array.isArray(value.rules) ? value.rules : [];
  const rules = rawRules.flatMap((rule) => {
    if (!isRecord(rule)) return [];
    if (rule.kind !== "notBeforeField") return [];
    return [
      { kind: "notBeforeField" as const, fieldId: normalizeId(rule.fieldId) },
    ];
  });
  if (rules.length === 0) {
    return { rules: [{ kind: "notBeforeField", fieldId: null }] };
  }
  return { rules };
}

function normalizeNumberRestrictions(
  value: unknown,
): EntityNumberRestrictionsConfig | undefined {
  if (!isRecord(value)) return undefined;
  const rawRules = Array.isArray(value.rules) ? value.rules : [];
  const rules = rawRules.flatMap((rule) => {
    if (!isRecord(rule)) return [];
    if (rule.kind !== "notAboveField") return [];
    return [
      { kind: "notAboveField" as const, fieldId: normalizeId(rule.fieldId) },
    ];
  });
  if (rules.length === 0) {
    return { rules: [{ kind: "notAboveField", fieldId: null }] };
  }
  return { rules };
}

export function normalizeEntityTimeline(
  value: unknown,
): EntityTimelineConfig | null {
  if (!isRecord(value)) return null;
  const startFieldId = normalizeId(value.startFieldId);
  const endFieldId = normalizeId(value.endFieldId);
  if (!startFieldId || !endFieldId) return null;
  return {
    startFieldId,
    endFieldId,
    groupFieldId: normalizeId(value.groupFieldId),
    clusterFieldId: normalizeId(value.clusterFieldId),
    splitFieldId: normalizeId(value.splitFieldId),
    showAllGroupOptions: value.showAllGroupOptions === true,
    colorFieldId: normalizeId(value.colorFieldId),
    labelFieldId: normalizeId(value.labelFieldId),
    progressFieldId: normalizeId(value.progressFieldId),
    dependenciesFieldId: normalizeId(value.dependenciesFieldId),
  };
}

export function normalizeEntityTimeTracking(
  value: unknown,
): EntityTimeTracking | null {
  if (!isRecord(value)) return null;
  const entryEntityId = normalizeId(value.entryEntityId);
  const linkFieldId = normalizeId(value.linkFieldId);
  const employeeFieldId = normalizeId(value.employeeFieldId);
  const startFieldId = normalizeId(value.startFieldId);
  const endFieldId = normalizeId(value.endFieldId);
  const hoursFieldId = normalizeId(value.hoursFieldId);
  if (
    !entryEntityId ||
    !linkFieldId ||
    !employeeFieldId ||
    !startFieldId ||
    !endFieldId ||
    !hoursFieldId
  ) {
    return null;
  }
  const limit =
    typeof value.dailyLimitHours === "number" ? value.dailyLimitHours : 8;
  return {
    entryEntityId,
    linkFieldId,
    employeeFieldId,
    startFieldId,
    endFieldId,
    hoursFieldId,
    methodFieldId: normalizeId(value.methodFieldId),
    timerOptionId: normalizeId(value.timerOptionId),
    manualOptionId: normalizeId(value.manualOptionId),
    commentFieldId: normalizeId(value.commentFieldId),
    statusFieldId: normalizeId(value.statusFieldId),
    statusOptionIds: normalizeStringIds(value.statusOptionIds),
    dailyLimitHours: Number.isFinite(limit)
      ? Math.min(24, Math.max(0, limit))
      : 8,
    context: Array.isArray(value.context)
      ? value.context.flatMap((item) => {
          if (!isRecord(item)) return [];
          const sourceFieldId = normalizeId(item.sourceFieldId);
          const targetFieldId = normalizeId(item.targetFieldId);
          return sourceFieldId && targetFieldId
            ? [{ sourceFieldId, targetFieldId }]
            : [];
        })
      : [],
  };
}

function normalizeNumberSignColor(
  value: unknown,
): EntityNumberSignColor | undefined {
  return value === "positiveRed" || value === "positiveGreen"
    ? value
    : undefined;
}

function isNumberLikeType(type: EntityFieldType) {
  return (
    type === "number" ||
    type === "numberSum" ||
    type === "formula" ||
    type === "rollup" ||
    type === "timeHours" ||
    type === "relatedTimeHours" ||
    type === "lookup"
  );
}

function normalizeRelatedTimeHoursConfig(
  value: unknown,
): EntityRelatedTimeHoursConfig | undefined {
  if (!isRecord(value)) return undefined;
  const source = value.source === "tab" ? "tab" : "relation";
  if (source === "tab") {
    const tabId = normalizeId(value.tabId);
    if (!tabId) return undefined;
    return { source: "tab", tabId };
  }
  const relationFieldId = normalizeId(value.relationFieldId);
  if (!relationFieldId) return undefined;
  return { source: "relation", relationFieldId };
}

export function normalizeEntityField(field: EntityField): EntityField {
  const locked = Boolean(field.locked);
  const systemKey = normalizeSystemKey(field.systemKey);
  const type = field.type;
  const relationEntityId =
    (type === "relation" || type === "belonging") &&
    typeof field.relationEntityId === "string" &&
    field.relationEntityId.trim().length > 0
      ? field.relationEntityId.trim()
      : null;
  const relationMultiple =
    type === "relation" ? Boolean(field.relationMultiple) : false;
  const relationSpawnPerUser =
    type === "relation" &&
    relationMultiple &&
    relationEntityId === SYSTEM_USERS_ENTITY_ID
      ? Boolean(field.relationSpawnPerUser)
      : false;
  const relationCascadeDelete =
    (type === "relation" || type === "belonging") &&
    Boolean(
      field.relationCascadeDelete ??
      (field as { relation_cascade_delete?: unknown }).relation_cascade_delete,
    );
  const unitSuffix = isEntityUnitFieldType(type)
    ? normalizeEntityUnitSuffix(field.unitSuffix)
    : null;
  const decimals =
    type === "number" ||
    type === "numberSum" ||
    type === "timeHours" ||
    type === "relatedTimeHours"
      ? normalizeEntityNumberDecimals(field.decimals)
      : 2;
  const sumFieldIds =
    type === "numberSum" ? normalizeEntitySumFieldIds(field.sumFieldIds) : [];
  const listSourceFieldId =
    type === "list" &&
    typeof field.listSourceFieldId === "string" &&
    field.listSourceFieldId.trim().length > 0
      ? field.listSourceFieldId.trim()
      : null;
  const listOptions =
    type === "list" && !listSourceFieldId
      ? normalizeFieldListOptions(field.listOptions)
      : [];
  const listFixed = type === "list" ? Boolean(field.listFixed) : false;
  const listMultiple =
    type === "list" && listFixed ? Boolean(field.listMultiple) : false;
  const listAllowOther =
    type === "list" && !listMultiple ? Boolean(field.listAllowOther) : false;
  const listDependsOnFieldId =
    type === "list" &&
    typeof field.listDependsOnFieldId === "string" &&
    field.listDependsOnFieldId.trim().length > 0
      ? field.listDependsOnFieldId.trim()
      : null;
  const listUseColors = type === "list" ? field.listUseColors !== false : true;
  const listShowEmptyValue =
    type === "list" ? field.listShowEmptyValue !== false : true;
  const datetimeWithTime =
    type === "datetime"
      ? typeof field.datetimeWithTime === "boolean"
        ? field.datetimeWithTime
        : true
      : false;
  const booleanInline =
    type === "boolean" ? Boolean(field.booleanInline) : false;

  const base: EntityField = {
    id: field.id,
    name: field.name,
    type,
    hint: field.hint,
    group: typeof field.group === "string" ? field.group.trim() : "",
    tabId: getEntityFieldTabId(field),
    required:
      isEntityComputedFieldType(type) && field.allowManualInput !== true
        ? false
        : Boolean(field.required),
    locked,
    systemKey,
    showInTable: field.showInTable !== false,
    showInFilters: field.showInFilters !== false,
    showOnRecord: field.showOnRecord !== false,
    showOnCreate: field.showOnCreate !== false,
    ...(typeof field.ownScope === "boolean"
      ? { ownScope: field.ownScope }
      : {}),
    visibilityConditions: locked
      ? []
      : normalizeEntityConditions(field.visibilityConditions),
    includeInTotal:
      (type === "number" ||
        type === "numberSum" ||
        (type === "formula" &&
          field.formula?.resultType !== "date" &&
          field.formula?.resultType !== "text") ||
        type === "rollup" ||
        type === "timeHours" ||
        type === "relatedTimeHours") &&
      Boolean(field.includeInTotal),
    tableOrder: clampSpan(field.tableOrder, 0, 9999, 0),
    tableWidthPercent: normalizeEntityTableWidthPercent(
      field.tableWidthPercent,
    ),
    relationEntityId,
    relationMultiple,
    relationSpawnPerUser,
    relationCascadeDelete,
    unitSuffix,
    decimals,
    sumFieldIds,
    listOptions,
    listSourceFieldId,
    listFixed,
    listMultiple,
    listAllowOther,
    listDependsOnFieldId,
    listUseColors,
    listShowEmptyValue,
    formula:
      type === "formula" || type === "list"
        ? normalizeFormulaConfig(field.formula)
        : undefined,
    rollup: type === "rollup" ? normalizeRollupConfig(field.rollup) : undefined,
    lookup: type === "lookup" ? normalizeLookupConfig(field.lookup) : undefined,
    relatedTimeHours:
      type === "relatedTimeHours"
        ? normalizeRelatedTimeHoursConfig(field.relatedTimeHours)
        : undefined,
    daysCount:
      type === "daysCount"
        ? (normalizeDaysCountConfig(field.daysCount) ??
          createDefaultDaysCountConfig())
        : undefined,
    allowManualInput:
      isEntityComputedFieldType(type) && field.allowManualInput === true
        ? true
        : undefined,
    autoNumber: type === "text" && field.autoNumber === true ? true : undefined,
    dependencies:
      type === "dependencies"
        ? normalizeDependenciesConfig(field.dependencies)
        : undefined,
    relationGroups:
      type === "relationGroups"
        ? normalizeRelationGroupsConfig(field.relationGroups)
        : undefined,
    defaultValue:
      isEntityComputedFieldType(type) && field.allowManualInput !== true
        ? undefined
        : normalizeDefaultValue(field.defaultValue, type),
    relationFilter:
      type === "relation"
        ? normalizeRelationFilter(field.relationFilter)
        : undefined,
    relationAutofill:
      type === "relation" || type === "belonging"
        ? normalizeRelationAutofill(field.relationAutofill)
        : undefined,
    autofillFrom:
      type === "file" ||
      type === "dependencies" ||
      type === "relationGroups" ||
      (isEntityComputedFieldType(type) && field.allowManualInput !== true)
        ? undefined
        : normalizeAutofillFrom(field.autofillFrom),
    deadline:
      type === "datetime" ? normalizeDeadline(field.deadline) : undefined,
    datetimeRestrictions:
      type === "datetime"
        ? normalizeDatetimeRestrictions(field.datetimeRestrictions)
        : undefined,
    numberRestrictions:
      type === "number"
        ? normalizeNumberRestrictions(field.numberRestrictions)
        : undefined,
    numberDisplay:
      isNumberLikeType(type) && field.numberDisplay === "progress"
        ? "progress"
        : undefined,
    numberSignColor: isNumberLikeType(type)
      ? normalizeNumberSignColor(field.numberSignColor)
      : undefined,
    datetimeWithTime,
    booleanInline,
    colSpan: clampSpan(field.colSpan, 1, 4, 1),
    rowSpan: clampSpan(field.rowSpan, 1, 3, 1),
  };

  if (!locked) return base;

  const name = typeof field.name === "string" ? field.name.trim() : "";
  return {
    ...base,
    name: name.length > 0 ? name : "Название",
    type: "text" as const,
    tabId: ENTITY_OVERVIEW_TAB_ID,
    required: true,
    locked: true,
    systemKey,
    showInTable: true,
    showOnRecord: true,
    showOnCreate: true,
    visibilityConditions: [],
    includeInTotal: false,
    // Keep column position from `base` / placeEntityFieldInTable —
    // forcing 0 pinned «Название» as the first table column forever.
    relationEntityId: null,
    relationMultiple: false,
    relationSpawnPerUser: false,
    relationCascadeDelete: false,
    unitSuffix: null,
    decimals: 2,
    sumFieldIds: [],
    listOptions: [],
    listSourceFieldId: null,
    listFixed: false,
    listMultiple: false,
    listAllowOther: false,
    listDependsOnFieldId: null,
    listUseColors: true,
    listShowEmptyValue: true,
    formula: undefined,
    rollup: undefined,
    lookup: undefined,
    daysCount: undefined,
    allowManualInput: undefined,
    dependencies: undefined,
    relationGroups: undefined,
    defaultValue: undefined,
    relationFilter: undefined,
    relationAutofill: undefined,
    autofillFrom: undefined,
    deadline: undefined,
    datetimeRestrictions: undefined,
    numberRestrictions: undefined,
    numberDisplay: undefined,
    numberSignColor: undefined,
    datetimeWithTime: false,
    booleanInline: false,
  };
}

export function normalizeEntityListOption(
  option: EntityListOption,
): EntityListOption {
  const parentOptionId =
    typeof option.parentOptionId === "string" &&
    option.parentOptionId.trim().length > 0
      ? option.parentOptionId.trim()
      : null;
  const normalized: EntityListOption = {
    id: option.id,
    name: option.name.trim() || "Без названия",
    color: normalizeListColor(option.color),
    parentOptionId,
  };
  if (option.final === true) normalized.final = true;
  if (option.problem === true) normalized.problem = true;
  if (option.hiddenByDefault === true) normalized.hiddenByDefault = true;
  return normalized;
}

function clampSpan(value: unknown, min: number, max: number, fallback: number) {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.round(numeric)));
}

/** Explicit table column share (1–100). Invalid / missing → auto (`null`). */
export function normalizeEntityTableWidthPercent(
  value: unknown,
): number | null {
  if (value == null || value === "") return null;
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return null;
  const rounded = Math.round(numeric);
  if (rounded < 1 || rounded > 100) return null;
  return rounded;
}

export function normalizeEntitySchemaVersion(value: unknown): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

/**
 * Coerce a jsonb field value to the string the store keeps.
 * Object-shaped values (daysCount / period / …) become JSON text — never
 * `String(object)` → "[object Object]".
 */
export function coerceStoredFieldValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return "";
    }
  }
  return String(value);
}

export function normalizeEntityRecord(record: EntityRecord): EntityRecord {
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(record.values ?? {})) {
    values[key] = coerceStoredFieldValue(value);
  }
  const authUserId =
    typeof record.authUserId === "string" && record.authUserId.trim().length > 0
      ? record.authUserId.trim()
      : null;
  const createdBy =
    typeof record.createdBy === "string" && record.createdBy.trim().length > 0
      ? record.createdBy.trim()
      : null;
  const createdAt =
    typeof record.createdAt === "string" && record.createdAt.trim().length > 0
      ? record.createdAt.trim()
      : null;
  return {
    id: record.id,
    values,
    authUserId,
    createdBy,
    createdAt,
    schemaVersion: normalizeEntitySchemaVersion(
      (record as { schemaVersion?: unknown }).schemaVersion,
    ),
  };
}

function parseField(value: unknown): EntityField | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || value.id.trim().length === 0) return null;
  if (typeof value.name !== "string") return null;

  const rawType = typeof value.type === "string" ? value.type : "";
  // Creation time is system record metadata, not a configurable field type.
  if (rawType === "createdAt") return null;
  const unitSuffix =
    normalizeEntityUnitSuffix(value.unitSuffix) ??
    (rawType === "price" ? "₽" : null);

  return normalizeEntityField({
    id: value.id,
    name: value.name,
    type: parseEntityFieldType(value.type),
    hint: typeof value.hint === "string" ? value.hint : "",
    group: typeof value.group === "string" ? value.group : "",
    tabId:
      typeof value.tabId === "string" ? value.tabId : ENTITY_OVERVIEW_TAB_ID,
    required: Boolean(value.required),
    locked: Boolean(value.locked),
    systemKey: normalizeSystemKey(value.systemKey),
    showInTable: value.showInTable !== false,
    showInFilters: value.showInFilters !== false,
    showOnRecord: value.showOnRecord !== false,
    showOnCreate: value.showOnCreate !== false,
    visibilityConditions: normalizeEntityConditions(value.visibilityConditions),
    includeInTotal: Boolean(value.includeInTotal),
    tableOrder: clampSpan(value.tableOrder, 0, 9999, 0),
    tableWidthPercent: normalizeEntityTableWidthPercent(
      value.tableWidthPercent,
    ),
    relationEntityId:
      typeof value.relationEntityId === "string"
        ? value.relationEntityId
        : null,
    relationMultiple: Boolean(value.relationMultiple),
    relationSpawnPerUser: Boolean(value.relationSpawnPerUser),
    relationCascadeDelete: Boolean(
      value.relationCascadeDelete ?? value.relation_cascade_delete,
    ),
    unitSuffix,
    decimals: normalizeEntityNumberDecimals(value.decimals),
    sumFieldIds: normalizeEntitySumFieldIds(value.sumFieldIds),
    listOptions: normalizeFieldListOptions(value.listOptions ?? value.statuses),
    listSourceFieldId:
      typeof value.listSourceFieldId === "string"
        ? value.listSourceFieldId
        : null,
    listFixed: Boolean(value.listFixed ?? value.statusesFixed),
    listMultiple: Boolean(value.listMultiple),
    listAllowOther: Boolean(value.listAllowOther),
    listDependsOnFieldId:
      typeof value.listDependsOnFieldId === "string"
        ? value.listDependsOnFieldId
        : null,
    listUseColors: value.listUseColors !== false,
    listShowEmptyValue: value.listShowEmptyValue !== false,
    formula: normalizeFormulaConfig(value.formula),
    rollup: normalizeRollupConfig(value.rollup),
    lookup: normalizeLookupConfig(value.lookup),
    relatedTimeHours: normalizeRelatedTimeHoursConfig(value.relatedTimeHours),
    daysCount: normalizeDaysCountConfig(value.daysCount),
    allowManualInput: value.allowManualInput === true ? true : undefined,
    dependencies: normalizeDependenciesConfig(value.dependencies),
    relationGroups: normalizeRelationGroupsConfig(value.relationGroups),
    defaultValue: normalizeDefaultValue(
      value.defaultValue,
      parseEntityFieldType(value.type),
    ),
    relationFilter: normalizeRelationFilter(value.relationFilter),
    relationAutofill: normalizeRelationAutofill(value.relationAutofill),
    autofillFrom: normalizeAutofillFrom(value.autofillFrom),
    deadline: normalizeDeadline(value.deadline),
    datetimeRestrictions: normalizeDatetimeRestrictions(
      value.datetimeRestrictions,
    ),
    numberRestrictions: normalizeNumberRestrictions(value.numberRestrictions),
    numberDisplay: value.numberDisplay === "progress" ? "progress" : undefined,
    numberSignColor: normalizeNumberSignColor(value.numberSignColor),
    datetimeWithTime:
      typeof value.datetimeWithTime === "boolean"
        ? value.datetimeWithTime
        : true,
    booleanInline: Boolean(value.booleanInline),
    colSpan: clampSpan(value.colSpan, 1, 4, 1),
    rowSpan: clampSpan(value.rowSpan, 1, 3, 1),
  });
}

function parseListOption(value: unknown): EntityListOption | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || value.id.trim().length === 0) return null;
  if (typeof value.name !== "string") return null;
  return normalizeFieldListOptions([value])[0] ?? null;
}

function parseTab(value: unknown): EntityTab | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || value.id.trim().length === 0) return null;
  if (typeof value.name !== "string") return null;
  return normalizeEntityTab({
    id: value.id,
    name: value.name,
    locked: Boolean(value.locked),
    kind: normalizeEntityTabKind(value.kind),
    linkedEntityId:
      typeof value.linkedEntityId === "string" ? value.linkedEntityId : null,
    parentLinkFieldId:
      typeof value.parentLinkFieldId === "string"
        ? value.parentLinkFieldId
        : null,
    sourceRelationFieldId:
      typeof value.sourceRelationFieldId === "string"
        ? value.sourceRelationFieldId
        : null,
    sourceTabId:
      typeof value.sourceTabId === "string" ? value.sourceTabId : null,
    defaultFolders: Array.isArray(value.defaultFolders)
      ? value.defaultFolders
      : [],
    singleRecord: Boolean(value.singleRecord),
    showInOverview: value.showInOverview === true,
    tableFlat: Boolean(value.tableFlat),
    disableCreate: Boolean(value.disableCreate),
    showOnRecord: value.showOnRecord !== false,
    visibilityConditions: normalizeEntityConditions(value.visibilityConditions),
  });
}

function parseFieldGroup(value: unknown): EntityFieldGroup | null {
  if (!isRecord(value)) return null;
  if (typeof value.name !== "string") return null;
  return normalizeEntityFieldGroup({
    name: value.name,
    colSpan: typeof value.colSpan === "number" ? value.colSpan : undefined,
    area: value.area === "primary" ? "primary" : "tab",
    tabId: typeof value.tabId === "string" ? value.tabId : undefined,
    display: value.display === "metrics" ? "metrics" : undefined,
    hideTitle: value.hideTitle === true,
  });
}

function parseViews(value: unknown): EntityView[] {
  if (!Array.isArray(value)) return ["table"];
  return normalizeEntityViews(value.filter(isEntityView));
}

function resolveHeaderFieldId(
  fields: Entity["fields"],
  headerFieldId: string | null | undefined,
): string | null {
  if (!headerFieldId) return null;
  const field = fields.find((item) => item.id === headerFieldId);
  if (!field || field.locked) return null;
  return field.id;
}

function resolveKanbanFieldId(
  fields: Entity["fields"],
  kanbanFieldId: string | null | undefined,
): string | null {
  const requested =
    typeof kanbanFieldId === "string" ? kanbanFieldId.trim() : "";
  if (!requested) return null;
  const field = fields.find((item) => item.id === requested);
  if (!field) return null;
  if (field.type === "relation" || field.type === "belonging") return field.id;
  if (field.type === "list" && !field.listMultiple) return field.id;
  return null;
}

function resolveKanbanSumFieldId(
  fields: Entity["fields"],
  kanbanSumFieldId: string | null | undefined,
): string | null {
  return resolveEntityKanbanSumFieldId(fields, kanbanSumFieldId);
}

/** List / relation / belonging / relationGroups field used to group the table. */
function resolveTableParentFieldId(
  fields: Entity["fields"],
  _entityId: string,
  tableParentFieldId: unknown,
): string | null {
  const requested =
    typeof tableParentFieldId === "string" ? tableParentFieldId.trim() : "";
  if (!requested) return null;
  const field = fields.find((item) => item.id === requested);
  if (!field) return null;
  if (isEntityTableParentField(field)) return field.id;
  return null;
}

/**
 * Second grouping field inside each parent group.
 * Same id as parent is allowed only for `relationGroups` (nested level).
 */
function resolveTableSubgroupFieldId(
  fields: Entity["fields"],
  tableParentFieldId: string | null,
  tableSubgroupFieldId: unknown,
): string | null {
  if (!tableParentFieldId) return null;
  const requested =
    typeof tableSubgroupFieldId === "string" ? tableSubgroupFieldId.trim() : "";
  if (!requested) return null;
  const parentField = fields.find((item) => item.id === tableParentFieldId);
  if (!parentField || !isEntityTableParentField(parentField)) return null;
  if (requested === tableParentFieldId) {
    return parentField.type === "relationGroups" ? parentField.id : null;
  }
  const field = fields.find((item) => item.id === requested);
  if (!field) return null;
  if (isEntityTableParentField(field)) return field.id;
  return null;
}

/** Legacy entity-level list config → first list field (one-time migrate on load). */
function migrateLegacyListOptionsToFields(
  fields: EntityField[],
  legacy: {
    listOptions?: EntityListOption[];
    statuses?: EntityListOption[];
    listFixed?: boolean;
    statusesFixed?: boolean;
    listUseColors?: boolean;
  },
): EntityField[] {
  const legacyOptions = (legacy.listOptions ?? legacy.statuses ?? []).map(
    (option) => normalizeEntityListOption(option),
  );
  if (legacyOptions.length === 0) return fields;

  const primaryListId = fields.find((field) => field.type === "list")?.id;
  if (!primaryListId) return fields;

  const legacyFixed =
    typeof legacy.listFixed === "boolean"
      ? legacy.listFixed
      : Boolean(legacy.statusesFixed);
  const legacyColors = legacy.listUseColors !== false;

  return fields.map((field) => {
    if (field.id !== primaryListId) return field;
    if (field.listOptions.length > 0) return field;
    return normalizeEntityField({
      ...field,
      listOptions: legacyOptions,
      listFixed: legacyFixed,
      listUseColors: legacyColors,
    });
  });
}

export function normalizeEntity(
  entity: Omit<Entity, "nameTemplate" | "publishedVersion" | "createUpload"> & {
    nameTemplate?: string;
    publishedVersion?: number;
    createUpload?: Entity["createUpload"];
    listOptions?: EntityListOption[];
    statuses?: EntityListOption[];
    listFixed?: boolean;
    statusesFixed?: boolean;
    listUseColors?: boolean;
  },
): Entity {
  const tabs = ensureEntityTabs(
    (entity.tabs ?? []).map((tab) => normalizeEntityTab(tab)),
  );
  const hostTabIds = getEntityFieldsHostTabIds(tabs);
  const homeTabId = getEntityHomeFieldsTabId(tabs);
  const fields = ensureEntityNameField(
    entity.fields.map((field) => normalizeEntityField(field)),
  ).map((field) => {
    const normalized = normalizeEntityField(field);
    if (isEntityNameField(normalized)) return normalized;
    const tabId = getEntityFieldTabId(normalized);
    // Files/history/records/linked (or missing) tabs — re-attach to home,
    // keeping the field's group so layout is not flattened into «Общее».
    if (hostTabIds.size === 0 || hostTabIds.has(tabId)) return normalized;
    return normalizeEntityField({
      ...normalized,
      tabId: homeTabId,
    });
  });

  const withLegacyLists = migrateLegacyListOptionsToFields(fields, entity);

  const withSums = withLegacyLists.map((field) => {
    if (field.type !== "numberSum") return field;
    return normalizeEntityField({
      ...field,
      sumFieldIds: resolveEntitySumFieldIds(
        field.sumFieldIds,
        withLegacyLists,
        field.id,
      ),
    });
  });
  const resolvedFields = resolveEntityListDependencies(withSums);
  const tableParentFieldId = resolveTableParentFieldId(
    resolvedFields,
    entity.id,
    (entity as { tableParentFieldId?: unknown }).tableParentFieldId,
  );

  const views = normalizeEntityViews(entity.views);
  return {
    id: entity.id,
    name: entity.name.trim(),
    namePlural: entity.namePlural.trim(),
    description: entity.description.trim(),
    nameTemplate:
      typeof entity.nameTemplate === "string" ? entity.nameTemplate.trim() : "",
    views,
    defaultView: normalizeEntityDefaultView(
      views,
      (entity as { defaultView?: unknown }).defaultView,
    ),
    labels: normalizeEntityLabels((entity as { labels?: unknown }).labels),
    createdAtSettings: normalizeEntityCreatedAtSettings(
      (entity as { createdAtSettings?: unknown }).createdAtSettings,
    ),
    fields: resolvedFields,
    headerFieldId: resolveHeaderFieldId(resolvedFields, entity.headerFieldId),
    kanbanFieldId: resolveKanbanFieldId(resolvedFields, entity.kanbanFieldId),
    kanbanCardFieldIds: normalizeEntityKanbanCardFieldIds(
      resolvedFields,
      resolveKanbanFieldId(resolvedFields, entity.kanbanFieldId),
      (entity as { kanbanCardFieldIds?: unknown }).kanbanCardFieldIds,
    ),
    kanbanShowFilters: entity.kanbanShowFilters !== false,
    kanbanSumFieldId: resolveKanbanSumFieldId(
      resolvedFields,
      (entity as { kanbanSumFieldId?: unknown }).kanbanSumFieldId as
        string | null | undefined,
    ),
    tableMassSelection: entity.tableMassSelection === true,
    tableParentFieldId,
    tableSubgroupFieldId: resolveTableSubgroupFieldId(
      resolvedFields,
      tableParentFieldId,
      (entity as { tableSubgroupFieldId?: unknown }).tableSubgroupFieldId,
    ),
    tableNestedEntityId:
      typeof (entity as { tableNestedEntityId?: unknown })
        .tableNestedEntityId === "string"
        ? (
            entity as { tableNestedEntityId?: string }
          ).tableNestedEntityId!.trim() || null
        : null,
    tabs,
    fieldGroups: ensureEntityFieldGroups(entity.fieldGroups, resolvedFields),
    systemKey: normalizeSystemKey(entity.systemKey),
    locked: entity.locked === true,
    parentEntityId:
      typeof entity.parentEntityId === "string"
        ? entity.parentEntityId.trim() || null
        : null,
    recordColumns: normalizeEntityRecordColumns(
      (entity as { recordColumns?: unknown }).recordColumns,
    ),
    recordsDisplay: normalizeEntityRecordsDisplay(
      (entity as { recordsDisplay?: unknown }).recordsDisplay,
    ),
    timeTracking: normalizeEntityTimeTracking(entity.timeTracking),
    timeline: normalizeEntityTimeline(entity.timeline),
    pageLayout: normalizeEntityPageLayout(
      (entity as { pageLayout?: unknown }).pageLayout,
    ),
    publishedVersion: normalizeEntitySchemaVersion(
      (entity as { publishedVersion?: unknown }).publishedVersion,
    ),
    createUpload: resolveEntityCreateUpload(
      tabs,
      (entity as { createUpload?: unknown }).createUpload,
    ),
    records: (entity.records ?? []).map((record) =>
      normalizeEntityRecord(record),
    ),
  };
}

/** Structure only — records live in relational `entity_records`. */
export function toEntityStructure(entity: Entity) {
  const views = normalizeEntityViews(entity.views);
  const tableParentFieldId = resolveTableParentFieldId(
    entity.fields,
    entity.id,
    entity.tableParentFieldId,
  );
  return {
    id: entity.id,
    name: entity.name.trim(),
    namePlural: entity.namePlural.trim(),
    description: entity.description.trim(),
    nameTemplate: entity.nameTemplate?.trim() ?? "",
    views,
    defaultView: normalizeEntityDefaultView(views, entity.defaultView),
    labels: normalizeEntityLabels(entity.labels),
    createdAtSettings: normalizeEntityCreatedAtSettings(
      entity.createdAtSettings,
    ),
    fields: entity.fields.map((field) => normalizeEntityField(field)),
    headerFieldId: resolveHeaderFieldId(entity.fields, entity.headerFieldId),
    kanbanFieldId: resolveKanbanFieldId(entity.fields, entity.kanbanFieldId),
    kanbanCardFieldIds: normalizeEntityKanbanCardFieldIds(
      entity.fields,
      resolveKanbanFieldId(entity.fields, entity.kanbanFieldId),
      entity.kanbanCardFieldIds,
    ),
    kanbanShowFilters: entity.kanbanShowFilters !== false,
    kanbanSumFieldId: resolveKanbanSumFieldId(
      entity.fields,
      entity.kanbanSumFieldId,
    ),
    tableMassSelection: entity.tableMassSelection === true,
    tableParentFieldId,
    tableSubgroupFieldId: resolveTableSubgroupFieldId(
      entity.fields,
      tableParentFieldId,
      entity.tableSubgroupFieldId,
    ),
    tableNestedEntityId: entity.tableNestedEntityId?.trim() || null,
    tabs: ensureEntityTabs(entity.tabs.map((tab) => normalizeEntityTab(tab))),
    fieldGroups: ensureEntityFieldGroups(entity.fieldGroups, entity.fields),
    systemKey: normalizeSystemKey(entity.systemKey),
    locked: entity.locked === true,
    parentEntityId: entity.parentEntityId,
    recordColumns: normalizeEntityRecordColumns(entity.recordColumns),
    recordsDisplay: normalizeEntityRecordsDisplay(entity.recordsDisplay),
    timeTracking: normalizeEntityTimeTracking(entity.timeTracking),
    timeline: normalizeEntityTimeline(entity.timeline),
    pageLayout: normalizeEntityPageLayout(entity.pageLayout),
    createUpload: resolveEntityCreateUpload(entity.tabs, entity.createUpload),
  };
}

export function cloneDefaultEntityConfig(): EntityConfig {
  return {
    entities: defaultEntityConfig.entities.map((entity) =>
      normalizeEntity(entity),
    ),
  };
}

export function parseEntityConfig(value: unknown): EntityConfig {
  if (!isRecord(value) || !Array.isArray(value.entities)) {
    return cloneDefaultEntityConfig();
  }

  const entities: Entity[] = [];

  for (const item of value.entities) {
    if (!isRecord(item)) continue;
    if (typeof item.id !== "string" || item.id.trim().length === 0) continue;
    if (typeof item.name !== "string") continue;
    if (typeof item.namePlural !== "string") continue;

    const description =
      typeof item.description === "string" ? item.description : "";
    const fields = Array.isArray(item.fields)
      ? item.fields
          .map(parseField)
          .filter((field): field is EntityField => field !== null)
      : [];
    const rawListOptions = Array.isArray(item.listOptions)
      ? item.listOptions
      : Array.isArray(item.statuses)
        ? item.statuses
        : [];
    const listOptions = rawListOptions
      .map(parseListOption)
      .filter((option): option is EntityListOption => option !== null);
    const tabs = Array.isArray(item.tabs)
      ? item.tabs.map(parseTab).filter((tab): tab is EntityTab => tab !== null)
      : [];
    const fieldGroups = Array.isArray(item.fieldGroups)
      ? item.fieldGroups
          .map(parseFieldGroup)
          .filter((group): group is EntityFieldGroup => group !== null)
      : [];

    entities.push(
      normalizeEntity({
        id: item.id,
        name: item.name,
        namePlural: item.namePlural,
        description,
        nameTemplate:
          typeof item.nameTemplate === "string"
            ? item.nameTemplate
            : typeof item.name_template === "string"
              ? item.name_template
              : "",
        views: parseViews(item.views),
        defaultView: isEntityBrowseView(item.defaultView)
          ? item.defaultView
          : null,
        labels: normalizeEntityLabels(item.labels),
        createdAtSettings: normalizeEntityCreatedAtSettings(
          item.createdAtSettings,
        ),
        fields,
        headerFieldId:
          typeof item.headerFieldId === "string" ? item.headerFieldId : null,
        kanbanFieldId:
          typeof item.kanbanFieldId === "string" ? item.kanbanFieldId : null,
        kanbanCardFieldIds: Array.isArray(item.kanbanCardFieldIds)
          ? item.kanbanCardFieldIds
          : null,
        kanbanShowFilters: item.kanbanShowFilters !== false,
        kanbanSumFieldId:
          typeof item.kanbanSumFieldId === "string"
            ? item.kanbanSumFieldId
            : null,
        tableMassSelection: item.tableMassSelection === true,
        tableParentFieldId:
          typeof item.tableParentFieldId === "string"
            ? item.tableParentFieldId
            : null,
        tableSubgroupFieldId:
          typeof item.tableSubgroupFieldId === "string"
            ? item.tableSubgroupFieldId
            : null,
        tableNestedEntityId:
          typeof item.tableNestedEntityId === "string"
            ? item.tableNestedEntityId.trim() || null
            : null,
        tabs,
        fieldGroups,
        listOptions,
        listFixed:
          item.listFixed === true ||
          (item.listFixed === undefined && item.statusesFixed === true),
        listUseColors: item.listUseColors !== false,
        systemKey: normalizeSystemKey(item.systemKey),
        locked: item.locked === true,
        parentEntityId:
          typeof item.parentEntityId === "string"
            ? item.parentEntityId.trim() || null
            : null,
        recordColumns: normalizeEntityRecordColumns(item.recordColumns),
        recordsDisplay: normalizeEntityRecordsDisplay(item.recordsDisplay),
        timeTracking: normalizeEntityTimeTracking(item.timeTracking),
        timeline: normalizeEntityTimeline(item.timeline),
        pageLayout: normalizeEntityPageLayout(item.pageLayout),
        publishedVersion: normalizeEntitySchemaVersion(item.publishedVersion),
        createUpload: resolveEntityCreateUpload(tabs, item.createUpload),
        records: [],
      }),
    );
  }

  return { entities };
}
