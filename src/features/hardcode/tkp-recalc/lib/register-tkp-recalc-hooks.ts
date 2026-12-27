import { registerAfterAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  getEntityConfig,
  getEntityRecordById,
  isTkpAnalysisEntity,
  parseEntityRelationIds,
  refreshEntityRecordsByIds,
} from "@/entities/entity";
import {
  assignTkpRecalcGip,
  commitTkpRecalcDepartments,
  createTkpRecalcReview,
  fetchTkpRecalcTaskContext,
  startTkpRecalc,
} from "../api/tkp-recalc-api";
import {
  findFieldByName,
  findLeadStageField,
  findRecalcStageOptionId,
  isLaunchProtocolEntity,
  isTkpRecalcLead,
  listOptionId,
} from "../model/fields";
import { syncTkpDepartmentsToLead } from "../../tkp-gip/sync-lead-tkp-departments";
import { requestTkpRecalcStartDialog } from "../model/start-dialog-store";

let registered = false;

function taskName(value: string | null | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

export async function maybeStartTkpRecalcOnStageChange(args: {
  entityId: string;
  recordId: string;
  fieldId: string;
  toValue: string;
}): Promise<"skip" | "handled"> {
  const entity =
    getEntityConfig().entities.find((item) => item.id === args.entityId) ??
    null;
  if (!entity || !isTkpRecalcLead(entity)) return "skip";
  const stage = findLeadStageField(entity);
  if (!stage || stage.id !== args.fieldId) return "skip";
  const optionId = findRecalcStageOptionId(entity);
  if (!optionId || listOptionId(args.toValue) !== optionId) return "skip";
  await requestTkpRecalcStartDialog(args.recordId);
  return "handled";
}

async function handleAfterComplete(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  taskName?: string | null;
  outcomeLabel?: string | null;
}): Promise<void> {
  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === args.entityId) ?? null;
  if (!entity) return;
  const name = taskName(args.taskName);
  const outcome = taskName(args.outcomeLabel);

  if (isTkpAnalysisEntity(entity) && outcome.includes("нужен пересчет")) {
    const leadField = findFieldByName(entity, "Лид");
    const leadId = leadField
      ? parseEntityRelationIds(args.values[leadField.id] ?? "")[0]
      : null;
    if (!leadId) return;
    const reasonField = findFieldByName(
      entity,
      "Причина возврата на доработку",
    );
    const reason =
      (reasonField ? args.values[reasonField.id] : "")?.trim() ||
      "Решение заказчика: нужен пересчет";
    await startTkpRecalc(leadId, reason, "");
    await refreshEntityRecordsByIds([leadId, args.recordId]);
    return;
  }

  if (isTkpRecalcLead(entity) && name.includes("назначить гипа на пересчет")) {
    const gipField = findFieldByName(entity, "ГИП");
    const gipId = gipField
      ? parseEntityRelationIds(args.values[gipField.id] ?? "")[0]
      : null;
    if (!gipId) return;
    await assignTkpRecalcGip(args.recordId, gipId);
    await refreshEntityRecordsByIds([args.recordId]);
    return;
  }

  if (
    isLaunchProtocolEntity(entity) &&
    name.includes("протокол") &&
    name.includes("версия")
  ) {
    const leadField = findFieldByName(entity, "Лид");
    const leadId = leadField
      ? parseEntityRelationIds(args.values[leadField.id] ?? "")[0]
      : null;
    if (!leadId) return;
    await createTkpRecalcReview(leadId);
    await refreshEntityRecordsByIds([leadId, args.recordId]);
    return;
  }

  if (
    isTkpAnalysisEntity(entity) &&
    name.includes("выбрать") &&
    name.includes("отдел")
  ) {
    const context = await fetchTkpRecalcTaskContext(args.recordId);
    if (!context?.versionNo || context.reviewId !== args.recordId) return;
    await commitTkpRecalcDepartments(args.recordId);
    await refreshEntityRecordsByIds([args.recordId, context.leadId]);
    const review = await getEntityRecordById(entity, args.recordId);
    if (!review) return;
    await syncTkpDepartmentsToLead({
      tkpEntity: entity,
      tkpRecord: review,
      entities,
      mode: "overwrite",
    });
  }
}

export function registerTkpRecalcHooks(): void {
  if (registered) return;
  registered = true;
  registerAfterAutomationTaskCompleteHook(async (args) => {
    try {
      await handleAfterComplete(args);
    } catch (error: unknown) {
      console.error("[tkp-recalc] after-complete hook failed", error);
    }
  }, "tkp-recalc");
}
