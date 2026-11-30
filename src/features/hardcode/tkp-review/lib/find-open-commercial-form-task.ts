/**
 * Open blocking «Сформировать ТКП» on a TKP record — writing Status to
 * «На согласовании ГИПа» while this exists raises AUTOMATION_BLOCKED.
 */

import {
  fetchAutomationTasks,
  type AutomationTask,
} from "@/entities/automation";
import { isTkpCommercialPriceFormAutomationTask } from "../model/commercial-stage";

export async function findOpenCommercialFormTask(
  entityId: string,
  recordId: string,
): Promise<AutomationTask | null> {
  const open = await fetchAutomationTasks({
    recordId,
    status: ["pending", "returned"],
  });
  return (
    open.find(
      (task) =>
        task.entityId === entityId &&
        task.isBlocking &&
        task.config.kind !== "autofill" &&
        task.config.kind !== "actions" &&
        isTkpCommercialPriceFormAutomationTask({
          entityId: task.entityId,
          triggerOptionId: task.triggerOptionId,
          taskName: task.name,
        }),
    ) ?? null
  );
}
