import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Minus, X } from "lucide-react";
import { cn } from "@/shared/lib/cn";
import { getErrorMessage } from "@/shared/lib/error-message";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import {
  applyEntityFieldValue,
  applyTkpGipDepartmentUsers,
  softFillRelationsFromParentRecord,
  buildEntityTabDefaultFileEntries,
  createEntityDraftRecord,
  createEntityRecordId,
  createEntityRecordsWithUserSpawn,
  EntityFilesUploadPanel,
  entityFilesUploadTargetBlocks,
  getEntityTabFilesValueKey,
  isEntityFilesTab,
  sanitizeEntityRelationDependencies,
  serializeEntityTabFileEntries,
  getEntityFieldDisplayName,
  getEntityFieldGroupName,
  getEntityHeaderField,
  getEntityListParentField,
  getEntityPreviewValueContext,
  getVisibleListOptions,
  groupEntityFields,
  isEntityFieldGroupTitleHidden,
  applyEntityScheduleFieldSync,
  clearSiblingAllowManualFormulaValues,
  computeAllowManualFormulaSoftFill,
  getEntityRecordDialogTexts,
  reconcileEntityScheduleValues,
  resolveEntityScheduleFields,
  isEntityComputedAutoValueEmpty,
  isEntityAutoNumberField,
  isEntityComputedFieldType,
  isEntityComputedListField,
  isEntityFieldManualInputEnabled,
  isEntityFieldVisibleByConditions,
  isEntityFieldVisibleOnCreate,
  isEntityFieldVisibleOnRecord,
  isEntityInternal,
  isEntityNameField,
  isValidEntityEmail,
  resolveTaskMeetingHeaderField,
  taskMeetingSaveBlockReason,
  normalizeEntityFieldInputValue,
  parseEntityFieldFileValue,
  parseEntityListValueIds,
  PRIMARY_ENTITY_FIELD_GROUP,
  resolveEntityFieldDefaultValue,
  resolveEntityListFieldPresentation,
  updateEntityRecord,
  useCurrentUserRecordId,
  useEntityConfig,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import {
  canEntity,
  canField,
  useCurrentRole,
  useDisplayValueContext,
} from "@/entities/access";
import {
  excludePaymentRegistryPaidStatusOptions,
  isDdsOperationsEntity,
  notifyPaymentCalendarDdsChanged,
  PaymentPlanLinkSection,
  savePaymentPlanLinks,
  validatePaymentPlanLinks,
  type PlanLinkItem,
} from "@/features/hardcode";
import { RecordFieldControl } from "./RecordFieldControl";

export type EntityRecordSubmitMeta = {
  password?: string;
  /** Preallocated record id for create (storage paths / insert). */
  recordId?: string;
  /** Create, then move the new record to the next stage. */
  advanceStage?: boolean;
};

type EntityRecordDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entity: Entity;
  record?: EntityRecord | null;
  entities?: Entity[];
  presetValues?: Record<string, string>;
  presetPlanLinks?: PlanLinkItem[];
  /**
   * Parent host record for product soft-fill hardcodes
   * (e.g. «Разбор ТКП» → «Расчёты отделов» / ГИП).
   */
  softFillParent?: { entity: Entity; record: EntityRecord } | null;
  hiddenFieldIds?: Set<string>;
  /**
   * Task fill: the assignee may create the line the automation asks for
   * even when the catalog role has no «Создавать» on this entity.
   */
  bypassCatalogAcl?: boolean;
  /**
   * Computed fields that stay visible in a task-form dialog
   * (dept-calc line: «Ставка» and «Стоимость»).
   */
  previewComputedFieldIds?: ReadonlySet<string>;
  titleOverride?: string;
  submitLabel?: string;
  /** Extra create action, e.g. create and move to the next stage. */
  secondarySubmitLabel?: string;
  /** When creating a Users account — require password and pass it in meta. */
  requireAccountPassword?: boolean;
  /** When editing a Users account — optional password reset field. */
  allowAccountPasswordReset?: boolean;
  /**
   * Off for a form whose save is not the record's own (a DDS correction): the
   * plan links belong to the record on screen, not to what the save creates.
   */
  showPlanLinks?: boolean;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  onSubmit?: (
    values: Record<string, string>,
    meta: EntityRecordSubmitMeta,
  ) => void | Promise<void>;
};

function buildRecordValues(
  fields: EntityField[],
  recordValues: Record<string, string> | undefined,
  presetValues: Record<string, string> | undefined,
  currentUserRecordId: string | null,
) {
  const values: Record<string, string> = {};
  for (const field of fields) {
    const preset = presetValues?.[field.id];
    if (preset !== undefined) {
      values[field.id] = normalizeEntityFieldInputValue(field, preset);
      continue;
    }
    const existing = recordValues?.[field.id];
    if (existing !== undefined) {
      values[field.id] = normalizeEntityFieldInputValue(field, existing);
      continue;
    }
    const fallback = recordValues
      ? null
      : resolveEntityFieldDefaultValue(field, currentUserRecordId);
    values[field.id] = fallback ?? (field.type === "boolean" ? "false" : "");
  }
  return values;
}

function seedCreateUploadValues(
  entity: Entity,
  values: Record<string, string>,
): Record<string, string> {
  const target = entity.createUpload;
  if (!target) return values;
  const tab = entity.tabs.find(
    (item) => item.id === target.filesTabId && isEntityFilesTab(item),
  );
  if (!tab) return values;
  const key = getEntityTabFilesValueKey(tab.id);
  if (values[key] !== undefined) return values;
  const entries = buildEntityTabDefaultFileEntries(
    tab.defaultFolders,
    new Date().toISOString(),
  );
  return {
    ...values,
    [key]: serializeEntityTabFileEntries(entries),
  };
}

function canSubmitRecord(
  entity: Entity,
  fields: EntityField[],
  values: Record<string, string>,
  ctx: EntityValueContext,
  recordId: string,
  requireCreateUpload = true,
) {
  const draft = createEntityDraftRecord(values, recordId);
  const fieldsOk = fields.every((field) => {
    if (
      (isEntityComputedFieldType(field.type) ||
        isEntityComputedListField(field)) &&
      !isEntityFieldManualInputEnabled(field)
    ) {
      return true;
    }
    // Entity name template soft-fills the title; empty name still has a
    // display fallback from the template, so do not block create/edit.
    if (
      isEntityNameField(field) &&
      entity.nameTemplate.trim().length > 0 &&
      !(values[field.id] ?? "").trim()
    ) {
      return true;
    }
    const raw = values[field.id] ?? "";
    if (field.type === "email" && !isValidEntityEmail(raw)) return false;
    if (!field.required) return true;
    if (field.type === "boolean") return true;
    if (field.type === "file") {
      return parseEntityFieldFileValue(raw) != null;
    }
    // Manual-enabled computed: required only when auto is empty.
    if (isEntityComputedFieldType(field.type)) {
      if (!isEntityComputedAutoValueEmpty(ctx, entity, draft, field)) {
        return true;
      }
      return raw.trim().length > 0;
    }
    return raw.trim().length > 0;
  });
  if (!fieldsOk) return false;
  if (taskMeetingSaveBlockReason(entity, values)) return false;
  // Upload UI / __tab_files__ seeding are create-only — do not gate edit.
  if (!requireCreateUpload) return true;
  if (!entity.createUpload?.required) return true;
  return !entityFilesUploadTargetBlocks(entity, values, entity.createUpload);
}

function normalizeRecordValues(
  fields: EntityField[],
  values: Record<string, string>,
) {
  const next: Record<string, string> = { ...values };
  for (const field of fields) {
    next[field.id] = normalizeEntityFieldInputValue(
      field,
      next[field.id] ?? "",
    );
  }
  return next;
}

function EntityRecordForm({
  entity,
  record,
  entities,
  presetValues,
  presetPlanLinks,
  softFillParent = null,
  hiddenFieldIds,
  bypassCatalogAcl = false,
  previewComputedFieldIds,
  titleOverride,
  submitLabel,
  secondarySubmitLabel,
  requireAccountPassword = false,
  allowAccountPasswordReset = false,
  showPlanLinks = true,
  onOpenRelation,
  onCancel,
  onSubmit,
}: {
  entity: Entity;
  record?: EntityRecord | null;
  entities: Entity[];
  presetValues?: Record<string, string>;
  presetPlanLinks?: PlanLinkItem[];
  softFillParent?: { entity: Entity; record: EntityRecord } | null;
  hiddenFieldIds?: Set<string>;
  bypassCatalogAcl?: boolean;
  previewComputedFieldIds?: ReadonlySet<string>;
  titleOverride?: string;
  submitLabel?: string;
  secondarySubmitLabel?: string;
  requireAccountPassword?: boolean;
  allowAccountPasswordReset?: boolean;
  showPlanLinks?: boolean;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  onCancel: () => void;
  onSubmit: (
    values: Record<string, string>,
    meta: EntityRecordSubmitMeta,
  ) => void | Promise<void>;
}) {
  const isEdit = Boolean(record);
  const valueContext = useDisplayValueContext(entity);
  const currentUserRecordId = useCurrentUserRecordId();
  const role = useCurrentRole();
  const draftRecordId = useMemo(
    () => record?.id ?? createEntityRecordId(),
    [record?.id],
  );
  const editableFields = useMemo(
    () =>
      entity.fields.filter((field) => {
        if (hiddenFieldIds?.has(field.id)) return false;
        // The database gives and keeps the number: never a form input.
        if (isEntityAutoNumberField(field)) return false;
        if (previewComputedFieldIds?.has(field.id)) return true;
        if (bypassCatalogAcl) {
          return (
            !isEntityComputedFieldType(field.type) &&
            !isEntityComputedListField(field)
          );
        }
        if (isEdit) {
          return canField(role, entity.id, field.id, "edit");
        }
        // Create: entity create + writable field (create counts as edit in ACL).
        if (!canEntity(role, entity.id, "create")) return false;
        return canField(role, entity.id, field.id, "edit");
      }),
    [
      bypassCatalogAcl,
      entity.fields,
      entity.id,
      hiddenFieldIds,
      isEdit,
      previewComputedFieldIds,
      role,
    ],
  );
  // UI: honour «При создании». Values still include all editable fields so
  // lookups / formulas can resolve through hidden sources.
  const layoutVisibleFields = useMemo(
    () =>
      editableFields.filter((field) => {
        if (!isEntityFieldVisibleOnRecord(field)) return false;
        if (isEdit) return true;
        return isEntityFieldVisibleOnCreate(field);
      }),
    [editableFields, isEdit],
  );
  const initialValues = useMemo(() => {
    // Prefill hidden sources (e.g. «Отдел» for template relationFilter) even
    // when those fields are not editable / not shown on create.
    const baseValues = buildRecordValues(
      editableFields,
      record?.values,
      presetValues,
      currentUserRecordId,
    );
    if (presetValues) {
      for (const field of entity.fields) {
        const preset = presetValues[field.id];
        if (preset === undefined) continue;
        if ((baseValues[field.id] ?? "").trim()) continue;
        baseValues[field.id] = normalizeEntityFieldInputValue(field, preset);
      }
    }
    // Parent link first (Lead / host record), then sanitize. Skip lookup
    // soft-fill when creating under a parent so «Наблюдатель» / «Принимающий»
    // stay empty and clearable — not re-seeded from the lead's users.
    const withParent = softFillParent
      ? softFillRelationsFromParentRecord({
          childEntity: entity,
          childValues: baseValues,
          parentEntity: softFillParent.entity,
          parentRecord: softFillParent.record,
          entities,
        })
      : baseValues;
    const sanitized = sanitizeEntityRelationDependencies(
      entity,
      withParent,
      entities,
      softFillParent ? { syncLookups: false } : undefined,
    );
    // Defaults often set start (today) + duration — fill «Срок (план)» immediately.
    const scheduled = reconcileEntityScheduleValues(entity, sanitized);
    // Create + createUpload: seed Files-tab folders so upload resolves by name.
    if (!record) return seedCreateUploadValues(entity, scheduled);
    return scheduled;
  }, [
    entity,
    entities,
    editableFields,
    record,
    presetValues,
    currentUserRecordId,
    softFillParent,
  ]);
  const [values, setValues] = useState(initialValues);
  const valuesRef = useRef(values);
  useEffect(() => {
    valuesRef.current = values;
  }, [values]);

  /**
   * Overlay the lead «ГИП» manager/performer onto the current values. Async
   * (lead lookup) → patches state when it resolves; a no-op without a parent.
   */
  const overlayGipDepartmentUsers = useCallback(
    (baseValues: Record<string, string>, changedFieldId: string | null) => {
      if (!softFillParent) return;
      void applyTkpGipDepartmentUsers({
        childEntity: entity,
        childValues: baseValues,
        entities,
        parentEntity: softFillParent.entity,
        parentRecord: softFillParent.record,
        changedFieldId,
      }).then((gip) => {
        if (!gip.applied || gip.overriddenFieldIds.length === 0) return;
        setValues((current) => {
          let changed = false;
          const patch = { ...current };
          for (const fieldId of gip.overriddenFieldIds) {
            const next = gip.values[fieldId] ?? "";
            if ((patch[fieldId] ?? "") !== next) {
              patch[fieldId] = next;
              changed = true;
            }
          }
          return changed ? patch : current;
        });
      });
    },
    [entity, entities, softFillParent],
  );

  useEffect(() => {
    overlayGipDepartmentUsers(valuesRef.current, null);
  }, [overlayGipDepartmentUsers]);

  const createUploadTarget = !isEdit ? entity.createUpload : null;
  /** Last edited allow-manual formula — soft-fill recomputes the rest from it. */
  const [formulaManualAnchorId, setFormulaManualAnchorId] = useState<
    string | null
  >(null);
  const [password, setPassword] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  /** ДДС: planned payments this operation covers (`null` — not touched). */
  const [createdBeforeLinkRetry, setCreatedBeforeLinkRetry] = useState(false);
  const [planLinks, setPlanLinks] = useState<PlanLinkItem[] | null>(
    presetPlanLinks ?? null,
  );
  const isDdsOperation = isDdsOperationsEntity(entity);
  const usesPlanLinks = isDdsOperation && showPlanLinks;
  const formulaSoftFill = useMemo(
    () =>
      computeAllowManualFormulaSoftFill({
        ctx: getEntityPreviewValueContext(valueContext),
        entity,
        values,
        recordId: draftRecordId,
        anchorFieldId: formulaManualAnchorId,
      }),
    [valueContext, entity, values, draftRecordId, formulaManualAnchorId],
  );
  // Soft-fill must win over empty "" so sibling formulas stay visible until typed.
  // Schedule trio always prefers the synced stored value (end ↔ duration).
  const displayValues = useMemo(() => {
    const merged = { ...values, ...formulaSoftFill };
    const schedule = resolveEntityScheduleFields(entity);
    if (!schedule) return merged;
    for (const field of [
      schedule.startField,
      schedule.durationField,
      schedule.endField,
    ]) {
      const stored = values[field.id];
      if (stored != null) merged[field.id] = stored;
    }
    return merged;
  }, [entity, formulaSoftFill, values]);
  const draftRecord = useMemo(
    () => createEntityDraftRecord(displayValues, draftRecordId),
    [displayValues, draftRecordId],
  );
  const previewContext = useMemo(
    () => getEntityPreviewValueContext(valueContext),
    [valueContext],
  );
  const visibleFields = useMemo(
    () =>
      layoutVisibleFields.filter((field) =>
        isEntityFieldVisibleByConditions(
          valueContext,
          entity,
          draftRecord,
          field,
        ),
      ),
    [layoutVisibleFields, valueContext, entity, draftRecord],
  );
  const needsPassword = requireAccountPassword && !isEdit;
  const showPasswordField =
    needsPassword || (allowAccountPasswordReset && isEdit);
  const meetingBlockReason = taskMeetingSaveBlockReason(entity, displayValues);
  const canSubmit =
    canSubmitRecord(
      entity,
      visibleFields,
      displayValues,
      valueContext,
      draftRecordId,
      !isEdit,
    ) &&
    !meetingBlockReason &&
    (!needsPassword || password.length >= 6) &&
    (!showPasswordField ||
      !isEdit ||
      password.length === 0 ||
      password.length >= 6);
  const nameField = useMemo(
    () => visibleFields.find((field) => isEntityNameField(field)) ?? null,
    [visibleFields],
  );
  const headerField = useMemo(() => {
    const field =
      resolveTaskMeetingHeaderField(entity) ?? getEntityHeaderField(entity);
    if (
      !field ||
      hiddenFieldIds?.has(field.id) ||
      !isEntityFieldVisibleOnRecord(field)
    ) {
      return null;
    }
    // Pinned header must still respect create visibility (e.g. Stage OFF).
    if (!isEdit && !isEntityFieldVisibleOnCreate(field)) {
      return null;
    }
    // Header is pinned outside the body list — still honor field ACL
    // (Users «Статус» as header must not reopen when edit is denied).
    if (!bypassCatalogAcl && !canField(role, entity.id, field.id, "edit")) {
      return null;
    }
    if (
      !isEntityFieldVisibleByConditions(
        valueContext,
        entity,
        draftRecord,
        field,
      )
    ) {
      return null;
    }
    return field;
  }, [
    bypassCatalogAcl,
    draftRecord,
    entity,
    hiddenFieldIds,
    isEdit,
    role,
    valueContext,
  ]);
  const pinnedFields = useMemo(() => {
    // Create form is a flat list — «Название» follows «При создании» order.
    if (!isEdit) return [];
    const fields: EntityField[] = [];
    if (nameField) fields.push(nameField);
    // Avoid duplicating name when it is also the header field.
    if (headerField && headerField.id !== nameField?.id) {
      fields.push(headerField);
    }
    return fields;
  }, [isEdit, nameField, headerField]);
  const pinnedIds = useMemo(
    () => new Set(pinnedFields.map((field) => field.id)),
    [pinnedFields],
  );
  const isSubEntity = Boolean(entity.parentEntityId);
  const isInternal = isEntityInternal(entity);
  const bodyFields = useMemo(
    () => visibleFields.filter((field) => !pinnedIds.has(field.id)),
    [visibleFields, pinnedIds],
  );
  const fieldGroups = useMemo(() => {
    // Create form + service entities: flat order from settings (entity.fields).
    // Matches «Все поля → При создании» drag order (including «Название»).
    if (isInternal || !isEdit) {
      return bodyFields.length > 0
        ? [{ name: "", fields: bodyFields, colSpan: 2 }]
        : [];
    }
    const fields = bodyFields.map((field) =>
      isSubEntity &&
      getEntityFieldGroupName(field.group) === PRIMARY_ENTITY_FIELD_GROUP
        ? { ...field, group: "" }
        : field,
    );
    return groupEntityFields(fields, entity.fieldGroups).filter(
      (group) => !(isSubEntity && group.name === PRIMARY_ENTITY_FIELD_GROUP),
    );
  }, [bodyFields, entity.fieldGroups, isSubEntity, isInternal, isEdit]);
  const entityLabel =
    entity.name.trim() || entity.namePlural.trim() || "Без названия";
  const dialogTexts = getEntityRecordDialogTexts(
    entity,
    isEdit ? "edit" : "create",
  );
  const recordNumber = record
    ? entity.fields
        .filter(isEntityAutoNumberField)
        .map((field) => record.values[field.id]?.trim())
        .find(Boolean)
    : undefined;

  function setValue(fieldId: string, value: string) {
    const changedField = entity.fields.find((field) => field.id === fieldId);
    const isManualFormula =
      changedField?.type === "formula" &&
      isEntityFieldManualInputEnabled(changedField);

    let computedNext: Record<string, string> | null = null;
    setValues((current) => {
      let next = applyEntityFieldValue(
        entity,
        current,
        fieldId,
        value,
        entities,
      );
      // Last edit wins: drop sibling manual formulas so soft-fill owns them.
      if (isManualFormula && value.trim().length > 0) {
        next = clearSiblingAllowManualFormulaValues(entity, next, fieldId);
        // Re-apply after sibling clear so end ↔ duration stay linked.
        next = applyEntityScheduleFieldSync(entity, next, fieldId);
      }
      if (softFillParent) {
        next = softFillRelationsFromParentRecord({
          childEntity: entity,
          childValues: next,
          parentEntity: softFillParent.entity,
          parentRecord: softFillParent.record,
          entities,
        });
      }
      computedNext = next;
      return next;
    });
    // «ГИП» manager/performer overlay is async — patches state once resolved.
    if (softFillParent && computedNext) {
      overlayGipDepartmentUsers(computedNext, fieldId);
    }

    if (isManualFormula) {
      setFormulaManualAnchorId(value.trim().length > 0 ? fieldId : null);
    }
  }

  function applyValues(next: Record<string, string>) {
    let computedNext = next;
    if (softFillParent) {
      computedNext = softFillRelationsFromParentRecord({
        childEntity: entity,
        childValues: next,
        parentEntity: softFillParent.entity,
        parentRecord: softFillParent.record,
        entities,
      });
    }
    setValues(computedNext);
    if (softFillParent) {
      overlayGipDepartmentUsers(computedNext, null);
    }
  }

  function renderField(field: EntityField) {
    const parentField = getEntityListParentField(entity, field);
    const parentValue = parentField ? values[parentField.id] : undefined;
    const listOptions =
      field.type === "list"
        ? excludePaymentRegistryPaidStatusOptions(
            entity,
            field,
            getVisibleListOptions(field, parentValue, parentField, entities),
          )
        : field.listOptions;
    const listPresentation = resolveEntityListFieldPresentation(
      field,
      entities,
    );
    const listDisabled =
      field.type === "list" &&
      parentField != null &&
      parseEntityListValueIds(parentValue).length === 0;
    const listDisabledHint = parentField
      ? `Сначала выберите «${getEntityFieldDisplayName(parentField)}»`
      : undefined;

    return (
      <RecordFieldControl
        key={field.id}
        ctx={previewContext}
        entity={entity}
        field={field}
        value={displayValues[field.id] ?? ""}
        values={displayValues}
        onChange={(value) => setValue(field.id, value)}
        onApplyValues={applyValues}
        listOptions={listOptions}
        listDisabled={listDisabled}
        listDisabledHint={listDisabledHint}
        listMultiple={listPresentation.listMultiple}
        showColors={listPresentation.listUseColors}
        listAllowEmpty={!field.required}
        entities={entities}
        recordId={draftRecordId}
        required={field.required}
        softFillParent={softFillParent}
        creating={!isEdit}
        bypassCatalogAcl={bypassCatalogAcl}
        onOpenRelation={onOpenRelation}
      />
    );
  }

  async function submitForm(advanceStage: boolean) {
    const fieldValues = reconcileEntityScheduleValues(entity, {
      ...buildRecordValues(
        editableFields,
        record?.values,
        presetValues,
        currentUserRecordId,
      ),
      ...normalizeRecordValues(editableFields, {
        ...values,
        ...formulaSoftFill,
      }),
    });
    // Keep Files-tab uploads from the create panel (not field values).
    const nextValues = { ...fieldValues };
    for (const [key, value] of Object.entries(values)) {
      if (key.startsWith("__tab_files__:")) {
        nextValues[key] = value;
      }
    }
    const meta: EntityRecordSubmitMeta = {
      ...(showPasswordField && password.trim()
        ? { password: password.trim() }
        : {}),
      ...(!isEdit ? { recordId: draftRecordId } : {}),
      ...(!isEdit && advanceStage ? { advanceStage: true } : {}),
    };
    const planForm = {
      ctx: valueContext,
      entities,
      entity,
      recordId: draftRecordId,
      values: nextValues,
    };
    setPending(true);
    setSubmitError(null);
    try {
      if (usesPlanLinks && (planLinks || isEdit)) {
        const error = await validatePaymentPlanLinks(planForm, planLinks);
        if (error) {
          setSubmitError(error);
          return;
        }
      }
      if (createdBeforeLinkRetry)
        await updateEntityRecord(entity.id, draftRecordId, nextValues);
      else await onSubmit(nextValues, meta);
      if (usesPlanLinks && planLinks) {
        try {
          await savePaymentPlanLinks(planForm, planLinks);
        } catch (error: unknown) {
          if (!isEdit) setCreatedBeforeLinkRetry(true);
          throw new Error(
            `Операция сохранена, но привязка к плану не записана: ${getErrorMessage(error, "ошибка")}`,
            { cause: error },
          );
        }
      }
      if (isDdsOperation) {
        notifyPaymentCalendarDdsChanged();
      }
      onCancel();
    } catch (error: unknown) {
      setSubmitError(getErrorMessage(error, "Не удалось сохранить"));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <DialogHeader className="pr-20">
        <DialogTitle>
          {titleOverride ??
            (recordNumber
              ? `${dialogTexts.title} · ${recordNumber}`
              : dialogTexts.title)}
        </DialogTitle>
        {titleOverride ? null : (
          <DialogDescription>
            {needsPassword
              ? `Создайте аккаунт «${entityLabel}» — запись и вход в систему.`
              : dialogTexts.description}
          </DialogDescription>
        )}
      </DialogHeader>

      <div className="flex flex-col gap-3">
        {pinnedFields.length > 0 ? (
          <div className="flex flex-col gap-3">
            {pinnedFields.map(renderField)}
          </div>
        ) : null}

        {showPasswordField ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="entity-record-password">
              {isEdit ? "Новый пароль для входа" : "Пароль для входа"}
            </Label>
            <Input
              id="entity-record-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={
                isEdit
                  ? "Оставьте пустым, чтобы не менять"
                  : "Не менее 6 символов"
              }
            />
          </div>
        ) : null}

        {!isEdit && visibleFields.length === 0 ? (
          <p className="rounded-lg border border-border bg-muted/30 px-3 py-3 text-sm text-muted-foreground">
            {!bypassCatalogAcl && !canEntity(role, entity.id, "create")
              ? "Нет права на создание записей этой сущности. Выдайте роли действие «Создавать»."
              : "Нет доступных полей для создания. Проверьте права роли на поля этой сущности (раздел «Поля») или включите «Все поля»."}
          </p>
        ) : null}
        {isEdit &&
        visibleFields.length === 0 &&
        !showPasswordField &&
        !usesPlanLinks ? (
          <p className="rounded-lg border border-border bg-muted/30 px-3 py-3 text-sm text-muted-foreground">
            Нет полей, доступных для изменения по правам роли.
          </p>
        ) : null}

        {fieldGroups
          .filter((group) => group.fields.length > 0)
          .map((group) => {
            const showHeader =
              fieldGroups.length > 1 &&
              group.name !== PRIMARY_ENTITY_FIELD_GROUP &&
              !isEntityFieldGroupTitleHidden(group.name, entity.fieldGroups);
            const useGroupedShell = fieldGroups.length > 1;

            return (
              <section
                key={group.name}
                className={
                  useGroupedShell
                    ? "shrink-0 overflow-hidden rounded-xl border border-border bg-muted/25"
                    : "flex shrink-0 flex-col gap-3"
                }
              >
                {useGroupedShell ? (
                  <>
                    {showHeader ? (
                      <header className="flex h-9 items-center border-b border-border bg-foreground/[0.045] px-3.5">
                        <h3 className="text-[11px] font-semibold tracking-wide text-foreground/65 uppercase">
                          {group.name}
                        </h3>
                      </header>
                    ) : null}
                    <div className="flex flex-col gap-3 p-3">
                      {group.fields.map(renderField)}
                    </div>
                  </>
                ) : (
                  group.fields.map(renderField)
                )}
              </section>
            );
          })}

        {usesPlanLinks ? (
          <PaymentPlanLinkSection
            entity={entity}
            recordId={draftRecordId}
            values={values}
            items={planLinks}
            onChange={setPlanLinks}
            initialPreset={presetPlanLinks ? presetValues : undefined}
            onFill={
              isEdit
                ? undefined
                : (preset) =>
                    setValues((current) => {
                      const next = { ...current };
                      for (const field of editableFields) {
                        if (preset[field.id] !== undefined) {
                          next[field.id] = normalizeEntityFieldInputValue(
                            field,
                            preset[field.id]!,
                          );
                        }
                      }
                      return sanitizeEntityRelationDependencies(
                        entity,
                        next,
                        entities,
                      );
                    })
            }
          />
        ) : null}

        {createUploadTarget ? (
          <EntityFilesUploadPanel
            entity={entity}
            recordId={draftRecordId}
            values={values}
            target={createUploadTarget}
            disabled={pending}
            requiredHint="Прикрепите хотя бы один файл, чтобы создать запись."
            onValuesChange={setValues}
            onError={(message) => setSubmitError(message)}
          />
        ) : null}
      </div>

      {meetingBlockReason ? (
        <p className="text-sm text-destructive" role="alert">
          {meetingBlockReason}
        </p>
      ) : null}
      {submitError ? (
        <p className="text-sm text-destructive" role="alert">
          {submitError}
        </p>
      ) : null}

      <DialogFooter
        className={
          secondarySubmitLabel && !isEdit
            ? "sm:flex-wrap sm:justify-end"
            : undefined
        }
      >
        <Button type="button" variant="outline" onClick={onCancel}>
          Отмена
        </Button>
        {secondarySubmitLabel && !isEdit ? (
          <Button
            type="button"
            variant="secondary"
            className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left"
            disabled={!canSubmit || pending}
            onClick={() => void submitForm(true)}
          >
            {pending ? "Сохранение…" : secondarySubmitLabel}
          </Button>
        ) : null}
        <Button
          type="button"
          disabled={!canSubmit || pending}
          onClick={() => void submitForm(false)}
        >
          {pending
            ? "Сохранение…"
            : (submitLabel ?? (isEdit ? "Сохранить" : "Добавить"))}
        </Button>
      </DialogFooter>
    </>
  );
}

/** Compact bottom-right chip while the record form stays mounted as a draft. */
function MinimizedEntityRecordDock({
  title,
  entityName,
  isEdit,
  onExpand,
  onClose,
}: {
  title: string;
  entityName: string;
  isEdit: boolean;
  onExpand: () => void;
  onClose: () => void;
}) {
  return (
    <div className="flex w-full items-center gap-3 px-3 py-2.5">
      <span
        className={cn(
          "h-8 w-1 shrink-0 rounded-full",
          isEdit ? "bg-muted-foreground/50" : "bg-primary",
        )}
        aria-hidden
      />
      <button
        type="button"
        className="min-w-0 flex-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        onClick={onExpand}
      >
        <DialogTitle className="truncate text-sm leading-tight font-medium">
          {title}
        </DialogTitle>
        <DialogDescription className="truncate text-xs text-muted-foreground">
          {entityName} · нажмите, чтобы развернуть
        </DialogDescription>
      </button>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Развернуть"
          onClick={onExpand}
        >
          <Maximize2 />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Закрыть"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
    </div>
  );
}

export function EntityRecordDialog({
  open,
  onOpenChange,
  entity,
  record = null,
  entities: entitiesProp,
  presetValues,
  presetPlanLinks,
  softFillParent = null,
  hiddenFieldIds,
  bypassCatalogAcl = false,
  previewComputedFieldIds,
  titleOverride,
  submitLabel,
  secondarySubmitLabel,
  requireAccountPassword = false,
  allowAccountPasswordReset = false,
  showPlanLinks = true,
  onOpenRelation,
  onSubmit,
}: EntityRecordDialogProps) {
  const { entities: entitiesFromStore } = useEntityConfig();
  const entities = entitiesProp ?? entitiesFromStore;
  const [minimized, setMinimized] = useState(false);
  if (!open && minimized) {
    setMinimized(false);
  }
  const isEdit = Boolean(record);
  const dialogTexts = getEntityRecordDialogTexts(
    entity,
    isEdit ? "edit" : "create",
  );
  const dockTitle = titleOverride ?? dialogTexts.title;
  const entityName =
    entity.name.trim() || entity.namePlural.trim() || "Без названия";

  function closeDialog() {
    setMinimized(false);
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      modal={!minimized}
      disablePointerDismissal={minimized}
      onOpenChange={(next) => {
        if (!next) closeDialog();
      }}
    >
      <DialogContent
        showCloseButton={false}
        overlayClassName={
          minimized ? "pointer-events-none opacity-0" : undefined
        }
        className={cn(
          minimized
            ? "fixed right-4 bottom-4 top-auto left-auto z-50 flex h-auto max-h-none w-[min(calc(100vw-2rem),22rem)] max-w-none translate-x-0 translate-y-0 gap-0 overflow-hidden rounded-xl p-0 shadow-lg ring-1 ring-foreground/10"
            : secondarySubmitLabel
              ? "max-h-[90vh] w-full min-w-[min(100%,28rem)] max-w-[min(92vw,44rem)] overflow-y-auto sm:max-w-[min(92vw,44rem)]"
              : "max-h-[90vh] w-full min-w-[min(100%,28rem)] max-w-[min(92vw,36rem)] overflow-y-auto sm:max-w-[min(92vw,36rem)]",
        )}
      >
        {open ? (
          <>
            {!minimized ? (
              <div className="absolute top-4 right-4 z-10 flex items-center gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Свернуть"
                  onClick={() => setMinimized(true)}
                >
                  <Minus />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Закрыть"
                  onClick={closeDialog}
                >
                  <X />
                </Button>
              </div>
            ) : null}
            <div className={cn("flex flex-col gap-6", minimized && "hidden")}>
              <EntityRecordForm
                key={
                  record
                    ? `${entity.id}-${record.id}`
                    : `${entity.id}-new-record`
                }
                entity={entity}
                record={record}
                entities={entities}
                presetValues={presetValues}
                presetPlanLinks={presetPlanLinks}
                softFillParent={softFillParent}
                hiddenFieldIds={hiddenFieldIds}
                bypassCatalogAcl={bypassCatalogAcl}
                previewComputedFieldIds={previewComputedFieldIds}
                titleOverride={titleOverride}
                submitLabel={submitLabel}
                secondarySubmitLabel={secondarySubmitLabel}
                requireAccountPassword={requireAccountPassword}
                allowAccountPasswordReset={allowAccountPasswordReset}
                showPlanLinks={showPlanLinks}
                onOpenRelation={onOpenRelation}
                onCancel={closeDialog}
                onSubmit={async (values, meta) => {
                  if (onSubmit) {
                    await onSubmit(values, meta);
                  } else if (record) {
                    await updateEntityRecord(entity.id, record.id, values);
                  } else {
                    await createEntityRecordsWithUserSpawn(entity, values, {
                      recordId: meta.recordId,
                    });
                    return;
                  }
                  if (!record) return;
                  const { syncRelatedLeadsAfterRecordSave } =
                    await import("@/features/hardcode");
                  await syncRelatedLeadsAfterRecordSave({
                    entityId: entity.id,
                    recordId: record.id,
                    patch: values,
                  });
                }}
              />
            </div>
            {minimized ? (
              <MinimizedEntityRecordDock
                title={dockTitle}
                entityName={entityName}
                isEdit={isEdit}
                onExpand={() => setMinimized(false)}
                onClose={closeDialog}
              />
            ) : null}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
