import { toast } from "sonner";
import {
  completePendingSilentAutomationTasks,
  ensureAutomationBeforeEnterPrep,
  fetchAutomationTasks,
  getAutomationConfig,
  isAutomationSilentTaskKind,
  isAutomationFolderFileOperator,
  isStageOptionSelectable,
  resolveProcessScenarioForStageGate,
  resolveStageTransition,
  type AutomationTask,
} from "@/entities/automation";
import {
  getEntityRecordById,
  applyEntityFieldValue,
  getCurrentUserRecordId,
  getEntityConfig,
  getSystemUserName,
  invalidateErEntityRecords,
  isTkpAnalysisEntity,
  parseEntityListValueIds,
  serializeEntityListValueIds,
  setEntityRecordValuesLocal,
  updateEntityRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import { getSessionUser } from "@/entities/session";
import { isSupabaseConfigured } from "@/shared/api/supabase";
import { getAutomationErrorMessage } from "@/shared/lib/error-message";
import { automationTaskNeedsFillDialog } from "./task-ask-fields";
import { pickEarliestAutomationTask } from "./task-open-order";
import {
  clearAutomationTaskFillDialogDismissed,
  isAutomationTaskFillDialogDismissed,
  openAutomationTaskFillDialog,
} from "../model/fill-dialog-store";
import { maybeEnsureDeptCalculationGipAfterStageChange } from "@/features/hardcode/tkp-gip/gip-filling-phase";
import {
  maybeSendPaymentRequestToPayOnStageChange,
  maybeStartTkpRecalcOnStageChange,
} from "@/features/hardcode";
import {
  clearPendingRecordListChange,
  queuePendingRecordListChange,
  registerPendingRecordListChangeApplier,
} from "../model/pending-list-change";
import {
  changeRecordStage,
  type ChangeRecordStageResult,
} from "./stage-change-command";

/** Auth id + users-entity record id of the signed-in account. */
function currentUserAssigneeIds() {
  const ids = new Set<string>();
  const session = getSessionUser();
  if (session?.id) ids.add(session.id);
  const profileId = getCurrentUserRecordId();
  if (profileId) ids.add(profileId);
  return ids;
}

/** Task is for the current user (or unassigned). */
function isTaskForCurrentUser(task: AutomationTask) {
  if (!task.assigneeUserId) return true;
  return currentUserAssigneeIds().has(task.assigneeUserId);
}

function listOptionId(value: string) {
  const ids = parseEntityListValueIds(value);
  if (ids.length > 0) return ids[0]!;
  return value.trim();
}

function optionIdsMatch(a: string, b: string) {
  const left = listOptionId(a);
  const right = listOptionId(b);
  if (!left || !right) return false;
  return left === right;
}

function isAutomationBlockedError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes("AUTOMATION_BLOCKED");
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

async function fetchPendingTasksForRecord(recordId: string) {
  return fetchAutomationTasks({
    recordId,
    status: ["pending", "returned"],
  });
}

function findBlockingTasks(
  tasks: AutomationTask[],
  fieldId: string,
  optionId: string,
) {
  if (!optionId) return [];
  return tasks.filter(
    (task) =>
      task.isBlocking &&
      task.triggerFieldId === fieldId &&
      optionIdsMatch(task.triggerOptionId, optionId) &&
      (task.status === "pending" || task.status === "returned"),
  );
}

/**
 * Prep tasks that must finish before leaving `from` toward `to`.
 * beforeEnter is stored on the previous stage (from) but targets `to`.
 */
function findPrepTasksForMove(
  tasks: AutomationTask[],
  fieldId: string,
  fromOptionId: string,
  toOptionId: string,
) {
  return tasks.filter((task) => {
    if (task.status !== "pending" && task.status !== "returned") return false;
    if (fieldId && task.triggerFieldId && task.triggerFieldId !== fieldId) {
      return false;
    }
    if (!task.isBlocking && !isBeforeEnterTask(task)) return false;
    if (fromOptionId && optionIdsMatch(task.triggerOptionId, fromOptionId)) {
      return true;
    }
    // Rare: prep stored against the destination stage id.
    if (
      toOptionId &&
      isBeforeEnterTask(task) &&
      optionIdsMatch(task.triggerOptionId, toOptionId)
    ) {
      return true;
    }
    return false;
  });
}

/**
 * True when every blocking beforeEnter template for `to` is completed
 * for the current move attempt (prep stored on `from`).
 * Prior-visit completions (other triggerOptionId) do not count — rework
 * must run prep again after supersede-on-reentry.
 */
async function isBeforeEnterPrepCompletedForDestination(
  recordId: string,
  scenarioId: string,
  toOptionId: string,
  fromOptionId?: string,
) {
  if (!toOptionId) return false;
  const { templates } = getAutomationConfig();
  const prepTemplates = templates.filter(
    (item) =>
      item.scenarioId === scenarioId &&
      (item.launchPhase ?? "onEnter") === "beforeEnter" &&
      item.isBlocking &&
      optionIdsMatch(item.triggerOptionId, toOptionId),
  );
  if (prepTemplates.length === 0) return false;

  const history = await fetchAutomationTasks({
    recordId,
    status: ["completed", "pending", "returned"],
  });
  return prepTemplates.every((template) =>
    history.some((task) => {
      if (task.templateId !== template.id || task.status !== "completed") {
        return false;
      }
      if (!fromOptionId) return true;
      return optionIdsMatch(task.triggerOptionId, fromOptionId);
    }),
  );
}

function tasksForDestination(
  tasks: AutomationTask[],
  fieldId: string,
  optionId: string,
) {
  return tasks.filter((task) => {
    if (fieldId && task.triggerFieldId && task.triggerFieldId !== fieldId) {
      return false;
    }
    if (!optionId) return true;
    return optionIdsMatch(task.triggerOptionId, optionId);
  });
}

function pickTaskToOpen(
  tasks: AutomationTask[],
  options?: { allowDismissed?: boolean; onlyMine?: boolean },
) {
  let eligible = options?.allowDismissed
    ? tasks
    : tasks.filter((task) => !isAutomationTaskFillDialogDismissed(task.id));
  if (options?.onlyMine !== false) {
    eligible = eligible.filter(isTaskForCurrentUser);
  }
  return pickEarliestAutomationTask(eligible);
}

function assigneeLabel(task: AutomationTask) {
  if (!task.assigneeUserId) return null;
  const { entities } = getEntityConfig();
  return getSystemUserName(entities, task.assigneeUserId);
}

/**
 * Open a blocking task only when it belongs to the current user.
 * Otherwise explain who must complete it — do not hijack their form.
 */
function describeBlockingTasksForToast(tasks: AutomationTask[]) {
  if (tasks.length === 0) {
    return "Есть незавершённые блокирующие задачи на текущем статусе";
  }
  if (tasks.length === 1) {
    const only = tasks[0]!;
    const who = assigneeLabel(only);
    return who
      ? `«${only.name || "Задача"}» — назначена на ${who}`
      : `«${only.name || "Задача"}»`;
  }
  return tasks
    .map((task) => {
      const who = assigneeLabel(task);
      const title = task.name || "Задача";
      return who ? `«${title}» (${who})` : `«${title}»`;
    })
    .join(", ");
}

async function openBlockingTaskOrNotify(tasks: AutomationTask[]) {
  const actorUserId = getSessionUser()?.id ?? null;
  await completePendingSilentAutomationTasks(tasks, actorUserId);
  // Silent steps may have spawned / unblocked the next interactive task.
  const recordId = tasks[0]?.recordId;
  const pending = recordId
    ? await fetchPendingTasksForRecord(recordId).catch(() => tasks)
    : tasks;
  const interactive = pending.filter(
    (task) =>
      (task.status === "pending" || task.status === "returned") &&
      !isAutomationSilentTaskKind(task.config.kind),
  );
  const mine =
    pickTaskToOpen(interactive, { allowDismissed: true, onlyMine: true }) ??
    null;
  if (mine) {
    openTaskDialog(mine, {
      toast: "blocked",
      blockingTasks: interactive.filter(
        (task) => task.isBlocking || task.id === mine.id,
      ),
    });
    return;
  }
  if (interactive.length === 0) return;
  toast.warning("Сначала выполните задачи", {
    description: describeBlockingTasksForToast(interactive),
    duration: 8_000,
  });
}

function openTaskDialog(
  task: AutomationTask,
  options?: {
    toast?: "spawn" | "blocked" | "none";
    blockingTasks?: AutomationTask[];
  },
) {
  // Autofill / actions never open as a form — host completes them silently.
  if (isAutomationSilentTaskKind(task.config.kind)) return;
  const toastKind = options?.toast ?? "spawn";
  clearAutomationTaskFillDialogDismissed(task.id);
  window.setTimeout(() => {
    openAutomationTaskFillDialog(task.id);
    if (toastKind === "none") return;
    if (toastKind === "blocked") {
      const blocking = options?.blockingTasks?.length
        ? options.blockingTasks
        : [task];
      toast.warning("Сначала выполните задачи", {
        description: describeBlockingTasksForToast(blocking),
        duration: 8_000,
        action: {
          label: "Открыть",
          onClick: () => openAutomationTaskFillDialog(task.id),
        },
      });
      return;
    }
    toast(task.name || "Новая задача", {
      description: automationTaskNeedsFillDialog(task)
        ? "Заполните поля, чтобы продолжить процесс"
        : "Выберите результат, чтобы продолжить процесс",
      duration: 8_000,
      action: {
        label: "Открыть",
        onClick: () => openAutomationTaskFillDialog(task.id),
      },
    });
  }, 80);
}

function isBeforeEnterTask(task: AutomationTask) {
  return (task.config.launchPhase ?? "onEnter") === "beforeEnter";
}

function pickTaskAfterStageChange(input: {
  tasks: AutomationTask[];
  fieldId: string;
  toOptionId: string;
  knownTaskIds: Set<string>;
}) {
  const { tasks, fieldId, toOptionId, knownTaskIds } = input;
  // Prep (beforeEnter) belongs on the previous stage. After a successful land
  // only auto-open onEnter / post-arrival tasks — never the same prep again.
  const postArrival = tasks.filter((task) => !isBeforeEnterTask(task));
  const fresh = postArrival.filter((task) => !knownTaskIds.has(task.id));
  const destination = tasksForDestination(postArrival, fieldId, toOptionId);
  const freshDestination = fresh.filter((task) =>
    destination.some((item) => item.id === task.id),
  );
  const fieldTasks = postArrival.filter(
    (task) => !fieldId || task.triggerFieldId === fieldId,
  );

  const pick = (list: AutomationTask[], onlyMine: boolean) =>
    pickTaskToOpen(list, { allowDismissed: true, onlyMine });

  // Prefer tasks assigned to the current user; otherwise any fresh destination
  // task (caller notifies without opening someone else's form).
  return (
    pick(freshDestination, true) ??
    pick(destination, true) ??
    pick(fresh, true) ??
    pick(fieldTasks, true) ??
    pick(postArrival, true) ??
    pick(freshDestination, false) ??
    pick(destination, false) ??
    pick(fresh, false) ??
    pick(fieldTasks, false) ??
    pick(postArrival, false)
  );
}

async function openDialogAfterStageChange(input: {
  recordId: string;
  fieldId: string;
  toOptionId: string;
  knownTaskIds: Set<string>;
}) {
  const { recordId, fieldId, toOptionId, knownTaskIds } = input;
  const actorUserId = getSessionUser()?.id ?? null;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (attempt > 0) await sleep(80 + attempt * 90);
    let tasks = await fetchPendingTasksForRecord(recordId);
    // Autofill createRecord must finish before the interactive form opens —
    // otherwise related-ask shows empty «Нет связанных записей».
    await completePendingSilentAutomationTasks(tasks, actorUserId);
    tasks = await fetchPendingTasksForRecord(recordId);
    const task = pickTaskAfterStageChange({
      tasks,
      fieldId,
      toOptionId,
      knownTaskIds,
    });
    if (task) {
      showTaskAfterStageChange(task);
      return true;
    }
  }
  return false;
}

/** Open the picked task, or tell who it is assigned to. */
function showTaskAfterStageChange(task: AutomationTask) {
  if (!isTaskForCurrentUser(task)) {
    const who = assigneeLabel(task);
    toast.message(task.name || "Задача назначена", {
      description: who
        ? `Исполнитель: ${who}. Задача появится у него в списке.`
        : "Задача назначена другому исполнителю.",
      duration: 6_000,
    });
    return;
  }
  openTaskDialog(task);
}

/**
 * After the server command: the spawned tasks are already in the database
 * (same transaction), so one read is enough — no retry loop. Silent steps run
 * first: autofill createRecord must finish before the interactive form opens.
 */
async function openDialogAfterServerStageChange(input: {
  recordId: string;
  fieldId: string;
  toOptionId: string;
  spawnedTaskIds: readonly string[];
}) {
  const { recordId, fieldId, toOptionId } = input;
  const spawned = new Set(input.spawnedTaskIds);
  let tasks = await fetchPendingTasksForRecord(recordId);
  const knownTaskIds = new Set(
    tasks.filter((task) => !spawned.has(task.id)).map((task) => task.id),
  );
  if (tasks.some((task) => isAutomationSilentTaskKind(task.config.kind))) {
    await completePendingSilentAutomationTasks(
      tasks,
      getSessionUser()?.id ?? null,
    );
    tasks = await fetchPendingTasksForRecord(recordId);
  }
  const task = pickTaskAfterStageChange({
    tasks,
    fieldId,
    toOptionId,
    knownTaskIds,
  });
  if (task) showTaskAfterStageChange(task);
}

/**
 * Process stage fields go through the server command (C-12). «Разбор ТКП»
 * keeps the browser path: its GIP rows hook must run between the gateway and
 * the stage write (moves to the server with C-10 stage 2 / C-05 п.2).
 */
function canChangeStageOnServer(entity: Entity, field: EntityField) {
  if (!isSupabaseConfigured || isTkpAnalysisEntity(entity)) return false;
  return getAutomationConfig().processes.some(
    (process) =>
      process.enabled &&
      process.entityId === entity.id &&
      process.triggerFieldId === field.id,
  );
}

function showStageChangeRefusal(result: ChangeRecordStageResult) {
  const message = result.error?.message ?? "";
  if (result.error?.code === "automation_order") {
    toast.warning("Переход недоступен", {
      description: message,
      duration: 7_000,
    });
    return;
  }
  if (
    message.includes("AUTOMATION_ASSIGNEE_MISSING") ||
    message.includes("Не найдены исполнители")
  ) {
    toast.warning("Задания не созданы", {
      description:
        message ||
        "Сначала сохраните руководителей отделов, затем смените стадию",
      duration: 8_000,
    });
    return;
  }
  toast.warning("Не удалось сменить стадию", {
    description: message,
    duration: 8_000,
  });
}

async function applyStageChangeOnServer(
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
  value: string,
  entities: Entity[],
): Promise<boolean> {
  // Dependent list / relation clean-up of the move — the draft for the command.
  const nextValues = applyEntityFieldValue(
    entity,
    record.values,
    field.id,
    value,
    entities,
  );
  const draft = Object.fromEntries(
    Object.entries(nextValues).filter(
      ([fieldId, next]) =>
        fieldId !== field.id && (record.values[fieldId] ?? "") !== next,
    ),
  );

  let result: ChangeRecordStageResult;
  try {
    result = await changeRecordStage({
      entityId: entity.id,
      recordId: record.id,
      stageFieldId: field.id,
      nextOptionId: value,
      values: draft,
      requestId: crypto.randomUUID(),
    });
  } catch (error: unknown) {
    console.error("[automation] stage change failed", error);
    toast.warning("Не удалось сменить стадию", {
      description: getAutomationErrorMessage(error, ""),
      duration: 8_000,
    });
    return false;
  }
  // The command may have spawned tasks and touched related records.
  invalidateErEntityRecords(null);

  if (result.status === "blocked") {
    if (result.error?.code !== "automation_blocked") {
      showStageChangeRefusal(result);
      return false;
    }
    queuePendingRecordListChange({
      entityId: entity.id,
      recordId: record.id,
      fieldId: field.id,
      value,
    });
    try {
      const pending = await fetchPendingTasksForRecord(record.id);
      const ids = new Set([
        ...result.prepTaskIds,
        ...result.blockedBy.map((item) => item.taskId),
      ]);
      const blocking = pending.filter((task) => ids.has(task.id));
      await openBlockingTaskOrNotify(blocking.length > 0 ? blocking : pending);
    } catch (error: unknown) {
      console.error("[automation] load blocking tasks failed", error);
      toast.warning("Переход заблокирован", {
        description:
          result.error.message ||
          "Сначала выполните блокирующие задачи автоматизации",
        duration: 8_000,
      });
    }
    return false;
  }

  clearPendingRecordListChange({ recordId: record.id, fieldId: field.id });
  const requested = listOptionId(value);
  if (result.stageOptionId && requested && result.stageOptionId !== requested) {
    const name =
      field.listOptions.find((item) => item.id === result.stageOptionId)
        ?.name ?? result.stageOptionId;
    toast.message("Переход по условию", {
      description: `Запись направлена на «${name}»`,
      duration: 5_000,
    });
  }
  if (result.stageOptionId) {
    try {
      await openDialogAfterServerStageChange({
        recordId: record.id,
        fieldId: field.id,
        toOptionId: result.stageOptionId,
        spawnedTaskIds: result.spawnedTaskIds,
      });
    } catch (error: unknown) {
      console.error("[automation] open spawned task dialog failed", error);
    }
  }
  return true;
}

function conditionsIncludeFolderGate(
  conditions: { rules?: unknown } | null | undefined,
): boolean {
  const rules = Array.isArray(conditions?.rules) ? conditions.rules : [];
  for (const node of rules) {
    if (!node || typeof node !== "object") continue;
    const record = node as {
      kind?: string;
      operator?: string;
      rules?: unknown[];
    };
    if (record.kind === "group" && Array.isArray(record.rules)) {
      if (conditionsIncludeFolderGate({ rules: record.rules })) return true;
      continue;
    }
    if (
      typeof record.operator === "string" &&
      isAutomationFolderFileOperator(record.operator)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Change a list/stage field with automation gates.
 * Queues the intended value when blocked so it can resume after the task ends.
 */
export async function applyRecordListChange(
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
  value: string,
  entities: Entity[],
): Promise<boolean> {
  const from = record.values[field.id] ?? "";
  if (from === value) {
    clearPendingRecordListChange({
      recordId: record.id,
      fieldId: field.id,
    });
    return true;
  }
  if (listOptionId(from) === listOptionId(value) && listOptionId(value)) {
    clearPendingRecordListChange({
      recordId: record.id,
      fieldId: field.id,
    });
    return true;
  }

  const fromOptionId = listOptionId(from);
  let toOptionId = listOptionId(value);
  let resolvedValue = value;
  const previousValues = { ...record.values };

  if (
    (await maybeStartTkpRecalcOnStageChange({
      entityId: entity.id,
      recordId: record.id,
      fieldId: field.id,
      toValue: resolvedValue,
    })) === "handled"
  ) {
    return true;
  }

  const paymentSend = await maybeSendPaymentRequestToPayOnStageChange({
    entityId: entity.id,
    recordId: record.id,
    fieldId: field.id,
    fromValue: from,
    toValue: resolvedValue,
    values: record.values,
  });
  if (paymentSend === "handled") return true;
  if (paymentSend === "cancelled") return false;

  if (canChangeStageOnServer(entity, field)) {
    return applyStageChangeOnServer(entity, record, field, value, entities);
  }

  // Prep / blocking tasks first — otherwise a stage-gateway toast fires and
  // the fill-fields dialog never opens (beforeEnter lives on the current stage).
  if (isSupabaseConfigured && fromOptionId) {
    try {
      let pending = await fetchPendingTasksForRecord(record.id);
      let prep = findPrepTasksForMove(
        pending,
        field.id,
        fromOptionId,
        toOptionId,
      );
      if (prep.length === 0 && toOptionId) {
        // Record may have entered the stage before prep templates existed.
        pending = await ensureAutomationBeforeEnterPrep(record.id, toOptionId);
        prep = findPrepTasksForMove(
          pending,
          field.id,
          fromOptionId,
          toOptionId,
        );
        if (prep.length === 0) {
          prep = pending.filter(
            (task) =>
              (task.status === "pending" || task.status === "returned") &&
              (isBeforeEnterTask(task) || task.isBlocking),
          );
        }
      }
      const blocking =
        prep.length > 0
          ? prep
          : findBlockingTasks(pending, field.id, fromOptionId);
      if (blocking.length > 0) {
        queuePendingRecordListChange({
          entityId: entity.id,
          recordId: record.id,
          fieldId: field.id,
          value: resolvedValue,
        });
        await openBlockingTaskOrNotify(blocking);
        return false;
      }
    } catch (error: unknown) {
      console.error("[automation] blocking check failed", error);
    }
  }

  try {
    if (fromOptionId && toOptionId) {
      const gate = resolveProcessScenarioForStageGate({
        entityId: entity.id,
        triggerFieldId: field.id,
        values: record.values,
        previousValues,
      });
      const scenario = gate?.scenario ?? null;
      if (!scenario || scenario.stageTransitions.length === 0) {
        let pendingForSelect: AutomationTask[] = [];
        if (isSupabaseConfigured) {
          try {
            pendingForSelect = await fetchPendingTasksForRecord(record.id);
          } catch {
            pendingForSelect = [];
          }
        }
        if (
          !isStageOptionSelectable({
            entityId: entity.id,
            field,
            currentOptionId: fromOptionId,
            toOptionId,
            values: record.values,
            pendingTasks: pendingForSelect,
          })
        ) {
          toast.warning("Переход недоступен", {
            description:
              "Сначала выполните текущие блокирующие задания на этой стадии.",
            duration: 7_000,
          });
          return false;
        }
      } else if (scenario && scenario.stageTransitions.length > 0) {
        const resolution = resolveStageTransition({
          transitions: scenario.stageTransitions,
          fromOptionId,
          toOptionId,
          values: record.values,
          previousValues,
          entityId: entity.id,
          entities,
        });
        if (resolution.kind === "block") {
          // Conditions often depend on fields filled by beforeEnter — ensure
          // prep exists and open it instead of only a dead-end toast.
          if (isSupabaseConfigured) {
            try {
              const pending = await ensureAutomationBeforeEnterPrep(
                record.id,
                toOptionId,
              );
              const prep = findPrepTasksForMove(
                pending,
                field.id,
                fromOptionId,
                toOptionId,
              );
              const openable =
                prep.length > 0
                  ? prep
                  : pending.filter(
                      (task) =>
                        (task.status === "pending" ||
                          task.status === "returned") &&
                        (isBeforeEnterTask(task) || task.isBlocking),
                    );
              if (openable.length > 0) {
                queuePendingRecordListChange({
                  entityId: entity.id,
                  recordId: record.id,
                  fieldId: field.id,
                  value: resolvedValue,
                });
                await openBlockingTaskOrNotify(openable);
                return false;
              }
              // Prep for this destination already done → allow the move even
              // when the edge «ТОГДА» conditions still fail (legacy records
              // that completed beforeEnter without auto stage advance).
              // Never bypass folder/file gates — empty guarantee-letter folder
              // must not reach the guarantee approval branch.
              const folderGate = (resolution.transition?.branches ?? []).some(
                (branch) => conditionsIncludeFolderGate(branch.conditions),
              );
              if (
                !folderGate &&
                (await isBeforeEnterPrepCompletedForDestination(
                  record.id,
                  scenario.id,
                  toOptionId,
                  fromOptionId,
                ))
              ) {
                // fall through — apply the list change
              } else {
                toast.warning("Переход недоступен", {
                  description: folderGate
                    ? "В папке нет файлов — переход по этой ветке недоступен"
                    : resolution.message,
                  duration: 7_000,
                });
                return false;
              }
            } catch (error: unknown) {
              console.error(
                "[automation] prep tasks after gateway block failed",
                error,
              );
              toast.warning("Переход недоступен", {
                description: resolution.message,
                duration: 7_000,
              });
              return false;
            }
          } else {
            toast.warning("Переход недоступен", {
              description: resolution.message,
              duration: 7_000,
            });
            return false;
          }
        }
        if (resolution.kind === "redirect") {
          toOptionId = resolution.optionId;
          resolvedValue = serializeEntityListValueIds([toOptionId]);
          const elseName =
            field.listOptions.find((item) => item.id === toOptionId)?.name ??
            toOptionId;
          toast.message("Переход по условию", {
            description: `Запись направлена на «${elseName}»`,
            duration: 5_000,
          });
        }
      }
    }
  } catch (error: unknown) {
    console.error("[automation] stage transition check failed", error);
  }

  const nextValues = applyEntityFieldValue(
    entity,
    record.values,
    field.id,
    resolvedValue,
    entities,
  );

  let knownTaskIds = new Set<string>();
  if (isSupabaseConfigured) {
    try {
      const before = await fetchPendingTasksForRecord(record.id);
      knownTaskIds = new Set(before.map((task) => task.id));
    } catch {
      knownTaskIds = new Set();
    }
  }

  // Create «Расчёты отделов» / ГИП rows BEFORE stage write so spawn resolves
  // assignees in the same turn (ТЗ §10 п.2). On failure — block the move.
  if (toOptionId) {
    try {
      await maybeEnsureDeptCalculationGipAfterStageChange({
        entity,
        record,
        field,
        toOptionId,
        entities,
      });
    } catch (error: unknown) {
      console.error(
        "[hardcode] ensure GIP rows before stage change failed",
        error,
      );
      toast.warning("Не удалось подготовить расчёты отделов", {
        description: getAutomationErrorMessage(
          error,
          "Строки отделов должны быть сохранены до смены стадии",
        ),
        duration: 8_000,
      });
      setEntityRecordValuesLocal(entity.id, record.id, previousValues);
      return false;
    }
  }

  try {
    await updateEntityRecord(entity.id, record.id, nextValues);
  } catch (error: unknown) {
    setEntityRecordValuesLocal(entity.id, record.id, previousValues);
    if (isAutomationBlockedError(error)) {
      queuePendingRecordListChange({
        entityId: entity.id,
        recordId: record.id,
        fieldId: field.id,
        value: resolvedValue,
      });
      try {
        const pending = await fetchPendingTasksForRecord(record.id);
        const blocking = findBlockingTasks(pending, field.id, fromOptionId);
        await openBlockingTaskOrNotify(
          blocking.length > 0 ? blocking : pending,
        );
      } catch (fetchError: unknown) {
        console.error("[automation] load blocking tasks failed", fetchError);
        toast.warning("Переход заблокирован", {
          description: getAutomationErrorMessage(
            error,
            "Сначала выполните блокирующие задачи автоматизации",
          ),
          duration: 8_000,
        });
      }
      return false;
    }
    const message = getAutomationErrorMessage(error, "");
    if (
      message.includes("AUTOMATION_ASSIGNEE_MISSING") ||
      message.includes("Не найдены исполнители")
    ) {
      toast.warning("Задания не созданы", {
        description:
          message ||
          "Сначала сохраните руководителей отделов, затем смените стадию",
        duration: 8_000,
      });
    }
    return false;
  }

  clearPendingRecordListChange({
    recordId: record.id,
    fieldId: field.id,
  });

  if (isSupabaseConfigured && toOptionId) {
    try {
      // No toast when nothing spawned — empty stage is a valid outcome
      // (no templates / conditions not matched), not a user-facing error.
      await openDialogAfterStageChange({
        recordId: record.id,
        fieldId: field.id,
        toOptionId,
        knownTaskIds,
      });
    } catch (error: unknown) {
      console.error("[automation] open spawned task dialog failed", error);
    }
  }

  return true;
}

/** Always-on applier so resume works even when no list/kanban view is mounted. */
registerPendingRecordListChangeApplier(async (change) => {
  const { entities } = getEntityConfig();
  const entity = entities.find((item) => item.id === change.entityId);
  if (!entity) return false;
  const field = entity.fields.find((item) => item.id === change.fieldId);
  const record = await getEntityRecordById(entity, change.recordId);
  if (!field || !record) return false;
  return applyRecordListChange(entity, record, field, change.value, entities);
});
