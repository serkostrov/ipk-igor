import {
  normalizeEntityConditions,
  type EntityCondition,
} from "./condition";
import type {
  EntityDaysCountConfig,
  EntityFieldType,
  EntityNumberDecimals,
} from "./field";
import {
  formatEntityFieldScalarValue,
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  isEntityListOtherValue,
  parseEntityFieldFileValue,
  parseEntityListOtherText,
  parseEntityListValueIds,
  parseEntityRelationIds,
  serializeEntityRelationIds,
} from "./field";
export type {
  EntityDaysCountConfig,
  EntityDaysCountDayKind,
  EntityDaysCountValue,
  EntityFieldType,
  EntityNumberDecimals,
} from "./field";
export type { EntityFieldFileValue } from "./field";
export {
  ENTITY_DAYS_COUNT_KIND_OPTIONS,
  ENTITY_FIELD_TYPE_OPTIONS,
  createDefaultDaysCountConfig,
  entityFieldInputType,
  ENTITY_LIST_OTHER_OPTION_ID,
  entityListValueIncludesId,
  entityRelationIncludesId,
  asEntityDaysCountField,
  formatEntityDaysCountDisplay,
  formatEntityDecimalInputValue,
  formatEntityDecimalTotal,
  formatEntityFieldFilesSummary,
  formatEntityNumberDisplay,
  formatEntityNumberSumDisplay,
  formatEntityFieldScalarValue,
  formatEntityScalarFieldValue,
  getDaysCountDayKindLabel,
  getEntityContactHref,
  getEntityFieldDisplayName,
  resolveEntityFieldLabel,
  getEntityFieldNumericValue,
  getEntityFieldTypeLabel,
  getEntityRelationTargetId,
  getEntityAggregateValueFields,
  getEntitySummableFields,
  getEntityUrlHref,
  isEntityDaysCountField,
  isEntityDaysCountFilled,
  isEntityDaysCountStoredValue,
  isEntityDatetimeWithTime,
  shouldRenderDaysCountControl,
  isEntityFieldType,
  normalizeDaysCountConfig,
  parseEntityDaysCount,
  serializeEntityDaysCount,
  isEntityListOtherValue,
  isEntitySummableFieldType,
  isValidEntityEmail,
  normalizeEntityDecimalInput,
  ENTITY_NUMBER_DECIMALS_MAX,
  normalizeEntityNumberDecimals,
  entityNumberInputPlaceholder,
  getEntityFieldFractionDigits,
  normalizeEntityFieldInputValue,
  normalizeEntityPhoneValue,
  normalizeEntitySumFieldIds,
  normalizeEntityUnitSuffix,
  normalizeEntityUrlHref,
  parseEntityDecimal,
  parseEntityFieldFileValue,
  parseEntityListOtherText,
  parseEntityListValueIds,
  parseEntityRelationIds,
  resolveEntitySumFieldIds,
  serializeEntityDecimal,
  serializeEntityFieldFileValue,
  serializeEntityListOtherValue,
  serializeEntityListValueIds,
  serializeEntityRelationIds,
  sumEntityDecimalValues,
} from "./field";

export type EntityView = "table" | "kanban" | "timeline" | "internal";

/** Browseable list views (excludes `internal`). */
export type EntityBrowseView = Exclude<EntityView, "internal">;

export function isEntityBrowseView(value: unknown): value is EntityBrowseView {
  return value === "table" || value === "kanban" || value === "timeline";
}

/** Browse table tab: composable panels (aggregate / filters / records). */
export type EntityPagePanelType = "records" | "aggregate" | "filters";

export type EntityPageRecordsPanel = {
  id: string;
  type: "records";
  title: string | null;
  /** `kanban` groups the list by the entity kanban field. Default table. */
  mode?: "table" | "kanban";
};

/**
 * Cash-flow columns on the aggregate board: opening / income / expense / closing
 * for a period (datetime filter on `dateFieldId`). Amount is unsigned; sign
 * comes from the direction list options.
 */
export type EntityPageAggregateCashFlow = {
  dateFieldId: string;
  directionFieldId: string;
  incomeOptionIds: string[];
  expenseOptionIds: string[];
  amountFieldId: string;
};

export type EntityPageAggregatePanel = {
  id: string;
  type: "aggregate";
  title: string | null;
  /** List / relation fields — group keys (order = column order). */
  groupFieldIds: string[];
  /** Number fields to sum. */
  valueFieldIds: string[];
  showRecordCount: boolean;
  /** When set — show period balance columns instead of plain sums only. */
  cashFlow?: EntityPageAggregateCashFlow;
  /** Keep the summary independent of the page search and filters. */
  ignoreFilters?: boolean;
  /** Drop groups whose summed values are all zero. */
  hideZeroRows?: boolean;
};

export type EntityPageFiltersPanel = {
  id: string;
  type: "filters";
  title: string | null;
  /** `null` — all fields with showInFilters. */
  fieldIds: string[] | null;
  placement: "inline" | "sidebar";
};

export type EntityPagePanel =
  EntityPageRecordsPanel | EntityPageAggregatePanel | EntityPageFiltersPanel;

export type EntityPageRow = {
  id: string;
  /** CSS grid fractions, e.g. `[2, 1]`. */
  columns: number[];
  panelIds: string[];
};

export type EntityPageLayout = {
  rows: EntityPageRow[];
  panels: EntityPagePanel[];
};

/** «График»: bars from start to end, grouped and linked by dependencies. */
export type EntityTimelineConfig = {
  startFieldId: string;
  endFieldId: string;
  /** Leaf rows: list/relation field on this entity (e.g. «Статья»). */
  groupFieldId: string | null;
  /**
   * Group rows by a list/relation field of the related «Строки» record
   * (e.g. вид деятельности on the article).
   */
  clusterFieldId: string | null;
  /**
   * Split the table into sections by a list/relation field of the related
   * «Строки» record (e.g. приход / расход).
   */
  splitFieldId: string | null;
  /**
   * When grouping by a list/relation: show every option/record as a row,
   * including empty ones (not only groups that have items).
   */
  showAllGroupOptions: boolean;
  colorFieldId: string | null;
  /** Field shown as the bar label (`null` → record name). */
  labelFieldId: string | null;
  progressFieldId: string | null;
  dependenciesFieldId: string | null;
};

export type EntityListOption = {
  id: string;
  name: string;
  color: string;
  /**
   * When the owning list field depends on another field,
   * this option belongs to the given parent list option id
   * or related record id (for `relation` parents).
   */
  parentOptionId: string | null;
  /** Record is done: never overdue, counted in «Доля завершённых». */
  final?: boolean;
  /** Counted and highlighted as a problem. */
  problem?: boolean;
  /** Records with this option stay hidden until «Показать скрытые». */
  hiddenByDefault?: boolean;
};

export type EntityNumberSignColor = "positiveRed" | "positiveGreen";

/** Declared result of a `formula` field (drives filters, settings, editors). */
export type EntityFormulaResultType = "number" | "date" | "text";

/** `formula` field: arithmetic over this record's fields. */
export type EntityFormulaConfig = {
  /** Expression with `{{fieldId}}` references. */
  expression: string;
  decimals: EntityNumberDecimals;
  /**
   * Declared result kind. Default `"number"` when omitted (legacy configs).
   * `"date"` — ISO `YYYY-MM-DD` result; numeric settings do not apply.
   * `"text"` — plain string result (for example `DURATION`); numeric settings do not apply.
   */
  resultType?: EntityFormulaResultType;
  /**
   * Show a live calculated value in the create-record form.
   * Opt-in — blank drafts often have no operands yet.
   */
  showOnCreate?: boolean;
};

export const ENTITY_ROLLUP_AGGREGATIONS = [
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "countFinal",
  "percentFinal",
] as const;
export type EntityRollupAggregation =
  (typeof ENTITY_ROLLUP_AGGREGATIONS)[number];

/** Aggregation picker sections for rollup fields. */
export const ENTITY_ROLLUP_AGGREGATION_GROUPS: Array<{
  label: string;
  items: EntityRollupAggregation[];
}> = [
  {
    label: "Агрегаты",
    items: ["count", "sum", "avg", "min", "max"],
  },
  {
    label: "Завершённость",
    items: ["countFinal", "percentFinal"],
  },
];

/** `rollup` field: aggregate over records of another entity linked to this one. */
export type EntityRollupConfig = {
  sourceEntityId: string;
  /** Relation field on the source entity pointing to this entity. */
  linkFieldId: string;
  aggregation: EntityRollupAggregation;
  /** Numeric field (sum/avg/min/max) or list field (countFinal/percentFinal). */
  valueFieldId: string | null;
  conditions: EntityCondition[];
  decimals: EntityNumberDecimals;
};

/**
 * `relatedTimeHours` field: sum «Учёт времени» hours of related records.
 * - `relation` — forward link on this entity (ids stored here)
 * - `tab` — entity tab (`kind: "entity"`), children via `parentLinkFieldId`
 */
export type EntityRelatedTimeHoursConfig =
  | { source: "relation"; relationFieldId: string }
  | { source: "tab"; tabId: string };

/** `lookup` field: value of a field on the related record. */
export type EntityLookupConfig = {
  /**
   * Bridge on this entity: `relation`, nested-lookup of relations, or
   * `relationGroups` (reads record ids from the chosen level).
   */
  relationFieldId: string;
  /** Field of the related / nested entity (incl. whole `relationGroups`). */
  targetFieldId: string;
  /**
   * For a `relationGroups` bridge: 0 = «Строки», 1 = «Вложенные».
   * Default / omitted = deepest (вложенные).
   */
  relationGroupsDepth?: number;
  /**
   * Optional hop on the bridge target: `relation` or `relationGroups`.
   * When set, `targetFieldId` is resolved on the entity reached via this hop.
   */
  viaFieldId?: string;
  /**
   * For a `relationGroups` via-hop: 0 = «Строки», 1 = «Вложенные».
   * Default / omitted = deepest (вложенные).
   */
  viaRelationGroupsDepth?: number;
};

/** `dependencies` field: predecessors among records of the same entity. */
export type EntityDependenciesConfig = {
  /** Offer only records with the same value of this field (e.g. «Проект»). */
  sameFieldId: string | null;
};

/** How `relationGroups` cards are arranged in the form / read-only value. */
export type EntityRelationGroupsLayout = "row" | "column";

/**
 * Where a nesting level gets its candidates from.
 * - `entity` — catalog of an entity (optional limit via relation on parent)
 * - `field` — relation / list field on the previous level's entity
 */
export type EntityRelationGroupsLevelSource =
  | {
      kind: "entity";
      entityId: string | null;
      /** Relation field on the previous level's entity that limits candidates. */
      limitFieldId: string | null;
      /**
       * Narrows catalog options: conditions on this level's entity,
       * optional field matches against the previous level (or host record).
       */
      filter?: EntityRelationFilter | null;
    }
  | {
      kind: "field";
      /** Relation or list field id on the previous level's entity. */
      fieldId: string | null;
    };

/** One nesting level in a `relationGroups` field (ordered, depth = index). */
export type EntityRelationGroupsLevel = {
  id: string;
  source: EntityRelationGroupsLevelSource;
  /** Extra fields shown beside the record name (name is always shown). */
  displayFieldIds: string[];
  /** Prefill ids when a parent node is added (shared defaults for this level). */
  defaultIds: string[];
  /** How siblings at this level are arranged. Default `column`. */
  layout: EntityRelationGroupsLayout;
};

/**
 * `relationGroups` field: exactly two nesting levels —
 * «Строки» (index 0) and «Вложенные» (index 1).
 */
export type EntityRelationGroupsConfig = {
  levels: EntityRelationGroupsLevel[];
};

export type EntityFieldDefaultValue =
  | { kind: "today" }
  | { kind: "now" }
  | { kind: "currentUser" }
  | { kind: "value"; value: string };

/** Narrows relation options to matching target records. */
export type EntityRelationFilter = {
  /** target.[targetFieldId] must share a value with this.[sourceFieldId]. */
  matches: Array<{ targetFieldId: string; sourceFieldId: string }>;
  /** Extra conditions on target records. */
  conditions: EntityCondition[];
};

/** One mapping for legacy «Автозаполнение» stored on a bridge relation. */
export type EntityRelationAutofillMapping = {
  /** Field on the related (target) entity. */
  sourceFieldId: string;
  /** Field on this entity to write into. */
  targetFieldId: string;
};

/**
 * Legacy: mappings on a relation / belonging bridge field.
 * Prefer `autofillFrom` on the destination field.
 */
export type EntityRelationAutofillConfig = {
  mappings: EntityRelationAutofillMapping[];
};

/**
 * Destination field: where to take the value when the user clicks
 * «Автозаполнить» on `relationFieldId`.
 */
export type EntityFieldAutofillFrom = {
  /** Relation / belonging field on this entity (button lives there). */
  relationFieldId: string;
  /** Field on the related entity to copy from. */
  sourceFieldId: string;
};

/** «Контроль срока» of a date field. */
export type EntityDeadlineConfig = {
  /** List field whose final options mark the record done. */
  doneListFieldId: string | null;
  /** Boolean field that marks the record done. */
  doneBooleanFieldId: string | null;
  /** Boolean field that marks the date as preliminary. */
  preliminaryFieldId: string | null;
};

/** One input limit for a date field. Extensible list of rule kinds. */
export type EntityDatetimeRestrictionRule = {
  /** Value must not be earlier than another date-valued field on this entity. */
  kind: "notBeforeField";
  /**
   * Field with date value kind on the same entity
   * (datetime, date formula, lookup→date, period…).
   */
  fieldId: string | null;
};

/** «Ограничения» of a date field. */
export type EntityDatetimeRestrictionsConfig = {
  rules: EntityDatetimeRestrictionRule[];
};

/** One input limit for a number field. Extensible list of rule kinds. */
export type EntityNumberRestrictionRule = {
  /** Value must not exceed another number-valued field on this entity. */
  kind: "notAboveField";
  /**
   * Field with number value kind on the same entity
   * (number, formula, lookup→number, rollup, sum…).
   */
  fieldId: string | null;
};

/** «Ограничения» of a number field. */
export type EntityNumberRestrictionsConfig = {
  rules: EntityNumberRestrictionRule[];
};

export type EntityField = {
  id: string;
  name: string;
  type: EntityFieldType;
  hint: string;
  group: string;
  /** Tab that owns this field in the record layout. */
  tabId: string;
  required: boolean;
  /** System title field — cannot be edited or deleted. */
  locked: boolean;
  /**
   * Stable system field key (`name`, `email`, …).
   * When set, the field cannot be deleted and its type/key cannot change.
   */
  systemKey: string | null;
  showInTable: boolean;
  showInFilters: boolean;
  /** When false, the field is hidden on the record page/dialog. */
  showOnRecord: boolean;
  /**
   * When false, the field is hidden in the «new record» form
   * (still editable later on the record page). Required and title
   * fields are always shown on create. Formula / rollup / numberSum
   * are never shown on create regardless of this flag.
   */
  showOnCreate: boolean;
  /**
   * Participation in «Только свои».
   * `undefined` — relation / belonging to Users counts, lookup does not.
   * `true` / `false` — explicit override (a lookup opt-in, or a relation opt-out).
   */
  ownScope?: boolean;
  /**
   * When non-empty, the field is shown only if the record matches
   * all conditions (e.g. hide «Часы» unless «Тип расчета» is hours).
   * Hidden values are kept so lookups / formulas still resolve.
   */
  visibilityConditions: EntityCondition[];
  /** Number / numberSum fields: include column in the table totals row. */
  includeInTotal: boolean;
  /** Lower values appear earlier among table columns. */
  tableOrder: number;
  /**
   * Explicit share of the table data area (1–100), set by Excel-like
   * column resize on the entity table. `null` — auto (legacy min-width
   * weights, or split remainder when mixed with explicit columns).
   */
  tableWidthPercent: number | null;
  /** Target entity id for `relation` fields; otherwise null. */
  relationEntityId: string | null;
  /** When true, a relation field stores several linked record ids. */
  relationMultiple: boolean;
  /**
   * When true (multi relation to users): on create, each selected user gets
   * their own record of this entity with that single user in the field.
   */
  relationSpawnPerUser: boolean;
  /**
   * Relation / belonging: when the linked (parent) record is deleted, also
   * delete records of this entity that reference it via this field.
   * Example: Tasks→Project with this on → deleting a project removes its tasks.
   */
  relationCascadeDelete: boolean;
  /**
   * Optional unit suffix for `number` fields (e.g. «м/с», «м/с»).
   * Shown after the formatted number in display and input.
   */
  unitSuffix: string | null;
  /**
   * Fraction digits for `number` / `numberSum` (formula/rollup use nested
   * `decimals` on their own configs). Default 2.
   */
  decimals: EntityNumberDecimals;
  /** Source field ids for `numberSum` fields. */
  sumFieldIds: string[];
  /** Options for this field when `type === "list"` and not linked. */
  listOptions: EntityListOption[];
  /**
   * When set, this list field reuses options from another list field
   * (usually on a different entity). Local `listOptions` are ignored.
   */
  listSourceFieldId: string | null;
  /** When true, this list field is display-only (no inline dropdown). */
  listFixed: boolean;
  /**
   * When true (and `listFixed`), the field stores several option ids.
   * Nested under «Фиксировать» in list settings.
   */
  listMultiple: boolean;
  /**
   * When true (and not multiple), the list offers «Другое» with a free-text
   * input. Stored as `__other__:…` in the record value.
   */
  listAllowOther: boolean;
  /**
   * Parent field id on the same entity (`list` or `relation`). Child options
   * are filtered by the parent's selected value(s). Depth 1 only (list parent
   * must be independent). Works together with `listSourceFieldId` — sourced
   * options are still filtered by `parentOptionId`.
   */
  listDependsOnFieldId: string | null;
  /** When true, this list field shows color swatches. */
  listUseColors: boolean;
  /**
   * When true, the kanban board shows a «Без значения» column for records
   * without a selected option. Nested under list settings.
   */
  listShowEmptyValue: boolean;
  formula?: EntityFormulaConfig;
  rollup?: EntityRollupConfig;
  lookup?: EntityLookupConfig;
  relatedTimeHours?: EntityRelatedTimeHoursConfig;
  /** `daysCount` fields: ask for day kind vs fixed default. */
  daysCount?: EntityDaysCountConfig;
  dependencies?: EntityDependenciesConfig;
  relationGroups?: EntityRelationGroupsConfig;
  /**
   * Computed fields (lookup / formula / rollup / numberSum / timeHours /
   * relatedTimeHours): when the auto value is empty, allow storing a manual
   * value in `record.values`.
   */
  allowManualInput?: boolean;
  /**
   * Text field numbered by the database (`entity_record_numbering`): the
   * value is given on insert and never changes, so forms and copies skip it.
   */
  autoNumber?: boolean;
  /** Value prefilled for new records. */
  defaultValue?: EntityFieldDefaultValue;
  /** `relation` fields: which target records can be chosen. */
  relationFilter?: EntityRelationFilter;
  /**
   * Legacy bridge-side autofill mappings. Prefer `autofillFrom` on destinations.
   */
  relationAutofill?: EntityRelationAutofillConfig;
  /**
   * This field is filled from a related record when the user clicks
   * Auto-applied when `autofillFrom.relationFieldId` changes (and via button).
   */
  autofillFrom?: EntityFieldAutofillFrom;
  /** `datetime` fields: overdue / due-soon highlighting. */
  deadline?: EntityDeadlineConfig;
  /** `datetime` fields: input limits (e.g. not earlier than another date). */
  datetimeRestrictions?: EntityDatetimeRestrictionsConfig;
  /** `number` fields: input limits (e.g. not above another number). */
  numberRestrictions?: EntityNumberRestrictionsConfig;
  /** Number-like fields: show 0–100 values as a progress bar. */
  numberDisplay?: "progress";
  /** Number-like fields: color by sign (e.g. deviation above 0 — red). */
  numberSignColor?: EntityNumberSignColor;
  /**
   * When `type === "datetime"` and true, the field stores date + time.
   * When false — date only. Missing value on legacy fields means with time.
   */
  datetimeWithTime: boolean;
  /**
   * When `type === "boolean"` and true, the value is an interactive switch
   * in the table (toggle without opening the record).
   */
  booleanInline: boolean;
  colSpan: number;
  rowSpan: number;
};

export const ENTITY_NAME_FIELD_NAME = "Название";
export const ENTITY_OVERVIEW_TAB_ID = "overview";
export const ENTITY_OVERVIEW_TAB_NAME = "Обзор";

export function getEntityFieldTabId(
  field: Pick<EntityField, "tabId"> | { tabId?: string },
) {
  const tabId = typeof field.tabId === "string" ? field.tabId.trim() : "";
  return tabId.length > 0 ? tabId : ENTITY_OVERVIEW_TAB_ID;
}

export function createEntityNameField(id: string): EntityField {
  return {
    id,
    name: ENTITY_NAME_FIELD_NAME,
    type: "text",
    hint: "",
    group: "",
    tabId: ENTITY_OVERVIEW_TAB_ID,
    required: true,
    locked: true,
    systemKey: null,
    showInTable: true,
    showInFilters: true,
    showOnRecord: true,
    showOnCreate: true,
    visibilityConditions: [],
    includeInTotal: false,
    tableOrder: 0,
    tableWidthPercent: null,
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
    datetimeWithTime: false,
    booleanInline: false,
    colSpan: 4,
    rowSpan: 1,
  };
}

export function isEntityNameField(field: Pick<EntityField, "locked">) {
  return Boolean(field.locked);
}

/** Field protected as part of a system entity schema (or title). */
export function isSystemEntityField(
  field: Pick<EntityField, "locked" | "systemKey">,
) {
  return Boolean(field.locked) || Boolean(field.systemKey?.trim());
}

/**
 * Ensures every entity has exactly one locked «Название» field.
 * Preserves its position among siblings so create-form DnD can move it;
 * only a newly inserted title is prepended.
 */
export function ensureEntityNameField(fields: EntityField[]): EntityField[] {
  const withFlags = fields.map((field) => ({
    ...field,
    locked: Boolean(field.locked),
  }));

  let nameIndex = withFlags.findIndex((field) => field.locked);
  if (nameIndex < 0) {
    nameIndex = withFlags.findIndex(
      (field) =>
        field.name.trim().toLowerCase() ===
        ENTITY_NAME_FIELD_NAME.toLowerCase(),
    );
  }

  if (nameIndex < 0) {
    return [
      createEntityNameField(`field-${crypto.randomUUID()}`),
      ...withFlags.map((field) => ({ ...field, locked: false })),
    ];
  }

  const existing = withFlags[nameIndex]!;
  const customName =
    typeof existing.name === "string" ? existing.name.trim() : "";
  const nameField = {
    ...existing,
    name: customName.length > 0 ? customName : ENTITY_NAME_FIELD_NAME,
    type: "text" as const,
    required: true,
    locked: true,
    systemKey:
      typeof existing.systemKey === "string" && existing.systemKey.trim()
        ? existing.systemKey.trim()
        : (existing.systemKey ?? null),
    showInTable: true,
    showOnRecord: true,
    showOnCreate: true,
    visibilityConditions: [],
  };

  // Keep title where the caller put it (create-form order); unlock everyone else.
  return withFlags.map((field, index) =>
    index === nameIndex ? nameField : { ...field, locked: false },
  );
}

export function isEntityFieldVisibleOnRecord(
  field: Pick<EntityField, "showOnRecord" | "locked">,
) {
  if (isEntityNameField(field)) return true;
  return field.showOnRecord !== false;
}

/** Tabs shown on the record page (`showOnRecord` defaults to true). */
export function isEntityTabVisibleOnRecord(
  tab: Pick<EntityTab, "showOnRecord">,
) {
  return tab.showOnRecord !== false;
}

/** Fields shown in the create-record dialog (title + required always). */
export function isEntityFieldVisibleOnCreate(
  field: Pick<
    EntityField,
    "type" | "showOnCreate" | "required" | "locked" | "formula"
  >,
) {
  if (isEntityNameField(field)) return true;
  // Formula: opt-in live preview via formula.showOnCreate.
  // Required formulas always show — e.g. planned end date on create.
  if (field.type === "formula") {
    return field.required || field.formula?.showOnCreate === true;
  }
  // Rollup / numberSum / timeHours / relatedTimeHours stay hidden on create.
  if (
    field.type === "rollup" ||
    field.type === "numberSum" ||
    field.type === "timeHours" ||
    field.type === "relatedTimeHours"
  ) {
    return false;
  }
  if (field.required) return true;
  return field.showOnCreate !== false;
}

export type EntityRecord = {
  id: string;
  values: Record<string, string>;
  /** Linked Supabase Auth user id when this record is an account profile. */
  authUserId: string | null;
  /** Auth user who created the record (`entity_records.created_by`). */
  createdBy: string | null;
  /** Record creation timestamp (`entity_records.created_at`, ISO). */
  createdAt: string | null;
  /**
   * Published schema version this record was created on.
   * Never changes when newer versions are published.
   */
  schemaVersion: number;
};

export const ENTITY_FIELD_GROUP_AREA_OPTIONS = ["primary", "tab"] as const;
export type EntityFieldGroupArea =
  (typeof ENTITY_FIELD_GROUP_AREA_OPTIONS)[number];

/** Layout metadata for a field group (order + width in a 2-col grid). */
export type EntityFieldGroup = {
  name: string;
  colSpan: number;
  /** `primary` — always visible in «Основное»; `tab` — under the field tabs. */
  area: EntityFieldGroupArea;
  /**
   * Tab that owns this group when `area === "tab"`.
   * Empty custom groups without fields still stay on their tab.
   */
  tabId?: string;
  /** «Показатели»: tiles with large values instead of a field grid. */
  display?: "metrics";
  /** Hide the group title on the record page (editor still shows a label). */
  hideTitle?: boolean;
};

export const ENTITY_RECORDS_DISPLAY_OPTIONS = ["cards", "table"] as const;
export type EntityRecordsDisplay =
  (typeof ENTITY_RECORDS_DISPLAY_OPTIONS)[number];

export function normalizeEntityRecordsDisplay(
  value: unknown,
): EntityRecordsDisplay {
  return value === "table" ? "table" : "cards";
}

/** Timer and manual time entries written as records of another entity. */
export type EntityTimeTracking = {
  /** Entity whose records are time entries (e.g. «Учёт времени»). */
  entryEntityId: string;
  /** Entry relation to the tracked record. */
  linkFieldId: string;
  /** Entry relation to «Пользователи». */
  employeeFieldId: string;
  startFieldId: string;
  endFieldId: string;
  hoursFieldId: string;
  /** Entry list «Способ» and its options for timer / manual entries. */
  methodFieldId: string | null;
  timerOptionId: string | null;
  manualOptionId: string | null;
  commentFieldId: string | null;
  /** Timer only in these options of a list of the tracked entity (empty — any). */
  statusFieldId: string | null;
  statusOptionIds: string[];
  /** Max hours per employee and day for manual entries (0 — no limit). */
  dailyLimitHours: number;
  /** Tracked record fields copied into each entry. */
  context: Array<{ sourceFieldId: string; targetFieldId: string }>;
};

/**
 * Interface captions where the common wording doesn't fit. Every string is
 * optional; `{{entity}}` stands for the entity name.
 */
export type EntityLabels = {
  /** Captions of the browse view tabs (missing — the common ones). */
  views?: Partial<Record<EntityBrowseView, string>>;
  /** Caption of the row column in the timeline view (default «Записи»). */
  timelineRows?: string;
  /** Record dialog texts. */
  record?: {
    /** Create dialog title (default «Новая запись»). */
    create?: string;
    /** Edit dialog title (default «Редактировать запись»). */
    edit?: string;
    /**
     * What the dialog asks to fill, in genitive (default
     * «сущности «{{entity}}»»): «Заполните поля …», «Измените поля …».
     */
    fields?: string;
  };
};

/** Default prefix before the creation timestamp on the record page. */
export const DEFAULT_ENTITY_CREATED_AT_LABEL = "Создано";

/**
 * Reserved browse-filter key for system creation time
 * (`entity_records.created_at`, not a schema field).
 */
export const ENTITY_CREATED_AT_FILTER_ID = "__createdAt__";

/** Per-entity controls for the system creation timestamp. */
export type EntityCreatedAtSettings = {
  /**
   * Prefix of the stamp on the record page / filter label.
   * Empty — {@link DEFAULT_ENTITY_CREATED_AT_LABEL}.
   */
  label: string;
  /** Show the stamp at the bottom of the record page. Default on. */
  showOnRecord: boolean;
  /** Date-range filter on the entity browse page. Default off. */
  showInFilters: boolean;
};

export type Entity = {
  id: string;
  name: string;
  namePlural: string;
  description: string;
  /**
   * Title template for records: plain text + `{{fieldId}}` tokens from this
   * entity's fields. Empty — title is entered manually in the name field.
   */
  nameTemplate: string;
  views: EntityView[];
  /**
   * Browse view opened by default on the entity page.
   * `null` — first enabled browse view (table/kanban).
   */
  defaultView: EntityBrowseView | null;
  /** Interface captions that differ from the common ones. */
  labels?: EntityLabels | null;
  /**
   * System creation timestamp on the record page / browse filters.
   * Always present after normalize; optional on partial fixtures.
   */
  createdAtSettings?: EntityCreatedAtSettings | null;
  fields: EntityField[];
  /** Field shown in the compact header slot (next to title actions on the record page). */
  headerFieldId: string | null;
  /**
   * Field that drives kanban columns (`list` without multi, or `relation`).
   * `null` — pick the first eligible field in the UI.
   */
  kanbanFieldId: string | null;
  /**
   * Field ids shown on kanban cards (order preserved).
   * `null` — automatic defaults from header + table fields.
   */
  kanbanCardFieldIds: string[] | null;
  /**
   * Kanban view: show the browse filter bar (search + field filters).
   * Default `true`; can be turned off in kanban settings.
   */
  kanbanShowFilters: boolean;
  /**
   * Numeric field summed at the top of each kanban column.
   * `null` — no column sum.
   */
  kanbanSumFieldId: string | null;
  /**
   * Table view: show row checkboxes for bulk actions.
   * Selection is kept across pagination while the setting is on.
   */
  tableMassSelection: boolean;
  /**
   * Table view: single-choice list or relation field used to group rows.
   * When set, records are shown under their option / related record.
   * `null` — flat table. Mutually exclusive with `tableNestedEntityId`.
   */
  tableParentFieldId: string | null;
  /**
   * Table view: second grouping field inside each `tableParentFieldId` group.
   * Same candidate types as the parent field. Same id as parent is allowed
   * only for `relationGroups` (nested level «Вложенные»).
   * `null` — one level only. Cleared when parent / nested hierarchy is off.
   */
  tableSubgroupFieldId: string | null;
  /**
   * Table view (linked tab): nest records of this child entity under each row.
   * Child must be linked via an entity tab on this entity.
   * `null` — no nesting. Mutually exclusive with `tableParentFieldId`.
   */
  tableNestedEntityId: string | null;
  tabs: EntityTab[];
  /** Order, colSpan and area for named groups (excludes ungrouped «Основное» fields). */
  fieldGroups: EntityFieldGroup[];
  /**
   * Built-in entity key (`users`). When set, the entity cannot be deleted
   * and the key cannot be changed.
   */
  systemKey: string | null;
  /**
   * When true, schema editing is blocked in settings (fields, tabs, groups, meta).
   * Records can still be created and edited.
   */
  locked: boolean;
  /** Sub-entity owned by a parent entity tab — hidden from menu and settings list. */
  parentEntityId: string | null;
  /** Columns for record cards on a parent entity tab (sub-entities). */
  recordColumns: number;
  /** How linked records are shown on a parent entity tab. */
  recordsDisplay: EntityRecordsDisplay;
  timeTracking: EntityTimeTracking | null;
  timeline: EntityTimelineConfig | null;
  /**
   * Table-tab board: aggregate / filters / records panels.
   * `null` or empty — classic single table view.
   */
  pageLayout: EntityPageLayout | null;
  /**
   * Latest published schema version number.
   * New records receive this value as `schemaVersion`.
   */
  publishedVersion: number;
  /**
   * Create-dialog upload into a Files tab (not a `type: "file"` field).
   * `null` — no upload block on create.
   */
  createUpload: EntityFilesUploadTarget | null;
  records: EntityRecord[];
};

export function isSystemEntity(entity: Pick<Entity, "systemKey">) {
  return Boolean(entity.systemKey?.trim());
}

/** Schema editing locked in entity settings. */
export function isEntityLocked(entity: Pick<Entity, "locked">) {
  return Boolean(entity.locked);
}

export const ENTITY_TAB_KINDS = [
  "fields",
  "entity",
  "records",
  "files",
  "checklist",
  "history",
  "timeSessions",
  "automationTasks",
  "mirror",
] as const;
export type EntityTabKind = (typeof ENTITY_TAB_KINDS)[number];

/** Human-readable labels for tab kinds (settings, automation pickers). */
export const ENTITY_TAB_KIND_LABELS: Record<EntityTabKind, string> = {
  fields: "Поля",
  records: "Записи",
  files: "Файлы",
  checklist: "Чек-лист",
  history: "История",
  timeSessions: "Учёт времени",
  automationTasks: "Задания автоматизации",
  entity: "Сущность",
  mirror: "Из записи",
};

/** Tab kind picker sections in entity settings. */
export const ENTITY_TAB_KIND_GROUPS: Array<{
  label: string;
  items: EntityTabKind[];
}> = [
  {
    label: "На этой записи",
    items: [
      "fields",
      "records",
      "files",
      "checklist",
      "history",
      "timeSessions",
      "automationTasks",
    ],
  },
  {
    label: "Связанные данные",
    items: ["entity", "mirror"],
  },
];

export function normalizeEntityTabKind(value: unknown): EntityTabKind {
  return ENTITY_TAB_KINDS.includes(value as EntityTabKind)
    ? (value as EntityTabKind)
    : "fields";
}

export function getEntityTabKindLabel(kind: EntityTabKind) {
  return ENTITY_TAB_KIND_LABELS[kind];
}

/** Root folder template for `kind: "files"` tabs (seeded on new records). */
export type EntityTabDefaultFolder = {
  id: string;
  name: string;
  color: string;
};

/**
 * Upload target for files that land on an entity Files tab (create dialog /
 * automation task), not on a `type: "file"` field.
 */
export type EntityFilesUploadTarget = {
  /** Files tab id on the entity. */
  filesTabId: string;
  /**
   * Default-folder id from the tab (`EntityTabDefaultFolder.id`).
   * Empty string = root of the files tab («Без папки»).
   */
  folderId: string;
  /** Block submit/complete until the target folder has at least one file. */
  required: boolean;
};

export type EntityTab = {
  id: string;
  name: string;
  /** System overview tab — cannot be deleted. */
  locked: boolean;
  kind: EntityTabKind;
  /** For `kind: "entity"` — child entity shown on the record tab. */
  linkedEntityId: string | null;
  /** Relation field on the child entity that stores the parent record id. */
  parentLinkFieldId: string | null;
  /**
   * For `kind: "mirror"` — relation field on this entity whose value is the
   * source record to display.
   */
  sourceRelationFieldId: string | null;
  /**
   * For `kind: "mirror"` — tab id on the related entity to render for that
   * source record.
   */
  sourceTabId: string | null;
  /**
   * For `kind: "files"` — folders created at the root of each new record.
   * Empty for other tab kinds.
   */
  defaultFolders: EntityTabDefaultFolder[];
  /**
   * For `kind: "entity"` — at most one record may be added or linked.
   * The record is shown fully (not collapsed) with field layout from settings.
   */
  singleRecord: boolean;
  /** Show the linked record panel inside the overview of its parent. */
  showInOverview?: boolean;
  /**
   * For `kind: "entity"` — show linked records as a flat table on this tab,
   * ignoring the linked entity’s `tableParentFieldId` / nested hierarchy.
   * The entity’s own browse page keeps its grouping.
   */
  tableFlat: boolean;
  /**
   * For `kind: "entity"` — hide create/add on this tab from the parent record
   * page. The linked entity’s own browse page is unchanged.
   */
  disableCreate: boolean;
  /** When false, the tab is hidden on the record page (still editable in schema). */
  showOnRecord: boolean;
  /**
   * When non-empty, the tab is shown only if the record and the signed-in
   * user match every rule. Empty — the tab stays visible.
   */
  visibilityConditions?: EntityCondition[];
};

/** File attached to a note on a `kind: "records"` tab. */
export type EntityTabRecordAttachment = {
  id: string;
  name: string;
  storagePath?: string;
  mimeType?: string;
  size?: number;
  /** Local fallback when Storage is unavailable (small files only). */
  dataUrl?: string;
};

/** Explicit URL chip on a note (separate from auto-linkified text). */
export type EntityTabRecordLink = {
  id: string;
  url: string;
  /** Optional display label; empty → show the URL. */
  title: string | null;
};

/** A linked user inside a comment's text. */
export type EntityTabRecordMention = {
  userId: string;
  /** Zero-based range in Unicode code points, with an exclusive end. */
  start: number;
  end: number;
};

/** Free-form entries on a `kind: "records"` tab (stored on the parent record). */
export type EntityTabRecordEntry = {
  id: string;
  text: string;
  createdAt: string;
  /** Users record of the author (`null` for entries written before authors). */
  authorId: string | null;
  editedAt: string | null;
  attachments: EntityTabRecordAttachment[];
  links: EntityTabRecordLink[];
  mentions?: EntityTabRecordMention[];
  /** Id of the note this entry replies to; `null` for a top-level comment. */
  replyToId?: string | null;
};

/** Folder/file entries on a `kind: "files"` tab (metadata on the parent record). */
export type EntityTabFileEntry = {
  id: string;
  name: string;
  kind: "folder" | "file";
  /** `null` = root of the tab filesystem. */
  parentId: string | null;
  createdAt: string;
  /** Folder accent color (`#rrggbb`). */
  color?: string;
  /** Storage object path for uploaded files (Supabase Storage). */
  storagePath?: string;
  mimeType?: string;
  size?: number;
  /** Local fallback when Storage is unavailable (small files only). */
  dataUrl?: string;
  /**
   * Bound `tkp_price_revisions.id` for customer TKP document versions
   * (files under a «ТКП» folder on «Разбор ТКП»).
   */
  priceHistoryId?: string | null;
};

/** Lightweight steps on a `kind: "checklist"` tab (stored on the parent record). */
export type EntityTabChecklistItem = {
  id: string;
  title: string;
  isDone: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string | null;
  /** Users record of who last toggled/edited; null for legacy entries. */
  doneById?: string | null;
};

/** Max title length for a checklist item (matches ipk-new). */
export const ENTITY_TAB_CHECKLIST_TITLE_MAX = 500;

export function getEntityTabRecordsValueKey(tabId: string) {
  return `__tab_records__:${tabId}`;
}

export function getEntityTabFilesValueKey(tabId: string) {
  return `__tab_files__:${tabId}`;
}

export function getEntityTabChecklistValueKey(tabId: string) {
  return `__tab_checklist__:${tabId}`;
}

export function isEntityRecordsTab(tab: Pick<EntityTab, "kind">) {
  return tab.kind === "records";
}

export function isEntityFilesTab(tab: Pick<EntityTab, "kind">) {
  return tab.kind === "files";
}

export function isEntityChecklistTab(tab: Pick<EntityTab, "kind">) {
  return tab.kind === "checklist";
}

export function isEntityHistoryTab(tab: Pick<EntityTab, "kind">) {
  return tab.kind === "history";
}

export function isEntityTimeSessionsTab(tab: Pick<EntityTab, "kind">) {
  return tab.kind === "timeSessions";
}

export function isEntityAutomationTasksTab(tab: Pick<EntityTab, "kind">) {
  return tab.kind === "automationTasks";
}

export function isEntityMirrorTab(tab: Pick<EntityTab, "kind">) {
  return tab.kind === "mirror";
}

/** Tab with built-in content (notes, files, checklist, history, time) instead of fields. */
export function isEntityContentTab(tab: Pick<EntityTab, "kind">) {
  return (
    isEntityRecordsTab(tab) ||
    isEntityFilesTab(tab) ||
    isEntityChecklistTab(tab) ||
    isEntityHistoryTab(tab) ||
    isEntityTimeSessionsTab(tab) ||
    isEntityAutomationTasksTab(tab)
  );
}

/**
 * Tabs that roles can allow/deny in the ACL matrix.
 * Canonical overview (`id === overview`) stays always available when the entity
 * is readable. Extra field-layout tabs (e.g. tariff / salary on Users) are
 * configurable even if `locked` (locked only blocks deleting the tab in schema
 * settings — it must not hide the tab from role ACL).
 */
export function isRoleConfigurableTab(
  tab: Pick<EntityTab, "kind" | "id" | "locked" | "linkedEntityId">,
) {
  if (
    isEntityFilesTab(tab) ||
    isEntityRecordsTab(tab) ||
    isEntityChecklistTab(tab) ||
    isEntityHistoryTab(tab) ||
    isEntityTimeSessionsTab(tab) ||
    isEntityAutomationTasksTab(tab) ||
    tab.kind === "entity" ||
    isEntityMirrorTab(tab)
  ) {
    return true;
  }
  // Do not use isEntityOverviewTab(locked) — locked custom tabs (тариф / ЗП)
  // would otherwise stay always visible and missing from the role editor.
  return isEntityFieldsHostTab(tab) && tab.id !== ENTITY_OVERVIEW_TAB_ID;
}

/** Role-configurable tabs of an entity (stable order as in schema). */
export function getRoleConfigurableTabs<
  T extends Pick<EntityTab, "kind" | "id" | "locked" | "linkedEntityId">,
>(tabs: readonly T[]): T[] {
  return tabs.filter(isRoleConfigurableTab);
}

function parseEntityTabRecordAttachment(
  value: unknown,
): EntityTabRecordAttachment | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!id || !name) return null;
  const attachment: EntityTabRecordAttachment = { id, name };
  if (typeof record.storagePath === "string" && record.storagePath.trim()) {
    attachment.storagePath = record.storagePath.trim();
  }
  if (typeof record.mimeType === "string" && record.mimeType.trim()) {
    attachment.mimeType = record.mimeType.trim();
  }
  if (typeof record.size === "number" && Number.isFinite(record.size)) {
    attachment.size = Math.max(0, Math.floor(record.size));
  }
  if (typeof record.dataUrl === "string" && record.dataUrl.trim()) {
    attachment.dataUrl = record.dataUrl.trim();
  }
  if (!attachment.storagePath && !attachment.dataUrl) return null;
  return attachment;
}

function parseEntityTabRecordLink(value: unknown): EntityTabRecordLink | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  const url = typeof record.url === "string" ? record.url.trim() : "";
  if (!id || !url) return null;
  const title =
    typeof record.title === "string" && record.title.trim()
      ? record.title.trim()
      : null;
  return { id, url, title };
}

export function parseEntityTabRecordEntries(
  value: string | undefined,
): EntityTabRecordEntry[] {
  const raw = value?.trim() ?? "";
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item): EntityTabRecordEntry | null => {
        if (!item || typeof item !== "object") return null;
        const record = item as Record<string, unknown>;
        const id = typeof record.id === "string" ? record.id.trim() : "";
        const rawText = typeof record.text === "string" ? record.text : "";
        const text = rawText.trim();
        const createdAt =
          typeof record.createdAt === "string" ? record.createdAt.trim() : "";
        if (!id || !createdAt) return null;
        const attachments = Array.isArray(record.attachments)
          ? record.attachments
              .map(parseEntityTabRecordAttachment)
              .filter(
                (entry): entry is EntityTabRecordAttachment => entry != null,
              )
          : [];
        const links = Array.isArray(record.links)
          ? record.links
              .map(parseEntityTabRecordLink)
              .filter((entry): entry is EntityTabRecordLink => entry != null)
          : [];
        if (!text && attachments.length === 0 && links.length === 0)
          return null;
        const authorId =
          typeof record.authorId === "string" && record.authorId.trim()
            ? record.authorId.trim()
            : null;
        const editedAt =
          typeof record.editedAt === "string" && record.editedAt.trim()
            ? record.editedAt.trim()
            : null;
        const mentions = Array.isArray(record.mentions)
          ? parseEntityTabRecordMentions(record.mentions, rawText)
          : undefined;
        const replyToId =
          typeof record.replyToId === "string" && record.replyToId.trim()
            ? record.replyToId.trim()
            : null;
        return {
          id,
          text,
          createdAt,
          authorId,
          editedAt,
          attachments,
          links,
          mentions,
          replyToId,
        };
      })
      .filter((item): item is EntityTabRecordEntry => item != null);
  } catch {
    return [];
  }
}

function parseEntityTabRecordMentions(
  mentions: unknown[],
  rawText: string,
): EntityTabRecordMention[] {
  const text = Array.from(rawText.trim());
  const leading = Array.from(
    rawText.slice(0, rawText.length - rawText.trimStart().length),
  ).length;
  const result: EntityTabRecordMention[] = [];
  for (const value of mentions) {
    if (!value || typeof value !== "object") continue;
    const { userId, start, end } = value as Record<string, unknown>;
    if (
      typeof userId !== "string" ||
      !userId.trim() ||
      typeof start !== "number" ||
      !Number.isInteger(start) ||
      typeof end !== "number" ||
      !Number.isInteger(end)
    )
      continue;
    const first = start - leading;
    const last = end - leading;
    if (
      first < (result.at(-1)?.end ?? 0) ||
      last <= first + 1 ||
      last > text.length ||
      text[first] !== "@"
    )
      continue;
    result.push({ userId, start: first, end: last });
  }
  return result;
}

export function serializeEntityTabRecordEntries(
  entries: readonly EntityTabRecordEntry[],
) {
  return JSON.stringify(
    entries.map((entry) => {
      const next: Record<string, unknown> = {
        id: entry.id,
        text: entry.text,
        createdAt: entry.createdAt,
        authorId: entry.authorId,
        editedAt: entry.editedAt,
      };
      if (entry.attachments.length > 0) next.attachments = entry.attachments;
      if (entry.links.length > 0) next.links = entry.links;
      if (entry.mentions?.length) next.mentions = entry.mentions;
      if (entry.replyToId) next.replyToId = entry.replyToId;
      return next;
    }),
  );
}

export function parseEntityTabFileEntries(
  value: string | undefined,
): EntityTabFileEntry[] {
  const raw = value?.trim() ?? "";
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const record = item as Record<string, unknown>;
        const id = typeof record.id === "string" ? record.id.trim() : "";
        const name = typeof record.name === "string" ? record.name.trim() : "";
        const kind =
          record.kind === "folder" || record.kind === "file"
            ? record.kind
            : null;
        const createdAt =
          typeof record.createdAt === "string" ? record.createdAt.trim() : "";
        if (!id || !name || !kind || !createdAt) return null;

        const parentRaw = record.parentId;
        const parentId =
          typeof parentRaw === "string" && parentRaw.trim().length > 0
            ? parentRaw.trim()
            : null;

        const entry: EntityTabFileEntry = {
          id,
          name,
          kind,
          parentId,
          createdAt,
        };

        if (kind === "folder") {
          if (typeof record.color === "string" && record.color.trim()) {
            entry.color = normalizeListColor(record.color);
          }
        }

        if (kind === "file") {
          if (typeof record.storagePath === "string" && record.storagePath) {
            entry.storagePath = record.storagePath;
          }
          if (typeof record.mimeType === "string" && record.mimeType) {
            entry.mimeType = record.mimeType;
          }
          if (typeof record.size === "number" && Number.isFinite(record.size)) {
            entry.size = Math.max(0, Math.round(record.size));
          }
          if (typeof record.dataUrl === "string" && record.dataUrl) {
            entry.dataUrl = record.dataUrl;
          }
          if (
            typeof record.priceHistoryId === "string" &&
            record.priceHistoryId.trim()
          ) {
            entry.priceHistoryId = record.priceHistoryId.trim();
          } else if (record.priceHistoryId === null) {
            entry.priceHistoryId = null;
          }
        }

        return entry;
      })
      .filter((item): item is EntityTabFileEntry => item != null);
  } catch {
    return [];
  }
}

export function serializeEntityTabFileEntries(
  entries: readonly EntityTabFileEntry[],
) {
  return JSON.stringify(entries);
}

function compareChecklistItems(
  a: EntityTabChecklistItem,
  b: EntityTabChecklistItem,
) {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return a.createdAt.localeCompare(b.createdAt);
}

export function parseEntityTabChecklistItems(
  value: string | undefined,
): EntityTabChecklistItem[] {
  const raw = value?.trim() ?? "";
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const items: EntityTabChecklistItem[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id.trim() : "";
      const title = typeof record.title === "string" ? record.title.trim() : "";
      const createdAt =
        typeof record.createdAt === "string" ? record.createdAt.trim() : "";
      if (!id || !title || !createdAt) continue;
      const sortOrder =
        typeof record.sortOrder === "number" &&
        Number.isFinite(record.sortOrder)
          ? Math.max(0, Math.floor(record.sortOrder))
          : 0;
      const updatedAt =
        typeof record.updatedAt === "string" && record.updatedAt.trim()
          ? record.updatedAt.trim()
          : null;
      const doneById =
        typeof record.doneById === "string" && record.doneById.trim()
          ? record.doneById.trim()
          : null;
      const next: EntityTabChecklistItem = {
        id,
        title: title.slice(0, ENTITY_TAB_CHECKLIST_TITLE_MAX),
        isDone: record.isDone === true,
        sortOrder,
        createdAt,
        updatedAt,
      };
      if (doneById) next.doneById = doneById;
      items.push(next);
    }
    return items.sort(compareChecklistItems);
  } catch {
    return [];
  }
}

export function serializeEntityTabChecklistItems(
  items: readonly EntityTabChecklistItem[],
) {
  return JSON.stringify(
    [...items].sort(compareChecklistItems).map((item) => {
      const next: Record<string, unknown> = {
        id: item.id,
        title: item.title,
        isDone: item.isDone,
        sortOrder: item.sortOrder,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      };
      if (item.doneById) next.doneById = item.doneById;
      return next;
    }),
  );
}

/** Done / total counts for tab labels and progress chips. */
export function getEntityTabChecklistProgress(
  items: readonly EntityTabChecklistItem[],
) {
  const total = items.length;
  let done = 0;
  for (const item of items) {
    if (item.isDone) done += 1;
  }
  return { done, total };
}

/**
 * Multi-file field value: same entry shape as files tabs.
 * Legacy singular `{ name, storagePath, … }` is wrapped into one entry.
 */
export function parseEntityFieldFileEntries(
  value: string | undefined,
): EntityTabFileEntry[] {
  const raw = value?.trim() ?? "";
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parseEntityTabFileEntries(raw);
    }
    if (!parsed || typeof parsed !== "object") return [];

    const legacy = parseEntityFieldFileValue(raw);
    if (!legacy) return [];

    const stableId =
      legacy.storagePath?.trim() ||
      (legacy.dataUrl ? `data:${legacy.name}` : `legacy:${legacy.name}`);

    const entry: EntityTabFileEntry = {
      id: stableId,
      name: legacy.name,
      kind: "file",
      parentId: null,
      createdAt: new Date(0).toISOString(),
    };
    if (legacy.storagePath) entry.storagePath = legacy.storagePath;
    if (legacy.dataUrl) entry.dataUrl = legacy.dataUrl;
    if (legacy.mimeType) entry.mimeType = legacy.mimeType;
    if (legacy.size != null) entry.size = legacy.size;
    return [entry];
  } catch {
    return [];
  }
}

export function serializeEntityFieldFileEntries(
  entries: readonly EntityTabFileEntry[],
) {
  if (entries.length === 0) return "";
  return JSON.stringify(entries);
}

export function countEntityFieldFiles(entries: readonly EntityTabFileEntry[]) {
  return entries.reduce(
    (count, entry) => count + (entry.kind === "file" ? 1 : 0),
    0,
  );
}

export function formatEntityFileSize(bytes: number | undefined) {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function createEntityOverviewTab(): EntityTab {
  return {
    id: ENTITY_OVERVIEW_TAB_ID,
    name: ENTITY_OVERVIEW_TAB_NAME,
    locked: true,
    kind: "fields",
    linkedEntityId: null,
    parentLinkFieldId: null,
    sourceRelationFieldId: null,
    sourceTabId: null,
    defaultFolders: [],
    singleRecord: false,
    tableFlat: false,
    disableCreate: false,
    showOnRecord: true,
    visibilityConditions: [],
  };
}

export function isEntitySubEntity(entity: Pick<Entity, "parentEntityId">) {
  return (
    typeof entity.parentEntityId === "string" &&
    entity.parentEntityId.trim().length > 0
  );
}

/** Root entity used only for relations/settings — no menu section. */
export function isEntityInternal(entity: Pick<Entity, "views">) {
  return entity.views.includes("internal");
}

/** Browse views for EntityPage tabs (ignores `internal`). */
export function getEntityBrowseViews(
  views: readonly EntityView[],
): EntityBrowseView[] {
  const unique: EntityBrowseView[] = [];
  for (const view of views) {
    if (!isEntityBrowseView(view) || unique.includes(view)) continue;
    unique.push(view);
  }
  return unique;
}

export function normalizeEntityDefaultView(
  views: readonly EntityView[],
  value: unknown,
): EntityBrowseView | null {
  if (views.includes("internal")) return null;
  const browse = getEntityBrowseViews(views);
  if (browse.length === 0) return null;
  if (isEntityBrowseView(value) && browse.includes(value)) return value;
  return null;
}

/** Resolved browse view to open first on the entity page. */
export function resolveEntityDefaultView(
  entity: Pick<Entity, "views" | "defaultView">,
): EntityBrowseView {
  const browse = getEntityBrowseViews(entity.views);
  if (browse.length === 0) return "table";
  if (entity.defaultView && browse.includes(entity.defaultView)) {
    return entity.defaultView;
  }
  return browse[0]!;
}

export function isEntityTabWithLinkedEntity(
  tab: Pick<EntityTab, "kind" | "linkedEntityId">,
) {
  return tab.kind === "entity" && Boolean(tab.linkedEntityId?.trim());
}

export function isEntityTabWithMirrorSource(
  tab: Pick<EntityTab, "kind" | "sourceRelationFieldId" | "sourceTabId">,
) {
  return (
    isEntityMirrorTab(tab) &&
    Boolean(tab.sourceRelationFieldId?.trim()) &&
    Boolean(tab.sourceTabId?.trim())
  );
}

/** Tabs that can host field layout in entity settings. */
export function isEntityFieldsHostTab(
  tab: Pick<EntityTab, "kind" | "linkedEntityId">,
) {
  return (
    !isEntityContentTab(tab) &&
    !isEntityMirrorTab(tab) &&
    !isEntityTabWithLinkedEntity(tab)
  );
}

/** Resolved mirror target for a host record (related record + its tab). */
export type EntityMirrorTabResolution = {
  relationField: EntityField;
  sourceEntity: Entity;
  sourceTab: EntityTab;
  sourceRecordId: string | null;
  sourceRecord: EntityRecord | null;
};

/**
 * Resolve which related record/tab a mirror tab should show for `hostRecord`.
 * Returns `null` when the mirror config itself is invalid.
 */
export function resolveEntityMirrorTab(
  tab: Pick<EntityTab, "kind" | "sourceRelationFieldId" | "sourceTabId">,
  hostEntity: Pick<Entity, "fields">,
  hostRecord: Pick<EntityRecord, "values">,
  entities: Entity[],
  source?: RecordSource,
): EntityMirrorTabResolution | null {
  if (!isEntityTabWithMirrorSource(tab)) return null;
  const relationField =
    hostEntity.fields.find(
      (field) =>
        field.id === tab.sourceRelationFieldId && field.type === "relation",
    ) ?? null;
  if (!relationField) return null;
  const targetId = getEntityRelationTargetId(relationField);
  if (!targetId) return null;
  const sourceEntity =
    entities.find((entity) => entity.id === targetId) ?? null;
  if (!sourceEntity) return null;
  const sourceTab =
    sourceEntity.tabs.find((item) => item.id === tab.sourceTabId) ?? null;
  if (!sourceTab || isEntityMirrorTab(sourceTab)) return null;
  const sourceRecordId =
    parseEntityRelationIds(hostRecord.values[relationField.id] ?? "")[0] ??
    null;
  const sourceRecord = sourceRecordId
    ? (source?.getRecord(sourceEntity.id, sourceRecordId) ??
      sourceEntity.records.find((item) => item.id === sourceRecordId) ??
      null)
    : null;
  return {
    relationField,
    sourceEntity,
    sourceTab,
    sourceRecordId,
    sourceRecord,
  };
}

/** Real fields-host tab ids from the entity — never invents a missing «Обзор». */
export function getEntityFieldsHostTabIds(
  tabs: Array<Pick<EntityTab, "id" | "kind" | "linkedEntityId">>,
) {
  return new Set(tabs.filter(isEntityFieldsHostTab).map((tab) => tab.id));
}

/**
 * Home tab for «Общее» and orphan fields: «Обзор» if present, else the first
 * fields tab. Falls back to overview id only when no fields tab exists yet.
 */
export function getEntityHomeFieldsTabId(
  tabs: Array<Pick<EntityTab, "id" | "kind" | "linkedEntityId" | "locked">>,
) {
  const overview = tabs.find((tab) => isEntityOverviewTab(tab));
  if (overview) return overview.id;
  const host = tabs.find((tab) => isEntityFieldsHostTab(tab));
  return host?.id ?? ENTITY_OVERVIEW_TAB_ID;
}

export function getVisibleEntities(entities: Entity[]) {
  return entities.filter((entity) => !isEntitySubEntity(entity));
}

export function isEntityParentLinkField(
  field: EntityField,
  parentLinkFieldId: string | null | undefined,
) {
  return (
    typeof parentLinkFieldId === "string" &&
    parentLinkFieldId.length > 0 &&
    field.id === parentLinkFieldId
  );
}

/** System relation fields used by entity tabs (`parentLinkFieldId` on the linked entity). */
export function getEntityTabLinkFieldIds(
  entityId: string,
  entities: Array<Pick<Entity, "tabs">>,
) {
  const ids = new Set<string>();
  for (const entity of entities) {
    for (const tab of entity.tabs) {
      if (
        !isEntityTabWithLinkedEntity(tab) ||
        tab.linkedEntityId !== entityId ||
        !tab.parentLinkFieldId
      ) {
        continue;
      }
      ids.add(tab.parentLinkFieldId);
    }
  }
  return ids;
}

export const ENTITY_RECORD_COLUMN_OPTIONS = [1, 2, 3] as const;
export type EntityRecordColumns = (typeof ENTITY_RECORD_COLUMN_OPTIONS)[number];

export function normalizeEntityRecordColumns(
  value: unknown,
): EntityRecordColumns {
  const numeric = typeof value === "number" ? value : Number(value);
  if (numeric === 1 || numeric === 2 || numeric === 3) return numeric;
  return 2;
}

/**
 * Canonical overview tab. `locked` on any other tab only blocks deleting it
 * in the schema editor — it must not collapse that tab into «Обзор»
 * (tariff / salary tabs on Users were disappearing from the role matrix).
 */
export function isEntityOverviewTab(tab: Pick<EntityTab, "id">) {
  return tab.id === ENTITY_OVERVIEW_TAB_ID;
}

export function normalizeEntityTabDefaultFolders(
  value: unknown,
): EntityTabDefaultFolder[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: EntityTabDefaultFolder[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      name,
      color: normalizeListColor(
        typeof record.color === "string"
          ? record.color
          : DEFAULT_ENTITY_FOLDER_COLOR,
      ),
    });
  }
  return result;
}

/** File entries for a files tab root from configured default folders. */
export function buildEntityTabDefaultFileEntries(
  folders: readonly EntityTabDefaultFolder[],
  createdAt = new Date().toISOString(),
): EntityTabFileEntry[] {
  return folders.map((folder) => ({
    id: crypto.randomUUID(),
    name: folder.name,
    kind: "folder" as const,
    parentId: null,
    createdAt,
    color: normalizeListColor(folder.color),
  }));
}

export function normalizeEntityTab(
  tab: Omit<
    EntityTab,
    | "defaultFolders"
    | "sourceRelationFieldId"
    | "sourceTabId"
    | "singleRecord"
    | "tableFlat"
    | "disableCreate"
    | "showOnRecord"
    | "visibilityConditions"
  > & {
    defaultFolders?: EntityTabDefaultFolder[] | unknown;
    sourceRelationFieldId?: string | null;
    sourceTabId?: string | null;
    singleRecord?: boolean;
    tableFlat?: boolean;
    disableCreate?: boolean;
    showOnRecord?: boolean;
    visibilityConditions?: EntityCondition[] | unknown;
  },
): EntityTab {
  const isOverview = isEntityOverviewTab(tab);
  const locked = isOverview || Boolean(tab.locked);
  const name = typeof tab.name === "string" ? tab.name.trim() : "";
  const kind: EntityTabKind = isOverview
    ? "fields"
    : normalizeEntityTabKind(tab.kind);
  const linkedEntityId =
    kind === "entity" && typeof tab.linkedEntityId === "string"
      ? tab.linkedEntityId.trim() || null
      : null;
  const parentLinkFieldId =
    kind === "entity" && typeof tab.parentLinkFieldId === "string"
      ? tab.parentLinkFieldId.trim() || null
      : null;
  const sourceRelationFieldId =
    kind === "mirror" && typeof tab.sourceRelationFieldId === "string"
      ? tab.sourceRelationFieldId.trim() || null
      : null;
  const sourceTabId =
    kind === "mirror" && typeof tab.sourceTabId === "string"
      ? tab.sourceTabId.trim() || null
      : null;
  const defaultFolders =
    kind === "files"
      ? normalizeEntityTabDefaultFolders(tab.defaultFolders)
      : [];
  const singleRecord = kind === "entity" && Boolean(tab.singleRecord);
  const tableFlat = kind === "entity" && Boolean(tab.tableFlat);
  const disableCreate = kind === "entity" && Boolean(tab.disableCreate);
  const showOnRecord = tab.showOnRecord !== false;
  const visibilityConditions = normalizeEntityConditions(
    tab.visibilityConditions,
  );
  return {
    id: isOverview ? ENTITY_OVERVIEW_TAB_ID : tab.id,
    name:
      name.length > 0
        ? name
        : isOverview
          ? ENTITY_OVERVIEW_TAB_NAME
          : "Без названия",
    locked,
    kind,
    linkedEntityId: isOverview ? null : linkedEntityId,
    parentLinkFieldId: isOverview ? null : parentLinkFieldId,
    sourceRelationFieldId: isOverview ? null : sourceRelationFieldId,
    sourceTabId: isOverview ? null : sourceTabId,
    defaultFolders,
    singleRecord,
    ...(singleRecord && tab.showInOverview ? { showInOverview: true } : {}),
    tableFlat,
    disableCreate,
    showOnRecord,
    visibilityConditions,
  };
}

/**
 * Keeps «Обзор» first when present.
 * If overview was removed but other tabs remain, do not recreate it.
 * Empty list falls back to a fresh overview tab.
 */
export function ensureEntityTabs(tabs: EntityTab[]): EntityTab[] {
  const normalized = tabs.map((tab) => normalizeEntityTab(tab));
  const overview = normalized.find((tab) => isEntityOverviewTab(tab));
  const custom = normalized.filter((tab) => !isEntityOverviewTab(tab));
  if (overview) {
    return [normalizeEntityTab(overview), ...custom];
  }
  if (custom.length > 0) return custom;
  return [createEntityOverviewTab()];
}

export function getEntityHeaderField(entity: Entity): EntityField | null {
  if (!entity.headerFieldId) return null;
  const field = entity.fields.find((item) => item.id === entity.headerFieldId);
  if (!field || isEntityNameField(field)) return null;
  return field;
}

/** Fields that can drive kanban columns: single list or relation. */
export function isEntityKanbanGroupField(
  field: Pick<EntityField, "type" | "listMultiple">,
) {
  if (field.type === "relation") return true;
  return field.type === "list" && !field.listMultiple;
}

export function getEntityKanbanGroupFields(entity: Pick<Entity, "fields">) {
  return entity.fields.filter((field) => isEntityKanbanGroupField(field));
}

/** Numeric fields that can be totaled per kanban column. */
export function isEntityKanbanSumField(
  field: Pick<EntityField, "type" | "formula">,
) {
  if (
    field.type === "number" ||
    field.type === "numberSum" ||
    field.type === "rollup"
  ) {
    return true;
  }
  if (field.type !== "formula") return false;
  // Default formula result is number when `resultType` is unset.
  return (
    field.formula?.resultType !== "date" && field.formula?.resultType !== "text"
  );
}

export function getEntityKanbanSumFields(entity: Pick<Entity, "fields">) {
  return entity.fields.filter((field) => isEntityKanbanSumField(field));
}

export function resolveEntityKanbanFieldId(
  fields: EntityField[],
  kanbanFieldId: string | null | undefined,
): string | null {
  const candidates = fields.filter((field) => isEntityKanbanGroupField(field));
  if (candidates.length === 0) return null;
  const requested =
    typeof kanbanFieldId === "string" ? kanbanFieldId.trim() : "";
  if (requested && candidates.some((field) => field.id === requested)) {
    return requested;
  }
  return candidates[0]!.id;
}

export function resolveEntityKanbanSumFieldId(
  fields: EntityField[],
  kanbanSumFieldId: string | null | undefined,
): string | null {
  const requested =
    typeof kanbanSumFieldId === "string" ? kanbanSumFieldId.trim() : "";
  if (!requested) return null;
  const field = fields.find((item) => item.id === requested);
  if (!field || !isEntityKanbanSumField(field)) return null;
  return field.id;
}

export function getEntityKanbanField(entity: Entity): EntityField | null {
  const fieldId = resolveEntityKanbanFieldId(
    entity.fields,
    entity.kanbanFieldId,
  );
  if (!fieldId) return null;
  return entity.fields.find((field) => field.id === fieldId) ?? null;
}

/** Max fields rendered under the title on a kanban card. */
export const ENTITY_KANBAN_CARD_FIELD_LIMIT = 6;

export function getEntityKanbanCardFieldCandidates(
  entity: Pick<Entity, "fields"> & Partial<Pick<Entity, "fieldGroups">>,
): EntityField[] {
  const isCandidate = (field: EntityField) =>
    !isEntityNameField(field) &&
    field.type !== "textarea" &&
    field.type !== "file";

  // Same group/layout order as on the entity record form.
  return groupEntityFields(entity.fields, entity.fieldGroups)
    .flatMap((group) => group.fields)
    .filter(isCandidate);
}

export function normalizeEntityKanbanCardFieldIds(
  fields: EntityField[],
  _groupFieldId: string | null,
  value: unknown,
): string[] | null {
  if (value == null) return null;
  if (!Array.isArray(value)) return null;
  const allowed = new Set(
    getEntityKanbanCardFieldCandidates({ fields }).map((field) => field.id),
  );
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !allowed.has(item) || seen.has(item)) {
      continue;
    }
    seen.add(item);
    ids.push(item);
    if (ids.length >= ENTITY_KANBAN_CARD_FIELD_LIMIT) break;
  }
  return ids;
}

export function resolveEntityKanbanCardFields(
  entity: Entity,
  groupFieldId: string | null,
): EntityField[] {
  const candidates = getEntityKanbanCardFieldCandidates(entity);
  const byId = new Map(candidates.map((field) => [field.id, field]));

  if (entity.kanbanCardFieldIds != null) {
    const selected = new Set(entity.kanbanCardFieldIds);
    return candidates
      .filter((field) => selected.has(field.id))
      .slice(0, ENTITY_KANBAN_CARD_FIELD_LIMIT);
  }

  const header = getEntityHeaderField(entity);
  const result: EntityField[] = [];
  if (header && header.id !== groupFieldId && byId.has(header.id)) {
    result.push(header);
  }
  for (const field of getEntityTableFields(entity.fields)) {
    if (result.length >= ENTITY_KANBAN_CARD_FIELD_LIMIT) break;
    if (
      field.id === groupFieldId ||
      !byId.has(field.id) ||
      result.some((item) => item.id === field.id)
    ) {
      continue;
    }
    result.push(field);
  }
  return result;
}

export type EntityKanbanColumn = {
  id: string;
  label: string;
  color?: string;
};

/** Sentinel column id for records without a group value (not stored as-is). */
export const ENTITY_KANBAN_EMPTY_COLUMN_ID = "__kanban_empty__";

export function getEntityKanbanColumns(
  field: EntityField | null,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields" | "records">>,
): EntityKanbanColumn[] {
  if (!field) return [];

  if (field.type === "list") {
    const options = resolveEntityListFieldOptions(field, entities);
    const { listUseColors, listShowEmptyValue } =
      resolveEntityListFieldPresentation(field, entities);
    const columns: EntityKanbanColumn[] = options.map((option) => ({
      id: option.id,
      label: option.name,
      color: listUseColors ? option.color : undefined,
    }));
    if (listShowEmptyValue) {
      columns.unshift({
        id: ENTITY_KANBAN_EMPTY_COLUMN_ID,
        label: "Без значения",
      });
    }
    return columns;
  }

  if (field.type === "relation") {
    const targetId = getEntityRelationTargetId(field);
    const target = targetId
      ? (entities.find((item) => item.id === targetId) ?? null)
      : null;
    return [
      { id: ENTITY_KANBAN_EMPTY_COLUMN_ID, label: "Без значения" },
      ...getRelationRecordOptions(target).map((option) => ({
        id: option.id,
        label: option.label,
      })),
    ];
  }

  return [];
}

/** Column id for a record under the kanban group field. */
export function getEntityRecordKanbanColumnId(
  field: Pick<EntityField, "type" | "listMultiple">,
  value: string | undefined,
) {
  if (field.type === "list") {
    return parseEntityListValueIds(value)[0] ?? ENTITY_KANBAN_EMPTY_COLUMN_ID;
  }
  if (field.type === "relation") {
    return parseEntityRelationIds(value)[0] ?? ENTITY_KANBAN_EMPTY_COLUMN_ID;
  }
  return ENTITY_KANBAN_EMPTY_COLUMN_ID;
}

export function serializeEntityKanbanColumnValue(
  field: Pick<EntityField, "type">,
  columnId: string,
) {
  const id = columnId === ENTITY_KANBAN_EMPTY_COLUMN_ID ? "" : columnId.trim();
  if (field.type === "list") return id;
  if (field.type === "relation") {
    return id ? serializeEntityRelationIds([id]) : "";
  }
  return "";
}

export type EntityConfig = {
  entities: Entity[];
};

export const DEFAULT_ENTITY_LIST_COLORS = [
  "#ef4444",
  "#f97316",
  "#f59e0b",
  "#84cc16",
  "#22c55e",
  "#14b8a6",
  "#06b6d4",
  "#3b82f6",
  "#6366f1",
  "#a855f7",
  "#ec4899",
  "#64748b",
] as const;

export const DEFAULT_ENTITY_FOLDER_COLOR = DEFAULT_ENTITY_LIST_COLORS[2];

export function createDefaultEntityListOptions(
  createId: () => string,
): EntityListOption[] {
  return [
    { id: createId(), name: "Новый", color: "#3b82f6", parentOptionId: null },
    {
      id: createId(),
      name: "В работе",
      color: "#f59e0b",
      parentOptionId: null,
    },
    { id: createId(), name: "Готово", color: "#22c55e", parentOptionId: null },
    {
      id: createId(),
      name: "Отменён",
      color: "#ef4444",
      parentOptionId: null,
    },
  ];
}

export function normalizeListColor(color: string) {
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return DEFAULT_ENTITY_LIST_COLORS[0];
}

export function getEntityListOption(
  options: EntityListOption[],
  optionId: string | undefined,
) {
  if (!optionId) return null;
  const direct = options.find((option) => option.id === optionId);
  if (direct) return direct;
  // Values may be stored as id-list encoding (CSV / JSON array) even for
  // single-select fields — resolve the first matching id.
  const parsed = parseEntityRelationIds(optionId);
  if (parsed.length === 0 || (parsed.length === 1 && parsed[0] === optionId)) {
    return null;
  }
  for (const id of parsed) {
    const found = options.find((option) => option.id === id);
    if (found) return found;
  }
  return null;
}

/** Resolve selected list options from a single- or multi-value field string. */
export function getEntityListOptions(
  options: EntityListOption[],
  value: string | undefined,
) {
  return parseEntityRelationIds(value)
    .map((id) => getEntityListOption(options, id))
    .filter((option): option is EntityListOption => option != null);
}

export type EntityListSourceRef = {
  entity: Pick<Entity, "id" | "fields"> &
    Partial<Pick<Entity, "name" | "namePlural">>;
  field: EntityField;
};

/** Find the list field that owns options for a (possibly linked) list field. */
export function resolveEntityListFieldSource(
  field: Pick<EntityField, "id" | "type" | "listSourceFieldId">,
  entities: ReadonlyArray<
    Pick<Entity, "id" | "fields"> & Partial<Pick<Entity, "name" | "namePlural">>
  >,
  visited: Set<string> = new Set(),
): EntityListSourceRef | null {
  if (field.type !== "list") return null;
  const sourceId = field.listSourceFieldId?.trim() ?? "";
  if (!sourceId) return null;
  const selfId = typeof field.id === "string" ? field.id.trim() : "";
  if (selfId) {
    if (visited.has(selfId)) return null;
    visited.add(selfId);
  }
  for (const entity of entities) {
    const source =
      entity.fields.find(
        (item) => item.id === sourceId && item.type === "list",
      ) ?? null;
    if (!source) continue;
    if (source.listSourceFieldId?.trim()) {
      return resolveEntityListFieldSource(source, entities, visited);
    }
    return { entity, field: source };
  }
  return null;
}

/** Effective list options for a field (own or linked from another field). */
export function resolveEntityListFieldOptions(
  field: Pick<EntityField, "id" | "type" | "listOptions" | "listSourceFieldId">,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields">> = [],
): EntityListOption[] {
  if (field.type !== "list") return [];
  const source = resolveEntityListFieldSource(field, entities);
  if (source) return source.field.listOptions ?? [];
  if (field.listSourceFieldId?.trim()) return [];
  return field.listOptions ?? [];
}

/**
 * Presentation flags for a list field. Linked fields inherit colors / fixed
 * from the options source (those toggles live only on the source settings).
 * `listMultiple` always stays on the field that stores the value.
 */
export function resolveEntityListFieldPresentation(
  field: Pick<
    EntityField,
    | "id"
    | "type"
    | "listSourceFieldId"
    | "listUseColors"
    | "listShowEmptyValue"
    | "listFixed"
    | "listMultiple"
  >,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields">> = [],
): {
  listUseColors: boolean;
  listShowEmptyValue: boolean;
  listFixed: boolean;
  listMultiple: boolean;
} {
  if (field.type !== "list") {
    return {
      listUseColors: false,
      listShowEmptyValue: true,
      listFixed: false,
      listMultiple: false,
    };
  }
  const source = resolveEntityListFieldSource(field, entities)?.field;
  const listFixed = source ? source.listFixed : field.listFixed;
  return {
    listUseColors: source ? source.listUseColors : field.listUseColors,
    listShowEmptyValue: source
      ? source.listShowEmptyValue
      : field.listShowEmptyValue,
    listFixed,
    listMultiple: listFixed ? field.listMultiple : false,
  };
}

export function formatEntityListFieldValue(
  field: Pick<
    EntityField,
    | "id"
    | "type"
    | "listOptions"
    | "listMultiple"
    | "listAllowOther"
    | "listSourceFieldId"
  >,
  value: string | undefined,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields">> = [],
) {
  if (
    !field.listMultiple &&
    field.listAllowOther &&
    isEntityListOtherValue(value)
  ) {
    const text = parseEntityListOtherText(value).trim();
    return text.length > 0 ? text : "Другое";
  }
  const options = resolveEntityListFieldOptions(field, entities);
  if (field.listMultiple) {
    const selected = getEntityListOptions(options, value);
    if (selected.length === 0) return "—";
    return selected.map((option) => option.name).join(", ");
  }
  return getEntityListOption(options, value)?.name ?? "—";
}

/** Expand `{{fieldId}}` in a record name using sibling field values (no formula ctx). */
function resolveRecordNameLabel(
  entity: Pick<Entity, "fields"> & { nameTemplate?: string },
  values: Record<string, string>,
  entities?: readonly Entity[],
): string {
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  if (!nameField) return "Без названия";
  const nameRaw = (values[nameField.id] ?? "").trim();
  const entityTemplate = entity.nameTemplate?.trim() ?? "";
  const raw = nameRaw || entityTemplate;
  if (!raw) return "Без названия";
  if (!/\{\{[^}]+\}\}/.test(raw)) return raw;
  const text = raw
    .replace(/\{\{([^}]+)\}\}/g, (_match, rawId: string) => {
      const fieldId = rawId.trim();
      const field = entity.fields.find((item) => item.id === fieldId);
      if (!field || isEntityNameField(field)) return "";
      if (field.type === "list") {
        const label = formatEntityListFieldValue(
          field,
          values[field.id],
          entities,
        );
        return !label || label === "—" ? "" : label;
      }
      if (field.type === "relation") {
        const targetId = getEntityRelationTargetId(field);
        const target = targetId
          ? entities?.find((item) => item.id === targetId)
          : null;
        return resolveRelationRecordLabel(target, values[field.id]) ?? "";
      }
      const label = formatEntityFieldScalarValue(field, values[field.id]);
      return !label || label === "—" ? "" : label;
    })
    .replace(/\s+/g, " ")
    .trim();
  return text || "Без названия";
}

/**
 * Read-through record source — the per-view value context exposes sync record
 * accessors. Declared structurally so label resolvers can read primed records
 * without importing `field-value` (which would create an import cycle).
 */
export type RecordSource = {
  getRecord: (entityId: string, id: string) => EntityRecord | undefined;
  getRecords: (entityId: string) => readonly EntityRecord[];
};

export function resolveRelationRecordLabel(
  target: Pick<Entity, "id" | "fields" | "records"> | null | undefined,
  value: string | undefined,
  entities?: readonly Entity[],
  source?: RecordSource,
) {
  if (!target) return null;
  const ids = parseEntityRelationIds(value);
  if (ids.length === 0) return null;
  const labels = ids.map((recordId) => {
    const record =
      source?.getRecord(target.id, recordId) ??
      target.records.find((item) => item.id === recordId);
    // Record not found locally or in the primed context index → no name yet.
    if (!record) return "Без названия";
    return resolveRecordNameLabel(target, record.values, entities);
  });
  return labels.length > 0 ? labels.join(", ") : null;
}

/**
 * Display label for a record from its own values — same output as
 * `resolveRelationRecordLabel`, used to prime the label cache from fetched rows.
 */
export function computeRecordLabel(
  entity: Pick<Entity, "fields"> & { nameTemplate?: string },
  values: Record<string, string>,
  entities?: readonly Entity[],
): string {
  return resolveRecordNameLabel(entity, values, entities);
}

/**
 * Missing / empty / «Без названия» catalog rows — must not appear in
 * relationGroups pickers or saved values (ghost stages).
 */
export function isEntityRelationRecordGhost(
  target:
    | Pick<Entity, "id" | "fields" | "records" | "nameTemplate">
    | null
    | undefined,
  recordId: string,
  entities?: readonly Entity[],
  source?: RecordSource,
): boolean {
  const id = recordId.trim();
  if (!target || !id) return true;
  const record =
    source?.getRecord(target.id, id) ??
    target.records.find((item) => item.id === id);
  if (!record) return true;
  const nameField = target.fields.find((field) => isEntityNameField(field));
  if (!nameField) return false;
  const nameRaw = (record.values[nameField.id] ?? "").trim();
  if (nameRaw === "Без названия") return true;
  const label =
    resolveRelationRecordLabel(target, id, entities, source)?.trim() ?? "";
  return !label || label === "Без названия" || label === id;
}

export type RelationRecordOption = {
  id: string;
  label: string;
};

export function getRelationRecordOptions(
  target: Pick<Entity, "id" | "fields" | "records"> | null | undefined,
  entities?: readonly Entity[],
  source?: RecordSource,
): RelationRecordOption[] {
  if (!target) return [];

  const records = source?.getRecords(target.id) ?? target.records;
  return records.map((record) => ({
    id: record.id,
    label: resolveRecordNameLabel(target, record.values, entities),
  }));
}

export function getEntityFieldListOptions(
  field: Pick<EntityField, "id" | "type" | "listOptions" | "listSourceFieldId">,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields">> = [],
): EntityListOption[] {
  return resolveEntityListFieldOptions(field, entities);
}

export function getEntityDisplayName(
  entity: Pick<Entity, "name" | "namePlural">,
) {
  return entity.namePlural.trim() || entity.name.trim() || "Без названия";
}

/**
 * Resolve an entity id to a UI caption. Never returns a raw id
 * (deleted / unknown → `missingLabel`).
 */
export function resolveEntityDisplayLabel(
  entities: ReadonlyArray<Pick<Entity, "id" | "name" | "namePlural">>,
  entityId: string,
  missingLabel = "Удалённая сущность",
): string {
  const id = entityId.trim();
  if (!id) return "сущность";
  const entity = entities.find((item) => item.id === id);
  return entity ? getEntityDisplayName(entity) : missingLabel;
}

/**
 * Ownership chain for an entity including parents, e.g. «Юрлица → Кошельки».
 * Walks `parentEntityId` from leaf to root.
 */
export function getEntityPathLabel(
  entityId: string,
  entities: ReadonlyArray<
    Pick<Entity, "id" | "name" | "namePlural" | "parentEntityId">
  >,
) {
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const parts: string[] = [];
  const seen = new Set<string>();
  let current = byId.get(entityId) ?? null;

  while (current) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    parts.unshift(getEntityDisplayName(current));
    const parentId = current.parentEntityId?.trim() || "";
    current = parentId ? (byId.get(parentId) ?? null) : null;
  }

  return parts.length > 0 ? parts.join(" → ") : "Без названия";
}

/** Own (non-linked) list fields that can be reused as a shared source. */
export function getEntityListSourceCandidates(
  entities: ReadonlyArray<
    Pick<Entity, "id" | "name" | "namePlural" | "parentEntityId" | "fields">
  >,
  options?: {
    /** Exclude lists from this entity (typically the one being edited). */
    excludeEntityId?: string | null;
    /** Exclude this field id (the field being edited). */
    excludeFieldId?: string | null;
  },
): Array<{
  fieldId: string;
  fieldName: string;
  entityId: string;
  entityName: string;
  optionCount: number;
  label: string;
}> {
  const excludeEntityId = options?.excludeEntityId?.trim() || null;
  const excludeFieldId = options?.excludeFieldId?.trim() || null;
  const result: Array<{
    fieldId: string;
    fieldName: string;
    entityId: string;
    entityName: string;
    optionCount: number;
    label: string;
  }> = [];

  for (const entity of entities) {
    if (excludeEntityId && entity.id === excludeEntityId) continue;
    const entityPath = getEntityPathLabel(entity.id, entities);
    for (const field of entity.fields) {
      if (field.type !== "list") continue;
      if (field.listSourceFieldId?.trim()) continue;
      if (excludeFieldId && field.id === excludeFieldId) continue;
      const fieldName = getEntityFieldDisplayName(field);
      result.push({
        fieldId: field.id,
        fieldName,
        entityId: entity.id,
        entityName: entityPath,
        optionCount: field.listOptions.length,
        label: `${entityPath} → ${fieldName}`,
      });
    }
  }

  return result.sort((a, b) =>
    a.label.localeCompare(b.label, "ru", { sensitivity: "base" }),
  );
}

function isEntityListDependencyParentType(
  field: Pick<
    EntityField,
    "type" | "listDependsOnFieldId" | "listSourceFieldId"
  >,
): boolean {
  if (field.type === "relation") return true;
  return (
    field.type === "list" &&
    !field.listDependsOnFieldId &&
    !field.listSourceFieldId
  );
}

export function getEntityListParentField(
  entity: Pick<Entity, "fields">,
  field: Pick<EntityField, "type" | "listDependsOnFieldId">,
): EntityField | null {
  if (field.type !== "list") return null;
  const parentId = field.listDependsOnFieldId?.trim() ?? "";
  if (!parentId) return null;
  const parent = entity.fields.find((item) => item.id === parentId) ?? null;
  if (!parent || !isEntityListDependencyParentType(parent)) return null;
  return parent;
}

/** List or relation fields that can be used as a dependency parent (v1: depth 1). */
export function getEntityListDependencyCandidates(
  entity: Pick<Entity, "fields">,
  fieldId: string,
): EntityField[] {
  return entity.fields.filter(
    (item) => item.id !== fieldId && isEntityListDependencyParentType(item),
  );
}

export type EntityListDependencyParentValue = {
  id: string;
  name: string;
  color?: string;
};

/** Parent values to nest child list options under in settings. */
export function getEntityListDependencyParentValues(
  parentField: EntityField | null,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields" | "records">>,
): EntityListDependencyParentValue[] {
  if (!parentField) return [];
  if (parentField.type === "list") {
    const options = resolveEntityListFieldOptions(parentField, entities);
    return options.map((option) => ({
      id: option.id,
      name: option.name,
      color: parentField.listUseColors ? option.color : undefined,
    }));
  }
  if (parentField.type === "relation") {
    const targetId = getEntityRelationTargetId(parentField);
    const target = targetId
      ? (entities.find((item) => item.id === targetId) ?? null)
      : null;
    return getRelationRecordOptions(target).map((option) => ({
      id: option.id,
      name: option.label,
    }));
  }
  return [];
}

/**
 * Options visible for a (possibly dependent) list field given the parent value.
 * Independent fields return all options. Empty parent → no options.
 * Multi parent → union of options for all selected parent value ids.
 */
export function getVisibleListOptions(
  field: Pick<
    EntityField,
    "id" | "type" | "listOptions" | "listDependsOnFieldId" | "listSourceFieldId"
  >,
  parentValue: string | undefined,
  parentField: Pick<
    EntityField,
    "id" | "type" | "listOptions" | "listSourceFieldId"
  > | null,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields">> = [],
): EntityListOption[] {
  if (field.type !== "list") return [];
  const all = resolveEntityListFieldOptions(field, entities);
  if (!field.listDependsOnFieldId) {
    return all;
  }
  if (
    !parentField ||
    (parentField.type !== "list" && parentField.type !== "relation")
  ) {
    return [];
  }

  const parentIds = parseEntityRelationIds(parentValue);
  if (parentIds.length === 0) return [];

  const parentIdSet = new Set(parentIds);
  return all.filter(
    (option) =>
      option.parentOptionId != null && parentIdSet.has(option.parentOptionId),
  );
}

export function sanitizeListValueAgainstOptions(
  value: string | undefined,
  visibleOptions: EntityListOption[],
  listMultiple: boolean,
  listAllowOther = false,
): string {
  if (!listMultiple && listAllowOther && isEntityListOtherValue(value)) {
    return value ?? "";
  }
  const allowed = new Set(visibleOptions.map((option) => option.id));
  if (listMultiple) {
    return serializeEntityRelationIds(
      parseEntityRelationIds(value).filter((id) => allowed.has(id)),
    );
  }
  const single = (value ?? "").trim();
  return allowed.has(single) ? single : "";
}

/** Resolve and sanitize listDependsOnFieldId / parentOptionId across entity fields. */
export function resolveEntityListDependencies(
  fields: EntityField[],
): EntityField[] {
  const byId = new Map(fields.map((field) => [field.id, field]));

  return fields.map((field) => {
    if (field.type !== "list") {
      if (
        field.listDependsOnFieldId == null &&
        field.listOptions.every((option) => option.parentOptionId == null)
      ) {
        return field;
      }
      return {
        ...field,
        listDependsOnFieldId: null,
        listOptions: field.listOptions.map((option) =>
          option.parentOptionId == null
            ? option
            : { ...option, parentOptionId: null },
        ),
      };
    }

    const rawParentId = field.listDependsOnFieldId?.trim() || null;
    if (!rawParentId) {
      if (field.listOptions.every((option) => option.parentOptionId == null)) {
        return field.listDependsOnFieldId == null
          ? field
          : { ...field, listDependsOnFieldId: null };
      }
      return {
        ...field,
        listDependsOnFieldId: null,
        listOptions: field.listOptions.map((option) =>
          option.parentOptionId == null
            ? option
            : { ...option, parentOptionId: null },
        ),
      };
    }

    const parent = byId.get(rawParentId);
    const parentValid =
      parent != null &&
      parent.id !== field.id &&
      isEntityListDependencyParentType(parent);

    if (!parentValid) {
      return {
        ...field,
        listDependsOnFieldId: null,
        listOptions: field.listOptions.map((option) =>
          option.parentOptionId == null
            ? option
            : { ...option, parentOptionId: null },
        ),
      };
    }

    if (parent.type === "relation") {
      return {
        ...field,
        listDependsOnFieldId: rawParentId,
      };
    }

    const parentOptionIds = new Set(parent.listOptions.map((item) => item.id));
    const nextOptions = field.listOptions.map((option) => {
      const parentOptionId =
        option.parentOptionId && parentOptionIds.has(option.parentOptionId)
          ? option.parentOptionId
          : null;
      return parentOptionId === option.parentOptionId
        ? option
        : { ...option, parentOptionId };
    });

    return {
      ...field,
      listDependsOnFieldId: rawParentId,
      listOptions: nextOptions,
    };
  });
}

/**
 * Table columns among fields with `showInTable`.
 * Default: by `tableOrder`, then array index (name is not pinned).
 * `preferArrayOrder` — settings list order (service / internal entities).
 */
export function getEntityTableFields(
  fields: EntityField[],
  options?: { preferArrayOrder?: boolean },
): EntityField[] {
  const visible = fields.filter((field) => field.showInTable !== false);
  const indexById = new Map(fields.map((field, index) => [field.id, index]));
  return visible.slice().sort((a, b) => {
    if (!options?.preferArrayOrder && a.tableOrder !== b.tableOrder) {
      return a.tableOrder - b.tableOrder;
    }
    return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0);
  });
}

export const ENTITY_VIEW_OPTIONS: Array<{
  value: EntityView;
  label: string;
  description: string;
}> = [
  {
    value: "internal",
    label: "Служебная",
    description: "Без раздела в меню",
  },
  {
    value: "table",
    label: "Таблица",
    description: "Список записей",
  },
  {
    value: "kanban",
    label: "Канбан",
    description: "Карточки по колонкам",
  },
  {
    value: "timeline",
    label: "График",
    description: "Сроки и зависимости",
  },
];

/** The caption with `{{entity}}` replaced; empty when the caption is not set. */
function entityCaptionText(caption: string | undefined, name: string): string {
  const trimmed = caption?.trim();
  return trimmed ? trimmed.replaceAll("{{entity}}", name) : "";
}

/** Caption of a browse view tab of the entity. */
export function getEntityViewLabel(
  entity: Pick<Entity, "labels">,
  view: EntityBrowseView,
): string {
  return (
    entity.labels?.views?.[view]?.trim() ||
    ENTITY_VIEW_OPTIONS.find((option) => option.value === view)?.label ||
    view
  );
}

/** Caption of the row column in the entity's timeline view. */
export function getEntityTimelineRowsLabel(
  entity: Pick<Entity, "labels">,
): string {
  return entity.labels?.timelineRows?.trim() || "Записи";
}

/** Resolve created-at settings with defaults (safe for partial entities). */
export function resolveEntityCreatedAtSettings(
  entity: Pick<Entity, "createdAtSettings">,
): EntityCreatedAtSettings {
  const raw = entity.createdAtSettings;
  return {
    label: typeof raw?.label === "string" ? raw.label.trim() : "",
    showOnRecord: raw?.showOnRecord !== false,
    showInFilters: raw?.showInFilters === true,
  };
}

/** Prefix for the record-page stamp and the browse filter label. */
export function getEntityCreatedAtLabel(
  entity: Pick<Entity, "createdAtSettings">,
): string {
  return (
    resolveEntityCreatedAtSettings(entity).label ||
    DEFAULT_ENTITY_CREATED_AT_LABEL
  );
}

/** Whether the creation stamp is shown on the record page. */
export function isEntityCreatedAtVisibleOnRecord(
  entity: Pick<Entity, "createdAtSettings">,
): boolean {
  return resolveEntityCreatedAtSettings(entity).showOnRecord;
}

/** Whether the creation-time filter is shown on the entity browse page. */
export function isEntityCreatedAtFilterEnabled(
  entity: Pick<Entity, "createdAtSettings">,
): boolean {
  return resolveEntityCreatedAtSettings(entity).showInFilters;
}

/** Title and description of the entity's record dialog in the given mode. */
export function getEntityRecordDialogTexts(
  entity: Pick<Entity, "name" | "namePlural" | "labels">,
  mode: "create" | "edit",
): { title: string; description: string } {
  const name = entity.name.trim() || entity.namePlural.trim() || "Без названия";
  const record = entity.labels?.record;
  const title =
    entityCaptionText(mode === "edit" ? record?.edit : record?.create, name) ||
    (mode === "edit" ? "Редактировать запись" : "Новая запись");
  const fields =
    entityCaptionText(record?.fields, name) || `сущности «${name}»`;
  return {
    title,
    description: `${mode === "edit" ? "Измените" : "Заполните"} поля ${fields}.`,
  };
}

export const PRIMARY_ENTITY_FIELD_GROUP = "Основное";
export const DEFAULT_ENTITY_FIELD_GROUP = "Общее";
/** Pseudo-group in the field form: field shown next to record actions. */
export const ENTITY_HEADER_FIELD_GROUP = "Блок управления";
export const ENTITY_FIELD_GROUP_COLUMNS = 2;

export function getEntityFieldGroupName(group: string | undefined) {
  const trimmed = group?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : DEFAULT_ENTITY_FIELD_GROUP;
}

export function normalizeEntityFieldGroupArea(
  value: unknown,
): EntityFieldGroupArea {
  return value === "primary" ? "primary" : "tab";
}

export function getEntityFieldGroupArea(
  groupName: string,
  fieldGroups?: EntityFieldGroup[],
): EntityFieldGroupArea {
  const name = groupName.trim();
  if (name === PRIMARY_ENTITY_FIELD_GROUP) return "primary";
  return fieldGroups?.find((item) => item.name === name)?.area === "primary"
    ? "primary"
    : "tab";
}

export function normalizeEntityFieldGroup(
  group: Pick<EntityFieldGroup, "name"> & Partial<EntityFieldGroup>,
): EntityFieldGroup | null {
  const name = typeof group.name === "string" ? group.name.trim() : "";
  if (
    !name ||
    name === PRIMARY_ENTITY_FIELD_GROUP ||
    name === ENTITY_HEADER_FIELD_GROUP
  )
    return null;
  const raw = group.colSpan;
  const colSpan =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(ENTITY_FIELD_GROUP_COLUMNS, Math.max(1, Math.round(raw)))
      : ENTITY_FIELD_GROUP_COLUMNS;
  const area = normalizeEntityFieldGroupArea(group.area);
  const tabId =
    area === "tab" && typeof group.tabId === "string" ? group.tabId.trim() : "";
  return {
    name,
    colSpan,
    area,
    ...(tabId ? { tabId } : {}),
    ...(group.display === "metrics" ? { display: "metrics" as const } : {}),
    ...(group.hideTitle ? { hideTitle: true as const } : {}),
  };
}

export function isEntityFieldGroupTitleHidden(
  groupName: string,
  fieldGroups?: EntityFieldGroup[],
) {
  const name = groupName.trim();
  if (!name || name === PRIMARY_ENTITY_FIELD_GROUP) return false;
  return fieldGroups?.find((group) => group.name === name)?.hideTitle === true;
}

/**
 * Tab-area groups for one tab: occupied on that tab, or empty shells owned by it.
 * Primary groups are excluded.
 */
export function filterEntityFieldGroupsForTab(
  fieldGroups: EntityFieldGroup[] | undefined,
  tabId: string,
  tabFields: EntityField[],
): EntityFieldGroup[] {
  const resolvedTabId = tabId.trim() || ENTITY_OVERVIEW_TAB_ID;
  const namesOnTab = new Set<string>();
  for (const field of tabFields) {
    if (isEntityNameField(field)) continue;
    const name = getEntityFieldGroupName(field.group);
    if (name === PRIMARY_ENTITY_FIELD_GROUP) continue;
    namesOnTab.add(name);
  }

  return (fieldGroups ?? []).filter((group) => {
    const normalized = normalizeEntityFieldGroup(group);
    if (!normalized || normalized.area === "primary") return false;
    // «Общее» only on a tab that actually has fields in it — never an empty shell.
    if (normalized.name === DEFAULT_ENTITY_FIELD_GROUP) {
      return namesOnTab.has(normalized.name);
    }
    if (namesOnTab.has(normalized.name)) return true;
    const owned = normalized.tabId?.trim() ?? "";
    return owned.length > 0 && owned === resolvedTabId;
  });
}

export function isEntityMetricsFieldGroup(
  groupName: string,
  fieldGroups?: EntityFieldGroup[],
) {
  const name = groupName.trim();
  return (
    fieldGroups?.find((group) => group.name === name)?.display === "metrics"
  );
}

/**
 * Keeps declared group order/colSpan, appends groups found on fields.
 * Empty custom groups are kept (for editor create flow); empty «Общее» is not.
 * «Основное» is never stored.
 */
export function ensureEntityFieldGroups(
  fieldGroups: EntityFieldGroup[] | undefined,
  fields: EntityField[],
): EntityFieldGroup[] {
  const fromFields = new Map<string, string>();
  for (const field of fields) {
    if (isEntityNameField(field)) continue;
    const name = getEntityFieldGroupName(field.group);
    if (name === PRIMARY_ENTITY_FIELD_GROUP) continue;
    if (!fromFields.has(name)) {
      fromFields.set(name, getEntityFieldTabId(field));
    }
  }

  const seen = new Set<string>();
  const next: EntityFieldGroup[] = [];

  for (const item of fieldGroups ?? []) {
    const normalized = normalizeEntityFieldGroup(item);
    if (!normalized || seen.has(normalized.name)) continue;
    // Never keep an empty «Общее» shell in layout meta.
    if (
      !fromFields.has(normalized.name) &&
      normalized.name === DEFAULT_ENTITY_FIELD_GROUP
    ) {
      continue;
    }
    seen.add(normalized.name);
    const inferredTabId = fromFields.get(normalized.name);
    if (normalized.name === DEFAULT_ENTITY_FIELD_GROUP) {
      next.push({
        ...normalized,
        area: "tab",
        tabId: inferredTabId ?? ENTITY_OVERVIEW_TAB_ID,
      });
      continue;
    }
    next.push(
      normalized.area === "tab" && !normalized.tabId && inferredTabId
        ? { ...normalized, tabId: inferredTabId }
        : normalized,
    );
  }

  for (const [name, tabId] of fromFields) {
    if (seen.has(name)) continue;
    seen.add(name);
    next.push({
      name,
      colSpan: ENTITY_FIELD_GROUP_COLUMNS,
      area: "tab",
      tabId,
    });
  }

  return next;
}

/** Groups under tabs with order/colSpan, including empty custom groups from layout. */
export function resolveEntityFieldGroups(
  fields: EntityField[],
  fieldGroups?: EntityFieldGroup[],
) {
  const layout = packEntityFieldGroupColSpans(
    ensureEntityFieldGroups(fieldGroups, fields),
  );
  const buckets = new Map<string, EntityField[]>();

  for (const field of fields) {
    const name = getEntityFieldGroupName(field.group);
    if (name === PRIMARY_ENTITY_FIELD_GROUP) continue;
    const bucket = buckets.get(name);
    if (bucket) {
      bucket.push(field);
      continue;
    }
    buckets.set(name, [field]);
  }

  return layout
    .map((group) => ({
      name: group.name,
      fields: buckets.get(group.name) ?? [],
      colSpan: group.colSpan,
    }))
    .filter(
      (group) =>
        group.fields.length > 0 || group.name !== DEFAULT_ENTITY_FIELD_GROUP,
    );
}

/**
 * Primary strip layout: «Основное» (if it has fields) then named primary groups.
 * Packs together so «Основное» can stay half-width beside the next half group.
 */
export function resolvePrimaryEntityFieldGroups(
  fields: EntityField[],
  fieldGroups?: EntityFieldGroup[],
) {
  const primaryFields = fields.filter(
    (field) =>
      !isEntityNameField(field) &&
      getEntityFieldGroupName(field.group) === PRIMARY_ENTITY_FIELD_GROUP,
  );
  const namedFields = fields.filter((field) => {
    if (isEntityNameField(field)) return false;
    const name = getEntityFieldGroupName(field.group);
    return (
      name !== PRIMARY_ENTITY_FIELD_GROUP &&
      getEntityFieldGroupArea(name, fieldGroups) === "primary"
    );
  });

  const buckets = new Map<string, EntityField[]>();
  for (const field of namedFields) {
    const name = getEntityFieldGroupName(field.group);
    const bucket = buckets.get(name);
    if (bucket) {
      bucket.push(field);
      continue;
    }
    buckets.set(name, [field]);
  }

  const namedLayout = ensureEntityFieldGroups(
    (fieldGroups ?? []).filter((group) => group.area === "primary"),
    namedFields,
  ).map((group) => ({
    name: group.name,
    colSpan: group.colSpan,
    area: "primary" as const,
  }));

  if (primaryFields.length === 0) {
    return packEntityFieldGroupColSpans(namedLayout).map((group) => ({
      name: group.name,
      fields: buckets.get(group.name) ?? [],
      colSpan: group.colSpan,
    }));
  }

  const packed = packEntityFieldGroupColSpans([
    {
      name: PRIMARY_ENTITY_FIELD_GROUP,
      colSpan: 1,
      area: "primary",
    },
    ...namedLayout,
  ]);

  return packed.map((group) => ({
    name: group.name,
    fields:
      group.name === PRIMARY_ENTITY_FIELD_GROUP
        ? primaryFields
        : (buckets.get(group.name) ?? []),
    colSpan: group.colSpan,
  }));
}

/**
 * Walks groups left→right and fixes row packing in a 2-col grid:
 * two halves share a row; a lone half expands to full width.
 */
export function packEntityFieldGroupColSpans(
  groups: EntityFieldGroup[],
): EntityFieldGroup[] {
  const next = groups.map((group) => ({
    ...group,
    colSpan: Math.min(
      ENTITY_FIELD_GROUP_COLUMNS,
      Math.max(1, Math.round(group.colSpan) || ENTITY_FIELD_GROUP_COLUMNS),
    ),
    area: normalizeEntityFieldGroupArea(group.area),
  }));

  let i = 0;
  while (i < next.length) {
    const current = next[i]!;
    if (current.colSpan >= ENTITY_FIELD_GROUP_COLUMNS) {
      current.colSpan = ENTITY_FIELD_GROUP_COLUMNS;
      i += 1;
      continue;
    }

    const following = next[i + 1];
    if (following && following.colSpan === 1) {
      i += 2;
      continue;
    }

    current.colSpan = ENTITY_FIELD_GROUP_COLUMNS;
    i += 1;
  }

  return next;
}

/**
 * Packs named primary groups with a virtual half «Основное» so a leading
 * half-width sibling is kept (it sits beside «Основное» on the strip).
 */
function packPrimaryNamedFieldGroupColSpans(
  groups: EntityFieldGroup[],
): EntityFieldGroup[] {
  if (groups.length === 0) return [];
  return packEntityFieldGroupColSpans([
    {
      name: PRIMARY_ENTITY_FIELD_GROUP,
      colSpan: 1,
      area: "primary",
    },
    ...groups,
  ]).filter((group) => group.name !== PRIMARY_ENTITY_FIELD_GROUP);
}

/** Packs «Основное» and tab groups independently so mixed order cannot break rows. */
export function packEntityFieldGroupsByArea(
  groups: EntityFieldGroup[],
): EntityFieldGroup[] {
  const primary = packPrimaryNamedFieldGroupColSpans(
    groups.filter((group) => group.area === "primary"),
  );
  const tab = packEntityFieldGroupColSpans(
    groups.filter((group) => group.area !== "primary"),
  );
  return [...primary, ...tab];
}

export function groupEntityFields(
  fields: EntityField[],
  fieldGroups?: EntityFieldGroup[],
) {
  const order: string[] = [];
  const buckets = new Map<string, EntityField[]>();

  for (const field of fields) {
    const name = getEntityFieldGroupName(field.group);
    const bucket = buckets.get(name);
    if (bucket) {
      bucket.push(field);
      continue;
    }
    order.push(name);
    buckets.set(name, [field]);
  }

  const layout = packEntityFieldGroupColSpans(
    ensureEntityFieldGroups(fieldGroups, fields),
  );
  const layoutOrder = layout.map((group) => group.name);
  const layoutColSpan = new Map(
    layout.map((group) => [group.name, group.colSpan] as const),
  );
  const primaryLayout = resolvePrimaryEntityFieldGroups(fields, fieldGroups);
  const primaryColSpan = new Map(
    primaryLayout.map((group) => [group.name, group.colSpan] as const),
  );

  const sorted = [...order].sort((a, b) => {
    if (a === PRIMARY_ENTITY_FIELD_GROUP) return -1;
    if (b === PRIMARY_ENTITY_FIELD_GROUP) return 1;
    const ai = layoutOrder.indexOf(a);
    const bi = layoutOrder.indexOf(b);
    if (ai >= 0 && bi >= 0) return ai - bi;
    if (ai >= 0) return -1;
    if (bi >= 0) return 1;
    if (a === DEFAULT_ENTITY_FIELD_GROUP) return -1;
    if (b === DEFAULT_ENTITY_FIELD_GROUP) return 1;
    return 0;
  });

  return sorted.map((name) => ({
    name,
    fields: buckets.get(name) ?? [],
    colSpan:
      primaryColSpan.get(name) ??
      layoutColSpan.get(name) ??
      ENTITY_FIELD_GROUP_COLUMNS,
  }));
}

/**
 * Tab-area fields whose host tab is hidden on the record page (`showOnRecord:
 * false`). Primary-strip fields are excluded — they already stay above tabs.
 * Used so hiding a tab (e.g. «Обзор») never drops its field groups.
 */
export function resolveHiddenTabFieldGroups(
  fields: readonly EntityField[],
  tabs: readonly EntityTab[],
  fieldGroups?: readonly EntityFieldGroup[],
) {
  const hiddenTabIds = new Set(
    tabs.filter((tab) => !isEntityTabVisibleOnRecord(tab)).map((tab) => tab.id),
  );
  if (hiddenTabIds.size === 0) return [];

  const groups = fieldGroups ? [...fieldGroups] : undefined;
  const stranded = fields.filter((field) => {
    if (isEntityNameField(field)) return false;
    if (!hiddenTabIds.has(getEntityFieldTabId(field))) return false;
    const name = getEntityFieldGroupName(field.group);
    if (name === PRIMARY_ENTITY_FIELD_GROUP) return false;
    return getEntityFieldGroupArea(name, groups) !== "primary";
  });
  if (stranded.length === 0) return [];

  const tabIds = new Set(stranded.map((field) => getEntityFieldTabId(field)));
  const meta = (groups ?? []).filter((group) => {
    const owned = group.tabId?.trim() ?? "";
    if (owned.length > 0 && tabIds.has(owned)) return true;
    return stranded.some(
      (field) => getEntityFieldGroupName(field.group) === group.name,
    );
  });

  return groupEntityFields([...stranded], meta).filter(
    (group) => group.fields.length > 0,
  );
}

export function createEntityFieldGroupName(existingNames: string[]) {
  const base = "Новая группа";
  const names = new Set(
    existingNames.map((name) => name.trim()).filter((name) => name.length > 0),
  );
  if (!names.has(base)) return base;
  let index = 2;
  while (names.has(`${base} ${index}`)) index += 1;
  return `${base} ${index}`;
}

export function fitEntityFieldColSpan(
  groupFields: Array<Pick<EntityField, "id" | "colSpan">>,
  fieldId: string,
  colSpan: number,
  insertIndex: number,
  columns = 4,
) {
  const others = groupFields.filter((field) => field.id !== fieldId);
  const index = Math.max(0, Math.min(insertIndex, others.length));
  let used = 0;

  for (let i = 0; i < index; i += 1) {
    const span = Math.min(columns, Math.max(1, others[i]?.colSpan ?? 1));
    if (used + span > columns) used = 0;
    used += span;
    if (used >= columns) used = 0;
  }

  const remaining = used === 0 ? columns : columns - used;
  return Math.max(1, Math.min(colSpan, remaining, columns));
}

/** Sort entities by menu order; items missing from menu keep relative order at the end. */
export function sortEntitiesByMenuOrder<T extends { id: string }>(
  entities: T[],
  menuEntityIds: string[],
): T[] {
  if (entities.length <= 1 || menuEntityIds.length === 0) return entities;

  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const ordered: T[] = [];
  const seen = new Set<string>();

  for (const id of menuEntityIds) {
    const entity = byId.get(id);
    if (!entity || seen.has(id)) continue;
    seen.add(id);
    ordered.push(entity);
  }

  for (const entity of entities) {
    if (seen.has(entity.id)) continue;
    ordered.push(entity);
  }

  return ordered;
}
