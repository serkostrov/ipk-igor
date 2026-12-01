/**
 * Block completing «Заполнить разбор ТКП ГИПа» without «Общий срок выполнения работ».
 * The control is hardcode (soft key / matched field) — not pickable in
 * automation «Запросить заполнение полей».
 */

import { registerBeforeAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  getEntityConfig,
  isTkpAnalysisEntity,
  isTkpGipFillingOptionId,
  resolveEntityListOptionName,
  type Entity,
} from "@/entities/entity";
import { readTkpGipExecutionDurationDays } from "../model/match-related";

function normalizeTaskName(name: string): string {
  return name.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/**
 * GIP fill task: the process stage is «На заполнении ГИПа».
 * Name is a fallback only when the task has no stage option.
 * A silent step on an earlier stage («Переход на заполнение ГИПа») must not match.
 */
export function isTkpGipFillAutomationTask(options: {
  entityId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): boolean {
  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return false;

  const optionId = options.triggerOptionId?.trim() ?? "";
  if (optionId) {
    return isTkpGipFillingOptionId(entity, optionId, entities);
  }

  const name = normalizeTaskName(options.taskName ?? "");
  if (!name || name.includes("переход")) return false;
  if (!name.includes("гип")) return false;
  return name.includes("заполн") || name.includes("разбор");
}

/** «На согласовании ГИ» (chief cost) — not document approval «…ГИПа/РКО/ГД». */
function isTkpChiefCostApproveStageName(name: string): boolean {
  const normalized = normalizeTaskName(name);
  if (!normalized.includes("согласован")) return false;
  if (
    normalized.includes("гип") ||
    normalized.includes("рко") ||
    normalized.includes("гд") ||
    normalized.includes("гендиректор") ||
    normalized.includes("заказчик") ||
    normalized.includes("коммерч")
  ) {
    return false;
  }
  return (
    normalized.includes(" ги") ||
    normalized.endsWith(" ги") ||
    normalized.includes("главн") ||
    normalized.includes("инженер")
  );
}

function isTkpChiefCostApproveOptionId(
  hostEntity: Entity,
  optionId: string,
  entities: readonly Entity[],
): boolean {
  const id = optionId.trim();
  if (!id || !isTkpAnalysisEntity(hostEntity)) return false;
  for (const field of hostEntity.fields) {
    if (field.type !== "list") continue;
    const name = resolveEntityListOptionName(field, id, entities);
    if (isTkpChiefCostApproveStageName(name)) return true;
  }
  return isTkpChiefCostApproveStageName(id);
}

/**
 * Step 9 — chief engineer reviews the same GIP cost summary (read-only).
 * Matches stage «На согласовании ГИ» or task name «Согласовать итоговый расчет…».
 */
export function isTkpChiefCostApproveAutomationTask(options: {
  entityId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): boolean {
  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return false;

  const optionId = options.triggerOptionId?.trim() ?? "";
  if (optionId && isTkpChiefCostApproveOptionId(entity, optionId, entities)) {
    return true;
  }

  const name = normalizeTaskName(options.taskName ?? "");
  if (!name || name.includes("переход")) return false;
  return (
    name.includes("согласовать итоговый") ||
    (name.includes("итоговый расчет") && name.includes("соглас"))
  );
}

/** Steps 8–9: show «Расчёт ГИПа» in the task (fill editable, chief read-only). */
export function isTkpFinalCostReviewAutomationTask(options: {
  entityId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): boolean {
  return (
    isTkpGipFillAutomationTask(options) ||
    isTkpChiefCostApproveAutomationTask(options)
  );
}

export function assertTkpGipExecutionDurationForComplete(options: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): void {
  if (
    !isTkpGipFillAutomationTask({
      entityId: options.entityId,
      triggerOptionId: options.triggerOptionId,
      taskName: options.taskName,
    })
  ) {
    return;
  }

  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId);
  if (!entity) return;

  const days = readTkpGipExecutionDurationDays(options.values, entity);
  if (days == null) {
    throw new Error(
      "Укажите «Общий срок выполнения работ» в блоке «Расчёт ГИПа» перед завершением задания",
    );
  }
}

registerBeforeAutomationTaskCompleteHook((args) => {
  assertTkpGipExecutionDurationForComplete(args);
}, "tkp-gip-execution-duration");
