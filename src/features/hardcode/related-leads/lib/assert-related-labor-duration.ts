/**
 * На смежном лиде общий срок работ вносится в «Заполнить разбор ТКП»:
 * отдельного утверждения расчёта тем же человеком больше нет.
 */

import { registerBeforeAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  fetchRecordsByIds,
  getEntityConfig,
  isTkpAnalysisEntity,
} from "@/entities/entity";
import { isDeptCalculationFillTask } from "../../dept-calculations/lib/assert-dept-calc-lines";
import { readTkpGipExecutionDurationDays } from "../../tkp-review/model/match-related";
import { tkpBelongsToRelatedLead } from "./related-tkp";

export async function relatedLeadLaborNeedsDuration(options: {
  entityId: string;
  recordId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): Promise<boolean> {
  if (!isDeptCalculationFillTask(options)) return false;
  const entities = getEntityConfig().entities;
  const host = entities.find((item) => item.id === options.entityId);
  if (!host || !isTkpAnalysisEntity(host)) return false;
  return tkpBelongsToRelatedLead(entities, host.id, options.recordId);
}

export async function assertRelatedLeadLaborDurationForComplete(options: {
  entityId: string;
  recordId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): Promise<void> {
  if (!(await relatedLeadLaborNeedsDuration(options))) return;

  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId);
  if (!entity) return;
  const record = (await fetchRecordsByIds([options.recordId]))[0];
  if (!record) return;
  if (readTkpGipExecutionDurationDays(record.values, entity) == null) {
    throw new Error(
      "Укажите «Общий срок выполнения работ» перед завершением задания",
    );
  }
}

registerBeforeAutomationTaskCompleteHook(
  (args) => assertRelatedLeadLaborDurationForComplete(args),
  "related-lead-labor-duration",
);
