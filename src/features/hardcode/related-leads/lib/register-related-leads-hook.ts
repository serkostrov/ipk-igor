import { registerAfterAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  findDeptCalculationsGroupsField,
  getEntityConfig,
  getEntityRecordById,
  isTkpAnalysisEntity,
} from "@/entities/entity";
import { syncRelatedLeadsAfterTkpSave } from "./sync-related-leads";

let registered = false;

async function syncIfTkpDepartmentsSaved(entityId: string, recordId: string) {
  const entity =
    getEntityConfig().entities.find((item) => item.id === entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return;
  const groups = findDeptCalculationsGroupsField(entity);
  if (!groups) return;
  const record = await getEntityRecordById(entity, recordId);
  if (!record) return;
  const value = record.values[groups.id]?.trim() ?? "";
  if (!value || value === "[]") return;
  await syncRelatedLeadsAfterTkpSave(recordId);
}

/** После задания выбора отделов и любого сохранения состава «Стадия/отделы». */
export function registerRelatedLeadsAfterCompleteHook(): void {
  if (registered) return;
  registered = true;
  registerAfterAutomationTaskCompleteHook(async (args) => {
    try {
      await syncIfTkpDepartmentsSaved(args.entityId, args.recordId);
    } catch (error: unknown) {
      console.error("[related-leads] sync after task failed", error);
    }
  }, "related-leads");
}

export async function syncRelatedLeadsAfterRecordSave(args: {
  entityId: string;
  recordId: string;
  patch: Record<string, string>;
}): Promise<void> {
  const entity =
    getEntityConfig().entities.find((item) => item.id === args.entityId) ??
    null;
  if (!entity || !isTkpAnalysisEntity(entity)) return;
  const groups = findDeptCalculationsGroupsField(entity);
  if (!groups || !(groups.id in args.patch)) return;
  try {
    await syncRelatedLeadsAfterTkpSave(args.recordId);
  } catch (error: unknown) {
    console.error("[related-leads] sync after save failed", error);
  }
}
