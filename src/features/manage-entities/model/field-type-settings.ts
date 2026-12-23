import {
  canEntityFieldAllowManualInput,
  compileFormulaText,
  createDefaultDaysCountConfig,
  emptyEntityRelationGroupsConfig,
  formulaToDisplay,
  getEntityFormulaOperands,
  getEntityFormulaResultType,
  getEntityRelationTargetId,
  getEntityTimeTracking,
  isEntityNumericFieldType,
  isEntityRelationGroupsConfigReady,
  resolveEntityTabParentLinkFieldId,
  suggestFormulaResultType,
  type Entity,
  type EntityDeadlineConfig,
  type EntityDatetimeRestrictionsConfig,
  type EntityNumberRestrictionsConfig,
  type EntityDependenciesConfig,
  type EntityField,
  type EntityFieldDefaultValue,
  type EntityFieldType,
  type EntityFormulaResultType,
  type EntityDaysCountConfig,
  type EntityLookupConfig,
  type EntityNumberDecimals,
  type EntityNumberSignColor,
  type EntityRelatedTimeHoursConfig,
  type EntityFieldAutofillFrom,
  type EntityRelationAutofillConfig,
  type EntityRelationFilter,
  type EntityRelationGroupsConfig,
  type EntityRollupAggregation,
  type EntityRollupConfig,
} from "@/entities/entity";

/** Per-type settings saved on a field. */
export type EntityFieldTypeSettings = Pick<
  EntityField,
  | "formula"
  | "rollup"
  | "lookup"
  | "relatedTimeHours"
  | "daysCount"
  | "dependencies"
  | "relationGroups"
  | "defaultValue"
  | "relationFilter"
  | "relationAutofill"
  | "autofillFrom"
  | "deadline"
  | "datetimeRestrictions"
  | "numberRestrictions"
  | "numberDisplay"
  | "numberSignColor"
  | "allowManualInput"
>;

/** Editable per-type settings in the field dialog. */
export type FieldTypeSettingsDraft = {
  /** Formula with `[Поле]` names, as typed. */
  formulaText: string;
  formulaDecimals: EntityNumberDecimals;
  /** Declared formula result: number vs date. */
  formulaResultType: EntityFormulaResultType;
  /** Live formula value in the create-record form. */
  formulaShowOnCreate: boolean;
  /**
   * Computed fields: allow storing a value when the auto source is empty.
   */
  allowManualInput: boolean;
  rollup: EntityRollupConfig | null;
  lookup: EntityLookupConfig | null;
  relatedTimeHours: EntityRelatedTimeHoursConfig | null;
  daysCount: EntityDaysCountConfig | null;
  dependencies: EntityDependenciesConfig;
  relationGroups: EntityRelationGroupsConfig;
  defaultValue: EntityFieldDefaultValue | null;
  relationFilter: EntityRelationFilter | null;
  relationAutofill: EntityRelationAutofillConfig | null;
  autofillFrom: EntityFieldAutofillFrom | null;
  deadline: EntityDeadlineConfig | null;
  datetimeRestrictions: EntityDatetimeRestrictionsConfig | null;
  numberRestrictions: EntityNumberRestrictionsConfig | null;
  progress: boolean;
  signColor: EntityNumberSignColor | null;
};

const PROGRESS_TYPES = new Set<EntityFieldType>([
  "number",
  "formula",
  "rollup",
  "timeHours",
  "relatedTimeHours",
]);

const DEFAULT_VALUE_TYPES = new Set<EntityFieldType>([
  "text",
  "textarea",
  "number",
  "boolean",
  "datetime",
  "daysCount",
  "time",
  "period",
  "phone",
  "email",
  "url",
  "list",
  "relation",
  "belonging",
]);

export function canShowFieldAsProgress(
  type: EntityFieldType,
  formulaResultType: EntityFormulaResultType = "number",
) {
  if (
    type === "formula" &&
    (formulaResultType === "date" || formulaResultType === "text")
  ) {
    return false;
  }
  return PROGRESS_TYPES.has(type);
}

/** Formula (and similar) fields that behave as numbers in settings / totals. */
export function isEntityNumericSettingsType(
  type: EntityFieldType,
  formulaResultType: EntityFormulaResultType = "number",
) {
  if (type === "daysCount") return false;
  if (
    type === "formula" &&
    (formulaResultType === "date" || formulaResultType === "text")
  ) {
    return false;
  }
  return isEntityNumericFieldType(type);
}

const COMPUTED_DEFAULT_TYPES = new Set<EntityFieldType>([
  "lookup",
  "formula",
  "rollup",
  "numberSum",
  "timeHours",
  "relatedTimeHours",
]);

/** Lists need saved options; relations need a target entity. */
export function canHaveDefaultValue(
  type: EntityFieldType,
  {
    hasListOptions,
    hasRelationTarget,
    allowManualInput = false,
    valueType,
  }: {
    /** @deprecated kept for call-site compat; ignored. */
    relationToUsers?: boolean;
    hasListOptions: boolean;
    hasRelationTarget?: boolean;
    /** @deprecated defaults live in RelationGroupsSettings levels. */
    hasRelationGroupsConfig?: boolean;
    /** Computed fields: only with «Возможен ручной ввод». */
    allowManualInput?: boolean;
    /**
     * Effective control type for computed defaults (lookup target / formula
     * date → datetime). Defaults to `type`.
     */
    valueType?: EntityFieldType;
  },
) {
  if (type === "file" || type === "dependencies") return false;
  if (COMPUTED_DEFAULT_TYPES.has(type)) {
    if (!allowManualInput) return false;
    const effective = valueType ?? type;
    if (effective === "relation" || effective === "belonging") {
      return Boolean(hasRelationTarget);
    }
    if (effective === "list") return hasListOptions;
    // number / text / datetime stand-ins always OK once manual is on
    return true;
  }
  if (!DEFAULT_VALUE_TYPES.has(type)) return false;
  if (type === "relation" || type === "belonging") {
    return Boolean(hasRelationTarget);
  }
  if (type === "list") return hasListOptions;
  return true;
}

export function rollupNeedsValueField(aggregation: EntityRollupAggregation) {
  return aggregation !== "count";
}

export function createFieldTypeSettingsDraft(
  field: EntityField | null | undefined,
  entity: Pick<Entity, "fields"> | null,
): FieldTypeSettingsDraft {
  const operands = entity
    ? getEntityFormulaOperands(entity, field?.id ?? null)
    : [];
  const formulaExpression = field?.formula?.expression ?? "";
  const formulaResultType: EntityFormulaResultType =
    field?.type === "formula"
      ? field.formula?.resultType != null
        ? getEntityFormulaResultType(field)
        : suggestFormulaResultType(formulaExpression)
      : "number";
  return {
    formulaText: field?.formula
      ? formulaToDisplay(
          formulaExpression,
          (id) => operands.find((item) => item.id === id)?.name ?? null,
        )
      : "",
    formulaDecimals: field?.formula?.decimals ?? 2,
    formulaResultType,
    formulaShowOnCreate: field?.formula?.showOnCreate === true,
    allowManualInput: field?.allowManualInput === true,
    rollup: field?.rollup ?? null,
    lookup: field?.lookup ?? null,
    relatedTimeHours: field?.relatedTimeHours ?? null,
    daysCount: field?.daysCount ?? null,
    dependencies: field?.dependencies ?? { sameFieldId: null },
    relationGroups: field?.relationGroups
      ? {
          levels: field.relationGroups.levels.map((level) => ({
            ...level,
            displayFieldIds: [...level.displayFieldIds],
            defaultIds: [...level.defaultIds],
            layout: level.layout ?? "column",
            source:
              level.source.kind === "entity"
                ? { ...level.source }
                : { ...level.source },
          })),
        }
      : emptyEntityRelationGroupsConfig(),
    defaultValue: field?.defaultValue ?? null,
    relationFilter: field?.relationFilter ?? null,
    relationAutofill: field?.relationAutofill ?? null,
    autofillFrom: field?.autofillFrom ?? null,
    deadline: field?.deadline ?? null,
    datetimeRestrictions: field?.datetimeRestrictions ?? null,
    numberRestrictions: field?.numberRestrictions ?? null,
    progress: field?.numberDisplay === "progress",
    signColor: field?.numberSignColor ?? null,
  };
}

function compileDraftFormula(
  draft: FieldTypeSettingsDraft,
  entity: Pick<Entity, "fields"> | null,
  fieldId: string | null,
) {
  return compileFormulaText(
    draft.formulaText,
    entity ? getEntityFormulaOperands(entity, fieldId) : [],
  );
}

/** Why the settings cannot be saved yet (`null` — valid). */
export function getFieldTypeSettingsError(
  type: EntityFieldType,
  draft: FieldTypeSettingsDraft,
  entity: Pick<Entity, "id" | "fields" | "tabs" | "timeTracking"> | null,
  fieldId: string | null,
  entities: readonly Entity[] = [],
): string | null {
  if (type === "formula") {
    const compiled = compileDraftFormula(draft, entity, fieldId);
    return compiled.ok ? null : compiled.error;
  }
  if (type === "list" && draft.formulaText.trim().length > 0) {
    const compiled = compileDraftFormula(draft, entity, fieldId);
    return compiled.ok ? null : compiled.error;
  }
  if (type === "rollup") {
    if (!draft.rollup) return "Выберите связанные записи";
    if (
      rollupNeedsValueField(draft.rollup.aggregation) &&
      !draft.rollup.valueFieldId
    ) {
      return "Выберите поле для расчёта";
    }
  }
  if (type === "relatedTimeHours") {
    const config = draft.relatedTimeHours;
    if (!config) return "Выберите источник суммирования";
    if (config.source === "tab") {
      const tab = entity?.tabs.find((item) => item.id === config.tabId);
      const linkedEntityId = tab?.linkedEntityId?.trim() || null;
      const target = linkedEntityId
        ? entities.find((item) => item.id === linkedEntityId)
        : null;
      if (
        !entity ||
        !tab ||
        tab.kind !== "entity" ||
        !target ||
        !getEntityTimeTracking(target, entities) ||
        !resolveEntityTabParentLinkFieldId(tab, target, entity.id)
      ) {
        return "Выберите вкладку сущности с учётом времени";
      }
    } else {
      const relation = entity?.fields.find(
        (field) => field.id === config.relationFieldId,
      );
      const targetId = relation ? getEntityRelationTargetId(relation) : null;
      const target = targetId
        ? entities.find((item) => item.id === targetId)
        : null;
      if (!relation || !target || !getEntityTimeTracking(target, entities)) {
        return "Выберите связь с сущностью, у которой настроен «Учёт времени»";
      }
    }
  }
  if (
    type === "lookup" &&
    (!draft.lookup?.relationFieldId || !draft.lookup.targetFieldId)
  ) {
    return "Выберите связь и поле";
  }
  if (type === "relationGroups") {
    if (!isEntityRelationGroupsConfigReady(draft.relationGroups)) {
      return "Настройте все уровни вложенности";
    }
  }
  return null;
}

/** Settings to save for `type` (other types' settings are cleared). */
export function resolveFieldTypeSettings(
  type: EntityFieldType,
  draft: FieldTypeSettingsDraft,
  entity: Pick<Entity, "fields"> | null,
  fieldId: string | null,
): EntityFieldTypeSettings {
  const compiled =
    type === "formula" ||
    (type === "list" && draft.formulaText.trim().length > 0)
      ? compileDraftFormula(draft, entity, fieldId)
      : null;
  const formulaIsDate =
    type === "formula" && draft.formulaResultType === "date";
  const formulaIsText =
    type === "formula" && draft.formulaResultType === "text";
  return {
    formula: compiled?.ok
      ? {
          expression: compiled.expression,
          decimals: formulaIsDate || formulaIsText ? 0 : draft.formulaDecimals,
          ...(draft.formulaResultType === "date"
            ? { resultType: "date" as const }
            : {}),
          ...(draft.formulaResultType === "text"
            ? { resultType: "text" as const }
            : {}),
          ...(draft.formulaShowOnCreate ? { showOnCreate: true } : {}),
          ...(type === "list" ? { resultType: "text" as const } : {}),
        }
      : undefined,
    rollup: type === "rollup" ? (draft.rollup ?? undefined) : undefined,
    lookup: type === "lookup" ? (draft.lookup ?? undefined) : undefined,
    relatedTimeHours:
      type === "relatedTimeHours"
        ? (draft.relatedTimeHours ?? undefined)
        : undefined,
    daysCount:
      type === "daysCount"
        ? (draft.daysCount ?? createDefaultDaysCountConfig())
        : undefined,
    dependencies: type === "dependencies" ? draft.dependencies : undefined,
    relationGroups:
      type === "relationGroups" ? draft.relationGroups : undefined,
    defaultValue: draft.defaultValue ?? undefined,
    relationFilter:
      type === "relation" ? (draft.relationFilter ?? undefined) : undefined,
    // Legacy bridge mappings — no longer edited in UI; keep when present on relation.
    relationAutofill:
      type === "relation" || type === "belonging"
        ? (draft.relationAutofill ?? undefined)
        : undefined,
    autofillFrom:
      type === "file" ||
      type === "dependencies" ||
      type === "relationGroups" ||
      (canEntityFieldAllowManualInput(type) && !draft.allowManualInput)
        ? undefined
        : (draft.autofillFrom ?? undefined),
    deadline: type === "datetime" ? (draft.deadline ?? undefined) : undefined,
    datetimeRestrictions:
      type === "datetime"
        ? (draft.datetimeRestrictions ?? undefined)
        : undefined,
    numberRestrictions:
      type === "number" ? (draft.numberRestrictions ?? undefined) : undefined,
    numberDisplay:
      !formulaIsDate &&
      draft.progress &&
      canShowFieldAsProgress(type, draft.formulaResultType)
        ? "progress"
        : undefined,
    numberSignColor:
      !formulaIsDate &&
      draft.signColor &&
      isEntityNumericSettingsType(type, draft.formulaResultType)
        ? draft.signColor
        : undefined,
    allowManualInput:
      canEntityFieldAllowManualInput(type) && draft.allowManualInput
        ? true
        : undefined,
  };
}
