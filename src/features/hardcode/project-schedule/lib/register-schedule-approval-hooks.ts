import { notifyAutomationTasksChanged } from "@/entities/automation";
import {
  registerAfterAutomationTaskCompleteHook,
  registerBeforeAutomationTaskCompleteHook,
} from "@/entities/automation/lib/hardcode-hooks";
import {
  getEntityConfig,
  invalidateErEntityRecords,
  refreshEntityRecordsByIds,
} from "@/entities/entity";
import {
  decideProjectScheduleApprovalFromTask,
  fetchProjectScheduleApprovalSlice,
} from "../api/approval-api";

function normalize(value: string | null | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function isScheduleApprovalTask(taskName: string | null | undefined): boolean {
  const name = normalize(taskName);
  return (
    name.includes("согласовать график") || name.includes("доработать график")
  );
}

function isReturnOutcome(label: string | null | undefined): boolean {
  const name = normalize(label);
  return name.includes("вернуть") || name.includes("доработк");
}

function commentFromValues(
  entityId: string,
  values: Record<string, string>,
): string {
  const entity = getEntityConfig().entities.find((item) => item.id === entityId);
  const field = entity?.fields.find(
    (item) => normalize(item.name) === "комментарий к решению по графику",
  );
  if (!field) return "";
  return (values[field.id] ?? "").trim();
}

export function registerScheduleApprovalHooks(): void {
  registerBeforeAutomationTaskCompleteHook(async (args) => {
    if (!isScheduleApprovalTask(args.taskName)) return;
    if (!isReturnOutcome(args.outcomeLabel)) return;
    const comment = commentFromValues(args.entityId, args.values);
    if (comment) return;
    const slice = await fetchProjectScheduleApprovalSlice({
      projectEntityId: args.entityId,
      projectRecordId: args.recordId,
    });
    if (slice.configured) {
      throw new Error("Для возврата графика нужен комментарий");
    }
  }, "project-schedule-approval-before");

  registerAfterAutomationTaskCompleteHook(async (args) => {
    if (!isScheduleApprovalTask(args.taskName) || !args.taskId) return;
    await decideProjectScheduleApprovalFromTask(args.taskId);
    await refreshEntityRecordsByIds([args.recordId]);
    invalidateErEntityRecords(args.entityId, [args.recordId]);
    notifyAutomationTasksChanged();
  }, "project-schedule-approval-after");
}
