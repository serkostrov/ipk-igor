/**
 * Validations for fixing TKP send-to-customer (ТЗ §8 / ТК-16).
 */

import {
  getEntityConfig,
  findTkpLeadRelationField,
  getEntityFieldDisplayName,
  getEntityFieldListOptions,
  getEntityRecordById,
  getEntityRelationTargetId,
  isTkpAnalysisEntity,
  parseEntityListValueIds,
  parseEntityRelationIds,
  resolveEntityListOptionName,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import {
  buildTkpApprovalClearedPatch,
  findTkpStatusField,
  readTkpApprovalState,
  resolveTkpSentStatusOptionId,
} from "./tkp-approval";
import {
  TKP_APPROVAL_HISTORY_KEY,
  TKP_APPROVAL_RETURN_TO_STEP_KEY,
  TKP_APPROVAL_STEP_KEY,
} from "./tkp-approval-progress";

export const TKP_SEND_REVISION_KEY = "__tkp_sent_revision_id__";
export const TKP_SEND_AT_KEY = "__tkp_sent_at__";
export const TKP_SEND_CALL_AT_KEY = "__tkp_next_call_at__";

/** Clear send soft keys for a second-loop «Зафиксировать отправку» task. */
export function buildTkpSendClearedPatch(): Record<string, string> {
  return {
    [TKP_SEND_REVISION_KEY]: "",
    [TKP_SEND_AT_KEY]: "",
    [TKP_SEND_CALL_AT_KEY]: "",
  };
}

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/**
 * Stage «Готово к отправке заказчику» / similar — not yet sent.
 * «Отправлено заказчику» is the next stage (customer decision) and must not
 * match, or «Решение заказчика» wrongly mounts the send panel and hides
 * outcome buttons.
 */
export function isTkpReadyToSendStageName(name: string): boolean {
  const normalized = normalizeName(name);
  if (!normalized) return false;
  // Past tense «отправл*» = already sent (decision stage), not ready-to-send.
  if (normalized.includes("отправл")) return false;
  if (normalized.includes("отправ") && normalized.includes("заказчик")) {
    return true;
  }
  return normalized.includes("готов") && normalized.includes("отправ");
}

export function isTkpReadyToSendOptionId(
  hostEntity: Entity,
  optionId: string,
  entities: readonly Entity[],
): boolean {
  const id = optionId.trim();
  if (!id || !isTkpAnalysisEntity(hostEntity)) return false;
  const statusField = findTkpStatusField(hostEntity);
  if (!statusField) return isTkpReadyToSendStageName(id);
  const name = resolveEntityListOptionName(statusField, id, entities);
  if (isTkpReadyToSendStageName(name)) return true;
  const options = getEntityFieldListOptions(statusField, entities);
  const hit = options.find((option) => option.id === id);
  return isTkpReadyToSendStageName(hit?.name ?? "");
}

/**
 * Step 13 — manager «Зафиксировать отправку заказчику».
 * Embeds TkpSendToCustomerPanel (dates + fix send).
 */
export function isTkpSendToCustomerAutomationTask(options: {
  entityId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): boolean {
  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return false;

  const optionId = options.triggerOptionId?.trim() ?? "";
  if (optionId && isTkpReadyToSendOptionId(entity, optionId, entities)) {
    return true;
  }

  const name = normalizeName(options.taskName ?? "");
  if (!name || name.includes("переход")) return false;
  // Name fallback: only the fix-send task. Do not match «Решение заказчика»
  // or other customer-facing wording that shares «заказчик».
  return name.includes("зафиксировать") && name.includes("отправ");
}

function findFieldByNames(
  entity: Entity,
  names: readonly string[],
): string | null {
  const field = entity.fields.find((item) => {
    const name = normalizeName(getEntityFieldDisplayName(item));
    return names.some((needle) => name === normalizeName(needle));
  });
  return field?.id ?? null;
}

export type TkpSendToCustomerInput = {
  entity: Entity;
  record: EntityRecord;
  entities: readonly Entity[];
  revisionId: string;
  sentAt: string;
  nextCallAt: string;
  /** Soft: all three approvers done for this revision. */
  fullyApproved: boolean;
};

export async function assertTkpSendToCustomer(
  input: TkpSendToCustomerInput,
): Promise<void> {
  if (!input.fullyApproved) {
    throw new Error(
      "Отправку можно зафиксировать только после полного согласования",
    );
  }

  const approval = readTkpApprovalState(input.record.values);
  if (approval.revisionId && approval.revisionId !== input.revisionId.trim()) {
    throw new Error(
      "Отправляется не весь согласованный комплект или файл из другой версии",
    );
  }

  const alreadySent = input.record.values[TKP_SEND_REVISION_KEY]?.trim() ?? "";
  if (alreadySent && alreadySent === input.revisionId.trim()) {
    throw new Error("Отправка этой версии уже зафиксирована");
  }

  const leadField = findTkpLeadRelationField(input.entity, input.entities);
  if (!leadField) {
    throw new Error("У разбора нет связи с лидом");
  }
  const leadEntityId = getEntityRelationTargetId(leadField);
  const leadId = parseEntityRelationIds(input.record.values[leadField.id])[0];
  if (!leadEntityId || !leadId) {
    throw new Error("У разбора нет менеджера / лида");
  }
  const leadEntity = input.entities.find((item) => item.id === leadEntityId);
  const leadRecord = await getEntityRecordById(leadEntity, leadId);
  if (!leadEntity || !leadRecord) {
    throw new Error("У разбора нет менеджера / лида");
  }

  const customerFieldId = findFieldByNames(leadEntity, [
    "Заказчик",
    "Контрагент",
    "Клиент",
  ]);
  if (customerFieldId) {
    const customer = parseEntityRelationIds(
      leadRecord.values[customerFieldId],
    )[0];
    if (!customer) {
      throw new Error("В лиде не указан заказчик");
    }
  }

  const managerFieldId = findFieldByNames(leadEntity, ["Менеджер"]);
  if (managerFieldId) {
    const manager = parseEntityRelationIds(
      leadRecord.values[managerFieldId],
    )[0];
    if (!manager) {
      throw new Error("У разбора нет менеджера");
    }
  }

  const sentMs = Date.parse(input.sentAt);
  const callMs = Date.parse(input.nextCallAt);
  if (!Number.isFinite(sentMs) || !Number.isFinite(callMs)) {
    throw new Error("Укажите дату отправки и дату следующего звонка");
  }
  if (callMs < sentMs) {
    throw new Error("Дата звонка не может быть раньше даты отправки");
  }
}

export function buildTkpSendToCustomerPatch(input: {
  revisionId: string;
  sentAt: string;
  nextCallAt: string;
  entity?: Entity;
  entities?: readonly Entity[];
}): Record<string, string> {
  const patch: Record<string, string> = {
    [TKP_SEND_REVISION_KEY]: input.revisionId,
    [TKP_SEND_AT_KEY]: input.sentAt,
    [TKP_SEND_CALL_AT_KEY]: input.nextCallAt,
    ...buildTkpApprovalClearedPatch(),
    [TKP_APPROVAL_STEP_KEY]: "",
    [TKP_APPROVAL_RETURN_TO_STEP_KEY]: "",
    [TKP_APPROVAL_HISTORY_KEY]: "",
  };
  if (input.entity) {
    const sent = resolveTkpSentStatusOptionId(
      input.entity,
      input.entities ?? [],
    );
    if (sent) patch[sent.fieldId] = sent.optionId;
  }
  return patch;
}

/** Option id for lead stage «ТКП на согласовании у заказчика» if present. */
export function resolveLeadCustomerApprovalOptionId(
  leadEntity: Entity,
  stageFieldId: string,
): string | null {
  const field = leadEntity.fields.find((item) => item.id === stageFieldId);
  if (!field || field.type !== "list") return null;
  const match = field.listOptions?.find((option) => {
    const name = normalizeName(option.name);
    return (
      name.includes("ткп") &&
      name.includes("заказчик") &&
      (name.includes("согласован") || name.includes("отправ"))
    );
  });
  return match?.id ?? null;
}

export function readLeadStageId(
  leadRecord: EntityRecord,
  stageFieldId: string,
): string {
  return (
    parseEntityListValueIds(leadRecord.values[stageFieldId] ?? "")[0] ??
    (leadRecord.values[stageFieldId] ?? "").trim()
  );
}
