/**
 * After approval-chain decision tasks complete — advance / return soft keys
 * (`__tkp_approval_step__`, history). Templates only setField the stage;
 * soft progress is product hardcode (ТЗ §8, ТК-15).
 */

import { registerAfterAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  getEntityConfig,
  getEntityRecordById,
  isTkpAnalysisEntity,
  updateEntityRecord,
} from "@/entities/entity";
import {
  parseTkpApprovalStep,
  buildTkpApprovalApprovePatch,
  buildTkpApprovalReturnPatch,
  type TkpApprovalStep,
} from "./tkp-approval-progress";
import { TKP_APPROVAL_REVISION_KEY } from "./tkp-approval";

let registered = false;

function normalizeLabel(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function resolveApprovalStepFromTaskName(
  taskName: string | null | undefined,
): TkpApprovalStep | null {
  const name = normalizeLabel(taskName ?? "");
  if (!name.includes("согласовать ткп")) return null;
  if (name.includes("генер") || name.includes("директор")) return "director";
  if (
    name.includes("коммерч") ||
    name.includes("группы") ||
    name.includes("отдела менеджера") ||
    name.includes("руководител")
  ) {
    // «Руководитель …» but not GIP
    if (name.includes("гип")) return "gip";
    return "commercial";
  }
  if (name.includes("гип")) return "gip";
  return null;
}

function isApproveOutcome(label: string | null | undefined): boolean {
  const name = normalizeLabel(label ?? "");
  return (
    name === "согласовать" ||
    name === "согласовано" ||
    name.includes("согласован")
  );
}

function isReturnOutcome(label: string | null | undefined): boolean {
  const name = normalizeLabel(label ?? "");
  return (
    name.includes("вернуть") ||
    name.includes("не согласован") ||
    name === "отклонить"
  );
}

export function registerTkpApprovalAfterCompleteHook(): void {
  if (registered) return;
  registered = true;
  registerAfterAutomationTaskCompleteHook(
    handleTkpApprovalAfterComplete,
    "tkp-approval",
  );
}

export async function handleTkpApprovalAfterComplete(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  taskId?: string | null;
  taskName?: string | null;
  outcomeLabel?: string | null;
  assigneeUserId?: string | null;
}): Promise<void> {
  const step = resolveApprovalStepFromTaskName(args.taskName);
  if (!step) return;

  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === args.entityId);
  if (!entity || !isTkpAnalysisEntity(entity)) return;

  const live = (await getEntityRecordById(entity, args.recordId)) ?? null;
  const values = {
    ...(live?.values ?? {}),
    ...args.values,
  };

  const revisionId = (values[TKP_APPROVAL_REVISION_KEY] ?? "").trim();
  if (!revisionId) return;

  // Soft step must match the task (first GIP approve may still be unset → gip).
  const softRaw = (values.__tkp_approval_step__ ?? "").trim();
  const current = softRaw ? parseTkpApprovalStep(values) : "gip";
  if (current !== step) return;

  let patch: Record<string, string> | null = null;
  if (isReturnOutcome(args.outcomeLabel)) {
    const comment =
      Object.entries(values).find(([key, value]) => {
        if (!value?.trim()) return false;
        const lower = key.toLocaleLowerCase("ru");
        return (
          lower.includes("reason") ||
          lower.includes("причин") ||
          lower.includes("комментар")
        );
      })?.[1] ?? "";
    patch = buildTkpApprovalReturnPatch({
      values,
      step,
      revisionId,
      actorUserId: args.assigneeUserId,
      comment: comment.trim() || "Возврат менеджеру",
    });
  } else if (isApproveOutcome(args.outcomeLabel)) {
    patch = buildTkpApprovalApprovePatch({
      values,
      step,
      revisionId,
      actorUserId: args.assigneeUserId,
    });
  }

  if (!patch) return;
  await updateEntityRecord(entity.id, args.recordId, patch);
}
