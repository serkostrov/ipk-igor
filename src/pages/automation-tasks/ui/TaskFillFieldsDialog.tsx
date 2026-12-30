import { Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  assertAutomationTimeTrackingReady,
  automationOutcomeButtonStyle,
  automationRequiresTimeTracking,
  automationUploadTargetBlocksComplete,
  completeAutomationTask,
  completePendingSilentAutomationTasks,
  completePendingSilentAutomationTasksForRecord,
  fetchAutomationTask,
  filterSelectableListOptions,
  getSelectableStageOptionIds,
  resolveEffectiveUploadTarget,
  isAutomationSilentTaskKind,
  resolveAutomationGateError,
  resolveViewEntityFieldsLayout,
  type AutomationOutcome,
  type AutomationTask,
} from "@/entities/automation";
import { cn } from "@/shared/lib/cn";
import {
  getEntityRecordById,
  applyEntityFieldValue,
  buildTkpGipSoftFillParentRecord,
  getCurrentUserRecordId,
  getEntityConfig,
  getEntityFieldDisplayName,
  resolveEntityFieldLabel,
  getEntityListParentField,
  getEntityPreviewValueContext,
  getEntityRecordTitle,
  getVisibleListOptions,
  normalizeEntityFieldInputValue,
  parseEntityListValueIds,
  RecordValue,
  resolveEntityListFieldPresentation,
  sanitizeEntityRelationDependencies,
  acquireTaskFormWriteScope,
  setActiveTaskFormMutationAllowances,
  useEntityConfig,
  usePageRecordScope,
  type EntityField,
} from "@/entities/entity";
import { useSessionUser } from "@/entities/session";
import {
  automationOutcomeNeedsInput,
  automationTaskShowsFormUpfront,
  automationTaskShowsViewBeforeOutcomes,
  automationTemplateHasFillFields,
  automationTemplateHasViewContext,
  filterCreateAskSlotsCoveredByViewTabs,
  filterCreateAskSlotsForDeptCalculationsView,
  getAutomationOutcomeAskFields,
  getAutomationTaskAskFields,
  getAutomationTemplateAskFields,
  getDefaultSelectedOutcomeId,
  getOutcomeCreateAskSlots,
  clearPendingRecordListChangeIfLanded,
  getPendingRecordListChange,
  resumePendingRecordListChange,
  TaskCreateRecordAsk,
  validateCreateAskRequired,
  type AutomationAskFields,
  TaskReturnReasonBanner,
  TaskDeptCalculationsReviewPanel,
} from "@/features/automation-tasks";
import {
  deptCalcApprovalRecordId,
  excludePaymentRegistryPaidStatusOptions,
  isDeptCalcApprovalTask,
} from "@/features/hardcode";
import {
  applyAutomationSetFieldAutofill,
  getTaskSetFieldAutofillActions,
  mergeAutofillIntoFormValues,
} from "@/features/automation-tasks/lib/apply-outcome-autofill";
import { isTaskAskFieldFilled } from "@/features/automation-tasks/lib/task-field-filled";
import { buildTaskFormMutationAllowances } from "@/features/automation-tasks/lib/task-form-mutation-allowance";
import { persistTaskFormRecords } from "@/features/automation-tasks/lib/task-form-save";
import {
  countMissingRelatedRequired,
  relatedAskLayoutDepKey,
  resolveLiveRelatedAskLayout,
  seedRelatedAskValues,
  syncRelatedAskValuesAfterLocalChange,
  validateRelatedAskRequired,
} from "@/features/automation-tasks/lib/task-related-ask";
import {
  taskFormAutosaveLabel,
  useTaskFormAutosave,
} from "@/features/automation-tasks/lib/use-task-form-autosave";
import {
  applyRelatedAskFieldChange,
  flushRelatedAskPersists,
} from "@/features/automation-tasks/lib/apply-related-ask-field-change";
import { TaskRelatedAskFields } from "@/features/automation-tasks/ui/TaskRelatedAskFields";
import { TaskTimeSessionsPanel } from "@/features/automation-tasks/ui/TaskTimeSessionsPanel";
import { TaskViewContextFields } from "@/features/automation-tasks/ui/TaskViewContextFields";
import { TaskViewTabsPreview } from "@/features/automation-tasks/ui/TaskViewTabsPreview";
import { TaskUploadPanel } from "@/features/automation-tasks/ui/TaskUploadPanel";
import { getAutomationErrorMessage } from "@/shared/lib/error-message";
import { useCurrentRole, useDisplayValueContext } from "@/entities/access";
import {
  findTkpCalcDeadlineField,
  isTkpDepartmentHeadRole,
  maybeEnsureDeptCalculationGipForTask,
  resolveTkpCalcDeadlineMaxIso,
} from "@/features/hardcode";
import { RecordFieldControl } from "@/pages/entity/ui/RecordFieldControl";

type TaskFillFieldsDialogProps = {
  taskId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCompleted?: (task: AutomationTask) => void;
  onOpenRecord?: (entityId: string, recordId: string) => void;
};

function TaskFillFieldsDialogBody({
  taskId,
  onOpenChange,
  onCompleted,
  onOpenRecord,
}: {
  taskId: string;
  onOpenChange: (open: boolean) => void;
  onCompleted?: (task: AutomationTask) => void;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const sessionUser = useSessionUser();
  const role = useCurrentRole();
  const restrictDeptToOwn = isTkpDepartmentHeadRole(role);
  const { entities } = useEntityConfig();

  const [task, setTask] = useState<AutomationTask | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const valuesRef = useRef(values);
  const formWriteRef = useRef(Promise.resolve());

  function publishValues(next: Record<string, string>) {
    valuesRef.current = next;
    setValues(next);
  }

  function enqueueFormWrite(task: () => Promise<void>) {
    const run = formWriteRef.current.then(task, task);
    formWriteRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
  const [selectedOutcomeId, setSelectedOutcomeId] = useState<string | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  /** Which outcome is in-flight — only that button shows «Сохранение…». */
  const [pendingOutcomeId, setPendingOutcomeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Init form only when the task opens — not when `entities` updates.
  // Upload writes files to the record and refreshes the store; that must not
  // wipe in-progress field values the user has not submitted yet.
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const next = await fetchAutomationTask(taskId);
        if (cancelled) return;
        if (!next) {
          setTask(null);
          setSelectedOutcomeId(null);
          setError("Задача не найдена");
          return;
        }
        if (isAutomationSilentTaskKind(next.config.kind)) {
          await completePendingSilentAutomationTasks(
            [next],
            sessionUser?.id ?? null,
          );
          if (cancelled) return;
          onOpenChange(false);
          onCompleted?.(next);
          return;
        }
        // Autofill createRecord on earlier silent steps must finish first —
        // otherwise related-ask resolves empty («Нет связанных записей»).
        // Soft-fail: still open the interactive form (Host shows one toast).
        try {
          await completePendingSilentAutomationTasksForRecord(
            next.recordId,
            sessionUser?.id ?? null,
          );
        } catch (silentError: unknown) {
          console.error(
            "[automation] silent prep before fill dialog failed",
            silentError,
          );
        }
        if (cancelled) return;
        setTask(next);
        const defaultOutcomeId = getDefaultSelectedOutcomeId(next);
        setSelectedOutcomeId(defaultOutcomeId);
        const entitiesNow = getEntityConfig().entities;
        const entity = entitiesNow.find((item) => item.id === next.entityId);
        const record = await getEntityRecordById(entity, next.recordId);
        // Restore missing «ГИП» rows only for stages that selected «ГИП».
        if (entity && record && next.triggerOptionId.trim()) {
          try {
            await maybeEnsureDeptCalculationGipForTask({
              hostEntity: entity,
              hostRecord: record,
              triggerOptionId: next.triggerOptionId,
              entities: entitiesNow,
            });
          } catch (ensureError: unknown) {
            console.error(
              "[tkp-gip] ensure on fill dialog open failed",
              ensureError,
            );
          }
          if (cancelled) return;
        }
        const ask = getAutomationTaskAskFields(next);
        const draft: Record<string, string> = {};
        for (const fieldId of ask.visibleFieldIds) {
          const field = entity?.fields.find((item) => item.id === fieldId);
          const raw = record?.values[fieldId] ?? "";
          draft[fieldId] = field
            ? normalizeEntityFieldInputValue(field, raw)
            : raw;
        }
        let nextValues = entity
          ? sanitizeEntityRelationDependencies(entity, draft, entitiesNow)
          : draft;
        if (entity && record) {
          const outcome =
            next.config.outcomes.find((item) => item.id === defaultOutcomeId) ??
            next.config.outcomes[0] ??
            null;
          const actions = getTaskSetFieldAutofillActions(
            next.config.actions,
            outcome,
          );
          if (actions.length > 0) {
            const filled = await applyAutomationSetFieldAutofill({
              entity,
              entities: entitiesNow,
              values: { ...record.values, ...nextValues },
              actions,
              actorUserId: getCurrentUserRecordId(),
              triggerRecordId: record.id,
            });
            nextValues = mergeAutofillIntoFormValues(
              nextValues,
              record.values,
              filled,
              actions,
            );
          }
          if (ask.relatedVisibleFields.length > 0) {
            nextValues = await seedRelatedAskValues({
              triggerEntity: entity,
              entities: entitiesNow,
              relatedFields: ask.relatedVisibleFields,
              triggerValues: { ...record.values, ...nextValues },
              triggerRecordId: record.id,
              currentValues: nextValues,
            });
          }
        }
        publishValues(nextValues);
      } catch (err: unknown) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Не удалось загрузить задачу",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // Init once per task open — not when session/callbacks identity churns.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- taskId only
  }, [taskId]);

  const entity = entities.find((item) => item.id === task?.entityId) ?? null;
  const valueContext = useDisplayValueContext(entity);
  const previewContext = useMemo(
    () => getEntityPreviewValueContext(valueContext),
    [valueContext],
  );
  const recordValue = useAsyncValue(
    () => getEntityRecordById(entity, task?.recordId),
    [entity, task?.recordId],
  );
  const record =
    recordValue.status === "ready" ? (recordValue.value ?? null) : null;
  const formUpfront = task != null && automationTaskShowsFormUpfront(task);
  const showViewBefore =
    task != null && automationTaskShowsViewBeforeOutcomes(task);
  const taskAsk = task ? getAutomationTaskAskFields(task) : null;
  const templateAsk = task ? getAutomationTemplateAskFields(task) : null;
  const hasTemplateFill = task != null && automationTemplateHasFillFields(task);
  const hasTemplateView =
    task != null && automationTemplateHasViewContext(task);
  const selectedOutcome: AutomationOutcome | null = useMemo(
    () =>
      task?.config.outcomes.find((item) => item.id === selectedOutcomeId) ??
      null,
    [task?.config.outcomes, selectedOutcomeId],
  );
  const autofillOutcomeId =
    selectedOutcomeId ??
    (task ? getDefaultSelectedOutcomeId(task) : null) ??
    task?.config.outcomes[0]?.id ??
    null;
  const setFieldActions = useMemo(() => {
    const outcome =
      task?.config.outcomes.find((item) => item.id === autofillOutcomeId) ??
      null;
    return getTaskSetFieldAutofillActions(task?.config.actions, outcome);
  }, [autofillOutcomeId, task?.config.actions, task?.config.outcomes]);
  const ask: AutomationAskFields | null = selectedOutcome
    ? getAutomationOutcomeAskFields(selectedOutcome)
    : null;
  const createAskSlotsRawValue = useAsyncValue(
    () =>
      selectedOutcome
        ? getOutcomeCreateAskSlots(selectedOutcome, entities, {
            sourceEntity: entity,
            triggerRecordId: record?.id ?? task?.recordId,
            triggerValues: record?.values ?? {},
            getRecordTitle: async (parentEntity, parentRecordId) => {
              const parentRecord = await getEntityRecordById(
                parentEntity,
                parentRecordId,
              );
              if (!parentRecord) return "Запись";
              return getEntityRecordTitle(
                previewContext,
                parentEntity,
                parentRecord,
              );
            },
          })
        : Promise.resolve([]),
    [selectedOutcome, entities, entity, record, task?.recordId, previewContext],
  );
  if (createAskSlotsRawValue.status === "error")
    throw createAskSlotsRawValue.error;
  const createAskSlotsRaw =
    createAskSlotsRawValue.status === "ready"
      ? createAskSlotsRawValue.value
      : [];
  const requiredIds = new Set([
    ...(templateAsk?.requiredFieldIds ?? []),
    ...(ask?.requiredFieldIds ?? []),
  ]);
  const formVisibleFieldIds = (() => {
    const ids = [...(templateAsk?.visibleFieldIds ?? [])];
    if ((selectedOutcome || formUpfront) && ask) {
      for (const id of ask.visibleFieldIds) {
        if (!ids.includes(id)) ids.push(id);
      }
    }
    return ids;
  })();
  const fields = !entity
    ? []
    : formVisibleFieldIds
        .map((fieldId) => entity.fields.find((field) => field.id === fieldId))
        .filter((field): field is EntityField => field != null);
  const calcDeadlineMaxValue = useAsyncValue(
    () =>
      entity && findTkpCalcDeadlineField(entity)
        ? resolveTkpCalcDeadlineMaxIso({
            entity,
            values: { ...(record?.values ?? {}), ...values },
            entities,
          })
        : Promise.resolve(null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entity?.id, record?.id, entities, values],
  );
  const calcDeadlineMax =
    calcDeadlineMaxValue.status === "ready" ? calcDeadlineMaxValue.value : null;
  const formViewFieldIds = (() => {
    const ids = [...(templateAsk?.viewFieldIds ?? [])];
    if ((selectedOutcome || formUpfront || showViewBefore) && ask) {
      for (const id of ask.viewFieldIds) {
        if (!ids.includes(id)) ids.push(id);
      }
    }
    return ids;
  })();
  const viewFields = !entity
    ? []
    : formViewFieldIds
        .map((fieldId) => entity.fields.find((field) => field.id === fieldId))
        .filter((field): field is EntityField => field != null);

  const relatedFieldsForForm = formUpfront
    ? (taskAsk?.relatedVisibleFields ?? [])
    : [
        ...(templateAsk?.relatedVisibleFields ?? []),
        ...(ask?.relatedVisibleFields ?? []),
      ];
  const relatedRequiredForForm = formUpfront
    ? (taskAsk?.relatedRequiredIds ?? [])
    : [
        ...(templateAsk?.relatedRequiredIds ?? []),
        ...(ask?.relatedRequiredIds ?? []),
      ];
  const viewRelatedFieldsForFormMerged = [
    ...(templateAsk?.viewRelatedFields ?? []),
    ...((selectedOutcome || formUpfront || showViewBefore) && ask
      ? ask.viewRelatedFields
      : []),
  ];
  const viewEntityFieldsForFormMerged = [
    ...(templateAsk?.viewEntityFields ?? []),
    ...((selectedOutcome || formUpfront || showViewBefore) && ask
      ? ask.viewEntityFields
      : []),
  ];
  const { ready: recordsReady } = usePageRecordScope(
    task?.entityId ? [task.entityId] : [],
  );
  const relatedLayoutKey = relatedAskLayoutDepKey(
    relatedFieldsForForm,
    record?.values,
    values,
  );
  const relatedRequiredKey = relatedRequiredForForm.join("\0");
  const entitySchemaKey = entities
    .map((item) => item.id)
    .sort()
    .join("\0");
  const relatedLayoutValue = useAsyncValue(
    () =>
      task
        ? resolveLiveRelatedAskLayout({
            entityId: task.entityId,
            recordId: record?.id ?? task.recordId,
            relatedFields: relatedFieldsForForm,
            relatedRequiredIds: relatedRequiredForForm,
            draftValues: values,
            revealDespiteScope: true,
          })
        : Promise.resolve({ groups: [], emptyRelations: [] }),
    // Store updates and the form seed must not cancel this lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      task?.entityId,
      task?.recordId,
      record?.id,
      relatedLayoutKey,
      relatedRequiredKey,
      recordsReady,
      entitySchemaKey,
      role?.id,
    ],
  );
  const relatedLayout =
    relatedLayoutValue.status === "ready"
      ? relatedLayoutValue.value
      : { groups: [], emptyRelations: [] };
  const createAskSlots = filterCreateAskSlotsCoveredByViewTabs(
    filterCreateAskSlotsForDeptCalculationsView(
      createAskSlotsRaw,
      relatedLayout.groups,
    ),
    entity,
    taskAsk?.viewTabIds ?? [],
  );

  const persistOutcomes = useMemo(
    () =>
      task && formUpfront
        ? task.config.outcomes
        : selectedOutcome
          ? [selectedOutcome]
          : (task?.config.outcomes ?? []),
    [formUpfront, selectedOutcome, task],
  );

  useEffect(() => {
    const release = acquireTaskFormWriteScope();
    return () => {
      release();
      setActiveTaskFormMutationAllowances(null);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!task || !entity || !record) {
      setActiveTaskFormMutationAllowances(null);
      return;
    }
    void buildTaskFormMutationAllowances({
      task,
      triggerEntity: entity,
      entities,
      triggerRecordId: record.id,
      values: { ...(record.values ?? {}), ...values },
      outcomes: persistOutcomes,
    }).then((allowances) => {
      if (cancelled) return;
      setActiveTaskFormMutationAllowances(allowances);
    });
    return () => {
      cancelled = true;
    };
  }, [
    task,
    entity,
    record,
    entities,
    values,
    persistOutcomes,
    relatedLayoutKey,
    relatedLayout.groups.length,
  ]);

  const hasRelatedAsk =
    relatedLayout.groups.length > 0 || relatedLayout.emptyRelations.length > 0;
  const relatedLayoutLoading =
    relatedFieldsForForm.length > 0 &&
    (relatedLayoutValue.status !== "ready" ||
      (!hasRelatedAsk && !recordsReady));

  const viewRelatedLayoutKey = relatedAskLayoutDepKey(
    viewRelatedFieldsForFormMerged,
    record?.values,
    values,
  );
  const viewRelatedLayoutValue = useAsyncValue(
    () =>
      task
        ? resolveLiveRelatedAskLayout({
            entityId: task.entityId,
            recordId: record?.id ?? task.recordId,
            relatedFields: viewRelatedFieldsForFormMerged,
            relatedRequiredIds: [],
            draftValues: values,
          })
        : Promise.resolve({ groups: [], emptyRelations: [] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      task?.entityId,
      task?.recordId,
      record?.id,
      viewRelatedLayoutKey,
      recordsReady,
      entitySchemaKey,
      role?.id,
    ],
  );
  const viewRelatedLayout =
    viewRelatedLayoutValue.status === "ready"
      ? viewRelatedLayoutValue.value
      : { groups: [], emptyRelations: [] };
  const viewEntityLayoutValue = useAsyncValue(
    () =>
      entity && viewEntityFieldsForFormMerged.length > 0
        ? resolveViewEntityFieldsLayout({
            triggerEntity: entity,
            entities,
            entityFields: viewEntityFieldsForFormMerged,
            triggerValues: { ...(record?.values ?? {}), ...values },
            ctx: previewContext,
          })
        : Promise.resolve({ groups: [], empty: [] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entity, entities, selectedOutcome, task, record, previewContext, values],
  );
  const viewEntityLayout =
    viewEntityLayoutValue.status === "ready"
      ? viewEntityLayoutValue.value
      : { groups: [], empty: [] };
  const hasViewContext =
    viewFields.length > 0 ||
    viewRelatedLayout.groups.length > 0 ||
    viewRelatedLayout.emptyRelations.length > 0 ||
    viewEntityLayout.groups.length > 0 ||
    viewEntityLayout.empty.length > 0;

  const mergedValues = { ...(record?.values ?? {}), ...values };

  const missingLocalRequiredCount = [...requiredIds].filter((fieldId) => {
    const field = entity?.fields.find((item) => item.id === fieldId);
    if (!field) return false;
    if (!entity || !record) return true;
    return !isTaskAskFieldFilled(field, values[fieldId] ?? "", {
      ctx: previewContext,
      entity,
      values: mergedValues,
      recordId: record.id,
      relationGroupsMode:
        ask?.fieldAskOptions[fieldId]?.relationGroupsMode ??
        templateAsk?.fieldAskOptions[fieldId]?.relationGroupsMode ??
        "full",
    });
  }).length;
  const missingRelatedRequiredCountValue = useAsyncValue(
    () =>
      entity && relatedFieldsForForm.length > 0
        ? countMissingRelatedRequired({
            triggerEntity: entity,
            entities,
            relatedFields: relatedFieldsForForm,
            relatedRequiredIds: relatedRequiredForForm,
            values: mergedValues,
            triggerRecordId: record?.id ?? task?.recordId ?? "",
            isFieldFilled: (field, value, relationGroupsMode) =>
              isTaskAskFieldFilled(field, value, {
                relationGroupsMode: relationGroupsMode ?? "full",
              }),
          })
        : Promise.resolve(0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entity, entities, selectedOutcome, task, record, previewContext, values],
  );
  const missingRelatedRequiredCount =
    missingRelatedRequiredCountValue.status === "ready"
      ? missingRelatedRequiredCountValue.value
      : 0;
  const missingRequiredCount =
    missingLocalRequiredCount + missingRelatedRequiredCount;

  const uploadTarget = task
    ? resolveEffectiveUploadTarget({
        materials: task.config.materials,
        requireAttachment:
          task.config.fieldAccess?.requireAttachment === true ||
          taskAsk?.requireAttachment === true,
        entity: entity ?? undefined,
      })
    : null;
  const uploadBlocksComplete = automationUploadTargetBlocksComplete(
    entity ?? undefined,
    record ?? undefined,
    uploadTarget,
  );

  const hasCreateAsk = createAskSlots.length > 0;
  const hasEditableFill =
    fields.length > 0 ||
    hasRelatedAsk ||
    relatedLayoutLoading ||
    hasCreateAsk ||
    hasTemplateFill;
  const hasEarlyView =
    (showViewBefore && hasViewContext) || (hasTemplateView && !formUpfront);
  const hasEarlyFill = hasTemplateFill && !formUpfront;
  const earlyViewTabIds = taskAsk?.viewTabIds ?? [];
  const hasOutcomeForm =
    hasEditableFill ||
    hasEarlyFill ||
    (!showViewBefore &&
      ask != null &&
      (hasViewContext || (ask.viewTabIds.length ?? 0) > 0)) ||
    hasEarlyView ||
    earlyViewTabIds.length > 0;

  const autosave = useTaskFormAutosave({
    enabled: Boolean(task && entity && record),
    entityId: task?.entityId ?? "",
    recordId: task?.recordId ?? "",
    entity,
    entities,
    task,
    outcomes: task?.config.outcomes ?? [],
    values,
    recordValues: record?.values ?? {},
    relatedGroups: relatedLayout.groups,
  });
  const autosaveLabel = taskFormAutosaveLabel(autosave.status);

  async function setValue(fieldId: string, value: string) {
    if (!entity) return;
    const actorUserId = sessionUser?.id ?? getCurrentUserRecordId() ?? null;
    autosave.markDirty();
    await enqueueFormWrite(async () => {
      let base = applyEntityFieldValue(
        entity,
        valuesRef.current,
        fieldId,
        value,
        entities,
      );
      valuesRef.current = base;
      if (setFieldActions.length > 0) {
        const merged = { ...(record?.values ?? {}), ...base };
        const filled = await applyAutomationSetFieldAutofill({
          entity,
          entities,
          values: merged,
          actions: setFieldActions,
          actorUserId,
          triggerRecordId: record?.id,
          changedFieldId: fieldId,
        });
        base = mergeAutofillIntoFormValues(
          base,
          record?.values ?? {},
          filled,
          setFieldActions,
        );
        valuesRef.current = base;
      }
      const next = await syncRelatedAskValuesAfterLocalChange({
        triggerEntity: entity,
        entities,
        relatedFields: relatedFieldsForForm,
        changedFieldId: fieldId,
        values: base,
        triggerRecordId: record?.id ?? task?.recordId ?? "",
      });
      publishValues(next);
    });
  }

  async function applyValues(next: Record<string, string>) {
    if (!entity) return;
    autosave.markDirty();
    await enqueueFormWrite(async () => {
      const current = valuesRef.current;
      const changedFieldId =
        Object.keys(next).find(
          (key) => (current[key] ?? "") !== (next[key] ?? ""),
        ) ?? null;
      const synced = changedFieldId
        ? await syncRelatedAskValuesAfterLocalChange({
            triggerEntity: entity,
            entities,
            relatedFields: relatedFieldsForForm,
            changedFieldId,
            values: next,
            triggerRecordId: record?.id ?? task?.recordId ?? "",
          })
        : next;
      publishValues(synced);
    });
  }

  async function setRelatedValue(valueKey: string, value: string) {
    if (!entity || !record) {
      autosave.markDirty();
      publishValues({ ...valuesRef.current, [valueKey]: value });
      return;
    }
    autosave.markDirty();
    await enqueueFormWrite(async () => {
      const next = await applyRelatedAskFieldChange({
        groups: relatedLayout.groups,
        valueKey,
        value,
        formValues: valuesRef.current,
        triggerEntity: entity,
        triggerRecord: record,
        entities,
      });
      publishValues(next);
    });
  }

  /** Sync from live fan-out siblings — must not trigger another autosave. */
  async function seedRelatedValue(valueKey: string, value: string) {
    if (!entity || !record) {
      const current = valuesRef.current;
      if ((current[valueKey] ?? "") === value) return;
      publishValues({ ...current, [valueKey]: value });
      return;
    }
    if ((valuesRef.current[valueKey] ?? "") === value) return;
    await enqueueFormWrite(async () => {
      if ((valuesRef.current[valueKey] ?? "") === value) return;
      const next = await applyRelatedAskFieldChange({
        groups: relatedLayout.groups,
        valueKey,
        value,
        formValues: valuesRef.current,
        triggerEntity: entity,
        triggerRecord: record,
        entities,
      });
      publishValues(next);
    });
  }

  function setCreateDraftValue(draftKey: string, value: string) {
    autosave.markDirty();
    publishValues({ ...valuesRef.current, [draftKey]: value });
  }

  function replaceCreateDraftValues(next: Record<string, string>) {
    autosave.markDirty();
    publishValues(next);
  }

  /**
   * Persist form values that should land on the record before complete/return.
   * Includes «запись» and required fields so setField / spawn see them.
   * Sends a partial patch so files-tab moves and other keys stay intact.
   */
  async function persistValues(outcomeId?: string) {
    if (!task || !entity || !record) return;
    const outcomes = outcomeId
      ? task.config.outcomes.filter((item) => item.id === outcomeId)
      : task.config.outcomes;
    await formWriteRef.current;
    await persistTaskFormRecords({
      task,
      triggerEntity: entity,
      entities,
      triggerRecord: record,
      values: valuesRef.current,
      outcomes,
      relatedGroups: relatedLayout.groups,
    });
  }

  async function validateForOutcome(outcomeId: string) {
    if (!task || !entity) return "Задача не загружена";
    const outcome = task.config.outcomes.find((item) => item.id === outcomeId);
    if (!outcome) return "Не выбран результат";

    const outcomeAsk = getAutomationOutcomeAskFields(outcome);
    const completionRequiredIds = [
      ...(templateAsk?.requiredFieldIds ?? []),
      ...outcomeAsk.requiredFieldIds,
    ];
    const completionFieldAskOptions = {
      ...(templateAsk?.fieldAskOptions ?? {}),
      ...outcomeAsk.fieldAskOptions,
    };
    const formValues = valuesRef.current;
    const formMerged = { ...(record?.values ?? {}), ...formValues };
    const missing = completionRequiredIds.filter((fieldId) => {
      const field = entity.fields.find((item) => item.id === fieldId);
      if (!field) return false;
      if (!record) return true;
      return !isTaskAskFieldFilled(field, formValues[fieldId] ?? "", {
        ctx: previewContext,
        entity,
        values: formMerged,
        recordId: record.id,
        relationGroupsMode:
          completionFieldAskOptions[fieldId]?.relationGroupsMode ?? "full",
      });
    });
    if (missing.length > 0) {
      const labels = [...new Set(missing)].map((fieldId) =>
        resolveEntityFieldLabel(entity.fields, fieldId),
      );
      return `Заполните обязательные поля: ${labels.join(", ")}`;
    }
    const relatedError = await validateRelatedAskRequired({
      triggerEntity: entity,
      entities,
      fieldAccess: {
        ...outcome.fieldAccess,
        relatedVisibleFields: [
          ...(templateAsk?.relatedVisibleFields ?? []),
          ...outcomeAsk.relatedVisibleFields,
        ],
        relatedRequiredIds: [
          ...(templateAsk?.relatedRequiredIds ?? []),
          ...outcomeAsk.relatedRequiredIds,
        ],
      },
      values: formMerged,
      triggerRecordId: record?.id ?? task.recordId,
      assigneeUserId: task.assigneeUserId,
      assigneeUserIds: [
        task.assigneeUserId,
        getCurrentUserRecordId(),
        sessionUser?.id ?? null,
      ].filter((id): id is string => Boolean(id)),
      restrictToOwnDepartments: restrictDeptToOwn,
      leadParent:
        entity && record
          ? {
              entity,
              record: buildTkpGipSoftFillParentRecord(record, formValues),
            }
          : null,
      isFieldFilled: (field, value, relationGroupsMode) =>
        isTaskAskFieldFilled(field, value, {
          relationGroupsMode: relationGroupsMode ?? "full",
        }),
    });
    if (relatedError) return relatedError;
    return validateCreateAskRequired({
      outcome,
      entities,
      values: formValues,
      sourceEntity: entity,
      triggerRecordId: record?.id ?? task.recordId,
      triggerValues: record?.values ?? formValues,
      getRecordTitle: async (parentEntity, parentRecordId) => {
        const parentRecord = await getEntityRecordById(
          parentEntity,
          parentRecordId,
        );
        if (!parentRecord) return "Запись";
        return getEntityRecordTitle(previewContext, parentEntity, parentRecord);
      },
      isFieldFilled: (field, value, relationGroupsMode) =>
        isTaskAskFieldFilled(field, value, {
          relationGroupsMode:
            relationGroupsMode === "items" || relationGroupsMode === "nested"
              ? relationGroupsMode
              : "full",
        }),
    });
  }

  async function handleComplete(outcomeId: string) {
    if (busy) return;
    setBusy(true);
    setPendingOutcomeId(outcomeId);
    setError(null);
    try {
      await formWriteRef.current;
      const validationError = await validateForOutcome(outcomeId);
      if (validationError) {
        setError(validationError);
        return;
      }
      if (uploadBlocksComplete) {
        setError("Прикрепите файлы в папку задания, чтобы завершить его.");
        return;
      }
      const completed = task!;
      autosave.cancelPending();
      await assertAutomationTimeTrackingReady({
        taskId: completed.id,
        userId: sessionUser?.id ?? null,
        materials: completed.config.materials,
      });
      await flushRelatedAskPersists();
      await persistValues(outcomeId);
      await completeAutomationTask(
        completed.id,
        outcomeId,
        sessionUser?.id ?? null,
        valuesRef.current,
      );
      await completePendingSilentAutomationTasksForRecord(
        completed.recordId,
        sessionUser?.id ?? null,
      );
      const deferred = getPendingRecordListChange();
      if (deferred?.recordId === completed.recordId) {
        const live = await getEntityRecordById(
          entities.find((item) => item.id === deferred.entityId),
          completed.recordId,
        );
        clearPendingRecordListChangeIfLanded(
          completed.recordId,
          live?.values[deferred.fieldId],
        );
      }
      await resumePendingRecordListChange(completed.recordId);
      onOpenChange(false);
      onCompleted?.(completed);
    } catch (err: unknown) {
      const completed = task;
      setError(
        completed
          ? await resolveAutomationGateError(
              err,
              {
                taskId: completed.id,
                recordId: completed.recordId,
                triggerOptionId: completed.triggerOptionId,
                stepOrder: completed.stepOrder,
                taskName: completed.name,
              },
              "Ошибка завершения",
            )
          : getAutomationErrorMessage(err, "Ошибка завершения"),
      );
    } finally {
      setBusy(false);
      setPendingOutcomeId(null);
    }
  }

  function outcomeNeedsInput(outcome: AutomationOutcome) {
    return automationOutcomeNeedsInput(outcome);
  }

  function handleOutcomeClick(outcome: AutomationOutcome) {
    void (async () => {
      setError(null);
      if (!outcomeNeedsInput(outcome)) {
        await handleComplete(outcome.id);
        return;
      }
      setSelectedOutcomeId(outcome.id);
      if (!entity || !record || !task) return;
      const actions = getTaskSetFieldAutofillActions(
        task.config.actions,
        outcome,
      );
      const relatedFields =
        getAutomationOutcomeAskFields(outcome).relatedVisibleFields;
      if (actions.length === 0 && relatedFields.length === 0) return;
      const actorUserId = sessionUser?.id ?? getCurrentUserRecordId() ?? null;
      if (actions.length > 0) autosave.markDirty();
      let next = valuesRef.current;
      if (actions.length > 0) {
        const merged = { ...record.values, ...next };
        const filled = await applyAutomationSetFieldAutofill({
          entity,
          entities,
          values: merged,
          actions,
          actorUserId,
          triggerRecordId: record.id,
        });
        next = mergeAutofillIntoFormValues(
          next,
          record.values,
          filled,
          actions,
        );
      }
      if (relatedFields.length > 0) {
        next = await seedRelatedAskValues({
          triggerEntity: entity,
          entities,
          relatedFields,
          triggerValues: { ...record.values, ...next },
          triggerRecordId: record.id,
          currentValues: next,
        });
      }
      publishValues(next);
    })();
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8">
          {task?.name ?? "Задача автоматизации"}
        </DialogTitle>
        <DialogDescription>
          {formUpfront && selectedOutcome
            ? hasEditableFill
              ? "Заполните поля и подтвердите результат."
              : `Нажмите «${selectedOutcome.label}», чтобы завершить.`
            : selectedOutcome
              ? hasEditableFill
                ? `Заполните поля для результата «${selectedOutcome.label}».`
                : `Подтвердите результат «${selectedOutcome.label}».`
              : hasEarlyView
                ? "Просмотрите данные и выберите результат."
                : entity
                  ? `Выберите результат для процесса «${entity.name}».`
                  : "Выберите результат и при необходимости заполните поля."}
        </DialogDescription>
      </DialogHeader>

      {task?.highlightNote?.kind === "return_reason" ? (
        <TaskReturnReasonBanner note={task.highlightNote} />
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-3">
          <div className="h-10 animate-pulse rounded-lg bg-muted/50" />
          <div className="h-10 animate-pulse rounded-lg bg-muted/40" />
          <div className="h-24 animate-pulse rounded-lg bg-muted/30" />
        </div>
      ) : !task || !entity || !record ? (
        <p className="text-sm text-muted-foreground">
          {error ??
            "Запись ещё не загружена. Обновите страницу и снова откройте задание."}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {!selectedOutcome && !hasEarlyView && earlyViewTabIds.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border/80 bg-muted/20 px-3 py-3 text-sm text-muted-foreground">
              Просмотрите данные и выберите результат. Поля для заполнения
              откроются, если они заданы для кнопки.
            </p>
          ) : hasOutcomeForm ? (
            <TaskViewTabsPreview
              entity={entity}
              record={{ ...record, values: { ...record.values, ...values } }}
              tabIds={
                showViewBefore ? earlyViewTabIds : (ask?.viewTabIds ?? [])
              }
              filesTabEntryIds={
                showViewBefore
                  ? taskAsk?.viewFilesTabEntryIds
                  : ask?.viewFilesTabEntryIds
              }
              filesTabAllowMove={
                showViewBefore
                  ? taskAsk?.viewFilesTabAllowMove === true
                  : ask?.viewFilesTabAllowMove === true
              }
              filesTabAllowUpload={
                task?.status === "pending" || task?.status === "returned"
              }
              onOpenRecord={onOpenRecord}
              relatedTabsWritable
              fillBadge={
                hasEditableFill && missingRequiredCount > 0 ? (
                  <span className="rounded-md bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive tabular-nums">
                    {missingRequiredCount}
                  </span>
                ) : null
              }
              fillSlot={
                fields.length > 0 ||
                hasViewContext ||
                hasRelatedAsk ||
                relatedLayoutLoading ||
                hasCreateAsk ? (
                  <div className="flex flex-col gap-4">
                    {autosaveLabel || autosave.error ? (
                      <p
                        className={
                          autosave.status === "error"
                            ? "text-[11px] text-destructive"
                            : "text-[11px] text-muted-foreground"
                        }
                      >
                        {autosave.error ?? autosaveLabel}
                      </p>
                    ) : null}
                    {hasViewContext && entity && record ? (
                      <TaskViewContextFields
                        triggerViewFields={viewFields.map((field) => ({
                          id: field.id,
                          label: getEntityFieldDisplayName(field),
                          node: (
                            <RecordValue
                              ctx={previewContext}
                              entity={entity}
                              record={{
                                ...record,
                                values: { ...record.values, ...values },
                              }}
                              field={field}
                              className="text-sm text-foreground"
                              onOpenRelation={onOpenRecord}
                            />
                          ),
                        }))}
                        relatedGroups={viewRelatedLayout.groups}
                        relatedEmpty={viewRelatedLayout.emptyRelations}
                        entityGroups={viewEntityLayout.groups}
                        entityEmpty={viewEntityLayout.empty}
                        ctx={previewContext}
                        onOpenRelation={onOpenRecord}
                      />
                    ) : null}

                    {fields.length > 0 ? (
                      <div className="flex flex-col gap-3">
                        {fields.map((field) => {
                          const parentField = getEntityListParentField(
                            entity,
                            field,
                          );
                          const parentValue = parentField
                            ? (values[parentField.id] ??
                              record.values[parentField.id])
                            : undefined;
                          const listOptions =
                            field.type === "list"
                              ? filterSelectableListOptions(
                                  excludePaymentRegistryPaidStatusOptions(
                                    entity,
                                    field,
                                    getVisibleListOptions(
                                      field,
                                      parentValue,
                                      parentField,
                                      entities,
                                    ),
                                  ),
                                  getSelectableStageOptionIds({
                                    entityId: entity.id,
                                    field,
                                    currentOptionId:
                                      values[field.id] ??
                                      record.values[field.id] ??
                                      "",
                                    values: { ...record.values, ...values },
                                  }),
                                )
                              : field.listOptions;
                          const listPresentation =
                            resolveEntityListFieldPresentation(field, entities);
                          const listDisabled =
                            field.type === "list" &&
                            parentField != null &&
                            parseEntityListValueIds(parentValue).length === 0;
                          const required = requiredIds.has(field.id);

                          return (
                            <div key={field.id}>
                              <RecordFieldControl
                                ctx={previewContext}
                                entity={entity}
                                field={field}
                                value={values[field.id] ?? ""}
                                values={{ ...record.values, ...values }}
                                onChange={(value) => setValue(field.id, value)}
                                onApplyValues={(next) => {
                                  void applyValues(next);
                                }}
                                listOptions={listOptions}
                                listDisabled={listDisabled}
                                listDisabledHint={
                                  parentField
                                    ? `Сначала выберите «${getEntityFieldDisplayName(parentField)}»`
                                    : undefined
                                }
                                listMultiple={listPresentation.listMultiple}
                                showColors={listPresentation.listUseColors}
                                listAllowEmpty={!required}
                                entities={entities}
                                recordId={record.id}
                                required={required}
                                maxDate={
                                  findTkpCalcDeadlineField(entity)?.id ===
                                  field.id
                                    ? (calcDeadlineMax ?? undefined)
                                    : undefined
                                }
                                relationGroupsMode={
                                  ask?.fieldAskOptions[field.id]
                                    ?.relationGroupsMode ?? "full"
                                }
                              />
                            </div>
                          );
                        })}
                      </div>
                    ) : null}

                    {relatedLayoutLoading && !hasRelatedAsk ? (
                      <p className="text-sm text-muted-foreground">
                        Загрузка полей…
                      </p>
                    ) : null}
                    {hasRelatedAsk ? (
                      <TaskRelatedAskFields
                        groups={relatedLayout.groups}
                        emptyRelations={relatedLayout.emptyRelations}
                        values={values}
                        entities={entities}
                        ctx={previewContext}
                        disabled={busy}
                        onChange={setRelatedValue}
                        onSeedChange={seedRelatedValue}
                        taskId={task?.id ?? null}
                        assigneeUserId={task?.assigneeUserId}
                        softFillParent={
                          entity && record
                            ? {
                                entity,
                                record: buildTkpGipSoftFillParentRecord(
                                  record,
                                  values,
                                ),
                              }
                            : null
                        }
                      />
                    ) : null}

                    {hasCreateAsk ? (
                      <TaskCreateRecordAsk
                        slots={createAskSlots}
                        values={values}
                        entities={entities}
                        ctx={previewContext}
                        disabled={busy}
                        softFillParent={
                          entity && record
                            ? {
                                entity,
                                record: buildTkpGipSoftFillParentRecord(
                                  record,
                                  values,
                                ),
                              }
                            : null
                        }
                        onChange={setCreateDraftValue}
                        onValuesChange={replaceCreateDraftValues}
                      />
                    ) : null}
                  </div>
                ) : undefined
              }
            />
          ) : null}

          {task && isDeptCalcApprovalTask(task.name) && entity && record ? (
            <TaskDeptCalculationsReviewPanel
              taskId={task.id}
              parentEntity={entity}
              parentRecord={buildTkpGipSoftFillParentRecord(record, values)}
              assigneeUserId={task.assigneeUserId}
              readOnly
              forceShowAll
              onlyRecordIds={
                deptCalcApprovalRecordId(task.description)
                  ? new Set([deptCalcApprovalRecordId(task.description)!])
                  : new Set()
              }
            />
          ) : null}

          {task && automationRequiresTimeTracking(task.config.materials) ? (
            <TaskTimeSessionsPanel
              taskId={task.id}
              userId={sessionUser?.id}
              hostEntityId={task.entityId}
              hostRecordId={task.recordId}
              required
              disabled={busy}
              onError={(message) => setError(message)}
            />
          ) : null}

          {uploadTarget && entity && record ? (
            <TaskUploadPanel
              entity={entity}
              record={record}
              target={uploadTarget}
              disabled={busy}
              onError={(message) => setError(message)}
            />
          ) : null}

          {error ? (
            <p className="whitespace-pre-line rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      )}

      <DialogFooter className="flex-col gap-2 sm:flex-col">
        {selectedOutcome ? (
          <div className="flex w-full flex-wrap gap-2">
            <Button
              type="button"
              loading={false}
              disabled={
                busy || loading || !task || !record || uploadBlocksComplete
              }
              className={cn(
                "gap-2",
                selectedOutcome.color && "hover:opacity-90",
              )}
              style={automationOutcomeButtonStyle(selectedOutcome.color)}
              onClick={() => {
                void handleComplete(selectedOutcome.id);
              }}
            >
              {busy && pendingOutcomeId === selectedOutcome.id ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : null}
              {busy && pendingOutcomeId === selectedOutcome.id
                ? "Сохранение…"
                : selectedOutcome.label}
            </Button>
            {!formUpfront ? (
              <Button
                type="button"
                loading={false}
                variant="outline"
                disabled={busy || loading}
                onClick={() => {
                  setSelectedOutcomeId(null);
                  setError(null);
                }}
              >
                Назад
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex w-full flex-wrap gap-2">
            {(task?.config.outcomes ?? []).map((outcome) => {
              const saving = busy && pendingOutcomeId === outcome.id;
              return (
                <Button
                  key={outcome.id}
                  type="button"
                  loading={false}
                  disabled={
                    busy ||
                    loading ||
                    !task ||
                    !record ||
                    (uploadBlocksComplete && !outcomeNeedsInput(outcome))
                  }
                  className={cn("gap-2", outcome.color && "hover:opacity-90")}
                  style={automationOutcomeButtonStyle(outcome.color)}
                  onClick={() => {
                    handleOutcomeClick(outcome);
                  }}
                >
                  {saving ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                  ) : null}
                  {saving ? "Сохранение…" : outcome.label}
                </Button>
              );
            })}
          </div>
        )}
        <div className="flex w-full flex-wrap gap-2">
          {task && onOpenRecord ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={busy}
              onClick={() => onOpenRecord(task.entityId, task.recordId)}
            >
              Открыть карточку
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto text-muted-foreground"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            Позже
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

export function TaskFillFieldsDialog({
  taskId,
  open,
  onOpenChange,
  onCompleted,
  onOpenRecord,
}: TaskFillFieldsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] w-full min-w-[min(100%,28rem)] max-w-[min(92vw,32rem)] gap-5 overflow-y-auto sm:max-w-[min(92vw,32rem)]">
        {open && taskId ? (
          <TaskFillFieldsDialogBody
            key={taskId}
            taskId={taskId}
            onOpenChange={onOpenChange}
            onCompleted={onCompleted}
            onOpenRecord={onOpenRecord}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
