import { DatePicker } from "@/shared/ui/date-picker";
import { DateRangePicker } from "@/shared/ui/date-range-picker";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Switch } from "@/shared/ui/switch";
import { RichTextEditor } from "@/shared/ui/rich-text-editor";
import { TimePicker } from "@/shared/ui/time-picker";
import { Loader2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { readVisibleEntityRecords, useCurrentRole } from "@/entities/access";
import {
  applyEntityFieldValue,
  applyRelationAutofill,
  canRelationAutofill,
  collectRelationAutofillMappings,
  createEntityDraftRecord,
  asEntityDaysCountField,
  DaysCountControl,
  getEntityRecordById,
  getRelationAutofillButtonLabel,
  getRelationAutofillSourceRecordId,
  shouldRenderDaysCountControl,
  getRelationGroupsLevelEntityId,
  ListSelect,
  RelationGroupsFieldControl,
  RelationSelect,
  entityFieldInputType,
  formatRecordFieldValue,
  getEntityDisplayName,
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  getRelationFieldOptions,
  getRelationNestedParentField,
  getRelationRecordOptions,
  isEntityComputedAutoValueEmpty,
  isEntityComputedFieldType,
  isEntityFieldManualInputEnabled,
  isEntityFormulaDateField,
  isEntityNameField,
  isRelationFieldMultiValueInput,
  isValidEntityEmail,
  resolveTkpGipDepartmentRecordId,
  coerceEntityDatetimeStoredValue,
  clampNumberInputToRestrictionMax,
  getDatetimeRestrictionMinDate,
  getNumberRestrictionMaxValue,
  useTkpGipExtrasResolver,
  useTkpGipLeadContext,
  entityNumberInputPlaceholder,
  formatEntityDecimalInputValue,
  getEntityFieldFractionDigits,
  normalizeEntityDecimalInput,
  normalizeEntityPhoneValue,
  parseEntityPeriod,
  parseEntityRelationIds,
  serializeEntityPeriod,
  resolveEntityComputedManualEditField,
  resolveEntityListFieldOptions,
  resolveEntityLookupTarget,
  resolveEntityScheduleFields,
  type Entity,
  type EntityField,
  type EntityListOption,
  type EntityRecord,
  type EntityRelationGroupsMode,
  type EntityValueContext,
} from "@/entities/entity";
import { extractIsoDate } from "@/shared/lib/business-days";
import { TemplateFieldInput } from "@/features/manage-automations/ui/TemplateFieldInput";
import {
  applyPaymentRequestRelationCascade,
  isPaymentRequestRelationCascadeField,
} from "@/features/hardcode/payment-requests/model/relation-cascade";
import { joinDatetime, splitDatetime } from "@/shared/lib/format-date";
import { DependenciesFieldControl } from "./DependenciesFieldControl";
import { FileFieldControl } from "./FileFieldControl";

/** Stable loading fallback for the async host-record values. */
const EMPTY_HOST_VALUES: Record<string, string> = {};

function FormattedNumberInput({
  id,
  value,
  decimals,
  unit,
  unitPadCh,
  placeholder,
  maxValue,
  onChange,
}: {
  id: string;
  value: string;
  decimals: number;
  unit: string | null;
  unitPadCh: number;
  placeholder: string;
  maxValue: number | null;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);

  const displayValue = formatEntityDecimalInputValue(value, decimals, {
    padDecimals: !focused && Boolean(unit) && decimals > 0,
  });

  return (
    <div className="relative">
      <Input
        ref={inputRef}
        id={id}
        type="text"
        inputMode="decimal"
        value={displayValue}
        placeholder={placeholder}
        style={unit ? { paddingRight: `${unitPadCh}ch` } : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => {
          const el = event.currentTarget;
          const rawNext = event.target.value;
          const caret = el.selectionStart ?? rawNext.length;
          // Count non-space characters left of the caret to keep caret stable across space re-grouping.
          const nonSpacesBefore = rawNext
            .slice(0, caret)
            .replace(/\s/g, "").length;

          const clamped = clampNumberInputToRestrictionMax(
            normalizeEntityDecimalInput(rawNext, decimals),
            maxValue,
            decimals,
          );
          onChange(clamped);

          const formattedNext = formatEntityDecimalInputValue(
            clamped,
            decimals,
          );
          let seen = 0;
          let nextCaret = formattedNext.length;
          for (let i = 0; i < formattedNext.length; i += 1) {
            if (seen >= nonSpacesBefore) {
              nextCaret = i;
              break;
            }
            if (formattedNext[i] !== " ") seen += 1;
          }
          requestAnimationFrame(() => {
            if (
              inputRef.current &&
              document.activeElement === inputRef.current
            ) {
              inputRef.current.setSelectionRange(nextCaret, nextCaret);
            }
          });
        }}
      />
      {unit ? (
        <span
          className="pointer-events-none absolute top-1/2 right-3 max-w-[45%] -translate-y-1/2 truncate text-sm text-muted-foreground"
          title={unit}
          aria-hidden
        >
          {unit}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Where a computed value comes from — shown next to the field title.
 * Lookup: из записи «Отдел».
 */
function getComputedSourceCaption(
  entity: Entity,
  field: EntityField,
  entities: readonly Entity[],
): string {
  switch (field.type) {
    case "lookup": {
      const target = resolveEntityLookupTarget(entity, field, entities);
      const bridge = target?.relationField;
      if (bridge) {
        const name = getEntityFieldDisplayName(bridge);
        return bridge.type === "relationGroups"
          ? `из наборов «${name}»`
          : `из записи «${name}»`;
      }
      const relationField = field.lookup?.relationFieldId
        ? entity.fields.find(
            (item) => item.id === field.lookup?.relationFieldId,
          )
        : null;
      if (relationField) {
        return relationField.type === "relationGroups"
          ? `из наборов «${getEntityFieldDisplayName(relationField)}»`
          : `из записи «${getEntityFieldDisplayName(relationField)}»`;
      }
      return "из записи";
    }
    case "formula":
      return "рассчитывается по формуле";
    case "rollup": {
      const sourceId = field.rollup?.sourceEntityId;
      const source = sourceId
        ? entities.find((item) => item.id === sourceId)
        : null;
      return source
        ? `считается по «${getEntityDisplayName(source)}»`
        : "считается по связанным записям";
    }
    case "timeHours":
      return "сумма часов «Учёт времени» и заданий";
    case "relatedTimeHours": {
      const config = field.relatedTimeHours;
      if (config?.source === "tab") {
        const tab = entity.tabs.find((item) => item.id === config.tabId);
        return tab
          ? `сумма часов по вкладке «${tab.name.trim() || "Без названия"}»`
          : "сумма часов по вкладке";
      }
      const relation =
        config?.source === "relation"
          ? entity.fields.find((item) => item.id === config.relationFieldId)
          : null;
      return relation
        ? `сумма часов по «${getEntityFieldDisplayName(relation)}»`
        : "сумма часов связанных записей";
    }
    case "numberSum": {
      const names = field.sumFieldIds
        .map((id) => entity.fields.find((item) => item.id === id))
        .filter((item): item is EntityField => item != null)
        .map((item) => getEntityFieldDisplayName(item));
      if (names.length === 0) return "сумма полей";
      if (names.length <= 3) return `сумма: ${names.join(" + ")}`;
      return `сумма ${names.length} полей`;
    }
    default:
      return "авто";
  }
}

function RequiredMark({ required }: { required?: boolean }) {
  if (!required) return null;
  return <span className="text-destructive"> *</span>;
}

/** Filtered options plus already selected records that the filter hides. */
function getRelationControlOptions(
  ctx: EntityValueContext,
  entity: Entity,
  field: EntityField,
  values: Record<string, string | undefined>,
  recordId: string,
  target: Entity | null,
  entities: readonly Entity[],
) {
  const options = getRelationFieldOptions(ctx, entity, values, field, recordId);
  const nestedParent = getRelationNestedParentField(entity, field, entities);
  // Parent required for nested cascade — don't keep orphans when it's empty.
  if (
    nestedParent &&
    parseEntityRelationIds(values[nestedParent.id]).length === 0
  ) {
    return options;
  }
  const known = new Set(options.map((option) => option.id));
  const selected = new Set(parseEntityRelationIds(values[field.id]));
  const hidden = getRelationRecordOptions(target).filter(
    (option) => selected.has(option.id) && !known.has(option.id),
  );
  return hidden.length > 0 ? [...options, ...hidden] : options;
}

/**
 * «Стадия/отделы»: «ГИП» скрыт в пикере (чип + опции). В значение его
 * дописывает только persist/fan-out — не на каждый onChange, иначе правки
 * и удаления перетирались.
 */
function TkpRelationGroupsControl({
  id,
  ctx,
  entity,
  field,
  value,
  onChange,
  mode,
  entities,
  softFillParent,
  recordId,
  formValues,
}: {
  id: string;
  ctx: EntityValueContext;
  entity: Entity;
  field: EntityField;
  value: string;
  onChange: (value: string) => void;
  mode: EntityRelationGroupsMode;
  entities: readonly Entity[];
  softFillParent: { entity: Entity; record: EntityRecord } | null;
  recordId: string;
  formValues: Record<string, string | undefined>;
}) {
  // Live host values come from the store asynchronously; form draft overlays them.
  const storeHostRecord = useAsyncValue(
    () => getEntityRecordById(entity, recordId),
    [entity, recordId],
  );
  const storeHostValues =
    storeHostRecord.status === "ready"
      ? (storeHostRecord.value?.values ?? EMPTY_HOST_VALUES)
      : EMPTY_HOST_VALUES;
  const hostRecord = createEntityDraftRecord(
    { ...storeHostValues, ...formValues },
    recordId,
  );
  const leadParent = useTkpGipLeadContext({
    hostEntity: entity,
    hostRecord,
    entities,
    softFillParent,
  });
  const resolveRecordExtras = useTkpGipExtrasResolver({
    ctx,
    hostEntity: entity,
    leadParent,
  });
  const gipDepartmentId = useAsyncValue(
    () => resolveTkpGipDepartmentRecordId(entity, entities),
    [entity, entities],
  );
  const hiddenNestedRecordIds = useMemo(() => {
    const gipId =
      gipDepartmentId.status === "ready" ? gipDepartmentId.value : null;
    return gipId ? new Set([gipId]) : undefined;
  }, [gipDepartmentId]);
  const levelEntityIds = useMemo(() => {
    const config = field.relationGroups;
    if (!config) return [] as string[];
    const ids: string[] = [];
    let previous: string | null = null;
    for (const level of config.levels) {
      const id = getRelationGroupsLevelEntityId(
        level,
        previous,
        (entityId, fieldId) => {
          const host = entities.find((item) => item.id === entityId);
          const source = host?.fields.find((item) => item.id === fieldId);
          return source ? getEntityRelationTargetId(source) : null;
        },
      );
      if (!id) continue;
      ids.push(id);
      previous = id;
    }
    return ids;
  }, [entities, field.relationGroups]);
  const allowedRecordIds = useAsyncValue(async () => {
    const map = new Map<string, Set<string>>();
    for (const id of levelEntityIds) {
      const target = entities.find((item) => item.id === id);
      if (!target) continue;
      const visible = await readVisibleEntityRecords(target);
      map.set(id, new Set(visible.map((record) => record.id)));
    }
    return map;
  }, [entities, levelEntityIds]);

  return (
    <RelationGroupsFieldControl
      id={id}
      ctx={ctx}
      field={field}
      value={value}
      onChange={onChange}
      mode={mode}
      hiddenNestedRecordIds={hiddenNestedRecordIds}
      catalogFilterSource={{ entity, record: hostRecord }}
      resolveRecordExtras={resolveRecordExtras}
      allowedRecordIds={
        allowedRecordIds.status === "ready" ? allowedRecordIds.value : new Map()
      }
    />
  );
}

export function RecordFieldControl({
  ctx,
  entity,
  field,
  value,
  values = {},
  onChange,
  listOptions = [],
  listDisabled = false,
  listDisabledHint,
  listMultiple = false,
  listAllowEmpty = true,
  showColors = false,
  entities = [],
  recordId,
  required: requiredOverride,
  relationGroupsMode = "full",
  softFillParent = null,
  emptyNumberPlaceholder = false,
  /** Create dialog: spawn-per-user fields allow multi-pick to fan out. */
  creating = false,
  /**
   * Task form write: do not hide catalog relation options by entity data-scope
   * (e.g. «Шаблоны работ» under own-scope). Field relationFilter still applies.
   */
  bypassCatalogAcl = false,
  onOpenRelation,
  onApplyValues,
  maxDate,
}: {
  /** Preview context: computed values follow the unsaved `values`. */
  ctx: EntityValueContext;
  entity: Entity;
  field: EntityField;
  value: string;
  values?: Record<string, string | undefined>;
  onChange: (value: string) => void;
  listOptions?: EntityListOption[];
  listDisabled?: boolean;
  listDisabledHint?: string;
  listMultiple?: boolean;
  /** When false, a list cannot be cleared (e.g. status under a process). */
  listAllowEmpty?: boolean;
  /**
   * Parent record when editing a linked child (e.g. «Разбор ТКП» for
   * «Расчёты отделов») — used by product hardcodes.
   */
  softFillParent?: { entity: Entity; record: EntityRecord } | null;
  bypassCatalogAcl?: boolean;
  /** Ask mode for `relationGroups` (items / nested / full). */
  relationGroupsMode?: EntityRelationGroupsMode;
  showColors?: boolean;
  entities?: Entity[];
  recordId: string;
  /** Overrides `field.required` (e.g. required by the chosen status). */
  required?: boolean;
  /** Soft-fill formula/manual: no grey `0,00` when the value is still empty. */
  emptyNumberPlaceholder?: boolean;
  /** Create dialog: spawn-per-user fields allow multi-pick to fan out. */
  creating?: boolean;
  /** Open a related / belonging record from the chip label. */
  onOpenRelation?: (entityId: string, recordId: string) => void;
  /**
   * Batch write after relation autofill (already run through
   * `applyRelationAutofill` / `applyEntityFieldValue`).
   */
  onApplyValues?: (next: Record<string, string>) => void;
  /** Inclusive max `YYYY-MM-DD` for datetime date pickers. */
  maxDate?: string;
}) {
  const id = `record-${field.id}`;
  const label = getEntityFieldDisplayName(field);
  const hint = field.hint;
  const required = requiredOverride ?? field.required;
  const targetId = getEntityRelationTargetId(field);
  const target = targetId
    ? (entities.find((item) => item.id === targetId) ?? null)
    : null;
  const [autofillBusy, setAutofillBusy] = useState(false);
  const relationUnavailable =
    (field.type === "relation" || field.type === "belonging") && !target;
  const nestedParentField =
    field.type === "relation"
      ? getRelationNestedParentField(entity, field, entities)
      : null;
  const relationParentEmpty =
    nestedParentField != null &&
    parseEntityRelationIds(values[nestedParentField.id]).length === 0;
  const relationDisabledHint = nestedParentField
    ? `Сначала выберите «${getEntityFieldDisplayName(nestedParentField)}»`
    : undefined;
  const role = useCurrentRole();
  const visibleRelationIds = useAsyncValue(async () => {
    if (bypassCatalogAcl) return null;
    if (field.type !== "relation" && field.type !== "belonging") return null;
    const catalog =
      field.type === "belonging"
        ? (entities.find((item) => item.id === entity.id) ?? entity)
        : target;
    if (!catalog || !role) return new Set<string>();
    const visible = await readVisibleEntityRecords(catalog);
    return new Set(visible.map((record) => record.id));
  }, [bypassCatalogAcl, entities, entity, field.type, role, target]);

  const labelNode = (
    <Label htmlFor={id}>
      {label}
      <RequiredMark required={required} />
    </Label>
  );

  if (isEntityComputedFieldType(field.type)) {
    const draftRecord = createEntityDraftRecord(values, recordId);
    const sourceCaption = getComputedSourceCaption(entity, field, entities);
    const autoEmpty = isEntityComputedAutoValueEmpty(
      ctx,
      entity,
      draftRecord,
      field,
    );
    const manualEnabled = isEntityFieldManualInputEnabled(field);
    const schedule = resolveEntityScheduleFields(entity);
    const scheduleOwned =
      schedule != null &&
      (field.id === schedule.startField.id ||
        field.id === schedule.durationField.id ||
        field.id === schedule.endField.id);
    // Formula / rollup / sum with manual: always editable (soft-fill from parent).
    // Schedule trio formulas are editable even without «ручной ввод».
    // Date formulas use a datetime stand-in (see resolveEntityComputedManualEditField).
    // Lookup: editable only when auto is empty (or already overridden).
    const preferManualEdit =
      (manualEnabled || scheduleOwned) &&
      (field.type === "formula" ||
        field.type === "rollup" ||
        field.type === "numberSum" ||
        field.type === "timeHours" ||
        field.type === "relatedTimeHours" ||
        autoEmpty ||
        value.trim().length > 0);
    const manualEditField = preferManualEdit
      ? resolveEntityComputedManualEditField(entity, field, entities)
      : null;

    if (manualEditField) {
      // Soft-fill may persist ISO dates into formulas without resultType:"date"
      // (legacy). Edit those as a date picker, not a number input.
      const isoDateValue = extractIsoDate(value);
      const dateManualEditField =
        manualEditField.type === "number" && isoDateValue
          ? ({
              ...manualEditField,
              type: "datetime" as const,
              datetimeWithTime: false,
              unitSuffix: null,
              includeInTotal: false,
              numberDisplay: undefined,
              numberSignColor: undefined,
            } satisfies EntityField)
          : manualEditField;
      const softManualNumber =
        dateManualEditField.type !== "datetime" &&
        !isEntityFormulaDateField(field) &&
        (field.type === "formula" ||
          field.type === "rollup" ||
          field.type === "numberSum" ||
          field.type === "timeHours" ||
          field.type === "relatedTimeHours");
      return (
        <RecordFieldControl
          ctx={ctx}
          entity={entity}
          field={{ ...dateManualEditField, hint: "" }}
          value={
            isoDateValue && dateManualEditField.type === "datetime"
              ? isoDateValue
              : value
          }
          values={values}
          onChange={onChange}
          entities={entities}
          listOptions={
            manualEditField.type === "list"
              ? resolveEntityListFieldOptions(manualEditField, entities)
              : listOptions
          }
          listMultiple={
            manualEditField.type === "list"
              ? manualEditField.listMultiple
              : undefined
          }
          showColors={
            manualEditField.type === "list"
              ? manualEditField.listUseColors
              : undefined
          }
          relationGroupsMode={relationGroupsMode}
          softFillParent={softFillParent}
          bypassCatalogAcl={bypassCatalogAcl}
          recordId={recordId}
          required={required}
          emptyNumberPlaceholder={softManualNumber}
          creating={creating}
          onOpenRelation={onOpenRelation}
          maxDate={maxDate}
        />
      );
    }

    const display = formatRecordFieldValue(ctx, entity, draftRecord, field);
    const autoIsDate = isEntityFormulaDateField(field);
    return (
      <div className="flex flex-col gap-2">
        <div className="flex min-w-0 items-baseline gap-x-1.5 gap-y-0.5">
          <Label htmlFor={id} className="shrink-0">
            {label}
            <RequiredMark required={required} />
          </Label>
          <span className="min-w-0 truncate text-[11px] leading-snug text-muted-foreground">
            {sourceCaption}
          </span>
        </div>
        <div
          id={id}
          className={
            autoIsDate
              ? "flex h-9 items-center rounded-md border border-border/70 bg-muted/30 px-2.5 text-sm text-foreground"
              : "flex h-9 items-center rounded-md border border-border/70 bg-muted/30 px-2.5 text-sm tabular-nums text-foreground"
          }
        >
          <span
            className={
              display === "—" ? "text-muted-foreground/70" : "font-medium"
            }
          >
            {display}
          </span>
          <span className="ml-auto text-[11px] text-muted-foreground">
            авто
          </span>
        </div>
      </div>
    );
  }

  if (field.type === "dependencies") {
    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : null}
        <DependenciesFieldControl
          id={id}
          ctx={ctx}
          entity={entity}
          field={field}
          value={value}
          values={values}
          recordId={recordId}
          onChange={onChange}
        />
      </div>
    );
  }

  if (field.type === "relationGroups") {
    const entityCatalog = entities.length > 0 ? entities : (ctx.entities ?? []);
    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : null}
        <TkpRelationGroupsControl
          id={id}
          ctx={ctx}
          entity={entity}
          field={field}
          value={value}
          onChange={onChange}
          mode={relationGroupsMode}
          entities={entityCatalog}
          softFillParent={softFillParent}
          recordId={recordId}
          formValues={values}
        />
      </div>
    );
  }

  if (field.type === "boolean") {
    return (
      <div className="flex h-full min-h-10 items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label htmlFor={id}>
            {label}
            <RequiredMark required={required} />
          </Label>
          {hint ? (
            <span className="text-xs text-muted-foreground">{hint}</span>
          ) : null}
        </div>
        <Switch
          id={id}
          checked={value === "true"}
          onCheckedChange={(next) => onChange(next ? "true" : "false")}
        />
      </div>
    );
  }

  if (field.type === "list") {
    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : listDisabled && listDisabledHint ? (
          <span className="text-xs text-muted-foreground">
            {listDisabledHint}
          </span>
        ) : null}
        <ListSelect
          options={listOptions}
          value={value}
          allowEmpty={!required && listAllowEmpty}
          allowOther={field.listAllowOther && !listMultiple}
          multiple={listMultiple}
          showColors={showColors}
          disabled={listDisabled}
          aria-label={label}
          className="h-9 rounded-md border-input shadow-xs"
          onChange={onChange}
        />
      </div>
    );
  }

  if (shouldRenderDaysCountControl(field, value)) {
    const daysField = asEntityDaysCountField(field);
    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : null}
        <DaysCountControl
          id={id}
          value={value}
          config={daysField.daysCount}
          aria-label={label}
          onChange={onChange}
        />
      </div>
    );
  }

  if (field.type === "relation" || field.type === "belonging") {
    const belongingTarget =
      field.type === "belonging"
        ? (entities.find((item) => item.id === entity.id) ?? entity)
        : target;
    const stringValues = Object.fromEntries(
      Object.entries(values).map(([key, entry]) => [key, entry ?? ""]),
    );
    const hasAutofillMappings =
      collectRelationAutofillMappings(entity, field).length > 0;
    const needsRelationCascade = isPaymentRequestRelationCascadeField(
      entity,
      field,
    );
    const showAutofill =
      onApplyValues != null &&
      !relationParentEmpty &&
      canRelationAutofill(entity, field, stringValues);

    async function fillFromRelated(
      valuesForAutofill: Record<string, string>,
    ): Promise<Record<string, string> | null> {
      if (!onApplyValues || !belongingTarget) return null;
      const relatedId = getRelationAutofillSourceRecordId(
        field,
        valuesForAutofill,
      );
      if (!relatedId) return null;
      const relatedRecord = await getEntityRecordById(
        belongingTarget,
        relatedId,
      );
      if (!relatedRecord) return null;
      return applyRelationAutofill({
        entity,
        field,
        values: valuesForAutofill,
        entities,
        relatedRecord,
      });
    }

    async function fillRelatedChain(
      valuesForAutofill: Record<string, string>,
    ): Promise<Record<string, string>> {
      let next = valuesForAutofill;
      if (hasAutofillMappings && belongingTarget) {
        const autofilled = await fillFromRelated(next);
        if (autofilled) next = autofilled;
      }
      if (needsRelationCascade) {
        next = await applyPaymentRequestRelationCascade({
          entity,
          field,
          values: next,
          entities,
        });
      }
      return next;
    }

    async function handleRelationAutofill() {
      if (!onApplyValues || !belongingTarget || autofillBusy) return;
      setAutofillBusy(true);
      try {
        const next = await fillRelatedChain(stringValues);
        onApplyValues(next);
      } catch {
        toast.error("Не удалось автозаполнить из связи");
      } finally {
        setAutofillBusy(false);
      }
    }

    async function handleRelationChange(nextValue: string) {
      // No batch writer / nothing to cascade — plain single-field update.
      if (
        !onApplyValues ||
        relationParentEmpty ||
        (!hasAutofillMappings && !needsRelationCascade)
      ) {
        onChange(nextValue);
        return;
      }

      const base = applyEntityFieldValue(
        entity,
        stringValues,
        field.id,
        nextValue,
        entities,
      );
      const relatedId = getRelationAutofillSourceRecordId(field, base);
      if (!relatedId) {
        onChange(nextValue);
        return;
      }

      setAutofillBusy(true);
      try {
        onApplyValues(await fillRelatedChain(base));
      } catch {
        onChange(nextValue);
      } finally {
        setAutofillBusy(false);
      }
    }

    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : relationParentEmpty && relationDisabledHint ? (
          <span className="text-xs text-muted-foreground">
            {relationDisabledHint}
          </span>
        ) : null}
        {relationUnavailable && field.type === "relation" ? (
          <p className="flex h-9 items-center rounded-md border border-dashed border-border px-2.5 text-sm text-muted-foreground">
            Сущность не выбрана
          </p>
        ) : (
          <RelationSelect
            id={id}
            options={(() => {
              const options = getRelationControlOptions(
                ctx,
                entity,
                field,
                values,
                recordId,
                belongingTarget,
                entities,
              );
              // Task write / bypass: relationFilter already scopes the catalog
              // (e.g. templates by department) — do not re-cut by data-scope.
              if (bypassCatalogAcl) return options;
              // While ACL visibility loads, keep filter-matched options visible
              // (selected-only would flash «Ничего не найдено» on create).
              if (visibleRelationIds.status !== "ready") return options;
              const allowed = visibleRelationIds.value;
              if (!allowed) return options;
              const selected = new Set(
                parseEntityRelationIds(relationParentEmpty ? "" : value),
              );
              return options.filter(
                (option) => allowed.has(option.id) || selected.has(option.id),
              );
            })()}
            value={relationParentEmpty ? "" : value}
            multiple={isRelationFieldMultiValueInput(field, { creating })}
            disabled={relationParentEmpty}
            placeholder={
              relationParentEmpty
                ? (relationDisabledHint ?? "Не выбран")
                : field.type === "belonging"
                  ? "Без родителя"
                  : "Не выбран"
            }
            onChange={(nextValue) => {
              void handleRelationChange(nextValue);
            }}
            onOpenOption={
              onOpenRelation && belongingTarget
                ? (optionId) => onOpenRelation(belongingTarget.id, optionId)
                : undefined
            }
            openEntityId={
              onOpenRelation && belongingTarget ? belongingTarget.id : undefined
            }
          />
        )}
        {showAutofill ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 self-start px-2 text-xs text-muted-foreground hover:text-foreground"
            disabled={autofillBusy || relationParentEmpty}
            onClick={() => {
              void handleRelationAutofill();
            }}
          >
            {autofillBusy ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
            ) : null}
            {getRelationAutofillButtonLabel(belongingTarget)}
          </Button>
        ) : null}
      </div>
    );
  }

  if (field.type === "file") {
    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : null}
        <FileFieldControl
          id={id}
          value={value}
          entityId={entity.id}
          recordId={recordId}
          fieldId={field.id}
          onChange={onChange}
        />
      </div>
    );
  }

  if (isEntityNameField(field)) {
    const entityTemplate = entity.nameTemplate.trim();
    if (entityTemplate) {
      return (
        <div className="flex min-w-0 flex-col gap-2">
          {labelNode}
          <Input
            id={id}
            value={value}
            placeholder="Название записи"
            onChange={(event) => onChange(event.target.value)}
          />
          <p className="text-[11px] leading-snug text-muted-foreground">
            Подставляется из шаблона — можно изменить или дописать
          </p>
        </div>
      );
    }
    return (
      <TemplateFieldInput
        id={id}
        title={label}
        value={value}
        placeholder={hint || "Текст и поля записи"}
        fields={entity.fields.filter((item) => !isEntityNameField(item))}
        onChange={onChange}
        tone="form"
        required={required}
      />
    );
  }

  if (field.type === "textarea") {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2">
        {labelNode}
        <RichTextEditor
          id={id}
          value={value}
          placeholder={hint || undefined}
          className="min-h-0 flex-1"
          editorClassName="min-h-20"
          hint={null}
          onChange={onChange}
        />
      </div>
    );
  }

  if (field.type === "datetime") {
    // Legacy period JSON in a «Дата» field → edit the start date cleanly.
    const normalized = coerceEntityDatetimeStoredValue(value);
    const { date, time } = splitDatetime(normalized);
    const withTime = field.datetimeWithTime !== false;
    const schedule = resolveEntityScheduleFields(entity);
    const isScheduleEnd = schedule?.endField.id === field.id;
    const scheduleCaption = isScheduleEnd ? "связан с длительностью" : null;
    const draftForRestrictions = createEntityDraftRecord(
      values ?? { [field.id]: value },
      recordId,
    );
    const minDate = getDatetimeRestrictionMinDate(field, {
      ctx,
      entity,
      record: draftForRestrictions,
    });

    return (
      <div className="flex flex-col gap-2">
        <div className="flex min-w-0 items-baseline gap-x-1.5 gap-y-0.5">
          <Label htmlFor={`${id}-date`} className="shrink-0">
            {label}
            <RequiredMark required={required} />
          </Label>
          {scheduleCaption ? (
            <span className="min-w-0 truncate text-[11px] leading-snug text-muted-foreground">
              {scheduleCaption}
            </span>
          ) : null}
        </div>
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : null}
        {withTime ? (
          <div className="grid grid-cols-[1.25fr_1fr] gap-2">
            <DatePicker
              id={`${id}-date`}
              value={date}
              min={minDate ?? undefined}
              max={maxDate}
              aria-label={`${label}: дата`}
              onChange={(next) => {
                if (minDate && next && next < minDate) return;
                if (maxDate && next && next > maxDate) return;
                onChange(joinDatetime(next, time));
              }}
            />
            <TimePicker
              id={`${id}-time`}
              value={time}
              aria-label={`${label}: время (необязательно)`}
              onChange={(next) => onChange(joinDatetime(date, next))}
            />
          </div>
        ) : (
          <DatePicker
            id={`${id}-date`}
            value={date}
            min={minDate ?? undefined}
            max={maxDate}
            aria-label={label}
            onChange={(next) => {
              if (minDate && next && next < minDate) return;
              if (maxDate && next && next > maxDate) return;
              onChange(next);
            }}
          />
        )}
      </div>
    );
  }

  if (field.type === "period") {
    return (
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>
          {label}
          <RequiredMark required={required} />
        </Label>
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : null}
        <DateRangePicker
          id={id}
          value={parseEntityPeriod(value)}
          aria-label={label}
          placeholder="Начало — окончание"
          onChange={(next) => onChange(serializeEntityPeriod(next))}
        />
      </div>
    );
  }

  if (field.type === "time") {
    return (
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>
          {label}
          <RequiredMark required={required} />
        </Label>
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : null}
        <TimePicker
          id={id}
          value={value}
          aria-label={label}
          onChange={onChange}
        />
      </div>
    );
  }

  if (field.type === "phone") {
    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        <Input
          id={id}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={value}
          placeholder={hint || "+"}
          onChange={(event) =>
            onChange(normalizeEntityPhoneValue(event.target.value))
          }
        />
      </div>
    );
  }

  if (field.type === "number") {
    const unit = field.unitSuffix?.trim() || null;
    // Keep placeholder/value clear of the unit suffix (e.g. «раб. дн.»).
    const unitPadCh = unit ? Math.max(5, unit.length + 2.5) : 0;
    const decimals = getEntityFieldFractionDigits(field);
    const draftForRestrictions = createEntityDraftRecord(
      values ?? { [field.id]: value },
      recordId,
    );
    const maxValue = getNumberRestrictionMaxValue(field, {
      ctx,
      entity,
      record: draftForRestrictions,
    });
    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        <FormattedNumberInput
          id={id}
          value={value}
          decimals={decimals}
          unit={unit}
          unitPadCh={unitPadCh}
          placeholder={
            emptyNumberPlaceholder
              ? hint
              : hint || entityNumberInputPlaceholder(field.decimals)
          }
          maxValue={maxValue}
          onChange={onChange}
        />
      </div>
    );
  }

  if (field.type === "url") {
    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        <Input
          id={id}
          type="text"
          inputMode="url"
          autoComplete="url"
          value={value}
          placeholder={hint || "https://"}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    );
  }

  if (field.type === "email") {
    const invalid = value.trim().length > 0 && !isValidEntityEmail(value);
    return (
      <div className="flex flex-col gap-2">
        {labelNode}
        <Input
          id={id}
          type="email"
          inputMode="email"
          autoComplete="email"
          value={value}
          placeholder={hint || undefined}
          aria-invalid={invalid || undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        {invalid ? (
          <p className="text-xs text-destructive">Введите корректный email</p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {labelNode}
      <Input
        id={id}
        type={entityFieldInputType(field.type)}
        value={value}
        placeholder={hint || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
